import { afterEach, expect, test, vi } from 'vitest';
import type { GameView } from '../../protocol/generated/views';
import { ChallengeTable, describeCall, type BoardCall } from './challengeTable';

const you = '00000000-0000-4000-8000-000000000001';
const bot = '00000000-0000-4000-8000-000000000002';
const mountain = '00000000-0000-4000-8000-0000000000aa';
const view = (extra: Partial<GameView> = {}) => ({
  turn: 3, myPlayerId: you, priorityPlayerName: 'You', activePlayerName: 'You',
  players: [{ playerId: you, name: 'You', life: 20, battlefield: {} }, { playerId: bot, name: 'Ruleset Bot', life: 18, battlefield: {} }],
  myHand: { [mountain]: { id: mountain, name: 'Mountain' } }, canPlayObjects: { [mountain]: {} },
  ...extra,
}) as unknown as GameView;

let table: ChallengeTable | null = null;
afterEach(() => { table?.dispose(); table = null; });

function open() {
  const answers: BoardCall[] = [];
  const concede = vi.fn();
  table = new ChallengeTable('practice', { answer: async (call) => { answers.push(call); return true; }, concede });
  return { table, answers, concede };
}

test('[BOT-WEB-18] the challenge\'s prompt opens on the board and each of the board\'s answers becomes a call', async () => {
  const { table, answers, concede } = open();
  table.ask({ method: 'GAME_SELECT', data: { message: 'Play spells and abilities.', options: {} } }, view());
  const asked = table.session.getState();
  expect(asked.prompt?.message).toContain('Play spells and abilities.');
  expect(asked.playerId).toBe(you);

  await table.session.respond({ type: 'uuid', id: mountain });
  await table.session.respond({ type: 'boolean', value: true });
  await table.session.respond({ type: 'integer', value: 2 });
  await table.session.respond({ type: 'string', value: 'Fatal Push' });
  await table.session.respond({ type: 'manaType', manaType: 'RED' } as never);
  await table.session.respond({ type: 'action', action: 'PASS_PRIORITY_UNTIL_NEXT_TURN' });
  // settings the challenge has nothing to change, and a concession, are not answers
  await table.session.respond({ type: 'action', action: 'TRIGGER_AUTO_ORDER_RESET_ALL' } as never);
  await table.session.respond({ type: 'action', action: 'CONCEDE' });
  expect(answers).toEqual([
    { type: 'uuid', value: mountain }, { type: 'boolean', value: true }, { type: 'integer', value: 2 },
    { type: 'string', value: 'Fatal Push' }, { type: 'manaType', value: 'RED' }, { type: 'action', value: 'PASS_PRIORITY_UNTIL_NEXT_TURN' },
  ]);
  expect(concede).toHaveBeenCalledOnce();
});

test('[BOT-WEB-18] the bot\'s boards play back on the board, a resync asks again, and the end takes no more answers', async () => {
  const { table, answers } = open();
  table.show(view({ turn: 4, players: [{ playerId: you, name: 'You', life: 17 }, { playerId: bot, name: 'Ruleset Bot', life: 18 }] } as never));
  expect(table.session.getState().view?.turn).toBe(4);
  expect(table.session.getState().prompt).toBeNull();

  table.ask({ method: 'GAME_ASK', data: { message: 'Mulligan down to 6 cards?' } }, view());
  expect(table.session.getState().prompt?.message).toContain('Mulligan');
  table.finish('You won.', view());
  expect(table.session.getState().gameOver).toContain('You won');
  // with no prompt left a pass key is ignored
  await table.session.respond({ type: 'action', action: 'PASS_PRIORITY_UNTIL_NEXT_TURN' });
  expect(answers).toEqual([]);
});

test('[BOT-WEB-18] the replay words a call with the card, the player or the answer', () => {
  const names = { you: 'You', opponent: 'Luna', yes: 'Yes', no: 'No', done: 'Done' };
  expect(describeCall({ type: 'uuid', value: mountain }, view(), names)).toBe('[[Mountain]]');
  expect(describeCall({ type: 'uuid', value: bot }, view(), names)).toBe('Luna');
  expect(describeCall({ type: 'uuid', value: null }, view(), names)).toBe('Done');
  expect(describeCall({ type: 'boolean', value: false }, view(), names)).toBe('No');
  expect(describeCall({ type: 'action', value: 'PASS_PRIORITY_UNTIL_NEXT_TURN' }, view(), names)).toBe('until next turn');
});
