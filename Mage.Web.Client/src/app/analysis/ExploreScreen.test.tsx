import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GameView } from '../../protocol/generated/views';
import { ExploreScreen } from './ExploreScreen';

vi.mock('../match/MatchStage', () => ({ MatchStage: ({ state, replayHands }: {
  state: { playerId: string | null; view?: GameView; prompt?: unknown };
  replayHands?: Record<string, Record<string, { name?: string }>>;
}) => (
  <div aria-label="Test table">
    <div data-testid="seat">{state.playerId}</div>
    <div data-testid="prompt">{state.prompt ? 'prompt' : ''}</div>
    <div data-testid="hands">{Object.values(replayHands ?? {}).flatMap((hand) => Object.values(hand).map(({ name }) => name)).join(', ')}</div>
  </div>
) }));

const json = (value: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(value), { status }));
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const players = [{ playerId: 'p-alice', name: 'Alice' }, { playerId: 'p-bob', name: 'Bob', hasPriority: true }];
const viewOf = (hand: string) => ({ turn: 3, players, myHand: { [hand]: { id: hand, name: hand } } });
let delivered: Record<string, boolean> = {};

function hang(init?: RequestInit) {
  return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
}

beforeEach(() => {
  delivered = {};
  request.mockImplementation((url, init) => {
    if (url === '/api/playtesting/me') return json({ isTournamentAdmin: true });
    if (url === '/api/playtesting/explore' && init?.method === 'POST') {
      return json({ sessionId: 'sb-1', gameId: 'sandbox', seats: [
        { seatKey: 'alice', playerId: 'p-alice', name: 'Alice' }, { seatKey: 'bob', playerId: 'p-bob', name: 'Bob' },
      ] });
    }
    const seat = /\/seats\/(\w+)\/events/.exec(url)?.[1];
    if (seat) {
      if (delivered[seat]) return hang(init);
      delivered[seat] = true;
      const hand = seat === 'alice' ? 'Fatal Push' : 'Memory Deluge';
      const events = [{ seq: 1, method: 'GAME_INIT', data: viewOf(hand) }];
      if (seat === 'bob') events.push({ seq: 2, method: 'GAME_SELECT', data: { message: 'Play spells', gameView: viewOf(hand) } as never });
      return json({ events, next: events.length });
    }
    if (url === '/api/playtesting/explore/sb-1' && init?.method === 'DELETE') return json({ ok: true });
    return json({ error: 'not found' }, 404);
  });
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('Explorar starts a sandbox, follows the seat that must act with both hands visible, and discards it on leaving', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/explore?gameId=g1&cursor=12&analysisId=an-1']}>
    <Routes><Route path="/explore" element={<ExploreScreen />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
  await waitFor(() => expect(request).toHaveBeenCalledWith('/api/playtesting/explore', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ gameId: 'g1', cursor: 12, analysisId: 'an-1' }),
  })));
  // Bob has the open prompt: the stage follows him and shows Alice's hand too
  await waitFor(() => expect(screen.getByTestId('seat').textContent).toBe('p-bob'));
  expect(screen.getByTestId('prompt').textContent).toBe('prompt');
  expect(screen.getByTestId('hands').textContent).toBe('Fatal Push');
  expect(screen.getByRole('button', { name: 'Bob · to act' }).getAttribute('aria-pressed')).toBe('true');
  // a manual switch stops following
  fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
  await waitFor(() => expect(screen.getByTestId('seat').textContent).toBe('p-alice'));
  expect(screen.getByRole('switch', { name: 'Follow the seat that must act' }).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByTestId('hands').textContent).toBe('Memory Deluge');
  view.unmount();
  await waitFor(() => expect(request).toHaveBeenCalledWith('/api/playtesting/explore/sb-1', expect.objectContaining({ method: 'DELETE', keepalive: true })));
});

test('Explorar is for staff only', async () => {
  request.mockImplementation((url) => url === '/api/playtesting/me' ? json({ isTournamentAdmin: false }) : json({}, 404));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/explore?gameId=g1&cursor=1']}>
    <Routes><Route path="/explore" element={<ExploreScreen />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText('Explore is for staff only.')).toBeTruthy();
  expect(request).not.toHaveBeenCalledWith('/api/playtesting/explore', expect.anything());
});
