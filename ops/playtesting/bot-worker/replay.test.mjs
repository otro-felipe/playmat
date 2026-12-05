import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setImmediate as nextTick } from 'node:timers/promises'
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

test('archives evidence for a canceled spell mana payment without changing prompt or frame counts', async () => {
  let recorded
  const payment = {
    id: 1, seat: 1, card: 'Essence Scatter', status: 'canceled',
    mana_cost: '{1}{U}', turn: 2, step: 'PRECOMBAT_MAIN',
    priority_decision_id: 1, last_mana_decision_id: 2,
  }
  const replay = await collectReplay([
    frame(0, 'opening'), { native_decision: { ...decision, id: 1 } }, frame(1, 'decision', 1),
    { native_decision: { ...decision, id: 2, decision: 'mana' } }, frame(2, 'decision', 2),
    { native_spell_mana_payment: payment }, frame(3, 'final'), { status: 'complete', decision_count: 2 },
  ], { bots, async savePage(_n, _m, bytes) { recorded = JSON.parse(zstdDecompressSync(bytes)) } })
  assert.deepEqual(replay.summary, { pageCount: 1, frameCount: 4, decisionCount: 2 })
  assert.deepEqual(recorded.spellManaPayments, [payment])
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

test('the documented decision keeps the ward offer without exposing the seat observation', async () => {
  let recorded
  const cost = { kind: 'discard', amount: 1 }
  const choice = { reason: 'ward', stage: 'offer', source_controller: 'opponent',
    affected_card: 'Fatal Push', costs: [cost] }
  await collectReplay([
    frame(0, 'opening'), { native_decision: {
      ...decision, id: 1, decision: 'yes_no', chosen: { id: 'o2', type: 'no', value: false },
      observation: { source_card: 'Graveyard Trespasser', choice_context: choice, own_hand: ['Swamp'] },
    } }, frame(1, 'decision', 1), frame(2, 'final'), { status: 'complete', decision_count: 1 },
  ], { bots, async savePage(_n, _m, bytes) { recorded = JSON.parse(zstdDecompressSync(bytes)) } })
  const { context } = recorded.events[1].decision
  assert.deepEqual(context.choice_context, choice)
  assert.equal(context.source_card, 'Graveyard Trespasser')
  assert.equal(Object.hasOwn(context, 'own_hand'), false)
})

test('[BT-W-007] overlaps capture with one ordered page write and bounds read-ahead', async () => {
  const secondStarted = Promise.withResolvers()
  const releaseSecond = Promise.withResolvers()
  const finalStarted = Promise.withResolvers()
  const releaseFinal = Promise.withResolvers()
  const pages = []
  let readAhead = 0
  let settled = false
  async function* frames() {
    yield frame(0, 'opening')
    assert.equal(pages.length, 1, 'the opening page is already public')
    yield frame(1, 'state')
    await secondStarted.promise
    readAhead++
    yield frame(2, 'state')
    readAhead++
    yield frame(3, 'final')
    yield { status: 'complete', decision_count: 0 }
  }
  const capture = collectReplay(frames(), {
    bots, pageFrames: 1,
    async savePage(page, metadata, compressed) {
      assert.equal(page, pages.length, 'only one page can be published at a time')
      assert.equal(metadata.sha256, createHash('sha256').update(compressed).digest('hex'))
      if (page === 1) {
        secondStarted.resolve()
        await releaseSecond.promise
      } else if (page === 3) {
        finalStarted.resolve()
        await releaseFinal.promise
      }
      const { events } = JSON.parse(zstdDecompressSync(compressed))
      assert.deepEqual(events.map(event => event.cursor), [page])
      pages.push({ page, cursor: metadata.firstCursor })
    },
  })
  capture.then(() => { settled = true }, () => { settled = true })
  try {
    await secondStarted.promise
    await nextTick()
    assert.equal(readAhead, 1)
    assert.equal(pages.length, 1)
    releaseSecond.resolve()
    await finalStarted.promise
    await nextTick()
    assert.equal(settled, false, 'a game cannot checkpoint until its last write settles')
  } finally {
    releaseSecond.resolve()
    releaseFinal.resolve()
    await capture
  }
  assert.deepEqual(pages, [0, 1, 2, 3].map(page => ({ page, cursor: page })))
  assert.equal((await capture).summary.pageCount, 4)
})

test('[BT-W-008] drains active publication on a malformed or aborted capture', async t => {
  for (const malformed of [true, false]) {
    await t.test(malformed ? 'malformed frame' : 'lost lease', async () => {
      const secondStarted = Promise.withResolvers()
      const stopReading = Promise.withResolvers()
      const releaseSecond = Promise.withResolvers()
      const terminationReached = Promise.withResolvers()
      const abort = new AbortController()
      const writables = []
      let settled = false
      async function* frames() {
        yield frame(0, 'opening')
        yield frame(1, 'state')
        await stopReading.promise
        if (!malformed) abort.abort(new Error('lost lease'))
        terminationReached.resolve()
        yield frame(malformed ? 3 : 2, 'final')
        yield { status: 'complete', decision_count: 0 }
      }
      const capture = collectReplay(frames(), {
        bots, pageFrames: 1, signal: abort.signal,
        async savePage(page) {
          writables.push(page)
          if (page === 1) {
            secondStarted.resolve()
            await releaseSecond.promise
          }
        },
      })
      const failed = assert.rejects(capture, malformed ? /frame cursor/ : /lost lease/)
      capture.then(() => { settled = true }, () => { settled = true })
      try {
        await secondStarted.promise
        stopReading.resolve()
        await nextTick()
        assert.equal(settled, false)
        assert.deepEqual(writables, [0, 1])
      } finally {
        releaseSecond.resolve()
        stopReading.resolve()
        await failed
      }
      await terminationReached.promise
      assert.deepEqual(writables, [0, 1], 'never publish frames after capture fails')
    })
  }
})

test('[BT-W-009] stops the capture on publication failure without uploading a later page', async () => {
  const uploaded = []
  async function* frames() {
    yield frame(0, 'opening')
    yield frame(1, 'state')
    yield frame(2, 'final')
    yield { status: 'complete', decision_count: 0 }
  }
  await assert.rejects(collectReplay(frames(), {
    bots, pageFrames: 1,
    async savePage(page) {
      uploaded.push(page)
      if (page === 1) throw new Error('archive unavailable')
    },
  }), /archive unavailable/)
  assert.deepEqual(uploaded, [0, 1])
})

test('a replay describes the selected tier and preserves the payment evidence', async () => {
  let recorded
  const chosen = { id: 'option-2', type: 'mode', index: 1,
    mode: { text: 'Fire Magic deals 2 damage to each creature.', additional_mana_cost: '{2}', mana_affordable: true } }
  const optionOutOfReach = { id: 'option-3', type: 'mode', index: 2,
    mode: { text: 'Fire Magic deals 3 damage to each creature.', additional_mana_cost: '{5}', mana_affordable: false } }
  await collectReplay([
    frame(0, 'opening'), { native_decision: {
      ...decision, id: 1, decision: 'mode', chosen, options: [chosen, optionOutOfReach],
      observation: { source_card: 'Fire Magic' },
    } }, frame(1, 'decision', 1), frame(2, 'final'), { status: 'complete', decision_count: 1 },
  ], { bots, async savePage(_n, _m, bytes) { recorded = JSON.parse(zstdDecompressSync(bytes)) } })
  const replay = recorded.events[1].decision
  assert.equal(replay.selected, 'Fire Magic deals 2 damage to each creature. · {2}')
  assert.equal(replay.context.source_card, 'Fire Magic')
  assert.deepEqual(replay.chosen, chosen)
  assert.equal(replay.options[1].mode.mana_affordable, false)
})

test('the public replay metadata retains selected stack targets without hidden rows', async () => {
  let recorded
  const target = {type: 'card', card: 'Monastery Swiftspear', zone: 'battlefield', controller: 'opponent'}
  const stack = [{card: 'Fatal Push', kind: 'spell', zone: 'stack', controller: 'self', targets: [
    target, {type: 'card', card: 'HIDDEN_LIBRARY', zone: 'library', controller: 'opponent'},
  ], secret: 'HIDDEN_STACK'}]
  await collectReplay([
    frame(0, 'opening'), {native_decision: {...decision, id: 1, observation: {stack, own_hand: ['HIDDEN_HAND'], announcing_x: true},
      options: [{type: 'number', value: 2, mana_affordable: true, mana_affordable_without_reduction: false}]}},
    frame(1, 'decision', 1), frame(2, 'final'), {status: 'complete', decision_count: 1},
  ], {bots, async savePage(_n, _m, bytes) { recorded = JSON.parse(zstdDecompressSync(bytes)) }})
  const context = recorded.events[1].decision.context
  assert.deepEqual(context.stack, [{card: 'Fatal Push', kind: 'spell', controller: 'self', targets: [target]}])
  assert.equal(context.announcing_x, true)
  assert.equal(recorded.events[1].decision.options[0].mana_affordable_without_reduction, false)
  assert.doesNotMatch(JSON.stringify(context), /HIDDEN_/)
})
