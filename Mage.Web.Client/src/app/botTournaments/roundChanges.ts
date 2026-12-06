import type { FrozenRound, FrozenVersion, Pairing, Rule } from './botTournamentApi';

/** True when a condition looks at the opponent: its archetype, or cards it played or revealed. */
export function matchupCondition(condition: unknown): boolean {
  if (Array.isArray(condition)) return condition.some(matchupCondition);
  if (!condition || typeof condition !== 'object') return false;
  return Object.entries(condition).some(([key, value]) =>
    key === 'opponent_is_archetype' || key === 'opponent_has_played' || key === 'opponent_has_revealed' || matchupCondition(value));
}

/** Every archetype a condition names with `opponent_is_archetype`, at any depth. */
export function opponentArchetypes(condition: unknown): string[] {
  if (Array.isArray(condition)) return condition.flatMap(opponentArchetypes);
  if (!condition || typeof condition !== 'object') return [];
  return Object.entries(condition).flatMap(([key, value]) => key === 'opponent_is_archetype'
    ? (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string')
    : opponentArchetypes(value));
}

/** The first archetype a rule's conditions name, to group matchup rules by opponent. */
export const opponentArchetype = (condition: unknown) => opponentArchetypes(condition)[0] ?? null;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A rule written for one opponent: its conditions name that archetype, or (a profile) it identifies it. */
export function aboutArchetype(rule: Rule, archetype: string) {
  return opponentArchetypes(rule.when).some((name) => same(name, archetype))
    || (typeof rule.archetype === 'string' && same(rule.archetype, archetype));
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  }
  const left = Object.entries(a);
  const right = b as Record<string, unknown>;
  return left.length === Object.keys(right).length && left.every(([name, value]) => Object.hasOwn(right, name) && sameJson(value, right[name]));
}

export const ruleKey = (item: Rule, index: number) => item.id ?? item.archetype ?? String(index);

export type RuleChange = { id: string; kind: 'added' | 'changed' | 'removed'; item: Rule; before?: Rule };
export const zones = ['rules', 'profiles', 'sideboard'] as const;
export type Zone = (typeof zones)[number];

/**
 * What a zone of a ruleset gained, lost or rewrote. The engine sorts rules by priority, so their place in the list
 * does not change what the bot does; sideboard plans and profiles are read in order, so for them a move is a change.
 */
export function ruleDiff(current: Rule[], before: Rule[], ordered = false): RuleChange[] {
  const indexOf = (items: Rule[]) => new Map(items.map((item, index) => [ruleKey(item, index), item]));
  const next = indexOf(current);
  const prior = indexOf(before);
  const beforeOrder = [...prior.keys()].filter((id) => next.has(id));
  const afterOrder = [...next.keys()].filter((id) => prior.has(id));
  const moved = new Set(ordered ? afterOrder.filter((id, index) => beforeOrder[index] !== id) : []);
  return [...new Set([...next.keys(), ...prior.keys()])].flatMap((id): RuleChange[] => {
    const from = prior.get(id);
    const to = next.get(id);
    if (to && !from) return [{ id, kind: 'added', item: to }];
    if (from && !to) return [{ id, kind: 'removed', item: from }];
    if (!from || !to || (!moved.has(id) && sameJson(from, to))) return [];
    return [{ id, kind: 'changed', item: to, before: from }];
  });
}

export type CardChange = { name: string; count: number };
export function cardDiff(next: FrozenVersion['deck']['main'], previous: FrozenVersion['deck']['main']): CardChange[] {
  const now = new Map(next.map(({ name, count }) => [name, count]));
  const before = new Map(previous.map(({ name, count }) => [name, count]));
  return [...new Set([...now.keys(), ...before.keys()])].flatMap((name) => {
    const count = (now.get(name) ?? 0) - (before.get(name) ?? 0);
    return count ? [{ name, count }] : [];
  });
}

export type VersionChanges = Record<Zone, RuleChange[]> & { main: CardChange[]; sideboardCards: CardChange[]; total: number };
export function versionChanges(current: FrozenVersion, previous: FrozenVersion): VersionChanges {
  const [rules, profiles, sideboard] = zones.map((zone) =>
    ruleDiff(current.ruleset[zone] ?? [], previous.ruleset[zone] ?? [], zone !== 'rules'));
  const main = cardDiff(current.deck.main, previous.deck.main);
  const sideboardCards = cardDiff(current.deck.sideboard, previous.deck.sideboard);
  return { rules, profiles, sideboard, main, sideboardCards,
    total: rules.length + profiles.length + sideboard.length + main.length + sideboardCards.length };
}

export const ruleChanges = (changes: VersionChanges) => zones.flatMap((zone) => changes[zone].map((change) => ({ zone, ...change })));

/** Games a bot won and played: in one pairing, or over the whole round. */
export type Tally = { wins: number; games: number };
function pairingGames(pair: Pairing) {
  return pair.games ?? { aWins: pair.aWins, bWins: pair.bWins, draws: pair.draws };
}

export function gameTally(pairings: readonly Pairing[], bot: string, opponent?: string): Tally | null {
  let wins = 0, games = 0, found = false;
  for (const pair of pairings) {
    const side = pair.a === bot && (!opponent || pair.b === opponent) ? 'a' : pair.b === bot && (!opponent || pair.a === opponent) ? 'b' : null;
    if (!side) continue;
    const counts = pairingGames(pair);
    found = true;
    wins += side === 'a' ? counts.aWins : counts.bWins;
    games += counts.aWins + counts.bWins + counts.draws;
  }
  return found && games ? { wins, games } : null;
}

export function seriesTally(pairings: readonly Pairing[], bot: string, opponent: string): Tally | null {
  const pair = pairings.find((item) => (item.a === bot && item.b === opponent) || (item.a === opponent && item.b === bot));
  if (!pair || !pair.completed) return null;
  return { wins: pair.a === bot ? pair.aWins : pair.bWins, games: pair.aWins + pair.bWins + pair.draws };
}

/**
 * How far a win rate moved between two samples, and whether chance explains it: a two-proportion z-test, where
 * |z| ≥ 1.96 is a swing chance would give less than one time in twenty.
 */
export function shift(before: Tally, after: Tally) {
  const from = before.wins / before.games;
  const to = after.wins / after.games;
  const pooled = (before.wins + after.wins) / (before.games + after.games);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / before.games + 1 / after.games));
  const z = error ? (to - from) / error : 0;
  return { from, to, delta: to - from, clear: Math.abs(z) >= 1.96 };
}

/** The swing two samples of `games` games each can show by chance alone (95%), in percentage points. */
export const chanceMargin = (games: number) => games ? Math.round(100 * 1.96 * Math.sqrt(0.5 / games)) : 0;

export type MatchupShift = ReturnType<typeof shift> & {
  /** the bot whose game win rate rose (or the first, when nothing moved) and its opponent */
  bot: string; opponent: string; before: Tally; after: Tally; series?: { before: Tally; after: Tally };
};

/** Every matchup both rounds played, told from the side that improved, the largest swing first. */
export function matchupShifts(current: FrozenRound, previous: FrozenRound): MatchupShift[] {
  const shifts: MatchupShift[] = [];
  for (const pair of current.pairings) {
    const forward = gameTally(previous.pairings, pair.a, pair.b);
    const now = gameTally(current.pairings, pair.a, pair.b);
    if (!forward || !now) continue;
    // draws count for neither side, so the other side's tallies are read, not derived
    const [bot, opponent] = shift(forward, now).delta < 0 ? [pair.b, pair.a] : [pair.a, pair.b];
    const before = gameTally(previous.pairings, bot, opponent)!;
    const after = gameTally(current.pairings, bot, opponent)!;
    const seriesAfter = seriesTally(current.pairings, bot, opponent);
    const seriesBefore = seriesTally(previous.pairings, bot, opponent);
    shifts.push({ ...shift(before, after), bot, opponent, before, after,
      ...(seriesAfter && seriesBefore && { series: { before: seriesBefore, after: seriesAfter } }) });
  }
  return shifts.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

/** The engine build a round was played on: its short commit, or the whole label when it has none. */
export function engineBuild(revision?: string | null) {
  if (!revision) return null;
  const commit = /@([0-9a-f]{7,40})/i.exec(revision)?.[1];
  return commit ? commit.slice(0, 7) : revision;
}
