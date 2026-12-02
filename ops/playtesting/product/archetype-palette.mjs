import { openPrebuiltCardCatalog } from './public-card-catalog.mjs'
import { archetypeColors, canonicalArchetype } from './deck-performance-identity.mjs'

const letters = [...'WUBRG']
const key = (name) =>
  String(name ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()

// Basic lands are known without the catalog: tests and local servers have no packaged card database.
const basics = new Map(
  ['plains', 'island', 'swamp', 'mountain', 'forest'].flatMap((name, i) => [
    [name, 1 << i],
    ['snow-covered ' + name, 1 << i],
  ]),
)
basics.set('wastes', 0)

/**
 * Every land's color identity by name. A land's identity is the mana its own abilities can add
 * (Spirebluff Canal: UR, Mutavault: none), which is what the fallback palette needs.
 */
export function loadLandIdentities(db) {
  const lands = new Map(basics)
  for (const row of db.prepare(`SELECT name,max(identity) AS identity FROM cards WHERE types LIKE '%land%' GROUP BY name`).iterate()) {
    const name = key(row.name)
    lands.set(name, (lands.get(name) ?? 0) | row.identity)
    // Pathways and other modal lands are listed by their front face and by the full name.
    const front = name.split(/\s+\/\/\s+/)[0]
    if (front !== name) lands.set(front, (lands.get(front) ?? 0) | row.identity)
  }
  return lands
}

let catalogLands
function packagedLands() {
  if (!catalogLands) {
    const db = openPrebuiltCardCatalog()
    if (db) {
      try {
        catalogLands = loadLandIdentities(db)
      } catch {
        catalogLands = new Map(basics)
      } finally {
        db.close()
      }
    } else catalogLands = new Map(basics)
  }
  return catalogLands
}

/** The land's identity mask, or undefined when the name is not a land. */
export function landMask(name, lands = packagedLands()) {
  const n = key(name)
  return lands.get(n) ?? lands.get(n.split(/\s+\/\/\s+/)[0])
}

export const isLand = (name, lands = packagedLands()) => landMask(name, lands) !== undefined

/** The colors a list's lands can produce, in WUBRG order; null without a single colored land. */
export function landColors(cards, lands = packagedLands()) {
  let mask = 0
  for (const card of Array.isArray(cards) ? cards : []) {
    const value = landMask(typeof card === 'string' ? card : (card?.cardName ?? card?.name), lands)
    if (value) mask |= value
  }
  return mask ? letters.filter((_, i) => mask & (1 << i)) : null
}

/**
 * An archetype's palette: the colors of its name, or else the colors most of its lists' lands produce.
 * Tied land palettes merge, so a split field still reads as every color it plays.
 */
export function archetypePalette(format, name, lists = [], lands) {
  const named = archetypeColors(canonicalArchetype(format, name))
  if (named) return named
  const votes = new Map()
  for (const cards of lists) {
    const colors = landColors(cards, lands)
    if (colors) votes.set(colors.join(''), (votes.get(colors.join('')) ?? 0) + 1)
  }
  if (!votes.size) return null
  const top = Math.max(...votes.values())
  const tied = [...votes].filter(([, count]) => count === top).map(([palette]) => palette).join('')
  return letters.filter((c) => tied.includes(c))
}
