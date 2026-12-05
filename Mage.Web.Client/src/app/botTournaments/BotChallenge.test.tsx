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
