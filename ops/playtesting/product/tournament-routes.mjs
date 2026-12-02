import { attendanceStructureRanges } from './tournament-preview.mjs'
import { tournamentMeta } from './tournament-meta.mjs'
import { isUuid, ProductError } from './decks.mjs'
import { ownedPlayer } from './tournament-access.mjs'
import { clientKey, createConcurrencyLimit, createLimits } from './limits.mjs'
import { inspectTournamentReservations, releaseStaleTournamentReservation } from './tournament-reservations.mjs'

const base = '/api/playtesting/tournaments'
const page = '/tournaments/'
const missing = () => new ProductError(404, 'Tournament operation not found')
const viewer = (actor) => (actor ? { username: actor.username, isAdmin: actor.isAdmin === true } : null)

export function createTournamentRoutes({
  pool,
  tournaments,
  bridge,
  broadcast,
  resolveActor,
  body,
  send,
  requireScope,
  annotatePairings = async (_actor, pairings) => pairings,
}) {
  const streams = new Set()
  const spectators = new Map()
  const limitHeartbeat = createLimits({ seat: { client: 90, total: 32_000, window: 60_000 } })
  const acquireStream = createConcurrencyLimit(200, 12)
  let timer, running
  async function inputObject(req) {
    const data = await body(req, 'optional-json', 4096)
    if (!data || Array.isArray(data) || typeof data !== 'object')
      throw new ProductError(400, 'Provide tournament settings as an object')
    return data
  }

  async function snapshot(id, actor) {
    const detail = await tournaments.get(id, actor)
    const human = actor && !actor.agent && detail.participants.find(
      (entry) => entry.kind === 'human' && detail.viewer.entryIds.includes(entry.id),
    )
    const seat = human && detail.pairings.find((p) => !p.completed && p.reason !== 'cancelled' && p.tableId && [p.a, p.b].includes(human.id))
    const { rows: [game] } = seat
      ? await pool.query(
          `SELECT g.id FROM games g JOIN matches m ON m.id=g.match_id
           WHERE g.status='active' AND m.table_id IN (SELECT table_id FROM tournament_pairing_tables WHERE pairing_id=$1)
           ORDER BY g.game_number DESC LIMIT 1`,
          [seat.id],
        )
      : { rows: [] }
    detail.pairings = detail.pairings.map((p) => {
      if (!p.tableId) return p
      const href = page + id + '/pairings/' + p.id
      return {
        ...p,
        ...(!p.completed && p.reason !== 'cancelled' && { watchUrl: href + '/watch' }),
        ...((p.completed || actor?.isAdmin) && { replayUrl: href + '/replay' }),
        ...(p.id === seat?.id && { playUrl: game ? '/game/' + game.id : '/' }),
      }
    })
    detail.pairings = await annotatePairings(actor, detail.pairings)
    detail.viewer = actor ? { ...detail.viewer, ...viewer(actor) } : null
    return detail
  }

  async function stream(req, res, read, pairingKey) {
    const release = acquireStream(clientKey(req))
    if (!release) throw new ProductError(429, 'Too many tournament streams')
    let interval,
      busy = false,
      last,
      lastSent = Date.now(),
      counted = false
    const close = () => {
      clearInterval(interval)
      if (!streams.delete(res)) return
      if (counted) {
        const remaining = spectators.get(pairingKey) - 1
        if (remaining) spectators.set(pairingKey, remaining)
        else spectators.delete(pairingKey)
      }
      release()
    }
    streams.add(res)
    res.once('close', close)
    const write = async () => {
      const next = JSON.stringify(await read())
      if (res.destroyed) return
      if (next !== last || Date.now() - lastSent > 15000) {
        if (
          !res.write(next === last ? ': heartbeat\n\n' : 'event: snapshot\ndata: ' + next + '\n\n') &&
          res.writableLength > 2 * 1024 * 1024
        )
          res.destroy()
        last = next
        lastSent = Date.now()
      }
    }
    // Validate access before switching protocols.
    let first
    try {
      const data = await read()
      if (res.destroyed) {
        close()
        return
      }
      if (pairingKey && data.status !== 'finished') {
        counted = true
        data.spectators = (spectators.get(pairingKey) ?? 0) + 1
        spectators.set(pairingKey, data.spectators)
      }
      first = JSON.stringify(data)
    } catch (error) {
      close()
      throw error
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    })
    res.write('event: snapshot\ndata: ' + first + '\n\n')
    last = first
    interval = setInterval(async () => {
      if (busy) return
      busy = true
      try {
        await write()
      } catch {
        res.end()
      } finally {
        busy = false
      }
    }, 2000)
    interval.unref()
  }

  // The metagame changes only when a tournament finishes; one read a minute serves every visitor.
  const metaCache = new Map()
  async function readMeta(format) {
    const cached = metaCache.get(format)
    if (cached && Date.now() - cached.at < 60_000) return cached.value
    const value = await tournamentMeta(pool, { format })
    if (metaCache.size > 20) metaCache.clear()
    metaCache.set(format, { at: Date.now(), value })
    return value
  }

  async function route(req, res, url) {
    if (url.pathname !== base && !url.pathname.startsWith(base + '/')) return false
    const segments = url.pathname.slice(base.length).split('/').filter(Boolean)
    const [id, operation, pairId, kind, tail] = segments
    const actor = await resolveActor(req)
    const read = req.method === 'GET'
    const inspectReservations = read && operation === 'reservations' && segments.length === 2
    const releaseReservation = req.method === 'POST' && operation === 'reservations' && pairId === 'release' && segments.length === 3
    const delegated = req.method === 'POST' && ['start', 'stop'].includes(operation) && segments.length === 2
    const voidTournament = req.method === 'POST' && operation === 'void' && segments.length === 2
    if (!read && !actor) throw new ProductError(401, 'Sign in to register or manage a tournament')
    if (!read && req.method !== 'POST') throw new ProductError(405, 'Use POST')
    if (!read && !releaseReservation) requireScope(actor,
      delegated || (actor.agent && (!id || voidTournament)) ? 'tournaments:manage' : 'play')
    if (!id) {
      if (read)
        send(res, 200, {
          tournaments: await tournaments.list(actor),
          viewer: viewer(actor),
          mayCreate: actor?.canCreateTournament === true,
          ...(actor?.canCreateTournament && { attendanceStructures: attendanceStructureRanges }),
        })
      else send(res, 201, await tournaments.create(actor, await inputObject(req)))
    } else if (id === 'meta' && segments.length === 1 && read) {
      send(res, 200, await readMeta(url.searchParams.get('format') || null))
    } else if (id === 'profile' && segments.length === 2 && read && /^[a-z0-9_-]{3,24}$/i.test(operation)) {
      send(res, 200, await tournaments.profile(operation))
    } else if (id === 'table' && segments.length === 2 && isUuid(operation) && read && actor) {
      const {
        rows: [table],
      } = await pool.query(
        `SELECT tournament_id AS "tournamentId",round_number AS "roundNumber",
        deadline_at::float8 AS "deadlineAt",stage FROM tournament_pairings p
        WHERE p.id=tournament_pairing_for_table($1) OR EXISTS
        (SELECT FROM matches m JOIN games g ON g.match_id=m.id WHERE g.id=$1
        AND (m.id=p.match_id OR p.id=tournament_pairing_for_table(m.table_id)))`,
        [operation],
      )
      send(res, 200, table ?? null)
    } else if (!isUuid(id)) throw missing()
    else if (delegated) send(res, 200, await tournaments[operation](id, actor, await inputObject(req)))
    else if (voidTournament) send(res, 200, await tournaments.voidTournament(id, actor, await inputObject(req)))
    else if (inspectReservations) {
      if (!actor) throw new ProductError(401, 'Sign in to manage tournament reservations')
      send(res, 200, await inspectTournamentReservations(pool, actor, id))
    } else if (releaseReservation)
      send(res, 200, await releaseStaleTournamentReservation(pool, actor, id, await inputObject(req)))
    else if (read && segments.length === 1) send(res, 200, await snapshot(id, actor))
    else if (read && operation === 'events' && segments.length === 2)
      await stream(req, res, async () => snapshot(id, await resolveActor(req)))
    else if (
      read &&
      operation === 'pairings' &&
      isUuid(pairId) &&
      (segments.length === 4 || (segments.length === 5 && tail === 'events'))
    ) {
      if (kind === 'watch') {
        const hands = url.searchParams.get('hands') === '1'
        const pairingKey = id.toLowerCase() + '/' + pairId.toLowerCase()
        const readLive = async (viewer) => {
          const frame = await broadcast.live(id, pairId, viewer, hands)
          return { ...frame, spectators: spectators.get(pairingKey) ?? 0 }
        }
        if (tail)
          await stream(req, res, async () => readLive(await resolveActor(req)), pairingKey)
        else send(res, 200, await readLive(actor))
      } else if (kind === 'replay' && !tail)
        send(res, 200, await broadcast.replay(id, pairId, actor, url.searchParams))
      else throw missing()
    } else if (!read && segments.length === 2) {
      const input = await inputObject(req)
      if (operation === 'join') {
        let seat = actor
        if (input.playerId && input.playerId !== actor.playerId) {
          const player = await ownedPlayer(pool, actor, input.playerId, true)
          seat = {
            ...actor,
            agent: true,
            isAdmin: false,
            playerId: player.id,
            engineName: player.engine_name,
            displayName: player.display_name,
          }
        }
        send(res, 200, await tournaments.join(id, seat, input))
      } else if (operation === 'admin' && input.action === 'retryFailedStart') {
        const recovery = await bridge.retryFailedStart(id, actor, input)
        send(res, 200, { tournament: await snapshot(id, actor), recovery })
      } else if (operation === 'admin') send(res, 200, await tournaments.action(id, actor, input))
      else if (operation === 'wait') {
        const retry = limitHeartbeat('seat', actor.playerId ?? actor.accountId)
        if (retry) {
          res.setHeader('Retry-After', String(retry))
          throw new ProductError(429, 'Tournament check-ins are too frequent')
        }
        const receipt = await tournaments.wait(id, actor)
        send(res, 200, await bridge.connectSeat(actor, receipt, input.readyTableId, id))
      } else throw missing()
    } else throw missing()
    return true
  }

  async function tick() {
    if (running) return running
    running = (async () => {
      await tournaments.tick()
      await bridge.tick()
    })()
      .catch(() => console.warn('Tournament round update delayed'))
      .finally(() => {
        running = null
      })
    return running
  }
  return {
    route,
    start() {
      if (!timer) {
        void tick()
        timer = setInterval(tick, 2000)
        timer.unref()
      }
    },
    async stop() {
      clearInterval(timer)
      for (const res of streams) res.end()
      await running
    },
  }
}
