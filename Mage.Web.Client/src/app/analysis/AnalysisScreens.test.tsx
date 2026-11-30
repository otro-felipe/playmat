import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { GameView } from '../../protocol/generated/views';
import { PracticeMatchRow } from '../history/PracticeMatchRow';
import type { PracticeMatch } from '../history/practiceHistory';
import { analysis, forkFrames, gameFrames } from './__fixtures__/analysis';
import { AnalysisLink } from './AnalysisLinks';
import { AnalysisGameScreen } from './AnalysisGameScreen';
import { AnalysisOverviewScreen, MatchAnalysesScreen } from './AnalysisOverview';

vi.mock('../match/MatchStage', () => ({ MatchStage: ({ state, replayHands }: {
  state: { playerId: string | null; view?: GameView };
  replayHands?: Record<string, Record<string, { name?: string }>>;
}) => (
  <div aria-label="Test table">
    <div data-testid="turn">{state.view?.turn}</div>
    <div data-testid="seat">{state.playerId}</div>
    <div data-testid="hand">{Object.values(state.view?.myHand ?? {}).map(({ name }) => name).join(', ')}</div>
    <div data-testid="hands">{Object.values(replayHands ?? {}).flatMap((hand) => Object.values(hand).map(({ name }) => name)).join(', ')}</div>
  </div>
) }));

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (value: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(value), { status }));
let staff = false;

function routes(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/playtesting/me') return json({ isTournamentAdmin: staff });
  if (url === '/api/playtesting/analyses/an-1' && !init?.method) return json(analysis);
  if (url.startsWith('/api/playtesting/analyses/an-1/games/g1/frames')) return json({ total: gameFrames.length, events: gameFrames });
  if (url.startsWith('/api/playtesting/analyses/an-1/forks/fork-a/frames')) return json({ total: forkFrames.length, events: forkFrames });
  if (url.startsWith('/api/playtesting/analyses/an-1/forks/')) return json({ total: 0, events: [] });
  if (url === '/api/playtesting/analyses/an-1/featured') return json({ ok: true });
  return json({ error: 'not found' }, 404);
}

function Where() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

function renderAt(path: string, element: ReactNode, route: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  staff = false;
  request.mockImplementation(routes);
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  request.mockReset();
});

describe('Análisis entry points', () => {
  test('the button shows only when the match has analyses, and goes to a lone featured one directly', () => {
    const { rerender } = render(<MemoryRouter><AnalysisLink matchId="m-1" analysisCount={0} /></MemoryRouter>);
    expect(screen.queryByRole('link')).toBeNull();
    rerender(<MemoryRouter><AnalysisLink matchId="m-1" analysisCount={1} featuredAnalysisId="an-1" /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Analysis of this match' }).getAttribute('href')).toBe('/analyses/an-1');
    rerender(<MemoryRouter><AnalysisLink matchId="m-1" analysisCount={2} featuredAnalysisId="an-1" /></MemoryRouter>);
    expect(screen.getByRole('link', { name: '2 analyses of this match' }).getAttribute('href')).toBe('/matches/m-1/analyses');
  });

  test('history rows show Análisis next to the games only when the series has an analysis', () => {
    const match: PracticeMatch = {
      id: 'm-1', name: 'Alice vs Bob', format: 'Pioneer', status: 'completed', winner: 'Alice', startedAt: Date.UTC(2026, 10, 29),
      games: [{ gameId: 'g1', gameNumber: 1, archiveState: 'ready', replayAvailable: true, players: [{ name: 'Alice' }, { name: 'Bob' }] }],
    };
    const client = new QueryClient();
    const row = (value: PracticeMatch) => <QueryClientProvider client={client}><MemoryRouter><ul>
      <PracticeMatchRow match={value} account="alice" selected={[]} onSelect={() => undefined} initiallyOpen />
    </ul></MemoryRouter></QueryClientProvider>;
    const { rerender } = render(row(match));
    expect(screen.queryByRole('link', { name: /analys/i })).toBeNull();
    rerender(row({ ...match, analysisCount: 3 }));
    expect(screen.getByRole('link', { name: '3 analyses of this match' }).getAttribute('href')).toBe('/matches/m-1/analyses');
  });
});

describe('analyses of a match', () => {
  test('lists every analysis, the featured one first', async () => {
    request.mockImplementation((url) => url === '/api/playtesting/matches/m-1/analyses' ? json({ matchId: 'm-1', analyses: [
      { id: 'old', title: 'Older', author: { username: 'bo' }, model: 'm', featured: false, createdAt: 1, updatedAt: 1, revision: 1, coverage: [] },
      { id: 'top', title: 'Featured one', author: { username: 'ana' }, model: 'm', featured: true, createdAt: 1, updatedAt: 0, revision: 2,
        coverage: [{ gameId: 'g1', gameNumber: 1, entries: 12, complete: true }] },
    ] }) : routes(url));
    renderAt('/matches/m-1/analyses', <MatchAnalysesScreen />, '/matches/:matchId/analyses');
    const headings = await screen.findAllByRole('heading', { level: 2 });
    expect(headings.map((item) => item.textContent)).toEqual(['Featured oneFeatured', 'Older']);
    expect(screen.getByText('Game 1: complete, 12 decisions')).toBeTruthy();
  });

  test('a lone analysis opens directly', async () => {
    request.mockImplementation((url) => url === '/api/playtesting/matches/m-1/analyses' ? json({ matchId: 'm-1', analyses: [
      { id: 'an-1', title: 'Only', author: { username: 'ana' }, model: 'm', featured: false, createdAt: 1, updatedAt: 1, revision: 1, coverage: [] },
    ] }) : routes(url));
    renderAt('/matches/m-1/analyses', <MatchAnalysesScreen />, '/matches/:matchId/analyses');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/analyses/an-1'));
  });
});

describe('series overview', () => {
  test('shows results, turning points, grades, key moments, fork conclusions, coverage and history', async () => {
    renderAt('/analyses/an-1', <AnalysisOverviewScreen />, '/analyses/:analysisId');
    expect(await screen.findByRole('heading', { level: 1, name: /Rakdos mirror/ })).toBeTruthy();
    expect(screen.getByText('By staff-ana · Model model-x', { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Sunday Cup' }).getAttribute('href')).toBe('/tournaments/cup-1');
    const players = screen.getByRole('region', { name: 'Players' });
    expect(within(players).getByText('A-')).toBeTruthy();
    expect(within(players).getByText('Kept removal for the threat.')).toBeTruthy();
    expect(within(players).getByRole('heading', { name: 'Key mistakes' })).toBeTruthy();
    const games = screen.getByRole('region', { name: 'Games' });
    expect(within(games).getByText('Alice won · 8 turns')).toBeTruthy();
    expect(within(games).getByRole('link', { name: 'Turning point' }).getAttribute('href')).toBe('/analyses/an-1/games/g1?cursor=10');
    expect(within(games).getAllByRole('link', { name: 'Clean replay' })[0].getAttribute('href'))
      .toBe('/tournaments/cup-1/pairings/pair-1/replay?game=1');
    const forks = screen.getByRole('region', { name: 'Forks and conclusions' });
    expect(within(forks).getByText('Holding removal loses the race.')).toBeTruthy();
    expect(within(forks).getByRole('link', { name: 'Attack instead' }).getAttribute('href')).toBe('/analyses/an-1/games/g1?fork=fork-b');
    expect(screen.getByRole('region', { name: 'Version history' }).textContent).toContain('save_analysis_overview');
    expect(screen.queryByRole('group', { name: 'Staff' })).toBeNull();
  });

  test('staff can stop featuring and delete an analysis', async () => {
    staff = true;
    renderAt('/analyses/an-1', <AnalysisOverviewScreen />, '/analyses/:analysisId');
    const controls = await screen.findByRole('group', { name: 'Staff' });
    fireEvent.click(within(controls).getByRole('button', { name: 'Stop featuring' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('/api/playtesting/analyses/an-1/featured',
      expect.objectContaining({ method: 'POST', body: '{"featured":false}' })));
    fireEvent.click(within(controls).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog', { name: 'Delete the analysis' })).toBeTruthy();
  });
});

describe('per-game analysis', () => {
  test('the move tree drives the board; arrows walk the line and switch into a fork\'s frames', async () => {
    renderAt('/analyses/an-1/games/g1?cursor=10', <AnalysisGameScreen />, '/analyses/:analysisId/games/:gameId');
    const tree = await screen.findByRole('navigation', { name: 'Moves' });
    await waitFor(() => expect(screen.getByTestId('turn').textContent).toBe('3'));
    const current = () => tree.querySelector('[aria-current="step"]')?.textContent ?? '';
    expect(current()).toContain('Card 10');
    // trivial decisions are collapsed into one run
    expect(within(tree).getByRole('button', { name: /3 trivial decisions/ }).getAttribute('aria-expanded')).toBe('false');
    expect(within(tree).getByRole('img', { name: 'Brilliant' })).toBeTruthy();
    // the evaluation shows the assessment and the reasoning
    expect(screen.getByText('Exceptional')).toBeTruthy();
    expect(screen.getByText('Reason 10')).toBeTruthy();

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); });
    expect(current()).toContain('Card 14');
    await waitFor(() => expect(screen.getByTestId('turn').textContent).toBe('4'));
    expect(screen.getByTestId('location').textContent).toBe('/analyses/an-1/games/g1?cursor=14');

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })); });
    expect(current()).toContain('Hold the removal');
    expect(screen.getByRole('heading', { name: 'Hold the removal' })).toBeTruthy();
    await waitFor(() => expect(request).toHaveBeenCalledWith(expect.stringContaining('/forks/fork-a/frames'), expect.anything()));
    expect(screen.getByTestId('location').textContent).toBe('/analyses/an-1/games/g1?fork=fork-a');
    // once loaded, the fork's own plays join the tree and → walks them
    await within(tree).findByText('Alice passes');
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); });
    expect(current()).toContain('Alice passes');
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })); });
    expect(current()).toContain('Card 10');
  });

  test('reveal shows every seat\'s hand; turned off the board is public', async () => {
    renderAt('/analyses/an-1/games/g1?cursor=2', <AnalysisGameScreen />, '/analyses/:analysisId/games/:gameId');
    await waitFor(() => expect(screen.getByTestId('seat').textContent).toBe('p-alice'));
    const tree = await screen.findByRole('navigation', { name: 'Moves' });
    fireEvent.click(within(tree).getByRole('button', { name: /Card 10/ }));
    await waitFor(() => expect(screen.getByTestId('turn').textContent).toBe('3'));
    fireEvent.click(within(tree).getByRole('button', { name: /keeps/ }));
    await waitFor(() => expect(screen.getByTestId('turn').textContent).toBe('1'));
    // frame 0 holds both hands: the first decision's board is the frame at cursor 2, which has none recorded
    fireEvent.change(screen.getByRole('slider', { name: 'Position in the game' }), { target: { value: '0' } });
    await waitFor(() => expect(screen.getByTestId('hands').textContent).toBe('Fatal Push, Memory Deluge'));
    expect(screen.getByTestId('hand').textContent).toBe('Fatal Push');
    fireEvent.click(screen.getByRole('switch', { name: 'Reveal what both players know' }));
    await waitFor(() => expect(screen.getByTestId('hands').textContent).toBe(''));
    expect(screen.getByTestId('hand').textContent).toBe('');
    expect(screen.getByRole('link', { name: 'Clean replay' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Explore' })).toBeNull();
  });

  test('staff get Explorar at the selected decision', async () => {
    staff = true;
    renderAt('/analyses/an-1/games/g1?cursor=14', <AnalysisGameScreen />, '/analyses/:analysisId/games/:gameId');
    const explore = await screen.findByRole('link', { name: 'Explore' });
    expect(explore.getAttribute('href')).toBe('/explore?gameId=g1&cursor=14&analysisId=an-1');
  });
});

describe('tournament pairings', () => {
  test('a table shows Análisis only when its series has analyses', async () => {
    const { Tables } = await import('../tournaments/TournamentPairings');
    const entry = (id: string, name: string) => ({ id, name, owner: 'o', kind: 'agent', online: true, state: 'active', rank: 1, points: 3,
      wins: 1, losses: 0, ties: 0, omw: 0, gw: 0, ogw: 0 });
    const pairing = { id: 'pair-1', roundNumber: 1, stage: 'swiss', number: 1, a: 'e1', b: 'e2', completed: true, winsA: 2, winsB: 1, draws: 0, winner: 'e1' };
    const cup = { id: 'cup-1', roundNumber: 1, status: 'finished', stage: 'swiss', participants: [], deckLists: [], viewer: null } as never;
    const entries = new Map([['e1', entry('e1', 'Alice')], ['e2', entry('e2', 'Bob')]]) as never;
    const table = (extra: object) => <QueryClientProvider client={new QueryClient()}><MemoryRouter>
      <Tables cup={{ ...(cup as object), pairings: [{ ...pairing, ...extra }] } as never} entries={entries} />
    </MemoryRouter></QueryClientProvider>;
    const { rerender } = render(table({ analysisCount: 0 }));
    expect(screen.queryByRole('link', { name: /analys/i })).toBeNull();
    rerender(table({ analysisCount: 1, featuredAnalysisId: 'an-1', analysisMatchId: 'm-1' }));
    expect(screen.getByRole('link', { name: 'Analysis of this match' }).getAttribute('href')).toBe('/analyses/an-1');
  });
});
