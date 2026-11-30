import type { Analysis, AnalysisFrame, AnalysisFork } from '../analysisApi';

const view = (turn: number, extra: Record<string, unknown> = {}) => ({
  turn,
  activePlayerName: 'Alice',
  players: [
    { playerId: 'p-alice', name: 'Alice', handCount: 2, life: 20 },
    { playerId: 'p-bob', name: 'Bob', handCount: 1, life: 20 },
  ],
  ...extra,
});

export const forkA: AnalysisFork = {
  id: 'fork-a', parentForkId: null, sourceGameId: 'g1', sourceForkId: null, sourceCursor: 10, title: 'Hold the removal',
  hypothesis: 'Keeping **Fatal Push** wins the race.', conclusion: 'It does not: Bob draws out of it.', status: 'stopped',
  seats: [
    { seatKey: 'alice', name: 'Alice', pilot: { kind: 'agent', name: 'Pilot', model: 'model-x' } },
    { seatKey: 'bob', name: 'Bob', pilot: { kind: 'human', name: 'Felipe' } },
  ],
  result: { winnerSeatKey: 'bob', summary: 'Bob wins on turn 9.' }, frames: 3, createdAt: '2026-11-29T10:00:00Z',
};

export const forkB: AnalysisFork = {
  ...forkA, id: 'fork-b', sourceForkId: 'fork-a', parentForkId: 'fork-a', sourceCursor: 2, title: 'Attack instead', result: null,
  conclusion: null, createdAt: '2026-11-29T11:00:00Z',
};

export const forkC: AnalysisFork = { ...forkA, id: 'fork-c', sourceCursor: 10, title: 'Cast the creature', createdAt: '2026-11-29T12:00:00Z' };

const entry = (cursor: number, seatKey: string, extra: Record<string, unknown> = {}) => ({
  cursor, frameCursor: cursor, seatKey, turn: Math.ceil(cursor / 4), actionKind: 'cast', actionText: `Play ${cursor}`,
  actionCard: `Card ${cursor}`, assessment: 'sound', category: 'good' as const, confidence: 'high' as const,
  rationale: `Reason ${cursor}`, trivial: false, alternatives: [], opponentResponses: [], sources: [], ...extra,
});

export const analysis: Analysis = {
  id: 'an-1', matchId: 'm-1', title: 'Rakdos mirror', author: { username: 'staff-ana' }, model: 'model-x', featured: true,
  createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-29T10:00:00Z', revision: 3,
  match: {
    format: 'Pioneer', bestOf: 3, tournament: { id: 'cup-1', name: 'Sunday Cup', pairingId: 'pair-1' },
    players: [{ seatKey: 'alice', name: 'Alice', deckName: 'Rakdos', archetype: 'Rakdos Midrange', wins: 2 },
      { seatKey: 'bob', name: 'Bob', archetype: 'Azorius Control', wins: 1 }],
  },
  overview: {
    summary: 'Alice played the **tighter** series.',
    players: [
      { seatKey: 'alice', grade: 'A-', summary: 'Strong sequencing.', keyMoments: [{ gameId: 'g1', cursor: 10, kind: 'success', text: 'Kept removal for the threat.' }] },
      { seatKey: 'bob', grade: 'B', summary: 'One costly attack.', keyMoments: [{ gameId: 'g1', cursor: 14, kind: 'mistake', text: 'Attacked into open mana.' }] },
    ],
    forkConclusions: [{ forkId: 'fork-a', text: 'Holding removal loses the race.' }],
  },
  games: [
    {
      gameId: 'g1', gameNumber: 1, winnerSeatKey: 'alice', result: 'Alice won', turns: 8, summary: 'A fast race.',
      turningPoint: { cursor: 10, text: 'The removal on turn 3.' },
      entries: [
        entry(2, 'alice', { actionKind: 'keep', actionText: 'Keep 7', actionCard: null, category: 'best', assessment: 'optimal' }),
        entry(4, 'alice', { trivial: true, category: 'equivalent', assessment: 'trivial' }),
        entry(6, 'bob', { trivial: true, category: 'equivalent', assessment: 'trivial' }),
        entry(8, 'alice', { trivial: true, category: 'equivalent', assessment: 'trivial' }),
        entry(10, 'alice', { category: 'brilliant', assessment: 'exceptional' }),
        entry(14, 'bob', { category: 'blunder', assessment: 'decisive_loss', retrospective: 'Bob held a counterspell.' }),
      ],
    },
    { gameId: 'g2', gameNumber: 2, winnerSeatKey: 'bob', result: 'Bob won', turns: 11, summary: null, turningPoint: null, entries: [] },
  ],
  forks: [forkA, forkB, forkC],
  history: [
    { revision: 1, at: '2026-11-28T10:00:00Z', author: 'staff-ana', model: 'model-x', tool: 'create_analysis', summary: 'Created' },
    { revision: 3, at: '2026-11-29T10:00:00Z', author: { username: 'staff-ana' }, model: 'model-x', tool: 'save_analysis_overview', summary: 'Overview' },
  ],
};

export const gameFrames: AnalysisFrame[] = [
  { cursor: 0, t: 0, view: view(1) as never, hands: { 'p-alice': { c1: { id: 'c1', name: 'Fatal Push' } as never }, 'p-bob': { c2: { id: 'c2', name: 'Memory Deluge' } as never } } },
  { cursor: 2, t: 100, view: view(1) as never },
  { cursor: 3, t: 120, log: { message: 'Alice keeps' } as never },
  { cursor: 6, t: 200, view: view(2) as never },
  { cursor: 10, t: 300, view: view(3) as never, knowledge: { 'p-bob': { topCard: { id: 'top', name: 'Island' } as never } } },
  { cursor: 14, t: 400, view: view(4) as never },
];

export const forkFrames: AnalysisFrame[] = [
  { cursor: 0, t: 0, view: view(3) as never, origin: { gameId: 'g1', cursor: 10 } },
  { cursor: 1, t: 10, log: { message: 'Alice passes' } as never },
  { cursor: 2, t: 20, view: view(3) as never },
  { cursor: 3, t: 30, log: { message: '<b>Bob</b> casts Memory Deluge' } as never },
  { cursor: 4, t: 40, view: view(4) as never },
];
