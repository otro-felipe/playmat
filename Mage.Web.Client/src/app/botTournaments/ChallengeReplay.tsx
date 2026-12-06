import { ArrowLeft, Download, Pause, Play, StepBack, StepForward } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GameView } from '../../protocol/generated/views';
import { useT } from '../i18n';
import { ProjectedBoard, type SpectatorSnapshot } from '../spectator/SpectatorScreen';
import { Button, IconButton } from '../ui/Button';
import { PublicBroadcast } from '../ui/usePlayerIdentity';
import { RuleText } from './BotRuleCard';
import { DecisionCard } from './BotTournamentRules';
import { downloadReplay, type ChallengeBot, type ChallengeFrame, type ChallengeResult } from './challengeReplayFile';
import styles from './BotTournaments.module.css';

const speeds = [0.5, 1, 2, 4];

/** The board from the visitor's seat: their own hand, never the bot's. */
export function ChallengeBoard({ view, gameId, botName }: { view: GameView; gameId: string; botName?: string }) {
  const t = useT();
  const humanId = view.myPlayerId ?? view.players?.[0]?.playerId;
  const players = (view.players ?? []).flatMap(({ playerId, name }) => playerId && name
    ? [{ playerId, name, displayName: playerId === humanId ? t('botChallenge.you') : botName }] : []);
  players.sort((a, b) => Number(b.playerId === humanId) - Number(a.playerId === humanId));
  const frame: SpectatorSnapshot = { gameId, role: 'spectator', status: 'playing',
    view: { ...view, opponentHands: undefined, watchedHands: undefined }, players,
    hands: humanId ? { [humanId]: view.myHand ?? {} } : {}, chat: [], lines: [] };
  return <PublicBroadcast.Provider value><ProjectedBoard frame={frame} gameId={gameId} /></PublicBroadcast.Provider>;
}

function HumanChoice({ choice }: { choice: NonNullable<ChallengeFrame['human']> }) {
  const t = useT();
  return <section className={styles.decision} data-seat={0} aria-label={t('botChallenge.yourChoice')}>
    <div className={styles.decisionHeader}><strong>{t('botChallenge.you')}</strong><small>{t('botChallenge.yourChoice')}</small></div>
    <h2><RuleText text={choice.choice} /></h2>
  </section>;
}

/** The game just played, frame by frame, with each bot decision and its rule on the right, as in a tournament replay. */
export function ChallengeReplay({ frames, bot, result, gameId, close }: {
  frames: ChallengeFrame[]; bot?: ChallengeBot; result: ChallengeResult; gameId: string; close(): void;
}) {
  const t = useT();
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const last = Math.max(0, frames.length - 1);
  const frame = frames[Math.min(cursor, last)];
  const active = playing && cursor < last;
  useEffect(() => {
    if (!active) return;
    const delay = frames[cursor]?.decision || frames[cursor]?.human ? 1100 : 600;
    const timer = window.setTimeout(() => setCursor(cursor + 1), delay / speed);
    return () => window.clearTimeout(timer);
  }, [active, cursor, frames, speed]);
  function jump(position: number) {
    setPlaying(false);
    setCursor(Math.max(0, Math.min(last, position)));
  }
  const position = t('botCup.currentFrame', { current: frames.length ? cursor + 1 : 0, total: frames.length });
  return <main className={styles.replay}>
    <header className={styles.replayHead}>
      <div className={styles.replayTitle}>
        <IconButton label={t('botChallenge.backToResult')} icon={<ArrowLeft size={18} />} onClick={close} />
        <div><h1>{t('botChallenge.replayTitle', { name: bot?.name ?? t('botChallenge.opponent') })}</h1>
          <p>{t('botChallenge.frames', { count: frames.length })}</p></div>
        <Button size="sm" onClick={() => downloadReplay(bot, result, frames)}><Download size={15} aria-hidden="true" />{t('botChallenge.downloadReplay')}</Button>
      </div>
      <div className={styles.transport} role="group" aria-label={t('botCup.playback')}>
        <IconButton label={t('botCup.previous')} icon={<StepBack size={19} />} disabled={cursor === 0} onClick={() => jump(cursor - 1)} />
        <IconButton label={t(active ? 'botCup.pause' : 'botCup.play')} icon={active ? <Pause size={19} /> : <Play size={19} />}
          disabled={frames.length < 2} onClick={() => {
            if (active) setPlaying(false);
            else { if (cursor >= last) setCursor(0); setPlaying(true); }
          }} />
        <IconButton label={t('botCup.next')} icon={<StepForward size={19} />} disabled={cursor >= last} onClick={() => jump(cursor + 1)} />
        <input type="range" min={0} max={last} value={cursor} aria-label={t('botCup.position')} aria-valuetext={position}
          onChange={(event) => jump(Number(event.target.value))} disabled={frames.length < 2} />
        <select aria-label={t('botCup.speed')} value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
          {speeds.map((number) => <option key={number} value={number}>{number}×</option>)}
        </select>
        <output className={styles.position}>{position}</output>
      </div>
    </header>
    <div className={styles.replayContent}>
      {frame ? <>
        <div className={styles.board}><ChallengeBoard view={frame.view} gameId={gameId} botName={bot?.name} /></div>
        <div className={styles.evidence}>{frame.human ? <HumanChoice choice={frame.human} /> : <DecisionCard decision={frame.decision} />}</div>
      </> : <div className={styles.replayMessage}><p role="status">{t('botCup.replayWaiting')}</p></div>}
    </div>
  </main>;
}
