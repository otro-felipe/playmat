import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { constants, zstdCompress } from 'node:zlib'
import { basePolicy } from './runner.mjs'

const compress = promisify(zstdCompress)
const compression = { params: { [constants.ZSTD_c_compressionLevel]: 6 } }
const pageRawLimit = 12 * 1024 * 1024
const htmlEscape = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]))

function choiceLabel(choice = {}) {
  if (choice.mode?.text || choice.mode?.additional_mana_cost)
    return [choice.mode.text, choice.mode.additional_mana_cost].filter(Boolean).join(' · ')
  return choice.card ?? choice.player
    ?? (choice.value == null ? choice.type : `${choice.type} · ${choice.value}`)
    ?? '—'
}


const targetZones = new Set(['battlefield', 'graveyard', 'stack', 'exile', 'command'])
const seats = new Set(['self', 'opponent'])

function publicStackTargets(stack) {
  if (!Array.isArray(stack)) return []
  return stack.flatMap(item => {
    if (item?.zone !== 'stack' || !Array.isArray(item.targets)) return []
    const targets = item.targets.flatMap(target => {
      if (target?.type === 'player' && seats.has(target.player)) return [{type: 'player', player: target.player}]
      if (target?.type !== 'card' || !targetZones.has(target.zone) || !seats.has(target.controller)) return []
      const named = typeof target.card === 'string' && !target.face_down && !target.exiled_face_down
      return [{type: 'card', zone: target.zone, controller: target.controller, ...(named && {card: target.card})}]
    })
    const card = typeof item.card === 'string' ? item.card : null
    const controller = seats.has(item.controller) ? item.controller : undefined
    const kind = ['spell', 'ability'].includes(item.kind) ? item.kind : undefined
    return targets.length ? [{card, controller, kind, targets}] : []
  })
}

export function explainDecision(decision, bots, players) {
  const { chosen, options, seat, observation } = decision
  const bot = bots[seat]
  const rule = bot.rules.get(decision.rule_id)
  const stack = publicStackTargets(observation.stack)
  const provenance = decision.guarded ? 'guard' : decision.overridden ? 'override'
    : decision.rule_id ? 'rule' : decision.fallback ? 'base_policy' : 'engine'
  return {
    id: decision.id, actor: bot.name, actor_seat: seat, actor_player_id: players[seat],
    kind: decision.decision, rule_id: decision.rule_id, selected: choiceLabel(chosen),
    title: rule?.title, explanation: rule?.explanation, rule,
    source: provenance === 'rule' ? 'ruleset' : decision.fallback ? 'fallback' : 'engine',
    provenance: {
      kind: provenance, policy: decision.fallback ? basePolicy : null,
      ruleset_id: bot.ruleset.id, ruleset_version: bot.ruleset.version,
      bot_version_id: bot.versionId,
    },
    chosen, options, excluded: decision.excluded_by ?? [],
    context: {
      ...(stack.length && {stack}),
      turn: decision.turn, step: decision.step, guarded: decision.guarded, overridden: decision.overridden,
      ...Object.fromEntries([
        'source_card', 'your_turn', 'on_play', 'own_life', 'opponent_life', 'own_mana_pool',
        'opponent_hand_count', 'lands_in_hand', 'mulligans', 'revolt', 'remaining_mana_cost', 'enter_untapped_life', 'choice_context', 'announcing_x',
      ].filter(key => Object.hasOwn(observation, key)).map(key => [key, observation[key]])),
    },
    opponent_profile: {
      archetype: observation.opponent_archetype, basis: observation.archetype_basis,
      evidence: observation.archetype_evidence ?? [],
    },
  }
}

function eventFor(frame, activeDecision, bots) {
  const [first, second] = frame.views
  const players = [first.myPlayerId, second.myPlayerId]
  if (!players.every(id => typeof id === 'string') || players[0] === players[1])
    throw new Error('Invalid replay players')
  const watchedHands = Object.fromEntries(players.map((id, seat) => [id, frame.views[seat].myHand ?? {}]))
  for (const [seat, bot] of bots.entries()) {
    if (!Object.hasOwn(watchedHands, bot.name) && bot.name !== '__proto__')
      watchedHands[bot.name] = watchedHands[players[seat]]
  }
  const event = { cursor: frame.cursor, t: frame.t, kind: frame.kind, view: { ...first, watchedHands } }
  if (frame.decision_id === undefined) return event
  if (!activeDecision || activeDecision.id !== frame.decision_id)
    throw new Error('Replay frame has no matching decision')
  const decision = explainDecision(activeDecision, bots, players)
  event.decision = decision
  event.log = {
    time: event.t, username: decision.actor,
    message: [decision.actor, decision.selected, decision.title ?? decision.rule_id].filter(Boolean).map(htmlEscape).join(' · '),
  }
  return event
}

export async function collectReplay(records, { bots, savePage, pageFrames = 40, signal }) {
  const inputs = bots.map(bot => ({ ...bot, rules: new Map(bot.ruleset.rules.map(rule => [rule.id, rule])) }))
  const events = [], decisions = [], spellManaPayments = []
  let result, latest, bytes = 0, frameCount = 0, decisionCount = 0, paymentCount = 0, pageCount = 0, final = false
  let pending, writeFailure

  function checkCapture() {
    signal?.throwIfAborted()
    if (writeFailure) throw writeFailure.cause
  }

  async function writePage(raw, index, firstCursor, frameCount) {
    const packed = await compress(raw, compression)
    checkCapture()
    await savePage(index, {
      encoding: 'zstd', sha256: createHash('sha256').update(packed).digest('hex'),
      bytes: packed.length, rawBytes: raw.length, firstCursor, frameCount,
    }, packed)
  }

  async function flush() {
    if (!events.length && !decisions.length && !spellManaPayments.length) return
    await pending
    checkCapture()
    const payments = spellManaPayments.length ? `,"spellManaPayments":[${spellManaPayments.join(',')}]` : ''
    const raw = Buffer.from(`{"events":[${events.join(',')}],"decisions":[${decisions.join(',')}]${payments}}`)
    pending = writePage(raw, pageCount++, frameCount - events.length, events.length)
      .catch(cause => { writeFailure = { cause } })
    events.length = decisions.length = spellManaPayments.length = bytes = 0
    // Publish the opening page before continuing. Later pages can build while one writes.
    if (pageCount === 1) {
      await pending
      checkCapture()
    }
  }

  try {
    checkCapture()
    for await (const record of records) {
      checkCapture()
      if (result) throw new Error('Unexpected simulation message after result')
      if (record.native_decision) {
        latest = record.native_decision
        if (latest.id !== ++decisionCount || ![0, 1].includes(latest.seat)) throw new Error('Invalid simulation decision order')
        const text = JSON.stringify(latest)
        decisions.push(text)
        bytes += Buffer.byteLength(text) + 1
      } else if (record.native_spell_mana_payment) {
        const payment = record.native_spell_mana_payment
        const links = [payment.priority_decision_id, payment.last_mana_decision_id]
        if (final || payment.id !== ++paymentCount || ![0, 1].includes(payment.seat)
          || !['paid', 'canceled'].includes(payment.status)
          || links.some(id => id !== undefined && (!Number.isSafeInteger(id) || id < 1 || id > decisionCount))) {
          throw new Error('Invalid simulation spell mana payment')
        }
        const text = JSON.stringify(payment)
        spellManaPayments.push(text)
        bytes += Buffer.byteLength(text) + 1
      } else if (record.native_frame) {
        const frame = record.native_frame
        if (final || frame.cursor !== frameCount || (frame.cursor === 0 && frame.kind !== 'opening'))
          throw new Error('Invalid replay frame cursor')
        const text = JSON.stringify(eventFor(frame, latest, inputs))
        events.push(text)
        bytes += Buffer.byteLength(text) + 1
        frameCount++
        final = frame.kind === 'final'
      } else if (typeof record.status === 'string') {
        result = record
      } else {
        throw new Error('Unknown simulation record')
      }
      if (events.length >= pageFrames || bytes >= pageRawLimit) await flush()
    }

    checkCapture()
    if (result && result.status !== 'complete') {
      throw Object.assign(new Error('Engine reported a failed or limited game'), { code: result.status === 'turn_limit' ? 'turn_limit' : 'engine_error' })
    }
    if (!final || !result || result.decision_count !== decisionCount)
      throw new Error('Replay capture is incomplete')
    await flush()
  } finally {
    await pending
  }
  checkCapture()
  return { result, summary: { pageCount, frameCount, decisionCount } }
}
