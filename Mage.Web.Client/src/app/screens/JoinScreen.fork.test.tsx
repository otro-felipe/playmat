import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { JoinScreen } from './JoinScreen';

const tableId = '33333333-3333-4333-8333-333333333333';
const joinForkSeat = vi.fn(async () => undefined);
const joinTable = vi.fn(async () => undefined);

vi.mock('../playtesting', async (original) => ({ ...await original<typeof import('../playtesting')>(), PRIVATE_PLAYTESTING: true }));
// A fork table never appears in the lobby list: the screen finds it by ID.
const roomGetTableById = vi.fn(async () => ({ tableId, tableName: 'Fork table', tableState: 'WAITING',
  seats: [{ playerName: 'mcp_pilot', playerType: 'HUMAN' }, {}] }));
vi.mock('../connection', () => ({ api: { roomGetTableById: (...args: unknown[]) => roomGetTableById(...(args as [])) } }));
vi.mock('../queries', () => ({
  useTables: () => ({ data: [], dataUpdatedAt: Date.now() + 60_000, refetch: vi.fn() }),
}));
vi.mock('../stores/session', () => ({
  useSession: Object.assign((pick: (state: object) => unknown) => pick({
    userName: 'Felipe', roomId: 'room', phase: 'signedIn', connection: 'open', serverUrl: 'https://example.test',
  }), { subscribe: vi.fn() }),
}));
vi.mock('../stores/decks', () => ({ useDecks: () => ({ loaded: true, select: vi.fn() }) }));
vi.mock('../stores/useDeckRoster', () => ({ useDeckRoster: () => [] }));
vi.mock('./joinTable', () => ({
  joinTable: (...args: unknown[]) => joinTable(...(args as [])),
  joinForkSeat: (...args: unknown[]) => joinForkSeat(...(args as [])),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('an analysis fork invitation takes the reserved seat without a deck and says it never counts', async () => {
  const fork = { forkId: 'fork-1', seatKey: 'alice' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/claim')
    ? Response.json({ tableId, roomId: 'room', format: 'Pioneer', password: 'claimed-secret', analysisFork: fork })
    : Response.json({ mode: 'friend', guestEngineName: 'Felipe', guestDisplayName: null, analysisFork: fork })));
  const page = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/join/${tableId}`]}>
        <Routes><Route path="/join/:tableId" element={<JoinScreen />} /><Route path="/tables" element={<p>tables</p>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await page.findByText(/staff analysis fork/)).toBeTruthy();
  expect(roomGetTableById).toHaveBeenCalledWith('room', tableId);
  expect(page.queryByRole('combobox')).toBeNull();
  fireEvent.click(page.getByRole('button', { name: 'Take a seat' }));
  await waitFor(() => expect(joinForkSeat).toHaveBeenCalledWith(expect.objectContaining({ tableId }), 'claimed-secret', 'alice', undefined));
  expect(joinTable).not.toHaveBeenCalled();
  expect(await page.findByText('tables')).toBeTruthy();
});
