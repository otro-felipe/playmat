import { pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { isUuid, ProductError, transaction } from './decks.mjs'
import { conflict, invalid, notFound, saveRulesetBotVersion } from './bot-tournaments-model.mjs'
import { importBytes, normalizeLocalTournament, replayDigest } from './bot-tournaments-local-model.mjs'

const coordinate = (round, botId) => `${round}:${botId}`

export async function backfillLocalTournamentStrategies(pool,tournamentId,localId,input,{apply=false}={}) {
  if (!isUuid(tournamentId) || !isUuid(localId)) throw invalid('Provide the public tournament ID and original local ID')
  const upload = normalizeLocalTournament(input)
  if (upload.localId !== localId.toLowerCase()) throw invalid('The payload local ID differs from the expected local ID')
  if (upload.rounds.some(round=>!round.versions)) throw invalid('Provide frozen strategies for every round')
  const results = { ...upload, rounds:upload.rounds.map(({versions,cardWinrates,...round})=>round) }
  const digest = replayDigest(JSON.stringify(results))

  return transaction(pool,async db=>{
    if (!apply) await db.query('SET TRANSACTION READ ONLY')
    await db.query("SET LOCAL lock_timeout = '5s'")
    const {rows:[target]} = await db.query(`SELECT t.owner_id,t.local_id,t.content_digest,a.enabled
      FROM bot_local_tournaments t JOIN accounts a ON a.id=t.owner_id WHERE t.id=$1`,[tournamentId])
    if (!target) throw notFound('Local tournament')
    if (target.local_id !== upload.localId) throw conflict('The target tournament has another local ID')
    if (!target.enabled) throw conflict('The tournament owner is disabled')
    if (target.content_digest !== digest) throw conflict('The frozen scoreboard differs from the original import')
    if (apply) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext('ruleset-bots'))",[target.owner_id])
    }
    const {rows:entries} = await db.query(`SELECT e.seat,b.id,b.name,b.archetype,b.account_id
      FROM bot_local_entries e JOIN ruleset_bots b ON b.id=e.bot_id
      WHERE e.tournament_id=$1 ORDER BY e.seat`+(apply?' FOR UPDATE OF b':''),[tournamentId])
    const rosterMatches = entries.length===upload.bots.length && upload.bots.every((bot,index)=>{
      const entry = entries[index]
      return entry.seat===index+1 && entry.account_id===target.owner_id &&
        entry.name.toLowerCase()===bot.name.toLowerCase() && entry.archetype.toLowerCase()===bot.archetype.toLowerCase()
    })
    if (!rosterMatches) throw conflict('The tournament entries differ from the original owned roster')
    const bots = new Map(upload.bots.map((bot,index)=>[bot.id,entries[index]]))
    const snapshots = new Map(upload.rounds.flatMap(round=>round.versions.map(payload=>{
      const bot = bots.get(payload.botId)
      return [coordinate(round.number,bot.id),{bot,number:round.number,payload,revision:round.engineRevision??upload.engineRevision}]
    })))
    const {rows:existing} = await db.query(`SELECT l.round_number,l.bot_id,v.sha256 FROM bot_local_round_versions l
      JOIN ruleset_bot_versions v ON (v.bot_id,v.id)=(l.bot_id,l.version_id) WHERE l.tournament_id=$1`,[tournamentId])
    for (const row of existing) {
      const key = coordinate(row.round_number,row.bot_id)
      if (snapshots.get(key)?.payload.sha256 !== row.sha256) throw conflict('The tournament already links a different strategy')
      snapshots.delete(key)
    }
    for (const {bot,number,payload,revision} of apply?snapshots.values():[]) {
      const version = await saveRulesetBotVersion(db,bot,payload,revision)
      await db.query(`INSERT INTO bot_local_round_versions(tournament_id,round_number,bot_id,version_id)
        VALUES($1,$2,$3,$4)`,[tournamentId,number,bot.id,version.id])
    }
    return {tournamentId,rounds:upload.rounds.length,versions:existing.length+snapshots.size,
      existing:existing.length,inserted:apply?snapshots.size:0}
  })
}

async function runCommand(args) {
  const [mode,tournamentId,localId,...rest] = args
  let pool
  try {
    if (rest.length || !['check','apply'].includes(mode) || !isUuid(tournamentId) || !isUuid(localId)) {
      throw invalid('Usage: local-tournament-strategies.mjs check|apply <tournament-id> <local-id>')
    }
    if (!process.env.DATABASE_URL) throw new Error('Missing database connection')
    const chunks = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > importBytes) throw invalid('Local tournament payload exceeds its size limit')
      chunks.push(chunk)
    }
    let input
    try { input = JSON.parse(Buffer.concat(chunks,size)) }
    catch { throw invalid('Provide a local tournament JSON payload on stdin') }
    pool = new Pool({connectionString:process.env.DATABASE_URL,options:'-c search_path=playmat_product',
      max:1,connectionTimeoutMillis:5000})
    const result = await backfillLocalTournamentStrategies(pool,tournamentId,localId,input,{apply:mode==='apply'})
    console.log(JSON.stringify(result))
  } catch (error) {
    const issue = error instanceof ProductError?{error:error.message}:{error:'Database operation failed',
      ...(/^[0-9A-Z]{5}$/.test(error.code??'')&&{sqlstate:error.code})}
    console.error(JSON.stringify(issue))
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await runCommand(process.argv.slice(2))
