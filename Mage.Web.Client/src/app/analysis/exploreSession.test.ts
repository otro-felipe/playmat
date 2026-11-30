import { describe, expect, test, vi } from 'vitest';
import type { ExploreEvents } from './analysisApi';
import { ExploreSeatSession, exploreSeats, readExploreStart, seatToFollow, type ExploreTransport } from './exploreSession';

const players = [
  { playerId: 'p-alice', name: 'Alice', hasPriority: false },
  { playerId: 'p-bob', name: 'Bob', hasPriority: true },
];
const view = { turn: 3, players, myHand: { c1: { id: 'c1', name: 'Fatal Push' } } };

function transport(pages: Record<string, ExploreEvents[]> = {}) {
  const rpc = vi.fn(async () => ({ result: true }));
  const events = vi.fn(async (seatKey: string, _after: number | null, _wait: number, signal: AbortSignal) => {
    const page = pages[seatKey]?.shift();
    if (page) return page;
    // nothing new: the long poll waits until the seat is stopped
    return new Promise<ExploreEvents>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  });
  return { rpc, events, transport: { rpc, events } as ExploreTransport };
}

describe('Explorar seat sessions', () => {
  test('sandbox events reach the seat\'s GameSession as WebSocket callbacks, and answers go to the seat\'s rpc', async () => {
    const { rpc, transport: link } = transport();
    const seat = new ExploreSeatSession({ seatKey: 'alice', playerId: 'p-alice', name: 'Alice' }, 'sandbox-game', link);
    seat.feed({ events: [
      { seq: 1, method: 'GAME_INIT', data: view },
      { seq: 2, method: 'GAME_SELECT', data: { message: 'Play spells and abilities', gameView: view } },
    ], next: 2 });
    const state = seat.session.getState();
    expect(state.view?.turn).toBe(3);
    expect(state.playerId).toBe('p-alice');
    expect(state.prompt?.kind).toBe('priority');
    await seat.session.respond({ type: 'boolean', value: false });
    expect(rpc).toHaveBeenCalledWith('alice', 'sendPlayerBoolean', expect.arrayContaining(['sandbox-game', '', false]));
    await seat.session.respond({ type: 'action', action: 'PASS_PRIORITY_UNTIL_NEXT_TURN' });
    expect(rpc).toHaveBeenLastCalledWith('alice', 'sendPlayerAction', expect.arrayContaining(['PASS_PRIORITY_UNTIL_NEXT_TURN', 'sandbox-game']));
    await seat.session.resync();
    expect(rpc).toHaveBeenLastCalledWith('alice', 'gameRefresh', expect.arrayContaining(['sandbox-game']));
    seat.stop();
  });

  test('a seat without a known player id learns it from its own view', () => {
    const { transport: link } = transport();
    const seat = new ExploreSeatSession({ seatKey: 'alice', playerId: null, name: 'Alice' }, 'sandbox-game', link);
    seat.feed({ events: [{ seq: 1, method: 'GAME_INIT', data: { ...view, myPlayerId: 'p-alice' } }], next: 1 });
    expect(seat.playerId).toBe('p-alice');
    seat.stop();
  });

  test('conceding is refused: a sandbox is left, never conceded', async () => {
    const { rpc, transport: link } = transport();
    const seat = new ExploreSeatSession({ seatKey: 'bob', playerId: 'p-bob', name: 'Bob' }, 'sandbox-game', link);
    seat.feed({ events: [{ seq: 1, method: 'GAME_INIT', data: view }], next: 1 });
    await expect(seat.session.respond({ type: 'action', action: 'CONCEDE' })).rejects.toThrow(/cannot concede/);
    expect(rpc).not.toHaveBeenCalled();
    seat.stop();
  });

  test('long polling resumes after the last page\'s next and patches rebuild the full view', async () => {
    const patched = { seq: 4, method: 'GAME_UPDATE', data: null, state: { seq: 2, base: 1, patch: { turn: [4] } } };
    const { events, transport: link } = transport({
      alice: [
        { events: [{ seq: 3, method: 'GAME_UPDATE', data: view, state: { seq: 1 } }], next: 3 },
        { events: [patched], next: 4 },
      ],
    });
    const [seat] = exploreSeats({ sessionId: 's1', gameId: 'sandbox-game', seats: [{ seatKey: 'alice', playerId: 'p-alice', name: 'Alice' }] }, link);
    void seat.start(10);
    await vi.waitFor(() => expect(events).toHaveBeenCalledTimes(3));
    expect(events.mock.calls.map((call) => call[1])).toEqual([null, 3, 4]);
    expect(seat.session.getState().view?.turn).toBe(4);
    seat.stop();
  });

  test('the stage follows the seat with an open prompt, else the one holding priority', () => {
    const { transport: link } = transport();
    const seats = exploreSeats({ sessionId: 's1', gameId: 'g', seats: [
      { seatKey: 'alice', playerId: 'p-alice', name: 'Alice' }, { seatKey: 'bob', playerId: 'p-bob', name: 'Bob' },
    ] }, link);
    seats.forEach((seat) => seat.feed({ events: [{ seq: 1, method: 'GAME_INIT', objectId: 'g', data: view }], next: 1 }));
    expect(seatToFollow(seats, 'alice')).toBe('bob');
    seats[0].feed({ events: [{ seq: 2, method: 'GAME_SELECT', objectId: 'g', data: { message: 'Play', gameView: view } }], next: 2 });
    expect(seatToFollow(seats, 'bob')).toBe('alice');
    seats.forEach((seat) => seat.stop());
  });

  test('an /explore link needs a cursor and a game or a fork', () => {
    expect(readExploreStart(new URLSearchParams('gameId=g1&cursor=12&analysisId=a'))).toEqual({ gameId: 'g1', cursor: 12, analysisId: 'a' });
    expect(readExploreStart(new URLSearchParams('forkId=f1&gameId=g1&cursor=0'))).toEqual({ forkId: 'f1', cursor: 0, analysisId: undefined });
    expect(readExploreStart(new URLSearchParams('gameId=g1'))).toBeNull();
    expect(readExploreStart(new URLSearchParams('cursor=3'))).toBeNull();
  });
});
