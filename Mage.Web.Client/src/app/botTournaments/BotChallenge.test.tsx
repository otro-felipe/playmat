import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { BotChallengeScreen } from './BotChallenge';

vi.mock('../spectator/SpectatorScreen', () => ({
  ProjectedBoard: ({ frame }: { frame: { hands: Record<string, Record<string, { name: string }>> } }) => <div aria-label="Board fixture">
    {Object.values(frame.hands).flatMap((hand) => Object.values(hand).map((card) => card.name)).join(', ')}
  </div>,
}));

vi.mock('../match/MatchStage', () => ({
  MatchStage: ({ session, state, onLeave }: { session: { respond(command: unknown): Promise<void> }; state: { prompt: { message: string } | null; view: { players?: { life?: number }[] } | null }; onLeave(): void }) =>
    <div aria-label="Match board">
      <p>{state.prompt?.message ?? 'No prompt'}</p>
      <p>Bot life {state.view?.players?.[1]?.life}</p>
      <button onClick={() => void session.respond({ type: 'boolean', value: true })}>Board yes</button>
      <button onClick={() => void session.respond({ type: 'uuid', id: 'mountain-id' })}>Board Mountain</button>
      <button onClick={onLeave}>Board leave</button>
    </div>,
}));

const endpoint = '/api/playtesting/ruleset-bots/black/challenge';
const metadata = { botId: 'black', name: 'Luna', archetype: 'Mono-Black Control', versionId: 'final', format: 'Pioneer' };
const state = (id: number, type: 'decision' | 'finished' = 'decision') => type === 'finished'
  ? { type, status: 'complete', winner: 0, turns: 9 }
  : { type, id, decision: id === 1 ? 'mulligan' : 'priority', prompt: id === 1 ? 'Decide whether to keep.' : 'You have priority.',
    context: { your_turn: true }, view: { turn: 1, myPlayerId: 'human',
      players: [{ playerId: 'human', name: 'You' }, { playerId: 'bot', name: 'Ruleset Bot' }],
      myHand: { swamp: { name: 'Swamp' } }, watchedHands: { bot: { hidden: { name: 'Hidden opposing card' } } } },
    options: id === 1 ? [{id:'option-1',type:'keep'}, {id:'option-2',type:'mulligan'}]
      : [{id:'option-8',type:'card',card:'Swamp',zone:'hand'}, {id:'option-9',type:'pass'}],
  };

const callBody = (init?: RequestInit): unknown => JSON.parse(String(init?.body ?? '{}'));
let query: QueryClient;

function renderChallenge(respond: (path: string, init?: RequestInit) => Response) {
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => respond(path, init));
  vi.stubGlobal('fetch', fetcher);
  query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { fetcher, ...render(<QueryClientProvider client={query}><MemoryRouter initialEntries={['/tournaments/bots/play/black?versionId=final']}>
    <Routes><Route path="/tournaments/bots/play/:botId" element={<BotChallengeScreen />} /></Routes>
  </MemoryRouter></QueryClientProvider>) };
}

afterEach(() => {
  cleanup();
  query?.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

test('[BOT-WEB-14–15] a guest challenges the pinned version and an outdated prompt refreshes the exact choices', async () => {
  const result = (id: number, type?: 'finished') => Response.json({ sessionId: 'practice', state: state(id, type) });
  let actions = 0;
  const view = renderChallenge((path) => {
    if (path.includes('/decks?')) return Response.json({ error: 'Sign in' }, { status: 401 });
    if (path === endpoint + '?versionId=final') return Response.json(metadata);
    if (path.endsWith('/practice/action')) {
      if (++actions === 1) return Response.json({ error: 'Outdated prompt' }, { status: 409 });
      return result(0, 'finished');
    }
    if (path.endsWith('/practice')) return result(2);
    return result(1);
  });
  await view.findByRole('heading', { name: 'Play against Luna' });
  const deck = view.getByRole('textbox', { name: 'Pioneer deck list' });
  fireEvent.change(deck, { target: { value: '5 Swamp' } });
  fireEvent.click(view.getByRole('button', { name: 'Start game' }));
  expect((await view.findByRole('alert')).textContent).toContain('Include 60 or more cards');
  expect(view.fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  fireEvent.change(deck, { target: { value: 'Companion\n1 Jegantha, the Wellspring\n\nDeck\n58 Swamp\n2 Fatal Push\n\nSideboard\n3 Duress' } });
  fireEvent.change(view.getByRole('combobox', { name: 'Starting player' }), { target: { value: '0' } });
  fireEvent.click(view.getByRole('button', { name: 'Start game' }));
  await view.findByText('Decide whether to keep.');
  expect(view.getByLabelText('Board fixture').textContent).toContain('Swamp');
  expect(view.queryByText('Hidden opposing card')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Keep hand' }));
  await view.findByText('You have priority.');
  fireEvent.click(view.getByRole('button', { name: /Swamp/ }));
  expect(await view.findByRole('heading', { name: 'You won' })).toBeTruthy();
  expect(view.fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([path, init]) => [path, callBody(init)])).toEqual([
    [endpoint, { versionId: 'final', first: 0, deck: { main: [{name:'Swamp',count:58},{name:'Fatal Push',count:2}], sideboard: [{name:'Duress',count:3},{name:'Jegantha, the Wellspring',count:1}], companion: 'Jegantha, the Wellspring' } }],
    [endpoint + '/practice/action', { id: 1, option: 'option-1' }],
    [endpoint + '/practice/action', { id: 2, option: 'option-8' }],
  ]);
});

test('[BOT-WEB-14–15] saved Pioneer decks use IDs, and closing a live challenge is explicit', async () => {
  const view = renderChallenge((path) => {
    if (path.includes('/decks?')) return Response.json({ decks: [
      { id: 'mine', name: 'Saved Pioneer', format: 'Pioneer' }, { id: 'modern', name: 'Saved Modern', format: 'Modern' },
    ] });
    if (path === endpoint + '?versionId=final') return Response.json(metadata);
    if (path.endsWith('/close')) return Response.json({ closed: true });
    return Response.json({ sessionId: 'practice', state: state(1) });
  });
  const saved = await view.findByRole('combobox', { name: 'Saved Pioneer deck' });
  expect(within(saved).queryByRole('option', { name: 'Saved Modern' })).toBeNull();
  fireEvent.change(saved, { target: { value: 'mine' } });
  fireEvent.click(view.getByRole('button', { name: 'Start game' }));
  await view.findByText('Decide whether to keep.');
  expect(view.fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => callBody(init))).toEqual([
    { versionId: 'final', deckId: 'mine' },
  ]);
  fireEvent.click(view.getByRole('button', { name: 'End game' }));
  const confirm = await view.findByRole('dialog', { name: 'End this challenge?' });
  expect(view.fetcher.mock.calls.some(([path]) => path.endsWith('/close'))).toBe(false);
  fireEvent.click(within(confirm).getByRole('button', { name: 'End game' }));
  await waitFor(() => expect(view.getByRole('button', { name: 'Start game' })).toBeTruthy());
});

test('[BOT-WEB-17] the bot\'s turn plays back at a pace, an action this turn can be undone, and the game ends in a local replay', async () => {
  const board = (life: number) => ({ turn: 2, myPlayerId: 'human', players: [{ playerId: 'human', name: 'You', life }, { playerId: 'bot', name: 'Ruleset Bot' }],
    myHand: { swamp: { name: 'Swamp' } } });
  const shock = { id: 7, actor: 'Luna', actor_seat: 1, kind: 'priority', selected: 'Shock', rule_id: 'burn', title: 'Burn the face',
    rule: { id: 'burn', title: 'Burn the face', explanation: 'Point burn at the opponent.', decision: 'priority', priority: 50, when: { opponent_life_at_most: 18 }, then: { type: 'cast', card: 'Shock' } },
    chosen: { id: 'a', type: 'card', card: 'Shock' }, provenance: { kind: 'rule' } };
  const steps = [{ view: board(20), decision: shock }, { view: board(18) }];
  const posts: [string, unknown][] = [];
  const view = renderChallenge((path, init) => {
    if (init?.method === 'POST') posts.push([path.replace(endpoint, ''), callBody(init)]);
    if (path.includes('/decks?')) return Response.json({ error: 'Sign in' }, { status: 401 });
    if (path === endpoint + '?versionId=final') return Response.json(metadata);
    if (path.endsWith('/practice/undo')) return Response.json({ sessionId: 'practice', state: state(2) });
    if (path.endsWith('/practice/action')) return posts.filter(([sent]) => sent.endsWith('/action')).length === 1
      ? Response.json({ sessionId: 'practice', state: state(3), undo: 2 })
      : Response.json({ sessionId: 'practice', state: { ...state(0, 'finished'), winner: 1, steps } });
    return Response.json({ sessionId: 'practice', state: { ...state(2), steps } });
  });
  await view.findByRole('heading', { name: 'Play against Luna' });
  fireEvent.change(view.getByRole('textbox', { name: 'Pioneer deck list' }), { target: { value: '60 Swamp' } });
  fireEvent.click(view.getByRole('button', { name: 'Start game' }));
  const acting = await view.findByRole('complementary', { name: 'Luna is playing' });
  expect(acting.textContent).toContain('Shock');
  expect(acting.textContent).not.toContain('Burn the face');
  fireEvent.click(view.getByRole('button', { name: 'Skip ahead' }));
  fireEvent.click(await view.findByRole('button', { name: /Swamp/ }));
  fireEvent.click(await view.findByRole('button', { name: /Undo my last action/ }));
  await waitFor(() => expect(posts.at(-1)).toEqual(['/practice/undo', { id: 2 }]));
  fireEvent.click(await view.findByRole('button', { name: 'Pass priority' }));
  await view.findByRole('complementary', { name: 'Luna is playing' });
  fireEvent.click(view.getByRole('button', { name: 'Skip ahead' }));
  expect(await view.findByRole('heading', { name: 'You lost' })).toBeTruthy();
  expect(view.getByText(/5 moments recorded/)).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Watch the replay' }));
  expect(await view.findByRole('heading', { name: 'Replay · Luna' })).toBeTruthy();
  fireEvent.change(view.getByRole('slider', { name: 'Replay position' }), { target: { value: '2' } });
  expect((await view.findByRole('region', { name: 'Your choice' })).textContent).toContain('Pass priority');
  fireEvent.change(view.getByRole('slider', { name: 'Replay position' }), { target: { value: '3' } });
  expect((await view.findByText('Burn the face'))).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Back to the result' }));
  expect(await view.findByRole('button', { name: 'Download replay (JSON)' })).toBeTruthy();
});

test('[BOT-WEB-18] a board decision is played on the match stage: its clicks are calls, undo and the bot\'s turn stay', async () => {
  const table = (life: number) => ({ turn: 1, myPlayerId: 'human', players: [{ playerId: 'human', name: 'You', life: 20 }, { playerId: 'bot', name: 'Ruleset Bot', life }],
    myHand: { 'mountain-id': { id: 'mountain-id', name: 'Mountain' } } });
  const decision = (id: number, method: string, message: string, extra: object = {}) => ({ type: 'decision', id, decision: id === 1 ? 'mulligan' : 'priority',
    context: { your_turn: true }, view: table(20), options: [], board: { method, data: { message } }, ...extra });
  const steps = [{ view: table(17), decision: { id: 9, actor: 'Luna', actor_seat: 1, kind: 'priority', selected: 'Swamp', chosen: { id: 'a', type: 'card', card: 'Swamp' }, provenance: { kind: 'fallback' } } }];
  const posts: [string, unknown][] = [];
  const view = renderChallenge((path, init) => {
    if (init?.method === 'POST') posts.push([path.replace(endpoint, ''), callBody(init)]);
    if (path.includes('/decks?')) return Response.json({ error: 'Sign in' }, { status: 401 });
    if (path === endpoint + '?versionId=final') return Response.json(metadata);
    if (path.endsWith('/close')) return Response.json({ closed: true });
    if (path.endsWith('/practice/undo')) return Response.json({ sessionId: 'practice', state: decision(2, 'GAME_SELECT', 'Play spells and abilities.') });
    if (path.endsWith('/practice/action')) {
      const actions = posts.filter(([sent]) => sent.endsWith('/action')).length;
      if (actions === 1) return Response.json({ sessionId: 'practice', state: decision(2, 'GAME_SELECT', 'Play spells and abilities.') });
      if (actions === 2) return Response.json({ sessionId: 'practice', state: decision(3, 'GAME_SELECT', 'Mountain played.'), undo: 2 });
      return Response.json({ sessionId: 'practice', state: decision(4, 'GAME_SELECT', 'Your second turn.', { steps }) });
    }
    return Response.json({ sessionId: 'practice', state: decision(1, 'GAME_ASK', 'Mulligan down to 6 cards?') });
  });
  await view.findByRole('heading', { name: 'Play against Luna' });
  fireEvent.change(view.getByRole('textbox', { name: 'Pioneer deck list' }), { target: { value: '60 Mountain' } });
  fireEvent.click(view.getByRole('button', { name: 'Start game' }));
  expect(await view.findByText('Mulligan down to 6 cards?')).toBeTruthy();
  expect(view.queryByRole('button', { name: 'Keep hand' })).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Board yes' }));
  await view.findByText('Play spells and abilities.');
  fireEvent.click(view.getByRole('button', { name: 'Board Mountain' }));
  await view.findByText('Mountain played.');
  fireEvent.click(view.getByRole('button', { name: /Undo my last action/ }));
  await view.findByText('Play spells and abilities.');
  fireEvent.click(view.getByRole('button', { name: 'Board Mountain' }));
  // the bot's turn plays back on the board, then the next decision is asked there
  expect(await view.findByRole('button', { name: 'Skip ahead' })).toBeTruthy();
  expect(await view.findByText('Bot life 17')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Skip ahead' }));
  expect(await view.findByText('Your second turn.')).toBeTruthy();
  expect(posts.filter(([sent]) => sent.startsWith('/practice/'))).toEqual([
    ['/practice/action', { id: 1, call: { type: 'boolean', value: true } }],
    ['/practice/action', { id: 2, call: { type: 'uuid', value: 'mountain-id' } }],
    ['/practice/undo', { id: 2 }],
    ['/practice/action', { id: 2, call: { type: 'uuid', value: 'mountain-id' } }],
  ]);
  fireEvent.click(view.getByRole('button', { name: 'Board leave' }));
  expect(await view.findByRole('dialog', { name: 'End this challenge?' })).toBeTruthy();
});

test('[BOT-WEB-18] ending the game while the bot\'s turn plays back stops the playback and shows the result', async () => {
  const table = (life: number) => ({ turn: 2, myPlayerId: 'human', players: [{ playerId: 'human', name: 'You', life: 20 }, { playerId: 'bot', name: 'Ruleset Bot', life }] });
  const steps = [{ view: table(19) }, { view: table(18) }, { view: table(17) }];
  const view = renderChallenge((path) => {
    if (path.includes('/decks?')) return Response.json({ error: 'Sign in' }, { status: 401 });
    if (path === endpoint + '?versionId=final') return Response.json(metadata);
    if (path.endsWith('/close')) return Response.json({ closed: true });
    return Response.json({ sessionId: 'practice', state: { type: 'decision', id: 4, decision: 'priority', context: {}, view: table(17), options: [],
      board: { method: 'GAME_SELECT', data: { message: 'Your turn.' } }, steps } });
  });
  await view.findByRole('heading', { name: 'Play against Luna' });
  fireEvent.change(view.getByRole('textbox', { name: 'Pioneer deck list' }), { target: { value: '60 Mountain' } });
  fireEvent.click(view.getByRole('button', { name: 'Start game' }));
  await view.findByRole('button', { name: 'Skip ahead' });
  fireEvent.click(view.getByRole('button', { name: 'End game' }));
  fireEvent.click(within(await view.findByRole('dialog', { name: 'End this challenge?' })).getByRole('button', { name: 'End game' }));
  expect(await view.findByRole('heading', { name: 'You ended the game' })).toBeTruthy();
  expect(view.queryByRole('button', { name: 'Skip ahead' })).toBeNull();
  expect(view.getByText(/3 moments recorded/)).toBeTruthy();
});
