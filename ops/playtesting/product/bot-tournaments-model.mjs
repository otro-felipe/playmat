import { createHash, randomUUID } from 'node:crypto'
import { isUuid, ProductError } from './decks.mjs'
import { canonicalAccountScope } from './players.mjs'

export const pilotFormat = 'Pioneer'
export const baselinePolicy = 'playmat-rust-quick'
export const gameLimit = 12
export const maxJobAttempts = 3
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
export const notFound = kind => new ProductError(404, `${kind} not found`)
export const conflict = message => new ProductError(409, message)
export const invalid = message => new ProductError(400, message)
export const unavailable = () => new ProductError(503, 'Simulation service unavailable')
export const canonicalGameId = (jobId, gameNumber) => `${jobId}-g${gameNumber}`
export function decodeGameId(gameId) {
  const match = /^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})-g([1-9]|1[0-2])$/i.exec(gameId)
  if (!match) throw notFound('Game')
  return { jobId: match[1], gameNumber: Number(match[2]) }
}

// Game winners are seat indexes into the series bots (0 = bot_a, 1 = bot_b).
export const winnerBotId = row => row.winner===0 ? row.a_id : row.winner===1 ? row.b_id : null

// Optional replay-index filters: series involving botId, and opponentBotId when both are given.
export function seriesFilter({botId,opponentBotId}) {
  if ((botId!==undefined && !isUuid(botId)) || (opponentBotId!==undefined && !isUuid(opponentBotId))
    || (botId!==undefined && botId===opponentBotId)) throw invalid('Choose a valid bot and a different valid opponent')
  return [botId ?? null,opponentBotId ?? null]
}

export function requirePilotActor(actor, scope) {
  if (!actor?.accountId) throw new ProductError(401, 'Sign in to manage ruleset bots')
  if (actor?.isAdmin && !actor.agent && actor.browserSession) return
  if (actor.ownerIsAdmin && !actor.playerId && canonicalAccountScope(actor, scope)) return
  throw new ProductError(403, 'Pilot access requires an administrator account connection with consent')
}

export async function authorizePilotWrite(db, actor, scope) {
  requirePilotActor(actor, scope)
  const query = actor.agent
    ? { text: `SELECT 1 FROM oauth_connections c
        JOIN accounts a ON a.id=c.account_id
        JOIN agent_grants g ON g.engine_key=c.engine_key AND g.account_id=a.id
        WHERE c.id=$1 AND c.account_id=$2 AND c.expires_at>now() AND c.revoked_at IS NULL
          AND a.enabled AND a.tournament_admin AND g.oauth_managed AND g.player_id IS NULL
          AND g.revoked_at IS NULL AND g.engine_key='mcp_' || a.username_key
          AND $3=ANY(c.scopes_approved) AND $3=ANY(g.scopes) FOR SHARE OF a,c,g`, values: [actor.connectionId, actor.accountId, scope] }
    : { text: 'SELECT 1 FROM accounts WHERE id=$1 AND enabled AND tournament_admin FOR SHARE', values: [actor.accountId] }
  if (!(await db.query(query)).rowCount) throw new ProductError(403, 'Pilot access is no longer available')
}

export function mayReadDraft(actor) {
  return Boolean(actor?.isAdmin || (actor?.ownerIsAdmin && !actor.playerId
    && ['library','tournaments:manage'].some(scope => canonicalAccountScope(actor, scope))))
}
export const actorView = actor => actor ? { username: actor.username, isAdmin: mayReadDraft(actor) } : null

export function textValue(value, label, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /\p{Cc}/u.test(value)) {
    throw invalid(`Provide a valid ${label}`)
  }
  return value.trim().normalize('NFC')
}

function cardPool(cards, label, maximum) {
  if (!Array.isArray(cards) || cards.length > maximum) throw invalid(`Provide valid ${label} cards`)
  const combined = new Map()
  for (const card of cards) {
    if (!object(card) || !integer(card.count, 1, maximum)) throw invalid(`Provide valid ${label} card counts`)
    const name = textValue(card.name, 'card name', 200)
    const key = name.toLowerCase()
    const prior = combined.get(key)
    combined.set(key, { name:prior?.name ?? name, count:(prior?.count ?? 0) + card.count })
  }
  const normalized = [...combined].sort(([a],[b]) => a.localeCompare(b, 'en')).map(([,card]) => card)
  if (normalized.reduce((sum,{count}) => sum + count, 0) > maximum) throw invalid(`Too many ${label} cards`)
  return normalized
}

export function normalizeBotDeck(input) {
  if (!object(input)) throw invalid('Provide the main and sideboard')
  const deck = {main:cardPool(input.main,'main deck',250),sideboard:cardPool(input.sideboard,'sideboard',15)}
  if (deck.main.reduce((sum,{count}) => sum + count, 0) < 60) throw invalid('Pioneer requires at least 60 main-deck cards')
  if (input.companion!==undefined) {
    const name = textValue(input.companion,'companion',200)
    const actual = deck.sideboard.find(card=>card.name.toLowerCase()===name.toLowerCase())
    if (!actual) throw invalid('The companion must be in the sideboard')
    deck.companion = actual.name
  }
  return deck
}

export function normalizeVersion(data, archetype, engineRevision) {
  if (!object(data?.deck) || !object(data.ruleset)) throw invalid('Provide the main, sideboard and ruleset')
  const deck = normalizeBotDeck(data.deck)
  const ruleset = data.ruleset
  if (ruleset.archetype !== archetype) throw invalid('Ruleset archetype must match the bot archetype')
  const json = canonicalJson({ deck, ruleset, engineRevision })
  return {deck,ruleset,sha256:createHash('sha256').update(json).digest('hex')}
}

function canonicalJson(value, depth = 0) {
  if (depth > 32) throw invalid('Ruleset nesting limit reached')
  if (Array.isArray(value)) return '[' + value.map(item=>canonicalJson(item,depth+1)).join(',') + ']'
  if (!object(value)) return JSON.stringify(value)
  return '{' + Object.keys(value).sort().map(key=>JSON.stringify(key) + ':' + canonicalJson(value[key],depth+1)).join(',') + '}'
}

export const versionHeader = row => ({
  botId:row.bot_id,versionId:row.id,name:row.name,archetype:row.archetype,number:row.number,
  sha256:row.sha256,engineRevision:row.engine_revision,
})

export async function versionDetails(db, versions) {
  if (!versions.length) return []
  const decks = new Map(versions.map(version=>[version.id,{main:[],sideboard:[],...(version.companion&&{companion:version.companion})}]))
  const cards = await db.query(`SELECT version_id,zone,card_name,amount FROM ruleset_bot_version_cards
    WHERE version_id=ANY($1::uuid[]) ORDER BY lower(card_name),card_name`, [[...decks.keys()]])
  for (const row of cards.rows) decks.get(row.version_id)[row.zone].push({ name:row.card_name,count:row.amount })
  return versions.map(row=>({...versionHeader(row),deck:decks.get(row.id),ruleset:row.ruleset}))
}

// Callers serialize version numbering by locking the registered bot row.
export async function saveRulesetBotVersion(db,bot,payload,engineRevision) {
  let {rows:[version]} = await db.query('SELECT * FROM ruleset_bot_versions WHERE bot_id=$1 AND sha256=$2',
    [bot.id,payload.sha256])
  if (!version) {
    const {rows:[inserted]} = await db.query(`INSERT INTO ruleset_bot_versions(id,bot_id,number,sha256,engine_revision,ruleset,companion)
      VALUES ($1,$2,(SELECT coalesce(max(number),0)+1 FROM ruleset_bot_versions WHERE bot_id=$2),$3,$4,$5,$6) RETURNING *`,
      [randomUUID(),bot.id,payload.sha256,engineRevision,payload.ruleset,payload.deck.companion??null])
    version = inserted
    const cards = ['main','sideboard'].flatMap(zone=>payload.deck[zone].map(card=>({...card,zone})))
    await db.query(`INSERT INTO ruleset_bot_version_cards(version_id,zone,card_name,amount)
      SELECT $1,zone,card,count FROM unnest($2::text[],$3::text[],$4::int[]) cards(zone,card,count)`,
      [version.id,cards.map(card=>card.zone),cards.map(card=>card.name),cards.map(card=>card.count)])
  }
  return {...version,name:bot.name,archetype:bot.archetype}
}

export function confrontation(row) {
  let winner = null
  if (row.completed === row.total && Math.abs(row.a_wins - row.b_wins) * 500 > row.total) {
    winner = row.a_wins > row.b_wins ? row.bot_a : row.bot_b
  }
  return { a:row.bot_a,b:row.bot_b,aWins:row.a_wins,bWins:row.b_wins,
    draws:row.draws,completed:row.completed,total:row.total,winner,
    games:{aWins:row.a_games ?? 0,bWins:row.b_games ?? 0,draws:row.game_draws ?? 0} }
}

const tally = () => ({wins:0,losses:0,draws:0})
function addResults(target, wins, losses, draws) {
  target.wins += wins
  target.losses += losses
  target.draws += draws
}

// Series and game totals per bot, from each pairing's a/b perspective.
export function rankFinal(entries, pairings) {
  const score = new Map(entries.map(({botId,name,archetype})=>[botId,
    {botId,name,archetype,wins:0,losses:0,draws:0,tiebreakWins:0,series:tally(),games:tally()}]))
  for (const {a,b,aWins,bWins,draws,games} of pairings) {
    const left = score.get(a), right = score.get(b)
    addResults(left.series,aWins,bWins,draws)
    addResults(right.series,bWins,aWins,draws)
    const played = games ?? {aWins:0,bWins:0,draws:0}
    addResults(left.games,played.aWins,played.bWins,played.draws)
    addResults(right.games,played.bWins,played.aWins,played.draws)
  }
  for (const {a,b,winner} of pairings) {
    if (winner === null) { score.get(a).draws++; score.get(b).draws++; continue }
    score.get(winner).wins++
    score.get(winner === a ? b : a).losses++
  }
  for (const {a,b,winner} of pairings) {
    if (winner !== null && score.get(a).wins === score.get(b).wins) score.get(winner).tiebreakWins++
  }
  const ranked = [...score.values()].sort((a,b)=>b.wins-a.wins || b.tiebreakWins-a.tiebreakWins || a.name.localeCompare(b.name))
  for (const [index,entry] of ranked.entries()) {
    const previous = ranked[index-1]
    entry.rank = previous && entry.wins === previous.wins && entry.tiebreakWins === previous.tiebreakWins ? previous.rank : index+1
  }
  return ranked
}

export function winnerHeaders(standings) {
  return standings.filter(entry=>entry.rank===1).map(({botId,name,archetype,series,games})=>({botId,name,archetype,series,games}))
}
