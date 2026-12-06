import { GameSession } from '../../core/game/gameSession';
import { PROMPT_EVENTS, type PromptEventName } from '../../core/game/prompt';
import { EventBus } from '../../core/rpc/EventBus';
import type { ServerEvent } from '../../core/rpc/RpcClient';
import { createApi, type RpcCaller } from '../../protocol/generated/api';
import type { CallbackMethodName, CallbackPayloads } from '../../protocol/generated/protocol';
import type { CardView, GameView } from '../../protocol/generated/views';

/**
 * Play against a bot on the real board. The challenge engine renders each of the visitor's decisions as the prompt a
 * live game sends (`board`: the game host's `{method, data}`, with stable card ids). Here those prompts and the boards
 * between them are fed into an EventBus as the WebSocket would deliver them, and the game methods the board calls
 * (a clicked card, a tapped land, Done, a pass key) become the challenge's answers, so the ordinary match stage plays it.
 */

/** One of the board's answers, as the challenge's action route takes it */
export type BoardCall =
  | { type: 'uuid'; value: string | null }
  | { type: 'boolean'; value: boolean }
  | { type: 'integer'; value: number }
  | { type: 'string'; value: string }
  | { type: 'manaType'; value: string }
  | { type: 'action'; value: string };

export type BoardPrompt = { method: string; data: Record<string, unknown> };

/** The "pass until…" keys the challenge plays; the board's other settings actions have nothing to change there */
export const PASS_KEYS = new Set(['PASS_PRIORITY_UNTIL_TURN_END_STEP', 'PASS_PRIORITY_UNTIL_NEXT_TURN',
  'PASS_PRIORITY_UNTIL_MY_NEXT_TURN', 'PASS_PRIORITY_UNTIL_STACK_RESOLVED', 'PASS_PRIORITY_CANCEL_ALL_ACTIONS']);

type Listener<T> = (value: T) => void;

/** An EventBus source fed by hand. */
class FeedSource {
  private readonly events = new Set<Listener<ServerEvent>>();
  onEvent(listener: Listener<ServerEvent>) { this.events.add(listener); return () => { this.events.delete(listener); }; }
  onSessionStart() { return () => undefined; }
  onStatus() { return () => undefined; }
  emit(event: ServerEvent) { this.events.forEach((listener) => listener(event)); }
}

export interface ChallengeTableHandlers {
  /** sends one answer; resolves once the challenge took it (its reply is then fed in with `show` and `ask`) */
  answer(call: BoardCall): Promise<unknown>;
  /** the visitor conceded from the board's menu */
  concede(): void;
}

/** How long the board waits on an answer before offering to send it again: the bot's turn can take a while */
const REPLY_TIMEOUT_MS = 45_000;

export class ChallengeTable {
  readonly bus: EventBus;
  readonly session: GameSession;
  private readonly source = new FeedSource();
  private messageId = 0;
  /** the prompt last asked, for a board that asks again (a reload of its state) */
  private asked: { method: PromptEventName; data: Record<string, unknown> } | null = null;

  constructor(readonly gameId: string, handlers: ChallengeTableHandlers) {
    this.bus = new EventBus(this.source);
    const caller: RpcCaller = {
      call: async (method, ...params) => {
        // the generated api puts the session placeholder before each answer: (gameId, session, data, …)
        const args = params as unknown[];
        switch (method) {
          case 'sendPlayerUUID': return handlers.answer({ type: 'uuid', value: (args[2] as string | null | undefined) || null }) as never;
          case 'sendPlayerBoolean': return handlers.answer({ type: 'boolean', value: Boolean(args[2]) }) as never;
          case 'sendPlayerInteger': return handlers.answer({ type: 'integer', value: Number(args[2]) }) as never;
          case 'sendPlayerString': return handlers.answer({ type: 'string', value: String(args[2] ?? '') }) as never;
          // (gameId, playerId, session, manaType)
          case 'sendPlayerManaType': return handlers.answer({ type: 'manaType', value: String(args[3]) }) as never;
          case 'sendPlayerAction': {
            const action = String(args[0]);
            if (action === 'CONCEDE') handlers.concede();
            else if (PASS_KEYS.has(action) && this.asked) return handlers.answer({ type: 'action', value: action }) as never;
            // the board's settings (auto-payment, trigger order, auto answers) have nothing to change in a challenge
            return true as never;
          }
          case 'gameJoin': case 'gameResync': case 'gameStateResync':
            if (this.asked) this.emit(this.asked.method, this.asked.data);
            return true as never;
          default:
            return null as never;
        }
      },
    };
    this.session = new GameSession(createApi(caller), this.bus, { gameId, playerId: null, mode: 'play' },
      { replyTimeoutMs: REPLY_TIMEOUT_MS });
  }

  private emit(method: CallbackMethodName, data: unknown) {
    this.source.emit({ method, objectId: this.gameId, messageId: ++this.messageId, data: data as CallbackPayloads[CallbackMethodName] });
  }

  /** A board between the visitor's prompts (the bot's turn, played back) */
  show(view: GameView) {
    this.emit('GAME_UPDATE', view);
  }

  /** The visitor's decision, on the board */
  ask(board: BoardPrompt, view: GameView) {
    const method = (PROMPT_EVENTS as readonly string[]).includes(board.method) ? board.method as PromptEventName : 'GAME_SELECT';
    const data = { ...board.data, gameView: view };
    this.asked = { method, data };
    this.emit(method, data);
  }

  /** The game is over: the board shows the last position and takes no more answers */
  finish(message: string, view?: GameView) {
    this.asked = null;
    this.emit('GAME_OVER', { gameView: view, message });
  }

  dispose() {
    this.session.dispose();
    this.bus.dispose();
  }
}

function cardIn(view: GameView, id: string): CardView | undefined {
  const zones: (Record<string, CardView> | undefined)[] = [view.myHand as Record<string, CardView> | undefined,
    view.stack as Record<string, CardView> | undefined,
    ...(view.players ?? []).flatMap((player) => [player.battlefield as Record<string, CardView> | undefined,
      player.graveyard as Record<string, CardView> | undefined, player.exile as Record<string, CardView> | undefined])];
  for (const zone of zones) if (zone?.[id]) return zone[id];
  return undefined;
}

/** The visitor's answer in words, for the local replay: a card's name, a player, yes or no, an amount */
export function describeCall(call: BoardCall, view: GameView, names: { you: string; opponent: string; yes: string; no: string; done: string }) {
  switch (call.type) {
    case 'uuid': {
      if (!call.value) return names.done;
      const player = (view.players ?? []).find((candidate) => candidate.playerId === call.value);
      if (player) return player.playerId === view.myPlayerId ? names.you : names.opponent;
      const card = cardIn(view, call.value);
      return card?.name ? `[[${card.name}]]` : names.done;
    }
    case 'boolean': return call.value ? names.yes : names.no;
    case 'integer': case 'string': case 'manaType': return String(call.value);
    case 'action': return call.value.replace(/^PASS_PRIORITY_/, '').replace(/_/g, ' ').toLowerCase();
  }
}
