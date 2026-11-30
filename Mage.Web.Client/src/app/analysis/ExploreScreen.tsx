import { ArrowLeft, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useStore } from 'zustand';
import { useT } from '../i18n';
import { MatchErrorBoundary } from '../match/MatchErrorBoundary';
import { MatchStage } from '../match/MatchStage';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';
import { PublicBroadcast } from '../ui/usePlayerIdentity';
import './AnalysisCommon';
import { analysisClient, analysisRoutes, useStaffStatus, type ExploreSession, type ExploreStart } from './analysisApi';
import type { CardView } from '../../protocol/generated/views';
import { exploreSeats, httpTransport, readExploreStart, seatToFollow, type ExploreSeatSession } from './exploreSession';
import styles from './Explore.module.css';

type Sandbox = { state: 'starting' } | { state: 'failed'; message: string } | { state: 'ready'; session: ExploreSession; seats: ExploreSeatSession[] };

/** Ends a sandbox, even while the page unloads. */
function endSandbox(sessionId: string, keepalive = false) {
  void analysisClient.endExplore(sessionId, undefined, keepalive).catch(() => undefined);
}

/** Starts a sandbox at the position, one live session per seat; leaving (or restarting) discards it. */
function useSandbox(start: ExploreStart | null, attempt: number, enabled: boolean): Sandbox {
  const id = JSON.stringify([start, attempt]);
  const [result, setResult] = useState<{ id: string; sandbox: Sandbox } | null>(null);
  useEffect(() => {
    if (!start || !enabled) return;
    let cancelled = false;
    let started: { session: ExploreSession; seats: ExploreSeatSession[] } | null = null;
    const end = () => {
      if (!started) return;
      started.seats.forEach((seat) => seat.stop());
      endSandbox(started.session.sessionId, true);
      started = null;
    };
    analysisClient.startExplore(start).then((session) => {
      const seats = exploreSeats(session, httpTransport(session.sessionId));
      started = { session, seats };
      if (cancelled) { end(); return; }
      seats.forEach((seat) => void seat.start());
      setResult({ id, sandbox: { state: 'ready', session, seats } });
    }, (error: unknown) => {
      if (!cancelled) setResult({ id, sandbox: { state: 'failed', message: error instanceof Error ? error.message : String(error) } });
    });
    window.addEventListener('pagehide', end);
    return () => {
      cancelled = true;
      window.removeEventListener('pagehide', end);
      end();
    };
    // the id stands for the start position and the attempt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, enabled]);
  return result?.id === id ? result.sandbox : { state: 'starting' };
}

/** /explore?gameId|forkId&cursor[&analysisId]: staff play both seats from any position of a public replay. */
export function ExploreScreen() {
  const t = useT();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const start = useMemo(() => readExploreStart(search), [search]);
  const role = useStaffStatus();
  const staff = role === 'staff';
  const [attempt, setAttempt] = useState(0);
  const sandbox = useSandbox(start, attempt, staff);
  const back = () => {
    if (start?.analysisId && start.gameId) navigate(analysisRoutes.game(start.analysisId, start.gameId, { cursor: start.cursor }));
    else if (start?.analysisId) navigate(analysisRoutes.overview(start.analysisId));
    else if (window.history.length > 1) navigate(-1);
    else navigate('/');
  };
  const message = !start ? t('analysis.explore.badLink') : role === 'other' ? t('analysis.explore.staffOnly')
    : sandbox.state === 'failed' ? t('analysis.explore.failed', { reason: sandbox.message })
      : sandbox.state === 'starting' ? t('analysis.explore.starting') : null;
  return (
    <PublicBroadcast.Provider value>
      <div className={styles.screen}>
        <header className={styles.header}>
          <Button size="sm" variant="quiet" icon={<ArrowLeft size={16} />} onClick={back}>{t('analysis.explore.leave')}</Button>
          <h1>{t('analysis.explore.title')}</h1>
          <p className={styles.note}>{t('analysis.explore.note')}</p>
          {sandbox.state !== 'starting' && start && staff && (
            <Button size="sm" icon={<RotateCcw size={16} />} onClick={() => setAttempt((value) => value + 1)}>{t('analysis.explore.restart')}</Button>
          )}
        </header>
        {sandbox.state === 'ready' ? <SandboxTable key={sandbox.session.sessionId} seats={sandbox.seats} onLeave={back} />
          : <p className={styles.status} role={sandbox.state === 'failed' || !start || role === 'other' ? 'alert' : 'status'}>{message}</p>}
      </div>
    </PublicBroadcast.Provider>
  );
}

/** Re-renders whenever any seat's session changes. */
function useSeatsVersion(seats: readonly ExploreSeatSession[]) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const unsubscribers = seats.map((seat) => seat.session.store.subscribe(() => setVersion((value) => value + 1)));
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [seats]);
  return version;
}

export function SandboxTable({ seats, onLeave }: { seats: ExploreSeatSession[]; onLeave: () => void }) {
  const t = useT();
  const [follow, setFollow] = useState(true);
  const [chosen, setChosen] = useState<string | null>(seats[0]?.seat.seatKey ?? null);
  useSeatsVersion(seats);
  const followed = follow ? seatToFollow(seats, chosen) : chosen;
  const current = seats.find((seat) => seat.seat.seatKey === followed) ?? seats[0];
  // every other seat's hand, from its own session: the staff user sees what both players see
  const hands = Object.fromEntries(seats.flatMap((seat) => {
    const hand = seat.session.getState().view?.myHand;
    const playerId = seat.playerId;
    return seat !== current && hand && playerId ? [[playerId, hand]] : [];
  }));
  if (!current) return null;
  return <div className={styles.table}>
    <div className={styles.seats} role="group" aria-label={t('analysis.explore.seats')}>
      {seats.map((seat) => {
        const waiting = !!seat.session.getState().prompt;
        return <Button key={seat.seat.seatKey} size="sm" variant={seat === current ? 'print' : 'quiet'} aria-pressed={seat === current}
          onClick={() => { setChosen(seat.seat.seatKey); setFollow(false); }}>
          {seat.seat.name}{waiting ? ` · ${t('analysis.explore.toAct')}` : ''}
        </Button>;
      })}
      <Switch label={t('analysis.explore.follow')} checked={follow} onCheckedChange={(value) => { setFollow(value); if (!value) setChosen(current.seat.seatKey); }} />
    </div>
    <div className={styles.board}>
      <MatchErrorBoundary gameId={current.gameId} backLabel={t('analysis.explore.leave')} onBack={onLeave}>
        <SeatStage seat={current} hands={hands} onLeave={onLeave} />
      </MatchErrorBoundary>
    </div>
  </div>;
}

function SeatStage({ seat, hands, onLeave }: { seat: ExploreSeatSession; hands: Record<string, Record<string, CardView>>; onLeave: () => void }) {
  const t = useT();
  const state = useStore(seat.session.store);
  if (!state.view) return <p className={styles.status} role="status">{t('analysis.explore.waiting')}</p>;
  return <MatchStage session={seat.session} state={state} replayHands={hands} onLeave={onLeave} leaveLabel={t('analysis.explore.leave')} />;
}
