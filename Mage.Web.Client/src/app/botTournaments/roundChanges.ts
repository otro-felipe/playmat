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

export const ruleChanges = (changes: VersionChanges): ZoneChange[] => zones.flatMap((zone) => changes[zone].map((change) => ({ zone, ...change })));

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

/** A BO3 record: series won, lost and drawn. */
export type Series = { wins: number; losses: number; draws: number };
export function seriesTally(pairings: readonly Pairing[], bot: string, opponent: string): Series | null {
  const pair = pairings.find((item) => (item.a === bot && item.b === opponent) || (item.a === opponent && item.b === bot));
  if (!pair || !pair.completed) return null;
  const [wins, losses] = pair.a === bot ? [pair.aWins, pair.bWins] : [pair.bWins, pair.aWins];
  return { wins, losses, draws: pair.draws };
}

/** How far a win rate moved between two samples. */
export function shift(before: Tally, after: Tally) {
  const from = before.wins / before.games;
  const to = after.wins / after.games;
  return { from, to, delta: to - from };
}

export type MatchupDelta = ReturnType<typeof shift> & { before: Tally; after: Tally; series?: { before: Series; after: Series } };

/** How the games one bot won against another moved between two rounds, told from `bot`'s side. */
export function matchupDelta(current: FrozenRound, previous: FrozenRound, bot: string, opponent: string): MatchupDelta | null {
  const before = gameTally(previous.pairings, bot, opponent);
  const after = gameTally(current.pairings, bot, opponent);
  if (!before || !after) return null;
  const seriesBefore = seriesTally(previous.pairings, bot, opponent);
  const seriesAfter = seriesTally(current.pairings, bot, opponent);
  return { ...shift(before, after), before, after,
    ...(seriesBefore && seriesAfter && { series: { before: seriesBefore, after: seriesAfter } }) };
}

/** The archetypes a rule is written for: those its conditions name, or the one a profile identifies. */
function archetypesOf(rule: Rule) {
  return [...opponentArchetypes(rule.when), ...(typeof rule.archetype === 'string' ? [rule.archetype] : [])];
}

export type ZoneChange = RuleChange & { zone: Zone };
export type ChangeGroup = { archetype: string | null; changes: ZoneChange[] };

/**
 * A version's rule changes by the opponent they were written for: the general ones first (`archetype: null`),
 * then one group per archetype, the busiest first. A rule naming two archetypes reads in both.
 */
export function changeGroups(changes: VersionChanges): ChangeGroup[] {
  const general: ZoneChange[] = [];
  const groups = new Map<string, ChangeGroup>();
  for (const change of ruleChanges(changes)) {
    const names = new Map([...archetypesOf(change.item), ...(change.before ? archetypesOf(change.before) : [])]
      .map((name) => [name.trim().toLowerCase(), name.trim()]));
    if (!names.size) general.push(change);
    for (const [key, archetype] of names) {
      const group = groups.get(key) ?? { archetype, changes: [] };
      group.changes.push(change);
      groups.set(key, group);
    }
  }
  return [{ archetype: null, changes: general }, ...[...groups.values()].sort((a, b) => b.changes.length - a.changes.length)];
}

/** The group written against `archetype`, if any. */
export const groupAgainst = (groups: ChangeGroup[], archetype: string) =>
  groups.find((group) => group.archetype && same(group.archetype, archetype));

/** How a bot's list moved from one round to the next: main deck and sideboard, in copies gained or lost. */
export type DeckStep = { from: number; to: number; main: CardChange[]; sideboard: CardChange[] };

/**
 * Every change a bot made to its list over `rounds` (any order), the latest first. A round where the bot has no
 * frozen version is skipped, so its list is compared with the last one it sent; a round with the same list adds nothing.
 */
export function deckHistory(botId: string, rounds: readonly Pick<FrozenRound, 'number' | 'versions'>[]): DeckStep[] {
  const steps: DeckStep[] = [];
  let prior: { number: number; deck: FrozenVersion['deck'] } | null = null;
  for (const round of [...rounds].sort((a, b) => a.number - b.number)) {
    const version = round.versions.find((item) => item.botId === botId);
    if (!version) continue;
    if (prior) {
      const main = cardDiff(version.deck.main, prior.deck.main);
      const sideboard = cardDiff(version.deck.sideboard, prior.deck.sideboard);
      if (main.length || sideboard.length) steps.push({ from: prior.number, to: round.number, main, sideboard });
    }
    prior = { number: round.number, deck: version.deck };
  }
  return steps.reverse();
}
