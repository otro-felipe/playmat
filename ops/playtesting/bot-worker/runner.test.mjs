import assert from 'node:assert/strict'
import test from 'node:test'
import { reproduceGameInputs, runSeries, validateTrainingInput } from './runner.mjs'

const deck = { main: [{ name: 'Mountain', count: 60 }], sideboard: [{ name: 'Abrade', count: 4 }] }
const bot = (id, archetype) => ({
  id, name: id, archetype, versionId: id + '-v1', deck,
  ruleset: { id, version: 1, archetype, rules: [] },
})
const burn = bot('burn', 'Burn')
burn.ruleset.sideboard = [{
  id: 'known-control', when: { opponent_is_archetype: 'Control', opponent_has_played: ['Island'] },
  in: { Abrade: 2 }, out: { Mountain: 2 },
}]
const job = {
  jobId: 'series', tournamentId: 'trial', roundNumber: 1, seed: '9223372036854775807',
  matchNumber: 1, first: 0, startSeat: 0, bestOf: 3, bots: [burn, bot('control', 'Control')],
}
const artifact = { pageCount: 1 }

function recorder(winners, stopAfter) {
  const games = [], requests = []
  return {
    games, requests,
    adapter: async ({ gameNumber, request }) => {
      requests.push(request)
      return {
        result: { status: 'complete', winner: winners[gameNumber - 1], turns: 16, seen: [['Island'], []] },
        artifact,
      }
    },
    async checkpoint(g) {
      games.push(g)
      if (g.gameNumber === stopAfter) throw new Error('interrupted')
    },
  }
}

test('[BT-W-001] BO3 starts blind and applies a declared post-board plan before game two', async () => {
  const r = recorder([0, 1, 0])
  const result = await runSeries(job, r)
  assert.deepEqual(result, { winner: 0, wins: [2, 1] })
  assert.deepEqual(r.requests.map(x => x.first), [0, 1, 0])
  assert.deepEqual(r.requests.map(x => x.open_archetypes), [false, true, true])
  assert.deepEqual(r.requests.map(x => x.decks[0].main.Abrade ?? 0), [0, 2, 2])
  assert.deepEqual(r.games.map(x => x.result.sideboardPlans), [[null, null], ['known-control', null], [null, null]])
  assert.deepEqual(r.requests[1].prior_seen, [['Island'], []])
  assert.match(r.requests[0].seed, /^-?\d+$/)
})

test('[BT-W-002] simulated interruption replays only unfinished games and keeps identical inputs/results', async () => {
  const clean = recorder([null, 1, 1])
  const final = await runSeries(job, clean)
  const interrupted = recorder([null, 1, 1], 1)
  await assert.rejects(runSeries(job, interrupted), /interrupted/)
  const resumed = recorder([null, 1, 1])
  assert.deepEqual(await runSeries({ ...job, games: interrupted.games }, resumed), final)
  assert.deepEqual(resumed.requests, clean.requests.slice(1))
  assert.deepEqual([...interrupted.games, ...resumed.games], clean.games)
})

test('reproduces the archived game with the worker capture mode and identity', async () => {
  const recorded = recorder([0, 1, 0])
  await runSeries(job, recorded)
  recorded.games[1].artifact = { ...recorded.games[1].artifact, spectatorCapture: true }
  const { request } = reproduceGameInputs({ ...job, games: recorded.games }, 2)
  assert.deepEqual(request, {
    ...recorded.requests[1],
    trace: true, native_replay_stream: true, native_replay_live: true, native_replay_spectator: true,
    native_replay_id: 'series-g2', native_replay_names: ['burn', 'control'],
  })
  const historical = reproduceGameInputs({ ...job, games: recorded.games }, 1)
  assert.equal(historical.request.native_replay_spectator, undefined)
})

test('[BT-W-003] rejects empty, duplicated, out-of-pool or excessive sideboard plans', () => {
  assert.doesNotThrow(() => validateTrainingInput(burn))
  for (const sideboard of [
    [{ id: 'empty' }],
    [burn.ruleset.sideboard[0], burn.ruleset.sideboard[0]],
    [{ id: 'unknown', in: { 'Lightning Bolt': 1 }, out: { Mountain: 1 } }],
    [{ id: 'excessive', in: { Abrade: 5 }, out: { Mountain: 5 } }],
  ]) {
    assert.throws(() => validateTrainingInput({ ...burn, ruleset: { ...burn.ruleset, sideboard } }), { status: 422 })
  }
})
