import { useQueries } from '@tanstack/react-query';
import { ArrowLeft, Clapperboard, Compass, GitBranch, StepBack, StepForward } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useStore } from 'zustand';
import { GameSession } from '../../core/game/gameSession';
import { EventBus } from '../../core/rpc/EventBus';
import { frameIndexAt, logsAt } from '../../core/replay/timeline';
import { createApi } from '../../protocol/generated/api';
import type { CardView } from '../../protocol/generated/views';
import { useT } from '../i18n';
import { ignoreMatchKey, matchKeysBlocked } from '../match/keyboard';
import { MatchErrorBoundary } from '../match/MatchErrorBoundary';
import { MatchStage } from '../match/MatchStage';
import { useMatchUi } from '../match/matchUi';
import { ReplayDecisionMarkers } from '../replay/ReplayDecision';
import { ReviewDetail, ReviewSwitch } from '../replay/ReplayReviewPanel';
import type { ReviewMoment } from '../replay/reviewData';
import { SeatKnowledge } from '../spectator/SeatKnowledge';
import { IconButton } from '../ui/Button';
import { LineExplanationMarkdown } from '../ui/LineExplanationMarkdown';
import { PublicBroadcast } from '../ui/usePlayerIdentity';
import { GameTabs, LoadState } from './AnalysisCommon';
import { analysisTimeline, forkMovesOf, playerIdOfSeat, revealedProjection } from './analysisFrames';
import {
  analysisClient, analysisKeys, analysisRoutes, FRAME_PAGE, useAnalysis, useAnalysisFrames, useStaffViewer,
  type Analysis, type AnalysisFork, type AnalysisFrame, type AnalysisGame, type AnalysisLine,
} from './analysisApi';
import { cleanReplayPath, entryAnnotation, entryMoment, knownStatus, pilotLabel, useSeatLabel } from './entryPresentation';
import { buildMoveTree, moveAt, navigate as treeNavigate, type ForkMove, type TreeDirection, type TreeMove } from './moveTree';
import { MoveTree } from './MoveTreeView';
import styles from './AnalysisGame.module.css';

const offlineApi = createApi({ async call() { throw new Error('An analysis board cannot send game commands'); } });
const noEvents = { onEvent: () => () => undefined, onSessionStart: () => () => undefined, onStatus: () => () => undefined };

/** Every frame of a fork in one go (forks are opened one by one, on demand). */
async function allFrames(analysisId: string, line: AnalysisLine, signal: AbortSignal): Promise<AnalysisFrame[]> {
  const frames: AnalysisFrame[] = [];
  for (;;) {
    const page = await analysisClient.frames(analysisId, line, frames.length, FRAME_PAGE, signal);
    frames.push(...page.events);
    if (!page.events.length || frames.length >= page.total) return frames;
  }
}

/** The fork and every fork above it, outermost first. */
function forkChain(forks: readonly AnalysisFork[], forkId: string | null | undefined): string[] {
  const chain: string[] = [];
  let current = forks.find((fork) => fork.id === forkId);
  while (current && !chain.includes(current.id)) {
    chain.unshift(current.id);
    const parent = current.sourceForkId ?? current.parentForkId;
    current = parent ? forks.find((fork) => fork.id === parent) : undefined;
  }
  return chain;
}

/** /analyses/:analysisId/games/:gameId: the analysis replay of one game (?cursor=, ?fork=). */
export function AnalysisGameScreen() {
  const { analysisId = '', gameId = '' } = useParams();
  const query = useAnalysis(analysisId);
  const t = useT();
  const game = query.data?.games.find((item) => item.gameId === gameId);
  if (!query.data || !game) {
    return <main className={styles.missing}>
      <Link to={analysisRoutes.overview(analysisId)}><ArrowLeft size={17} aria-hidden="true" />{t('analysis.overview')}</Link>
      {query.data ? <p role="alert">{t('analysis.missingGame')}</p> : <LoadState pending={query.isPending} error={query.error} />}
    </main>;
  }
  return <GameAnalysis key={`${analysisId}:${gameId}`} analysis={query.data} game={game} />;
}

function GameAnalysis({ analysis, game }: { analysis: Analysis; game: AnalysisGame }) {
  const t = useT();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const staff = useStaffViewer();
  const seatLabel = useSeatLabel(analysis);
  const [initial] = useState(() => {
    const cursor = search.get('cursor');
    return { cursor: cursor && /^\d+$/.test(cursor) ? Number(cursor) : undefined, fork: search.get('fork') ?? undefined };
  });
  const [openForks, setOpenForks] = useState<string[]>(() => forkChain(analysis.forks, initial.fork));
  const [selectedKey, setSelectedKey] = useState<string>();
  const [scrub, setScrub] = useState<number | null>(null);
  const [reveal, setReveal] = useState(true);

  const main = useAnalysisFrames(analysis.id, { kind: 'game', id: game.gameId });
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isError: mainFailed } = main;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !mainFailed) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, mainFailed]);
  const mainFrames = useMemo(() => (main.data?.pages ?? []).flatMap((page) => page.events), [main.data]);
  const forkQueries = useQueries({
    queries: openForks.map((forkId) => ({
      queryKey: analysisKeys.frames(analysis.id, { kind: 'fork', id: forkId }),
      queryFn: ({ signal }: { signal: AbortSignal }) => allFrames(analysis.id, { kind: 'fork', id: forkId }, signal),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const forkFrames = useMemo(() => new Map(openForks.flatMap((forkId, index) => {
    const data = forkQueries[index]?.data;
    return data ? [[forkId, data] as const] : [];
  })), [openForks, forkQueries]);
  const forkMoves = useMemo(() => new Map<string, ForkMove[]>([...forkFrames].map(([forkId, frames]) => [forkId, forkMovesOf(frames)])), [forkFrames]);
  const tree = useMemo(() => buildMoveTree(game.gameId, game.entries, analysis.forks, forkMoves), [game, analysis.forks, forkMoves]);

  const urlLine = initial.fork ? tree.forks.get(initial.fork) : tree.main;
  const selected = (selectedKey ? tree.byKey.get(selectedKey) : undefined) ?? moveAt(tree, urlLine, initial.cursor);
  const activeLine: AnalysisLine = selected?.line ?? { kind: 'game', id: game.gameId };
  const activeFork = activeLine.kind === 'fork' ? analysis.forks.find((fork) => fork.id === activeLine.id) : undefined;
  const frames = activeLine.kind === 'fork' ? forkFrames.get(activeLine.id) : mainFrames;
  const loadingFrames = activeLine.kind === 'fork'
    ? !!forkQueries[openForks.indexOf(activeLine.id)]?.isPending : main.isPending || hasNextPage;
  const framesFailed = activeLine.kind === 'fork' ? !!forkQueries[openForks.indexOf(activeLine.id)]?.isError : mainFailed;
  const timeline = useMemo(() => analysisTimeline(frames ?? []), [frames]);
  const last = Math.max(0, timeline.timeline.frames.length - 1);
  const index = scrub ?? (selected ? frameIndexAt(timeline.timeline, selected.frameCursor) : 0);
  const frame = timeline.timeline.frames[Math.min(index, last)];

  function select(move: TreeMove | undefined) {
    if (!move) return;
    setSelectedKey(move.key);
    setScrub(null);
    if (move.line.kind === 'fork') {
      const chain = forkChain(analysis.forks, move.line.id);
      setOpenForks((current) => chain.every((id) => current.includes(id)) ? current : [...new Set([...current, ...chain])]);
    }
    setSearch(() => {
      const query = new URLSearchParams();
      if (move.line.kind === 'fork') query.set('fork', move.line.id);
      if (!move.forkStart) query.set('cursor', String(move.cursor));
      return query;
    }, { replace: true });
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const directions: Record<string, TreeDirection> = { ArrowLeft: 'previous', ArrowRight: 'next', ArrowUp: 'up', ArrowDown: 'down' };
    const direction = directions[event.key];
    if (!direction || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || ignoreMatchKey(event) || matchKeysBlocked()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="tab"]')) return;
    const next = treeNavigate(tree, selected, direction);
    event.preventDefault();
    if (next) select(next);
  });
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const perspectiveSeat = selected?.seatKey ?? analysis.match.players[0]?.seatKey;
  const perspective = playerIdOfSeat(frame?.view, perspectiveSeat, analysis.match.players.find((p) => p.seatKey === perspectiveSeat)?.name)
    ?? frame?.view.players?.[0]?.playerId ?? null;
  const projection = useMemo(() => frame ? revealedProjection(frame.view, perspective, timeline.extras.get(frame.cursor), reveal) : null,
    [frame, perspective, timeline.extras, reveal]);
  const replayLog = useMemo(() => logsAt(timeline.timeline, Math.min(index, last)), [timeline.timeline, index, last]);

  const moments = useMemo(() => activeLine.kind === 'game'
    ? tree.main.moves.flatMap((move): ReviewMoment[] => move.entry && move.category && !move.trivial ? [entryMoment(move.entry, seatLabel(move.seatKey))] : [])
    : [], [activeLine.kind, tree.main.moves, seatLabel]);
  const activeTreeLine = activeLine.kind === 'fork' ? tree.forks.get(activeLine.id) : tree.main;
  const branches = (activeTreeLine?.items ?? []).flatMap((item) => item.kind === 'variation' ? [item.line] : []);
  const lineMoves = activeTreeLine?.moves ?? [];
  const position = selected ? lineMoves.indexOf(selected) : -1;
  const exploreCursor = scrub !== null || !selected || selected.forkStart ? frame?.cursor ?? 0 : selected.cursor;
  const exploreStart = activeLine.kind === 'fork'
    ? { forkId: activeLine.id, cursor: exploreCursor, analysisId: analysis.id }
    : { gameId: game.gameId, cursor: exploreCursor, analysisId: analysis.id };
  const knowledge = reveal ? projection?.knowledge : undefined;
  const players = (frame?.view.players ?? []).flatMap((player) => player.playerId ? [{ playerId: player.playerId, name: seatLabel(player.name) || (player.name ?? '') }] : []);
  const leave = () => navigate(analysisRoutes.overview(analysis.id));

  return (
    <PublicBroadcast.Provider value>
      <div className={styles.screen}>
        <header className={styles.header}>
          <Link className={styles.back} to={analysisRoutes.overview(analysis.id)}><ArrowLeft size={17} aria-hidden="true" />{t('analysis.overview')}</Link>
          <h1>{analysis.title || t('analysis.untitled')}</h1>
          <GameTabs analysis={analysis} />
          <div className={styles.tools}>
            <ReviewSwitch label={t('analysis.reveal')} checked={reveal} onCheckedChange={setReveal} />
            {knowledge && <SeatKnowledge players={players} knowledge={knowledge} />}
            <Link className={styles.toolLink} to={cleanReplayPath(analysis, game)}><Clapperboard size={15} aria-hidden="true" />{t('analysis.cleanReplay')}</Link>
            {staff && <Link className={styles.toolLink} to={analysisRoutes.explore(exploreStart)}><Compass size={15} aria-hidden="true" />{t('analysis.exploreHere')}</Link>}
          </div>
        </header>
        <div className={styles.table}>
          <div className={styles.board}>
            {frame && projection ? (
              <MatchErrorBoundary gameId={game.gameId} backLabel={t('analysis.overview')} onBack={leave}>
                <AnalysisBoard key={`${activeLine.kind}:${activeLine.id}`} gameId={game.gameId} view={projection.view} perspective={perspective}
                  hands={projection.hands} replayLog={replayLog} onLeave={leave} />
              </MatchErrorBoundary>
            ) : <p className={styles.status} role={framesFailed ? 'alert' : 'status'}>
              {t(framesFailed ? 'analysis.framesError' : loadingFrames ? 'analysis.loadingBoard' : 'analysis.noFrames')}
            </p>}
          </div>
          <div className={styles.transport} role="toolbar" aria-label={t('analysis.controls')}>
            <IconButton label={t('analysis.previousMove')} icon={<StepBack size={18} />} aria-keyshortcuts="ArrowLeft"
              disabled={!treeNavigate(tree, selected, 'previous')} onClick={() => select(treeNavigate(tree, selected, 'previous'))} />
            <IconButton label={t('analysis.nextMove')} icon={<StepForward size={18} />} aria-keyshortcuts="ArrowRight"
              disabled={!treeNavigate(tree, selected, 'next')} onClick={() => select(treeNavigate(tree, selected, 'next'))} />
            <span className={styles.where}>
              {activeFork ? t('analysis.inFork', { title: activeFork.title || t('analysis.untitledFork') }) : t('analysis.gameTab', { number: game.gameNumber })}
              {frame?.view.turn !== undefined && ` · ${t('analysis.turnShort', { turn: frame.view.turn })}`}
              {position >= 0 && ` · ${t('analysis.movePosition', { position: position + 1, count: lineMoves.length })}`}
            </span>
            <div className={styles.timeline}>
              <input className={styles.scrub} type="range" min={0} max={last} value={Math.min(index, last)} disabled={!frame}
                aria-label={t('analysis.position')} aria-valuetext={t('analysis.positionValue', { position: Math.min(index, last) + 1, count: last + 1 })}
                onChange={(event) => setScrub(Number(event.target.value))} />
              {activeLine.kind === 'game' && <ReplayDecisionMarkers moments={moments} timeline={timeline.timeline} current={selected?.cursor}
                onMoment={(moment) => select(tree.main.moves.find((move) => move.cursor === moment.cursor && move.seatKey === moment.seatId))} />}
              <div className={styles.branches} role="group" aria-label={t('analysis.branchMarkers')} data-empty={branches.length === 0 || undefined}>
                {branches.map((branch) => {
                  const fork = branch.fork!;
                  const at = frameIndexAt(timeline.timeline, fork.sourceCursor);
                  const style = { '--branch-position': `${(at / Math.max(last, 1)) * 100}%` } as CSSProperties;
                  return <button key={fork.id} type="button" className={styles.branch} style={style}
                    aria-label={t('analysis.branchMarker', { title: fork.title || t('analysis.untitledFork') })}
                    title={fork.title} aria-current={selected?.line.id === fork.id ? 'step' : undefined} onClick={() => select(branch.moves[0])}>
                    <GitBranch size={13} aria-hidden="true" />
                  </button>;
                })}
              </div>
            </div>
          </div>
        </div>
        <aside className={styles.aside} aria-label={t('analysis.panel')}>
          <section className={styles.treeZone} aria-labelledby="analysis-tree">
            <h2 id="analysis-tree">{t('analysis.moveTree')}</h2>
            <p className={styles.hint}>{t('analysis.keyboardHint')}</p>
            <MoveTree tree={tree} selected={selected} onSelect={select} seatLabel={(seatKey) => seatLabel(seatKey)} />
          </section>
          <section className={styles.detailZone} aria-label={t('analysis.evaluation')}>
            <SelectedDetail analysis={analysis} game={game} move={selected} reveal={reveal} seatLabel={seatLabel} />
          </section>
        </aside>
      </div>
    </PublicBroadcast.Provider>
  );
}

function AnalysisBoard({ gameId, view, perspective, hands, replayLog, onLeave }: {
  gameId: string;
  view: NonNullable<ReturnType<typeof revealedProjection>['view']>;
  perspective: string | null;
  hands?: Record<string, Record<string, CardView>>;
  replayLog: ReturnType<typeof logsAt>;
  onLeave: () => void;
}) {
  const session = useMemo(() => new GameSession(offlineApi, new EventBus(noEvents), { gameId, playerId: null, mode: 'replay' }), [gameId]);
  useEffect(() => () => session.dispose(), [session]);
  const state = useStore(session.store);
  useLayoutEffect(() => {
    session.showFrame(view, perspective);
    useMatchUi.setState({ zoom: null, detail: null, viewer: null });
  }, [session, view, perspective]);
  return <MatchStage session={session} state={state} replayHands={hands} reviewLayout replayLog={replayLog} onLeave={onLeave} />;
}

function SelectedDetail({ analysis, game, move, reveal, seatLabel }: {
  analysis: Analysis; game: AnalysisGame; move?: TreeMove; reveal: boolean; seatLabel: (seatKey: string | null | undefined) => string;
}) {
  const t = useT();
  if (move?.entry) {
    const entry = move.entry;
    return <>
      {entry.assessment && <p className={styles.assessment} data-assessment={entry.assessment}>
        {t('analysis.assessmentLabel')} <strong>{t(`analysis.assessment.${knownAssessment(entry.assessment)}`)}</strong>
        {entry.trivial && <span className={styles.trivialTag}>{t('analysis.trivial')}</span>}
      </p>}
      <ReviewDetail annotation={entryAnnotation(entry)} decision={entryMoment(entry, seatLabel(entry.seatKey))} context={null} cards={[]} showRetrospective={reveal} />
    </>;
  }
  if (move?.forkStart) return <ForkDetail analysis={analysis} fork={move.forkStart} seatLabel={seatLabel} />;
  if (move?.text) {
    const fork = analysis.forks.find((item) => item.id === move.line.id);
    return <article className={styles.detail}>
      <p className={styles.kicker}>{fork?.title || t('analysis.untitledFork')}</p>
      <h3>{move.text}</h3>
      <p className={styles.muted}>{t('analysis.forkPlay')}</p>
    </article>;
  }
  return <article className={styles.detail}>
    <h3>{t('analysis.gameTab', { number: game.gameNumber })}</h3>
    {game.summary ? <LineExplanationMarkdown text={game.summary} /> : <p className={styles.muted}>{t('analysis.selectMove')}</p>}
    {game.turningPoint && <p><strong>{t('analysis.turningPoint')}</strong> {game.turningPoint.text}</p>}
  </article>;
}

const knownAssessments = ['exceptional', 'optimal', 'sound', 'acceptable', 'small_loss', 'decisive_loss', 'equivalent', 'insufficient', 'trivial'] as const;
function knownAssessment(value: string): typeof knownAssessments[number] | 'unknown' {
  return (knownAssessments as readonly string[]).includes(value) ? value as typeof knownAssessments[number] : 'unknown';
}

function ForkDetail({ analysis, fork, seatLabel }: { analysis: Analysis; fork: AnalysisFork; seatLabel: (seatKey: string | null | undefined) => string }) {
  const t = useT();
  const parent = fork.sourceForkId ? analysis.forks.find((item) => item.id === fork.sourceForkId) : undefined;
  return <article className={styles.detail}>
    <p className={styles.kicker}>{t('analysis.fork')} · {t(`analysis.forkStatus.${knownStatus(fork.status)}`)}</p>
    <h3>{fork.title || t('analysis.untitledFork')}</h3>
    <p className={styles.muted}>{parent ? t('analysis.forkOfFork', { title: parent.title, cursor: fork.sourceCursor })
      : t('analysis.forkFromCursor', { cursor: fork.sourceCursor })}</p>
    <ul className={styles.pilots}>
      {fork.seats.map((seat) => <li key={seat.seatKey}><strong>{seatLabel(seat.seatKey) || seat.name}</strong> · {pilotLabel(t, seat.pilot)}</li>)}
    </ul>
    {fork.hypothesis && <section><h4>{t('analysis.hypothesis')}</h4><LineExplanationMarkdown text={fork.hypothesis} /></section>}
    {fork.result && <section><h4>{t('analysis.result')}</h4>
      <p>{fork.result.winnerSeatKey ? t('analysis.gameWon', { name: seatLabel(fork.result.winnerSeatKey) }) : null}</p>
      {fork.result.summary && <LineExplanationMarkdown text={fork.result.summary} />}
    </section>}
    {fork.conclusion && <section><h4>{t('analysis.conclusion')}</h4><LineExplanationMarkdown text={fork.conclusion} /></section>}
  </article>;
}
