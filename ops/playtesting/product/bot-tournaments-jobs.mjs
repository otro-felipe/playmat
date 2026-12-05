import { randomUUID } from 'node:crypto'
import { isUuid, transaction } from './decks.mjs'
import { canonicalGameId, conflict, decodeGameId, gameLimit, integer, invalid, maxJobAttempts, notFound, object, seriesFilter, unavailable, versionDetails, winnerBotId } from './bot-tournaments-model.mjs'
import { reproduceGameInputs } from '../bot-worker/runner.mjs'

const maxPageBytes = 16 * 1024 * 1024
const maxRawPageBytes = 48 * 1024 * 1024
const maxPages = 8192
const maxSignedPages = 512
const signBatchSize = 8
const shaPattern = /^[0-9a-f]{64}$/
const leaseLost = () => Object.assign(conflict('Simulation lease lost'),{code:'BOT_SIM_LEASE_LOST'})
const leasedJobQuery = `SELECT j.*,t.best_of FROM bot_sim_jobs j JOIN bot_sim_tournaments t ON t.id=j.tournament_id
  WHERE j.id=$1 AND j.lease_token=$2 AND j.lease_until>clock_timestamp() AND j.status='leased' AND t.status='running' FOR UPDATE OF j`
const listGamesQuery = `SELECT j.id,j.tournament_id,j.ordinal,j.round_number,j.match_number,j.start_seat,j.attempt,j.status AS job_status,
  game.number AS game_number,g.winner,g.result,g.manifest,g.attempt AS completed_attempt,
  ba.id AS a_id,ba.name AS a_name,ba.archetype AS a_archetype,va.version_id AS a_version,
  bb.id AS b_id,bb.name AS b_name,bb.archetype AS b_archetype,vb.version_id AS b_version
  FROM bot_sim_jobs j
  JOIN LATERAL (
    SELECT number FROM bot_sim_games g WHERE g.job_id=j.id
    UNION
    SELECT game_number FROM bot_sim_pages p WHERE p.job_id=j.id AND p.attempt=j.attempt AND j.status='leased'
  ) game(number) ON true
  LEFT JOIN bot_sim_games g ON g.job_id=j.id AND g.number=game.number
  JOIN ruleset_bots ba ON ba.id=j.bot_a JOIN ruleset_bots bb ON bb.id=j.bot_b
  JOIN bot_sim_round_versions va ON (va.tournament_id,va.round_number,va.bot_id)=(j.tournament_id,j.round_number,j.bot_a)
  JOIN bot_sim_round_versions vb ON (vb.tournament_id,vb.round_number,vb.bot_id)=(j.tournament_id,j.round_number,j.bot_b)`

function jobBots(row) {
  return ['a','b'].map(side=>({ id:row[side+'_id'],name:row[side+'_name'],archetype:row[side+'_archetype'],versionId:row[side+'_version'] }))
}

async function frozenBotVersions(db,tournamentId,roundNumber,botIds) {
  const {rows:versions}=await db.query(`SELECT v.*,b.name,b.archetype FROM bot_sim_round_versions rv JOIN ruleset_bot_versions v ON v.id=rv.version_id
    JOIN ruleset_bots b ON b.id=rv.bot_id WHERE rv.tournament_id=$1 AND rv.round_number=$2 AND rv.bot_id=ANY($3::uuid[])
    ORDER BY array_position($3::uuid[],rv.bot_id)`,[tournamentId,roundNumber,botIds])
  return versionDetails(db,versions)
}

function publicGame(row) {
  const result = row.result && {winner:row.winner,turns:row.result.turns,
    startSeat:row.result.first ?? row.result.startSeat ?? (row.game_number === 1 ? row.start_seat : null),
    sideboardPlans:row.result.sideboardPlans ?? row.result.sideboard_plans ?? null}
  return { id:canonicalGameId(row.id,row.game_number),roundNumber:row.round_number,matchNumber:row.match_number,
    ordinal:row.ordinal,gameNumber:row.game_number,bots:jobBots(row),status:row.manifest?'finished':'running',attempt:row.completed_attempt ?? row.attempt,
    result,winnerBotId:winnerBotId(row),artifact:row.manifest }
}

function pagePublic(tournamentId,gameId,row) {
  const path=`/api/playtesting/bot-tournaments/${tournamentId}/games/${gameId}/pages/${row.page_number}`
  const query=`?sha256=${row.sha256}`
  return {pageNumber:row.page_number,artifact:{
    url:path+query,downloadUrl:path+'/download'+query,
    sha256:row.sha256,bytes:row.bytes,rawBytes:row.raw_bytes,firstCursor:row.first_cursor,frameCount:row.frame_count,encoding:'zstd',
  }}
}

function pageArtifact(job,gameNumber,pageNumber,artifact) {
  const {key,sha256,bytes,rawBytes,firstCursor,frameCount,encoding} = artifact ?? {}
  if (!shaPattern.test(sha256) || key !== `bot-tournaments/${job.tournament_id}/${job.round_number}/${job.id}/${gameNumber}/${pageNumber}-${sha256}.zst`
    || encoding!=='zstd' || !integer(bytes,1,maxPageBytes) || !integer(rawBytes,1,maxRawPageBytes)
    || !integer(firstCursor,0,Number.MAX_SAFE_INTEGER) || !integer(frameCount,0,10000)) throw invalid('Simulation replay page metadata is invalid')
  return {key,sha256,bytes,rawBytes,firstCursor,frameCount}
}

async function stopRound(db,job,errorCode) {
  await db.query(`UPDATE bot_sim_jobs SET status='failed',error_code=$2,worker_id=NULL,lease_token=NULL,lease_until=NULL WHERE id=$1`,[job.id,errorCode])
  await db.query(`UPDATE bot_sim_rounds SET status='failed',finished_at=clock_timestamp() WHERE tournament_id=$1 AND number=$2`,[job.tournament_id,job.round_number])
  await db.query(`UPDATE bot_sim_tournaments SET status='failed' WHERE id=$1`,[job.tournament_id])
}

export function createBotTournamentJobs(pool,{tournament,finals}) {
  async function claimBotTournamentJob(workerId,leaseSeconds,engineRevision) {
    if (typeof workerId!=='string' || workerId.length<1 || workerId.length>120 || !integer(leaseSeconds,5,900)
      || typeof engineRevision!=='string' || !engineRevision || engineRevision.length>120) throw invalid('Invalid simulation worker lease')
    return transaction(pool,async db=>{
      const {rows:[job]} = await db.query(`SELECT j.*,t.best_of,t.engine_revision FROM bot_sim_jobs j
        JOIN bot_sim_tournaments t ON j.tournament_id=t.id WHERE t.status='running' AND t.round_number=j.round_number
        AND t.engine_revision=$2
        AND ((j.status='pending' AND j.available_at<=clock_timestamp()) OR (j.status='leased' AND j.lease_until<=clock_timestamp()))
        ORDER BY (j.status='leased' AND j.attempt>=$1) DESC,j.ordinal LIMIT 1 FOR UPDATE OF j SKIP LOCKED`,[maxJobAttempts,engineRevision])
      if (!job) return null
      if (job.attempt>=maxJobAttempts) {
        await stopRound(db,job,'lease_expired')
        return null
      }
      const leaseToken = randomUUID()
      const {rows:[claim]} = await db.query(`UPDATE bot_sim_jobs SET status='leased',attempt=attempt+1,worker_id=$2,lease_token=$3,
        lease_until=clock_timestamp()+($4::int*interval '1 second'),error_code=NULL WHERE id=$1 RETURNING attempt`,[job.id,workerId,leaseToken,leaseSeconds])
      const versions=await frozenBotVersions(db,job.tournament_id,job.round_number,[job.bot_a,job.bot_b])
      const {rows:prior} = await db.query('SELECT number,result,manifest FROM bot_sim_games WHERE job_id=$1 ORDER BY number',[job.id])
      const bots=versions.map(bot=>({ ...bot,id:bot.botId }))
      return { jobId:job.id,tournamentId:job.tournament_id,roundNumber:job.round_number,matchNumber:job.match_number,ordinal:job.ordinal,
        seed:job.seed,startSeat:job.start_seat,leaseToken,bestOf:job.best_of,attempt:claim.attempt,engineRevision:job.engine_revision,bots,
        games:prior.map(g=>({gameNumber:g.number,result:g.result,artifact:g.manifest})) }
    })
  }

  async function renewBotTournamentJob(jobId,leaseToken,leaseSeconds) {
    if (!integer(leaseSeconds,5,900)) throw invalid('Invalid simulation worker lease')
    const result = await pool.query(`UPDATE bot_sim_jobs j SET lease_until=clock_timestamp()+($3::int*interval '1 second')
      FROM bot_sim_tournaments t WHERE j.id=$1 AND j.lease_token=$2 AND j.lease_until>clock_timestamp()
      AND j.status='leased' AND t.id=j.tournament_id AND t.status='running'`,[jobId,leaseToken,leaseSeconds])
    return result.rowCount===1
  }

  async function publishBotTournamentPage(jobId,leaseToken,{gameNumber,pageNumber,artifact}) {
    if (!integer(gameNumber,1,gameLimit) || !integer(pageNumber,0,maxPages-1)) throw invalid('Invalid simulation replay page cursor')
    return transaction(pool,async db=>{
      const {rows:[job]} = await db.query(leasedJobQuery,[jobId,leaseToken])
      if (!job) throw leaseLost()
      const data=pageArtifact(job,gameNumber,pageNumber,artifact)
      const {rows:[existing]} = await db.query(`SELECT * FROM bot_sim_pages WHERE job_id=$1 AND game_number=$2 AND attempt=$3 AND page_number=$4`,[jobId,gameNumber,job.attempt,pageNumber])
      if (existing) {
        if (existing.sha256!==data.sha256 || existing.bytes!==data.bytes || existing.raw_bytes!==data.rawBytes
          || existing.first_cursor!==data.firstCursor || existing.frame_count!==data.frameCount) throw conflict('Replay page is already fixed')
        return {pageNumber}
      }
      const {rows:[progress]} = await db.query(`SELECT
        (SELECT count(*)::int FROM bot_sim_games WHERE job_id=$1) AS games,
        (SELECT count(*)::int FROM bot_sim_pages WHERE job_id=$1 AND game_number=$2 AND attempt=$3) AS pages`,[jobId,gameNumber,job.attempt])
      if (gameNumber!==progress.games+1 || pageNumber!==progress.pages) throw conflict('Unexpected replay page sequence')
      await db.query(`INSERT INTO bot_sim_pages(job_id,game_number,attempt,page_number,object_key,sha256,bytes,raw_bytes,first_cursor,frame_count)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[jobId,gameNumber,job.attempt,pageNumber,data.key,data.sha256,data.bytes,data.rawBytes,data.firstCursor,data.frameCount])
      return {pageNumber}
    })
  }

  async function checkpointBotTournamentGame(jobId,leaseToken,{gameNumber,result,artifact}) {
    if (!integer(gameNumber,1,gameLimit) || !object(result) || ![0,1,null].includes(result.winner) || JSON.stringify(result).length>80*1024
      || !object(artifact) || artifact.gameId!==canonicalGameId(jobId,gameNumber) || artifact.encoding!=='zstd'
      || !integer(artifact.pageCount,1,maxPages) || !integer(artifact.frameCount,1,2000000) || !integer(artifact.decisionCount,0,2000000)
      || typeof artifact.basePolicy!=='string' || artifact.basePolicy.length>120) throw invalid('Simulation checkpoint is invalid')
    return transaction(pool,async db=>{
      const {rows:[job]} = await db.query(leasedJobQuery,[jobId,leaseToken])
      if (!job) throw leaseLost()
      const {rows:prior} = await db.query('SELECT number,winner,result,manifest FROM bot_sim_games WHERE job_id=$1 ORDER BY number',[jobId])
      const existing=prior.find(game=>game.number===gameNumber)
      if (existing) {
        if (existing.winner!==result.winner || existing.manifest.pageCount!==artifact.pageCount || existing.manifest.frameCount!==artifact.frameCount) {
          throw conflict('Simulation checkpoint is already fixed')
        }
        return {completed:false,gameNumber}
      }
      if (gameNumber!==prior.length+1) throw conflict('Unexpected simulation game sequence')
      const {rows:[pages]} = await db.query(`SELECT count(*)::int AS count,coalesce(sum(frame_count),0)::int AS frames
        FROM bot_sim_pages WHERE job_id=$1 AND game_number=$2 AND attempt=$3`,[jobId,gameNumber,job.attempt])
      if (pages.count!==artifact.pageCount || pages.frames!==artifact.frameCount) throw conflict('Simulation replay pages are incomplete')
      await db.query(`INSERT INTO bot_sim_games(job_id,number,attempt,winner,result,manifest) VALUES($1,$2,$3,$4,$5,$6)`,
        [jobId,gameNumber,job.attempt,result.winner,result,artifact])
      const winsNeeded=(job.best_of+1)/2
      const completed=result.winner!==null && prior.filter(row=>row.winner===result.winner).length+1>=winsNeeded
      if (completed) await finishJob(db,job,result.winner)
      return {completed,gameNumber}
    })
  }

  async function finishJob(db,job,winner) {
    const {rows:[t]} = await db.query('SELECT status FROM bot_sim_tournaments WHERE id=$1 FOR UPDATE',[job.tournament_id])
    if (t.status!=='running') throw leaseLost()
    await db.query(`UPDATE bot_sim_jobs SET status='finished',winner=$2,worker_id=NULL,lease_token=NULL,lease_until=NULL WHERE id=$1`,[job.id,winner])
    const remaining=await db.query(`SELECT 1 FROM bot_sim_jobs WHERE tournament_id=$1 AND round_number=$2 AND status<>'finished' LIMIT 1`,[job.tournament_id,job.round_number])
    if (remaining.rowCount) return
    await db.query(`UPDATE bot_sim_rounds SET status='finished',finished_at=clock_timestamp() WHERE tournament_id=$1 AND number=$2`,[job.tournament_id,job.round_number])
    if (job.round_number===finals) {
      await db.query(`UPDATE bot_sim_tournaments SET status='finished',finished_at=clock_timestamp() WHERE id=$1`,[job.tournament_id])
    } else {
      await db.query(`UPDATE bot_sim_tournaments SET status='preparing',preparation_started_at=statement_timestamp(),
        preparation_ends_at=statement_timestamp()+interval '10 minutes' WHERE id=$1`,[job.tournament_id])
    }
  }

  async function failBotTournamentJob(jobId,leaseToken,errorCode) {
    if (typeof errorCode!=='string' || !/^[a-z0-9_]{1,50}$/i.test(errorCode)) errorCode='simulation_failed'
    return transaction(pool,async db=>{
      const {rows:[job]}=await db.query(leasedJobQuery,[jobId,leaseToken])
      if (!job) return false
      if (job.attempt>=maxJobAttempts || errorCode==='game_limit') await stopRound(db,job,errorCode)
      else await db.query(`UPDATE bot_sim_jobs SET status='pending',error_code=$2,worker_id=NULL,lease_token=NULL,lease_until=NULL,
        available_at=clock_timestamp()+interval '3 seconds' WHERE id=$1`,[jobId,errorCode])
      return true
    })
  }

  async function getRoundGames(id,round,actor,{after,limit=50,botId,opponentBotId}={}) {
    await tournament(pool,id,actor)
    if (!integer(round,1,finals)) throw notFound('Round')
    const {rows:[roundState]}=await pool.query('SELECT status FROM bot_sim_rounds WHERE tournament_id=$1 AND number=$2',[id,round])
    if (!roundState) throw notFound('Round')
    // Leased matches can publish out of ordinal order until all matches finish.
    const cursorMode=roundState.status==='finished'?'stable':'live'
    const cursor=after && /^(\d{1,6})\.(\d{1,2})$/.exec(after)
    if ((after && !cursor) || !integer(limit,1,100)) throw invalid('Invalid replay index pagination')
    const [bot,opponent]=seriesFilter({botId,opponentBotId})
    const {rows}=await pool.query(listGamesQuery+` WHERE j.tournament_id=$1 AND j.round_number=$2 AND (j.ordinal,game.number)>($3::int,$4::int)
      AND ($6::uuid IS NULL OR $6::uuid IN (j.bot_a,j.bot_b)) AND ($7::uuid IS NULL OR $7::uuid IN (j.bot_a,j.bot_b))
      ORDER BY j.ordinal,game.number LIMIT $5`,[id,round,Number(cursor?.[1] ?? 0),Number(cursor?.[2] ?? 0),limit+1,bot,opponent])
    const final=rows[limit-1]
    return { games:rows.slice(0,limit).map(publicGame),nextCursor:rows.length>limit?`${final.ordinal}.${final.game_number}`:null,cursorMode }
  }

  async function findGame(id,gameId,actor) {
    await tournament(pool,id,actor)
    const {jobId,gameNumber}=decodeGameId(gameId)
    const {rows:[game]}=await pool.query(listGamesQuery+` WHERE j.tournament_id=$1 AND j.id=$2 AND game.number=$3`,[id,jobId,gameNumber])
    if (!game) throw notFound('Game')
    return game
  }

  async function getGame(id,gameId,actor,{signDownload}={}) {
    const game=await findGame(id,gameId,actor)
    const {rows}=await pool.query(`SELECT * FROM bot_sim_pages WHERE job_id=$1 AND game_number=$2 AND attempt=$3 ORDER BY page_number`,
      [game.id,game.game_number,game.completed_attempt ?? game.attempt])
    const pages=rows.map(page=>pagePublic(id,gameId,page))
    if (signDownload && game.manifest) {
      const signable=rows.slice(0,maxSignedPages)
      for (let offset=0;offset<signable.length;offset+=signBatchSize) {
        const urls=await Promise.all(signable.slice(offset,offset+signBatchSize).map(row=>signDownload(row.object_key)))
        for (const [index,url] of urls.entries()) if (url) pages[offset+index].artifact.signedDownloadUrl=url
      }
    }
    return {...publicGame(game),pages}
  }

  async function getGameReproduction(id,gameId,actor) {
    const game=await findGame(id,gameId,actor)
    const {rows:[job]}=await pool.query(`SELECT j.seed,t.engine_revision,t.best_of,r.status AS round_status
      FROM bot_sim_jobs j JOIN bot_sim_rounds r ON (r.tournament_id,r.number)=(j.tournament_id,j.round_number)
      JOIN bot_sim_tournaments t ON t.id=j.tournament_id WHERE j.id=$1`,[game.id])
    if (job.round_status!=='finished') throw conflict('Reproduction is available only after a round finishes successfully')
    if (!game.manifest) throw notFound('Archived game')
    const bots=await frozenBotVersions(pool,id,game.round_number,[game.a_id,game.b_id])
    const {rows}=await pool.query('SELECT number,result,manifest FROM bot_sim_games WHERE job_id=$1 AND number<=$2 ORDER BY number',
      [game.id,game.game_number])
    const archived={jobId:game.id,seed:job.seed,startSeat:game.start_seat,bestOf:job.best_of,bots,
      games:rows.map(row=>({gameNumber:row.number,result:row.result,artifact:row.manifest}))}
    let inputs
    try { inputs=reproduceGameInputs(archived,game.game_number) } catch { throw unavailable() }
    return { version:1,gameId:canonicalGameId(game.id,game.game_number),engineRevision:job.engine_revision,
      basePolicy:game.manifest.basePolicy,bots:jobBots(game),...inputs }
  }

  async function getGamePage(id,gameId,actor,pageNumber,sha256) {
    const game=await findGame(id,gameId,actor)
    if (!integer(pageNumber,0,maxPages-1) || (sha256 && !shaPattern.test(sha256))) throw notFound('Replay page')
    const {rows:[page]}=await pool.query(`SELECT * FROM bot_sim_pages WHERE job_id=$1 AND game_number=$2 AND attempt=$3 AND page_number=$4`,
      [game.id,game.game_number,game.completed_attempt ?? game.attempt,pageNumber])
    if (!page || (sha256 && page.sha256!==sha256)) throw notFound('Replay page')
    return { ...pagePublic(id,gameId,page),objectKey:page.object_key }
  }

  return {claimBotTournamentJob,renewBotTournamentJob,publishBotTournamentPage,checkpointBotTournamentGame,failBotTournamentJob,getRoundGames,getGame,getGameReproduction,getGamePage}
}
