import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { TournamentReplay } from './TournamentBroadcast';

vi.mock('../spectator/SpectatorScreen', () => ({
  ProjectedBoard: ({ frame }: { frame: { gameId: string; revision: number } }) =>
    <article aria-label="Game board">{frame.gameId} frame {frame.revision}</article>,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderReplay() {
  return render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/t/e/r/p']}>
    <Routes><Route path="/t/:id/r/:pairingId" element={<TournamentReplay/>}/></Routes>
  </MemoryRouter></QueryClientProvider>);
}

const snapshot = (gameId: string, revision: number) => Response.json({ gameId, revision, view: {} });

function replayResponse(fetchFrame: (frame: string) => Promise<Response>, fetchIndex = async () => Response.json({
  games: [{ gameId: 'first', frameCount: 3 }],
})) {
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(input, 'https://test.invalid');
    if (!url.pathname.endsWith('/replay')) return Promise.resolve(Response.json({}));
    const frame = url.searchParams.get('frame');
    return frame === null ? fetchIndex() : fetchFrame(frame);
  });
}

it('[CUP-AC-007] keeps the board mounted while seeking and clears it when switching games', async () => {
  let deliver!: (value: Response) => void;
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(input, 'https://test.invalid');
    if (!url.search) return Promise.resolve(Response.json({
      games: ['first','second'].map(gameId => ({ gameId, frameCount: 5 })),
    }));
    if (url.searchParams.get('gameId') === 'first' && url.searchParams.get('frame') === '0')
      return Promise.resolve(snapshot('first', 0));
    return new Promise<Response>(resolve => { deliver = resolve; });
  });
  const page = renderReplay();
  const board = await page.findByRole('article', { name: 'Game board' });
  fireEvent.change(page.getByRole('slider'), { target: { value: '3' } });
  expect(page.queryByRole('article')).toBe(board);
  deliver(snapshot('first', 3));
  expect(await page.findByText('first frame 3')).toBe(board);
  fireEvent.change(page.getByRole('combobox', { name: 'Game' }), { target: { value: 'second' } });
  expect(page.queryByRole('article')).toBeNull();
  deliver(snapshot('second', 0));
  expect(await page.findByText('second frame 0')).toBeTruthy();
});

it('[CUP-AC-007] explains an empty recording and keeps transport inactive', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ games: [], officialResult: null }));
  const page = renderReplay();
  expect(await page.findByText(/replay is unavailable/i)).toBeTruthy();
  for (const name of ['Previous frame', 'Play', 'Next frame']) {
    expect((page.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
  }
  expect((page.getByRole('slider') as HTMLInputElement).disabled).toBe(true);
  expect(page.getByText('0 / 0')).toBeTruthy();
});

it('[CUP-AC-007] retries a transient frame failure while displaying the last board', async () => {
  let calls = 0;
  replayResponse(async frame => {
    if (frame === '1' && ++calls === 1) return new Response(null, { status: 503 });
    return snapshot('first', Number(frame));
  });
  const page = renderReplay();
  const board = await page.findByText('first frame 0');
  fireEvent.click(page.getByRole('button', { name: 'Next frame' }));
  expect(await page.findByText(/retrying frame 2/i)).toBeTruthy();
  expect(page.queryByRole('article')).toBe(board);
  expect(await page.findByText('first frame 1', {}, { timeout: 2500 })).toBe(board);
  expect(calls).toBe(2);
});

it.each([404, 429])('[CUP-AC-007] keeps the last board and transport after a frame returns HTTP %d twice', async status => {
  let calls = 0;
  replayResponse(async frame => {
    if (frame === '1') {
      calls++;
      return new Response(null, { status });
    }
    return snapshot('first', Number(frame));
  });
  const page = renderReplay();
  const board = await page.findByText('first frame 0');
  const next = page.getByRole('button', { name: 'Next frame' });
  fireEvent.click(next);
  expect(await page.findByText(/could not load frame 2/i, {}, { timeout: 2500 })).toBeTruthy();
  expect(page.queryByRole('article')).toBe(board);
  expect(page.getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(calls).toBe(2);
  fireEvent.click(next);
  expect(await page.findByText('first frame 2')).toBe(board);
  expect(page.queryByRole('button', { name: 'Retry' })).toBeNull();
});

it('[CUP-AC-007] offers retry after the initial index fails and opens it when available', async () => {
  let calls = 0;
  replayResponse(async frame => snapshot('first', Number(frame)), async () => {
    if (++calls <= 2) return new Response(null, { status: 503 });
    return Response.json({ games: [{ gameId: 'first', frameCount: 3 }] });
  });
  const page = renderReplay();
  expect(await page.findByText(/could not load the replay/i, {}, { timeout: 2500 })).toBeTruthy();
  expect(calls).toBe(2);
  fireEvent.click(page.getByRole('button', { name: 'Retry' }));
  expect(await page.findByText('first frame 0')).toBeTruthy();
  expect(calls).toBe(3);
});

it('[CUP-AC-007] clears the previous board when a subsequent frame denies access', async () => {
  let calls = 0;
  replayResponse(async frame => {
    if (frame === '0') return snapshot('first', 0);
    calls++;
    return new Response(null, { status: 403 });
  });
  const page = renderReplay();
  await page.findByText('first frame 0');
  fireEvent.click(page.getByRole('button', { name: 'Next frame' }));
  expect(await page.findByText(/replay is unavailable/i)).toBeTruthy();
  expect(page.queryByRole('article')).toBeNull();
  expect(page.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(calls).toBe(1);
});

it('[CUP-AC-007] treats a missing replay index as unavailable without retrying', async () => {
  let calls = 0;
  replayResponse(async frame => snapshot('first', Number(frame)), async () => {
    calls++;
    return new Response(null, { status: 404 });
  });
  const page = renderReplay();
  expect(await page.findByText(/replay is unavailable/i)).toBeTruthy();
  expect(page.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(calls).toBe(1);
});

it('[CUP-AC-007] retries a frame response that has the wrong revision', async () => {
  let calls = 0;
  replayResponse(async frame => {
    if (frame === '1' && ++calls === 1) return snapshot('first', 2);
    return snapshot('first', Number(frame));
  });
  const page = renderReplay();
  const board = await page.findByText('first frame 0');
  fireEvent.click(page.getByRole('button', { name: 'Next frame' }));
  expect(await page.findByText(/retrying frame 2/i)).toBeTruthy();
  expect(board.textContent).toBe('first frame 0');
  expect(await page.findByText('first frame 1', {}, { timeout: 2500 })).toBe(board);
  expect(calls).toBe(2);
});
