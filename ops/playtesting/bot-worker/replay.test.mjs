import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { zstdDecompressSync } from 'node:zlib'
import { collectReplay } from './replay.mjs'

const frame = (cursor, kind, id) => ({
  native_frame: {
    cursor, t: cursor * 250, kind, decision_id: id,
    views: [
      { myPlayerId: 'a', myHand: { c1: { name: 'Mountain' } } },
      { myPlayerId: 'b', myHand: { c2: { name: 'Island' } } },
    ],
  },
})
const bots = [
  { id: 'red', name: 'Red', ruleset: { id: 'red', version: 1, rules: [] } },
  { id: 'blue', name: 'Blue', ruleset: { id: 'blue', version: 2, rules: [
    { id: 'counter', title: 'Counter', explanation: 'Preserve life', when: { opponent_life_at_most: 9 } },
  ] } },
]
const decision = {
  id: 2, seat: 1, decision: 'priority', rule_id: 'counter',
  chosen: { id: 'o1', type: 'card', card: 'Essence Scatter' }, options: [],
  turn: 2, step: 'main_1', observation: { opponent_archetype: 'Red', archetype_basis: 'inferred' },
}

test('[BT-W-004] publishes a verifiable live zstd page before game result and preserves both hands and rule provenance', async () => {
  let terminal = false
  const received = []
  async function* live() {
    yield frame(0, 'opening')
    yield { native_decision: { ...decision, id: 1, rule_id: null, fallback: true } }
    yield { native_decision: decision }
    yield frame(1, 'decision', 2)
    assert.equal(received.length, 1)
    terminal = true
    yield frame(2, 'final')
    yield { status: 'complete', decision_count: 2 }
  }
  const replay = await collectReplay(live(), {
    bots, pageFrames: 2,
    async savePage(page, metadata, bytes) {
      if (page === 0) assert.equal(terminal, false)
      assert.equal(metadata.encoding, 'zstd')
      assert.equal(metadata.sha256, createHash('sha256').update(bytes).digest('hex'))
      const raw = zstdDecompressSync(bytes)
      assert.equal(metadata.rawBytes, raw.length)
      received.push(JSON.parse(raw))
    },
  })
  assert.deepEqual(replay.summary, { pageCount: 2, frameCount: 3, decisionCount: 2 })
  assert.deepEqual(received[0].decisions.map(item => item.id), [1, 2])
  const own = received[0].events[1]
  assert.equal(own.view.watchedHands.a.c1.name, 'Mountain')
  assert.equal(own.view.watchedHands.b.c2.name, 'Island')
  assert.equal(own.decision.actor, 'Blue')
  assert.equal(own.decision.rule_id, 'counter')
  assert.equal(own.decision.rule.when.opponent_life_at_most, 9)
})

test('[BT-W-005] malformed or incomplete engine capture never returns an official replay summary', async () => {
  const options = { bots, async savePage() {} }
  await assert.rejects(collectReplay([frame(0, 'opening')], options), /incomplete/)
  await assert.rejects(collectReplay([frame(2, 'decision')], options), /cursor/)
  await assert.rejects(collectReplay([frame(0, 'opening'), frame(1, 'decision', 2)], options), /decision/)
})

test('[BT-W-006] finishing also persists any traced choice lacking a visible replay frame', async () => {
  let recorded
  const replay = await collectReplay([
    frame(0, 'opening'), frame(1, 'final'), { native_decision: { ...decision, id: 1 } },
    { status: 'complete', decision_count: 1 },
  ], { bots, async savePage(_n, _m, bytes) { recorded = JSON.parse(zstdDecompressSync(bytes)) } })
  assert.equal(replay.summary.decisionCount, 1)
  assert.deepEqual(recorded.decisions, [{ ...decision, id: 1 }])
})

test('the public replay card retains an entry life payment and its source', async () => {
  let recorded
  await collectReplay([
    frame(0, 'opening'), { native_decision: {
      ...decision, id: 1, decision: 'yes_no', chosen: { id: 'o2', type: 'boolean', value: false },
      observation: { source_card: 'Steam Vents', enter_untapped_life: 2, own_hand: ['Mountain'] },
    } }, frame(1, 'decision', 1), frame(2, 'final'), { status: 'complete', decision_count: 1 },
  ], { bots, async savePage(_n, _m, bytes) { recorded = JSON.parse(zstdDecompressSync(bytes)) } })
  const { context } = recorded.events[1].decision
  assert.equal(context.source_card, 'Steam Vents')
  assert.equal(context.enter_untapped_life, 2)
  assert.equal(Object.hasOwn(context, 'own_hand'), false)
})
