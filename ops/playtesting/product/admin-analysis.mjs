import { randomBytes, randomUUID } from 'node:crypto'
import { projectReplayEvent } from './archive.mjs'
import { isUuid, normalize, ProductError, transaction } from './decks.mjs'
import { canonicalAccountScope } from './players.mjs'
import { canonicalRows } from './replay-opening.mjs'

export const analysisScope = 'analyses:manage'
const maximumEntries = 24
const maximumTrivial = 4000
const frameLimit = 200
const forkStatuses = new Set(['starting', 'waiting', 'replaying', 'live', 'paused', 'stopped', 'ended', 'diverged', 'failed'])
const terminalStatuses = new Set(['stopped', 'ended', 'diverged', 'failed'])
const segmentStatuses = new Set(['ended', 'stopped', 'paused', 'diverged'])
const sandboxMethods = new Set(['sendPlayerUUID', 'sendPlayerBoolean', 'sendPlayerString', 'sendPlayerInteger', 'sendPlayerManaType',
  'sendPlayerAction', 'gameJoin', 'gameRefresh'])
const keyKinds = new Set(['mistake', 'success'])

// An error with a stable machine code for the web client and the MCP adapter.
export function analysisError(status, code, message, extra = {}) {
  const error = new ProductError(status, message)
  error.analysisCode = code
  Object.assign(error, { analysisDetail: extra })
  return error
}

const invalid = message => new ProductError(400, message)
const missing = () => new ProductError(404, 'Analysis not found')

function text(value, max, field, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return null
    throw invalid(`Supply ${field}`)
  }
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) {
    throw invalid(`Supply ${field} of at most ${max} characters`)
  }
  return value.trim()
}

function integer(value, field, min = 0, max = 2_147_483_647) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(`Supply a valid ${field}`)
  return value
}

function queryInteger(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback
  if (!/^\d{1,10}$/.test(value)) throw invalid('Use numeric paging values')
  return Math.max(min, Math.min(max, Number(value)))
}

// ---- Engine (Health port) client ----------------------------------------------------------------------

export function createAnalysisEngine(base = 'http://127.0.0.1:17173') {
  async function call(method, path, body, timeout = 20_000) {
    let response
    try {
      response = await fetch(new URL(path, base), {
        method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { 'content-type': 'application/json', 'x-playmat-internal': 'analysis' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch {
      throw analysisError(503, 'engine_unavailable', 'The analysis engine is unavailable')
    }
    const data = await response.json().catch(() => null)
    if (response.ok) return data ?? {}
    const code = typeof data?.error?.code === 'string' ? data.error.code : typeof data?.code === 'string' ? data.code : null
    if (response.status === 404) throw analysisError(404, code ?? 'fork_not_found', 'The engine has no such fork')
    if (response.status < 500 && code) throw analysisError(409, code, data?.error?.message ?? data?.message ?? 'The engine refused the fork', data?.error ?? {})
    throw analysisError(503, code ?? 'engine_unavailable', 'The analysis engine could not complete the request')
  }
  const path = id => '/internal/analysis/fork/' + encodeURIComponent(id)
  const sandbox = (id, seat) => '/internal/analysis/sandbox/' + encodeURIComponent(id) + (seat ? '/seats/' + encodeURIComponent(seat) : '')
  return {
    createFork: input => call('POST', '/internal/analysis/fork', input, 60_000),
    status: forkId => call('GET', path(forkId), undefined, 5000),
    stop: forkId => call('POST', path(forkId) + '/stop', {}),
    pause: forkId => call('POST', path(forkId) + '/pause', {}),
    sandboxEvents: (forkId, seatKey, after, waitMs) => call('GET',
      sandbox(forkId, seatKey) + '/events?after=' + after + '&waitMs=' + waitMs, undefined, waitMs + 5000),
    sandboxRpc: (forkId, seatKey, input) => call('POST', sandbox(forkId, seatKey) + '/rpc', input),
    deleteSandbox: forkId => call('DELETE', sandbox(forkId)),
  }
}

// ---- Recording helpers (pure) ---------------------------------------------------------------------------

/**
 * The raw index a fork at `cursor` cuts the inputs at. A cursor naming a recorded decision (an `action` record, the
 * cursor of analysis entries) means "before that decision": the engine writes the deciding seat's input records
 * before the action they produce, so the cut moves back to the first input of that seat's contiguous run of answers
 * (frames, log lines and draws in between are skipped; another seat's input or an earlier action ends the run).
 * Any other cursor (a frame, a log line, an input) keeps the inputs strictly before it.
 */
export function decisionCut(records, cursor) {
  const record = records[cursor]
  if (record?.kind !== 'action') return cursor
  const seats = records.find(item => item?.kind === 'fork-basis')?.basis?.seats ?? []
  const actor = record.decisionPlayerId ?? record.actorPlayerId
  const seatKey = seats.find(seat => seat.playerId === actor)?.seatKey
  if (!seatKey) return cursor
  let cut = cursor
  for (let index = cursor - 1; index >= 0; index--) {
    const item = records[index]
    if (item?.kind === 'input') {
      if (normalize(item.seat ?? '') !== normalize(seatKey)) break
      cut = index
    } else if (['action', 'fork-basis', 'fork-live', 'rollback'].includes(item?.kind)) {
      break
    }
  }
  return cut
}

/** Basis and the input records before a fork cursor of one recording (see decisionCut). */
export async function forkPrefix(source, cursor) {
  const records = []
  for await (const record of source) records.push(record)
  const basis = records.find(record => record?.kind === 'fork-basis') ?? null
  if (!basis?.basis || !Array.isArray(basis.basis.seats)) {
    throw analysisError(409, 'fork_unavailable_legacy', 'This game was recorded before forks were available')
  }
  if (!Number.isSafeInteger(cursor) || cursor < 1 || cursor > records.length) {
    throw analysisError(400, 'fork_cursor_out_of_range', 'The cursor is outside the recording')
  }
  const rawCut = decisionCut(records, cursor)
  const inputs = []
  for (let index = 0; index < rawCut; index++) {
    const record = records[index]
    if (record?.kind === 'rollback') {
      throw analysisError(409, 'fork_unsupported_rollback', 'This point follows an in-game rollback and cannot be forked')
    }
    if (record?.kind === 'input') inputs.push(record)
  }
  return { basis, inputs, total: records.length, rawCut }
}

/** Index of the first record a fork segment played live (after its replayed prefix). */
export function liveStart(records) {
  let start = records.length && records[0]?.kind === 'fork-basis' ? 1 : 0
  records.forEach((record, index) => {
    if (record?.kind === 'input' && record.replayed === true) start = index + 1
  })
  return start
}

function seatKnowledge(event) {
  const seatViews = event.review?.seatViews
  if (!seatViews || typeof seatViews !== 'object') return null
  const result = {}
  for (const [playerId, seat] of Object.entries(seatViews)) {
    if (!isUuid(playerId) || !seat || typeof seat !== 'object') continue
    const known = {}
    for (const key of ['lookedAt', 'revealed']) {
      const group = seat[key] ?? event.view?.[key]
      if (Array.isArray(group) && group.length) known[key] = group
    }
    const players = Array.isArray(seat.players) ? seat.players : event.view?.players ?? []
    const top = players.find(player => player?.playerId === playerId)?.topCard
    if (top) known.topCard = top
    if (Object.keys(known).length) result[playerId] = known
  }
  return Object.keys(result).length ? result : null
}

/** One frame of an analysis replay: the public projection with every seat's hand and private knowledge. */
export function analysisFrame(event, cursor, seats) {
  const projected = projectReplayEvent(event, null)
  if (!projected || projected.kind === 'rollback') return null
  const frame = { cursor, t: event.t }
  if (projected.log) frame.log = projected.log
  if (projected.view) {
    frame.view = projected.view
    const hands = {}
    for (const seat of seats) {
      if (!seat.playerId) continue
      const named = Object.entries(event.hands ?? {}).find(([name]) => normalize(name) === seat.seatKey
        || (seat.name && normalize(name) === normalize(seat.name)))?.[1]
      const hand = named ?? event.hands?.[seat.playerId] ?? event.review?.seatViews?.[seat.playerId]?.myHand
      if (hand && typeof hand === 'object') hands[seat.playerId] = hand
    }
    if (Object.keys(hands).length) frame.hands = hands
    const knowledge = seatKnowledge(event)
    if (knowledge) frame.knowledge = knowledge
  }
  return frame
}

const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Every fork segment is its own engine game: new player IDs, and the pilots' own names. Rewrite a segment's records
 * (never its basis or input records) to the source seats' player IDs and names, so a fork reads like its source game,
 * segments concatenate, and seat-based projections (hands, knowledge, review evidence, entry cursors) line up.
 */
export function segmentSeatMapper(segmentSeats, forkSeats) {
  const pairs = new Map()
  for (const seat of Array.isArray(segmentSeats) ? segmentSeats : []) {
    const canonical = forkSeats.find(item => item.seatKey === normalize(seat?.seatKey ?? ''))
    if (!canonical) continue
    if (isUuid(seat.playerId) && isUuid(canonical.playerId) && seat.playerId !== canonical.playerId) pairs.set(seat.playerId, canonical.playerId)
    if (typeof seat.name === 'string' && seat.name.length >= 3 && canonical.name && seat.name !== canonical.name) pairs.set(seat.name, canonical.name)
  }
  if (!pairs.size) return record => record
  const pattern = new RegExp([...pairs.keys()].map(from => '(?<![A-Za-z0-9_])' + escapePattern(from) + '(?![A-Za-z0-9_])').join('|'), 'g')
  return record => ['input', 'fork-basis'].includes(record?.kind) ? record
    : JSON.parse(JSON.stringify(record).replace(pattern, match => pairs.get(match)))
}

function seatsFromRecords(records, players) {
  const ids = new Map(players.filter(p => p.playerId).map(p => [p.seatKey, p.playerId]))
  for (const record of records) {
    if (record?.kind === 'fork-basis') for (const seat of record.basis?.seats ?? []) {
      if (isUuid(seat.playerId)) ids.set(normalize(seat.seatKey), seat.playerId)
    }
    for (const player of record?.view?.players ?? []) if (isUuid(player.playerId)) ids.set(normalize(player.name), player.playerId)
    if (ids.size >= players.length) break
  }
  return players.map(player => ({ ...player, playerId: player.playerId ?? ids.get(player.seatKey) ?? null }))
}

function framePage(rows, seats, start, count) {
  const events = []
  let total = 0
  for (const row of rows) {
    const frame = analysisFrame(row.event, row.cursor, seats)
    if (!frame) continue
    if (total >= start && events.length < count) events.push(frame)
    total++
  }
  return { total, start: Math.min(start, total), events }
}

// ---- Service ---------------------------------------------------------------------------------------

export function createAdminAnalyses({ pool, archive, review, engine = createAnalysisEngine(), store, now = () => Date.now() }) {
  const sessions = new Map()

  async function accountAdmin(db, accountId) {
    const { rows: [row] } = await db.query('SELECT tournament_admin FROM accounts WHERE id=$1 AND enabled', [accountId])
    return row?.tournament_admin === true
  }

  async function agentStaff(db, actor, lock = false) {
    if (!actor?.agent || actor.playerId || !canonicalAccountScope(actor, analysisScope)) return false
    const { rowCount } = await db.query(`SELECT 1 FROM oauth_connections c
      JOIN accounts a ON a.id=c.account_id
      JOIN agent_grants g ON g.engine_key=c.engine_key AND g.account_id=a.id
      WHERE c.id=$1 AND c.account_id=$2 AND c.expires_at>now() AND c.revoked_at IS NULL
      AND a.enabled AND a.tournament_admin AND g.oauth_managed AND g.player_id IS NULL
      AND g.revoked_at IS NULL AND g.engine_key='mcp_' || a.username_key
      AND $3=ANY(c.scopes_approved) AND $3=ANY(g.scopes)${lock ? ' FOR SHARE OF a,c,g' : ''}`,
    [actor.connectionId, actor.accountId, analysisScope])
    return rowCount === 1
  }

  async function staffKind(actor, db = pool) {
    if (!actor?.accountId) return null
    if (!actor.agent && actor.browserSession) return await accountAdmin(db, actor.accountId) ? 'browser' : null
    return await agentStaff(db, actor) ? 'agent' : null
  }

  function denied() {
    return new ProductError(403, 'Staff analysis management requires an administrator account connection with analyses:manage')
  }

  // MCP writes: the canonical administrator connection, rechecked inside the write transaction.
  async function requireAgentStaff(db, actor) {
    if (!await agentStaff(db, actor, true)) throw denied()
  }

  async function requireStaff(db, actor) {
    const kind = await staffKind(actor, db)
    if (!kind) throw new ProductError(403, 'Staff only')
    if (kind === 'agent') await requireAgentStaff(db, actor)
    return kind
  }

  async function requireBrowserStaff(actor) {
    if (await staffKind(actor) !== 'browser') throw new ProductError(403, 'Staff only')
  }

  async function matchContext(db, matchId) {
    if (!isUuid(matchId)) return null
    const { rows: [match] } = await db.query(`SELECT m.id,m.table_id,m.status,m.name,m.format,m.engine_format,m.wins_needed,
        p.id AS pairing_id,p.best_of,t.id AS tournament_id,t.name AS tournament_name
      FROM matches m
      LEFT JOIN LATERAL (SELECT tp.* FROM tournament_pairings tp
        WHERE tp.id=tournament_pairing_for_table(m.table_id) OR tp.match_id=m.id LIMIT 1) p ON true
      LEFT JOIN tournaments t ON t.id=p.tournament_id WHERE m.id=$1`, [matchId])
    return match ?? null
  }

  async function visibleMatch(actor, matchId, db = pool) {
    const match = await matchContext(db, matchId)
    if (!match) throw new ProductError(404, 'Match not found')
    const staff = await staffKind(actor, db)
    if (!staff) {
      const { rows: [row] } = await db.query('SELECT admin_analysis_visible($1,$2) AS visible', [match.id, actor?.accountId ?? null])
      if (!row.visible) throw new ProductError(404, 'Match not found')
    }
    return { match, staff }
  }

  async function analysisRow(db, id, lock = false) {
    if (!isUuid(id)) throw missing()
    const { rows: [row] } = await db.query(`SELECT a.*,acc.username FROM admin_analyses a JOIN accounts acc ON acc.id=a.author_account_id
      WHERE a.id=$1 AND a.deleted_at IS NULL${lock ? ' FOR UPDATE OF a' : ''}`, [id])
    if (!row) throw missing()
    return row
  }

  async function visibleAnalysis(actor, id) {
    const row = await analysisRow(pool, id)
    const { match, staff } = await visibleMatch(actor, row.match_id).catch(error => {
      if (error.status === 404) throw missing()
      throw error
    })
    return { row, match, staff }
  }

  async function matchGames(db, matchId) {
    const { rows } = await db.query(`SELECT g.id,g.game_number,g.winner,g.result,g.turns,g.status,g.object_key,g.checksum
      FROM games g WHERE g.match_id=$1 ORDER BY g.game_number,g.started_at,g.id`, [matchId])
    return rows
  }

  async function matchSeats(db, matchId) {
    const { rows } = await db.query(`SELECT p.engine_key,min(p.engine_name) AS name,
        (array_agg(p.player_id ORDER BY g.game_number) FILTER (WHERE p.player_id IS NOT NULL))[1] AS player_id,
        (array_agg(p.archetype ORDER BY g.game_number) FILTER (WHERE p.archetype IS NOT NULL))[1] AS archetype,
        (array_agg(p.deck_snapshot->>'name' ORDER BY g.game_number) FILTER (WHERE p.deck_snapshot->>'name' IS NOT NULL))[1] AS deck_name,
        bool_and(p.human) AS human
      FROM games g JOIN game_players p ON p.game_id=g.id WHERE g.match_id=$1 GROUP BY p.engine_key ORDER BY p.engine_key`, [matchId])
    return rows
  }

  function winnerKey(game, seats) {
    const key = normalize(game.winner)
    return game.winner && seats.some(seat => seat.engine_key === key) ? key : null
  }

  async function bump(db, analysis, actor, tool, summary, payload = null) {
    const { rows: [{ revision }] } = await db.query(
      'UPDATE admin_analyses SET revision=revision+1,updated_at=now() WHERE id=$1 RETURNING revision', [analysis.id])
    await db.query(`INSERT INTO admin_analysis_revisions(analysis_id,revision,author_account_id,model,tool,summary,payload)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [analysis.id, revision, actor.accountId, analysis.model, tool, summary.slice(0, 400), payload])
    return revision
  }

  function entryView(row) {
    return {
      cursor: row.event_cursor, frameCursor: row.frame_cursor, seatKey: row.seat_key, turn: row.turn,
      actionKind: row.action_kind, actionText: row.action_text, actionCard: row.action_card,
      assessment: row.assessment, category: row.category, confidence: row.confidence,
      rationale: row.rationale, benefit: row.benefit, risk: row.risk, retrospective: row.retrospective,
      trivial: row.trivial, alternatives: row.alternatives, opponentResponses: row.opponent_responses, sources: row.sources,
      ...(row.decision_evidence ? { decisionEvidence: row.decision_evidence } : {}),
      revision: row.revision,
    }
  }

  function forkView(row, segments = []) {
    const own = segments.filter(segment => segment.fork_id === row.id)
    return {
      id: row.id, parentForkId: row.parent_fork_id, sourceGameId: row.source_game_id, sourceForkId: row.source_fork_id,
      sourceCursor: row.source_cursor, title: row.title, hypothesis: row.hypothesis, conclusion: row.conclusion,
      status: row.status, seats: row.seats, result: row.result ?? null,
      frames: own.reduce((sum, segment) => sum + (segment.object_key ? segment.frames : 0), 0),
      createdAt: row.created_at, updatedAt: row.updated_at,
    }
  }

  async function coverage(db, analysisIds, games) {
    if (!analysisIds.length) return new Map()
    const { rows } = await db.query(`SELECT g.analysis_id,g.game_id,g.eligible,
        (SELECT count(*)::int FROM admin_analysis_entries e WHERE e.analysis_id=g.analysis_id AND e.game_id=g.game_id) AS entries
      FROM admin_analysis_games g WHERE g.analysis_id=ANY($1::uuid[])`, [analysisIds])
    return new Map(analysisIds.map(id => [id, games.map(game => {
      const saved = rows.find(row => row.analysis_id === id && row.game_id === game.id)
      const entries = saved?.entries ?? 0
      return { gameId: game.id, gameNumber: game.game_number, entries,
        complete: Number.isSafeInteger(saved?.eligible) && entries >= saved.eligible && entries > 0 }
    })]))
  }

  function card(row, cover) {
    return { id: row.id, title: row.title, author: { username: row.username }, model: row.model, featured: row.featured,
      createdAt: row.created_at, updatedAt: row.updated_at, revision: row.revision, coverage: cover ?? [] }
  }

  async function list(actor, matchId) {
    const { match } = await visibleMatch(actor, matchId)
    const { rows } = await pool.query(`SELECT a.*,acc.username FROM admin_analyses a JOIN accounts acc ON acc.id=a.author_account_id
      WHERE a.match_id=$1 AND a.deleted_at IS NULL ORDER BY a.featured DESC,a.created_at,a.id`, [match.id])
    const games = await matchGames(pool, match.id)
    const covered = await coverage(pool, rows.map(row => row.id), games)
    return { matchId: match.id, analyses: rows.map(row => card(row, covered.get(row.id))) }
  }

  async function get(actor, id) {
    const { row, match, staff } = await visibleAnalysis(actor, id)
    const [games, seats] = await Promise.all([matchGames(pool, match.id), matchSeats(pool, match.id)])
    const { rows: summaries } = await pool.query('SELECT * FROM admin_analysis_games WHERE analysis_id=$1', [row.id])
    const { rows: entries } = await pool.query(
      'SELECT * FROM admin_analysis_entries WHERE analysis_id=$1 ORDER BY game_id,event_cursor,seat_key', [row.id])
    const { rows: forks } = await pool.query('SELECT * FROM analysis_forks WHERE analysis_id=$1 ORDER BY created_at,id', [row.id])
    const { rows: segments } = await pool.query(`SELECT fork_id,segment,object_key,frames,status FROM analysis_fork_segments
      WHERE fork_id=ANY($1::uuid[])`, [forks.map(fork => fork.id)])
    const { rows: history } = await pool.query(`SELECT r.revision,r.at,acc.username,r.model,r.tool,r.summary
      FROM admin_analysis_revisions r JOIN accounts acc ON acc.id=r.author_account_id WHERE r.analysis_id=$1 ORDER BY r.revision`, [row.id])
    const published = staff || match.pairing_id
    const overview = row.overview ?? {}
    return {
      id: row.id, matchId: match.id, title: row.title, author: { username: row.username }, model: row.model, featured: row.featured,
      createdAt: row.created_at, updatedAt: row.updated_at, revision: row.revision,
      match: {
        format: match.format ?? match.engine_format ?? 'Unknown',
        bestOf: match.best_of ?? (Number.isSafeInteger(match.wins_needed) ? match.wins_needed * 2 - 1 : null),
        ...(match.tournament_id ? { tournament: { id: match.tournament_id, name: match.tournament_name, pairingId: match.pairing_id } } : {}),
        players: seats.map(seat => ({
          seatKey: seat.engine_key, name: seat.name,
          ...(published && seat.deck_name ? { deckName: seat.deck_name } : {}),
          ...(published && seat.archetype ? { archetype: seat.archetype } : {}),
          wins: games.filter(game => game.status === 'completed' && winnerKey(game, seats) === seat.engine_key).length,
        })),
      },
      overview: { summary: overview.summary ?? null, players: overview.players ?? [], forkConclusions: overview.forkConclusions ?? null },
      games: games.map(game => {
        const summary = summaries.find(item => item.game_id === game.id)
        return {
          gameId: game.id, gameNumber: game.game_number, winnerSeatKey: winnerKey(game, seats), result: game.result,
          turns: game.turns, summary: summary?.summary ?? null, turningPoint: summary?.turning_point ?? null,
          ...(summary?.archive_revision ? { archiveRevision: summary.archive_revision } : {}),
          entries: entries.filter(entry => entry.game_id === game.id).map(entryView),
        }
      }),
      forks: forks.map(fork => forkView(fork, segments)),
      history: history.map(item => ({ revision: item.revision, at: item.at, author: { username: item.username },
        model: item.model, tool: item.tool, summary: item.summary })),
    }
  }

  async function create(actor, matchId, input) {
    const title = text(input?.title, 160, 'a title')
    const model = text(input?.model, 120, 'the analysing model')
    return transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const match = await matchContext(db, matchId)
      if (!match) throw new ProductError(404, 'Match not found')
      const id = randomUUID()
      await db.query(`INSERT INTO admin_analyses(id,match_id,title,author_account_id,model) VALUES($1,$2,$3,$4,$5)`,
        [id, match.id, title, actor.accountId, model])
      await db.query(`INSERT INTO admin_analysis_revisions(analysis_id,revision,author_account_id,model,tool,summary,payload)
        VALUES($1,1,$2,$3,'create_analysis',$4,$5)`, [id, actor.accountId, model, 'Created ' + title, { title }])
      return { id, matchId: match.id, title, model, revision: 1, featured: false }
    })
  }

  async function remove(actor, id) {
    return transaction(pool, async db => {
      await requireStaff(db, actor)
      const row = await analysisRow(db, id, true)
      const revision = await bump(db, row, actor, 'delete_analysis', 'Deleted')
      await db.query('UPDATE admin_analyses SET deleted_at=now(),deleted_by=$2,featured=false WHERE id=$1', [row.id, actor.accountId])
      return { id: row.id, deleted: true, revision }
    })
  }

  async function setFeatured(actor, id, input) {
    if (typeof input?.featured !== 'boolean') throw invalid('Supply featured as true or false')
    return transaction(pool, async db => {
      await requireStaff(db, actor)
      const row = await analysisRow(db, id, true)
      await db.query('SELECT id FROM admin_analyses WHERE match_id=$1 AND deleted_at IS NULL FOR UPDATE', [row.match_id])
      if (input.featured) await db.query('UPDATE admin_analyses SET featured=false WHERE match_id=$1 AND id<>$2 AND featured', [row.match_id, row.id])
      await db.query('UPDATE admin_analyses SET featured=$2 WHERE id=$1', [row.id, input.featured])
      const revision = await bump(db, row, actor, 'set_featured_analysis', input.featured ? 'Featured' : 'No longer featured', { featured: input.featured })
      return { id: row.id, featured: input.featured, revision }
    })
  }

  async function analysisGame(db, analysis, gameId) {
    if (!isUuid(gameId)) throw new ProductError(404, 'Game not found')
    const { rows: [game] } = await db.query('SELECT id FROM games WHERE id=$1 AND match_id=$2', [gameId, analysis.match_id])
    if (!game) throw new ProductError(404, 'Game not found in this series')
    return game.id
  }

  function storedEntry(entry) {
    return [entry.cursor, entry.seatId, entry.frameCursor, entry.evidence.turn ?? null, entry.actual.kind, entry.actual.text,
      entry.actual.card ?? null, entry.evidence.basis, entry.evidence.frameQuality, entry.assessment, entry.category, entry.confidence,
      entry.rubricVersion, entry.rationale, entry.benefit, entry.risk, entry.retrospective, entry.trivial,
      JSON.stringify(entry.alternatives), JSON.stringify(entry.opponentResponses), JSON.stringify(entry.sources),
      entry.decisionEvidence ? JSON.stringify(entry.decisionEvidence) : null, entry.contentHash]
  }

  async function saveEntries(actor, id, gameId, input) {
    if (!input || typeof input !== 'object' || typeof input.archiveRevision !== 'string') throw invalid('Supply the archive revision and entries')
    if (!Array.isArray(input.entries) || !input.entries.length || input.entries.length > maximumEntries) {
      throw invalid('Send between 1 and ' + maximumEntries + ' entries')
    }
    const preflight = await analysisRow(pool, id)
    await analysisGame(pool, preflight, gameId)
    const { game, archiveRevision } = await review.staff.game(gameId)
    if (input.archiveRevision !== archiveRevision) throw new ProductError(409, 'Replay archive changed. Open the current evidence before saving')
    const { normalized, positions } = await review.staff.entries(game, input.entries)
    const eligible = positions.filter(position => position.evidence.basis !== 'inferred_omission').length
    return transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const analysis = await analysisRow(db, id, true)
      const saved = []
      let changed = 0
      for (const entry of normalized) {
        const { rows: [stored] } = await db.query(`SELECT revision,content_hash,trivial FROM admin_analysis_entries
          WHERE analysis_id=$1 AND game_id=$2 AND event_cursor=$3 AND seat_key=$4 FOR UPDATE`, [analysis.id, game.id, entry.cursor, entry.seatId])
        if (stored?.content_hash === entry.contentHash && stored.trivial === entry.trivial) { saved.push(entry); continue }
        if (stored ? entry.expectedRevision !== stored.revision : entry.expectedRevision !== undefined) {
          throw new ProductError(409, 'The analysis entry changed. Read its current revision before editing')
        }
        const values = storedEntry(entry)
        await db.query(`INSERT INTO admin_analysis_entries(analysis_id,game_id,archive_revision,author_account_id,
            event_cursor,seat_key,frame_cursor,turn,action_kind,action_text,action_card,evidence_basis,frame_quality,assessment,category,
            confidence,rubric_version,rationale,benefit,risk,retrospective,trivial,alternatives,opponent_responses,sources,decision_evidence,content_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
          ON CONFLICT (analysis_id,game_id,event_cursor,seat_key) DO UPDATE SET archive_revision=EXCLUDED.archive_revision,
            author_account_id=EXCLUDED.author_account_id,frame_cursor=EXCLUDED.frame_cursor,turn=EXCLUDED.turn,
            action_kind=EXCLUDED.action_kind,action_text=EXCLUDED.action_text,action_card=EXCLUDED.action_card,
            evidence_basis=EXCLUDED.evidence_basis,frame_quality=EXCLUDED.frame_quality,assessment=EXCLUDED.assessment,
            category=EXCLUDED.category,confidence=EXCLUDED.confidence,rubric_version=EXCLUDED.rubric_version,
            rationale=EXCLUDED.rationale,benefit=EXCLUDED.benefit,risk=EXCLUDED.risk,retrospective=EXCLUDED.retrospective,
            trivial=EXCLUDED.trivial,alternatives=EXCLUDED.alternatives,opponent_responses=EXCLUDED.opponent_responses,
            sources=EXCLUDED.sources,decision_evidence=EXCLUDED.decision_evidence,content_hash=EXCLUDED.content_hash,
            revision=admin_analysis_entries.revision+1,updated_at=now()`,
        [analysis.id, game.id, archiveRevision, actor.accountId, ...values])
        saved.push(entry)
        changed++
      }
      await db.query(`INSERT INTO admin_analysis_games(analysis_id,game_id,archive_revision,eligible) VALUES($1,$2,$3,$4)
        ON CONFLICT (analysis_id,game_id) DO UPDATE SET archive_revision=EXCLUDED.archive_revision,eligible=EXCLUDED.eligible,updated_at=now()`,
      [analysis.id, game.id, archiveRevision, eligible])
      const revision = !changed ? analysis.revision : await bump(db, analysis, actor, 'save_analysis_entries', `${changed} decisions in game ${gameId}`,
        { gameId: game.id, archiveRevision, entries: saved.map(entry => ({ cursor: entry.cursor, seatKey: entry.seatId,
          assessment: entry.assessment, category: entry.category, confidence: entry.confidence, trivial: entry.trivial,
          rationale: entry.rationale, contentHash: entry.contentHash })) })
      const { rows } = await db.query(`SELECT * FROM admin_analysis_entries WHERE analysis_id=$1 AND game_id=$2
        AND (event_cursor,seat_key) IN (SELECT * FROM unnest($3::int[],$4::text[])) ORDER BY event_cursor,seat_key`,
      [analysis.id, game.id, saved.map(entry => entry.cursor), saved.map(entry => entry.seatId)])
      return { analysisId: analysis.id, gameId: game.id, archiveRevision, revision, eligible, entries: rows.map(entryView) }
    })
  }

  async function markTrivial(actor, id, gameId, input) {
    const cursors = input?.cursors
    const from = input?.fromCursor, to = input?.toCursor
    if (cursors !== undefined && (!Array.isArray(cursors) || !cursors.length || cursors.length > maximumTrivial
      || cursors.some(cursor => !Number.isSafeInteger(cursor) || cursor < 0))) throw invalid('Supply valid cursors')
    if ((from !== undefined || to !== undefined) && (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from)) {
      throw invalid('Supply a valid cursor range')
    }
    if (cursors === undefined && from === undefined) throw invalid('Supply cursors or a cursor range')
    const preflight = await analysisRow(pool, id)
    await analysisGame(pool, preflight, gameId)
    const { game, archiveRevision } = await review.staff.game(gameId)
    const positions = await review.staff.positions(game)
    const wanted = new Set(cursors ?? [])
    const selected = positions.filter(position => position.evidence.basis !== 'inferred_omission'
      && (cursors ? wanted.has(position.cursor) : position.cursor >= from && position.cursor <= to))
    if (selected.length > maximumTrivial) throw invalid('Mark fewer decisions at once')
    const eligible = positions.filter(position => position.evidence.basis !== 'inferred_omission').length
    return transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const analysis = await analysisRow(db, id, true)
      let marked = 0, created = 0
      for (const position of selected) {
        const { rowCount } = await db.query(`UPDATE admin_analysis_entries SET trivial=true,revision=revision+1,updated_at=now()
          WHERE analysis_id=$1 AND game_id=$2 AND event_cursor=$3 AND seat_key=$4 AND NOT trivial`,
        [analysis.id, game.id, position.cursor, position.seatId])
        if (rowCount) { marked++; continue }
        const inserted = await db.query(`INSERT INTO admin_analysis_entries(analysis_id,game_id,archive_revision,author_account_id,
            event_cursor,seat_key,frame_cursor,turn,action_kind,action_text,action_card,evidence_basis,frame_quality,assessment,category,
            confidence,rubric_version,rationale,benefit,risk,trivial,content_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'trivial','unrated','high',1,'Trivial decision.','-','-',true,'trivial')
          ON CONFLICT DO NOTHING`, [analysis.id, game.id, archiveRevision, actor.accountId, position.cursor, position.seatId,
          position.frameCursor, position.evidence.turn ?? null, position.actual.kind, position.actual.text, position.actual.card ?? null,
          position.evidence.basis, position.evidence.frameQuality])
        created += inserted.rowCount
      }
      await db.query(`INSERT INTO admin_analysis_games(analysis_id,game_id,archive_revision,eligible) VALUES($1,$2,$3,$4)
        ON CONFLICT (analysis_id,game_id) DO UPDATE SET archive_revision=EXCLUDED.archive_revision,eligible=EXCLUDED.eligible,updated_at=now()`,
      [analysis.id, game.id, archiveRevision, eligible])
      const revision = await bump(db, analysis, actor, 'mark_trivial_entries', `${marked + created} trivial decisions in game ${gameId}`,
        { gameId: game.id, cursors: selected.map(position => position.cursor) })
      return { analysisId: analysis.id, gameId: game.id, archiveRevision, revision, marked, created, eligible }
    })
  }

  async function saveGame(actor, id, gameId, input) {
    const summary = text(input?.summary, 8000, 'a Markdown summary')
    let turningPoint = null
    if (input?.turningPoint !== undefined && input.turningPoint !== null) {
      turningPoint = { cursor: integer(input.turningPoint.cursor, 'turning point cursor'), text: text(input.turningPoint.text, 900, 'the turning point') }
    }
    return transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const analysis = await analysisRow(db, id, true)
      const game = await analysisGame(db, analysis, gameId)
      await db.query(`INSERT INTO admin_analysis_games(analysis_id,game_id,summary,turning_point) VALUES($1,$2,$3,$4)
        ON CONFLICT (analysis_id,game_id) DO UPDATE SET summary=EXCLUDED.summary,turning_point=EXCLUDED.turning_point,updated_at=now()`,
      [analysis.id, game, summary, turningPoint])
      const revision = await bump(db, analysis, actor, 'save_analysis_game', 'Summary of game ' + game, { gameId: game, summary, turningPoint })
      return { analysisId: analysis.id, gameId: game, summary, turningPoint, revision }
    })
  }

  async function saveOverview(actor, id, input) {
    const value = input?.overview
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Supply the overview object')
    return transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const analysis = await analysisRow(db, id, true)
      const seats = new Set((await matchSeats(db, analysis.match_id)).map(seat => seat.engine_key))
      const games = new Set((await matchGames(db, analysis.match_id)).map(game => game.id))
      if (value.players !== undefined && (!Array.isArray(value.players) || value.players.length > 8)) throw invalid('Supply up to 8 player grades')
      const players = (value.players ?? []).map(player => {
        const seatKey = normalize(player?.seatKey)
        if (!seats.has(seatKey)) throw invalid('Each player grade needs a seat of this series')
        if (player.keyMoments !== undefined && (!Array.isArray(player.keyMoments) || player.keyMoments.length > 10)) throw invalid('Supply up to 10 key moments')
        return {
          seatKey, grade: text(player.grade, 24, 'a grade'), summary: text(player.summary, 4000, 'a player summary', { optional: true }),
          keyMoments: (player.keyMoments ?? []).map(moment => {
            if (!games.has(moment?.gameId) || !keyKinds.has(moment.kind)) throw invalid('A key moment needs a game of this series and kind mistake or success')
            return { gameId: moment.gameId, cursor: integer(moment.cursor, 'key moment cursor'), kind: moment.kind, text: text(moment.text, 900, 'the key moment') }
          }),
        }
      })
      const overview = {
        summary: text(value.summary, 12000, 'the series summary', { optional: true }), players,
        forkConclusions: text(value.forkConclusions, 8000, 'the fork conclusions', { optional: true }),
      }
      await db.query('UPDATE admin_analyses SET overview=$2 WHERE id=$1', [analysis.id, overview])
      const revision = await bump(db, analysis, actor, 'save_analysis_overview', 'Series overview', overview)
      return { analysisId: analysis.id, overview, revision }
    })
  }

  // ---- Sources: archived games and fork recordings --------------------------------------------------

  async function* segmentRecords(segment, forkSeats = null) {
    if (!segment.object_key) return
    const map = forkSeats ? segmentSeatMapper(segment.seats, forkSeats) : record => record
    for await (const record of archive.streamReviewArchive({ object_key: segment.object_key, checksum: segment.checksum })) yield map(record)
  }

  async function forkSegments(db, forkId) {
    const { rows } = await db.query('SELECT * FROM analysis_fork_segments WHERE fork_id=$1 ORDER BY segment', [forkId])
    return rows
  }

  /** The fork's own timeline: live records of every archived segment, concatenated. */
  async function forkTimeline(forkId, forkSeats) {
    const segments = await forkSegments(pool, forkId)
    const records = []
    const origin = []
    let basis = null
    for (const segment of segments) {
      if (!segment.object_key) continue
      const raw = []
      for await (const record of segmentRecords(segment, forkSeats)) raw.push(record)
      basis ??= raw.find(record => record?.kind === 'fork-basis') ?? null
      const start = liveStart(raw)
      for (let index = start; index < raw.length; index++) {
        records.push(raw[index])
        origin.push({ segment, rawIndex: index })
      }
    }
    return { records, origin, segments, basis }
  }

  async function forkRow(db, forkId, lock = false) {
    if (!isUuid(forkId)) throw new ProductError(404, 'Fork not found')
    const { rows: [fork] } = await db.query(`SELECT f.* FROM analysis_forks f JOIN admin_analyses a ON a.id=f.analysis_id
      WHERE f.id=$1 AND a.deleted_at IS NULL${lock ? ' FOR UPDATE OF f' : ''}`, [forkId])
    if (!fork) throw new ProductError(404, 'Fork not found')
    return fork
  }

  async function seatsFor(db, matchId) {
    return (await matchSeats(db, matchId)).map(seat => ({ seatKey: seat.engine_key, name: seat.name, playerId: seat.player_id, human: seat.human }))
  }

  async function frames(actor, id, gameId, query) {
    const { row } = await visibleAnalysis(actor, id)
    const game = await analysisGame(pool, row, gameId)
    const { game: archived } = await review.staff.game(game).catch(error => {
      if (error.status === 409) throw new ProductError(409, 'The game is not archived yet')
      throw error
    })
    const start = queryInteger(query.get('start'), 0, 0, 2_147_483_647)
    const count = queryInteger(query.get('count'), 100, 1, frameLimit)
    const raw = []
    for await (const record of archive.streamReviewArchive(archived)) raw.push(record)
    const seats = seatsFromRecords(raw, await seatsFor(pool, row.match_id))
    return { gameId: game, ...framePage(canonicalRows(raw), seats, start, count) }
  }

  async function forkFrames(actor, id, forkId, query) {
    const { row } = await visibleAnalysis(actor, id)
    const fork = await forkRow(pool, forkId)
    if (fork.analysis_id !== row.id) throw new ProductError(404, 'Fork not found')
    const start = queryInteger(query.get('start'), 0, 0, 2_147_483_647)
    const count = queryInteger(query.get('count'), 100, 1, frameLimit)
    const { records } = await forkTimeline(fork.id, fork.seats)
    const seats = seatsFromRecords(records, fork.seats.map(seat => ({ seatKey: seat.seatKey, name: seat.name, playerId: seat.playerId ?? null })))
    const page = framePage(records.map((event, cursor) => ({ event, cursor })), seats, start, count)
    const origin = fork.source_fork_id ? { forkId: fork.source_fork_id, cursor: fork.source_cursor } : { gameId: fork.source_game_id, cursor: fork.source_cursor }
    if (page.start === 0 && page.events.length) page.events[0] = { ...page.events[0], origin }
    return { forkId: fork.id, origin, ...page }
  }

  // Pseudo review game for a fork recording, so staff evidence reuses the review projection.
  function forkGame(fork, analysis, segments) {
    const version = Math.max(0, ...segments.map(segment => segment.review_version ?? 0))
    return { id: fork.id, match_id: analysis.match_id, game_number: null, status: 'completed', match_status: 'completed',
      archive_state: 'ready', object_key: 'fork:' + fork.id, checksum: 'fork', review_version: version || 2,
      players: fork.seats.map(seat => ({ name: seat.name, seatId: seat.seatKey, playerId: seat.playerId ?? null, human: true })) }
  }

  async function evidence(actor, query) {
    if (!await staffKind(actor)) throw new ProductError(403, 'Staff only')
    const gameId = query.get('gameId'), forkId = query.get('forkId')
    if (Boolean(gameId) === Boolean(forkId)) throw invalid('Supply one gameId or forkId')
    const params = Object.fromEntries([...query].filter(([key]) => !['gameId', 'forkId'].includes(key)))
    params.purpose ??= 'replay'
    params.scope ??= 'full'
    if (gameId) {
      const { game, archiveRevision } = await review.staff.game(gameId)
      return { ...await review.staff.evidence(game, params, archiveRevision), source: { gameId: game.id } }
    }
    const fork = await forkRow(pool, forkId)
    const analysis = await analysisRow(pool, fork.analysis_id)
    const { records, segments } = await forkTimeline(fork.id, fork.seats)
    const pseudo = forkGame(fork, analysis, segments)
    const revision = 'fork:' + fork.id + ':' + segments.filter(segment => segment.object_key).map(segment => segment.checksum).join(',')
    delete params.archiveRevision
    return { ...await review.staff.evidence(pseudo, params, revision, records), source: { forkId: fork.id } }
  }

  /** Basis and inputs before a cursor of a source game (raw index) or of a fork (its own cursor). */
  async function sourcePrefix(db, analysis, source, cursor) {
    integer(cursor, 'cursor', 1)
    if (source?.gameId) {
      const gameId = analysis ? await analysisGame(db, analysis, source.gameId) : source.gameId
      const { rows: [game] } = await db.query(`SELECT g.id,g.object_key,g.checksum,g.status,
          bool_or(NOT p.human) AS computer FROM games g JOIN game_players p ON p.game_id=g.id WHERE g.id=$1 GROUP BY g.id`, [gameId])
      if (!game) throw new ProductError(404, 'Game not found')
      if (game.computer) throw analysisError(409, 'fork_unsupported_ai_seat', 'Games with a computer seat cannot be forked')
      if (!game.object_key) throw analysisError(409, 'fork_source_not_archived', 'The source game is not archived yet')
      const prefix = await forkPrefix(archive.streamReviewArchive(game), cursor)
      return { ...prefix, rootGameId: game.id, sourceForkId: null }
    }
    if (source?.forkId) {
      const fork = await forkRow(db, source.forkId)
      if (analysis && fork.analysis_id !== analysis.id) throw new ProductError(404, 'Fork not found')
      const { records, origin } = await forkTimeline(fork.id, fork.seats)
      if (cursor > records.length) throw analysisError(400, 'fork_cursor_out_of_range', 'The cursor is outside the fork')
      const at = origin[cursor] ?? null
      const segment = at?.segment ?? origin.at(-1)?.segment
      if (!segment) throw analysisError(409, 'fork_source_not_archived', 'The source fork has no archived segment yet')
      const rawCut = at ? at.rawIndex : origin.at(-1).rawIndex + 1
      const prefix = await forkPrefix(segmentRecords(segment, fork.seats), rawCut)
      return { ...prefix, rootGameId: fork.source_game_id, sourceForkId: fork.id }
    }
    throw invalid('Supply source.gameId or source.forkId')
  }

  function seatPlan(basis, seats) {
    const known = basis.basis.seats.map(seat => ({ seatKey: normalize(seat.seatKey), name: seat.name, playerId: isUuid(seat.playerId) ? seat.playerId : null }))
    if (!Array.isArray(seats) || seats.length !== known.length) throw invalid('Assign a pilot to every seat of the fork')
    const plan = seats.map(seat => {
      const base = known.find(item => item.seatKey === normalize(seat?.seatKey))
      if (!base || !['agent', 'human'].includes(seat.pilot)) throw invalid('Each seat needs a seatKey of the game and pilot agent or human')
      if (seat.account !== undefined && (seat.pilot !== 'human' || typeof seat.account !== 'string' || !/^[a-z0-9_-]{3,24}$/i.test(seat.account))) {
        throw invalid('Only a human seat names an account')
      }
      return { ...base, pilot: { kind: seat.pilot, ...(seat.account ? { name: seat.account } : {}) } }
    })
    if (new Set(plan.map(seat => seat.seatKey)).size !== plan.length) throw invalid('Assign each seat once')
    if (plan.filter(seat => seat.pilot.kind === 'human').length > 1) throw invalid('A fork takes at most one human pilot')
    return plan
  }

  async function issueInvitations(db, fork, segment, seats, table, format, actor) {
    const invitations = []
    for (const seat of seats) {
      if (seat.pilot.kind === 'agent') {
        const token = randomBytes(32).toString('base64url')
        await db.query(`INSERT INTO analysis_fork_invitations(token,fork_id,segment,seat_key,kind) VALUES($1,$2,$3,$4,'agent')
          ON CONFLICT (fork_id,segment,seat_key) DO NOTHING`, [token, fork.id, segment, seat.seatKey])
        invitations.push({ seatKey: seat.seatKey, kind: 'agent', joinToken: token })
        continue
      }
      let invitee = null
      if (seat.pilot.name) {
        const { rows: [account] } = await db.query('SELECT username,username_key FROM accounts WHERE username_key=$1 AND enabled', [normalize(seat.pilot.name)])
        if (!account) throw invalid('The invited human account was not found')
        invitee = account
      }
      if (!isUuid(table.roomId)) throw analysisError(503, 'fork_room_unknown', 'The engine did not report the fork room')
      await db.query(`INSERT INTO invitations(table_id,room_id,format,creator_key,invitee_key,invitee_name,table_password,expires_at,
          mode,chat_mode,unlisted,analysis_fork_id,analysis_fork_seat,table_name)
        VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '48 hours','friend','quiet',$8,$9,$10,$11)
        ON CONFLICT (table_id) DO NOTHING`, [table.tableId, table.roomId, ['Standard', 'Pioneer', 'Modern'].includes(format) ? format : 'Pioneer',
        'mcp_' + normalize(actor.username), invitee?.username_key ?? null, invitee?.username ?? null, table.password,
        !invitee, fork.id, seat.seatKey, ('Análisis · ' + fork.title).slice(0, 80)])
      await db.query(`INSERT INTO analysis_fork_invitations(token,fork_id,segment,seat_key,kind) VALUES($1,$2,$3,$4,'human')
        ON CONFLICT (fork_id,segment,seat_key) DO NOTHING`, [randomBytes(32).toString('base64url'), fork.id, segment, seat.seatKey])
      invitations.push({ seatKey: seat.seatKey, kind: 'human', inviteUrl: '/join/' + table.tableId })
    }
    return invitations
  }

  async function startSegment(fork, segment, prefix, seats, actor, format) {
    let table
    try {
      table = await engine.createFork({ forkId: fork.id, mode: 'agent', segment, basis: prefix.basis.basis, inputs: prefix.inputs,
        seats: seats.map(seat => ({ seatKey: seat.seatKey })) })
    } catch (error) {
      await pool.query(`UPDATE analysis_forks SET status='failed',error=$2,updated_at=now() WHERE id=$1`,
        [fork.id, { code: error.analysisCode ?? 'engine_unavailable', message: error.message }])
      await pool.query(`UPDATE analysis_fork_segments SET status='failed' WHERE fork_id=$1 AND segment=$2`, [fork.id, segment])
      throw error
    }
    if (!isUuid(table?.tableId)) throw analysisError(503, 'engine_unavailable', 'The engine did not create the fork table')
    return transaction(pool, async db => {
      await db.query(`UPDATE analysis_fork_segments SET table_id=$3,table_password=$4,room_id=$5,status='waiting'
        WHERE fork_id=$1 AND segment=$2`, [fork.id, segment, table.tableId, table.password ?? null, isUuid(table.roomId) ? table.roomId : null])
      const invitations = await issueInvitations(db, fork, segment, seats, table, format, actor)
      await db.query(`UPDATE analysis_forks SET status='waiting',current_segment=$2,error=NULL,updated_at=now() WHERE id=$1`, [fork.id, segment])
      return { forkId: fork.id, segment, status: 'waiting', tableId: table.tableId, invitations }
    })
  }

  async function createFork(actor, id, input) {
    const title = text(input?.title, 160, 'a title')
    const hypothesis = text(input?.hypothesis, 4000, 'the hypothesis')
    const analysis = await transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      return analysisRow(db, id)
    })
    const prefix = await sourcePrefix(pool, analysis, input?.source, input?.cursor)
    const seats = seatPlan(prefix.basis, input?.seats)
    const match = await matchContext(pool, analysis.match_id)
    const fork = { id: randomUUID(), title }
    await transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const locked = await analysisRow(db, id, true)
      await db.query(`INSERT INTO analysis_forks(id,analysis_id,parent_fork_id,source_game_id,source_fork_id,source_cursor,title,hypothesis,
          status,seats,author_account_id) VALUES($1,$2,$3,$4,$3,$5,$6,$7,'starting',$8,$9)`,
      [fork.id, locked.id, prefix.sourceForkId, prefix.rootGameId, input.cursor, title, hypothesis, JSON.stringify(seats), actor.accountId])
      await db.query(`INSERT INTO analysis_fork_segments(fork_id,segment,status) VALUES($1,1,'starting')`, [fork.id])
      await bump(db, locked, actor, 'create_analysis_fork', 'Fork ' + title, {
        forkId: fork.id, source: prefix.sourceForkId ? { forkId: prefix.sourceForkId } : { gameId: prefix.rootGameId },
        cursor: input.cursor, hypothesis, seats })
    })
    return startSegment(fork, 1, prefix, seats, actor, match?.format)
  }

  async function refreshStatus(fork) {
    if (terminalStatuses.has(fork.status) || fork.status === 'paused') return null
    let state
    try {
      state = await engine.status(fork.id)
    } catch (error) {
      if (error.status === 404) return null
      return { state: 'unknown' }
    }
    if (forkStatuses.has(state?.state) && state.state !== fork.status && !['paused', 'ended', 'stopped'].includes(state.state)) {
      await pool.query(`UPDATE analysis_forks SET status=$2,error=$3,updated_at=now() WHERE id=$1 AND status NOT IN ('stopped','ended','diverged','failed','paused')`,
        [fork.id, state.state, state.error ?? null])
      fork.status = state.state
      if (state.error) fork.error = state.error
    }
    return state
  }

  async function getFork(actor, forkId) {
    await requireStaff(pool, actor)
    const fork = await forkRow(pool, forkId)
    const engineState = await refreshStatus(fork)
    const segments = await forkSegments(pool, fork.id)
    const { rows: invitations } = await pool.query(`SELECT * FROM analysis_fork_invitations WHERE fork_id=$1 AND segment=$2 ORDER BY seat_key`,
      [fork.id, fork.current_segment])
    const current = segments.find(segment => segment.segment === fork.current_segment)
    return {
      analysisId: fork.analysis_id, ...forkView(fork, segments), currentSegment: fork.current_segment, error: fork.error ?? null,
      segments: segments.map(segment => ({ segment: segment.segment, status: segment.status, frames: segment.frames, inputs: segment.inputs,
        archived: Boolean(segment.object_key) })),
      invitations: invitations.map(item => ({ seatKey: item.seat_key, kind: item.kind, claimed: Boolean(item.claimed_at),
        ...(item.kind === 'agent' && !item.claimed_at ? { joinToken: item.token } : {}),
        ...(item.kind === 'human' && current?.table_id ? { inviteUrl: '/join/' + current.table_id } : {}) })),
      ...(engineState ? { engine: engineState } : {}),
    }
  }

  async function stopFork(actor, forkId) {
    const fork = await transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      return forkRow(db, forkId, true)
    })
    if (!terminalStatuses.has(fork.status) && fork.status !== 'paused') {
      try {
        await engine.stop(fork.id)
      } catch (error) {
        if (error.status !== 404) throw error
      }
    }
    return transaction(pool, async db => {
      const locked = await forkRow(db, forkId, true)
      const status = ['ended', 'diverged', 'failed'].includes(locked.status) ? locked.status : 'stopped'
      await db.query(`UPDATE analysis_forks SET status=$2,auto_resume=false,updated_at=now() WHERE id=$1`, [locked.id, status])
      await db.query(`UPDATE invitations SET cancel_pending=true WHERE analysis_fork_id=$1 AND claimed_at IS NULL`, [locked.id])
      const analysis = await analysisRow(db, locked.analysis_id, true)
      await bump(db, analysis, actor, 'stop_analysis_fork', 'Stopped fork ' + locked.title, { forkId: locked.id })
      return { forkId: locked.id, status }
    })
  }

  async function resume(fork, actor) {
    const segments = await forkSegments(pool, fork.id)
    const last = segments.at(-1)
    const prefix = await segmentPrefix(last)
    const segment = last.segment + 1
    const seats = fork.seats.map(seat => ({ ...seat, pilot: { kind: seat.pilot.kind, ...(seat.pilot.kind === 'human' && seat.pilot.name ? { name: seat.pilot.name } : {}) } }))
    await transaction(pool, async db => {
      const locked = await forkRow(db, fork.id, true)
      if (!['paused', 'stopped'].includes(locked.status) || locked.current_segment !== last.segment) {
        throw new ProductError(409, 'Only a paused or stopped fork can resume')
      }
      await db.query(`INSERT INTO analysis_fork_segments(fork_id,segment,status) VALUES($1,$2,'starting')`, [fork.id, segment])
      await db.query(`UPDATE analysis_forks SET status='starting',current_segment=$2,auto_resume=false,seats=$3,updated_at=now() WHERE id=$1`,
        [fork.id, segment, JSON.stringify(seats)])
    })
    const analysis = await analysisRow(pool, fork.analysis_id)
    const match = await matchContext(pool, analysis.match_id)
    return startSegment(fork, segment, prefix, seats, actor, match?.format)
  }

  async function resumeFork(actor, forkId) {
    const fork = await transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const locked = await forkRow(db, forkId, true)
      const analysis = await analysisRow(db, locked.analysis_id, true)
      await bump(db, analysis, actor, 'resume_analysis_fork', 'Resumed fork ' + locked.title, { forkId: locked.id })
      return locked
    })
    if (fork.status === 'ended') throw analysisError(409, 'fork_game_over', 'The fork game is over')
    return resume(fork, actor)
  }

  async function saveConclusion(actor, forkId, input) {
    const conclusion = text(input?.conclusion, 8000, 'the conclusion')
    let result = null
    if (input?.result !== undefined && input.result !== null) {
      result = { winnerSeatKey: input.result.winnerSeatKey == null ? null : normalize(input.result.winnerSeatKey),
        summary: text(input.result.summary, 2000, 'the result summary') }
    }
    return transaction(pool, async db => {
      await requireAgentStaff(db, actor)
      const fork = await forkRow(db, forkId, true)
      if (result?.winnerSeatKey && !fork.seats.some(seat => seat.seatKey === result.winnerSeatKey)) throw invalid('The winner must be a fork seat')
      await db.query(`UPDATE analysis_forks SET conclusion=$2,result=COALESCE($3,result),updated_at=now() WHERE id=$1`, [fork.id, conclusion, result])
      const analysis = await analysisRow(db, fork.analysis_id, true)
      const revision = await bump(db, analysis, actor, 'save_fork_conclusion', 'Conclusion of fork ' + fork.title, { forkId: fork.id, conclusion, result })
      return { forkId: fork.id, conclusion, result: result ?? fork.result ?? null, revision }
    })
  }

  // A pilot in a fresh MCP session consumes its single-use join capability.
  async function joinFork(actor, input) {
    if (!actor?.agent || !actor.scopes.includes('play')) throw new ProductError(403, 'An MCP play seat is required')
    const token = input?.joinToken
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid('Supply the fork join token')
    const runtime = typeof input.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9.:/_+-]{0,95}$/.test(input.model) ? input.model : null
    return transaction(pool, async db => {
      const { rows: [invite] } = await db.query(`SELECT i.*,s.table_id,s.table_password,s.room_id,f.status,f.current_segment,f.seats,f.analysis_id
        FROM analysis_fork_invitations i JOIN analysis_forks f ON f.id=i.fork_id
        JOIN analysis_fork_segments s ON s.fork_id=i.fork_id AND s.segment=i.segment
        WHERE i.token=$1 AND i.kind='agent' FOR UPDATE OF i,f`, [token])
      const engineKey = normalize(actor.engineName)
      if (!invite || invite.segment !== invite.current_segment || !['waiting', 'replaying', 'live'].includes(invite.status) || !invite.table_id) {
        throw new ProductError(404, 'This fork invitation is unavailable')
      }
      if (invite.claimed_engine_key && invite.claimed_engine_key !== engineKey) throw new ProductError(409, 'This fork seat was already taken')
      const { rows: other } = await db.query(`SELECT 1 FROM analysis_fork_invitations WHERE fork_id=$1 AND segment=$2 AND claimed_engine_key=$3 AND token<>$4`,
        [invite.fork_id, invite.segment, engineKey, token])
      if (other.length) throw new ProductError(409, 'One pilot connection can take only one seat of a fork')
      if (!invite.claimed_at) {
        await db.query('UPDATE analysis_fork_invitations SET claimed_engine_key=$2,claimed_at=now() WHERE token=$1', [token, engineKey])
        const seats = invite.seats.map(seat => seat.seatKey === invite.seat_key
          ? { ...seat, pilot: { kind: 'agent', name: actor.displayName ?? actor.engineName, ...(runtime ? { model: runtime } : {}) } } : seat)
        await db.query('UPDATE analysis_forks SET seats=$2,updated_at=now() WHERE id=$1', [invite.fork_id, JSON.stringify(seats)])
      }
      const { rows: [match] } = await db.query(`SELECT COALESCE(m.format,m.engine_format) AS format FROM admin_analyses a JOIN matches m ON m.id=a.match_id WHERE a.id=$1`, [invite.analysis_id])
      return { forkId: invite.fork_id, segment: invite.segment, tableId: invite.table_id, roomId: invite.room_id, password: invite.table_password,
        forkSeat: invite.seat_key, format: match?.format ?? null }
    })
  }

  // ---- Archive routing (called by the replay scan) ----------------------------------------------------

  function segmentSeats(raw) {
    const seats = (Array.isArray(raw?.analysisFork?.seats) ? raw.analysisFork.seats : [])
      .filter(seat => typeof seat?.seatKey === 'string' && isUuid(seat.playerId))
      .map(seat => ({ seatKey: normalize(seat.seatKey), playerId: seat.playerId, ...(typeof seat.name === 'string' ? { name: seat.name.slice(0, 80) } : {}) }))
    return seats.length ? JSON.stringify(seats) : null
  }

  const forkArchive = {
    async observe({ forkId, segment, raw }) {
      await pool.query(`UPDATE analysis_fork_segments SET table_id=COALESCE(table_id,$3),match_id=COALESCE(match_id,$4),game_id=COALESCE(game_id,$5),
          seats=COALESCE($6,seats) WHERE fork_id=$1 AND segment=$2`, [forkId, segment, isUuid(raw.tableId) ? raw.tableId : null,
        isUuid(raw.matchId) ? raw.matchId : null, isUuid(raw.gameId) ? raw.gameId : null, segmentSeats(raw)])
    },
    async accepts(forkId, segment) {
      const { rows: [row] } = await pool.query('SELECT checksum FROM analysis_fork_segments WHERE fork_id=$1 AND segment=$2', [forkId, segment])
      return row ? (row.checksum ? 'archived' : 'pending') : 'unknown'
    },
    async archived({ forkId, segment, status, raw, key, hash, read }) {
      const records = []
      for await (const record of read()) records.push(record)
      const live = records.slice(liveStart(records))
      const frameCount = live.filter(record => analysisFrame(record, 0, []) !== null).length
      const inputCount = records.filter(record => record?.kind === 'input').length
      const winner = typeof raw.winner === 'string' && raw.winner ? normalize(raw.winner) : null
      const resumable = status === 'paused'
      await transaction(pool, async db => {
        const { rows: [fork] } = await db.query('SELECT * FROM analysis_forks WHERE id=$1 FOR UPDATE', [forkId])
        await db.query(`UPDATE analysis_fork_segments SET object_key=$3,checksum=$4,status=$5,frames=$6,inputs=$7,review_version=$8,
            table_id=COALESCE(table_id,$9),match_id=COALESCE(match_id,$10),game_id=COALESCE(game_id,$11),seats=COALESCE($12,seats),archived_at=now()
          WHERE fork_id=$1 AND segment=$2 AND checksum IS NULL`, [forkId, segment, key, hash, status, frameCount, inputCount,
          Number.isSafeInteger(raw.reviewVersion) ? raw.reviewVersion : null, isUuid(raw.tableId) ? raw.tableId : null,
          isUuid(raw.matchId) ? raw.matchId : null, isUuid(raw.gameId) ? raw.gameId : null, segmentSeats(raw)])
        if (fork && fork.current_segment === segment) {
          const next = fork.status === 'stopped' ? 'stopped' : status
          const result = status === 'ended' && !fork.result && (winner || raw.result)
            ? { winnerSeatKey: fork.seats.some(seat => seat.seatKey === winner) ? winner : null, summary: String(raw.result ?? '').slice(0, 400) }
            : fork.result
          await db.query(`UPDATE analysis_forks SET status=$2,result=$3,auto_resume=$4,updated_at=now() WHERE id=$1`,
            [forkId, next, result, resumable && fork.status !== 'stopped'])
        }
        const tables = [raw.tableId].filter(isUuid)
        if (tables.length && status !== 'paused') await db.query(`DELETE FROM player_table_reservations WHERE table_id=ANY($1::uuid[])`, [tables])
      })
    },
    // Called at the end of every archive scan: paused forks come back once their segment is archived.
    resumePaused: () => resumePaused(),
    // A fork's own match marker: never a match row. Release its pilots' reservations.
    async finishMatch(raw) {
      if (!isUuid(raw?.matchId)) return false
      const { rows } = await pool.query('SELECT table_id FROM analysis_fork_segments WHERE match_id=$1', [raw.matchId])
      if (!rows.length) return false
      await pool.query('DELETE FROM player_table_reservations WHERE table_id=ANY($1::uuid[])', [rows.map(row => row.table_id).filter(Boolean)])
      return true
    },
  }

  // Forks paused by a deploy come back once their segment is archived.
  let nextResume = 0
  async function resumePaused() {
    if (now() < nextResume) return
    nextResume = now() + 30_000
    const { rows } = await pool.query(`SELECT f.*,a.author_account_id AS analysis_author FROM analysis_forks f JOIN admin_analyses a ON a.id=f.analysis_id
      WHERE f.status='paused' AND f.auto_resume AND a.deleted_at IS NULL ORDER BY f.updated_at LIMIT 4`)
    for (const fork of rows) {
      const { rows: [author] } = await pool.query('SELECT id,username FROM accounts WHERE id=$1', [fork.author_account_id])
      try {
        await resume(fork, { accountId: author.id, username: author.username })
      } catch {
        console.warn('Playmat analysis fork resume delayed', { forkId: fork.id })
      }
    }
    // A fork still waiting for its pilots when the engine restarted left no recording: the engine no longer knows
    // it, so its table and invitations are gone. Start that segment again from the same prefix, with fresh invitations.
    const { rows: waiting } = await pool.query(`SELECT f.* FROM analysis_forks f JOIN admin_analyses a ON a.id=f.analysis_id
      JOIN analysis_fork_segments s ON s.fork_id=f.id AND s.segment=f.current_segment
      WHERE f.status IN ('starting','waiting') AND a.deleted_at IS NULL AND s.object_key IS NULL AND s.game_id IS NULL
        AND f.updated_at < now() - interval '30 seconds' ORDER BY f.updated_at LIMIT 4`)
    for (const fork of waiting) {
      try {
        await engine.status(fork.id)
        continue
      } catch (error) {
        if (error.status !== 404) continue
      }
      const { rows: [author] } = await pool.query('SELECT id,username FROM accounts WHERE id=$1', [fork.author_account_id])
      try {
        await restartLost(fork, { accountId: author.id, username: author.username })
      } catch {
        console.warn('Playmat analysis fork restart delayed', { forkId: fork.id })
      }
    }
  }

  async function restartLost(fork, actor) {
    const segment = fork.current_segment
    let prefix
    if (segment === 1) {
      const analysis = await analysisRow(pool, fork.analysis_id)
      prefix = await sourcePrefix(pool, analysis, fork.source_fork_id ? { forkId: fork.source_fork_id } : { gameId: fork.source_game_id }, fork.source_cursor)
    } else {
      const previous = (await forkSegments(pool, fork.id)).find(row => row.segment === segment - 1)
      prefix = await segmentPrefix(previous)
    }
    await transaction(pool, async db => {
      const locked = await forkRow(db, fork.id, true)
      if (!['starting', 'waiting'].includes(locked.status) || locked.current_segment !== segment) throw new ProductError(409, 'The fork changed')
      await db.query('DELETE FROM analysis_fork_invitations WHERE fork_id=$1 AND segment=$2', [fork.id, segment])
      await db.query('UPDATE invitations SET cancel_pending=true WHERE analysis_fork_id=$1 AND claimed_at IS NULL', [fork.id])
      await db.query(`UPDATE analysis_fork_segments SET status='starting',table_id=NULL,table_password=NULL,room_id=NULL WHERE fork_id=$1 AND segment=$2`, [fork.id, segment])
    })
    const analysis = await analysisRow(pool, fork.analysis_id)
    const match = await matchContext(pool, analysis.match_id)
    return startSegment(fork, segment, prefix, fork.seats, actor, match?.format)
  }

  /** Every input of an archived segment: what the next segment replays. */
  async function segmentPrefix(last) {
    if (!last?.object_key) throw analysisError(409, 'fork_segment_pending', 'Wait until the last fork segment is archived')
    let basis = null
    const inputs = []
    for await (const record of segmentRecords(last)) {
      if (record?.kind === 'fork-basis' && !basis) basis = record
      if (record?.kind === 'input') inputs.push(record)
    }
    if (!basis?.basis) throw analysisError(409, 'fork_unavailable_legacy', 'The fork recording has no basis')
    return { basis, inputs }
  }

  // ---- History rows and tournament pairings --------------------------------------------------------------

  async function annotateHistory(actor, history) {
    const ids = history.matches.map(match => match.id)
    if (!ids.length) return history
    const staff = Boolean(await staffKind(actor))
    const { rows } = await pool.query(`SELECT a.match_id,count(*)::int AS total,
        (array_agg(a.id ORDER BY a.created_at) FILTER (WHERE a.featured))[1] AS featured
      FROM admin_analyses a WHERE a.match_id=ANY($1::uuid[]) AND a.deleted_at IS NULL
        AND ($2 OR admin_analysis_visible(a.match_id,$3)) GROUP BY a.match_id`, [ids, staff, actor?.accountId ?? null])
    return { ...history, matches: history.matches.map(match => {
      const row = rows.find(item => item.match_id === match.id)
      return { ...match, analysisCount: row?.total ?? 0, featuredAnalysisId: row?.featured ?? null }
    }) }
  }

  async function annotatePairings(actor, pairings) {
    const ids = pairings.map(pairing => pairing.id).filter(isUuid)
    if (!ids.length) return pairings
    const staff = Boolean(await staffKind(actor))
    const { rows } = await pool.query(`SELECT p.id AS pairing_id,count(a.id)::int AS total,(array_agg(DISTINCT m.id))[1] AS match_id,
        (array_agg(a.id ORDER BY a.created_at) FILTER (WHERE a.featured))[1] AS featured
      FROM tournament_pairings p JOIN matches m ON m.id=p.match_id
        OR m.table_id IN (SELECT table_id FROM tournament_pairing_tables WHERE pairing_id=p.id)
      JOIN admin_analyses a ON a.match_id=m.id AND a.deleted_at IS NULL
      WHERE p.id=ANY($1::uuid[]) AND ($2 OR admin_analysis_visible(m.id,$3)) GROUP BY p.id`, [ids, staff, actor?.accountId ?? null])
    return pairings.map(pairing => {
      const row = rows.find(item => item.pairing_id === pairing.id)
      return { ...pairing, analysisCount: row?.total ?? 0, featuredAnalysisId: row?.featured ?? null,
        ...(row ? { analysisMatchId: row.match_id } : {}) }
    })
  }

  // ---- Explorar: staff-only ephemeral sandboxes ----------------------------------------------------------

  async function waitForGame(forkId, gameId) {
    if (isUuid(gameId)) return gameId
    for (let attempt = 0; attempt < 20; attempt++) {
      const state = await engine.status(forkId).catch(() => null)
      if (isUuid(state?.gameId)) return state.gameId
      if (['failed', 'diverged'].includes(state?.state)) {
        throw analysisError(409, state.error?.code ?? 'fork_' + state.state, state.error?.message ?? 'The sandbox could not reach the cursor', state.error ?? {})
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    return null
  }

  async function explore(actor, input) {
    await requireBrowserStaff(actor)
    if (Boolean(input?.gameId) === Boolean(input?.forkId)) throw invalid('Supply one gameId or forkId')
    const prefix = await sourcePrefix(pool, null, input.gameId ? { gameId: input.gameId } : { forkId: input.forkId }, input.cursor)
    const owned = [...sessions].filter(([, session]) => session.accountId === actor.accountId)
    for (const [sessionId] of owned.slice(0, Math.max(0, owned.length - 2))) await closeSession(sessionId)
    const sessionId = randomUUID()
    const seats = prefix.basis.basis.seats.map(seat => ({ seatKey: normalize(seat.seatKey), playerId: isUuid(seat.playerId) ? seat.playerId : null, name: seat.name }))
    const table = await engine.createFork({ forkId: sessionId, mode: 'sandbox', segment: 1, basis: prefix.basis.basis, inputs: prefix.inputs,
      seats: seats.map(seat => ({ seatKey: seat.seatKey })) })
    sessions.set(sessionId, { accountId: actor.accountId, seats: new Set(seats.map(seat => seat.seatKey)), at: now() })
    // The sandbox is a new game: its players have new IDs (the engine reports them per seat). Never the source's.
    const live = new Map((Array.isArray(table?.seats) ? table.seats : []).map(seat => [normalize(seat?.seatKey ?? ''), seat?.playerId]))
    for (const seat of seats) seat.playerId = isUuid(live.get(seat.seatKey)) ? live.get(seat.seatKey) : null
    try {
      return { sessionId, gameId: await waitForGame(sessionId, table?.gameId), seats }
    } catch (error) {
      await closeSession(sessionId)
      throw error
    }
  }

  function ownedSession(actor, sessionId, seatKey) {
    const session = sessions.get(sessionId)
    if (!session || session.accountId !== actor.accountId) throw new ProductError(404, 'Exploration not found')
    if (seatKey !== undefined && !session.seats.has(normalize(seatKey))) throw new ProductError(404, 'Seat not found')
    session.at = now()
    return session
  }

  async function exploreEvents(actor, sessionId, seatKey, query) {
    await requireBrowserStaff(actor)
    ownedSession(actor, sessionId, seatKey)
    const after = queryInteger(query.get('after'), 0, 0, Number.MAX_SAFE_INTEGER)
    const waitMs = queryInteger(query.get('waitMs'), 0, 0, 25_000)
    return engine.sandboxEvents(sessionId, normalize(seatKey), after, waitMs)
  }

  async function exploreRpc(actor, sessionId, seatKey, input) {
    await requireBrowserStaff(actor)
    ownedSession(actor, sessionId, seatKey)
    if (!sandboxMethods.has(input?.method) || (input.params !== undefined && !Array.isArray(input.params) && typeof input.params !== 'object')) {
      throw invalid('Unsupported sandbox method')
    }
    return engine.sandboxRpc(sessionId, normalize(seatKey), { method: input.method, params: input.params ?? [] })
  }

  async function closeSession(sessionId) {
    sessions.delete(sessionId)
    await engine.deleteSandbox(sessionId).catch(() => {})
  }

  async function exploreDelete(actor, sessionId) {
    await requireBrowserStaff(actor)
    ownedSession(actor, sessionId)
    await closeSession(sessionId)
    return { deleted: true }
  }

  const sweep = setInterval(() => {
    for (const [sessionId, session] of sessions) if (now() - session.at > 30 * 60_000) void closeSession(sessionId)
  }, 60_000)
  sweep.unref()

  // ---- HTTP routes ---------------------------------------------------------------------------------------

  async function route(req, res, url, { resolve, body, send, heavy }) {
    const root = '/api/playtesting/'
    if (!url.pathname.startsWith(root)) return false
    const parts = url.pathname.slice(root.length).split('/').filter(Boolean)
    const head = parts[0]
    const matchAnalyses = head === 'matches' && parts.length === 3 && parts[2] === 'analyses'
    if (!matchAnalyses && !['analyses', 'analysis-forks', 'analysis-evidence', 'explore'].includes(head)) return false
    const actor = await resolve(req)
    const method = req.method
    const reply = async (status, work) => {
      send(res, status, await work)
      return true
    }
    if (matchAnalyses) {
      if (method === 'GET') return reply(200, list(actor, parts[1]))
      if (method === 'POST') return reply(201, create(requireActor(actor), parts[1], await body(req, 'json', 8192)))
      throw new ProductError(405, 'Use GET or POST')
    }
    if (head === 'analysis-evidence' && parts.length === 1 && method === 'GET') {
      const release = heavy(requireActor(actor).accountId)
      try { return await reply(200, evidence(actor, url.searchParams)) } finally { release?.() }
    }
    if (head === 'explore') {
      requireActor(actor)
      if (parts.length === 1 && method === 'POST') return reply(201, explore(actor, await body(req, 'json', 4096)))
      const [, sessionId, seats, seatKey, resource] = parts
      if (!isUuid(sessionId)) throw new ProductError(404, 'Exploration not found')
      if (parts.length === 2 && method === 'DELETE') return reply(200, exploreDelete(actor, sessionId))
      if (parts.length === 5 && seats === 'seats' && resource === 'events' && method === 'GET') return reply(200, exploreEvents(actor, sessionId, seatKey, url.searchParams))
      if (parts.length === 5 && seats === 'seats' && resource === 'rpc' && method === 'POST') return reply(200, exploreRpc(actor, sessionId, seatKey, await body(req, 'json', 65536)))
      throw new ProductError(404, 'Not found')
    }
    if (head === 'analysis-forks') {
      requireActor(actor)
      if (parts.length === 2 && parts[1] === 'join' && method === 'POST') return reply(200, joinFork(actor, await body(req, 'json', 2048)))
      const [, forkId, action] = parts
      if (parts.length === 2 && method === 'GET') return reply(200, getFork(actor, forkId))
      if (parts.length === 3 && method === 'POST' && action === 'stop') return reply(200, stopFork(actor, forkId))
      if (parts.length === 3 && method === 'POST' && action === 'resume') return reply(200, resumeFork(actor, forkId))
      if (parts.length === 3 && method === 'POST' && action === 'conclusion') return reply(200, saveConclusion(actor, forkId, await body(req, 'json', 32768)))
      throw new ProductError(404, 'Not found')
    }
    const [, id, kind, targetId, resource] = parts
    if (parts.length === 2) {
      if (method === 'GET') return reply(200, get(actor, id))
      if (method === 'DELETE') return reply(200, remove(requireActor(actor), id))
      throw new ProductError(405, 'Use GET or DELETE')
    }
    if (parts.length === 3 && kind === 'featured' && method === 'POST') return reply(200, setFeatured(requireActor(actor), id, await body(req, 'json', 1024)))
    if (parts.length === 3 && kind === 'overview' && method === 'PUT') return reply(200, saveOverview(requireActor(actor), id, await body(req, 'json', 131072)))
    if (parts.length === 3 && kind === 'forks' && method === 'POST') return reply(201, createFork(requireActor(actor), id, await body(req, 'json', 32768)))
    if (parts.length === 5 && kind === 'games' && resource === 'frames' && method === 'GET') {
      const release = heavy(actor?.accountId ?? 'anonymous')
      try { return await reply(200, frames(actor, id, targetId, url.searchParams)) } finally { release?.() }
    }
    if (parts.length === 5 && kind === 'forks' && resource === 'frames' && method === 'GET') {
      const release = heavy(actor?.accountId ?? 'anonymous')
      try { return await reply(200, forkFrames(actor, id, targetId, url.searchParams)) } finally { release?.() }
    }
    if (parts.length === 5 && kind === 'games' && resource === 'entries' && method === 'POST') {
      return reply(200, saveEntries(requireActor(actor), id, targetId, await body(req, 'json', 300 * 1024)))
    }
    if (parts.length === 5 && kind === 'games' && resource === 'trivial' && method === 'POST') {
      return reply(200, markTrivial(requireActor(actor), id, targetId, await body(req, 'json', 65536)))
    }
    if (parts.length === 4 && kind === 'games' && method === 'PUT') return reply(200, saveGame(requireActor(actor), id, targetId, await body(req, 'json', 65536)))
    throw new ProductError(404, 'Not found')
  }

  function requireActor(actor) {
    if (!actor) throw new ProductError(401, 'Authentication required')
    return actor
  }

  return {
    route, forkArchive, resumePaused, annotateHistory, annotatePairings, staffKind,
    list, get, create, remove, setFeatured, saveEntries, markTrivial, saveGame, saveOverview, frames, forkFrames, evidence,
    createFork, getFork, stopFork, resumeFork, saveConclusion, joinFork, explore, exploreEvents, exploreRpc, exploreDelete,
    close() {
      clearInterval(sweep)
      for (const sessionId of [...sessions.keys()]) void closeSession(sessionId)
    },
  }
}
