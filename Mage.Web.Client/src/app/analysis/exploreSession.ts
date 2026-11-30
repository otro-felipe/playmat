import { GameSession } from '../../core/game/gameSession';
import { EventBus } from '../../core/rpc/EventBus';
import type { ServerEvent } from '../../core/rpc/RpcClient';
import { GameStateCache, readStateHeader } from '../../core/rpc/statePatch';
import { createApi, type RpcCaller } from '../../protocol/generated/api';
import type { CallbackMethodName, CallbackPayloads } from '../../protocol/generated/protocol';
import { analysisClient, type ExploreEvents, type ExploreSeat, type ExploreSession, type ExploreStart } from './analysisApi';

/**
 * Explorar: each seat of a server sandbox is driven over HTTP. The seat's events are long-polled and fed into an
 * EventBus exactly as the WebSocket would deliver them, and the game methods a GameSession calls are sent to the
 * seat's rpc endpoint, so the ordinary live game UI plays both seats.
 */

/** the web RPC game methods a seat may use (concede is not one: a sandbox is simply left) */
export const SEAT_METHODS = new Set(['sendPlayerUUID', 'sendPlayerBoolean', 'sendPlayerString', 'sendPlayerInteger',
  'sendPlayerManaType', 'sendPlayerAction', 'gameJoin', 'gameRefresh']);
/** the sandbox refreshes a seat's state with one method, whichever refresh the live client would ask for */
const SEAT_ALIASES: Record<string, string> = { gameResync: 'gameRefresh', gameStateResync: 'gameRefresh' };

export interface ExploreTransport {
  events(seatKey: string, after: number | null, waitMs: number, signal: AbortSignal): Promise<ExploreEvents>;
  rpc(seatKey: string, method: string, params: unknown[]): Promise<{ result: unknown }>;
}

export function httpTransport(sessionId: string): ExploreTransport {
  return {
    events: (seatKey, after, waitMs, signal) => analysisClient.exploreEvents(sessionId, seatKey, after, waitMs, signal),
    rpc: (seatKey, method, params) => analysisClient.exploreRpc(sessionId, seatKey, method, params),
  };
}

type Listener<T> = (value: T) => void;

/** An EventBus source fed by hand. */
class FeedSource {
  private readonly events = new Set<Listener<ServerEvent>>();
  onEvent(listener: Listener<ServerEvent>) { this.events.add(listener); return () => { this.events.delete(listener); }; }
  onSessionStart() { return () => undefined; }
  onStatus() { return () => undefined; }
  emit(event: ServerEvent) { this.events.forEach((listener) => listener(event)); }
}

export const POLL_WAIT_MS = 25_000;
const RETRY_MS = 1500;

export class ExploreSeatSession {
  readonly bus: EventBus;
  readonly session: GameSession;
  private readonly source = new FeedSource();
  private readonly states: GameStateCache;
  private readonly controller = new AbortController();
  private after: number | null = null;
  private running = false;

  constructor(
    readonly seat: ExploreSeat,
    readonly gameId: string,
    private readonly transport: ExploreTransport,
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {
    this.bus = new EventBus(this.source);
    const caller: RpcCaller = {
      call: async (requested, ...params) => {
        const method = SEAT_ALIASES[requested] ?? requested;
        if (!SEAT_METHODS.has(method)) throw new Error(`Explorar cannot send ${requested}`);
        if (method === 'sendPlayerAction' && params[0] === 'CONCEDE') throw new Error('Explorar cannot concede');
        const { result } = await this.transport.rpc(seat.seatKey, method, params);
        return result as never;
      },
    };
    this.states = new GameStateCache((game) => caller.call('gameStateResync', game, '').then(Boolean).catch(() => false));
    // a seat's engine id may be unknown up front: the game's own view then says which player it is
    this.session = new GameSession(createApi(caller), this.bus, { gameId, playerId: seat.playerId ?? null, mode: 'play' });
  }

  /** the seat's engine player id, from the sandbox or the seat's own view */
  get playerId(): string | null {
    const state = this.session.getState();
    return this.seat.playerId ?? state.playerId ?? state.view?.myPlayerId ?? null;
  }

  /** Feeds one page of the seat's events into its bus, in the shape the WebSocket would deliver. */
  feed(page: ExploreEvents): void {
    for (const event of page.events) {
      const objectId = event.objectId === undefined ? this.gameId : event.objectId;
      const received = this.states.receive(event.method, objectId, event.data ?? null, readStateHeader(event.state));
      if (received) {
        this.bus.dispatch({
          method: event.method as CallbackMethodName,
          objectId,
          messageId: event.messageId ?? event.seq,
          data: (received.data ?? null) as CallbackPayloads[CallbackMethodName],
        });
      }
      this.after = Math.max(this.after ?? -Infinity, event.seq);
    }
    if (typeof page.next === 'number') this.after = page.next;
  }

  /** Long-polls the seat's events until stopped. */
  start(waitMs = POLL_WAIT_MS): Promise<void> {
    if (this.running) return Promise.resolve();
    this.running = true;
    const signal = this.controller.signal;
    return (async () => {
      while (!signal.aborted) {
        try {
          this.feed(await this.transport.events(this.seat.seatKey, this.after, waitMs, signal));
        } catch (error) {
          if (signal.aborted) return;
          this.onError(error);
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
  }

  stop(): void {
    this.controller.abort();
    this.session.dispose();
    this.bus.dispose();
  }
}

/** Both seats of a sandbox. */
export function exploreSeats(started: ExploreSession, transport: ExploreTransport, onError?: (error: unknown) => void) {
  return started.seats.map((seat) => new ExploreSeatSession(seat, started.gameId, transport, onError));
}

/** The seat whose decision the game waits on: an open prompt first, else the seat holding priority. */
export function seatToFollow(seats: readonly ExploreSeatSession[], current: string | null): string | null {
  const prompted = seats.filter((seat) => seat.session.getState().prompt);
  if (prompted.some((seat) => seat.seat.seatKey === current)) return current;
  if (prompted[0]) return prompted[0].seat.seatKey;
  const view = seats.map((seat) => seat.session.getState().view).find(Boolean);
  const deciding = view?.players?.find((player) => player.hasPriority || player.timerActive)?.playerId;
  return seats.find((seat) => seat.playerId === deciding)?.seat.seatKey ?? current ?? seats[0]?.seat.seatKey ?? null;
}

/** The start position of an /explore link (?gameId or ?forkId, ?cursor, optional ?analysisId). */
export function readExploreStart(search: URLSearchParams): ExploreStart | null {
  const cursor = search.get('cursor');
  const gameId = search.get('gameId') ?? undefined;
  const forkId = search.get('forkId') ?? undefined;
  if (!cursor || !/^\d+$/.test(cursor) || (!gameId && !forkId)) return null;
  return { ...(forkId ? { forkId } : { gameId }), cursor: Number(cursor), analysisId: search.get('analysisId') ?? undefined };
}
