import { randomInt, randomUUID } from 'node:crypto'
import { isUuid, transaction } from './decks.mjs'
import {
  actorView, authorizePilotWrite, baselinePolicy, conflict, confrontation, integer, invalid, mayReadDraft, normalizeVersion,
  notFound, object, pilotFormat, rankFinal, requirePilotActor, saveRulesetBotVersion, textValue, unavailable, versionDetails,
  versionHeader, winnerHeaders,
} from './bot-tournaments-model.mjs'
import { createBotTournamentJobs } from './bot-tournaments-jobs.mjs'

const finals = 3
const versionSource = 'FROM ruleset_bot_versions v JOIN ruleset_bots b ON b.id=v.bot_id'
const candidateVersions = `SELECT v.*,b.name,b.archetype ${versionSource}`
const tournamentMeta = row => ({
  id:row.id,name:row.name,format:pilotFormat,capacity:row.capacity,matchesPerPair:row.matches_per_pair,bestOf:row.best_of,
  engineRevision:row.engine_revision,status:row.status,roundNumber:row.round_number,entryCount:row.entry_count,
  preparationEndsAt:row.preparation_ends_at,createdAt:row.created_at,finishedAt:row.finished_at,
})
const botMeta = row => ({
  id:row.id,name:row.name,archetype:row.archetype,latestVersionId:row.latest_version_id ?? null,
  latestVersionNumber:row.latest_version_number ?? null,
})

async function ownedBot(db, actor, id, lock = false) {
  if (!isUuid(id)) throw notFound('Bot')
  const {rows:[bot]} = await db.query('SELECT * FROM ruleset_bots WHERE id=$1 AND account_id=$2' + (lock ? ' FOR UPDATE' : ''), [id,actor.accountId])
  if (!bot) throw notFound('Bot')
  return bot
}

async function tournament(db, id, actor, lock = false) {
  if (!isUuid(id)) throw notFound('Tournament')
  const {rows:[row]} = await db.query(`SELECT t.* FROM bot_sim_tournaments t
    WHERE t.id=$1 AND (t.status<>'draft' OR $2)` + (lock ? ' FOR UPDATE OF t' : ''), [id,mayReadDraft(actor)])
  if (!row) throw notFound('Tournament')
  // A fresh query after acquiring the row lock sees entries committed by the preceding registrar.
  const {rows:[count]} = await db.query('SELECT count(*)::int AS entry_count FROM bot_sim_entries WHERE tournament_id=$1',[id])
  return {...row,...count}
}

async function pairingRows(db, ids, round) {
  const {rows} = await db.query(`SELECT tournament_id,bot_a,bot_b,count(*)::int AS total,
    COUNT(*) FILTER (WHERE status='finished')::int AS completed,
    COUNT(*) FILTER (WHERE status='finished' AND winner=0)::int AS a_wins,
    COUNT(*) FILTER (WHERE status='finished' AND winner=1)::int AS b_wins,
    COUNT(*) FILTER (WHERE status='finished' AND winner IS NULL)::int AS draws,
    coalesce(sum(g.a_games),0)::int AS a_games,coalesce(sum(g.b_games),0)::int AS b_games,
    coalesce(sum(g.game_draws),0)::int AS game_draws
    FROM bot_sim_jobs j CROSS JOIN LATERAL (SELECT COUNT(*) FILTER (WHERE winner=0) AS a_games,
      COUNT(*) FILTER (WHERE winner=1) AS b_games,COUNT(*) FILTER (WHERE winner IS NULL) AS game_draws
      FROM bot_sim_games g WHERE g.job_id=j.id) g
    WHERE tournament_id=ANY($1::uuid[]) AND round_number=$2
    GROUP BY tournament_id,bot_a,bot_b ORDER BY min(ordinal)`, [ids,round])
  return rows
}

async function pairings(db,id,round) {
  return (await pairingRows(db,[id],round)).map(confrontation)
}

async function freezeRound(db, t, round) {
  const entries = round === 1
    ? await db.query('SELECT bot_id,version_id FROM bot_sim_entries WHERE tournament_id=$1 ORDER BY seat', [t.id])
    : await db.query(`SELECT e.bot_id,coalesce(candidate.version_id,previous.version_id) AS version_id
        FROM bot_sim_entries e
        JOIN bot_sim_round_versions previous ON previous.tournament_id=e.tournament_id AND previous.bot_id=e.bot_id AND previous.round_number=$2
        LEFT JOIN bot_sim_round_submissions candidate ON candidate.tournament_id=e.tournament_id AND candidate.bot_id=e.bot_id
          AND candidate.round_number=$2+1
        WHERE e.tournament_id=$1 ORDER BY e.seat`,[t.id,round-1])
  if (entries.rowCount !== t.capacity) throw conflict('The tournament roster is incomplete')
  await db.query(`INSERT INTO bot_sim_rounds(tournament_id,number,status) VALUES($1,$2,'running')`, [t.id,round])
  const bots = entries.rows.map(row=>row.bot_id)
  await db.query(`INSERT INTO bot_sim_round_versions(tournament_id,round_number,bot_id,version_id)
    SELECT $1,$2,bot,version FROM unnest($3::uuid[],$4::uuid[]) data(bot,version)`, [t.id,round,bots,entries.rows.map(row=>row.version_id)])
  const ids = [], a = [], b = [], matches = [], seeds = [], starts = []
  for (let left=0;left<bots.length-1;left++) {
    for (let right=left+1;right<bots.length;right++) {
      const first = (left+right+round) % 2
      for (let match=1;match<=t.matches_per_pair;match++) {
        ids.push(randomUUID()); a.push(bots[left]); b.push(bots[right]); matches.push(match)
        seeds.push(randomInt(2147483647)); starts.push((first+match-1)%2)
      }
    }
  }
  await db.query(`INSERT INTO bot_sim_jobs(id,tournament_id,round_number,bot_a,bot_b,match_number,ordinal,seed,start_seat,status)
    SELECT id,$1,$2,a,b,match,num,seed,start_seat,'pending'
    FROM unnest($3::uuid[],$4::uuid[],$5::uuid[],$6::int[],$7::int[],$8::int[])
    WITH ORDINALITY j(id,a,b,match,seed,start_seat,num)`, [t.id,round,ids,a,b,matches,seeds,starts])
  await db.query(`UPDATE bot_sim_tournaments SET status='running',round_number=$2,preparation_started_at=NULL,preparation_ends_at=NULL WHERE id=$1`, [t.id,round])
}

export function createBotTournamentService(pool, {validateVersion = async()=>{ throw unavailable() },engineRevision='unknown'} = {}) {
  async function listBots(actor) {
    requirePilotActor(actor,'library')
    const {rows} = await pool.query(`SELECT b.*,latest.id AS latest_version_id,latest.number AS latest_version_number
      FROM ruleset_bots b LEFT JOIN LATERAL (SELECT id,number FROM ruleset_bot_versions v WHERE v.bot_id=b.id ORDER BY number DESC LIMIT 1) latest ON true
      WHERE b.account_id=$1 ORDER BY b.created_at,b.id`, [actor.accountId])
    return { bots:rows.map(botMeta),viewer:actorView(actor) }
  }

  async function getBot(actor,id) {
    requirePilotActor(actor,'library')
    const bot = await ownedBot(pool,actor,id)
    const {rows} = await pool.query(candidateVersions+' WHERE v.bot_id=$1 ORDER BY number DESC LIMIT 30', [id])
    return { ...botMeta({...bot,latest_version_id:rows[0]?.id,latest_version_number:rows[0]?.number}),versions:await versionDetails(pool,rows) }
  }

  async function createBot(actor, input) {
    requirePilotActor(actor,'library')
    const name = textValue(input?.name,'bot name')
    const archetype = textValue(input?.archetype,'archetype')
    return transaction(pool,async db=>{
      await authorizePilotWrite(db,actor,'library')
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext(\'ruleset-bots\'))',[actor.accountId])
      const {rows:[total]} = await db.query('SELECT count(*)::int AS bots FROM ruleset_bots WHERE account_id=$1',[actor.accountId])
      if (total.bots >= 20) throw conflict('This account already has 20 bots')
      const {rows:[bot]} = await db.query(`INSERT INTO ruleset_bots(id,account_id,name,archetype) VALUES($1,$2,$3,$4)
        ON CONFLICT DO NOTHING RETURNING *`, [randomUUID(),actor.accountId,name,archetype])
      if (!bot) throw conflict('A bot already uses that name in your account')
      return botMeta(bot)
    })
  }

  async function publishVersion(actor,id,input) {
    requirePilotActor(actor,'library')
    const bot = await ownedBot(pool,actor,id)
    const payload = normalizeVersion(input,bot.archetype,engineRevision)
    await validateVersion({...payload,name:bot.name,format:pilotFormat})
    return transaction(pool,async db=>{
      await authorizePilotWrite(db,actor,'library')
      await ownedBot(db,actor,id,true)
      // The round lock orders publication against the deadline even if validation ran concurrently.
      const preparation = await db.query(`SELECT t.id,t.round_number FROM bot_sim_tournaments t
        JOIN bot_sim_entries e ON e.tournament_id=t.id WHERE e.bot_id=$1 AND t.status='preparing' AND t.engine_revision=$2
        FOR SHARE OF t`,[id,engineRevision])
      const version = await saveRulesetBotVersion(db,bot,payload,engineRevision)
      const [published] = await versionDetails(db,[version])
      const active = preparation.rows[0]
      if (!active) return published
      const acceptance = await db.query(`INSERT INTO bot_sim_round_submissions(tournament_id,round_number,bot_id,version_id,submitted_at)
        SELECT id,round_number+1,$2,$3,statement_timestamp() FROM bot_sim_tournaments WHERE id=$1
        AND statement_timestamp()<=preparation_ends_at
        ON CONFLICT(tournament_id,round_number,bot_id) DO UPDATE SET version_id=excluded.version_id,submitted_at=excluded.submitted_at`,
        [active.id,id,version.id])
      return {...published, ...(acceptance.rowCount && {submission:{tournamentId:active.id,roundNumber:active.round_number+1}})}

    })
  }

  async function createTournament(actor,input) {
    requirePilotActor(actor,'tournaments:manage')
    if (!object(input)) throw invalid('Provide tournament settings')
    const name = textValue(input.name,'tournament name')
    const {capacity=4,matchesPerPair=25,bestOf=3,format=pilotFormat} = input
    if (format !== pilotFormat || !integer(capacity,2,8) || !integer(matchesPerPair,1,100) || ![1,3].includes(bestOf)) {
      throw invalid('Use Pioneer, two to eight bots, one to 100 series per pair, and BO1 or BO3')
    }
    const id = await transaction(pool,async db=>{
      await authorizePilotWrite(db,actor,'tournaments:manage')
      const {rows:[row]} = await db.query(`INSERT INTO bot_sim_tournaments(id,creator_account_id,name,capacity,matches_per_pair,best_of,engine_revision,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,'draft') ON CONFLICT DO NOTHING RETURNING id`,
        [randomUUID(),actor.accountId,name,capacity,matchesPerPair,bestOf,engineRevision])
      if (!row) throw conflict('There is already an active or drafted ruleset tournament')
      return row.id
    })
    return getTournament(id,actor)
  }

  async function listTournaments(actor) {
    const {rows} = await pool.query(`SELECT t.*,(SELECT count(*)::int FROM bot_sim_entries e WHERE e.tournament_id=t.id) AS entry_count
      FROM bot_sim_tournaments t WHERE t.status<>'draft' OR $1 ORDER BY t.created_at DESC LIMIT 100`,[mayReadDraft(actor)])
    // Rosters are public once round one has frozen them; winners need the finished final round.
    const started = rows.filter(row=>row.round_number>0).map(row=>row.id)
    const finished = rows.filter(row=>row.status==='finished').map(row=>row.id)
    const [entrants,outcomes] = await Promise.all([
      started.length ? pool.query(`SELECT e.tournament_id,b.id AS "botId",b.name,b.archetype FROM bot_sim_entries e
        JOIN ruleset_bots b ON b.id=e.bot_id WHERE e.tournament_id=ANY($1::uuid[]) ORDER BY e.seat`,[started]).then(result=>result.rows) : [],
      finished.length ? pairingRows(pool,finished,finals) : [],
    ])
    const tournaments = rows.map(row=>{
      const roster = entrants.filter(entry=>entry.tournament_id===row.id).map(({botId,name,archetype})=>({botId,name,archetype}))
      const winners = row.status==='finished'
        ? winnerHeaders(rankFinal(roster,outcomes.filter(pair=>pair.tournament_id===row.id).map(confrontation))) : []
      return {...tournamentMeta(row),winners,...(row.round_number>0 && {entries:roster})}
    })
    return {tournaments,viewer:actorView(actor)}
  }

  async function getTournament(id,actor) {
    const row = await tournament(pool,id,actor)
    const {rows:entryRows} = await pool.query(`SELECT b.id,b.name,b.archetype,b.account_id,e.version_id FROM bot_sim_entries e
      JOIN ruleset_bots b ON b.id=e.bot_id WHERE e.tournament_id=$1 AND ($2 OR b.account_id=$3) ORDER BY e.seat`,
      [id,row.round_number>0,actor?.accountId ?? null])
    const entries = entryRows.map(entry=>({ botId:entry.id,name:entry.name,archetype:entry.archetype,
      ...(entry.account_id === actor?.accountId && {versionId:entry.version_id}),
    }))
    const {rows:rounds} = await pool.query(`SELECT r.number,r.status,r.started_at AS "startedAt",r.finished_at AS "finishedAt",
      COUNT(j.id)::int AS "totalJobs",COUNT(j.id) FILTER(WHERE j.status='finished')::int AS "completedJobs"
      FROM bot_sim_rounds r LEFT JOIN bot_sim_jobs j ON j.tournament_id=r.tournament_id AND j.round_number=r.number
      WHERE r.tournament_id=$1 GROUP BY r.tournament_id,r.number ORDER BY r.number`,[id])
    const standings = row.status==='finished' ? rankFinal(entries,await pairings(pool,id,finals)) : []
    return {...tournamentMeta(row),entries,rounds:rounds.map(r=>({...r,kind:r.number===finals?'final':'practice'})),standings,viewer:actorView(actor)}
  }

  async function openTournament(actor,id) {
    await transaction(pool,async db=>{
      await authorizePilotWrite(db,actor,'tournaments:manage')
      const row = await tournament(db,id,actor,true)
      if (row.status!=='draft') throw conflict('Only a draft can open registration')
      if (row.entry_count===row.capacity) await freezeRound(db,row,1)
      else await db.query(`UPDATE bot_sim_tournaments SET status='open' WHERE id=$1`,[id])
    })
    return getTournament(id,actor)
  }

  async function enterTournament(actor,id,{botId,versionId}={}) {
    requirePilotActor(actor,'library')
    if (!isUuid(botId) || (versionId!==undefined && !isUuid(versionId))) throw invalid('Provide a valid bot and version ID')
    await transaction(pool,async db=>{
      await authorizePilotWrite(db,actor,'library')
      const bot = await ownedBot(db,actor,botId)
      const row = await tournament(db,id,actor,true)
      const {rows:[entry]} = await db.query('SELECT version_id FROM bot_sim_entries WHERE tournament_id=$1 AND bot_id=$2',[id,botId])
      if (!['draft','open'].includes(row.status)) {
        if (entry && (versionId===undefined || versionId===entry.version_id)) return
        throw conflict('Registration has closed')
      }
      const {rows:[version]} = await db.query(`SELECT id FROM ruleset_bot_versions
        WHERE bot_id=$1 AND engine_revision=$2 AND ($3::uuid IS NULL OR id=$3) ORDER BY number DESC LIMIT 1`,
        [botId,row.engine_revision,versionId ?? null])
      if (!version) throw notFound('Compatible version')
      if (!entry) {
        if (row.entry_count>=row.capacity) throw conflict('All seats are filled')
        const duplicate = await db.query(`SELECT 1 FROM bot_sim_entries e JOIN ruleset_bots b ON b.id=e.bot_id
          WHERE e.tournament_id=$1 AND lower(b.archetype)=lower($2)`,[id,bot.archetype])
        if (duplicate.rowCount) throw conflict('That archetype already has a registered bot')
      }
      await db.query(`INSERT INTO bot_sim_entries(tournament_id,bot_id,version_id,seat) VALUES($1,$2,$3,$4)
        ON CONFLICT(tournament_id,bot_id) DO UPDATE SET version_id=excluded.version_id`,[id,botId,version.id,row.entry_count+1])
      if (row.status==='open' && !entry && row.entry_count+1===row.capacity) await freezeRound(db,row,1)
    })
    return getTournament(id,actor)
  }

  async function getRound(id,round,actor,{view='full',botId}={}) {
    const t = await tournament(pool,id,actor)
    if (!integer(round,1,finals)) throw notFound('Round')
    if (view!=='full' && view!=='summary') throw invalid('Use full or summary for the round view')
    if (botId!==undefined && !isUuid(botId)) throw invalid('Provide a valid bot ID')
    const {rows:[r]} = await pool.query('SELECT * FROM bot_sim_rounds WHERE tournament_id=$1 AND number=$2',[id,round])
    if (!r) throw notFound('Round')
    const summary = view==='summary'
    const versionQuery = summary
      ? `SELECT v.bot_id,v.id,b.name,b.archetype,v.number,v.sha256,v.engine_revision ${versionSource}`
      : candidateVersions
    const {rows} = await pool.query(versionQuery+` JOIN bot_sim_round_versions rv ON rv.version_id=v.id
      JOIN bot_sim_entries e ON e.tournament_id=rv.tournament_id AND e.bot_id=v.bot_id
      WHERE rv.tournament_id=$1 AND rv.round_number=$2 AND ($3::uuid IS NULL OR rv.bot_id=$3) ORDER BY e.seat`,
      [id,round,botId ?? null])
    if (botId && !rows.length) throw notFound('Frozen bot version')
    return { number:round,kind:round===finals?'final':'practice',status:r.status,startedAt:r.started_at,finishedAt:r.finished_at,
      engineRevision:t.engine_revision,baselinePolicy,settings:{format:pilotFormat,bestOf:t.best_of,matchesPerPair:t.matches_per_pair,openArchetypesGameOne:false},
      versions:summary ? rows.map(versionHeader) : await versionDetails(pool,rows),pairings:await pairings(pool,id,round) }
  }

  async function tickBotTournaments() {
    return transaction(pool,async db=>{
      const {rows} = await db.query(`SELECT * FROM bot_sim_tournaments WHERE status='preparing' AND preparation_ends_at<=clock_timestamp()
        FOR UPDATE SKIP LOCKED`)
      for (const row of rows) await freezeRound(db,row,row.round_number+1)
      return rows.length
    })
  }

  return { listBots,getBot,createBot,publishVersion,listTournaments,getTournament,createTournament,openTournament,enterTournament,getRound,tickBotTournaments,
    ...createBotTournamentJobs(pool,{tournament,finals}) }
}
