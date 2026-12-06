import { expect, test } from 'vitest';
import type { FrozenRound, FrozenVersion, Rule } from './botTournamentApi';
import { aboutArchetype, chanceMargin, matchupShifts, ruleDiff, shift } from './roundChanges';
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
  expect(aboutArchetype(rule('x', 1, { when: { any: [{ opponent_is_archetype: ['Mono-Red Aggro'] }] } }), 'mono-red aggro')).toBe(true);
});

test('[BOT-WEB-20] matchup swings read from the side that improved, with chance kept apart', () => {
  const version = (botId: string) => ({ botId, name: botId, archetype: botId, versionId: botId, number: 1,
    deck: { main: [], sideboard: [] }, ruleset: { id: botId, version: 1, rules: [] } }) as FrozenVersion;
  const round = (aWins: number, bWins: number, draws = 0): FrozenRound => ({ number: 1, kind: 'practice', status: 'finished',
    versions: [version('a'), version('b')],
    pairings: [{ a: 'a', b: 'b', aWins: 0, bWins: 0, draws: 0, completed: 25, total: 25, games: { aWins, bWins, draws } }] });
  const [swing] = matchupShifts(round(20, 38, 2), round(40, 20));
  expect([swing.bot, swing.opponent]).toEqual(['b', 'a']);
  expect(swing.before).toEqual({ wins: 20, games: 60 });
  expect(swing.after).toEqual({ wins: 38, games: 60 });
  expect(swing.delta).toBeCloseTo(0.3);
  expect(swing.clear).toBe(true);
  expect(shift({ wins: 22, games: 60 }, { wins: 30, games: 63 }).clear).toBe(false);
  expect(chanceMargin(62)).toBe(18);
});
