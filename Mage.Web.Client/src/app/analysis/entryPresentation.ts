import { formatDate, useT, type Translate } from '../i18n';
import { replayName } from '../replay/decisionPresentation';
import type { ReviewAction, ReviewAnnotation, ReviewMoment } from '../replay/reviewData';
import { formatWhen, type Analysis, type AnalysisEntry, type AnalysisFork, type AnalysisGame } from './analysisApi';

/** An analysis entry as the replay review's decision (title, targets). */
export function entryAction(entry: AnalysisEntry): ReviewAction {
  const card = entry.actionCard;
  const cardRef = typeof card === 'string' ? { name: card } : card ?? undefined;
  return { kind: entry.actionKind ?? 'select', text: entry.actionText ?? '', ...(cardRef ? { card: cardRef.name, cardRef } : {}) };
}

export function entryMoment(entry: AnalysisEntry, actor?: string): ReviewMoment {
  return {
    cursor: entry.cursor, frameCursor: entry.frameCursor ?? entry.cursor, turn: entry.turn ?? undefined,
    actual: entryAction(entry), text: entry.actionText ?? undefined, category: entry.category ?? undefined,
    seatId: entry.seatKey, actor, decisionActor: actor,
  };
}

/** An analysis entry in the shape the replay review's evaluation panel reads. */
export function entryAnnotation(entry: AnalysisEntry): ReviewAnnotation {
  return {
    cursor: entry.cursor, frameCursor: entry.frameCursor ?? entry.cursor, seatId: entry.seatKey,
    category: entry.category ?? 'unrated', actual: entryAction(entry), confidence: entry.confidence ?? 'medium',
    rationale: entry.rationale ?? undefined, benefit: entry.benefit ?? undefined, risk: entry.risk ?? undefined,
    alternatives: entry.alternatives ?? [], opponentResponses: entry.opponentResponses ?? [], sources: entry.sources ?? [],
    retrospective: entry.retrospective ?? undefined,
  };
}

const statuses = ['waiting', 'replaying', 'live', 'paused', 'ended', 'stopped', 'diverged', 'failed'] as const;
export function knownStatus(status: string): typeof statuses[number] | 'unknown' {
  return (statuses as readonly string[]).includes(status) ? status as typeof statuses[number] : 'unknown';
}

export function pilotLabel(t: Translate, pilot: AnalysisFork['seats'][number]['pilot']) {
  const kind = t(pilot.kind === 'human' ? 'analysis.pilotHuman' : 'analysis.pilotAgent');
  return [kind, pilot.name, pilot.model].filter(Boolean).join(' · ');
}

export function seatName(analysis: Pick<Analysis, 'match'> | undefined, seatKey: string | null | undefined): string {
  if (!seatKey) return '';
  return analysis?.match.players.find((player) => player.seatKey === seatKey)?.name ?? seatKey;
}

/** The clean replay of a game: the tournament table's replay, or the player's own replay. */
export function cleanReplayPath(analysis: Analysis, game: Pick<AnalysisGame, 'gameId' | 'gameNumber'>): string {
  const cup = analysis.match.tournament;
  return cup
    ? `/tournaments/${encodeURIComponent(cup.id)}/pairings/${encodeURIComponent(cup.pairingId)}/replay?game=${game.gameNumber}`
    : `/replay/${encodeURIComponent(game.gameId)}`;
}

export function useWhen() {
  return (value: string | number | null | undefined) => {
    const date = formatWhen(value);
    return date ? formatDate(date, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  };
}

export function useSeatLabel(analysis: Analysis | undefined) {
  const t = useT();
  return (seatKey: string | null | undefined) => {
    const name = seatName(analysis, seatKey);
    return name ? replayName(name, t) : '';
  };
}
