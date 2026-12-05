import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Play, Trophy } from 'lucide-react';
import { useId, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { formatNumber, useT } from '../i18n';
import { request } from '../tournaments/tournamentApi';
import { ArchetypeMark } from '../ui/Archetype';
import { Button } from '../ui/Button';
import { CardPreviewName } from '../ui/CardMarkdown';
import { botGameUrl, roundEndpoint, type CardWinratePage, type GameSummary, type Outcomes, type Pairing } from './botTournamentApi';
import { BotIdentity } from './BotArchetype';
import { archetypeMarkName, archetypeTint, heat, matchup, modeLabel, played, winRate, type BotLine, type RateMode } from './botStats';
import styles from './BotTournaments.module.css';

const percent = (rate: number) => formatNumber(rate, { style: 'percent', maximumFractionDigits: rate > 0.995 || rate < 0.005 ? 0 : 1 });
const record = ({ wins, losses, draws }: Outcomes) =>
  `${formatNumber(wins)}–${formatNumber(losses)}${draws ? '–' + formatNumber(draws) : ''}`;

/** A win rate with its sample: the percentage, a filled bar and wins–losses(–draws). */
export function RateMeter({ outcomes, mode }: { outcomes: Outcomes | null; mode: RateMode }) {
  const rate = winRate(outcomes);
  if (!outcomes || rate === null) return <span className={styles.muted}>—</span>;
  return <span className={styles.meter} data-mode={mode}>
    <strong>{percent(rate)}</strong>
    <span className={styles.meterTrack} aria-hidden="true"><span style={{ inlineSize: `${rate * 100}%` }} /></span>
    <small>{record(outcomes)}</small>
  </span>;
}

/** Every bot of the round, ranked, with its series and game win rates side by side. */
export function RoundLeaderboard({ lines, bestOf, final }: { lines: BotLine[]; bestOf: number; final: boolean }) {
  const t = useT();
  const hasGames = lines.some((line) => line.games);
  return <section className={styles.panel} aria-labelledby="bot-leaderboard">
    <div className={styles.sectionHead}>
      <h2 id="bot-leaderboard"><Trophy aria-hidden="true" size={20} /> {t(final ? 'botCup.standings' : 'botCup.leaderboard')}</h2>
      <p className={styles.legend}>
        <span data-mode="series">{t(modeLabel('series', bestOf))}</span>
        {hasGames && <span data-mode="games">{t('botCup.mode.games')}</span>}
      </p>
    </div>
    <div className={styles.tableScroll}>
      <table className={styles.leaderboard}>
        <thead><tr>
          <th scope="col">{t('botCup.rank')}</th>
          <th scope="col">{t('botCup.bot')}</th>
          <th scope="col">{t(modeLabel('series', bestOf))}</th>
          {hasGames && <th scope="col">{t('botCup.mode.games')}</th>}
          <th scope="col">{t('botCup.record')}</th>
        </tr></thead>
        <tbody>{lines.map((line) => {
          return <tr key={line.botId} style={archetypeTint(line.archetype)} data-leader={line.rank === 1 || undefined}>
            <td className={styles.rankCell}>{line.rank}</td>
            <th scope="row"><BotIdentity bot={line} /></th>
            <td><RateMeter outcomes={line.series} mode="series" /></td>
            {hasGames && <td><RateMeter outcomes={line.games} mode="games" /></td>}
            <td className={styles.record}>{line.pairings.wins}–{line.pairings.losses}–{line.pairings.draws}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}

/** Each bot's win rate against each other bot, as series or as games. A cell opens that matchup's replays. */
export function MatchupMatrix({ lines, pairings, bestOf, pick }: {
  lines: BotLine[]; pairings: Pairing[]; bestOf: number; pick(bot: string, opponent: string): void;
}) {
  const t = useT();
  const select = useId();
  const hasGames = pairings.some((pair) => pair.games);
  const [chosen, setMode] = useState<RateMode>('series');
  const mode = hasGames ? chosen : 'series';
  return <section className={styles.panel} aria-labelledby="bot-matchups">
    <div className={styles.sectionHead}>
      <h2 id="bot-matchups">{t('botCup.pairings')}</h2>
      <label className={styles.inlineField} htmlFor={select}>{t('botCup.countBy')}
        <select id={select} value={mode} onChange={(event) => setMode(event.target.value as RateMode)}>
          <option value="series">{t(modeLabel('series', bestOf))}</option>
          {hasGames && <option value="games">{t('botCup.mode.games')}</option>}
        </select>
      </label>
    </div>
    <p className={styles.muted}>{t(mode === 'games' ? 'botCup.matrixHintGames' : 'botCup.matrixHintSeries')}</p>
    <div className={styles.tableScroll}>
      <table className={styles.matrix} data-mode={mode}>
        <thead><tr>
          <td />
          {lines.map((column) => <th key={column.botId} scope="col" title={column.name}>
            <span className={styles.matrixColumn}><ArchetypeMark name={archetypeMarkName(column.archetype)} size="sm" />
              <span>{column.name}</span></span>
          </th>)}
          <th scope="col">{t('botCup.overall')}</th>
        </tr></thead>
        <tbody>{lines.map((row) => <tr key={row.botId}>
          <th scope="row"><BotIdentity bot={row} /></th>
          {lines.map((column) => {
            if (column.botId === row.botId) return <td key={column.botId} className={styles.mirror} aria-hidden="true" />;
            const result = matchup(pairings, row.botId, column.botId, mode);
            const rate = winRate(result);
            if (!result || rate === null) return <td key={column.botId} className={styles.mirror}>—</td>;
            return <td key={column.botId} style={{ '--heat': heat(rate) } as CSSProperties}>
              <button type="button" onClick={() => pick(row.botId, column.botId)}
                aria-label={t('botCup.matrixCell', { bot: row.name, opponent: column.name, rate: percent(rate), record: record(result) })}>
                <strong>{formatNumber(rate, { style: 'percent', maximumFractionDigits: 0 })}</strong>
                <small>{record(result)}</small>
              </button>
            </td>;
          })}
          <td className={styles.overall}><RateMeter outcomes={mode === 'series' ? row.series : row.games} mode={mode} /></td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

type CardRow = CardWinratePage['cards'][number] & { delta: number | null; hands: number };
type CardOrder = 'impact' | 'worst' | 'sample' | 'name';
const orders: Record<CardOrder, (a: CardRow, b: CardRow) => number> = {
  impact: (a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity) || b.hands - a.hands,
  worst: (a, b) => (a.delta ?? Infinity) - (b.delta ?? Infinity) || b.hands - a.hands,
  sample: (a, b) => b.hands - a.hands || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
};

function WinRate({ outcomes }: { outcomes: Outcomes }) {
  const rate = winRate(outcomes);
  if (rate === null) return <span className={styles.muted}>—</span>;
  return <span className={styles.winRate}><strong>{percent(rate)}</strong>
    <small>{formatNumber(outcomes.wins)}/{formatNumber(played(outcomes))}</small></span>;
}

/**
 * How a card in the kept opening hand moved the win rate: across every archetype of the round or for one, against
 * every opponent or one. Fetches the whole scope once and orders it here.
 */
export function CardWinrates({ tournamentId, roundNumber, lines }: { tournamentId: string; roundNumber: number; lines: BotLine[] }) {
  const t = useT();
  const [botId, setBot] = useState('');
  const [chosenOpponent, setOpponent] = useState('');
  const [order, setOrder] = useState<CardOrder>('impact');
  const [minimum, setMinimum] = useState(5);
  const [shown, setShown] = useState(25);
  const opponent = chosenOpponent !== botId ? chosenOpponent : '';
  const report = useQuery({
    queryKey: ['bot-round-card-winrates', tournamentId, roundNumber, botId, opponent],
    queryFn: async ({ signal }) => {
      const cards: CardWinratePage['cards'] = [];
      let after: string | null = null;
      // one scope holds a few hundred cards at most; the cap only guards against a runaway cursor
      for (let page = 0; page < 20; page++) {
        const query = new URLSearchParams({ exposure: 'opening', limit: '500' });
        if (botId) query.set('botId', botId);
        if (opponent) query.set('opponentBotId', opponent);
        if (after) query.set('after', after);
        const result: CardWinratePage = await request<CardWinratePage>(
          roundEndpoint(tournamentId, roundNumber) + '/card-winrates?' + query, undefined, signal);
        cards.push(...result.cards);
        after = result.nextCursor;
        if (!after) break;
      }
      return cards;
    },
  });
  const all: CardRow[] = (report.data ?? []).map((card) => {
    const withRate = winRate(card.with), withoutRate = winRate(card.without);
    return { ...card, hands: played(card.with), delta: withRate !== null && withoutRate !== null ? (withRate - withoutRate) * 100 : null };
  });
  const rows = all.filter((card) => card.hands >= minimum).sort(orders[order]);
  const largest = Math.max(10, ...rows.map((card) => Math.abs(card.delta ?? 0)));
  const options = (excluded?: string) => lines.filter((line) => line.botId !== excluded)
    .map((line) => <option key={line.botId} value={line.botId}>{line.name}</option>);
  return <section className={styles.panel} aria-label={t('botCup.cardWinrates')}>
    <h2>{t('botCup.cardWinrates')}</h2>
    <div className={styles.statisticsFilters}>
      <label>{t('botCup.archetype')}<select value={botId} onChange={(event) => setBot(event.target.value)}>
        <option value="">{t('botCup.allArchetypes')}</option>{options()}
      </select></label>
      <label>{t('botCup.opponent')}<select value={opponent} onChange={(event) => setOpponent(event.target.value)}>
        <option value="">{t('botCup.allOpponents')}</option>{options(botId)}
      </select></label>
      <label>{t('botCup.sortBy')}<select value={order} onChange={(event) => setOrder(event.target.value as CardOrder)}>
        {(['impact', 'worst', 'sample', 'name'] as const).map((key) => <option key={key} value={key}>{t(`botCup.sort.${key}`)}</option>)}
      </select></label>
      <label>{t('botCup.minHands')}<select value={minimum} onChange={(event) => setMinimum(Number(event.target.value))}>
        {[1, 5, 10, 20, 50].map((count) => <option key={count} value={count}>{formatNumber(count)}</option>)}
      </select></label>
    </div>
    <p className={styles.muted}>{t('botCup.cardWinrateEvidence')}</p>
    {report.isPending && <p role="status">{t('cup.loading')}</p>}
    {report.isError && <div role="alert" className={styles.actions}>{t('cup.error')} {report.error.message}
      <Button onClick={() => void report.refetch()}>{t('cup.retry')}</Button></div>}
    {report.isSuccess && rows.length === 0 && <p className={styles.muted}>{t('botCup.cardWinratesEmpty')}</p>}
    {!!rows.length && <div className={styles.tableScroll}>
      <table className={styles.statsTable}>
        <thead><tr>
          <th scope="col">{t('botCup.card')}</th>
          <th scope="col">{t('botCup.withCard')}</th>
          <th scope="col">{t('botCup.withoutCard')}</th>
          <th scope="col">{t('botCup.winrateDelta')}</th>
        </tr></thead>
        <tbody>{rows.slice(0, shown).map((card) => {
          const unknown = card.unknown ? played(card.unknown) : 0;
          const direction = card.delta && card.delta > 0 ? 'added' : card.delta && card.delta < 0 ? 'removed' : undefined;
          return <tr key={card.name}>
            <th scope="row"><CardPreviewName card={{ name: card.name }} />
              {unknown > 0 && <small className={styles.unsampled}>{t('botCup.cardWinratesUnknown', { count: formatNumber(unknown) })}</small>}
            </th>
            <td><WinRate outcomes={card.with} /></td>
            <td><WinRate outcomes={card.without} /></td>
            <td><span className={styles.delta} data-change={direction}>
              <span className={styles.deltaTrack} aria-hidden="true">
                {card.delta !== null && <span style={{ inlineSize: `${Math.abs(card.delta) / largest * 50}%` }} />}
              </span>
              <span>{card.delta !== null
                ? t('botCup.points', { value: formatNumber(card.delta, { maximumFractionDigits: 1, signDisplay: 'exceptZero' }) }) : '—'}</span>
            </span></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {report.isSuccess && all.length > 0 && <div className={styles.sectionHead}>
      <p className={styles.muted}>{t('botCup.cardsShown', { count: formatNumber(Math.min(shown, rows.length)), total: formatNumber(all.length) })}</p>
      {rows.length > shown && <Button onClick={() => setShown(shown + 25)}>{t('botCup.moreCards')}</Button>}
    </div>}
  </section>;
}

export type ReplayFilter = { bot: string; opponent: string };

/** The round's games, filtered by bot and opponent, each linking to its replay. Loads only once asked for. */
export function RoundReplays({ tournamentId, roundNumber, running, lines, filter, setFilter, open, setOpen }: {
  tournamentId: string; roundNumber: number; running: boolean; lines: BotLine[];
  filter: ReplayFilter; setFilter(filter: ReplayFilter): void; open: boolean; setOpen(open: boolean): void;
}) {
  const t = useT();
  const bot = filter.bot, opponent = filter.opponent !== filter.bot ? filter.opponent : '';
  const games = useInfiniteQuery({
    queryKey: ['bot-round-games', tournamentId, roundNumber, bot, opponent],
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: '30' });
      if (bot) query.set('botId', bot);
      if (opponent) query.set('opponentBotId', opponent);
      if (pageParam) query.set('after', pageParam);
      return request<{ games: GameSummary[]; nextCursor: string | null }>(
        roundEndpoint(tournamentId, roundNumber) + '/games?' + query, undefined, signal);
    },
    enabled: open,
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: ({ state }) => running
      || state.data?.pages.some((page) => page.games.some((game) => game.replayAvailable === false)) ? 5000 : false,
  });
  const entries = [...new Map<string, GameSummary>(
    (games.data?.pages ?? []).flatMap((page) => page.games.map((item) => [item.id, item])),
  ).values()];
  const archetypes = new Map(lines.map((line) => [line.botId, line.archetype]));
  const options = (excluded?: string) => lines.filter((line) => line.botId !== excluded)
    .map((line) => <option key={line.botId} value={line.botId}>{line.name}</option>);
  return <section className={styles.panel} id="bot-replays" aria-labelledby="bot-replays-title">
    <div className={styles.sectionHead}>
      <h2 id="bot-replays-title">{t('botCup.games')}</h2>
      {!open && <Button onClick={() => setOpen(true)} icon={<Play size={16} />}>{t('botCup.showReplays')}</Button>}
    </div>
    <div className={styles.statisticsFilters}>
      <label>{t('botCup.bot')}<select value={bot} onChange={(event) => { setFilter({ bot: event.target.value, opponent }); setOpen(true); }}>
        <option value="">{t('botCup.anyBot')}</option>{options()}
      </select></label>
      <label>{t('botCup.opponent')}<select value={opponent} onChange={(event) => { setFilter({ bot, opponent: event.target.value }); setOpen(true); }}>
        <option value="">{t('botCup.anyOpponent')}</option>{options(bot)}
      </select></label>
    </div>
    {open && (!games.data ? games.isError
      ? <div role="alert" className={styles.actions}>{t('cup.error')} {games.error.message}
        <Button onClick={() => void games.refetch()}>{t('cup.retry')}</Button></div>
      : <p role="status">{t('cup.loading')}</p> : <>
      {entries.length ? <ul className={styles.games}>{entries.map((game) => {
        const label = <>
          <span className={styles.gameBots}>{game.bots.map((item) => <span key={item.id} data-won={game.winnerBotId === item.id || undefined}>
            <ArchetypeMark name={archetypeMarkName(item.archetype ?? archetypes.get(item.id) ?? '')} size="sm" />
            {item.name}{game.winnerBotId === item.id && <Trophy size={14} role="img" aria-label={t('botCup.won')} />}
          </span>)}</span>
          <span className={styles.gameMeta}>{t('botCup.game', { match: game.matchNumber, game: game.gameNumber })}
            {game.winnerBotId === null && <> · {t('botCup.drawn')}</>}</span>
        </>;
        return <li key={game.id}>
          {game.replayAvailable === false ? <div className={styles.pendingGame}>
            {label}<span>{t('botCup.replayPendingUpload')}</span>
          </div> : <Link to={botGameUrl(tournamentId, game.id)}>
            {label}
            {game.status === 'running' && <span className={styles.live}>{t('botCup.live')}</span>}
            <span className={styles.watch}><Play size={15} aria-hidden="true" />{t('botCup.watch')}</span>
          </Link>}
        </li>;
      })}</ul> : <p className={styles.muted}>{t('botCup.gamePending')}</p>}
      {games.hasNextPage && <div><Button busy={games.isFetchingNextPage} onClick={() => void games.fetchNextPage()}>{t('botCup.moreGames')}</Button></div>}
      {games.isFetchNextPageError && <p role="alert">{games.error?.message}</p>}
    </>)}
  </section>;
}
