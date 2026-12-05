import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const minimumBreakMs = 270_000
const requestTimeoutMs = 5_000
const inactiveJava = new Set(['registration', 'paused', 'finished', 'cancelled'])
const inactiveRust = new Set(['draft', 'finished', 'failed'])

async function readJson(origin, path, signal) {
  const response = await fetch(new URL(path, origin), { cache: 'no-store', redirect: 'error', signal })
  if (!response.ok) throw new Error('Deployment check endpoint unavailable')
  return response.json()
}

export async function checkWindow(origin, signal = AbortSignal.timeout(requestTimeoutMs)) {
  try {
    const [java, rust] = await Promise.all([
      readJson(origin, '/api/playtesting/tournaments', signal),
      readJson(origin, '/api/playtesting/bot-tournaments', signal),
    ])
    if (!Array.isArray(java?.tournaments) || !Array.isArray(rust?.tournaments)
      || !rust.tournaments.every(cup => inactiveRust.has(cup?.status) || (cup?.status === 'running' && cup.roundNumber === 3))) {
      return false
    }
    // Read the game counters last, then measure the remaining break against the current time.
    const health = await readJson(origin, '/healthz', signal)
    const earliestNextRound = Date.now() + minimumBreakMs
    return health?.status === 'ok' && health.activeGames === 0 && health.gamesRunning === 0
      && java.tournaments.every(cup => inactiveJava.has(cup?.status) || (cup?.status === 'break'
        && Number.isSafeInteger(cup.nextRoundAt) && cup.nextRoundAt >= earliestNextRound))
  } catch {
    return false
  }
}

export async function waitForWindow(origin, { timeoutMs = 3_600_000, pollMs = 5_000 } = {}) {
  const deadline = performance.now() + timeoutMs
  for (let remaining = deadline - performance.now(); remaining > 0; remaining = deadline - performance.now()) {
    const signal = AbortSignal.timeout(Math.ceil(Math.min(remaining, requestTimeoutMs)))
    if (await checkWindow(origin, signal) && performance.now() < deadline) return true
    remaining = deadline - performance.now()
    if (remaining > 0) await sleep(Math.min(remaining, pollMs))
  }
  return false
}

async function main(args) {
  try {
    if (args.length !== 1) throw new Error('Missing deployment origin')
    const url = new URL(args[0])
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid deployment origin')
    if (await waitForWindow(url.origin)) {
      console.log('Deployment window verified.')
      return
    }
  } catch {
    // The command output stays generic even when an endpoint returns unexpected content.
  }
  console.error('Deployment window check failed.')
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
