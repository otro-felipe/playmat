import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { ProductError } from '../product/decks.mjs'

const protocolLimit = 16 * 1024 * 1024
const binaryDefault = '/usr/local/bin/solving-engine'
const gameCap = 12

export const basePolicy = 'playmat-rust-quick'

export async function readEngineRevision() {
  return process.env.PLAYMAT_BUILD_REVISION
    || await readFile('/opt/xmage/.commit', 'utf8').then(value => value.trim(), () => 'unknown')
}

function invalid(message) {
  throw new ProductError(422, message)
}

function cardCountMap(entries, label) {
  if (!Array.isArray(entries)) invalid(`${label} must be a list of cards`)
  const names = new Set()
  return Object.fromEntries(entries.map(entry => {
    const { name, count } = entry ?? {}
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || !Number.isInteger(count) || count < 1 || count > 250)
      invalid(`Invalid ${label} card or count`)
    const normalized = name.toLowerCase()
    if (names.has(normalized)) invalid(`Duplicate ${label} card ${name}`)
    names.add(normalized)
    return [name, count]
  }))
}

const countCards = cards => Object.values(cards).reduce((total, count) => total + count, 0)
const countOf = (cards, card) => Object.hasOwn(cards, card) ? cards[card] : 0
const isText = text => typeof text === 'string' && text.trim().length > 0
const isObject = value => value && typeof value === 'object' && !Array.isArray(value)

export function validateTrainingInput({ deck, ruleset }) {
  const registered = { main: cardCountMap(deck?.main, 'main'), sideboard: cardCountMap(deck?.sideboard ?? [], 'sideboard') }
  const main = countCards(registered.main)
  if (main < 60 || main > 250 || countCards(registered.sideboard) > 15)
    invalid('Pioneer decks require 60–250 main cards and up to 15 sideboard cards')
  if (!isObject(ruleset) || !isText(ruleset.id) || !isText(ruleset.archetype)
      || !(isText(ruleset.version) || (Number.isSafeInteger(ruleset.version) && ruleset.version > 0))
      || !Array.isArray(ruleset.rules)) invalid('Provide a Solving MTG ruleset with ID, version, archetype and rules')
  const plans = ruleset.sideboard ?? []
  if (!Array.isArray(plans)) invalid('Sideboard plans must be a list')
  const planIds = new Set()
  for (const plan of plans) {
    if (!isObject(plan) || !isText(plan.id) || planIds.has(plan.id)) invalid('Sideboard plans need unique IDs')
    planIds.add(plan.id)
    const when = plan.when ?? {}
    if (!isObject(when) || Object.keys(when).some(key => !['opponent_has_played', 'opponent_is_archetype'].includes(key)))
      invalid(`Unsupported sideboard condition in ${plan.id}`)
    const { opponent_has_played: seen, opponent_is_archetype: archetype } = when
    if (seen !== undefined && (!Array.isArray(seen) || !seen.length || !seen.every(isText)))
      invalid(`Expected public card names in ${plan.id}`)
    if (archetype !== undefined && !isText(archetype)) invalid(`Expected opponent archetype in ${plan.id}`)
    const incoming = plan.in ?? {}, outgoing = plan.out ?? {}
    if (!isObject(incoming) || !isObject(outgoing)) invalid(`Expected card counts in ${plan.id}`)
    const moves = [...Object.entries(incoming), ...Object.entries(outgoing)]
    if (!moves.length || Object.keys(incoming).some(card => Object.hasOwn(outgoing, card)))
      invalid(`Sideboard plan ${plan.id} needs distinct card moves`)
    for (const [card, count] of moves) {
      if (!Number.isInteger(count) || count < 1 || count > countOf(registered.main, card) + countOf(registered.sideboard, card))
        invalid(`Sideboard plan ${plan.id} exceeds the registered count of ${card}`)
    }
  }
  return registered
}

function encodeRequest(request) {
  const { seed, ...fields } = request
  if (seed === undefined) return JSON.stringify(fields)
  if (typeof seed !== 'string' || !/^-?\d{1,20}$/.test(seed)) throw new Error('Invalid frozen game seed')
  // The Rust protocol uses signed i64. JSON Number in Node would round these seeds.
  return `{"seed":${seed},${JSON.stringify(fields).slice(1)}`
}

export async function* engineResponses(requests, {
  signal, timeout = 60_000, binary = process.env.PLAYMAT_SOLVING_ENGINE || binaryDefault,
} = {}) {
  const command = requests.map(encodeRequest).join('\n') + '\n'
  const deadline = AbortSignal.timeout(timeout)
  const workerSignal = signal ? AbortSignal.any([deadline, signal]) : deadline
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'], env: { RUST_BACKTRACE: '0' }, signal: workerSignal })
  let failed = false
  child.on('error', () => { failed = true })
  child.stdin.on('error', () => { failed = true })
  const closed = new Promise(resolve => child.once('close', resolve))
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.stdin.end(command)
  try {
    for await (const line of lines) {
      if (Buffer.byteLength(line) > protocolLimit) throw new Error('Simulation protocol record exceeds safety limit')
      yield JSON.parse(line)
    }
    if (await closed !== 0 || failed || workerSignal.aborted) throw new Error('Rust simulation process failed')
  } finally {
    lines.close()
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL')
    await closed
  }
}

export async function validateBotVersion(input, options) {
  const deck = validateTrainingInput(input)
  const checks = [{ validate_deck: deck }, { validate_ruleset: input.ruleset }]
  try {
    let checked = 0
    for await (const response of engineResponses(checks, { timeout: 5000, ...options })) {
      if (response.valid !== true) invalid(String(response.error ?? 'The Rust engine rejected this bot version').slice(0, 500))
      checked++
    }
    if (checked !== checks.length) throw new Error('Incomplete validation response')
  } catch (error) {
    if (error instanceof ProductError) throw error
    throw new ProductError(503, 'Rust bot validation is temporarily unavailable')
  }
  return true
}

function moveCards(source, destination, moves) {
  for (const [card, count] of Object.entries(moves)) {
    source[card] -= count
    if (!source[card]) delete source[card]
    destination[card] = countOf(destination, card) + count
  }
}

function chooseSideboard(deck, plans, applied, publicCards, archetype) {
  const seen = new Set(publicCards.map(card => card.toLowerCase()))
  for (const plan of plans) {
    const id = plan.id
    const when = plan.when ?? {}, incoming = plan.in ?? {}, outgoing = plan.out ?? {}
    if (applied.has(id) || when.opponent_is_archetype && when.opponent_is_archetype.toLowerCase() !== archetype.toLowerCase()
        || when.opponent_has_played?.some(card => !seen.has(card.toLowerCase()))) continue
    if (Object.entries(incoming).some(([card, count]) => count > countOf(deck.sideboard, card))
        || Object.entries(outgoing).some(([card, count]) => count > countOf(deck.main, card))) continue
    const delta = countCards(incoming) - countCards(outgoing)
    if (countCards(deck.main) + delta < 60 || countCards(deck.main) + delta > 250 || countCards(deck.sideboard) - delta > 15) continue
    moveCards(deck.sideboard, deck.main, incoming)
    moveCards(deck.main, deck.sideboard, outgoing)
    applied.add(id)
    return id
  }
  return null
}

function gameSeed(matchSeed, gameNumber) {
  return createHmac('sha256', String(matchSeed)).update(JSON.stringify(['game', gameNumber]))
    .digest().readBigInt64BE().toString()
}

function seriesInputs(job) {
  const { bots, bestOf, seed, startSeat } = job
  if (bots?.length !== 2 || ![1, 3].includes(bestOf) || ![0, 1].includes(startSeat))
    throw new Error('Invalid frozen series inputs')
  return { first:startSeat, seed, decks:bots.map(validateTrainingInput),
    rulesets:bots.map(bot => bot.ruleset), archetypes:bots.map(bot => bot.archetype),
    applied:[new Set(), new Set()], seen:[new Set(), new Set()] }
}

function gameInputs(series, gameNumber) {
  const { seed, first, decks, rulesets, archetypes, applied, seen } = series
  const sideboardPlans = gameNumber === 1 ? [null, null] : [0, 1].map(seat => chooseSideboard(
    decks[seat], rulesets[seat].sideboard ?? [], applied[seat], [...seen[seat]], archetypes[1 - seat],
  ))
  const request = {
    seed: gameSeed(seed, gameNumber), first, decks: structuredClone(decks), rulesets, archetypes,
    open_archetypes: gameNumber > 1, prior_seen: seen.map(cards => [...cards]), turn_cap: 150,
  }
  return { request, sideboardPlans }
}

function verifyGameInputs(report, gameNumber, { request, sideboardPlans }) {
  if (report?.gameNumber !== gameNumber || report.result?.status !== 'complete' || ![0, 1, null].includes(report.result.winner))
    throw new Error('Simulation did not produce a complete game')
  if (report.result.seed !== request.seed || report.result.first !== request.first
      || JSON.stringify(report.result.sideboardPlans) !== JSON.stringify(sideboardPlans))
    throw new Error('Saved game inputs diverge from frozen series')
}

function advanceSeries(series, result) {
  for (const seat of [0, 1]) for (const card of result.seen[seat]) series.seen[seat].add(card)
  if (result.winner != null) series.first = 1 - result.winner
}

export function replayRequest(request, gameId, bots, spectator = true) {
  return {
    ...request, native_replay_stream: true, native_replay_live: true, trace: true,
    native_replay_id: gameId, native_replay_names: bots.map(bot => bot.name),
    ...(spectator && { native_replay_spectator: true }),
  }
}

export function reproduceGameInputs(job, gameNumber) {
  if (!Number.isInteger(gameNumber) || gameNumber < 1 || gameNumber > gameCap)
    throw new Error('Invalid archived game number')
  const series = seriesInputs(job)
  for (let number = 1; number < gameNumber; number++) {
    const prior = job.games[number - 1]
    verifyGameInputs(prior, number, gameInputs(series, number))
    advanceSeries(series, prior.result)
  }
  const inputs = gameInputs(series, gameNumber)
  verifyGameInputs(job.games[gameNumber - 1], gameNumber, inputs)
  return { ...inputs, request: replayRequest(
    inputs.request, `${job.jobId}-g${gameNumber}`, job.bots, job.games[gameNumber - 1].artifact?.spectatorCapture === true,
  ) }
}

export async function runSeries(job, { adapter, checkpoint, signal }) {
  const { bestOf, games = [] } = job
  const series = seriesInputs(job)
  const wins = [0, 0]
  const needed = Math.ceil(bestOf / 2)
  let winner = null
  for (let gameNumber = 1; gameNumber <= gameCap && winner == null; gameNumber++) {
    signal?.throwIfAborted()
    const inputs = gameInputs(series, gameNumber)
    const { request, sideboardPlans } = inputs
    const previous = games[gameNumber - 1]
    let report = previous
    if (!previous) {
      const { result, artifact } = await adapter({ gameNumber, request })
      report = { gameNumber, result: { ...result, first:request.first, seed: request.seed, sideboardPlans }, artifact }
    }
    verifyGameInputs(report, gameNumber, inputs)
    if (!previous) await checkpoint(report)
    advanceSeries(series, report.result)
    const winningSeat = report.result.winner
    if (winningSeat != null) {
      wins[winningSeat]++
      if (wins[winningSeat] === needed) winner = winningSeat
    }
  }
  if (winner == null) throw Object.assign(new Error('Series reached its game limit'), { code: 'game_limit' })
  return { winner, wins }
}
