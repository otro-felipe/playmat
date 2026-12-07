import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { BotTournamentScreen, BotTournamentsScreen } from './BotTournaments';
import { DecisionCard } from './BotTournamentRules';

const root = '/api/playtesting/bot-tournaments';
const draft = {
  id: 'pilot', name: 'Pioneer pilot', status: 'draft', capacity: 4, entryCount: 0, matchesPerPair: 25, bestOf: 3,
  entries: [], rounds: [], standings: [], viewer: { isAdmin: true, username: 'Felipe' },
};
let client: QueryClient;

afterEach(() => {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
});

function mount(path: string, respond: (path: string, init?: RequestInit) => unknown) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => Response.json(respond(String(url), init)));
  vi.stubGlobal('fetch', fetcher);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/tournaments/bots" element={<BotTournamentsScreen />} />
          <Route path="/tournaments/bots/:id" element={<BotTournamentScreen />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { view, fetcher };
}

test('[BOT-WEB-01] creating a Pioneer draft keeps release explicit', async () => {
  const { view, fetcher } = mount('/tournaments/bots', (path, init) => {
    if (path === root && init?.method !== 'POST') return { tournaments: [], viewer: draft.viewer };
    if (path.endsWith('ruleset-bots')) return { bots: [], viewer: draft.viewer };
    return draft;
  });

  fireEvent.click(await view.findByRole('button', { name: 'Create draft' }));
  fireEvent.change(view.getByRole('textbox', { name: 'Name' }), { target: { value: draft.name } });
  fireEvent.click(view.getByRole('button', { name: 'Save draft' }));
  await view.findByRole('heading', { name: draft.name });
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [
    url,
    JSON.parse(String(init?.body)),
  ])).toEqual([[root, { name: draft.name, capacity: 4, matchesPerPair: 25, bestOf: 3 }]]);
  expect(view.getByRole('button', { name: 'Open registration' })).toBeTruthy();
});

test('[BOT-WEB-02] observers can open frozen rules and replays without enrollment controls', async () => {
  const version = {
    botId: 'black', versionId: 'v1', name: 'Luna', archetype: 'Waste Not', number: 1,
    deck: { main: [{ name: 'Swamp', count: 24 }], sideboard: [{ name: 'Duress', count: 4 }] },
    ruleset: { id: 'waste-not', version: '1', rules: [{
      id: 'push', title: 'Save Push', decision: 'target', priority: 5,
      when: { all: [{ hand_has: 'Fatal Push' }, { any: [{ step: 'combat_damage' }, { your_turn: false }] }] },
      then: { type: 'prefer', card: 'Fatal Push' },
    }] },
  };
  const { view, fetcher } = mount('/tournaments/bots/pilot', (path) => {
    if (path.includes('/rounds/1/games')) return {
      games: [{ id: 'g1', roundNumber: 1, gameNumber: 1, matchNumber: 1, status: 'finished', bots: [{ id: 'black', name: 'Luna' }, { id: 'red', name: 'Red' }] }],
      nextCursor: null,
    };
    if (path.endsWith('/rounds/1')) return { number: 1, status: 'finished', kind: 'practice', versions: [version], pairings: [] };
    return {
      ...draft, viewer: null, status: 'running', roundNumber: 1, entryCount: 4,
      rounds: [{ number: 1, kind: 'practice', status: 'running', completedJobs: 10, totalJobs: 150 }],
    };
  });
  fireEvent.click(await view.findByRole('tab', { name: 'Strategies' }));
  // a rule reads as When / If / Does, with nested groups spelled out
  const rule = (await view.findByText('Save Push')).closest('article')!;
  const logic = within(rule);
  expect(logic.getByText('When').nextElementSibling?.textContent).toBe('Choosing a target');
  expect(logic.getByText('If').nextElementSibling?.textContent).toMatch(/^In hand:Fatal Push.*Any of.*Step:combat damage.*Your turn:no$/);
  expect(logic.getByText('Does').nextElementSibling?.textContent).toMatch(/^Prefer.*Fatal Push/);
  expect(logic.getByText('Priority 5')).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => url.includes('/games?'))).toBe(false);
  fireEvent.click(view.getByRole('tab', { name: 'Replays' }));
  expect((await view.findByRole('link', { name: /Luna.*Red/i })).getAttribute('href')).toBe('/tournaments/bots/pilot/replay/g1');
  expect(view.queryByRole('button', { name: 'Open registration' })).toBeNull();
  expect(view.queryByRole('button', { name: 'Enroll bot' })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('ruleset-bots'))).toBe(false);
});

test('[BOT-WEB-07] an imported tournament shows local pairings and replay availability', async () => {
  const imported = {
    ...draft, id: 'local', name: 'Local Pioneer', source: 'local', status: 'finished', roundNumber: 3, capacity: 2, entryCount: 2,
    entries: [
      { botId: 'b-12', name: 'Luna', archetype: 'Waste Not' },
      { botId: 'r-34', name: 'Red', archetype: 'Mono Red' },
    ],
    rounds: [{ number: 3, kind: 'final', status: 'finished', completedJobs: 25, totalJobs: 25 }],
    viewer: null,
  };
  const { view, fetcher } = mount('/tournaments/bots', (path) => {
    if (path === root) return { tournaments: [imported], viewer: null };
    if (path.endsWith('/rounds/3')) return {
      number: 3, status: 'finished', kind: 'final', versions: [],
      pairings: [{ a: 'b-12', b: 'r-34', aWins: 17, bWins: 8, draws: 0, completed: 25, total: 25 }],
    };
    if (path.includes('/rounds/3/games')) return {
      games: [true, false].map((replayAvailable, index) => ({
        id: `g${index + 1}`, roundNumber: 3, gameNumber: index + 1, matchNumber: 1,
        status: 'finished', replayAvailable, bots: [{ id: 'b-12', name: 'Luna' }, { id: 'r-34', name: 'Red' }],
      })),
      nextCursor: null,
    };
    return imported;
  });
  fireEvent.click(await view.findByRole('link', { name: /Local Pioneer/ }));
  await view.findByRole('heading', { name: imported.name });
  expect(view.getByText('Run locally')).toBeTruthy();
  fireEvent.click(await view.findByRole('tab', { name: 'Matchups' }));
  expect(await view.findByRole('button', { name: /^Luna against Red: 68% \(17–8\)/ })).toBeTruthy();
  expect(view.getByRole('button', { name: /^Red against Luna: 32% \(8–17\)/ })).toBeTruthy();
  // no per-game results in this round: the count offers BO3 series only
  expect(view.queryByRole('option', { name: 'Games' })).toBeNull();
  expect(view.queryByRole('tab', { name: 'Cards' })).toBeNull();
  fireEvent.click(view.getByRole('tab', { name: 'Replays' }));
  expect((await view.findByRole('link', { name: /Luna.*Game 1/i })).getAttribute('href')).toBe('/tournaments/bots/local/replay/g1');
  expect(view.getByText('Replay awaiting upload')).toBeTruthy();
  expect(view.queryByRole('link', { name: /Game 2/i })).toBeNull();
  expect(view.queryByRole('heading', { name: 'Frozen bot versions' })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/rounds/2'))).toBe(false);
});

test('[BOT-WEB-10–13] the public index links winners to the six-round show with distinct samples and on-demand replays', async () => {
  const entries = [
    { botId: 'black', name: 'Luna', archetype: 'Mono-Black Waste Not', versionId: 'black-v6' },
    { botId: 'red', name: 'Red', archetype: 'Mono-Red Aggro' },
    { botId: 'green', name: 'The Rock', archetype: 'The Rock (Golgari Control)' },
  ];
  const rounds = Array.from({ length: 6 }, (_, index) => ({ number: index + 1,
    kind: index === 5 ? 'final' : 'practice', status: 'finished', completedJobs: 75, totalJobs: 75 }));
  const sample = (wins: number, losses: number, draws = 0) => ({ wins, losses, draws });
  const finished = { ...draft, source: 'local', status: 'finished', viewer: null, roundNumber: 6,
    winners: [{ ...entries[0], series: sample(35, 14, 1), games: sample(60, 40) }], entries, rounds,
    standings: entries.map((item, rank) => ({ ...item, rank: rank + 1, wins: 2 - rank, losses: rank, draws: 0 })) };
  const version = (number: number) => ({ ...entries[0], versionId: `v${number}`, versionNumber: number,
    deck: { main: { Swamp: number === 6 ? 24 : 23 }, sideboard: { Duress: number === 6 ? 2 : 3 } },
    ruleset: { id: 'black', version: `v${number}`, rules: [
      ...(number === 6 ? [{ id: 'push', title: 'Save Push' }] : []),
      { id: 'trade', title: 'Trade with early threats', ...(number === 6 ? { when: { opponent_is_archetype: ['Mono-Red Aggro'] } } : {}) },
    ] },
  });
  const redVersion = (number: number) => ({ ...entries[1], versionId: `red-${number}`, versionNumber: number,
    deck: { main: { Mountain: 20 }, sideboard: {} }, ruleset: { id: 'red', version: `v${number}`, rules: [{ id: 'burn', title: 'Burn face' }] } });
  const game = (id: number, replayAvailable: boolean) => ({ id: `g${id}`, roundNumber: 6, gameNumber: id, matchNumber: 1,
    status: 'finished', replayAvailable, winnerBotId: 'red', bots: entries.slice(0, 2).map(({ botId, name }) => ({ id: botId, name })) });
  const cardScopes: (string | null)[][] = [];
  const { view, fetcher } = mount('/tournaments/bots', (path) => {
    if (path === root) return { tournaments: [finished], viewer: null };
    if (path.endsWith('/rounds/5')) return { ...rounds[4], versions: [version(5), redVersion(5)], engineRevision: 'playmat-rust@aaaaaaa1:x', pairings: [
      { a: 'black', b: 'red', aWins: 10, bWins: 15, draws: 0, completed: 25, total: 25, winner: 'red', games: { aWins: 20, bWins: 34, draws: 0 } },
    ] };
    if (path.endsWith('/rounds/6')) return { ...rounds[5], versions: [version(6), redVersion(6)], cardWinratesAvailable: true, engineRevision: 'playmat-rust@bbbbbbb2:y', pairings: [
      { a: 'black', b: 'red', aWins: 15, bWins: 9, draws: 1, completed: 25, total: 25, winner: 'black', games: { aWins: 30, bWins: 24, draws: 6 } },
      { a: 'black', b: 'green', aWins: 20, bWins: 5, draws: 0, completed: 25, total: 25, winner: 'black', games: { aWins: 42, bWins: 15, draws: 0 } },
      { a: 'red', b: 'green', aWins: 13, bWins: 12, draws: 0, completed: 25, total: 25, winner: 'red', games: { aWins: 30, bWins: 29, draws: 0 } },
    ] };
    if (path.includes('/card-winrates?')) {
      const { searchParams } = new URL(path, 'https://example.test');
      expect(searchParams.get('exposure')).toBe('opening');
      if (!searchParams.get('after')) cardScopes.push([searchParams.get('botId'), searchParams.get('opponentBotId')]);
      if (searchParams.get('opponentBotId') === 'green') return { cards: [], nextCursor: null };
      if (searchParams.get('after') === 'cards+next') return { cards: [{ name: 'Duress', with: sample(0, 0), without: sample(8, 20) }], nextCursor: null };
      return { cards: [{ name: 'Fatal Push', with: sample(10, 6, 4), without: sample(10, 30), unknown: sample(0, 2) }], nextCursor: 'cards+next' };
    }
    if (path.includes('/games?')) return path.includes('after=next%2Bcursor')
      ? { games: [game(1, true), game(3, true)], nextCursor: null }
      : { games: [game(1, true), game(2, false)], nextCursor: 'next+cursor' };
    return finished;
  });
  // the index names the champion with its series and game win rates
  const entry = await view.findByRole('link', { name: /Pioneer pilot.*Champion.*Luna/ });
  expect(within(entry).getByText('70%')).toBeTruthy();
  expect(within(entry).getByText('60%')).toBeTruthy();
  fireEvent.click(entry);
  expect(await view.findByRole('link', { name: 'Round 5' })).toBeTruthy();
  expect(view.getByRole('link', { name: 'Final' }).getAttribute('aria-current')).toBe('page');
  const challenges = view.getAllByRole('link', { name: 'Play against Luna' });
  expect(challenges.length).toBeGreaterThan(0);
  for (const link of challenges) expect(link.getAttribute('href')).toBe('/tournaments/bots/play/black?versionId=black-v6');
  expect(view.queryByRole('link', { name: 'Play against Red' })).toBeNull();

  // standings: series and games side by side, computed from the final round
  const standings = await view.findByRole('region', { name: /Final standings/ });
  const luna = within(standings).getByRole('row', { name: /Luna/ });
  expect(within(luna).getByText('70%')).toBeTruthy();
  expect(within(luna).getByText('35–14–1')).toBeTruthy();
  expect(within(luna).getByText('61.5%')).toBeTruthy();
  expect(within(luna).getByText('72–39–6')).toBeTruthy();

  // the matrix counts BO3 series by default and games on request
  fireEvent.click(view.getByRole('tab', { name: 'Matchups' }));
  expect(view.getByRole('button', { name: /^Luna against Red: 60% \(15–9–1\)/ })).toBeTruthy();
  fireEvent.change(view.getByRole('combobox', { name: 'Count' }), { target: { value: 'games' } });
  expect(view.getByRole('button', { name: /^Luna against Red: 50% \(30–24–6\)/ })).toBeTruthy();
  expect(view.getByRole('button', { name: /^The Rock against Red: 49\.2% \(29–30\)/ })).toBeTruthy();

  // a strategy names its changes in one line and leads to the Changes tab, which reads them against the results
  fireEvent.click(view.getByRole('tab', { name: 'Strategies' }));
  const since = within((await view.findAllByText('Since round 5'))[0].closest('p')!);
  expect(since.getByText('Added 1').getAttribute('data-change')).toBe('added');
  expect(since.getByText('Deck 2')).toBeTruthy();
  fireEvent.click(since.getByRole('button', { name: 'See what changed and how it played' }));
  expect(view.getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
  // the bots that changed come first, each change grouped by the archetype it targets, a rewrite shown now and before
  const list = view.getByRole('list', { name: 'Bots' });
  expect(within(list).getAllByRole('button').map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Luna.*Added 1.*Changed 1.*Deck 2/), expect.stringMatching(/^Red/)]);
  expect(within(list).getByText('No changes')).toBeTruthy();
  const lunaChanges = view.getByRole('region', { name: 'Luna' });
  expect(within(lunaChanges).getByText('General changes')).toBeTruthy();
  expect(within(lunaChanges).getByText('Save Push')).toBeTruthy();
  const against = within(lunaChanges).getByText('Against Red Deck Wins').closest('details')!;
  expect(within(against).getByText('Now · v6')).toBeTruthy();
  expect(within(against).getByText('Before · v5')).toBeTruthy();
  expect(within(against).getAllByText('Trade with early threats')).toHaveLength(2);
  expect(within(lunaChanges).getByText('+1').getAttribute('data-change')).toBe('added');
  expect(within(lunaChanges).getByText('−1').getAttribute('data-change')).toBe('removed');
  fireEvent.click(within(list).getByRole('button', { name: /^Red/ }));
  expect(within(view.getByRole('region', { name: 'Red' })).getByText('No changes since the previous round.')).toBeTruthy();
  expect(view.queryByText(/chance|Engine/)).toBeNull();

  // the matrix shows how each matchup moved; a cell puts both sides' changes face to face
  expect(view.getByText('Select a matchup to analyze.')).toBeTruthy();
  const cell = view.getByRole('button', { name: 'Luna against Red: 37% → 50% (+13)' });
  expect(view.getByRole('button', { name: 'Red against Luna: 63% → 40% (−23)' })).toBeTruthy();
  fireEvent.click(cell);
  expect(cell.getAttribute('aria-pressed')).toBe('true');
  const faceoff = view.getByRole('region', { name: 'Luna vs Red' });
  expect(within(faceoff).getByText(/^54 → 60 games · Series 10–15 → 15–9–1/)).toBeTruthy();
  const [lunaSide, redSide] = within(faceoff).getAllByRole('region');
  expect(within(lunaSide).getByText('Against Red Deck Wins')).toBeTruthy();
  expect(within(lunaSide).getByText('General changes')).toBeTruthy();
  expect(within(redSide).getByText('No changes')).toBeTruthy();

  // card stats start global, read every page of the scope, and hide cards below the hand minimum
  fireEvent.click(view.getByRole('tab', { name: 'Cards' }));
  const winrates = await view.findByRole('region', { name: 'Card win rates' });
  const card = await within(winrates).findByRole('row', { name: /Fatal Push/ });
  expect(cardScopes[0]).toEqual([null, null]);
  expect(within(card).getByText('10/20')).toBeTruthy();
  expect(within(card).getByText('10/40')).toBeTruthy();
  expect(within(card).getByText('+25 pp')).toBeTruthy();
  expect(within(winrates).queryByRole('row', { name: /Duress/ })).toBeNull();
  expect(within(winrates).getByText('1 of 2 cards shown')).toBeTruthy();
  fireEvent.change(within(winrates).getByRole('combobox', { name: 'Archetype' }), { target: { value: 'black' } });
  await within(winrates).findByRole('row', { name: /Fatal Push/ });
  expect(cardScopes.at(-1)).toEqual(['black', null]);
  fireEvent.change(within(winrates).getByRole('combobox', { name: 'Opponent' }), { target: { value: 'green' } });
  expect(await within(winrates).findByText('No opening-hand samples for this selection.')).toBeTruthy();
  expect(cardScopes.at(-1)).toEqual(['black', 'green']);

  // replays load on demand, and a matrix cell filters them to its matchup
  expect(fetcher.mock.calls.some(([path]) => path.includes('/games?'))).toBe(false);
  fireEvent.click(view.getByRole('tab', { name: 'Replays' }));
  let replays = view.getByRole('region', { name: 'Replays' });
  expect((await within(replays).findByRole('link', { name: /Game 1/ })).getAttribute('href')).toBe('/tournaments/bots/pilot/replay/g1');
  expect(within(replays).getAllByRole('img', { name: 'Won' }).length).toBeGreaterThan(0);
  expect(within(replays).queryByRole('link', { name: /Game 2/ })).toBeNull();
  expect(within(replays).getByText('Replay awaiting upload')).toBeTruthy();
  fireEvent.click(within(replays).getByRole('button', { name: 'More games' }));
  expect(await within(replays).findByRole('link', { name: /Game 3/ })).toBeTruthy();
  expect(within(replays).getAllByRole('link', { name: /Game 1/ })).toHaveLength(1);
  fireEvent.click(view.getByRole('tab', { name: 'Matchups' }));
  fireEvent.click(view.getByRole('button', { name: /^Luna against Red/ }));
  expect(view.getByRole('tab', { name: 'Replays' }).getAttribute('aria-selected')).toBe('true');
  replays = view.getByRole('region', { name: 'Replays' });
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => path.includes('/games?')
    && path.includes('botId=black') && path.includes('opponentBotId=red'))).toBe(true));
  expect((within(replays).getByRole('combobox', { name: 'Bot' }) as HTMLSelectElement).value).toBe('black');
  expect((within(replays).getByRole('combobox', { name: 'Opponent' }) as HTMLSelectElement).value).toBe('red');
});

test('[BOT-WEB-22] the Lists tab shows each bot\'s list for the round and what it changed from earlier rounds', async () => {
  const entries = [
    { botId: 'black', name: 'Luna', archetype: 'Mono-Black Waste Not' },
    { botId: 'red', name: 'Red', archetype: 'Mono-Red Aggro' },
  ];
  const rounds = [1, 2, 3].map((number) => ({ number, kind: number === 3 ? 'final' : 'practice', status: 'finished', completedJobs: 1, totalJobs: 1 }));
  const cup = { ...draft, source: 'local', status: 'running', viewer: null, roundNumber: 3, entries, rounds, standings: [] };
  const lists: Record<number, { main: Record<string, number>; sideboard: Record<string, number> }> = {
    1: { main: { Swamp: 24, 'Fatal Push': 2 }, sideboard: { Duress: 3 } },
    2: { main: { Swamp: 23, 'Fatal Push': 3 }, sideboard: { Duress: 3 } },
    3: { main: { Swamp: 23, 'Fatal Push': 4, 'Cut Down': 1 }, sideboard: { Duress: 2 } },
  };
  const versions = (number: number) => [
    { ...entries[0], versionId: `b${number}`, versionNumber: number, deck: lists[number], ruleset: { id: 'black', version: number, rules: [] } },
    { ...entries[1], versionId: 'r1', versionNumber: 1, deck: { main: { Mountain: 20 }, sideboard: {} }, ruleset: { id: 'red', version: 1, rules: [] } },
  ];
  const { view } = mount('/tournaments/bots/pilot?tab=decklists', (path) => {
    const round = /\/rounds\/(\d)$/.exec(path);
    if (round) return { ...rounds[Number(round[1]) - 1], versions: versions(Number(round[1])), pairings: [] };
    return cup;
  });
  const panel = await view.findByRole('region', { name: 'Decklists' });
  const bots = within(panel).getByRole('group', { name: 'Bots' });
  expect(within(within(bots).getByRole('button', { name: /^Luna/ })).getByText('List changed')).toBeTruthy();
  expect(within(within(bots).getByRole('button', { name: /^Red/ })).queryByText('List changed')).toBeNull();
  // each changed card carries its delta from the previous round, and the history reads latest first
  const list = within(panel).getByLabelText('Luna’s list');
  expect(within(list).getByText('Fatal Push').closest('li')!.textContent).toMatch(/^4Fatal Push.*\+1$/);
  const history = within(panel).getByRole('region', { name: 'Changes by round' });
  await waitFor(() => expect(within(history).getAllByRole('heading', { level: 5 }).map((item) => item.textContent))
    .toEqual(['Round 2 → Final', 'Round 1 → Round 2']));
  expect(within(history).getAllByText('−1')[0].getAttribute('data-change')).toBe('removed');
  fireEvent.click(within(bots).getByRole('button', { name: /^Red/ }));
  expect(await within(panel).findByText('Same list in every earlier round.')).toBeTruthy();
});

test('[BOT-WEB-09] registered bot names keep the catalog archetype and its explicit variant colors in the roster and standings', async () => {
  const entries = [
    { botId: 'a', name: 'Mechanic', archetype: 'Grease Fang', colors: ['w', 'b'] },
    { botId: 'b', name: 'Rescue Crew', archetype: 'grease-fang', colors: ['w', 'b'] },
    { botId: 'c', name: 'Garage', archetype: 'Greasefang', colors: ['w', 'b'] },
    { botId: 'd', name: 'Reclaimer', archetype: 'Abzan Greasefang', colors: ['w', 'b', 'g'] },
    { botId: 'e', name: 'Night Driver', archetype: 'Esper Greasefang', colors: ['w', 'u', 'b'] },
    { botId: 'f', name: 'Luna', archetype: 'waste-not', colors: ['b'], label: 'Mono-Black Waste Not' },
    { botId: 'g', name: 'The Gate', archetype: 'Mono Black Control', colors: ['b'], label: 'Mono Black Control' },
  ];
  const entrants = entries.map(({ botId, name, archetype }) => ({ botId, name, archetype }));
  const standings = entrants.map((entry, rank) => ({ ...entry, rank: rank + 1, wins: 1, losses: 1, draws: 0 }));

  for (const status of ['open', 'finished'] as const) {
    const { view, fetcher } = mount('/tournaments/bots/pilot', () => ({
      ...draft, status, viewer: status === 'open' ? draft.viewer : null, entries: entrants, standings,
      entryCount: entrants.length, capacity: entrants.length,
    }));
    await view.findByRole('heading', { name: draft.name });
    for (const { name, colors, label = 'Greasefang Parhelion' } of entries) {
      const item = status === 'open'
        ? view.getByText(name, { exact: true }).closest('li')
        : view.getByRole('rowheader', { name: new RegExp(name) });
      expect(item).toBeTruthy();
      expect(within(item!).getByText(label, { exact: true })).toBeTruthy();
      const gradient = item!.querySelector<HTMLElement>('[data-size="sm"]')?.style.getPropertyValue('--tint-gradient');
      expect(gradient?.match(/--arch-[wubrg]/g)).toEqual(colors.map(color => `--arch-${color}`));
    }
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    view.unmount();
  }
});

test('[BOT-WEB-05] a filled draft announces what release does and requires confirmation', async () => {
  let entryCount = 3;
  const { view, fetcher } = mount('/tournaments/bots/pilot', (path, init) => {
    if (path.endsWith('ruleset-bots')) return { viewer: draft.viewer, bots: [{ id: 'red', name: 'Red', archetype: 'Mono Red', latestVersionId: 'v2', latestVersionNumber: 2 }] };
    if (path.endsWith('/entries') && init?.method === 'POST') entryCount = 4;
    if (path.endsWith('/open') && init?.method === 'POST') return { ...draft, status: 'running', entryCount };
    return { ...draft, entryCount };
  });
  fireEvent.change(await view.findByRole('combobox', { name: 'Your bot' }), { target: { value: 'red' } });
  fireEvent.click(view.getByRole('button', { name: 'Enroll bot' }));
  await waitFor(() => expect(fetcher.mock.calls.some(([url, init]) =>
    url.endsWith('/entries') && JSON.parse(String(init?.body)).botId === 'red')).toBe(true));
  fireEvent.click(await view.findByRole('button', { name: 'Release and start' }));
  await view.findByText('Round 1 starts as soon as this draft is released.');
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/open'))).toBe(false);
  fireEvent.click(view.getByRole('button', { name: 'Confirm start' }));
  await waitFor(() => expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/open') && init?.method === 'POST')).toBe(true));
});

test('[BOT-WEB-06] publishing a ruleset draft only creates a bot and a version', async () => {
  const published = { id: 'black', name: 'Waste Not', archetype: 'Waste Not', latestVersionId: 'black-v1', latestVersionNumber: 1 };
  let hasVersion = false;
  const { view, fetcher } = mount('/tournaments/bots/pilot', (path, init) => {
    if (path.endsWith('/ruleset-bots') && init?.method === 'POST') return published;
    if (path.endsWith('/ruleset-bots')) return { viewer: draft.viewer, bots: hasVersion ? [published] : [] };
    if (path.endsWith('/black/versions')) { hasVersion = true; return { versionId: 'black-v1' }; }
    return draft;
  });
  fireEvent.click(await view.findByRole('button', { name: 'Publish bot version' }));
  fireEvent.change(view.getByRole('textbox', { name: 'Bot name' }), { target: { value: 'Waste Not' } });
  fireEvent.change(view.getByRole('textbox', { name: 'Archetype' }), { target: { value: 'Waste Not' } });
  const version = { deck: { main: [{ name: 'Swamp', count: 60 }], sideboard: [] }, ruleset: { id: 'waste-not', version: 1, rules: [] } };
  fireEvent.change(view.getByRole('textbox', { name: 'Deck and ruleset JSON' }), { target: { value: JSON.stringify(version) } });
  fireEvent.click(view.getByRole('button', { name: /^Publish$/ }));
  await view.findByRole('option', { name: /Waste Not.*Version 1/ });
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [
    url, JSON.parse(String(init?.body)),
  ])).toEqual([
    ['/api/playtesting/ruleset-bots', { name: 'Waste Not', archetype: 'Waste Not' }],
    ['/api/playtesting/ruleset-bots/black/versions', version],
  ]);
});

test('the replay distinguishes tiered modes by text, added cost, and recorded affordability', () => {
  const red = { text: 'Deal 1 damage to each creature.', additional_mana_cost: '{0}', mana_affordable: true };
  const fira = { text: 'Deal 2 damage to each creature.', additional_mana_cost: '{2}', mana_affordable: false };
  const firaga = { text: 'Deal 3 damage to each creature.', additional_mana_cost: '{5}' };
  const view = render(<DecisionCard decision={{ actor: 'Jeskai', kind: 'mode', selected: red.text,
    options: [red, fira, firaga].map((mode, index) => ({ id: `option-${index + 1}`, type: 'mode', mode })),
  }} />);
  fireEvent.click(view.getByText('Available actions'));
  expect(view.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'Deal 1 damage to each creature. · {0} · Mana available',
    'Deal 2 damage to each creature. · {2} · Insufficient mana',
    'Deal 3 damage to each creature. · {5}',
  ]);
});

test('[BOT-WEB-16] ward separately explains accepting the cost and selecting the discarded card', () => {
  const ward = { reason: 'ward', stage: 'offer', source_controller: 'opponent', affected_card: 'Go for the Throat',
    costs: [{ kind: 'discard', amount: 1 }] } as const;
  const base = { actor: 'Luna', kind: 'yes_no', context: { source_card: 'Graveyard Trespasser', choice_context: ward },
    rule: { id: 'keep-removal', title: 'Keep the spell on the stack', explanation: 'Trade an excess land for the removal spell.',
      decision: 'yes_no', when: { ward: true, lands_in_hand_at_least: 2 }, then: { type: 'choose', value: true } } };
  const view = render(<DecisionCard decision={{ ...base, chosen: { type: 'yes', value: true }, selected: 'yes' }} />);
  expect(view.getByRole('heading', { name: 'Pay ward' })).toBeTruthy();
  expect(view.getByText('Discard 1 card')).toBeTruthy();
  expect(view.getByText('Graveyard Trespasser')).toBeTruthy();
  expect(view.getByText('Go for the Throat')).toBeTruthy();
  expect(view.getByText('Opponent controls the source')).toBeTruthy();
  const explanation = view.getByText('Trade an excess land for the removal spell.');
  const cost = view.getByText('Ward cost');
  expect(explanation.compareDocumentPosition(cost) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // the rule that decided says why it applied: the conditions read as the reason
  expect(view.getByText('Because').nextElementSibling?.textContent).toMatch(/≥\s*2/);
  expect(view.queryByText('If')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Show rule JSON' }));
  const ruleJson = view.getByRole('dialog', { name: 'Keep the spell on the stack' });
  expect(ruleJson.textContent).toContain('"id": "keep-removal"');
  fireEvent.keyDown(ruleJson, { key: 'Escape' });

  view.rerender(<DecisionCard decision={{ ...base, chosen: { type: 'decline', value: false }, selected: 'decline' }} />);
  expect(view.getByRole('heading', { name: 'Decline to pay ward' })).toBeTruthy();

  view.rerender(<DecisionCard decision={{ ...base, kind: 'cards', chosen: { type: 'card', card: 'Swamp' }, selected: 'Swamp',
    context: { ...base.context, choice_context: { ...ward, stage: 'select_cards' } } }} />);
  expect(view.getByRole('heading', { name: 'Select Swamp to discard' })).toBeTruthy();
});

test('[BOT-WEB-16] sacrifice effects name the origin and distinguish a selected alternative from declining', () => {
  const effect = { reason: 'effect', stage: 'select_cards', source_controller: 'opponent',
    costs: [{ kind: 'sacrifice', amount: 1 }] } as const;
  const view = render(<DecisionCard decision={{ actor: 'Luna', kind: 'cards', selected: 'Dusk Legion Zealot',
    chosen: { type: 'card', card: 'Dusk Legion Zealot' }, context: { source_card: "Sheoldred's Edict", choice_context: effect } }} />);
  expect(view.getByRole('heading', { name: 'Select Dusk Legion Zealot to sacrifice' })).toBeTruthy();
  expect(view.getByText("Sheoldred's Edict")).toBeTruthy();
  expect(view.getByText('Sacrifice 1 permanent')).toBeTruthy();

  view.rerender(<DecisionCard decision={{ actor: 'Luna', kind: 'cards', selected: 'Soldier Token',
    chosen: { type: 'card', card: 'Soldier Token' }, context: { source_card: 'Momentum Breaker', choice_context: effect } }} />);
  expect(view.getByRole('heading', { name: 'Select Soldier Token to sacrifice' })).toBeTruthy();
  expect(view.getByText('Momentum Breaker')).toBeTruthy();

  view.rerender(<DecisionCard decision={{ actor: 'Luna', kind: 'yes_no', selected: 'decline', chosen: { type: 'decline', value: false },
    context: { source_card: 'Gleaming Geardrake', choice_context: {
      reason: 'spell_cost', stage: 'select_alternative', source_controller: 'self',
      costs: [{ kind: 'discard', amount: 1 }, { kind: 'pay_life', amount: 2 }],
    } } }} />);
  expect(view.getByRole('heading', { name: 'Choose to pay 2 life' })).toBeTruthy();
  expect(view.getByText('Discard 1 card or Pay 2 life')).toBeTruthy();
  expect(view.getByText('The bot controls the source')).toBeTruthy();
});

test('[BOT-WEB-16] targeting previews ward and playing a spell previews its additional cost', () => {
  const view = render(<DecisionCard decision={{ actor: 'Luna', kind: 'target', selected: 'Graveyard Glutton',
    chosen: { type: 'card', card: 'Graveyard Glutton', battlefield: { ward_costs: [{ kind: 'discard', amount: 1 }] } },
    context: { source_card: 'Go for the Throat' } }} />);
  expect(view.getByRole('heading', { name: 'Target Graveyard Glutton' })).toBeTruthy();
  expect(view.getByText('Ward cost')).toBeTruthy();
  expect(view.getByText('Discard 1 card')).toBeTruthy();

  view.rerender(<DecisionCard decision={{ actor: 'Luna', kind: 'priority', selected: 'Cathartic Reunion',
    chosen: { type: 'card', card: 'Cathartic Reunion', additional_costs: [{ kind: 'discard', amount: 2 }] } }} />);
  expect(view.getByRole('heading', { name: 'Play Cathartic Reunion' })).toBeTruthy();
  expect(view.getByText('Spell cost')).toBeTruthy();
  expect(view.getByText('Discard 2 cards')).toBeTruthy();
});

test('[BOT-WEB-17] March shows zero exiles and the actual generic mana saved by a larger choice', () => {
  const reduction = { announced_x: 3, generic_before: 3, per_card: 2, max_useful_exiles: 2 };
  const choose = (value: number, generic_saved?: number, redundant_cards?: number) => ({
    id: `option-${value}`, type: 'number', value,
    choice_cost: { kind: 'exile', amount: value, reduction: { ...reduction, generic_saved, redundant_cards } },
  });
  const context = { source_card: 'March of Otherworldly Light', choice_context: {
    reason: 'spell_cost', stage: 'select_amount', source_controller: 'self',
    costs: [{ kind: 'exile', reduction }], offered_cards: ['Get Lost', 'Temporary Lockdown'],
  } } as const;
  const options = [choose(0, 0), choose(3, 3, 1)];
  const decision = { actor: 'UW', kind: 'amount', selected: '0', context, options };
  const view = render(<DecisionCard decision={{ ...decision, chosen: options[0] }} />);
  expect(view.getByRole('heading', { name: 'Exile 0 cards' })).toBeTruthy();
  const metadata = within(view.getByText('Source card').closest('dl')!);
  expect(metadata.getByText('0 generic mana saved')).toBeTruthy();
  expect(metadata.queryByText(/redundant/i)).toBeNull();
  expect(view.getByText('Get Lost')).toBeTruthy();

  view.rerender(<DecisionCard decision={{ ...decision, selected: '3', chosen: options[1] }} />);
  expect(view.getByRole('heading', { name: 'Exile 3 cards' })).toBeTruthy();
  expect(metadata.getByText('3 generic mana saved')).toBeTruthy();
  expect(metadata.getByText('1 redundant card')).toBeTruthy();
  expect(metadata.queryByText('6 generic mana saved')).toBeNull();
  fireEvent.click(view.getByText('Available actions'));
  const alternatives = view.getAllByRole('listitem');
  expect(within(alternatives[0]).getByText('0 generic mana saved')).toBeTruthy();
  expect(within(alternatives[1]).getByText('3 generic mana saved · 1 redundant card')).toBeTruthy();
});

test('[BOT-WEB-17] March names the selected exile and keeps unrecorded savings out of the frame', () => {
  const view = render(<DecisionCard decision={{ actor: 'UW', kind: 'cards', selected: 'Get Lost',
    chosen: { type: 'card', card: 'Get Lost' }, context: { source_card: 'March of Otherworldly Light', choice_context: {
      reason: 'spell_cost', stage: 'select_cards', source_controller: 'self', costs: [{ kind: 'exile', amount: 1 }],
      offered_cards: ['Get Lost', 'Temporary Lockdown'],
    } } }} />);
  expect(view.getByRole('heading', { name: 'Select Get Lost to exile' })).toBeTruthy();
  expect(view.getByText('Temporary Lockdown')).toBeTruthy();
  expect(view.queryByText(/generic mana saved|redundant/i)).toBeNull();
});
