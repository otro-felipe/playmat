import { archetypeColors, archetypesFor, canonicalArchetype } from './deck-performance-identity.mjs'
import { archetypePalette, isLand } from './archetype-palette.mjs'
import { ProductError } from './decks.mjs'

// Rehearsal lists exercise the engine, not the metagame.
const practice = new Set(['Empty deck', 'Basic Lands Practice', 'Creature Practice'])
const finished = `t.status='finished' AND t.voided_at IS NULL AND t.format=$1`
// The archived matches of a pairing: its official match, or every physical table it was played on.
const pairingMatches = `SELECT m.id FROM matches m WHERE m.id=p.match_id
  OR m.table_id IN (SELECT physical.table_id FROM tournament_pairing_tables physical WHERE physical.pairing_id=p.id)`
// A series counts only when both players were present throughout: no attendance forfeit (afk) and no game
// lost to inactivity or a disconnection, whoever won it. A match staff excluded from statistics leaves its whole
// series out, on whichever physical table it was archived.
const playedOut = `p.completed AND p.entry_b IS NOT NULL AND p.result_reason='played'
  AND NOT EXISTS (SELECT FROM games g WHERE g.match_id IN (${pairingMatches}) AND g.end_cause IN ('inactivity','disconnect'))`

function archetypeName(format, label) {
  const name = canonicalArchetype(format, label)
  return name && name !== 'Other' && !practice.has(name) && archetypesFor(format).includes(name) ? name : null
}

/**
 * The tournament metagame of one format, read only from finished, unvoided tournaments, whose
 * lists are public: each archetype's appearances and series record, and the nonland cards whose
 * kept opening hands won most often. Series decided by absence (afk, inactivity, disconnection) count nowhere.
 */
export async function tournamentMeta(pool, { format = null, minHandShare = 0.02, minHands = 10, cardLimit = 10, lands } = {}) {
  if (format != null && (typeof format !== 'string' || format.length > 80)) throw new ProductError(400, 'Unsupported format')
  const { rows: formats } = await pool.query(
    `SELECT t.format,count(*)::int AS n FROM tournaments t WHERE t.status='finished' AND t.voided_at IS NULL
    GROUP BY t.format ORDER BY n DESC,t.format`,
  )
  const chosen = format ?? formats[0]?.format ?? null
  const empty = { formats: formats.map((row) => row.format), format: chosen, tournaments: 0, series: 0, archetypes: [], cards: [], hands: 0 }
  if (!chosen) return empty

  const { rows: entries } = await pool.query(
    `SELECT e.id,e.opening_archetype AS label FROM tournament_entries e JOIN tournaments t ON t.id=e.tournament_id
    JOIN published_tournament_entries pub ON pub.entry_id=e.id WHERE ${finished}`,
    [chosen],
  )
  const rows = new Map()
  const archetypeOf = new Map()
  for (const entry of entries) {
    const name = archetypeName(chosen, entry.label)
    if (!name) continue
    archetypeOf.set(entry.id, name)
    const row = rows.get(name) ?? { name, appearances: 0, series: 0, wins: 0, losses: 0, draws: 0, mirrors: 0 }
    row.appearances++
    rows.set(name, row)
  }

  // A series counts once for each side. Mirrors say nothing about the archetype and stay out of its rate.
  const { rows: series } = await pool.query(
    `SELECT p.entry_a AS a,p.entry_b AS b,p.winner_entry AS winner FROM tournament_pairings p
    JOIN tournaments t ON t.id=p.tournament_id
    WHERE ${finished} AND ${playedOut}
      AND NOT EXISTS (SELECT FROM match_statistics_exclusions x WHERE x.match_id IN (${pairingMatches}))`,
    [chosen],
  )
  let counted = 0
  for (const pair of series) {
    const a = archetypeOf.get(pair.a),
      b = archetypeOf.get(pair.b)
    if (a || b) counted++
    for (const [name, self, rival] of [
      [a, pair.a, b],
      [b, pair.b, a],
    ]) {
      if (!name) continue
      const row = rows.get(name)
      if (name === rival) {
        row.mirrors++
        continue
      }
      row.series++
      if (pair.winner === self) row.wins++
      else if (pair.winner == null) row.draws++
      else row.losses++
    }
  }

  // Archetypes whose name carries no colors are drawn in the colors their lists' lands produce.
  const unnamed = [...rows.keys()].filter((name) => !archetypeColors(name))
  const lists = new Map()
  if (unnamed.length) {
    const ids = [...archetypeOf].filter(([, name]) => unnamed.includes(name)).map(([id]) => id)
    const { rows: cards } = await pool.query(
      `SELECT entry_id,card_name FROM tournament_entry_cards WHERE entry_id=ANY($1::uuid[]) AND zone='cards'`,
      [ids],
    )
    for (const card of cards) {
      if (!lists.has(card.entry_id)) lists.set(card.entry_id, [])
      lists.get(card.entry_id).push(card.card_name)
    }
  }
  const archetypes = [...rows.values()].map((row) => ({
    ...row,
    colors: archetypePalette(
      chosen,
      row.name,
      [...archetypeOf].filter(([, name]) => name === row.name).map(([id]) => lists.get(id) ?? []),
      lands,
    ),
    winRate: row.series ? row.wins / row.series : null,
  }))
  archetypes.sort((a, b) => b.appearances - a.appearances || (b.winRate ?? -1) - (a.winRate ?? -1) || a.name.localeCompare(b.name))

  // Kept opening hands come from each seat's own replay evidence, never from a hidden zone.
  const { rows: hands } = await pool.query(
    `WITH cup_matches AS (
      SELECT m.id FROM tournament_pairings p JOIN tournaments t ON t.id=p.tournament_id
      JOIN statistically_eligible_matches m ON m.id=p.match_id WHERE ${finished} AND ${playedOut}
      UNION
      SELECT m.id FROM tournament_pairings p JOIN tournaments t ON t.id=p.tournament_id
      JOIN tournament_pairing_tables physical ON physical.pairing_id=p.id
      JOIN statistically_eligible_matches m ON m.table_id=physical.table_id WHERE ${finished} AND ${playedOut}
    )
    SELECT g.id,e.engine_key,lower(btrim(g.winner))=e.engine_key AS won,
      ARRAY(SELECT c.card_name FROM game_performance_cards c
        WHERE (c.game_id,c.engine_key)=(e.game_id,e.engine_key) AND c.evidence='keep') AS cards
    FROM cup_matches cm JOIN games g ON g.match_id=cm.id AND g.status='completed'
    JOIN game_performance_evidence e ON e.game_id=g.id AND e.kept_hand_known`,
    [chosen],
  )
  const cards = new Map()
  for (const hand of hands) {
    for (const name of new Set(hand.cards)) {
      if (isLand(name, lands)) continue
      const card = cards.get(name) ?? { name, games: 0, wins: 0 }
      card.games++
      if (hand.won) card.wins++
      cards.set(name, card)
    }
  }
  // A card needs a share of the kept hands before its rate means anything.
  const floor = Math.max(minHands, Math.ceil(hands.length * minHandShare))
  const top = [...cards.values()]
    .filter((card) => card.games >= floor)
    .map((card) => ({ ...card, winRate: card.wins / card.games }))
    .sort((a, b) => b.winRate - a.winRate || b.games - a.games || a.name.localeCompare(b.name))
    .slice(0, cardLimit)

  const tournaments = new Set(
    (await pool.query(`SELECT t.id FROM tournaments t WHERE ${finished}`, [chosen])).rows.map((row) => row.id),
  ).size
  return { ...empty, tournaments, series: counted, archetypes, cards: top, hands: hands.length, minHands: floor }
}
