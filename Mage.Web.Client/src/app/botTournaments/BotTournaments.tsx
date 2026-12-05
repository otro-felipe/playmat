import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, Bot, Clock3, Trophy } from 'lucide-react';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { archetypeColors, canonicalArchetype } from '../../core/decks/archetypes/library.mjs';
import { formatDate, registerMessages, useT } from '../i18n';
import messages from '../i18n/en/botTournaments';
import tournamentMessages from '../i18n/en/events';
import { request } from '../tournaments/tournamentApi';
import { ArchetypeMark } from '../ui/Archetype';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import {
  botChallengeUrl, botGameUrl, botTournamentApi, botTournamentPath, normalizeRound, ownedBotsApi, publishedRoundPath, roundEndpoint,
  tournamentEndpoint, tournamentUrl, type Entry, type FrozenRoundResponse, type GameSummary, type OwnedBot, type RoundSummary,
  type TournamentDetail, type TournamentSummary, type Viewer,
} from './botTournamentApi';
import { FrozenVersions } from './BotTournamentRules';
import { CardWinrates, RoundPairings } from './BotRoundStatistics';
import { BotPublisher } from './BotPublisher';
import styles from './BotTournaments.module.css';

registerMessages(tournamentMessages);
registerMessages(messages);

function Frame({ detail = false, children }: { detail?: boolean; children: ReactNode }) {
  const t = useT();
  return <main className={styles.page}>
    <div className={styles.inner}>
      <nav className={styles.nav} aria-label={t('botCup.title')}>
        <Link to={detail ? botTournamentPath : '/tournaments'}>
          <ArrowLeft aria-hidden="true" size={16} />{t(detail ? 'botCup.return' : 'cup.all')}
        </Link>
      </nav>
      {children}
    </div>
  </main>;
}

function LoadState({ error, retry }: { error: Error | null; retry(): void }) {
  const t = useT();
  return error
    ? <div role="alert" className={styles.panel}><p>{t('cup.error')} {error.message}</p><Button onClick={retry}>{t('cup.retry')}</Button></div>
    : <p role="status">{t('cup.loading')}</p>;
}

function Format({ cup }: { cup: TournamentSummary }) {
  const t = useT();
  return t('botCup.facts', { bestOf: cup.bestOf, count: cup.matchesPerPair });
}

function TournamentStatus({ cup }: { cup: TournamentSummary }) {
  const t = useT();
  return <>
    <span className={styles.status} data-status={cup.status}>{t(`botCup.status.${cup.status}`)}</span>
    {cup.source === 'local' && <span className={styles.status}>{t('botCup.source.local')}</span>}
  </>;
}

function BotIdentity({ bot }: { bot: Pick<Entry, 'name' | 'archetype'> }) {
  const archetype = canonicalArchetype('Pioneer', bot.archetype);
  const mark = archetypeColors(bot.archetype) === null ? archetype : bot.archetype;
  return <span className={styles.botIdentity}>
    <ArchetypeMark name={mark} size="sm" />
    <span><strong>{bot.name}</strong>{archetype !== bot.name && <small>{archetype}</small>}</span>
  </span>;
}

function CreateDraft({ close }: { close(): void }) {
  const t = useT();
  const navigate = useNavigate();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (body: { name: string; capacity: number; matchesPerPair: number; bestOf: number }) =>
      request<TournamentDetail>(botTournamentApi, body),
    onSuccess(cup) {
      void client.invalidateQueries({ queryKey: ['bot-tournaments'] });
      navigate(tournamentUrl(cup.id));
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    create.mutate({
      name: String(data.get('name') ?? '').trim(), capacity: Number(data.get('capacity')),
      matchesPerPair: Number(data.get('matchesPerPair')), bestOf: Number(data.get('bestOf')),
    });
  }
  return <form onSubmit={submit} className={styles.form}>
    <label>{t('botCup.name')}<input name="name" required maxLength={100} /></label>
    <label>{t('botCup.capacity')}<input name="capacity" type="number" min={2} max={8} defaultValue={4} required /></label>
    <label>{t('botCup.matchesPerPair')}<input name="matchesPerPair" type="number" min={1} max={100} defaultValue={25} required /></label>
    <label>{t('botCup.format')}<select name="bestOf" defaultValue="3">{[1, 3].map((number) =>
      <option key={number} value={number}>{t('botCup.bestOf', { number })}</option>)}</select></label>
    <div className={styles.actions}>
      <Button variant="decision" type="submit" busy={create.isPending}>{t('botCup.saveDraft')}</Button>
      <Button variant="quiet" onClick={close}>{t('cup.cancel')}</Button>
    </div>
    {create.error && <p role="alert">{create.error.message}</p>}
  </form>;
}

export function BotTournamentsScreen() {
  const t = useT();
  const [create, setCreate] = useState(false);
  const list = useQuery({
    queryKey: ['bot-tournaments'],
    queryFn: ({ signal }) => request<{ tournaments: TournamentSummary[]; viewer: Viewer | null }>(botTournamentApi, undefined, signal),
    refetchInterval: 15_000,
  });
  return <Frame>
    <header className={styles.head}><Bot aria-hidden="true" /><h1>{t('botCup.title')}</h1></header>
    {!list.data ? <LoadState error={list.error} retry={() => void list.refetch()} /> : <>
      {list.data.viewer?.isAdmin && (create ? <CreateDraft close={() => setCreate(false)} /> :
        <div><Button variant="decision" onClick={() => setCreate(true)}>{t('botCup.createDraft')}</Button></div>)}
      {list.data.tournaments.length ? <ul className={styles.catalog}>
        {list.data.tournaments.map((cup) => <li key={cup.id}>
          <Link className={styles.tournamentLink} to={tournamentUrl(cup.id)}>
            <div><strong>{cup.name}</strong>{!!cup.winners?.length && <p className={styles.catalogWinner}>
              <Trophy size={15} aria-hidden="true" />
              {t(cup.winners.length === 1 ? 'botCup.winner' : 'botCup.winners', { names: cup.winners.map(({ name }) => name).join(', ') })}
            </p>}</div>
            <ArrowUpRight aria-hidden="true" size={18} />
          </Link>
        </li>)}
      </ul> : <p>{t('botCup.empty')}</p>}
    </>}
  </Frame>;
}

function ManageRegistration({ cup }: { cup: TournamentDetail }) {
  const t = useT();
  const [botId, setBotId] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const releaseRef = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const full = cup.entryCount >= cup.capacity;
  const bots = useQuery({
    queryKey: ['owned-ruleset-bots', cup.viewer?.username],
    queryFn: ({ signal }) => request<{ bots: OwnedBot[] }>(ownedBotsApi, undefined, signal),
    enabled: !full,
  });
  const available = bots.data?.bots.filter((bot) => bot.latestVersionId && !cup.entries.some((entry) => entry.botId === bot.id)) ?? [];
  const selected = available.find((bot) => bot.id === botId);
  const change = useMutation({
    mutationFn: ({ action, body }: { action: 'open' | 'entries'; body: object }) =>
      request(tournamentEndpoint(cup.id) + '/' + action, body),
    async onSuccess(_, { action }) {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['bot-tournament', cup.id] }),
        client.invalidateQueries({ queryKey: ['bot-tournaments'] }),
      ]);
      if (action === 'entries') setBotId('');
      else setConfirm(false);
    },
  });
  function enroll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selected) change.mutate({ action: 'entries', body: { botId: selected.id, versionId: selected.latestVersionId } });
  }
  return <section className={styles.panel} aria-label={t('botCup.roster')}>
    <div className={styles.sectionHead}>
      <h2>{t('botCup.roster')}</h2>
      <div className={styles.actions}>
      {!full && bots.data && !publishing && <Button onClick={() => setPublishing(true)}>{t('botCup.publishVersion')}</Button>}
      {cup.status === 'draft' && <Button ref={releaseRef} variant="decision" onClick={() => { change.reset(); setConfirm(true); }}>
        {t(full ? 'botCup.releaseAndStart' : 'botCup.release')}
      </Button>}
      </div>
    </div>
    {!!cup.entries.length && <ul className={styles.roster}>{cup.entries.map((entry) => <li key={entry.botId}>
      <BotIdentity bot={entry} />
    </li>)}</ul>}
    {publishing && <BotPublisher bots={bots.data?.bots ?? []} close={() => setPublishing(false)}
      published={() => client.invalidateQueries({ queryKey: ['owned-ruleset-bots', cup.viewer?.username] })} />}
    {!publishing && !full && (bots.isPending ? <LoadState error={null} retry={() => void bots.refetch()} /> : bots.isError
      ? <LoadState error={bots.error} retry={() => void bots.refetch()} /> : available.length ? <form onSubmit={enroll} className={styles.enroll}>
        <label>{t('botCup.yourBot')}<select value={selected?.id ?? ''} onChange={(event) => setBotId(event.target.value)} required>
          <option value="">{t('botCup.chooseBot')}</option>
          {available.map((bot) => <option key={bot.id} value={bot.id}>
            {bot.name} · {canonicalArchetype('Pioneer', bot.archetype)} · {t('botCup.version', { number: bot.latestVersionNumber ?? 1 })}
          </option>)}
        </select></label>
        <Button type="submit" busy={change.isPending} disabled={!selected}>{t('botCup.enroll')}</Button>
      </form> : <p className={styles.muted}>{t('botCup.noBots')}</p>)}
    {!confirm && change.error && <p role="alert">{change.error.message}</p>}
    <Dialog open={confirm} onOpenChange={setConfirm} title={t('botCup.releaseTitle')}
      description={t(full ? 'botCup.releaseFull' : 'botCup.releasePartial')} returnFocusRef={releaseRef}
      footer={<><Button variant="quiet" onClick={() => setConfirm(false)}>{t('cup.cancel')}</Button>
        <Button variant="decision" busy={change.isPending} onClick={() => change.mutate({ action: 'open', body: {} })}>
          {t(full ? 'botCup.confirmStart' : 'botCup.confirmRegistration')}
        </Button></>}>
      {change.error && <p role="alert">{change.error.message}</p>}
    </Dialog>
  </section>;
}

function FinalStandings({ standings, playable = [] }: { standings: TournamentDetail['standings']; playable?: Entry[] }) {
  const t = useT();
  const versions = new Map(playable.map(({ botId, versionId }) => [botId, versionId]));
  return <section className={styles.panel}>
    <h2><Trophy aria-hidden="true" size={20} /> {t('botCup.standings')}</h2>
    <table className={styles.results}>
      <thead><tr><th scope="col">{t('botCup.rank')}</th><th scope="col">{t('botCup.bot')}</th><th scope="col">{t('botCup.record')}</th></tr></thead>
      <tbody>{standings.map((seat) => {
        const version = versions.get(seat.botId);
        return <tr key={seat.botId}>
          <td>{seat.rank}</td>
          <th scope="row"><BotIdentity bot={seat} />
            {version && <Link className={styles.challengeLink} to={botChallengeUrl(seat.botId, version)}>
              {t('botChallenge.title', { name: seat.name })}
            </Link>}
          </th>
          <td>{seat.wins}–{seat.losses}–{seat.draws}</td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}

function RoundGames({ cup, round }: { cup: TournamentDetail; round: RoundSummary }) {
  const t = useT();
  const endpoint = roundEndpoint(cup.id, round.number) + '/games';
  const games = useInfiniteQuery({
    queryKey: ['bot-round-games', cup.id, round.number],
    queryFn: ({ pageParam, signal }) => request<{ games: GameSummary[]; nextCursor: string | null }>(
      endpoint + '?limit=30' + (pageParam ? '&after=' + encodeURIComponent(pageParam) : ''), undefined, signal),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: ({ state }) => round.status === 'running'
      || state.data?.pages.some((page) => page.games.some((game) => game.replayAvailable === false)) ? 5000 : false,
  });
  const entries = [...new Map<string, GameSummary>(
    (games.data?.pages ?? []).flatMap((page) => page.games.map((item) => [item.id, item])),
  ).values()];
  return <div className={styles.replayHistory}>
    {!games.data ? <LoadState error={games.error} retry={() => void games.refetch()} /> : <>
      {entries.length ? <ul className={styles.games}>{entries.map((game) => {
        const gameLabel = <>
          <strong>{game.bots.map((bot) => bot.name).join(' vs ')}</strong>
          <span>{t('botCup.game', { match: game.matchNumber, game: game.gameNumber })}</span>
        </>;
        return <li key={game.id}>
          {game.replayAvailable === false ? <div className={styles.pendingGame}>
            {gameLabel}<span>{t('botCup.replayPendingUpload')}</span>
          </div> : <Link to={botGameUrl(cup.id, game.id)}>
            {gameLabel}
            {game.status === 'running' && <span className={styles.live}>{t('botCup.live')}</span>}
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>}
        </li>;
      })}</ul> : <p className={styles.muted}>{t('botCup.gamePending')}</p>}
      {games.hasNextPage && <div><Button busy={games.isFetchingNextPage} onClick={() => void games.fetchNextPage()}>{t('botCup.moreGames')}</Button></div>}
      {games.isFetchNextPageError && <p role="alert">{games.error?.message}</p>}
    </>}
  </div>;
}

function RoundGameHistory({ cup, round }: { cup: TournamentDetail; round: RoundSummary }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const history = useRef<HTMLButtonElement>(null);
  return <>
    <Button ref={history} onClick={() => setOpen(true)}>{t('botCup.games')}</Button>
    <Dialog open={open} onOpenChange={setOpen} title={t('botCup.games')} width="lg" returnFocusRef={history}>
      {open && <RoundGames cup={cup} round={round} />}
    </Dialog>
  </>;
}

function TournamentRound({ cup, round }: { cup: TournamentDetail; round: RoundSummary }) {
  const t = useT();
  const data = useQuery({
    queryKey: ['bot-round', cup.id, round.number],
    queryFn: async ({ signal }) => normalizeRound(await request<FrozenRoundResponse>(roundEndpoint(cup.id, round.number), undefined, signal)),
    refetchInterval: round.status === 'running' ? 5000 : false,
  });
  const previous = useQuery({
    queryKey: ['bot-round', cup.id, round.number - 1],
    queryFn: async ({ signal }) => normalizeRound(await request<FrozenRoundResponse>(roundEndpoint(cup.id, round.number - 1), undefined, signal)),
    enabled: cup.rounds.some(({ number }) => number === round.number - 1) && (cup.source !== 'local' || !!data.data?.versions.length),
  });
  if (!data.data) return <LoadState error={data.error} retry={() => void data.refetch()} />;
  const versions = data.data.versions;
  const names = new Map([...cup.entries, ...versions].map(({ botId, name }) => [botId, name]));
  return <>
    <div className={styles.sectionHead}>
      <div className={styles.roundMeter}>
        <progress max={Math.max(1, round.totalJobs)} value={round.completedJobs}
          aria-label={t('botCup.progress', { count: round.completedJobs, total: round.totalJobs })} />
        <span>{t('botCup.progress', { count: round.completedJobs, total: round.totalJobs })}</span>
      </div>
      <RoundGameHistory cup={cup} round={round} />
    </div>
    {!!data.data.pairings.length && <RoundPairings bestOf={cup.bestOf} pairings={data.data.pairings} names={names} />}
    {!!data.data.pairings.length && (data.data.cardWinratesAvailable ?? (cup.source === 'local' && versions.length > 0)) &&
      <CardWinrates tournamentId={cup.id} roundNumber={round.number} pairings={data.data.pairings} names={names} />}
    {(versions.length > 0 || cup.source !== 'local') && <FrozenVersions versions={versions} previous={previous.data?.versions} />}
  </>;
}

export function BotTournamentScreen() {
  const { id = '' } = useParams();
  const t = useT();
  const [search] = useSearchParams();
  const cupQuery = useQuery({
    queryKey: ['bot-tournament', id],
    queryFn: ({ signal }) => request<TournamentDetail>(tournamentEndpoint(id), undefined, signal),
    refetchInterval: (query) => query.state.data?.status === 'finished' ? false : 5000,
  });
  const cup = cupQuery.data;
  if (!cup) return <Frame detail><LoadState error={cupQuery.error} retry={() => void cupQuery.refetch()} /></Frame>;
  const round = cup.rounds.find(({ number }) => number === Number(search.get('round'))) ?? cup.rounds.at(-1);
  const deadline = cup.preparationEndsAt == null ? NaN : new Date(cup.preparationEndsAt).getTime();
  return <Frame detail>
    <header className={styles.head}>
      <TournamentStatus cup={cup} />
      <h1>{cup.name}</h1>
      <div className={styles.facts}><span><Format cup={cup} /></span><span>
        {t('botCup.seats', { count: cup.entryCount, total: cup.capacity })}
      </span></div>
    </header>
    {cup.status === 'preparing' && Number.isFinite(deadline) && <p className={styles.deadline}>
      <Clock3 aria-hidden="true" size={18} /><time dateTime={new Date(deadline).toISOString()}>
        {t('botCup.preparationDeadline', { time: formatDate(deadline, { dateStyle: 'medium', timeStyle: 'short' }) })}
      </time>
    </p>}
    {cup.viewer?.isAdmin && (cup.status === 'draft' || cup.status === 'open') && <ManageRegistration cup={cup} />}
    {round && <nav aria-label={t('botCup.rounds')} className={styles.rounds}>
        {cup.rounds.map((item) => <Link key={item.number} to={publishedRoundPath(cup.id, item.number)}
          aria-current={item.number === round.number ? 'page' : undefined}>
          {item.kind === 'final' ? t('botCup.final') : t('botCup.round', { number: item.number })}
        </Link>)}
      </nav>}
    {cup.status === 'finished' && (!round || round.kind === 'final') && !!cup.standings.length &&
      <FinalStandings standings={cup.standings} playable={cup.source === 'local' ? cup.entries : undefined} />}
    {round ? <TournamentRound key={round.number} cup={cup} round={round} /> : <p className={styles.muted}>{t('botCup.roundEmpty')}</p>}
  </Frame>;
}
