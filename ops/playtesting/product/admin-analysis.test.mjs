import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import pg from 'pg'
import { createProduct } from './product.mjs'
import { projectReplayEvent } from './archive.mjs'
import { createAdminAnalyses, decisionCut, forkPrefix, liveStart, analysisFrame, segmentSeatMapper } from './admin-analysis.mjs'
import { pruneMatchHistory } from './history-retention.mjs'

const databaseUrl = process.env.PLAYMAT_TEST_DATABASE_URL
const issuer = 'https://playmat-analysis-fixture.example'
const resource = issuer + '/mcp'
const clientId = 'https://chatgpt.com/oauth/client.json'
const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect'
const verifier = 'fixture-verifier'.padEnd(64, '0')
const challenge = createHash('sha256').update(verifier).digest('base64url')
const password = 'synthetic-browser-password'
const P1 = randomUUID(), P2 = randomUUID(), CARD = randomUUID(), TOP = randomUUID()
const SANDBOX_PLAYERS = { ana: randomUUID(), bo: randomUUID() }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// ---- Fixture recording -----------------------------------------------------------------------------
const basis = { kind: 'fork-basis', version: 1, t: 1, basis: { gameNumber: 1, seed: 7, seats: [
  { seatKey: 'ana', playerId: P1, name: 'Ana' }, { seatKey: 'bo', playerId: P2, name: 'Bo' }] } }
const view = (turn, step = 'PRECOMBAT_MAIN') => ({ turn, step, phase: 'PRECOMBAT_MAIN', activePlayerName: 'Ana', priorityPlayerName: 'Ana',
  players: [{ name: 'Ana', playerId: P1, life: 20, handCount: 1, secretField: 'x' }, { name: 'Bo', playerId: P2, life: 20, handCount: 0 }] })
const input = (seq, seat, extra = {}) => ({ kind: 'input', seq, seat, t: seq * 10, input: { kind: 'uuid', ref: seq }, trace: 'hash-' + seq, ...extra })
const sourceRecords = [
  basis,
  { t: 2, view: view(1), hands: { Ana: { [CARD]: { id: CARD, name: 'Shock' } } },
    review: { seatViews: { [P1]: { myHand: { [CARD]: { id: CARD, name: 'Shock' } }, players: [{ playerId: P1, name: 'Ana', topCard: { id: TOP, name: 'Island' } }] } } } },
  input(1, 'ana'),
  { t: 3, log: { messageType: 'GAME', message: 'Ana casts Shock' } },
  { t: 4, view: view(1, 'END_TURN') },
  input(2, 'bo'),
  { t: 5, log: { messageType: 'GAME', message: 'Bo plays Mountain' } },
  { t: 6, view: view(2) },
]
const gz = records => gzipSync(records.map(record => JSON.stringify(record)).join('\n') + '\n')

async function fixture(t) {
  const replayDirectory = await mkdtemp(join(tmpdir(), 'playmat-analysis-'))
  const schema = 'test_' + randomUUID().replaceAll('-', '')
  const store = new Map()
  const engineCalls = []
  const analysisEngine = {
    async createFork(body) {
      engineCalls.push(body)
      return { tableId: randomUUID(), password: 'fork-password-' + body.segment, roomId: randomUUID(), gameId: body.mode === 'sandbox' ? randomUUID() : undefined,
        ...(body.mode === 'sandbox' ? { seats: body.seats.map(seat => ({ seatKey: seat.seatKey, playerId: SANDBOX_PLAYERS[seat.seatKey] })) } : {}) }
    },
    async status() { return { state: 'live', inputs: 3 } },
    async stop(forkId) { engineCalls.push({ stop: forkId }) },
    async pause() {},
    async sandboxEvents(forkId, seatKey, after, waitMs) { return { events: [{ seq: after + 1, method: 'gameUpdate', data: { seatKey } }], next: after + 1, waitMs } },
    async sandboxRpc(forkId, seatKey, body) { engineCalls.push({ rpc: body, seatKey }); return { result: true } },
    async deleteSandbox(forkId) { engineCalls.push({ deleted: forkId }) },
  }
  const product = await createProduct({ databaseUrl, schema, replayDirectory, store, publicUrl: issuer, insecureCookie: true,
    oauthClients: [{ clientId, redirectUri: redirect, name: 'Fixture client' }], analysisEngine })
  product.server.listen(0, '127.0.0.1')
  await once(product.server, 'listening')
  const pool = new pg.Pool({ connectionString: databaseUrl, options: '-c search_path=' + schema, max: 2 })
  t.after(async () => {
    await pool.end()
    product.server.close()
    product.server.closeAllConnections()
    await product.dropTestSchema()
    await product.close()
    await rm(replayDirectory, { recursive: true, force: true })
  })
  const endpoint = 'http://127.0.0.1:' + product.server.address().port
  const request = (path, fields = {}, form, method = form ? 'POST' : 'GET') => new Promise((resolve, reject) => {
    const headers = { Host: new URL(issuer).host, ...fields }
    const mime = headers['Content-Type'] ?? 'application/x-www-form-urlencoded'
    const payload = form && (mime === 'application/json' ? JSON.stringify(form) : new URLSearchParams(form).toString())
    if (form) {
      headers['Content-Type'] = mime
      headers['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = httpRequest(endpoint + path, { method, headers }, reply => {
      const chunks = []
      reply.on('data', chunk => chunks.push(chunk))
      reply.on('error', reject)
      reply.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: reply.statusCode, headers: reply.headers, text, json: () => JSON.parse(text) })
      })
    })
    req.on('error', error => reject(Object.assign(error, { message: error.message + ' ' + method + ' ' + path })))
    req.end(payload)
  })
  async function login(name) {
    await product.provisionHuman(name, password)
    const signedIn = await request('/login', {}, { username: name, password })
    assert.equal(signedIn.status, 303)
    return { Cookie: signedIn.headers['set-cookie'][0].split(';', 1)[0], Origin: issuer }
  }
  async function authorize(owner, scope, manageAnalyses) {
    const page = await request('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect,
      resource, code_challenge: challenge, code_challenge_method: 'S256', state: 'fixture-state', scope }), owner)
    const consent = /name="request" value="([a-f0-9-]{36})"/.exec(page.text)?.[1]
    const approved = await request('/oauth/authorize', owner, { request: consent, decision: 'allow', ...(manageAnalyses && { manageAnalyses: 'yes' }) })
    assert.equal(approved.status, 303)
    const code = new URL(approved.headers.location).searchParams.get('code')
    const token = await request('/oauth/token', {}, { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirect, code_verifier: verifier, resource })
    assert.equal(token.status, 200)
    return { Authorization: 'Bearer ' + token.json().access_token }
  }
  const call = (path, headers, body, method) => request('/api/playtesting' + path, body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' }, body, method)
  return { product, pool, store, engineCalls, replayDirectory, request, login, authorize, call }
}

async function archivedMatch(f, { players = [['Ana', P1, true], ['Bo', P2, true]], records = sourceRecords, status = 'completed' } = {}) {
  const matchId = randomUUID(), tableId = randomUUID(), gameId = randomUUID()
  const bytes = gz(records)
  const key = 'replays/v1/' + gameId + '/' + sha(bytes) + '.ndjson.gz'
  f.store.set(key, bytes)
  await f.pool.query(`INSERT INTO matches(id,table_id,name,format,wins_needed,started_at,ended_at,status) VALUES($1,$2,'Fixture','Pioneer',2,$3,$4,$5)`,
    [matchId, tableId, Date.now() - 5000, Date.now(), status])
  await f.pool.query(`INSERT INTO games(id,match_id,game_number,started_at,ended_at,status,archive_state,object_key,checksum,winner,result,turns,review_version)
    VALUES($1,$2,1,$3,$4,'completed','ready',$5,$6,'Ana','Ana won',2,NULL)`, [gameId, matchId, Date.now() - 5000, Date.now(), key, sha(bytes)])
  for (const [name, playerId, human] of players) {
    await f.pool.query('INSERT INTO game_players(game_id,engine_key,engine_name,human,player_id) VALUES($1,lower($2),$2,$3,$4)', [gameId, name, human, playerId])
  }
  return { matchId, tableId, gameId }
}

async function tournamentFor(f, { tableId, matchId }, organizer, status = 'playing') {
  const { rows: [cup] } = await f.pool.query(`INSERT INTO tournaments(name,format,organizer_id,template,cut,capacity,swiss_best_of,playoff_best_of,
    max_agents_per_owner,coaching,break_minutes,created_at,status) VALUES('Cup','Pioneer',$1,'attendance','none',8,3,3,8,false,5,$2,$3) RETURNING id`,
  [organizer, Date.now(), status])
  const entry = async name => (await f.pool.query(`INSERT INTO tournament_entries(tournament_id,owner_id,name,owner_name,engine_name,deck_id,deck_revision,deck_name)
    VALUES($1,$2,$3,'Organizer',$3,'deck',1,'Deck') RETURNING id`, [cup.id, organizer, name])).rows[0].id
  const { rows: [pairing] } = await f.pool.query(`INSERT INTO tournament_pairings(tournament_id,round_number,stage,number,best_of,entry_a,entry_b,table_id,match_id,opened_at,completed)
    VALUES($1,1,'swiss',1,3,$2,$3,$4,$5,$6,true) RETURNING id`, [cup.id, await entry('Ana'), await entry('Bo'), tableId, matchId, Date.now()])
  return { tournamentId: cup.id, pairingId: pairing.id }
}

async function staffSetup(f) {
  const staffBrowser = await f.login('StaffOne')
  const accountId = (await f.call('/me', staffBrowser)).json().accountId
  await f.product.setTournamentAdmins([accountId])
  const staff = await f.authorize(staffBrowser, 'history analyses:manage', true)
  return { staffBrowser, staff, accountId }
}

test('fork helpers cut inputs before the cursor and reject legacy and rollback prefixes', async () => {
  const { basis: found, inputs, total } = await forkPrefix(sourceRecords, 5)
  assert.equal(found.basis.seed, 7)
  assert.deepEqual(inputs.map(record => record.seq), [1])
  assert.equal(total, sourceRecords.length)
  assert.deepEqual((await forkPrefix(sourceRecords, 6)).inputs.map(record => record.seq), [1, 2])
  await assert.rejects(forkPrefix(sourceRecords.slice(1), 3), error => error.analysisCode === 'fork_unavailable_legacy')
  await assert.rejects(forkPrefix([...sourceRecords.slice(0, 3), { kind: 'rollback', turn: 1 }, ...sourceRecords.slice(3)], 6),
    error => error.analysisCode === 'fork_unsupported_rollback')
  assert.deepEqual((await forkPrefix([...sourceRecords.slice(0, 6), { kind: 'rollback', turn: 2 }], 5)).inputs.length, 1, 'a later rollback does not block an earlier cursor')
  await assert.rejects(forkPrefix(sourceRecords, 99), error => error.analysisCode === 'fork_cursor_out_of_range')
  // An entry cursor names the recorded action: the fork starts before the deciding seat's answers, not after them.
  const action = { kind: 'action', action: 'land', actorPlayerId: P2, turn: 2 }
  const decided = [...sourceRecords, input(3, 'ana'), { view: view(2, 'PRECOMBAT_MAIN') }, input(4, 'bo'), input(5, 'bo'),
    { log: { messageType: 'GAME', message: 'Bo plays Mountain' } }, action, input(6, 'bo'), { kind: 'action', action: 'activate', actorPlayerId: P2 }]
  assert.equal(decisionCut(decided, 13), 10, 'skip the log and frame back to the first of the seat\'s own run of inputs')
  assert.equal(decisionCut(decided, 15), 14, 'stop at the earlier action')
  assert.equal(decisionCut(decided, 9), 9, 'a frame cursor keeps the inputs strictly before it')
  assert.deepEqual((await forkPrefix(decided, 13)).inputs.map(record => record.seq), [1, 2, 3])
  assert.equal((await forkPrefix(decided, 13)).rawCut, 10)
  // A fork segment is a new game: its player IDs and pilot names map back to the source seats (never basis or inputs).
  const FORK_ANA = randomUUID()
  const map = segmentSeatMapper([{ seatKey: 'ana', playerId: FORK_ANA, name: 'pilot_one' }], [{ seatKey: 'ana', playerId: P1, name: 'Ana' }])
  const mapped = map({ t: 1, view: { players: [{ playerId: FORK_ANA, name: 'pilot_one' }] }, hands: { pilot_one: {} },
    log: { message: '<font>pilot_one</font> plays Mountain; pilot_onex stays' } })
  assert.deepEqual(mapped.view.players[0], { playerId: P1, name: 'Ana' })
  assert.deepEqual(Object.keys(mapped.hands), ['Ana'])
  assert.equal(mapped.log.message, '<font>Ana</font> plays Mountain; pilot_onex stays')
  const handOff = { kind: 'input', seq: 9, seat: 'ana', input: { seat: 0, action: 'HAND_OFF', string: '{"name":"pilot_one"}' } }
  assert.equal(map(handOff), handOff)
  // The archive scan resumes paused forks through the same hooks it archives them with.
  const hooks = createAdminAnalyses({ pool: null, archive: null, review: null, engine: {} })
  assert.equal(typeof hooks.forkArchive.resumePaused, 'function')
  hooks.close()
  assert.equal(liveStart([basis, input(1, 'ana', { replayed: true }), { view: view(1) }, input(2, 'bo')]), 2)
  assert.equal(liveStart([basis, { view: view(1) }]), 1)
  // Protected records never reach players, spectators or the analysis replay.
  for (const record of [basis, input(1, 'ana')]) {
    assert.equal(projectReplayEvent(record, 'ana'), null)
    assert.equal(analysisFrame(record, 0, []), null)
  }
  const frame = analysisFrame(sourceRecords[1], 1, [{ seatKey: 'ana', playerId: P1 }, { seatKey: 'bo', playerId: P2 }])
  assert.deepEqual(Object.keys(frame.hands), [P1])
  assert.equal(frame.knowledge[P1].topCard.id, TOP)
  assert.equal(frame.view.players[0].secretField, undefined)
})

test('staff analyses: permissions, visibility, entries, revisions, featured, frames and retention', { skip: !databaseUrl }, async t => {
  const f = await fixture(t)
  const { staffBrowser, staff, accountId } = await staffSetup(f)
  const noConsent = await f.authorize(staffBrowser, 'history', false)
  const ana = await f.login('Ana')
  const outsider = await f.login('Outsider')
  const tournament = await archivedMatch(f)
  const cup = await tournamentFor(f, tournament, accountId)
  const create = (headers, matchId = tournament.matchId, title = 'Final review') => f.call(`/matches/${matchId}/analyses`, headers, { title, model: 'claude-opus-5-5' })

  for (const denied of [noConsent, ana, staffBrowser]) assert.equal((await create(denied)).status, 403)
  const created = await create(staff)
  assert.equal(created.status, 201)
  const analysis = created.json()
  assert.equal(analysis.revision, 1)

  // A tournament analysis is public only after the tournament ended.
  assert.equal((await f.call(`/matches/${tournament.matchId}/analyses`)).status, 404)
  assert.equal((await f.call(`/analyses/${analysis.id}`, ana)).status, 404)
  assert.equal((await f.call(`/matches/${tournament.matchId}/analyses`, staffBrowser)).status, 200)
  const board = async headers => (await f.call(`/tournaments/${cup.tournamentId}`, headers)).json().pairings.find(p => p.id === cup.pairingId)
  assert.equal((await board()).analysisCount, 0)
  assert.equal((await board(staffBrowser)).analysisCount, 1)
  await f.pool.query("UPDATE tournaments SET status='finished' WHERE id=$1", [cup.tournamentId])
  const listed = (await f.call(`/matches/${tournament.matchId}/analyses`)).json()
  assert.deepEqual(listed.analyses.map(item => [item.id, item.author.username, item.model]), [[analysis.id, 'StaffOne', 'claude-opus-5-5']])
  assert.deepEqual(listed.analyses[0].coverage, [{ gameId: tournament.gameId, gameNumber: 1, entries: 0, complete: false }])
  assert.equal((await board()).analysisCount, 1)
  assert.equal((await board()).analysisMatchId, tournament.matchId)

  // Private matches: participants and staff only.
  const privateMatch = await archivedMatch(f)
  const privateAnalysis = (await create(staff, privateMatch.matchId, 'Private')).json()
  assert.equal((await f.call(`/analyses/${privateAnalysis.id}`, ana)).status, 200)
  assert.equal((await f.call(`/analyses/${privateAnalysis.id}`, outsider)).status, 404)
  assert.equal((await f.call(`/analyses/${privateAnalysis.id}`)).status, 404)
  const history = (await f.call('/matches', ana)).json()
  assert.equal(history.matches.find(match => match.id === privateMatch.matchId).analysisCount, 1)

  // Entries follow the review normalisation, optimistic revisions and a 24-entry batch limit.
  const { archiveRevision } = (await f.call(`/analysis-evidence?gameId=${tournament.gameId}&purpose=replay&scope=full`, staff)).json()
  assert.match(archiveRevision, /^[a-f0-9]{64}$/)
  assert.equal((await f.call(`/analysis-evidence?gameId=${tournament.gameId}`, ana)).status, 403)
  const route = `/analyses/${analysis.id}/games/${tournament.gameId}/entries`
  const entry = { cursor: 3, seatId: 'ana', confidence: 'high', assessment: 'sound', rationale: 'Shock removes the blocker.', benefit: 'Tempo.', risk: 'None.' }
  assert.equal((await f.call(route, staff, { archiveRevision, entries: [{ ...entry, assessment: 'optimal' }] })).status, 400, 'optimal needs a confirmed comparison')
  assert.equal((await f.call(route, staff, { archiveRevision, entries: [{ ...entry, cursor: 4 }] })).status, 400, 'not a recorded decision')
  assert.equal((await f.call(route, staff, { archiveRevision: 'stale', entries: [entry] })).status, 409)
  assert.equal((await f.call(route, staff, { archiveRevision, entries: Array(25).fill(entry) })).status, 400)
  const saved = await f.call(route, staff, { archiveRevision, entries: [entry] })
  assert.equal(saved.status, 200)
  const [stored] = saved.json().entries
  assert.deepEqual([stored.cursor, stored.frameCursor, stored.seatKey, stored.category, stored.confidence, stored.revision, stored.trivial],
    [3, 1, 'ana', 'good', 'medium', 1, false], 'a logged action without an exact frame is capped at medium confidence')
  assert.equal((await f.call(route, staff, { archiveRevision, entries: [entry] })).json().entries[0].revision, 1, 'unchanged content keeps its revision')
  assert.equal((await f.call(route, staff, { archiveRevision, entries: [{ ...entry, rationale: 'Edited.' }] })).status, 409)
  assert.equal((await f.call(route, staff, { archiveRevision, entries: [{ ...entry, rationale: 'Edited.', expectedRevision: 1 }] })).json().entries[0].revision, 2)
  const trivial = (await f.call(`/analyses/${analysis.id}/games/${tournament.gameId}/trivial`, staff, { fromCursor: 0, toCursor: 100 })).json()
  assert.deepEqual([trivial.created, trivial.marked, trivial.eligible], [1, 1, 2])
  assert.equal((await f.call(`/analyses/${analysis.id}/games/${tournament.gameId}`, staff, { summary: '**Ana** wins.', turningPoint: { cursor: 3, text: 'Shock' } }, 'PUT')).status, 200)
  assert.equal((await f.call(`/analyses/${analysis.id}/overview`, staff, { overview: { summary: 'S', players: [{ seatKey: 'zed', grade: 'A' }] } }, 'PUT')).status, 400)
  assert.equal((await f.call(`/analyses/${analysis.id}/overview`, staff, { overview: { summary: 'S', forkConclusions: 'F',
    players: [{ seatKey: 'ana', grade: 'A-', keyMoments: [{ gameId: tournament.gameId, cursor: 3, kind: 'success', text: 'Shock' }] }] } }, 'PUT')).status, 200)

  const full = (await f.call(`/analyses/${analysis.id}`)).json()
  assert.deepEqual(full.match.players.map(player => [player.seatKey, player.wins]), [['ana', 1], ['bo', 0]])
  assert.equal(full.match.tournament.pairingId, cup.pairingId)
  assert.equal(full.games[0].winnerSeatKey, 'ana')
  assert.equal(full.games[0].turningPoint.text, 'Shock')
  assert.deepEqual(full.games[0].entries.map(item => [item.cursor, item.category, item.trivial]), [[3, 'good', true], [6, 'unrated', true]])
  assert.equal(full.overview.players[0].keyMoments[0].kind, 'success')
  assert.deepEqual(full.history.map(item => item.tool), ['create_analysis', 'save_analysis_entries', 'save_analysis_entries',
    'mark_trivial_entries', 'save_analysis_game', 'save_analysis_overview'])
  assert.equal(full.revision, full.history.at(-1).revision)
  assert.equal((await f.call(`/matches/${tournament.matchId}/analyses`)).json().analyses[0].coverage[0].complete, true)

  // Frames: raw cursors, every hand, per-seat knowledge, no protected records.
  const frames = (await f.call(`/analyses/${analysis.id}/games/${tournament.gameId}/frames?start=0&count=50`)).json()
  assert.deepEqual(frames.events.map(event => event.cursor), [1, 3, 4, 6, 7])
  assert.equal(frames.total, 5)
  assert.equal(frames.events[0].hands[P1][CARD].name, 'Shock')
  assert.equal(frames.events[0].knowledge[P1].topCard.name, 'Island')
  assert.doesNotMatch(JSON.stringify(frames), /fork-basis|hash-1|"seed"/)

  // One featured analysis per match; staff delete hides it from everyone.
  const second = (await create(staff, tournament.matchId, 'Second opinion')).json()
  const feature = (id, headers, featured = true) => f.call(`/analyses/${id}/featured`, headers, { featured })
  assert.equal((await feature(analysis.id, ana)).status, 403)
  assert.equal((await feature(analysis.id, staffBrowser)).status, 200)
  assert.equal((await feature(second.id, staff)).status, 200)
  const cards = (await f.call(`/matches/${tournament.matchId}/analyses`)).json().analyses
  assert.deepEqual(cards.map(item => [item.id, item.featured]), [[second.id, true], [analysis.id, false]])
  assert.equal((await board()).featuredAnalysisId, second.id)
  assert.equal((await f.call(`/analyses/${second.id}`, ana, undefined, 'DELETE')).status, 403)
  assert.equal((await f.call(`/analyses/${second.id}`, staffBrowser, undefined, 'DELETE')).status, 200)
  assert.equal((await f.call(`/analyses/${second.id}`, staffBrowser)).status, 404)
  assert.equal((await f.call(`/matches/${tournament.matchId}/analyses`)).json().analyses.length, 1)

  // A match with a live analysis is never pruned; once every analysis is deleted it can be.
  const orphan = await archivedMatch(f, { players: [['Xavi', P1, true], ['Yuri', P2, true]] })
  const kept = (await create(staff, orphan.matchId, 'Keep')).json()
  await pruneMatchHistory(f.pool, new Set())
  assert.equal((await f.pool.query('SELECT 1 FROM matches WHERE id=$1', [orphan.matchId])).rowCount, 1)
  assert.equal((await f.call(`/analyses/${kept.id}`, staffBrowser, undefined, 'DELETE')).status, 200)
  await pruneMatchHistory(f.pool, new Set())
  assert.equal((await f.pool.query('SELECT 1 FROM matches WHERE id=$1', [orphan.matchId])).rowCount, 0)
})

test('[PM-AC-11a] forks: prefix cutting, seat invitations, archive routing outside statistics, fork frames and forks of forks', { skip: !databaseUrl }, async t => {
  const f = await fixture(t)
  const { staff, staffBrowser } = await staffSetup(f)
  const ana = await f.login('Ana')
  const pilotA = { Authorization: 'Bearer ' + await f.product.provisionAgent('Ana', 'PilotA', ['play']) }
  const pilotB = { Authorization: 'Bearer ' + await f.product.provisionAgent('Ana', 'PilotB', ['play']) }
  const source = await archivedMatch(f)
  const analysis = (await f.call(`/matches/${source.matchId}/analyses`, staff, { title: 'Forks', model: 'm' })).json()
  const forkRoute = `/analyses/${analysis.id}/forks`
  const seats = [{ seatKey: 'ana', pilot: 'agent' }, { seatKey: 'bo', pilot: 'agent' }]
  const fork = body => f.call(forkRoute, staff, { title: 'Hold Shock', hypothesis: 'Keeping Shock wins', seats, source: { gameId: source.gameId }, ...body })

  assert.equal((await fork({ cursor: 5, seats: [{ seatKey: 'ana', pilot: 'agent' }] })).status, 400)
  assert.equal((await f.call(forkRoute, ana, { title: 'x', hypothesis: 'y', seats, source: { gameId: source.gameId }, cursor: 5 })).status, 403)
  const created = await fork({ cursor: 5 })
  assert.equal(created.status, 201)
  const receipt = created.json()
  const [call] = f.engineCalls
  assert.deepEqual([call.forkId, call.mode, call.segment, call.basis.seed], [receipt.forkId, 'agent', 1, 7])
  assert.deepEqual(call.inputs.map(record => record.seq), [1], 'only inputs before the cursor are replayed')
  assert.deepEqual(call.seats, [{ seatKey: 'ana' }, { seatKey: 'bo' }])
  assert.equal(receipt.status, 'waiting')
  const [tokenA, tokenB] = receipt.invitations.map(invite => invite.joinToken)
  assert.ok(receipt.invitations.every(invite => invite.kind === 'agent' && /^[A-Za-z0-9_-]{43}$/.test(invite.joinToken)))

  const claim = (headers, joinToken) => f.call('/analysis-forks/join', headers, { joinToken, model: 'gpt-6.2-sol' })
  assert.equal((await claim(staffBrowser, tokenA)).status, 403, 'a browser does not consume pilot tokens')
  const grant = (await claim(pilotA, tokenA)).json()
  assert.deepEqual([grant.forkId, grant.forkSeat, grant.password, grant.format], [receipt.forkId, 'ana', 'fork-password-1', 'Pioneer'])
  assert.equal((await claim(pilotA, tokenA)).status, 200, 'the same pilot can retry')
  assert.equal((await claim(pilotB, tokenA)).status, 409)
  assert.equal((await claim(pilotA, tokenB)).status, 409, 'one pilot takes one seat')
  assert.equal((await claim(pilotB, tokenB)).status, 200)
  const status = (await f.call(`/analysis-forks/${receipt.forkId}`, staff)).json()
  assert.equal(status.status, 'live')
  assert.deepEqual(status.seats.map(seat => [seat.seatKey, seat.pilot.model]), [['ana', 'gpt-6.2-sol'], ['bo', 'gpt-6.2-sol']])
  assert.ok(status.invitations.every(invite => invite.claimed && !invite.joinToken))

  // Computer seats and legacy recordings are refused with stable codes.
  const computer = await archivedMatch(f, { players: [['Ana', P1, true], ['Bo', P2, false]] })
  const legacy = await archivedMatch(f, { records: sourceRecords.slice(1) })
  for (const [match, code] of [[computer, 'fork_unsupported_ai_seat'], [legacy, 'fork_unavailable_legacy']]) {
    const other = (await f.call(`/matches/${match.matchId}/analyses`, staff, { title: 'x', model: 'm' })).json()
    const refused = await f.call(`/analyses/${other.id}/forks`, staff, { title: 'x', hypothesis: 'y', seats, source: { gameId: match.gameId }, cursor: 3 })
    assert.equal(refused.status, 409)
    assert.equal(refused.json().code, code)
  }

  // The engine records the fork; the scan archives it as a segment, never as a match or game.
  const before = (await f.pool.query('SELECT (SELECT count(*) FROM matches)::int AS matches,(SELECT count(*) FROM games)::int AS games,(SELECT count(*) FROM game_players)::int AS players')).rows[0]
  const forkGameId = randomUUID(), forkMatchId = randomUUID(), forkTableId = randomUUID()
  const forkRecords = [basis, { t: 2, view: view(1) }, input(1, 'ana', { replayed: true }), { t: 3, view: view(1, 'END_TURN') },
    input(2, 'ana'), { t: 4, log: { messageType: 'GAME', message: 'Ana attacks' } }, { t: 5, view: view(2) }]
  await writeFile(join(f.replayDirectory, forkGameId + '.ndjson.gz'), gz(forkRecords))
  await writeFile(join(f.replayDirectory, forkGameId + '.json'), JSON.stringify({ gameId: forkGameId, matchId: forkMatchId, tableId: forkTableId,
    players: [{ name: 'Ana', human: true }, { name: 'Bo', human: true }], startedAt: Date.now(), endedAt: Date.now(), winner: 'Ana', result: 'Ana won',
    analysisFork: { forkId: receipt.forkId, segment: 1, status: 'ended' } }))
  await writeFile(join(f.replayDirectory, forkMatchId + '.match.json'), JSON.stringify({ matchId: forkMatchId, endedAt: Date.now(), winner: 'Ana' }))
  const readObject = f.store.get.bind(f.store)
  let damageForkRead = true
  t.mock.method(f.store, 'get', key => damageForkRead && key.startsWith('analysis-forks/')
    ? Buffer.from('synthetic bad archive read') : readObject(key))
  const warn = t.mock.method(console, 'warn', () => {})
  await f.product.archiveGames()
  const retries = warn.mock.calls.filter(call => call.arguments[0] === 'Playmat replay archive retry scheduled')
  assert.deepEqual(retries.map(call => call.arguments[1]), [{
    gameId: forkGameId, matchId: forkMatchId, tableId: forkTableId, forkId: receipt.forkId, segment: 1,
    stage: 'archive_fork', errorCode: 'checksum_mismatch',
  }])
  assert.ok((await readdir(f.replayDirectory)).includes(forkGameId + '.json'))
  damageForkRead = false
  await f.product.archiveGames()
  assert.deepEqual(await readdir(f.replayDirectory), [])
  const after = (await f.pool.query('SELECT (SELECT count(*) FROM matches)::int AS matches,(SELECT count(*) FROM games)::int AS games,(SELECT count(*) FROM game_players)::int AS players')).rows[0]
  assert.deepEqual(after, before, 'fork recordings never reach matches, games or seats')
  const archived = (await f.call(`/analysis-forks/${receipt.forkId}`, staff)).json()
  assert.deepEqual([archived.status, archived.result.winnerSeatKey, archived.segments[0].archived, archived.segments[0].inputs], ['ended', 'ana', true, 2])
  assert.equal(archived.frames, 3)

  assert.equal((await f.call(`/analyses/${analysis.id}/forks/${receipt.forkId}/frames`)).status, 404, 'a private match is not public')
  const forkFrames = (await f.call(`/analyses/${analysis.id}/forks/${receipt.forkId}/frames`, ana)).json()
  assert.deepEqual(forkFrames.events.map(event => event.cursor), [0, 2, 3], 'fork cursors start at the fork point')
  assert.deepEqual(forkFrames.events[0].origin, { gameId: source.gameId, cursor: 5 })
  assert.equal(forkFrames.events[1].origin, undefined)
  const shown = (await f.call(`/analyses/${analysis.id}`, ana)).json().forks
  assert.deepEqual(shown.map(item => [item.id, item.status, item.frames, item.sourceCursor]), [[receipt.forkId, 'ended', 3, 5]])
  assert.equal((await f.call(`/analysis-evidence?forkId=${receipt.forkId}&purpose=replay&scope=full`, staff)).status, 200)

  // A fork of the fork replays every input of that segment before the mapped raw record.
  const nested = await f.call(forkRoute, staff, { title: 'Deeper', hypothesis: 'h', seats, source: { forkId: receipt.forkId }, cursor: 2 })
  assert.equal(nested.status, 201)
  assert.deepEqual(f.engineCalls.at(-1).inputs.map(record => [record.seq, record.replayed === true]), [[1, true], [2, false]])
  const tree = (await f.call(`/analyses/${analysis.id}`, staff)).json().forks
  assert.equal(tree.find(item => item.id === nested.json().forkId).parentForkId, receipt.forkId)

  assert.equal((await f.call(`/analysis-forks/${receipt.forkId}/conclusion`, staff, { conclusion: 'Holding Shock wins.', result: { winnerSeatKey: 'ana', summary: 'Ana' } })).status, 200)
  assert.equal((await f.call(`/analysis-forks/${nested.json().forkId}/stop`, staff, {})).json().status, 'stopped')
  assert.equal((await f.call(`/analysis-forks/${receipt.forkId}/resume`, staff, {})).json().code, 'fork_game_over')

  // Explorar is a staff browser sandbox and never stored.
  assert.equal((await f.call('/explore', staff, { gameId: source.gameId, cursor: 5 })).status, 403)
  const explore = await f.call('/explore', staffBrowser, { gameId: source.gameId, cursor: 5 })
  assert.equal(explore.status, 201)
  const session = explore.json()
  assert.deepEqual(session.seats.map(seat => seat.seatKey), ['ana', 'bo'])
  assert.deepEqual(session.seats.map(seat => seat.playerId), [SANDBOX_PLAYERS.ana, SANDBOX_PLAYERS.bo], 'the sandbox game\'s own player IDs, not the source\'s')
  assert.equal(f.engineCalls.at(-1).mode, 'sandbox')
  assert.equal((await f.call(`/explore/${session.sessionId}/seats/ana/events?after=3&waitMs=0`, staffBrowser)).json().next, 4)
  assert.equal((await f.call(`/explore/${session.sessionId}/seats/ana/rpc`, staffBrowser, { method: 'matchQuit', params: [] })).status, 400)
  assert.equal((await f.call(`/explore/${session.sessionId}/seats/ana/rpc`, staffBrowser, { method: 'sendPlayerBoolean', params: [true] })).status, 200)
  assert.equal((await f.call(`/explore/${session.sessionId}/seats/zed/events`, staffBrowser)).status, 404)
  assert.equal((await f.call(`/explore/${session.sessionId}`, staffBrowser, undefined, 'DELETE')).status, 200)
  assert.equal(f.engineCalls.at(-1).deleted, session.sessionId)
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM analysis_forks')).rows[0].n, 2, 'sandboxes are not stored')
})
