import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Pause, Play, StepBack, StepForward } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { registerMessages, useT } from '../i18n';
import messages from '../i18n/en/botTournaments';
import tournamentMessages from '../i18n/en/events';
import { ProjectedBoard, type SpectatorSnapshot } from '../spectator/SpectatorScreen';
import { request } from '../tournaments/tournamentApi';
import { Button, IconButton } from '../ui/Button';
import { PublicBroadcast } from '../ui/usePlayerIdentity';
import { DecisionCard } from './BotTournamentRules';
import { decodeReplayPage, pageForFrame } from './botReplayPage';
import { gameEndpoint, publishedRoundPath, tournamentUrl, type BotFrame, type GameDetail } from './botTournamentApi';
import styles from './BotTournaments.module.css';

registerMessages(tournamentMessages);
registerMessages(messages);
const speeds = [0.5, 1, 2, 4];

function framePosition(raw: string | null) {
  return raw && /^\d+$/.test(raw) ? Math.min(Number(raw), Number.MAX_SAFE_INTEGER) : 0;
}

function snapshot(game: GameDetail, frame: BotFrame): SpectatorSnapshot {
  const { view } = frame;
  return {
    cursor: frame.cursor, gameId: game.id, role: 'spectator', visibility: 'both-hands',
    status: game.status === 'finished' ? 'finished' : 'playing',
    players: (view.players ?? []).flatMap(({ playerId, name }) => playerId && name ? [{ playerId, name }] : []),
    hands: view.watchedHands, view, chat: [], lines: [],
  };
}

function actorArchetype(game: GameDetail, frame: BotFrame) {
  if (!frame.decision) return undefined;
  const { actor, actor_player_id: playerId, actor_seat: seat } = frame.decision;
  const playerName = playerId ? frame.view.players?.find(player => player.playerId === playerId)?.name : undefined;
  const bot = game.bots.find(bot => bot.name === playerName)
    ?? game.bots.find(bot => bot.name === actor)
    ?? (seat === undefined ? undefined : game.bots[seat]);
  return bot?.archetype ?? bot?.name;
}

export function BotTournamentReplayScreen() {
  const { id = '', gameId = '' } = useParams();
  return <BotReplay key={`${id}/${gameId}`} id={id} gameId={gameId} />;
}

function BotReplay({ id, gameId }: { id: string; gameId: string }) {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const [automaticCursor, setAutomaticCursor] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [follow, setFollow] = useState(false);
  const endpoint = gameEndpoint(id, gameId);
  const manifest = useQuery({
    queryKey: ['bot-replay', id, gameId],
    queryFn: ({ signal }) => request<GameDetail>(endpoint, undefined, signal),
    refetchInterval: ({ state }) => state.data?.status === 'running' ? 2000 : false,
  });
  const game = manifest.data;
  const running = game?.status === 'running';
  const count = game?.artifact?.frameCount ?? game?.pages.reduce((total, { artifact }) =>
    Math.max(total, artifact.firstCursor + artifact.frameCount), 0) ?? 0;
  const last = Math.max(0, count - 1);
  const cursor = follow ? last : Math.min(last, automaticCursor ?? framePosition(search.get('frame')));
  const page = pageForFrame(game?.pages ?? [], cursor);
  const frames = useQuery({
    queryKey: ['bot-replay-block', id, gameId, page?.pageNumber, page?.artifact.sha256],
    queryFn: ({ signal }) => decodeReplayPage(endpoint, page!, signal),
    enabled: !!page,
    retry: false,
    staleTime: Infinity,
    gcTime: 20_000,
  });
  const frame = frames.data?.[cursor - (page?.artifact.firstCursor ?? 0)];
  const next = frames.data?.[cursor - (page?.artifact.firstCursor ?? 0) + 1];
  const frameDelay = frame && next ? Math.min(2500, Math.max(250, next.t - frame.t)) : 400;
  const activePlayback = playing && cursor < last;
  useEffect(() => {
    if (!activePlayback || !frame) return;
    const timer = window.setTimeout(() => setAutomaticCursor(cursor + 1), frameDelay / speed);
    return () => window.clearTimeout(timer);
  }, [cursor, frame, frameDelay, activePlayback, speed]);

  function jump(position: number) {
    setPlaying(false);
    setFollow(false);
    setAutomaticCursor(undefined);
    setSearch({ frame: String(position) }, { replace: true });
  }
  function togglePlayback() {
    if (activePlayback) jump(cursor);
    else {
      setFollow(false);
      setAutomaticCursor(cursor >= last ? 0 : cursor);
      setPlaying(true);
    }
  }

  const position = t('botCup.currentFrame', { current: count ? cursor + 1 : 0, total: count });
  return <PublicBroadcast.Provider value><main className={styles.replay}>
    <header className={styles.replayHead}>
      <div className={styles.replayTitle}>
        <Link to={game ? publishedRoundPath(id, game.roundNumber) : tournamentUrl(id)} aria-label={t('botCup.backToTournament')}>
          <ArrowLeft aria-hidden="true" size={18} />
        </Link>
        <div><h1>{game ? game.bots.map((bot) => bot.name).join(' vs ') : t('botCup.games')}</h1>
          {game && <p>{t('botCup.game', { match: game.matchNumber, game: game.gameNumber })}{running ? ` · ${t('botCup.live')}` : ''}</p>}
        </div>
        {running && <Button size="sm" aria-pressed={follow} onClick={() => {
          if (follow) jump(cursor);
          else { setPlaying(false); setFollow(true); }
        }}>{t('botCup.follow')}</Button>}
      </div>
      <div className={styles.transport} role="group" aria-label={t('botCup.playback')}>
        <IconButton label={t('botCup.previous')} icon={<StepBack size={19} />} disabled={cursor === 0} onClick={() => jump(cursor - 1)} />
        <IconButton label={t(activePlayback ? 'botCup.pause' : 'botCup.play')}
          icon={activePlayback ? <Pause size={19} /> : <Play size={19} />} disabled={count < 2} onClick={togglePlayback} />
        <IconButton label={t('botCup.next')} icon={<StepForward size={19} />} disabled={cursor >= last} onClick={() => jump(cursor + 1)} />
        <input type="range" min={0} max={last} value={cursor} aria-label={t('botCup.position')} aria-valuetext={position}
          onChange={(event) => jump(Number(event.target.value))} disabled={count < 2} />
        <select aria-label={t('botCup.speed')} value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
          {speeds.map((number) => <option key={number} value={number}>{number}×</option>)}
        </select>
        <output className={styles.position}>{position}</output>
      </div>
    </header>
    <div className={styles.replayContent}>
      {game && frame ? <>
        <div className={styles.board}><ProjectedBoard frame={snapshot(game, frame)} gameId={gameId} /></div>
        <div className={styles.evidence}><DecisionCard decision={frame.decision} basePolicy={game.artifact?.basePolicy} archetype={actorArchetype(game, frame)} /></div>
      </> : <div className={styles.replayMessage}>
        {manifest.error || frames.error ? <div role="alert"><p>{t('botCup.replayError')}</p>
          <Button onClick={() => void (manifest.error ? manifest.refetch() : frames.refetch())}>{t('cup.retry')}</Button>
        </div> : game?.replayAvailable === false ? <div><p role="status">{t('botCup.replayPendingUpload')}</p>
          <Button busy={manifest.isFetching} onClick={() => void manifest.refetch()}>{t('cup.retry')}</Button>
        </div> : <p role="status">{count ? t('botCup.replayFrame', { number: cursor + 1 }) :
          running ? t('botCup.replayWaiting') : t('cup.loading')}</p>}
      </div>}
    </div>
  </main></PublicBroadcast.Provider>;
}
