import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkWindow, waitForWindow } from './predeploy-window.mjs'

const health = '/healthz'
const java = '/api/playtesting/tournaments'
const rust = '/api/playtesting/bot-tournaments'
const idle = { status: 'ok', activeGames: 0, gamesRunning: 0 }
const index = (...tournaments) => ({ tournaments })
const breakAt = seconds => ({ status: 'break', nextRoundAt: Date.now() + seconds * 1000 })

async function server(t) {
  const replies = { [health]: idle, [java]: index(), [rust]: index() }
  const visits = []
  const listener = createServer((req, res) => {
    visits.push(req.url)
    const data = replies[req.url]
    if (typeof data === 'function') return data(res)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(data))
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(() => { listener.closeAllConnections(); listener.close() })
  return { replies, visits, origin: 'http://127.0.0.1:' + listener.address().port }
}

test('opens a fresh Java break when the official Rust final is already frozen', async t => {
  const { replies, visits, origin } = await server(t)
  replies[java] = index(breakAt(299), { status: 'finished' }, { status: 'paused' }, { status: 'registration' })
  replies[rust] = index({ status: 'running', roundNumber: 3 }, { status: 'finished' })
  assert.equal(await checkWindow(origin), true)
  assert.equal(visits.at(-1), health, 'the game counters are checked after tournament indexes')
})

test('holds Java rounds and every break with insufficient or invalid time remaining', async t => {
  const { replies, origin } = await server(t)
  for (const tournament of [{ status: 'playing' }, breakAt(269), breakAt(-15), { status: 'break', nextRoundAt: null },
    { status: 'break', nextRoundAt: String(Date.now() + 300_000) }, { status: 'future_status' }]) {
    replies[java] = index(breakAt(300), tournament)
    assert.equal(await checkWindow(origin), false, JSON.stringify(tournament))
  }
  replies[java] = index({ status: 'cancelled' })
  assert.equal(await checkWindow(origin), true)
})

test('holds Rust registration, preparation and every round before the frozen final', async t => {
  const { replies, origin } = await server(t)
  for (const tournament of [{ status: 'open' }, { status: 'preparing', roundNumber: 2 }, { status: 'running', roundNumber: 1 },
    { status: 'running', roundNumber: 2 }, { status: 'running', roundNumber: '3' }, { status: 'running', roundNumber: 4 },
    { status: 'future_status' }]) {
    replies[rust] = index(tournament)
    assert.equal(await checkWindow(origin), false, JSON.stringify(tournament))
  }
  replies[rust] = index({ status: 'failed' }, { status: 'draft' })
  assert.equal(await checkWindow(origin), true)
})

test('fails closed on nonzero, missing and invalid counters and on unhealthy or invalid sources', async t => {
  const { replies, origin } = await server(t)
  for (const snapshot of [{ ...idle, activeGames: 1 }, { ...idle, gamesRunning: 1 }, { status: 'ok', activeGames: 0 },
    { ...idle, gamesRunning: '0' }, { ...idle, status: 'error' }]) {
    replies[health] = snapshot
    assert.equal(await checkWindow(origin), false)
  }
  replies[health] = idle
  for (const endpoint of [health, java, rust]) {
    const good = replies[endpoint]
    replies[endpoint] = res => res.writeHead(503).end()
    assert.equal(await checkWindow(origin), false)
    replies[endpoint] = res => res.end('<html>proxy unavailable</html>')
    assert.equal(await checkWindow(origin), false)
    replies[endpoint] = {}
    assert.equal(await checkWindow(origin), false)
    replies[endpoint] = good
  }
})

test('polls until a verified opening and stops when the wait limit expires', async t => {
  const { replies, origin } = await server(t)
  let checks = 0
  replies[health] = res => res.end(JSON.stringify(checks++ < 2 ? { ...idle, activeGames: 1 } : idle))
  assert.equal(await waitForWindow(origin, { pollMs: 5, timeoutMs: 500 }), true)
  assert.equal(checks, 3)
  replies[health] = () => {}
  assert.equal(await waitForWindow(origin, { pollMs: 5, timeoutMs: 60 }), false)
})

test('the CLI accepts only an origin and reports generic output', async t => {
  const { origin } = await server(t)
  const script = fileURLToPath(new URL('./predeploy-window.mjs', import.meta.url))
  async function run(address) {
    const child = spawn(process.execPath, [script, address], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk })
    const [code] = await once(child, 'close')
    return { code, output }
  }
  assert.deepEqual(await run(origin), { code: 0, output: 'Deployment window verified.\n' })
  assert.deepEqual(await run(origin + '/private'), { code: 1, output: 'Deployment window check failed.\n' })
})
