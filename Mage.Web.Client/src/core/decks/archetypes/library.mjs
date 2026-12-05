import catalog from './catalog.json' with { type: 'json' }

const generic = ['Empty deck', 'Basic Lands Practice', 'Creature Practice', 'Aggro', 'Combo', 'Control', 'Midrange', 'Ramp', 'Tempo']
const cache = new Map()
const nameIndex = new Map()
const key = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function catalogFormat(format) {
  const label = String(format || 'Freeform').replace(/^(?:(?:Block )?Constructed(?: Custom)?|Variant Magic) - /i, '')
  if (Object.hasOwn(catalog.formats, label)) return label
  if (/commander|oathbreaker|tiny leaders|brawl/i.test(label)) return 'Commander'
  if (/highlander/i.test(label)) return 'Highlander'
  return Object.keys(catalog.formats).find(name => key(name) === key(label)) ?? ''
}

// A format with a canonical source (Pioneer: MTGTop8) uses its published catalog. Its own
// "Other - Aggro/Control/Combo" buckets replace the generic strategy labels.
const practice = ['Empty deck', 'Basic Lands Practice', 'Creature Practice']
const canonicalFormats = new Set(Object.keys(catalog.canonical ?? {}))

export function archetypesFor(format) {
  const family = catalogFormat(format)
  if (!cache.has(family)) {
    const extra = canonicalFormats.has(family) ? practice : generic
    const labels = new Set([...(family === 'Freeform' ? Object.values(catalog.formats).flat() : catalog.formats[family] ?? []), ...extra])
    cache.set(family, [...labels].sort((a, b) => a.localeCompare(b, 'en')).concat('Other'))
  }
  return cache.get(family)
}

/**
 * The catalog label for a stored or supplied one. Labels from earlier catalogs and
 * common nicknames map to the canonical name; unknown labels stay as they are.
 * Freeform has no canonical list, so it borrows the Pioneer aliases for retired labels.
 */
export function canonicalArchetype(format, label) {
  if (typeof label !== 'string' || !label) return label
  const labels = archetypesFor(format)
  if (labels.includes(label)) return label
  const family = catalogFormat(format)
  for (const source of family === 'Freeform' ? Object.keys(catalog.canonical ?? {}) : [family]) {
    const aliases = catalog.formatAliases?.[source] ?? {}
    const target = aliases[label] ?? Object.entries(aliases).find(([name]) => key(name) === key(label))?.[1]
    if (target && labels.includes(target)) return target
  }
  return label
}


// Every archetype's own colors: a guild, shard, wedge or mono prefix, or a named palette.
// Statistics and tournament pages draw an archetype in these colors, never in its list's cards.
const letters = [...'WUBRG']
const palettes = {
  azorius: 'WU',
  dimir: 'UB',
  rakdos: 'BR',
  gruul: 'RG',
  selesnya: 'WG',
  orzhov: 'WB',
  izzet: 'UR',
  golgari: 'BG',
  boros: 'WR',
  simic: 'UG',
  esper: 'WUB',
  grixis: 'UBR',
  jund: 'BRG',
  naya: 'WRG',
  bant: 'WUG',
  abzan: 'WBG',
  jeskai: 'WUR',
  mardu: 'WBR',
  sultai: 'UBG',
  temur: 'URG',
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
  colorless: '',
}

// MTGTop8 names that do not start with a guild, shard or mono color.
const namedPalettes = {
  'ur aggro': 'UR', 'uw control': 'WU', 'weenie white': 'W', 'devotion to green': 'G', 'green ramp': 'G',
  'the rock (golgari control)': 'BG', 'arclight phoenix': 'UR', 'red deck wins': 'R', '5c legends aggro': 'WUBRG',
  'niv-mizzet reborn': 'WUBRG', 'lotus field': 'G', 'greasefang parhelion': 'WB', winota: 'WR',
  'zur, eternal schemer': 'WUB',
  // Audited 2026-12-02 against the Thoughtseize tournament lists and MTGTop8 samples.
  'amalia life': 'WB', humans: 'W', 'retraction helix': 'UB', 'archfiend alteration': 'UB', creativity: 'UR',
  // Settled shells of the remaining named MTGTop8 Pioneer archetypes. An archetype without a palette
  // here is drawn in the colors its lists' lands produce.
  auras: 'WG', copycat: 'WUR', merfolk: 'UG', 'nexus fog': 'UG', 'omnath ramp': 'WURG', 'fires of invention': 'WUR',
  goblins: 'R', elves: 'G',
}

/** The archetype's colors in WUBRG order, or null when its name carries none. */
export function archetypeColors(archetype) {
  const named = namedPalettes[String(archetype || '').toLowerCase()]
  if (named) return letters.filter((color) => named.includes(color))
  const prefix = String(archetype || '')
    .toLowerCase()
    .match(/^(?:mono[- ](white|blue|black|red|green)|([a-z]+))\b/)
  const palette = prefix && palettes[prefix[1] || prefix[2]]
  return typeof palette === 'string' ? letters.filter((color) => palette.includes(color)) : null
}

/** MTGTop8's archetype page for a canonical label, when the format has one. */
export function archetypeSourceUrl(format, label) {
  const family = catalogFormat(format)
  const id = catalog.canonical?.[family]?.mtgtop8Ids?.[label]
  return id ? `https://www.mtgtop8.com/archetype?a=${id}&f=PI` : null
}

// Main-deck packages from the Pioneer MTGO Challenges documented in catalog.sources.
// Requiring several signature cards keeps a shared staple or sideboard splash from choosing a label.
const tournamentPackages = [
  ['Temur Lessons', 'Gran-Gran', 'Tablet of Discovery', 'Firebending Lesson', 'Questing Druid'],
  ['Four-Color Lessons', 'Gran-Gran', 'Tablet of Discovery', 'Firebending Lesson', 'Questing Druid', 'Jeskai Revelation'],
  ['Rakdos Midrange', 'Bloodtithe Harvester', 'Fable of the Mirror-Breaker', 'Thoughtseize', 'Sheoldred, the Apocalypse'],
  ['Sultai Beanstalk', 'Up the Beanstalk', 'Overlord of the Balemurk', 'Wistfulness', 'Deceit'],
  ['Rakdos Leyline Aggro', 'Leyline of Resonance', 'Callous Sell-Sword', 'Cacophony Scamp'],
  ['Izzet Prowess', "Stormchaser's Talent", 'Academic Dispute', 'Pompous Battlemage', 'Spirebluff Canal'],
  ['Retraction Helix', 'Retraction Helix', 'Mox Amber', 'Rona, Herald of Invasion'],
  ['Mono-Green Creature Toolbox', 'Fiend Artisan', 'Enduring Vitality', "Nature's Rhythm", 'Craterhoof Behemoth'],
  ['Dimir Control', 'Anthropological Mission', 'Drown in the Loch', 'Fatal Push', 'Spell Snare', 'Thoughtseize'],
  ['Dimir Control', 'Drown in the Loch', 'Fatal Push', 'Spell Snare', 'Jace Beleren', 'Thoughtseize'],
  ['Mono-Red Prowess', 'Mountain', 'Monastery Swiftspear', 'Soul-Scar Mage', 'Slickshot Show-Off', 'Monstrous Rage', 'Play with Fire'],
  ['Mono-Red Aggro', 'Kumano Faces Kakkazan', 'Soul-Scar Mage', 'Sunspine Lynx', 'Screaming Nemesis'],
  ['Orzhov Ketramose', 'Ketramose, the New Dawn', 'Rest in Peace', 'Eldrazi Displacer', 'Wasteland Strangler'],
  ['Dimir Ninjas', 'Kaito, Bane of Nightmares', 'Moon-Circuit Hacker', 'Faerie Miscreant'],
  ['Golgari Midrange', 'Badgermole Cub', 'Graveyard Trespasser', 'Sheoldred, the Apocalypse', 'Overgrown Tomb'],
  ['Izzet Prowess', "Stormchaser's Talent", 'Monastery Swiftspear', 'Reckless Rage', 'Spirebluff Canal'],
  ['Izzet Cauldron', 'Vivi Ornitier', "Agatha's Soul Cauldron", "Proft's Eidetic Memory"],
  ['Izzet Elementals', 'Hearth Elemental', 'Eddymurk Crab', 'Prismari Charm'],
  ['Izzet Lessons', 'Gran-Gran', 'Tablet of Discovery', 'Firebending Lesson'],
  ['Jund Sacrifice', 'Biotech Specialist', 'Shambling Ghast', 'The Sackville-Bagginses'],
  ['Hammer Time', 'Cloud, Midgar Mercenary', 'Colossus Hammer', "Sigarda's Aid"],
  ["Lumra's Scapeshift", 'Lumra, Bellow of the Woods', 'Scapeshift', 'Spelunking'],
  ['Selesnya Company', 'Collected Company', 'Aven Interrupter', 'Skyclave Apparition', 'Llanowar Elves'],
  ['Azorius Nine Lives', 'Nine Lives', 'Coveted Falcon', 'Cleansing Nova'],
  ['Mono-Green Devotion', 'Nykthos, Shrine to Nyx', 'Kiora, Behemoth Beckoner', 'Old-Growth Troll'],
  ['Azorius Control', 'Supreme Verdict', 'Teferi, Hero of Dominaria', "Dovin's Veto"],
]

// Every card in these registered mono-red lists is known. Leave unrecognized splashes unresolved.
const monoRedProwessCards = new Set([
  'Mountain', 'Den of the Bugbear', 'Monastery Swiftspear', 'Soul-Scar Mage', 'Slickshot Show-Off', 'Monstrous Rage',
  'Play with Fire', 'Lightning Strike', 'Emberheart Challenger', 'Light Up the Stage', "Wizard's Lightning",
  'Burst Lightning', 'Rending Volley', 'Unlicensed Hearse', 'Abrade', 'Reckless Impulse', 'Roiling Vortex', 'Skewer the Critics',
].map(key))

const wasteNotDiscard = new Set([
  "Bandit's Talent", 'Deep-Cavern Bat', 'Dreams of Steel and Oil', 'Duress', 'Go Blank', 'Hopeless Nightmare',
  'Liliana of the Veil', 'Pilfer', 'Thoughtseize',
].map(key))

function mainCardKey(card) {
  return key(String(typeof card === 'string' ? card : card.cardName ?? card.name).split(/\s+\/\/?\s+/)[0])
}

function hasWasteNotEngine(cards) {
  let size = 0, wasteNot = 0, discard = 0
  const discardNames = new Set()
  for (const card of cards) {
    const amount = card.amount ?? card.quantity ?? card.count ?? 1
    if (!Number.isSafeInteger(amount) || amount < 1) return false
    const name = mainCardKey(card)
    size += amount
    if (name === 'waste not') wasteNot += amount
    if (wasteNotDiscard.has(name)) {
      discard += amount
      discardNames.add(name)
    }
  }
  // Multiple engine copies and a density of different discard spells distinguish this from black control.
  return size >= 60 && wasteNot >= 2 && discard >= 6 && discardNames.size >= 2
}

const creaturePracticeLists = [
  { forest: 44, 'elvish mystic': 4, 'elvish reclaimer': 4, 'gilded goose': 4, 'llanowar elves': 4 },
  { mountain: 56, 'monastery swiftspear': 4 },
]

export function isCreaturePracticeMain(cards) {
  const counts = new Map()
  for (const card of cards) {
    const name = key(typeof card === 'string' ? card : card.cardName ?? card.name)
    const amount = card.amount ?? card.quantity ?? card.count ?? 1
    if (!Number.isSafeInteger(amount) || amount < 1) return false
    counts.set(name, (counts.get(name) ?? 0) + amount)
  }
  return creaturePracticeLists.some(list => Object.keys(list).length === counts.size
    && Object.entries(list).every(([name, amount]) => counts.get(name) === amount))
}

export function tournamentArchetype(format, cards) {
  const family = catalogFormat(format)
  const legacyPackages = [
    ['Beanstalk Control', 'Up the Beanstalk', 'Force of Will', 'Leyline Binding', 'Brainstorm'],
    ['Eldrazi Stompy', 'Eldrazi Temple', 'Eye of Ugin', 'Thought-Knot Seer', 'Reality Smasher'],
    ['Rakdos Reanimator', 'Reanimate', 'Animate Dead', 'Griselbrand', 'Faithless Looting'],
  ]
  const packages = !format || family === 'Freeform' ? [...tournamentPackages, ...legacyPackages]
    : family === 'Pioneer' ? tournamentPackages : family === 'Legacy' ? legacyPackages : []
  const names = new Set(cards.map(mainCardKey))
  const matches = packages.filter(([label, ...signature]) => signature.every(name => names.has(key(name)))
    && (label !== 'Mono-Red Prowess' || [...names].every(name => monoRedProwessCards.has(name))))
  // A narrow splash can contain the entire core of its parent archetype. Hybrid
  // packages without a subset relationship remain ambiguous.
  const specific = matches.filter(([label, ...subset]) => !matches.some(([other, ...superset]) =>
    label !== other && superset.length > subset.length && subset.every(card => superset.includes(card))))
  // Package names are descriptive; report the catalog name, so two packages of one archetype agree.
  const labels = new Set(specific.map(([label]) => (tournamentPackages.some(([name]) => name === label) ? canonicalArchetype('Pioneer', label) : label)))
  if ((family === 'Pioneer' || family === 'Freeform') && names.has('waste not') && hasWasteNotEngine(cards)) {
    labels.add('Mono-Black Waste Not')
  }
  return labels.size === 1 ? [...labels][0] : null
}

// Older clients and imported decks may supply only a display name. Prefer complete
// word sequences to partial text ("Land" is not a match for "Landfall").
export function classifyArchetype(format, name, cards = []) {
  if (isCreaturePracticeMain(cards)) return 'Creature Practice'
  const labels = archetypesFor(format)
  if (/^other(?: (?:aggro|control|combo))?$/.test(key(name))) return 'Other'
  const title = ' ' + key(name) + ' '
  if (!nameIndex.has(labels)) {
    // Tournament indexes use nicknames and color codes. Keep aliases only when
    // their destination is an available archetype in this format.
    const family = catalogFormat(format)
    const namedLabels = family === 'Freeform' ? [...catalog.formats.Freeform, ...generic] : labels
    const aliases = Object.entries({ ...catalog.aliases, ...catalog.formatAliases?.[family] }).filter(([, label]) => namedLabels.includes(label))
    const index = [...namedLabels.map(label => [label, label]), ...aliases]
      .map(([name, label]) => ({ pattern: ' ' + key(name) + ' ', label }))
      .sort((a, b) => b.pattern.length - a.pattern.length)
    nameIndex.set(labels, index)
  }
  const named = nameIndex.get(labels).find(entry => title.includes(entry.pattern))
  const tournament = tournamentArchetype(format, cards)
  const full = cards.reduce((count, card) => count + (card.amount ?? card.quantity ?? card.count ?? 1), 0) >= 60
  if (full && tournament) return tournament
  if (named) return named.label
  if (tournament) return tournament
  const names = new Set(cards.map(card => key(typeof card === 'string' ? card : card.cardName ?? card.name)))
  const signatures = [
    ['Izzet Phoenix', 'Arclight Phoenix', 'Treasure Cruise'],
    ['Mono-Green Devotion', 'Nykthos, Shrine to Nyx', 'Kiora, Behemoth Beckoner'],
    ['Lotus Field Combo', 'Lotus Field', "Thespian's Stage"],
    ['Abzan Greasefang', 'Greasefang, Okiba Boss', 'Grisly Salvage'],
    ['Amulet Titan', 'Amulet of Vigor', 'Primeval Titan'],
    ['Ruby Storm', 'Ruby Medallion', 'Ral, Monsoon Mage'],
    ['Azorius Control', 'Supreme Verdict', 'Teferi, Hero of Dominaria'],
    ['Boros Energy', 'Guide of Souls', 'Phlage, Titan of Fire\'s Fury'],
  ]
  const matches = signatures
    .map(([label, ...cards]) => [canonicalArchetype(format, label), ...cards])
    .filter(([label, ...cards]) => labels.includes(label) && cards.every(card => names.has(key(card))))
  return new Set(matches.map(([label]) => label)).size === 1 ? matches[0][0] : 'Other'
}
