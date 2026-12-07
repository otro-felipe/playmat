import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, Bot, Clock3, GitCompareArrows, Grid3x3, Layers, ListChecks, Play, ScrollText, Swords, Trophy } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { formatDate, formatNumber, registerMessages, useT } from '../i18n';
import messages from '../i18n/en/botTournaments';
import tournamentMessages from '../i18n/en/events';
import { request } from '../tournaments/tournamentApi';
import { ArchetypeMark } from '../ui/Archetype';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import {
  botTournamentApi, botTournamentPath, normalizeRound, ownedBotsApi, publishedRoundPath, roundEndpoint,
  tournamentEndpoint, tournamentUrl, type FrozenRoundResponse, type OwnedBot, type RoundSummary,
  type Standing, type TournamentDetail, type TournamentSummary, type Viewer,
} from './botTournamentApi';
import { BotIdentity, ChallengeLink } from './BotArchetype';
import { archetypeLabel, archetypeMarkName, archetypeTint, modeLabel, noOutcomes, roundLines, winRate, type BotLine } from './botStats';
import { RoundChanges } from './BotRoundChanges';
import { RoundDecklists } from './BotRoundDecklists';
import { Strategies } from './BotTournamentRules';
import {
  CardWinrates, MatchupMatrix, RateMeter, RoundLeaderboard, RoundReplays, type ReplayFilter,
} from './BotRoundStatistics';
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
    <header className={styles.head}>
      <Bot aria-hidden="true" /><h1>{t('botCup.title')}</h1>
      <p className={styles.lede}>{t('botCup.listIntro')}</p>
    </header>
    {!list.data ? <LoadState error={list.error} retry={() => void list.refetch()} /> : <>
      {list.data.viewer?.isAdmin && (create ? <CreateDraft close={() => setCreate(false)} /> :
        <div><Button variant="decision" onClick={() => setCreate(true)}>{t('botCup.createDraft')}</Button></div>)}
      {list.data.tournaments.length ? <ul className={styles.catalog}>
        {list.data.tournaments.map((cup) => <li key={cup.id}><TournamentCard cup={cup} /></li>)}
      </ul> : <p>{t('botCup.empty')}</p>}
    </>}
  </Frame>;
}

/** One tournament in the index: its field of archetypes and who won, with the champion's win rates. */
function TournamentCard({ cup }: { cup: TournamentSummary }) {
  const t = useT();
  const winner = cup.winners?.[0];
  const when = cup.finishedAt ?? cup.createdAt;
  const series = winRate(winner?.series), games = winRate(winner?.games);
  return <Link className={styles.tournamentCard} to={tournamentUrl(cup.id)} style={winner ? archetypeTint(winner.archetype) : undefined}
    data-winner={winner ? '' : undefined}>
    <div className={styles.cardMain}>
      <p className={styles.cardMeta}>
        <span className={styles.status} data-status={cup.status}>{t(`botCup.status.${cup.status}`)}</span>
        {when && <time dateTime={new Date(when).toISOString()}>{formatDate(new Date(when), { dateStyle: 'medium' })}</time>}
      </p>
      <strong className={styles.cardName}>{cup.name}</strong>
      <p className={styles.facts}><span><Format cup={cup} /></span><span>{t('botCup.botCount', { count: cup.entryCount })}</span></p>
      {!!cup.entries?.length && <span className={styles.field}>
        {cup.entries.map((entry) => <span key={entry.botId} title={entry.name}>
          <ArchetypeMark name={archetypeMarkName(entry.archetype)} size="sm" />
        </span>)}
      </span>}
    </div>
    {winner ? <div className={styles.cardWinner}>
      <span className={styles.eyebrow}><Trophy size={14} aria-hidden="true" />
        {cup.winners!.length === 1 ? t('botCup.champion')
          : t('botCup.winners', { names: cup.winners!.map(({ name }) => name).join(', ') })}
      </span>
      <span className={styles.winnerName}>
        <ArchetypeMark name={archetypeMarkName(winner.archetype)} size="md" />
        <span><strong>{winner.name}</strong>{archetypeLabel(winner.archetype) !== winner.name && <small>{archetypeLabel(winner.archetype)}</small>}</span>
      </span>
      {series !== null && <span className={styles.cardRates}>
        <span data-mode="series"><strong>{percentage(series)}</strong>{t(cup.bestOf === 3 ? 'botCup.mode.series' : 'botCup.mode.matches')}</span>
        {games !== null && <span data-mode="games"><strong>{percentage(games)}</strong>{t('botCup.mode.games')}</span>}
      </span>}
    </div> : <ArrowUpRight aria-hidden="true" size={18} className={styles.cardArrow} />}
  </Link>;
}

const percentage = (rate: number) => formatNumber(rate, { style: 'percent', maximumFractionDigits: 1 });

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
            {bot.name} · {archetypeLabel(bot.archetype)} · {t('botCup.version', { number: bot.latestVersionNumber ?? 1 })}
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

/** The champion, in its archetype's colors, with its final win rates and a way to play it. */
function Champion({ cup, versions }: { cup: TournamentDetail; versions: ReadonlyMap<string, string> }) {
  const t = useT();
  const champions = cup.standings.filter(({ rank }) => rank === 1);
  if (!champions.length) return null;
  return <section className={styles.champion} aria-labelledby="bot-champion" style={archetypeTint(champions[0].archetype)}>
    <span className={styles.eyebrow} id="bot-champion"><Trophy size={16} aria-hidden="true" />{t(champions.length === 1 ? 'botCup.champion' : 'botCup.champions')}</span>
    {champions.map((seat) => {
      const version = versions.get(seat.botId);
      return <div key={seat.botId} className={styles.championRow}>
        <BotIdentity bot={seat} size="lg" />
        <dl className={styles.championRates}>
          <div data-mode="series"><dt>{t(modeLabel('series', cup.bestOf))}</dt><dd><RateMeter outcomes={seat.series ?? null} mode="series" /></dd></div>
          {seat.games && <div data-mode="games"><dt>{t('botCup.mode.games')}</dt><dd><RateMeter outcomes={seat.games} mode="games" /></dd></div>}
          <div><dt>{t('botCup.record')}</dt><dd className={styles.record}>{seat.wins}–{seat.losses}–{seat.draws}</dd></div>
        </dl>
        {version && <ChallengeLink bot={seat} versionId={version} size="lg" />}
      </div>;
    })}
  </section>;
}

/** Every bot with a playable final version, as a tile in its archetype's colors. */
function ChallengeBots({ bots, versions }: { bots: Standing[]; versions: ReadonlyMap<string, string> }) {
  const t = useT();
  const playable = bots.filter(({ botId }) => versions.has(botId));
  if (!playable.length) return null;
  return <section className={styles.panel} aria-labelledby="bot-challenges">
    <div className={styles.sectionHead}>
      <h2 id="bot-challenges"><Swords aria-hidden="true" size={20} /> {t('botCup.challengeTitle')}</h2>
      <p className={styles.muted}>{t('botCup.challengeHint')}</p>
    </div>
    <ul className={styles.challenges}>{playable.map((bot) => <li key={bot.botId} style={archetypeTint(bot.archetype)}>
      <BotIdentity bot={bot} size="md" />
      {bot.series && <RateMeter outcomes={bot.series} mode="series" />}
      <ChallengeLink bot={bot} versionId={versions.get(bot.botId)!} />
    </li>)}</ul>
  </section>;
}

/** Standings with no round to show (a finished tournament whose rounds are not public). */
function standingLines(standings: Standing[]): BotLine[] {
  return standings.map(({ botId, name, archetype, rank, wins, losses, draws, series, games }) => ({
    botId, name, archetype, rank, pairings: { wins, losses, draws }, series: series ?? noOutcomes(), games: games ?? null,
  }));
}

const tabIcons = {
  overview: Trophy, matchups: Grid3x3, cards: Layers, strategies: ListChecks, decklists: ScrollText, changes: GitCompareArrows, replays: Play,
} as const;
type Tab = keyof typeof tabIcons;
const isTab = (value: string | null): value is Tab => !!value && value in tabIcons;

function RoundTabs({ tab, tabs, choose }: { tab: Tab; tabs: Tab[]; choose(tab: Tab): void }) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // on a narrow screen the bar scrolls sideways: keep the chosen tab in sight without moving the page
    const bar = list.current, chosen = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (bar && chosen && (chosen.offsetLeft < bar.scrollLeft || chosen.offsetLeft + chosen.offsetWidth > bar.scrollLeft + bar.clientWidth))
      bar.scrollLeft = chosen.offsetLeft - (bar.clientWidth - chosen.offsetWidth) / 2;
  }, [tab]);
  return <div ref={list} className={styles.tabs} role="tablist" aria-label={t('botCup.tabs')}>
    {tabs.map((name) => {
      const Icon = tabIcons[name];
      return <button key={name} type="button" role="tab" id={'bot-tab-' + name} aria-controls={'bot-panel-' + name}
        aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} className={styles.tab} onClick={() => choose(name)}
        onKeyDown={(event) => {
          const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          const next = tabs[(tabs.indexOf(name) + step + tabs.length) % tabs.length];
          choose(next);
          document.getElementById('bot-tab-' + next)?.focus();
        }}>
        <Icon size={16} aria-hidden="true" />{t(`botCup.tab.${name}`)}
      </button>;
    })}
  </div>;
}

/** One round, split into tabs: overview, matchups, cards, strategies, decklists, changes since the previous round, and replays. */
function TournamentRound({ cup, round, overview, tab: wanted, choose }: {
  cup: TournamentDetail; round: RoundSummary; overview: ReactNode; tab: Tab; choose(tab: Tab): void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<ReplayFilter>({ bot: '', opponent: '' });
  const data = useQuery({
    queryKey: ['bot-round', cup.id, round.number],
    queryFn: async ({ signal }) => normalizeRound(await request<FrozenRoundResponse>(roundEndpoint(cup.id, round.number), undefined, signal)),
    refetchInterval: round.status === 'running' ? 5000 : false,
  });
  const hasPrevious = cup.rounds.some(({ number }) => number === round.number - 1);
  const previous = useQuery({
    queryKey: ['bot-round', cup.id, round.number - 1],
    queryFn: async ({ signal }) => normalizeRound(await request<FrozenRoundResponse>(roundEndpoint(cup.id, round.number - 1), undefined, signal)),
    enabled: (wanted === 'strategies' || wanted === 'changes') && hasPrevious
      && (cup.source !== 'local' || !!data.data?.versions.length),
  });
  // the lists tab reads every earlier round, to show what each bot changed round by round
  const earlier = useQueries({
    queries: cup.rounds.filter(({ number }) => number < round.number).map(({ number }) => ({
      queryKey: ['bot-round', cup.id, number],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        normalizeRound(await request<FrozenRoundResponse>(roundEndpoint(cup.id, number), undefined, signal)),
      enabled: wanted === 'decklists' && !!data.data?.versions.length,
    })),
  });
  if (!data.data) return <>{overview}<LoadState error={data.error} retry={() => void data.refetch()} /></>;
  const frozen = data.data.versions;
  const { pairings } = data.data;
  const bots = cup.entries.length ? cup.entries : frozen;
  const final = round.kind === 'final' && cup.status === 'finished' && cup.standings.length > 0;
  const lines = roundLines(pairings, bots, final ? new Map(cup.standings.map(({ botId, rank }) => [botId, rank])) : undefined);
  const cards = !!pairings.length && (data.data.cardWinratesAvailable ?? (cup.source === 'local' && frozen.length > 0));
  const tabs: Tab[] = ['overview', ...pairings.length ? ['matchups' as const] : [], ...cards ? ['cards' as const] : [], 'strategies',
    ...frozen.length ? ['decklists' as const] : [], ...hasPrevious && frozen.length ? ['changes' as const] : [], 'replays'];
  const tab = tabs.includes(wanted) ? wanted : 'overview';
  function pick(bot: string, opponent: string) {
    setFilter({ bot, opponent });
    choose('replays');
  }
  return <>
    <RoundTabs tab={tab} tabs={tabs} choose={choose} />
    <div className={styles.tabPanel} role="tabpanel" id={'bot-panel-' + tab} aria-labelledby={'bot-tab-' + tab}>
      {tab === 'overview' && <>
        {overview}
        {round.completedJobs < round.totalJobs && <div className={styles.roundMeter}>
          <progress max={Math.max(1, round.totalJobs)} value={round.completedJobs}
            aria-label={t('botCup.progress', { count: round.completedJobs, total: round.totalJobs })} />
          <span>{t('botCup.progress', { count: round.completedJobs, total: round.totalJobs })}</span>
        </div>}
        {pairings.length ? <RoundLeaderboard lines={lines} bestOf={cup.bestOf} final={final} />
          : <p className={styles.muted}>{t('botCup.roundEmpty')}</p>}
      </>}
      {tab === 'matchups' && <MatchupMatrix lines={lines} pairings={pairings} bestOf={cup.bestOf} pick={pick} />}
      {tab === 'cards' && <CardWinrates tournamentId={cup.id} roundNumber={round.number} lines={lines} />}
      {tab === 'strategies' && <Strategies versions={frozen} previous={previous.data?.versions} openChanges={() => choose('changes')} />}
      {tab === 'decklists' && <RoundDecklists round={data.data} rounds={cup.rounds}
        earlier={earlier.flatMap(({ data: item }) => item ? [item] : [])} loading={earlier.some(({ isPending }) => isPending)} />}
      {tab === 'changes' && (previous.data ? <RoundChanges current={data.data} previous={previous.data} />
        : <LoadState error={previous.error} retry={() => void previous.refetch()} />)}
      {tab === 'replays' && <RoundReplays tournamentId={cup.id} roundNumber={round.number} running={round.status === 'running'}
        lines={lines} filter={filter} setFilter={setFilter} open setOpen={() => undefined} />}
    </div>
  </>;
}

export function BotTournamentScreen() {
  const { id = '' } = useParams();
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const cupQuery = useQuery({
    queryKey: ['bot-tournament', id],
    queryFn: ({ signal }) => request<TournamentDetail>(tournamentEndpoint(id), undefined, signal),
    refetchInterval: (query) => query.state.data?.status === 'finished' ? false : 5000,
  });
  const cup = cupQuery.data;
  if (!cup) return <Frame detail><LoadState error={cupQuery.error} retry={() => void cupQuery.refetch()} /></Frame>;
  const round = cup.rounds.find(({ number }) => number === Number(search.get('round'))) ?? cup.rounds.at(-1);
  const deadline = cup.preparationEndsAt == null ? NaN : new Date(cup.preparationEndsAt).getTime();
  // only an imported tournament publishes every bot's final version, so only its bots can be challenged
  const versions = new Map(cup.status === 'finished' && cup.source === 'local'
    ? cup.entries.flatMap(({ botId, versionId }) => versionId ? [[botId, versionId] as const] : []) : []);
  const finished = cup.status === 'finished' && cup.standings.length > 0;
  const tab = isTab(search.get('tab')) ? search.get('tab') as Tab : 'overview';
  const choose = (next: Tab) => setSearch((params) => {
    if (next === 'overview') params.delete('tab'); else params.set('tab', next);
    return params;
  }, { replace: true });
  const overview = finished && <>
    <Champion cup={cup} versions={versions} />
    <ChallengeBots bots={cup.standings} versions={versions} />
  </>;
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
        {cup.rounds.map((item) => <Link key={item.number}
          to={publishedRoundPath(cup.id, item.number) + (tab === 'overview' ? '' : '&tab=' + tab)}
          aria-current={item.number === round.number ? 'page' : undefined}>
          {item.kind === 'final' ? t('botCup.final') : t('botCup.round', { number: item.number })}
        </Link>)}
      </nav>}
    {round ? <TournamentRound key={round.number} cup={cup} round={round} overview={overview} tab={tab} choose={choose} /> : <>
      {overview}
      {finished ? <RoundLeaderboard lines={standingLines(cup.standings)} bestOf={cup.bestOf} final />
        : <p className={styles.muted}>{t('botCup.roundEmpty')}</p>}
    </>}
  </Frame>;
}
