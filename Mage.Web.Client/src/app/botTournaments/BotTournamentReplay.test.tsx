import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import { BotTournamentReplayScreen } from './BotTournamentReplay';

const bots = [
  { id: 'boros-bot', name: 'Boros Convoke', archetype: 'boros-convoke' },
  { id: 'dimir-bot', name: 'Dimir Aggro', archetype: 'dimir-aggro' },
];
const boros = { playerId: 'boros-player', name: bots[0].name };
const dimir = { playerId: 'dimir-player', name: bots[1].name };
const view = { myPlayerId: dimir.playerId, players: [dimir, boros], watchedHands: {} };

vi.mock('../spectator/SpectatorScreen', () => ({ ProjectedBoard: () => null }));
vi.mock('./botReplayPage', async (importOriginal) => ({
  ...await importOriginal<typeof import('./botReplayPage')>(),
  decodeReplayPage: async () => [
    { cursor: 0, t: 0, kind: 'decision', view, decision: { actor: 'Boros seat', actor_player_id: boros.playerId, actor_seat: 0, kind: 'mulligan', selected: 'keep' } },
    { cursor: 1, t: 1, kind: 'decision', view, decision: { actor: dimir.name, actor_seat: 1, kind: 'mulligan', selected: 'keep' } },
    { cursor: 2, t: 2, kind: 'decision', view, decision: { actor_seat: 0, kind: 'mulligan', selected: 'keep' } },
  ],
}));

test('[BOT-WEB-03] replay decisions take the acting bot’s archetype colors even with the board facing the other player', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('fetch', async () => Response.json({
    id: 'game', roundNumber: 4, matchNumber: 1, gameNumber: 1, status: 'finished', bots,
    artifact: { frameCount: 3 }, pages: [{ pageNumber: 0, artifact: { firstCursor: 0, frameCount: 3 } }],
  }));
  try {
    const replay = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/tournaments/bots/pilot/replay/game']}>
      <Routes><Route path="/tournaments/bots/:id/replay/:gameId" element={<BotTournamentReplayScreen />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    const tint = () => ['--tint', '--tint-end'].map(key => replay.getByRole('region', { name: 'Bot decision' }).style.getPropertyValue(key));

    await replay.findByText('Boros seat', { exact: true });
    expect(tint()).toEqual(['var(--arch-w)', 'var(--arch-r)']);
    fireEvent.click(replay.getByRole('button', { name: 'Next frame' }));
    await replay.findByText(dimir.name, { exact: true });
    expect(tint()).toEqual(['var(--arch-u)', 'var(--arch-b)']);
    fireEvent.click(replay.getByRole('button', { name: 'Next frame' }));
    expect(tint()).toEqual(['var(--arch-w)', 'var(--arch-r)']);
  } finally {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  }
});
