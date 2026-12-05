import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { zstdDecompressSync } from 'node:zlib'
import { engineResponses, runSeries, validateBotVersion } from './runner.mjs'
import { playTournamentJob } from './service.mjs'
import { createBotTournamentService } from '../product/bot-tournaments-service.mjs'

const engine = process.env.PLAYMAT_SOLVING_ENGINE
const read = async name => JSON.parse(await readFile(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'))

async function fixtureBots() {
  const decks = await read('decks')
  return Promise.all(['burn', 'uw'].map(async id => {
    const ruleset = await read(`${id}-v1`)
    const deck = Object.fromEntries(Object.entries(decks[id]).map(([zone, cards]) => [
      zone, Object.entries(cards).map(([name, count]) => ({ name, count })),
    ]))
    return { id, name: id, deck, ruleset, archetype: ruleset.archetype, versionId: id + '-v1' }
  }))
}

test('[BOT-AC-001, BOT-AC-003, BOT-AC-004] real Rust BO3 live pages reproduce the original decisions, winners and postboard information', {
  skip: !engine && 'Set PLAYMAT_SOLVING_ENGINE to the built release binary',
}, async t => {
  const bots = await fixtureBots()
  await Promise.all(bots.map(bot => validateBotVersion(bot)))
  const invalid = structuredClone(bots[0])
  invalid.deck.sideboard[0] = { name: 'Nonexistent Test Fixture Card', count: 1 }
  await assert.rejects(validateBotVersion(invalid), { status: 422 })
  await assert.rejects(validateBotVersion({ ...bots[0],
    deck: { ...bots[0].deck, sideboard: [{ name: 'Nonexistent Test Fixture Card', count: 1 }] },
    ruleset: { ...bots[0].ruleset, sideboard: [] },
  }), /outside the Rust verified card pool/)
  const job = {
    jobId: 'test-job', tournamentId: 'test-tournament', roundNumber: 1, matchNumber: 1,
    leaseToken: 'fixture-lease', seed: '-9223372036854775808', startSeat: 0, bestOf: 3, bots,
    engineRevision: 'local-test',
  }
  const games = [], pages = new Map(), objects = new Map()
  const service = {
    async renewBotTournamentJob() { return true },
    async publishBotTournamentPage(_jobId, _token, { gameNumber, pageNumber, artifact }) {
      assert.equal(games.length, gameNumber - 1, 'live artifacts precede final game checkpoint')
      assert.equal(pageNumber, pages.get(gameNumber)?.length ?? 0)
      assert(objects.has(artifact.key))
      const current = pages.get(gameNumber) ?? []
      current.push(artifact)
      pages.set(gameNumber, current)
    },
    async checkpointBotTournamentGame(_jobId, _token, game) { games.push(game) },
    async failBotTournamentJob(_jobId, _token, code) { assert.fail(`Unexpected failed series: ${code}`) },
  }
  const store = {
    async put(key, bytes, sha, size, encoding) {
      assert.equal(encoding.contentType, 'application/zstd')
      assert.equal(encoding.contentEncoding, null)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sha)
      assert.equal(size, bytes.length)
      objects.set(key, bytes)
    },
  }
  const start = performance.now()
  const metrics = []
  const result = await playTournamentJob(job, {
    service, store, engineRevision: job.engineRevision, signal: new AbortController().signal,
    logger: { info(_label, detail) { metrics.push(JSON.parse(detail)) } },
  })
  const duration = performance.now() - start
  assert(games.length >= 2)
  assert.equal(result.wins[result.winner], 2)
  const traced = await runSeries(job, {
    async adapter({ gameNumber, request }) {
      let response
      for await (const message of engineResponses([request])) response = message
      const game = games[gameNumber - 1]
      assert.equal(response.winner, game.result.winner)
      assert.equal(response.turns, game.result.turns)
      assert.equal(response.decision_count, game.artifact.decisionCount)
      const blocks = pages.get(gameNumber).map(page => JSON.parse(zstdDecompressSync(objects.get(page.key))))
      assert.equal(blocks.flatMap(page => page.events).length, game.artifact.frameCount)
      assert.deepEqual(blocks.flatMap(page => page.decisions), response.decisions)
      assert.deepEqual(blocks.flatMap(page => page.spellManaPayments ?? []), response.spell_mana_payments ?? [])
      assert.equal(blocks[0].events[0].view.players.length, 2)
      const opening = blocks[0].events[0].view
      for (const player of opening.players) {
        assert.equal(Object.keys(opening.watchedHands[player.playerId]).length, 7)
      }
      const mulligans = response.decisions.filter(item => item.decision === 'mulligan')
      assert(mulligans.length > 0)
      for (const item of mulligans) assert.equal(item.observation.archetype_basis, gameNumber === 1 ? 'unknown' : 'declared')
      return { result: response, artifact: {} }
    },
    async checkpoint() {},
  })
  assert.deepEqual(result, traced)
  const compressedBytes = [...objects.values()].reduce((size, bytes) => size + bytes.length, 0)
  assert.equal(metrics.length, 1)
  assert.deepEqual([metrics[0].games, metrics[0].pages, metrics[0].compressedBytes],
    [games.length, objects.size, compressedBytes])
  assert(metrics[0].durationMs > 0)
  assert(metrics[0].pagePublicationMs >= 0)
  t.diagnostic(`BO3 captured ${games.length} games, ${objects.size} pages and ${compressedBytes} compressed bytes in ${Math.round(duration)} ms with no network`)
})

const databaseUrl = process.env.PLAYMAT_TEST_DATABASE_URL
test('[BOT-AC-003, BOT-AC-004] Playmat Postgres freezes, resumes and publishes a real Rust tournament replay', {
  skip: (!engine || !databaseUrl) && 'Set PLAYMAT_SOLVING_ENGINE and PLAYMAT_TEST_DATABASE_URL',
}, async t => {
  const { Pool } = createRequire(new URL('../product/package.json', import.meta.url))('pg')
  const base = new Pool({ connectionString: databaseUrl })
  const schema = 'real_bot_' + randomUUID().replaceAll('-', '')
  await base.query('CREATE SCHEMA ' + schema)
  const pool = new Pool({ connectionString: databaseUrl, options: '-c search_path=' + schema })
  t.after(async () => {
    await pool.end()
    await base.query('DROP SCHEMA ' + schema + ' CASCADE')
    await base.end()
  })
  for (const name of ['schema', 'tournament-access', 'bot-tournaments-schema']) {
    await pool.query(await readFile(new URL('../product/' + name + '.sql', import.meta.url), 'utf8'))
  }
  const engineRevision = 'integration-test'
  const service = createBotTournamentService(pool, { validateVersion: validateBotVersion, engineRevision })
  const admin = { accountId: randomUUID(), username: 'integration-test', isAdmin: true, browserSession: 'fixture' }
  await pool.query(`INSERT INTO accounts(id,username,username_key,password_hash,tournament_admin)
    VALUES($1,$2,$2,'fixture',true)`, [admin.accountId, admin.username])
  const tournament = await service.createTournament(admin, { name: 'Integration fixture', bestOf: 3, capacity: 2, matchesPerPair: 1 })
  for (const input of await fixtureBots()) {
    const registered = await service.createBot(admin, { name: input.name, archetype: input.archetype })
    const version = await service.publishVersion(admin, registered.id, input)
    await service.enterTournament(admin, tournament.id, { botId: registered.id, versionId: version.versionId })
  }
  assert.equal(await service.claimBotTournamentJob('integration-worker', 90, engineRevision), null)
  await service.openTournament(admin, tournament.id)
  await pool.query('UPDATE bot_sim_jobs SET seed=16481237 WHERE tournament_id=$1', [tournament.id])
  const job = await service.claimBotTournamentJob('integration-worker', 90, engineRevision)
  const objects = new Map()
  const store = {
    async put(key, bytes) { objects.set(key, bytes) },
  }
  // Interrupt immediately after committing game one and expire only this fixture lease.
  const crash = new AbortController()
  const intercepted = {
    ...service,
    async checkpointBotTournamentGame(id, token, game) {
      const result = await service.checkpointBotTournamentGame(id, token, game)
      if (game.gameNumber === 1) crash.abort(new Error('fixture interruption'))
      return result
    },
  }
  await assert.rejects(playTournamentJob(job, { service: intercepted, store, engineRevision, signal: crash.signal }), /fixture interruption/)
  const first = await service.getGame(tournament.id, job.jobId + '-g1', null)
  assert.equal(first.status, 'finished')
  for (const { pageNumber, artifact } of first.pages) {
    const file = await service.getGamePage(tournament.id, first.id, null, pageNumber, artifact.sha256)
    assert(objects.has(file.objectKey))
    assert.equal(createHash('sha256').update(objects.get(file.objectKey)).digest('hex'), artifact.sha256)
  }
  await pool.query("UPDATE bot_sim_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", [job.jobId])
  const retry = await service.claimBotTournamentJob('integration-worker-retry', 90, engineRevision)
  assert.equal(retry.jobId, job.jobId)
  assert.equal(retry.games.length, 1)
  const result = await playTournamentJob(retry, { service, store, engineRevision, signal: new AbortController().signal })
  assert.equal(result.wins[result.winner], 2)
  const fromPublic = await service.getRoundGames(tournament.id, 1, null)
  assert.equal(fromPublic.games.filter(game => game.result.winner != null).length, result.wins[0] + result.wins[1])
  assert.equal((await service.getTournament(tournament.id, null)).status, 'preparing')
  assert.deepEqual((await service.getGame(tournament.id, first.id, null)).pages, first.pages)
  const reproduction = await service.getGameReproduction(tournament.id, first.id, null)
  assert.equal(reproduction.request.native_replay_spectator, true)
  const archivedDecisions = []
  for (const { pageNumber, artifact } of first.pages) {
    const file = await service.getGamePage(tournament.id, first.id, null, pageNumber, artifact.sha256)
    archivedDecisions.push(...JSON.parse(zstdDecompressSync(objects.get(file.objectKey))).decisions)
  }
  const reproducedDecisions = []
  let reproducedResult
  for await (const row of engineResponses([reproduction.request])) {
    if (row.native_decision) reproducedDecisions.push(row.native_decision)
    else if (!row.native_frame) reproducedResult = row
  }
  assert(archivedDecisions.length > 0)
  assert.deepEqual(reproducedDecisions, archivedDecisions)
  assert.equal(reproducedResult?.winner, first.result.winner)
  t.diagnostic(`Rust replay checkpoint recovered as attempt ${retry.attempt}; published ${fromPublic.games.length} games and ${objects.size} identical hashed pages`)
})
