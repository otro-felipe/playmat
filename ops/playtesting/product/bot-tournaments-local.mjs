import { randomUUID } from 'node:crypto'
import { isUuid, transaction } from './decks.mjs'
import {
  actorView, authorizePilotWrite, canonicalGameId, conflict, confrontation, decodeGameId, integer, invalid,
  notFound, pilotFormat, rankFinal, requirePilotActor, saveRulesetBotVersion, seriesFilter, unavailable, versionDetails, versionHeader,
  winnerBotId, winnerHeaders,
} from './bot-tournaments-model.mjs'
import { normalizeLocalTournament, packLocalReplay, replayDigest } from './bot-tournaments-local-model.mjs'
import { getLocalCardWinrates, saveLocalCardWinrates } from './bot-tournaments-local-winrates.mjs'

export function requireLocalUploader(actor) {
  requirePilotActor(actor,'tournaments:manage')
  requirePilotActor(actor,'library')
}

async function authorizeUploader(db,actor) {
  await authorizePilotWrite(db,actor,'tournaments:manage')
  await authorizePilotWrite(db,actor,'library')
}

const tournamentMeta = row => ({
  id:row.id,name:row.name,format:pilotFormat,capacity:row.entry_count,entryCount:row.entry_count,
  matchesPerPair:row.matches_per_pair,bestOf:3,engineRevision:row.engine_revision,
  source:'local',status:'finished',roundNumber:row.round_count,preparationEndsAt:null,
  createdAt:row.published_at,finishedAt:row.published_at,
})

const tournamentQuery = `SELECT t.*,(SELECT count(*)::int FROM bot_local_entries e
  WHERE e.tournament_id=t.id) AS entry_count FROM bot_local_tournaments t`

async function createOwnedEntries(db,accountId,tournamentId,uploadBots) {
  const {rows:[count]} = await db.query('SELECT count(*)::int AS bots FROM ruleset_bots WHERE account_id=$1',[accountId])
  let owned = count.bots
  const ids = new Map()
  for (const {id:localId,name,archetype} of uploadBots) {
    const {rows:[bot]} = await db.query(
      'SELECT id,archetype FROM ruleset_bots WHERE account_id=$1 AND lower(name)=lower($2) FOR UPDATE',[accountId,name],
    )
    if (bot && bot.archetype.toLowerCase()!==archetype.toLowerCase()) throw conflict('An account bot with this name has another archetype')
    if (!bot && owned>=20) throw conflict('This account already has 20 bots')
    const id = bot?.id ?? randomUUID()
    if (!bot) {
      await db.query('INSERT INTO ruleset_bots(id,account_id,name,archetype) VALUES($1,$2,$3,$4)',[id,accountId,name,archetype])
      owned++
    }
    await db.query('INSERT INTO bot_local_entries(tournament_id,bot_id,seat) VALUES($1,$2,$3)',[tournamentId,id,ids.size+1])
    ids.set(localId,id)
  }
  return ids
}

async function saveRound(db,tournamentId,round,ids) {
  const matches = round.matches
  await db.query(`INSERT INTO bot_local_series(tournament_id,round_number,id,bot_a,bot_b,match_number,winner,ordinal)
    SELECT $1,$2,id,a,b,match,winner,num FROM unnest($3::uuid[],$4::uuid[],$5::uuid[],$6::int[],$7::smallint[])
    WITH ORDINALITY m(id,a,b,match,winner,num)`,[tournamentId,round.number,matches.map(x=>x.id),
    matches.map(x=>ids.get(x.a)),matches.map(x=>ids.get(x.b)),matches.map(x=>x.matchNumber),matches.map(x=>x.winner)])
  const games = matches.flatMap(({id,games})=>games.map((game,index)=>({...game,id,number:index+1})))
  await db.query(`INSERT INTO bot_local_games(tournament_id,series_id,number,winner,turns,start_seat)
    SELECT $1,id,number,winner,turns,seat FROM unnest($2::uuid[],$3::smallint[],$4::smallint[],$5::int[],$6::smallint[])
    AS g(id,number,winner,turns,seat)`,[tournamentId,games.map(x=>x.id),games.map(x=>x.number),
    games.map(x=>x.winner),games.map(x=>x.turns),games.map(x=>x.startSeat)])
}

async function saveRoundVersions(db,tournamentId,round,ids,identities,engineRevision) {
  if (!round.versions?.length) return
  for (const payload of round.versions) {
    const bot = {...identities.get(payload.botId),id:ids.get(payload.botId)}
    const version = await saveRulesetBotVersion(db,bot,payload,engineRevision)
    await db.query('INSERT INTO bot_local_round_versions(tournament_id,round_number,bot_id,version_id) VALUES($1,$2,$3,$4)',
      [tournamentId,round.number,bot.id,version.id])
  }
}

async function entryRows(db,tournamentIds) {
  const {rows} = await db.query(`SELECT e.tournament_id,b.id AS "botId",b.name,b.archetype,v.version_id
    FROM bot_local_entries e JOIN ruleset_bots b ON b.id=e.bot_id JOIN bot_local_tournaments t ON t.id=e.tournament_id
    LEFT JOIN bot_local_round_versions v ON (v.tournament_id,v.round_number,v.bot_id)=(e.tournament_id,t.round_count,e.bot_id)
    WHERE e.tournament_id=ANY($1::uuid[]) ORDER BY e.seat`,[tournamentIds])
  return rows
}

const rosterEntry = ({botId,name,archetype,version_id}) => ({botId,name,archetype,...(version_id&&{versionId:version_id})})

async function pairingRows(db,tournamentIds,round=null) {
  const {rows} = await db.query(`SELECT tournament_id,bot_a,bot_b,count(*)::int AS total,count(*)::int AS completed,
    count(*) FILTER (WHERE winner=0)::int AS a_wins,count(*) FILTER (WHERE winner=1)::int AS b_wins,0 AS draws,
    sum(a_games)::int AS a_games,sum(b_games)::int AS b_games,sum(game_draws)::int AS game_draws
    FROM (SELECT m.tournament_id,CASE WHEN a.seat<b.seat THEN m.bot_a ELSE m.bot_b END AS bot_a,
      CASE WHEN a.seat<b.seat THEN m.bot_b ELSE m.bot_a END AS bot_b,
      CASE WHEN a.seat<b.seat THEN m.winner ELSE 1-m.winner END AS winner,m.ordinal,
      CASE WHEN a.seat<b.seat THEN g.seat_a ELSE g.seat_b END AS a_games,
      CASE WHEN a.seat<b.seat THEN g.seat_b ELSE g.seat_a END AS b_games,g.draws AS game_draws
      FROM bot_local_series m
      JOIN bot_local_tournaments t ON t.id=m.tournament_id
      JOIN bot_local_entries a ON (a.tournament_id,a.bot_id)=(m.tournament_id,m.bot_a)
      JOIN bot_local_entries b ON (b.tournament_id,b.bot_id)=(m.tournament_id,m.bot_b)
      CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.winner=0) AS seat_a,count(*) FILTER (WHERE x.winner=1) AS seat_b,
        count(*) FILTER (WHERE x.winner IS NULL) AS draws FROM bot_local_games x
        WHERE (x.tournament_id,x.series_id)=(m.tournament_id,m.id)) g
      WHERE m.tournament_id=ANY($1::uuid[]) AND m.round_number=coalesce($2,t.round_count)) normalized
    GROUP BY tournament_id,bot_a,bot_b ORDER BY min(ordinal)`,[tournamentIds,round])
  return rows
}

const gameQuery = `SELECT m.id,m.round_number,m.match_number,m.ordinal,g.number,g.winner,g.turns,g.start_seat,
  a.id AS a_id,a.name AS a_name,a.archetype AS a_archetype,va.version_id AS a_version,
  b.id AS b_id,b.name AS b_name,b.archetype AS b_archetype,vb.version_id AS b_version,
  r.frame_count,r.decision_count,r.base_policy,r.encoding,re.engine_revision
  FROM bot_local_series m JOIN bot_local_games g ON (g.tournament_id,g.series_id)=(m.tournament_id,m.id)
  JOIN ruleset_bots a ON a.id=m.bot_a JOIN ruleset_bots b ON b.id=m.bot_b
  LEFT JOIN bot_local_round_versions va ON (va.tournament_id,va.round_number,va.bot_id)=(m.tournament_id,m.round_number,m.bot_a)
  LEFT JOIN bot_local_round_versions vb ON (vb.tournament_id,vb.round_number,vb.bot_id)=(m.tournament_id,m.round_number,m.bot_b)
  LEFT JOIN bot_local_round_engines re ON (re.tournament_id,re.round_number)=(m.tournament_id,m.round_number)
  LEFT JOIN bot_local_replays r ON (r.tournament_id,r.series_id,r.game_number)=(m.tournament_id,m.id,g.number)`

function gameSummary(row) {
  const {id,number,round_number,match_number,ordinal,winner,turns,start_seat,frame_count} = row
  return {id:canonicalGameId(id,number),roundNumber:round_number,matchNumber:match_number,ordinal,
    gameNumber:number,source:'local',status:'finished',replayAvailable:frame_count!==null,attempt:1,
    bots:['a','b'].map(key=>({id:row[key+'_id'],name:row[key+'_name'],archetype:row[key+'_archetype'],versionId:row[key+'_version']})),
    result:{winner,turns,startSeat:start_seat,sideboardPlans:null},winnerBotId:winnerBotId(row)}
}

function pageSummary(tournamentId,gameId,row,encoding) {
  const path = `/api/playtesting/bot-tournaments/${tournamentId}/games/${gameId}/pages/${row.page_number}`
  const query = '?sha256='+row.sha256
  return {pageNumber:row.page_number,artifact:{url:path+query,downloadUrl:path+'/download'+query,
    encoding,sha256:row.sha256,bytes:row.bytes,rawBytes:row.raw_bytes,
    firstCursor:row.first_cursor,frameCount:row.frame_count}}
}

async function ownedGame(db,actor,tournamentId,gameId,lock=false) {
  if (!isUuid(tournamentId)) throw notFound('Game')
  const {jobId,gameNumber} = decodeGameId(gameId)
  const {rows:[game]} = await db.query(`SELECT g.series_id,g.number FROM bot_local_games g
    JOIN bot_local_tournaments t ON t.id=g.tournament_id
    WHERE g.tournament_id=$1 AND g.series_id=$2 AND g.number=$3 AND t.owner_id=$4`
    + (lock?' FOR UPDATE OF g':''),[tournamentId,jobId,gameNumber,actor.accountId])
  if (!game) throw notFound('Game')
  return [tournamentId,game.series_id,game.number]
}

export function createLocalBotTournaments(pool,store) {
  async function importTournament(actor,input) {
    requireLocalUploader(actor)
    const upload = normalizeLocalTournament(input)
    const digest = replayDigest(JSON.stringify(upload))
    return transaction(pool,async db=>{
      await authorizeUploader(db,actor)
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext('ruleset-bots'))",[actor.accountId])
      const {rows:[existing]} = await db.query('SELECT id,content_digest FROM bot_local_tournaments WHERE owner_id=$1 AND local_id=$2',
        [actor.accountId,upload.localId])
      if (existing && existing.content_digest!==digest) throw conflict('This local tournament is already published with different results')
      const id = existing?.id ?? randomUUID()
      if (!existing) {
        await db.query(`INSERT INTO bot_local_tournaments(id,owner_id,local_id,name,matches_per_pair,engine_revision,content_digest,round_count)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id,actor.accountId,upload.localId,upload.name,upload.matchesPerPair,
          upload.engineRevision,digest,upload.rounds.length])
        const bots = await createOwnedEntries(db,actor.accountId,id,upload.bots)
        const identities = new Map(upload.bots.map(bot=>[bot.id,bot]))
        for (const round of upload.rounds) {
          await saveRound(db,id,round,bots)
          if (round.engineRevision!==undefined) await db.query(`INSERT INTO bot_local_round_engines(tournament_id,round_number,engine_revision)
            VALUES($1,$2,$3)`,[id,round.number,round.engineRevision])
          await saveRoundVersions(db,id,round,bots,identities,round.engineRevision??upload.engineRevision)
          await saveLocalCardWinrates(db,id,round.number,round.cardWinrates,bots)
        }
      }
      return {tournamentId:id,source:'local',publicUrl:'/tournaments/bots/'+id,reused:!!existing}
    })
  }

  async function attachReplay(actor,tournamentId,gameId,input) {
    requireLocalUploader(actor)
    const coordinates = await ownedGame(pool,actor,tournamentId,gameId)
    if (!store) throw unavailable()
    const packed = await packLocalReplay(input)
    return transaction(pool,async db=>{
      await authorizeUploader(db,actor)
      await ownedGame(db,actor,tournamentId,gameId,true)
      const {rows:[existing]} = await db.query(`SELECT content_digest FROM bot_local_replays
        WHERE tournament_id=$1 AND series_id=$2 AND game_number=$3`,coordinates)
      if (existing && existing.content_digest!==packed.digest) throw conflict('This replay is already published with different content')
      if (!existing) {
        const key = `bot-tournaments/local/${coordinates.join('/')}/${packed.digest}.pages`
        try {
          await store.put(key,packed.bytes,replayDigest(packed.bytes),packed.bytes.length,
            {contentType:'application/octet-stream',contentEncoding:null})
        } catch { throw unavailable() }
        const {frameCount,decisionCount,basePolicy} = packed.artifact
        await db.query(`INSERT INTO bot_local_replays(tournament_id,series_id,game_number,
          object_key,content_digest,frame_count,decision_count,base_policy,encoding) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [...coordinates,key,packed.digest,frameCount,decisionCount,basePolicy,packed.encoding])
        const {pages} = packed
        await db.query(`INSERT INTO bot_local_replay_pages(tournament_id,series_id,game_number,page_number,
          byte_offset,bytes,raw_bytes,sha256,first_cursor,frame_count)
          SELECT $1,$2,$3,ordinal-1,offset_bytes,bytes,raw,hash,cursor,frames
          FROM unnest($4::int[],$5::int[],$6::int[],$7::text[],$8::int[],$9::int[])
          WITH ORDINALITY p(offset_bytes,bytes,raw,hash,cursor,frames,ordinal)`,
          [...coordinates,pages.map(p=>p.offset),pages.map(p=>p.bytes),pages.map(p=>p.rawBytes),pages.map(p=>p.sha256),
            pages.map(p=>p.firstCursor),pages.map(p=>p.frameCount)])
      }
      return {gameId:canonicalGameId(coordinates[1],coordinates[2]),replayAvailable:true}
    })
  }

  async function listTournaments() {
    const {rows} = await pool.query(tournamentQuery+' ORDER BY t.published_at DESC LIMIT 100')
    if (!rows.length) return []
    const ids = rows.map(row=>row.id)
    const [rosters,finals] = await Promise.all([entryRows(pool,ids),pairingRows(pool,ids)])
    return rows.map(row=>{
      const roster = rosters.filter(entry=>entry.tournament_id===row.id).map(({botId,name,archetype})=>({botId,name,archetype}))
      return {...tournamentMeta(row),winners:winnerHeaders(rankFinal(roster,
        finals.filter(pair=>pair.tournament_id===row.id).map(confrontation))),entries:roster}
    })
  }

  async function findTournament(id) {
    if (!isUuid(id)) return null
    const {rows:[row]} = await pool.query(tournamentQuery+' WHERE t.id=$1',[id])
    return row ?? null
  }

  async function getTournament(row,actor) {
    const id = row.id
    const [roster,final,result] = await Promise.all([
      entryRows(pool,[id]),
      pairingRows(pool,[id]),
      pool.query(`SELECT round_number AS number,count(*)::int AS total FROM bot_local_series
        WHERE tournament_id=$1 GROUP BY round_number ORDER BY round_number`,[id]),
    ])
    const rounds = result.rows.map(({number,total})=>({number,kind:number===row.round_count?'final':'practice',
      status:'finished',totalJobs:total,completedJobs:total,startedAt:null,finishedAt:null}))
    const entries = roster.map(rosterEntry)
    return {...tournamentMeta(row),entries,rounds,standings:rankFinal(entries,final.map(confrontation)),viewer:actorView(actor)}
  }

  async function getRound(row,round,{view='full',botId}={}) {
    if (!integer(round,1,row.round_count)) throw notFound('Round')
    if (!['full','summary'].includes(view)) throw invalid('Use full or summary for the round view')
    if (botId!==undefined) {
      if (!isUuid(botId)) throw invalid('Provide a valid bot ID')
      const enrolled = await pool.query('SELECT 1 FROM bot_local_entries WHERE tournament_id=$1 AND bot_id=$2',[row.id,botId])
      if (!enrolled.rowCount) throw notFound('Bot')
    }
    const [{rows:versions},pairs,{rows:[roundEngine]}] = await Promise.all([
      pool.query(`SELECT v.*,b.name,b.archetype FROM bot_local_round_versions rv
        JOIN ruleset_bot_versions v ON v.id=rv.version_id
        JOIN ruleset_bots b ON b.id=rv.bot_id
        JOIN bot_local_entries e ON (e.tournament_id,e.bot_id)=(rv.tournament_id,rv.bot_id)
        WHERE rv.tournament_id=$1 AND rv.round_number=$2 AND ($3::uuid IS NULL OR rv.bot_id=$3) ORDER BY e.seat`,
        [row.id,round,botId??null]),
      pairingRows(pool,[row.id],round),
      pool.query("SELECT engine_revision FROM bot_local_round_engines WHERE tournament_id=$1 AND round_number=$2",[row.id,round]),
    ])
    return {number:round,kind:round===row.round_count?'final':'practice',status:'finished',startedAt:null,finishedAt:null,
      source:'local',engineRevision:roundEngine?.engine_revision??row.engine_revision,baselinePolicy:null,settings:{format:pilotFormat,bestOf:3,
        matchesPerPair:row.matches_per_pair,openArchetypesGameOne:false},
    versions:view==='summary'?versions.map(versionHeader):await versionDetails(pool,versions),pairings:pairs.map(confrontation)}
  }

  async function getRoundGames(tournament,round,{after,limit=30,botId,opponentBotId}={}) {
    if (!integer(round,1,tournament.round_count)) throw notFound('Round')
    const tournamentId = tournament.id
    if (!integer(limit,1,100)) throw invalid('Provide a replay limit between 1 and 100')
    const [bot,opponent] = seriesFilter({botId,opponentBotId})
    let ordinal = 0, number = 0
    if (after) {
      const {jobId,gameNumber}=decodeGameId(after)
      const {rows:[cursor]} = await pool.query(`SELECT m.ordinal,g.number FROM bot_local_series m JOIN bot_local_games g
        ON (g.tournament_id,g.series_id)=(m.tournament_id,m.id)
        WHERE m.tournament_id=$1 AND m.round_number=$2 AND m.id=$3 AND g.number=$4`,[tournamentId,round,jobId,gameNumber])
      if (!cursor) throw invalid('Replay cursor does not belong to that round')
      ordinal=cursor.ordinal
      number=cursor.number
    }
    const {rows} = await pool.query(gameQuery+` WHERE m.tournament_id=$1 AND m.round_number=$2 AND (m.ordinal,g.number)>($3,$4)
      AND ($6::uuid IS NULL OR $6::uuid IN (m.bot_a,m.bot_b)) AND ($7::uuid IS NULL OR $7::uuid IN (m.bot_a,m.bot_b))
      ORDER BY m.ordinal,g.number LIMIT $5`,[tournamentId,round,ordinal,number,limit+1,bot,opponent])
    const games = rows.slice(0,limit).map(gameSummary)
    return {games,nextCursor:rows.length>limit?games.at(-1).id:null}
  }

  async function getGame(row,gameId) {
    const {jobId,gameNumber} = decodeGameId(gameId)
    const args = [row.id,jobId,gameNumber]
    const {rows:[game]} = await pool.query(gameQuery+' WHERE m.tournament_id=$1 AND m.id=$2 AND g.number=$3',args)
    if (!game) throw notFound('Game')
    const summary = gameSummary(game)
    if (!summary.replayAvailable) return {...summary,artifact:null,pages:[]}
    const {rows:pages} = await pool.query(`SELECT * FROM bot_local_replay_pages
      WHERE tournament_id=$1 AND series_id=$2 AND game_number=$3 ORDER BY page_number`,args)
    return {...summary,artifact:{version:1,encoding:game.encoding,gameId,engineRevision:game.engine_revision??row.engine_revision,pageCount:pages.length,
      frameCount:game.frame_count,decisionCount:game.decision_count,basePolicy:game.base_policy},
    pages:pages.map(page=>pageSummary(row.id,gameId,page,game.encoding))}
  }

  async function getGamePage(tournamentId,gameId,page,sha256) {
    const {jobId,gameNumber} = decodeGameId(gameId)
    if (!integer(page,0,999)) throw notFound('Replay page')
    const {rows:[record]} = await pool.query(`SELECT p.*,r.object_key,r.encoding FROM bot_local_replay_pages p JOIN bot_local_replays r
      USING(tournament_id,series_id,game_number)
      WHERE p.tournament_id=$1 AND p.series_id=$2 AND p.game_number=$3 AND p.page_number=$4
        AND ($5::text IS NULL OR p.sha256=$5)`,[tournamentId,jobId,gameNumber,page,sha256])
    if (!record) throw notFound('Replay page')
    return {...pageSummary(tournamentId,gameId,record,record.encoding),objectKey:record.object_key,
      range:{offset:record.byte_offset,bytes:record.bytes}}
  }

  return {importTournament,attachReplay,listTournaments,findTournament,getTournament,getRound,getRoundGames,getGame,getGamePage,
    getCardWinrates:(row,round,options)=>getLocalCardWinrates(pool,row,round,options)}
}
