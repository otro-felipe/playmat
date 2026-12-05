import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatNumber, useT } from '../i18n';
import { request } from '../tournaments/tournamentApi';
import { Button } from '../ui/Button';
import { CardPreviewName } from '../ui/CardMarkdown';
import { roundEndpoint, type CardWinratePage, type GameOutcomes, type Pairing } from './botTournamentApi';
import styles from './BotTournaments.module.css';

function sampleSize(outcomes: GameOutcomes) {
  return outcomes.wins + outcomes.losses + outcomes.draws;
}

function WinRate({ wins, total }: { wins: number; total: number }) {
  if (!total) return <span className={styles.muted}>—</span>;
  const rate = formatNumber(wins / total, { style: 'percent', maximumFractionDigits: 1 });
  return <span className={styles.winRate}><strong>{rate}</strong><small>{formatNumber(wins)}/{formatNumber(total)}</small></span>;
}

function PairingRates({ aWins, bWins, draws, total }: { aWins: number; bWins: number; draws: number; total: number }) {
  const t = useT();
  return <div className={styles.pairingRates}>
    <div><WinRate wins={aWins} total={total} /><span aria-hidden="true">·</span><WinRate wins={bWins} total={total} /></div>
    {draws > 0 && <small>{t('botCup.drawCount', { count: formatNumber(draws) })}</small>}
  </div>;
}

export function RoundPairings({ bestOf, pairings, names }: {
  bestOf: number; pairings: Pairing[]; names: ReadonlyMap<string, string>;
}) {
  const t = useT();
  const hasGameCounts = pairings.some((pair) => pair.games != null);
  const matchesHeading = bestOf === 3 ? t('botCup.bo3Wins') : t('botCup.matchWins');
  return <section className={styles.panel} aria-label={t('botCup.pairings')}>
    <h2>{t('botCup.pairings')}</h2>
    <div className={styles.tableScroll}>
      <table className={styles.statsTable}>
        <thead><tr>
          <th scope="col">{t('botCup.matchup')}</th>
          <th scope="col">{matchesHeading}</th>
          {hasGameCounts && <th scope="col">{t('botCup.gameWins')}</th>}
        </tr></thead>
        <tbody>{pairings.map(({ a, b, aWins, bWins, draws, games }) => <tr key={`${a}|${b}`}>
          <th scope="row"><span className={styles.matchupNames}>{names.get(a) ?? a} <small>vs</small> {names.get(b) ?? b}</span></th>
          <td><PairingRates aWins={aWins} bWins={bWins} draws={draws} total={aWins + bWins + draws} /></td>
          {hasGameCounts && <td>{games ? <PairingRates {...games} total={games.aWins + games.bWins + games.draws} /> : '—'}</td>}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

export function CardWinrates({ tournamentId, roundNumber, pairings, names }: {
  tournamentId: string; roundNumber: number; pairings: Pairing[]; names: ReadonlyMap<string, string>;
}) {
  const t = useT();
  const [choice, setChoice] = useState<{ bot?: string; opponent?: string }>({});
  const bots = [...new Set(pairings.flatMap(({ a, b }) => [a, b]))];
  const botId = choice.bot && bots.includes(choice.bot) ? choice.bot : bots[0];
  const opponents = [...new Set(pairings.flatMap(({ a, b }) => a === botId ? [b] : b === botId ? [a] : []))];
  const opponentBotId = choice.opponent && opponents.includes(choice.opponent) ? choice.opponent : opponents[0];
  const report = useInfiniteQuery({
    queryKey: ['bot-round-card-winrates', tournamentId, roundNumber, botId, opponentBotId],
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ botId, opponentBotId, exposure: 'opening', limit: '30' });
      if (pageParam) query.set('after', pageParam);
      return request<CardWinratePage>(roundEndpoint(tournamentId, roundNumber) + '/card-winrates?' + query, undefined, signal);
    },
    enabled: !!(botId && opponentBotId),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const cards = [...new Map(report.data?.pages.flatMap(({ cards }) => cards.map((card) => [card.name, card] as const))).values()];
  const namesFor = (ids: string[]) => ids.map((id) => <option key={id} value={id}>{names.get(id) ?? id}</option>);
  return <section className={styles.panel} aria-label={t('botCup.cardWinrates')}>
    <h2>{t('botCup.cardWinrates')}</h2>
    <div className={styles.statisticsFilters}>
      <label>{t('botCup.bot')}<select value={botId ?? ''} onChange={(event) => setChoice({ bot: event.target.value })}>
        {namesFor(bots)}
      </select></label>
      <label>{t('botCup.opponent')}<select value={opponentBotId ?? ''} onChange={(event) => setChoice({ bot: botId, opponent: event.target.value })}>
        {namesFor(opponents)}
      </select></label>
    </div>
    <p className={styles.muted}>{t('botCup.cardWinrateEvidence')}</p>
    {report.isPending && <p role="status">{t('cup.loading')}</p>}
    {report.isError && <p role="alert">{t('cup.error')} {report.error.message}</p>}
    {report.isError && !cards.length && <div><Button onClick={() => void report.refetch()}>{t('cup.retry')}</Button></div>}
    {report.isSuccess && cards.length === 0 && <p className={styles.muted}>{t('botCup.cardWinratesEmpty')}</p>}
    {!!cards.length && <div className={styles.tableScroll}>
      <table className={styles.statsTable}>
        <thead><tr>
          <th scope="col">{t('botCup.card')}</th>
          <th scope="col">{t('botCup.withCard')}</th>
          <th scope="col">{t('botCup.withoutCard')}</th>
          <th scope="col">{t('botCup.winrateDelta')}</th>
        </tr></thead>
        <tbody>{cards.map((card) => {
          const withTotal = sampleSize(card.with);
          const withoutTotal = sampleSize(card.without);
          const delta = withTotal && withoutTotal ? (card.with.wins / withTotal - card.without.wins / withoutTotal) * 100 : null;
          const unknown = card.unknown ? sampleSize(card.unknown) : 0;
          return <tr key={card.name}>
            <th scope="row"><CardPreviewName card={{ name: card.name }} />
              {unknown > 0 && <small className={styles.unsampled}>{t('botCup.cardWinratesUnknown', { count: formatNumber(unknown) })}</small>}
            </th>
            <td><WinRate wins={card.with.wins} total={withTotal} /></td>
            <td><WinRate wins={card.without.wins} total={withoutTotal} /></td>
            <td><span data-change={delta && delta > 0 ? 'added' : delta && delta < 0 ? 'removed' : undefined}>
              {delta !== null ? t('botCup.points', { value: formatNumber(delta, { maximumFractionDigits: 1, signDisplay: 'exceptZero' }) }) : '—'}
            </span></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {report.hasNextPage && <div><Button busy={report.isFetchingNextPage} onClick={() => void report.fetchNextPage()}>
      {t('botCup.moreCards')}
    </Button></div>}
  </section>;
}
