import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { createBotTournamentService } from './bot-tournaments-service.mjs'

const databaseUrl = process.env.PLAYMAT_TEST_DATABASE_URL
const testWithDb = (title, callback) => test(title, { skip: !databaseUrl }, async t => {
  const base = new pg.Pool({ connectionString: databaseUrl })
  const schema = 'test_bot_' + randomUUID().replaceAll('-', '')
  await base.query('CREATE SCHEMA ' + schema)
  const pool = new pg.Pool({ connectionString: databaseUrl, options: '-c search_path=' + schema })
  t.after(async () => {
    await pool.end()
    await base.query('DROP SCHEMA ' + schema + ' CASCADE')
    await base.end()
  })
  for (const name of ['schema','tournament-access','bot-tournaments-schema']) {
    await pool.query(await readFile(new URL(name + '.sql', import.meta.url), 'utf8'))
  }
  const service = createBotTournamentService(pool, {
    engineRevision: 'abc123',
    validateVersion: async ({ ruleset }) => { if (ruleset.invalid) throw Object.assign(new Error('Unsupported rule'), { status: 422 }) },
  })
  async function user(username, admin) {
    const accountId = randomUUID()
    await pool.query('INSERT INTO accounts(id,username,username_key,password_hash,tournament_admin) VALUES($1,$2,$2,\'fixture\',$3)', [accountId, username, admin])
    return { accountId, username, isAdmin: admin, browserSession: 'fixture' }
  }
  await callback({ service, pool, admin: await user('tester', true), second: await user('other', true), regular: await user('normal', false) })
})
const version = archetype => ({ deck: { main: [{ name: archetype === 'Burn' ? 'Mountain' : 'Island', count: 60 }], sideboard: [] }, ruleset: { archetype, rules: [] } })

async function prepare(service, admin, second) {
  const a = await service.createBot(admin, { name: 'Red', archetype: 'Burn' })
  const b = await service.createBot(second, { name: 'Blue', archetype: 'Control' })
  const av = await service.publishVersion(admin, a.id, version('Burn'))
  const bv = await service.publishVersion(second, b.id, version('Control'))
  const tournament = await service.createTournament(admin, { name: 'Pilot', bestOf: 3, capacity: 2, matchesPerPair: 2 })
  return { a, b, av, bv, tournament }
}

testWithDb('[BOT-AC-001, BOT-AC-002] prepares sealed entries and starts the complete roster once', async ({ service, pool, admin, second, regular }) => {
  const { a, b, av, bv, tournament } = await prepare(service, admin, second)
  await assert.rejects(service.createTournament(regular, {name:'Other'}), { status: 403 })
  await assert.rejects(service.getBot(second, a.id), { status: 404 })
  await assert.rejects(service.publishVersion(regular, a.id, version('Burn')), { status: 403 })
  await assert.rejects(service.publishVersion(admin, a.id, { ...version('Burn'), ruleset: { archetype:'Burn',invalid:true } }), { status: 422 })
  assert.equal((await service.getBot(admin, a.id)).versions.length, 1)
  await assert.rejects(service.enterTournament(second, tournament.id, { botId:a.id }), { status: 404 })
  await service.enterTournament(admin, tournament.id, { botId:a.id,versionId:av.versionId })
  await service.enterTournament(second, tournament.id, { botId:b.id,versionId:bv.versionId })
  assert.equal((await service.getTournament(tournament.id, admin)).status, 'draft')
  assert.deepEqual((await service.getTournament(tournament.id, admin)).entries.map(x => x.botId), [a.id])
  await assert.rejects(service.getTournament(tournament.id, null), { status: 404 })
  assert.equal(await service.claimBotTournamentJob('w1',60, 'abc123'), null)
  const replies = await Promise.allSettled([service.openTournament(admin, tournament.id), service.openTournament(second, tournament.id)])
  assert.equal(replies.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal((await service.getTournament(tournament.id, null)).status, 'running')
  assert.equal((await service.getRound(tournament.id, 1, null)).versions.length, 2)
  assert.equal((await pool.query('SELECT count(*)::int AS total FROM bot_sim_jobs')).rows[0].total, 2)
  assert.equal(await service.claimBotTournamentJob('candidate-worker',60,'candidate-revision'), null)
  const job = await service.claimBotTournamentJob('pinned-worker',60,tournament.engineRevision)
  assert.equal(job.engineRevision,tournament.engineRevision)
  assert.equal(job.attempt,1)
})

testWithDb('[BOT-AC-003, BOT-AC-004] resumes a lease, opens the preparation windows and scores the final', async ({ service, pool, admin, second }) => {
  const { a, b, tournament } = await prepare(service, admin, second)
  await service.openTournament(admin, tournament.id)
  assert.equal((await service.getTournament(tournament.id, null)).status, 'open')
  await Promise.all([service.enterTournament(admin, tournament.id, {botId:a.id}), service.enterTournament(second, tournament.id, {botId:b.id})])
  const expectedWinner = (await service.getRound(tournament.id, 1, null)).pairings[0].b
  const job = await service.claimBotTournamentJob('w1', 60, 'abc123')
  const id = job.jobId + '-g1'
  const sha256 = 'a'.repeat(64)
  const archive = (job, gameNumber) => ({ gameId:job.jobId + '-g' + gameNumber, encoding:'zstd',pageCount:1,frameCount:1,decisionCount:1,basePolicy:'test' })
  const record = (job, gameNumber) => ({ key:'bot-tournaments/' + [job.tournamentId,job.roundNumber,job.jobId,gameNumber,'0-' + sha256 + '.zst'].join('/'),sha256,bytes:1,rawBytes:1,firstCursor:0,frameCount:1,encoding:'zstd' })
  async function game(job, gameNumber, winner) {
    await service.publishBotTournamentPage(job.jobId, job.leaseToken, {gameNumber,pageNumber:0,artifact:record(job,gameNumber)})
    return service.checkpointBotTournamentGame(job.jobId,job.leaseToken,{gameNumber,result:{winner,turns:5},artifact:archive(job,gameNumber)})
  }
  await service.publishBotTournamentPage(job.jobId,job.leaseToken,{gameNumber:1,pageNumber:0,artifact:record(job,1)})
  const live = await service.getGame(tournament.id, id, null)
  assert.equal(live.status, 'running')
  assert.equal(live.pages.length, 1)
  assert.equal((await service.getRoundGames(tournament.id,1,null,{})).games[0].id,id)
  await game(job, 1, 0)
  await pool.query('UPDATE bot_sim_jobs SET lease_until=NOW()-interval \'1 second\' WHERE id=$1', [job.jobId])
  const retried = await service.claimBotTournamentJob('w2',60, 'abc123')
  assert.equal(retried.jobId, job.jobId)
  assert.equal(retried.games.length, 1)
  await assert.rejects(service.checkpointBotTournamentGame(job.jobId,job.leaseToken,{gameNumber:2,result:{winner:0,turns:5},artifact:archive(job,2)}), { code:'BOT_SIM_LEASE_LOST' })
  await game(retried, 2, 0)
  async function finishJobs(winner) {
    let job
    while ((job = await service.claimBotTournamentJob('w3',60, 'abc123'))) {
      await game(job,1,winner)
      await game(job,2,winner)
    }
  }
  await finishJobs(0)
  const draft = await service.getTournament(tournament.id,null)
  assert.equal(draft.status,'preparing')
  assert.ok(new Date(draft.preparationEndsAt) - Date.now() > 590_000)
  assert.deepEqual(draft.standings,[])
  const updated = await service.publishVersion(second,b.id,{...version('Control'),ruleset:{archetype:'Control',rules:[{id:'update'}]}})
  async function endPreparation() {
    await pool.query('UPDATE bot_sim_tournaments SET preparation_ends_at=NOW()-interval \'1 microsecond\' WHERE id=$1',[tournament.id])
    assert.equal(await service.tickBotTournaments(),1)
  }
  await endPreparation()
  const two = await service.getRound(tournament.id,2,null)
  assert.equal(two.versions.find(v=>v.botId === b.id).versionId,updated.versionId)
  await finishJobs(0)
  await endPreparation()
  await finishJobs(1)
  const finished = await service.getTournament(tournament.id,null)
  assert.equal(finished.status,'finished')
  assert.equal(finished.standings[0].botId,expectedWinner)
  assert.equal((await service.getGame(tournament.id,id,null)).status,'finished')
})

testWithDb('[BOT-AC-004] identifies a live replay index that needs a rescan when an earlier match publishes late', async ({ service, admin, second }) => {
  const { a, b, tournament } = await prepare(service, admin, second)
  const tournamentId = tournament.id
  await service.enterTournament(admin, tournamentId, {botId:a.id})
  await service.enterTournament(second, tournamentId, {botId:b.id})
  await service.openTournament(admin, tournamentId)

  const first = await service.claimBotTournamentJob('first-worker',60, 'abc123')
  const secondJob = await service.claimBotTournamentJob('second-worker',60, 'abc123')
  const gameId = (job, number) => job.jobId + '-g' + number
  const firstTwo = [gameId(first, 1),gameId(first, 2)]
  const secondTwo = [gameId(secondJob, 1),gameId(secondJob, 2)]
  const late = gameId(first, 3)
  async function publish(job, gameNumber) {
    const sha256 = 'a'.repeat(64)
    const key = `bot-tournaments/${tournamentId}/1/${job.jobId}/${gameNumber}/0-${sha256}.zst`
    await service.publishBotTournamentPage(job.jobId,job.leaseToken,{gameNumber,pageNumber:0,artifact:{
      key,sha256,bytes:1,rawBytes:1,firstCursor:0,frameCount:1,encoding:'zstd',
    }})
  }
  async function finish(job, gameNumber, winner) {
    await service.checkpointBotTournamentGame(job.jobId,job.leaseToken,{gameNumber,result:{winner,turns:5},artifact:{
      gameId:gameId(job,gameNumber),encoding:'zstd',pageCount:1,frameCount:1,decisionCount:1,basePolicy:'test',
    }})
  }
  for (const [job, gameNumber, winner] of [[first,1,0],[first,2,1],[secondJob,1,0]]) {
    await publish(job, gameNumber)
    await finish(job, gameNumber, winner)
  }
  await publish(secondJob, 2)

  const initial = await service.getRoundGames(tournamentId,1,null,{limit:3})
  assert.equal(initial.cursorMode,'live')
  assert.equal(initial.nextCursor,'2.1')
  assert.deepEqual(initial.games.map(x=>x.id),[...firstTwo,secondTwo[0]])

  await publish(first, 3)
  await finish(first, 3, 0)
  const resumed = await service.getRoundGames(tournamentId,1,null,{after:initial.nextCursor})
  assert.deepEqual(resumed.games.map(x=>x.id),[secondTwo[1]])
  assert.equal(resumed.cursorMode,'live')
  const rescanned = await service.getRoundGames(tournamentId,1,null,{})
  assert.deepEqual(rescanned.games.map(x=>x.id),[...firstTwo,late,...secondTwo])

  await finish(secondJob, 2, 0)
  const frozen = []
  const modes = []
  let after
  do {
    const page = await service.getRoundGames(tournamentId,1,null,{after,limit:2})
    frozen.push(...page.games.map(x=>x.id))
    modes.push(page.cursorMode)
    after = page.nextCursor
  } while (after)
  assert.deepEqual(frozen,[...firstTwo,late,...secondTwo])
  assert.deepEqual(modes,['stable','stable','stable'])
})

testWithDb('[BOT-AC-001, BOT-AC-003] permits a replacement pilot after a terminal technical failure', async ({service,pool,admin,second})=>{
  const {a,b,tournament}=await prepare(service,admin,second)
  await assert.rejects(service.createTournament(admin,{name:'Replacement'}),{status:409})
  await service.enterTournament(admin,tournament.id,{botId:a.id})
  await service.enterTournament(second,tournament.id,{botId:b.id})
  await service.openTournament(admin,tournament.id)
  const job=await service.claimBotTournamentJob('failed_worker',60, 'abc123')
  assert.equal(await service.failBotTournamentJob(job.jobId,job.leaseToken,'game_limit'),true)
  assert.equal((await service.getTournament(tournament.id,null)).status,'failed')
  assert.deepEqual(await service.getRoundGames(tournament.id,1,null,{}),{ games:[],nextCursor:null,cursorMode:'live' })
  assert.equal(await service.claimBotTournamentJob('new_worker',60, 'abc123'),null)
  await pool.query("CREATE UNIQUE INDEX bot_sim_single_pilot ON bot_sim_tournaments((1)) WHERE status <> 'finished'")
  const migration=await readFile(new URL('bot-tournaments-schema.sql',import.meta.url),'utf8')
  await pool.query(migration)
  await pool.query(migration)
  const replacement=await service.createTournament(admin,{name:'Replacement'})
  assert.notEqual(replacement.id,tournament.id)
  assert.equal(replacement.status,'draft')
  assert.equal((await service.listTournaments(null)).tournaments[0].id,tournament.id)
})
