import { expect, test } from 'vitest';
import type { FrozenRound, FrozenVersion, Rule } from './botTournamentApi';
import { changeGroups, deckHistory, groupAgainst, matchupDelta, ruleDiff, versionChanges } from './roundChanges';
import { earlierRules } from './ruleWords';

const rule = (id: string, priority: number, extra: Partial<Rule> = {}): Rule =>
  ({ id, title: id, decision: 'mulligan', priority, then: { type: 'keep' }, ...extra });

test('[BOT-WEB-18] a mulligan rule names the keep plans tried before it', () => {
  const keepTwo = rule('keep-two', 990), keepThree = rule('keep-three', 980), defer = rule('defer', 970, { then: { type: 'defer' } });
  const mulligan = rule('mulligan', 920, { when: { mulligans_at_most: 1 }, then: { type: 'mulligan' } });
  const tie = rule('tie', 920);
  const attack = rule('attack', 999, { decision: 'attackers' });
  const all = [mulligan, keepThree, attack, keepTwo, defer, tie];
  expect(earlierRules(all, mulligan).map(({ id }) => id)).toEqual(['keep-two', 'keep-three']);
  // equal priorities keep their order: a later rule waits for the earlier one
  expect(earlierRules(all, tie).map(({ id }) => id)).toEqual(['keep-two', 'keep-three', 'mulligan']);
});

test('[BOT-WEB-19] a rule moved in the list is not a change, but a moved sideboard plan is', () => {
  const a = rule('a', 1), b = rule('b', 2);
  expect(ruleDiff([b, a], [a, b])).toEqual([]);
  expect(ruleDiff([b, a], [a, b], true).map(({ id, kind }) => [id, kind])).toEqual([['b', 'changed'], ['a', 'changed']]);
  const edited = { ...a, priority: 5 };
  expect(ruleDiff([edited, b], [a, b])).toEqual([{ id: 'a', kind: 'changed', item: edited, before: a }]);
});

const version = (botId: string, rules: Rule[] = []) => ({ botId, name: botId, archetype: botId, versionId: botId, number: 1,
  deck: { main: [], sideboard: [] }, ruleset: { id: botId, version: 1, rules } }) as FrozenVersion;

test('[BOT-WEB-20] changes group by the archetype they target, general ones first', () => {
  const red = { opponent_is_archetype: ['Mono-Red Aggro'] };
  const before = version('a', [rule('keep', 1), rule('trade', 2)]);
  const after = version('a', [rule('keep', 1), rule('trade', 2, { when: { any: [red] } }), rule('push', 3),
    rule('both', 4, { when: { any: [red, { opponent_is_archetype: 'Selesnya Aggro' }] } })]);
  const groups = changeGroups(versionChanges(after, before));
  expect(groups.map(({ archetype, changes }) => [archetype, changes.map(({ id }) => id)])).toEqual([
    [null, ['push']], ['Mono-Red Aggro', ['trade', 'both']], ['Selesnya Aggro', ['both']]]);
  expect(groupAgainst(groups, 'mono-red aggro')?.changes).toHaveLength(2);
  expect(groupAgainst(groups, 'Izzet Phoenix')).toBeUndefined();
});

test('[BOT-WEB-21] a matchup moves from each side, draws counting for neither', () => {
  const round = (aWins: number, bWins: number, draws = 0): FrozenRound => ({ number: 1, kind: 'practice', status: 'finished',
    versions: [version('a'), version('b')],
    pairings: [{ a: 'a', b: 'b', aWins: 2, bWins: 1, draws: 0, completed: 25, total: 25, games: { aWins, bWins, draws } }] });
  const forward = matchupDelta(round(20, 38, 2), round(40, 20), 'b', 'a')!;
  expect(forward.before).toEqual({ wins: 20, games: 60 });
  expect(forward.after).toEqual({ wins: 38, games: 60 });
  expect(forward.delta).toBeCloseTo(0.3);
  expect(matchupDelta(round(20, 38, 2), round(40, 20), 'a', 'b')!.after).toEqual({ wins: 20, games: 60 });
  expect(matchupDelta(round(20, 38), round(40, 20), 'a', 'c')).toBeNull();
});

test('[BOT-WEB-22] a bot\'s list history skips rounds it missed and unchanged rounds, the latest change first', () => {
  const version = (main: Record<string, number>, sideboard: Record<string, number> = {}) => ({
    botId: 'b', deck: { main: Object.entries(main).map(([name, count]) => ({ name, count })),
      sideboard: Object.entries(sideboard).map(([name, count]) => ({ name, count })) },
  }) as unknown as FrozenVersion;
  const round = (number: number, versions: FrozenVersion[]) => ({ number, versions });
  const history = deckHistory('b', [
    round(4, [version({ Swamp: 22, 'Fatal Push': 4 }, { Duress: 2 })]),
    round(1, [version({ Swamp: 24, 'Fatal Push': 2 })]),
    round(2, [version({ Swamp: 24, 'Fatal Push': 2 })]),
    round(3, []),
  ]);
  expect(history).toEqual([{ from: 2, to: 4, main: [{ name: 'Swamp', count: -2 }, { name: 'Fatal Push', count: 2 }],
    sideboard: [{ name: 'Duress', count: 2 }] }]);
  expect(deckHistory('b', [round(1, [version({ Swamp: 24 })])])).toEqual([]);
});
