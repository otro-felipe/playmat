import { appendEvents, EMPTY_TIMELINE, frameIndexAt, type ReplayTimeline } from '../../core/replay/timeline';
import { stripMarkup } from '../../core/game/prompt';
import type { CardView, GameView } from '../../protocol/generated/views';
import type { KnownCards } from '../spectator/SeatKnowledge';
import type { AnalysisFrame } from './analysisApi';
import type { ForkMove } from './moveTree';

export interface FrameExtras {
  hands?: Record<string, Record<string, CardView>>;
  knowledge?: Record<string, KnownCards>;
}

export interface AnalysisTimeline {
  timeline: ReplayTimeline;
  /** hands and seat knowledge of each frame, by frame cursor */
  extras: Map<number, FrameExtras>;
  origin?: AnalysisFrame['origin'];
}

/** The analysis frames as a replay timeline, keeping every seat's hand and knowledge beside each snapshot. */
export function analysisTimeline(frames: readonly AnalysisFrame[]): AnalysisTimeline {
  const extras = new Map<number, FrameExtras>();
  let origin: AnalysisFrame['origin'];
  for (const frame of frames) {
    if (frame.origin && !origin) origin = frame.origin;
    if (frame.view && (frame.hands || frame.knowledge)) extras.set(frame.cursor, { hands: frame.hands, knowledge: frame.knowledge });
  }
  const timeline = appendEvents(EMPTY_TIMELINE, frames.map(({ cursor, t, view, log }) => ({ cursor, t, view, log })));
  return { timeline, extras, origin };
}

/** A fork's plays for the move tree: each log line, at the frame it belongs to. */
export function forkMovesOf(frames: readonly AnalysisFrame[]): ForkMove[] {
  const { timeline } = analysisTimeline(frames);
  return frames.flatMap((frame) => {
    const text = stripMarkup(frame.log?.message ?? '').trim();
    if (!text) return [];
    const index = frameIndexAt(timeline, frame.cursor);
    const shown = timeline.frames[index];
    return [{ cursor: frame.cursor, frameCursor: shown?.cursor ?? frame.cursor, text, turn: shown?.view.turn }];
  });
}

/**
 * The board to show: the public view, with every seat's hand and private knowledge only when revealed. The bottom
 * seat's hand becomes its own hand; the others go to the stage as replay hands.
 */
export function revealedProjection(view: GameView, perspective: string | null, extras: FrameExtras | undefined, reveal: boolean) {
  const shown: GameView = { ...view, myPlayerId: perspective ?? undefined };
  delete shown.myHand;
  delete shown.watchedHands;
  if (!reveal) return { view: shown, hands: undefined, knowledge: undefined };
  const hands = extras?.hands ?? {};
  const own = perspective ? hands[perspective] : undefined;
  return { view: own ? { ...shown, myHand: own } : shown, hands, knowledge: extras?.knowledge };
}

/** Seat keys are normalized engine names: the frame's player whose name matches. */
export function playerIdOfSeat(view: GameView | undefined, seatKey: string | undefined, seatName?: string): string | null {
  if (!view || !seatKey) return null;
  const normalize = (value: string | undefined) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const wanted = [normalize(seatKey), normalize(seatName)].filter(Boolean);
  return view.players?.find((player) => wanted.includes(normalize(player.name)))?.playerId ?? null;
}
