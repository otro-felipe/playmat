import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, ChevronRight, ExternalLink, Layers, ListChecks, Star, Swords } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { registerMessages, useI18n, useT, type Translate } from '../i18n';
import messages from '../i18n/en/events';
import { request, tournamentApi, tournamentPath } from '../tournaments/tournamentApi';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';
import { ArchetypeMark } from '../ui/Archetype';
import { archetypeIdentity, archetypeStyle } from '../ui/archetypeIdentity';
import { DeckListView } from '../ui/DeckListView';
import { CardPreviewName } from '../ui/CardMarkdown';
import { Percentage } from '../history/Percentage';
import styles from './PublicStatistics.module.css';

registerMessages(messages);

type Group = 'archetype' | 'deck';
type Measure = 'matches' | 'games';
const measures: Measure[] = ['matches', 'games'];
type GameFilter = 'sideboard' | 'excludeTimedDraws';
type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export type StatisticsRow = {
  id: string;
  name: string | null;
  format: string;
  colors: Color[] | null;
  unidentified?: boolean;
  /** a deck's archetype, which names an otherwise unnamed list */
  archetype?: string | null;
  /** MTGTop8's page for a canonical archetype */
  source?: string | null;
  n: number;
  wins: number;
  draws: number;
  losses: number;
  games?: number;
  gameWins?: number;
  mulliganKnown?: number;
  mulligans?: number;
  keptGames?: number;
  keptWins?: number;
  mulliganGames?: number;
  mulliganWins?: number;
  timedGames?: number;
  durationMs?: number;
};
type Row = StatisticsRow;
type DeckList = { kind: 'deck'; main: { name: string; amount: number }[]; sideboard: { name: string; amount: number }[] };
type CommonCards = {
  kind: 'archetype';
  lists: number;
  main: { name: string; lists: number; copies: number }[];
  sideboard: { name: string; lists: number; copies: number }[];
};
type Hands = {
  /** games with a recorded kept hand, and how many of them were won */
  games: number;
  wins: number;
  mulligans?: { count: number; games: number; wins: number }[];
  cards: { name: string; games: number; wins: number }[];
};
type Statistics = {
  tournamentName: string | null;
  formats: string[];
  /** the format the figures belong to; the server picks the busiest one when none is requested */
  format?: string | null;
  matches: number;
  games?: number;
  /** match participations of unclassified archetypes or unidentified lists, left out of the ranking */
  unclassified?: number;
  rows: Row[];
  selected: (Row & { matchups: Row[]; list?: DeckList | CommonCards | null; hands?: Hands }) | null;
};
type SortKey = 'name' | 'n' | 'games' | 'winrate' | 'gamerate' | 'mulligan' | 'duration';
const sortKeys: Record<Measure, SortKey[]> = {
  matches: ['name', 'n', 'winrate'],
  games: ['name', 'games', 'gamerate', 'mulligan', 'duration'],
};
const defaultSort: Record<Measure, SortKey> = { matches: 'n', games: 'games' };
type View = 'matchups' | 'hands' | 'list';
const views: View[] = ['matchups', 'hands', 'list'];

function setOptionalParam(query: URLSearchParams, key: string, value?: string) {
  if (value) query.set(key, value);
  else query.delete(key);
}

const ratio = (part: number | undefined, whole: number | undefined) => (whole ? (part ?? 0) / whole : null);
const mulliganRate = (row: Row) => ratio(row.mulliganGames, row.mulliganKnown);
const averageGameMs = (row: Row) => ratio(row.durationMs, row.timedGames);
const gameRate = (row: Row) => (row.gameWins == null ? null : ratio(row.gameWins, row.games));
const sampleCount = (row: Row, measure: Measure) => measure === 'games' ? (row.games ?? 0) : row.n;
const sampleWins = (row: Row, measure: Measure) => measure === 'games' ? row.gameWins : row.wins;
const sampleUnit = (measure: Measure) => measure === 'games' ? 'stats.gamesUnit' : 'stats.matchesUnit';

/** Wilson score interval at 95 %: how far a win rate could move with more data. */
function wilson(wins: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.959964;
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, centre - margin), Math.min(1, centre + margin)];
}

/** The strongest row is the one whose win rate is highest even at the low end of its interval. */
function strongest(rows: Row[], measure: Measure): { row: Row; count: number; wins: number; interval: [number, number] } | null {
  let best: ReturnType<typeof strongest> = null;
  for (const row of rows) {
    const wins = sampleWins(row, measure);
    const count = sampleCount(row, measure);
    if (wins == null) continue;
    const interval = wilson(wins, count);
    if (!interval) continue;
    if (!best || interval[0] > best.interval[0] || (interval[0] === best.interval[0] && count > best.count))
      best = { row, count, wins, interval };
  }
  return best;
}

/** The archetype a row is drawn as: its own name, or a deck's archetype. */
function RowMark({ row, group, size = 'sm', decorative }: { row: Row; group: Group; size?: 'sm' | 'md' | 'lg' | 'xl'; decorative?: boolean }) {
  const t = useT();
  const label = (palette: Color[] | null) => {
    const names = !palette ? t('stats.unknownColors') : palette.length ? palette.map((c) => t(`stats.color.${c}`)).join(', ') : t('stats.colorless');
    return t(group === 'deck' ? 'stats.paletteDeck' : 'stats.paletteArchetype', { colors: names });
  };
  return <ArchetypeMark name={group === 'deck' ? row.archetype : row.name} colors={row.colors} size={size}
    label={decorative ? undefined : label} />;
}

const rowColors = (row: Row, group: Group) => archetypeIdentity(group === 'deck' ? row.archetype : row.name, row.colors).colors;

function displayNames(rows: Row[], group: Group, t: Translate): Map<string, string> {
  const labels = new Map<string, string>();
  const decks = new Map<string, Row[]>();
  for (const row of new Map(rows.map((row) => [row.id, row])).values()) {
    if (group === 'archetype') {
      labels.set(row.id, row.name || t('stats.unclassified'));
      continue;
    }
    if (row.unidentified) {
      labels.set(row.id, t('stats.unidentified'));
      continue;
    }
    const key = JSON.stringify([row.format, row.name ?? row.archetype ?? null, !row.name]);
    const siblings = decks.get(key);
    if (siblings) siblings.push(row);
    else decks.set(key, [row]);
  }
  for (const siblings of decks.values()) {
    const first = siblings[0];
    if (first.name && siblings.length === 1) {
      labels.set(first.id, first.name);
      continue;
    }
    let length = 6;
    while (new Set(siblings.map((row) => row.id.slice(-length))).size < siblings.length) length++;
    for (const row of siblings)
      labels.set(row.id, `${row.name || row.archetype || t('stats.anonymous')} · ${row.id.slice(-length)}`);
  }
  return labels;
}

function SplitBar({ row }: { row: Row }) {
  return (
    <span aria-hidden="true" className={styles.bar}>
      <i style={{ flexGrow: row.wins }} />
      <i style={{ flexGrow: row.draws }} />
      <i style={{ flexGrow: row.losses }} />
    </span>
  );
}

/** Game length for a table cell: minutes, or hours and minutes. */
function formatDuration(ms: number | null): string {
  if (ms == null) return '—';
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

function useFormats() {
  const locale = useI18n((s) => s.locale);
  return {
    counts: new Intl.NumberFormat(locale),
    rates: new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }),
    whole: new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }),
    decimals: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }),
    points: new Intl.NumberFormat(locale, { maximumFractionDigits: 1, signDisplay: 'exceptZero' }),
  };
}

function sortValue(row: Row, key: SortKey, names: Map<string, string>): number | string | null {
  switch (key) {
    case 'name':
      return names.get(row.id) ?? '';
    case 'n':
      return row.n;
    case 'games':
      return row.games ?? null;
    case 'winrate':
      return ratio(row.wins, row.n);
    case 'gamerate':
      return gameRate(row);
    case 'mulligan':
      return mulliganRate(row);
    case 'duration':
      return averageGameMs(row);
  }
}

/** Unknown values sort last in either direction; ties keep the server's order. */
function sortRows(rows: Row[], key: SortKey, descending: boolean, names: Map<string, string>): Row[] {
  return rows
    .map((row, index) => ({ row, index, value: sortValue(row, key, names) }))
    .sort((a, b) => {
      if (a.value == null || b.value == null) return a.value == null ? (b.value == null ? a.index - b.index : 1) : -1;
      const order = typeof a.value === 'string' ? a.value.localeCompare(String(b.value)) : a.value - (b.value as number);
      return (descending ? -order : order) || a.index - b.index;
    })
    .map(({ row }) => row);
}

function SortHeader({
  column,
  label,
  long,
  sort,
  descending,
  href,
  className,
}: {
  column: SortKey;
  label: ReactNode;
  long: string;
  sort: SortKey;
  descending: boolean;
  href: (column: SortKey, descending: boolean) => string;
  className?: string;
}) {
  const t = useT();
  const active = sort === column;
  // A fresh numeric column starts from the highest value; names start from A.
  const next = active ? !descending : column !== 'name';
  return (
    <th scope="col" className={className} aria-sort={active ? (descending ? 'descending' : 'ascending') : undefined}>
      <Link
        className={styles.sort}
        to={href(column, next)}
        replace
        preventScrollReset
        title={long}
        aria-label={t('stats.sortBy', { column: long })}
      >
        {label}
        {active && (descending ? <ArrowDown size={13} aria-hidden="true" /> : <ArrowUp size={13} aria-hidden="true" />)}
      </Link>
    </th>
  );
}

function WinRate({ row }: { row: Row }) {
  const t = useT();
  const { whole } = useFormats();
  const interval = wilson(row.wins, row.n);
  if (!interval) return <>—</>;
  const range = `${whole.format(interval[0])}–${whole.format(interval[1])}`;
  return (
    <>
      <Percentage count={row.wins} total={row.n} />
      <small className={styles.interval} title={t('stats.intervalLong')}>
        {range}
      </small>
    </>
  );
}

function ResultTable({
  rows,
  names,
  heading,
  destination,
  selected,
  group,
  measure,
  sort,
  descending,
  sortHref,
}: {
  rows: Row[];
  names: Map<string, string>;
  heading: string;
  destination: (id: string) => string;
  /** the row whose matchups these are: each row then reads "vs {opponent}" */
  selected?: Row;
  group: Group;
  measure: Measure;
  sort: SortKey;
  descending: boolean;
  sortHref: (column: SortKey, descending: boolean) => string;
}) {
  const t = useT();
  const { counts, rates } = useFormats();
  const header = { sort, descending, href: sortHref };
  const mine = selected ? rowColors(selected, group) : null;
  const byGame = measure === 'games';
  return (
    <div className={styles.tableScroll} data-measure={measure}>
      <table className={styles.table} aria-label={heading}>
        <thead>
          <tr>
            <SortHeader column="name" label={heading} long={heading} {...header} />
            {byGame ? (
              <>
                <SortHeader column="games" className={styles.numeric} label={t('stats.gamesShort')} long={t('stats.gamesLong')} {...header} />
                <SortHeader column="gamerate" className={styles.numeric} label={t('stats.winRate')} long={t('stats.gameRateLong')} {...header} />
                <SortHeader column="mulligan" className={styles.numeric} label={t('stats.mulligan')} long={t('stats.mulliganLong')} {...header} />
                <SortHeader column="duration" className={styles.numeric} label={t('stats.duration')} long={t('stats.durationLong')} {...header} />
              </>
            ) : (
              <>
                <SortHeader column="n" className={styles.numeric} label={t('stats.matchesShort')} long={t('stats.matchesLong')} {...header} />
                <th scope="col" className={styles.record}>
                  <abbr title={t('stats.recordLong')}>{t('stats.record')}</abbr>
                </th>
                <SortHeader column="winrate" className={styles.numeric} label={t('stats.winRate')} long={t('stats.winRateLong')} {...header} />
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const mulligan = mulliganRate(row);
            const games = gameRate(row);
            const mirror = row.id === selected?.id;
            const name = names.get(row.id);
            return (
              <tr key={row.id} style={archetypeStyle(mine ?? rowColors(row, group), selected ? rowColors(row, group) : undefined)}
                data-matchup={selected ? '' : undefined}>
                <th scope="row">
                  <span className={styles.rowName}>
                    <RowMark row={row} group={group} />
                    {mirror ? (
                      <span className={styles.mirror}>{t('stats.versus', { name: name ?? '' })} · {t('stats.mirror')}</span>
                    ) : (
                      <Link id={'stats-row-' + row.id} className={styles.rowLink} to={destination(row.id)}>
                        <span>{selected ? t('stats.versus', { name: name ?? '' }) : name}</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </Link>
                    )}
                  </span>
                </th>
                <td className={styles.numeric}>{counts.format(sampleCount(row, measure))}</td>
                {byGame ? (
                  <>
                    <td className={styles.rate}>{games == null ? '—' : <Percentage count={row.gameWins ?? 0} total={row.games ?? 0} />}</td>
                    <td className={styles.numeric} title={row.mulliganKnown ? t('stats.handSample', { count: row.mulliganKnown }) : undefined}>
                      {mulligan == null ? '—' : rates.format(mulligan)}
                    </td>
                    <td className={styles.numeric}>{formatDuration(averageGameMs(row))}</td>
                  </>
                ) : (
                  <>
                    <td className={styles.record}>
                      <span className={styles.recordText} role="img" aria-label={t('stats.results', { w: row.wins, d: row.draws, l: row.losses })}>
                        <b>{counts.format(row.wins)}</b>
                        <span>–</span>
                        <b>{counts.format(row.draws)}</b>
                        <span>–</span>
                        <b>{counts.format(row.losses)}</b>
                      </span>
                      <SplitBar row={row} />
                    </td>
                    <td className={styles.rate}><WinRate row={row} /></td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Answers on top of the ranking: which row is strongest, and how much data there is. Popularity is not shown: agents pick their decks. */
function Highlights({
  data,
  names,
  group,
  measure,
  destination,
  goodQuality,
  gameFiltered,
}: {
  data: Statistics;
  names: Map<string, string>;
  group: Group;
  measure: Measure;
  destination: (id: string) => string;
  goodQuality: boolean;
  gameFiltered: boolean;
}) {
  const t = useT();
  const { counts, whole } = useFormats();
  const rows = (data.rows ?? []).filter((row) => sampleCount(row, measure) > 0);
  if (!rows.length) return null;
  const byGame = measure === 'games';
  const total = byGame ? data.games ?? 0 : data.matches;
  const unclassified = byGame ? 0 : data.unclassified ?? 0;
  const best = strongest(rows, measure);
  const sampleLabel = goodQuality
    ? <><Star size={13} aria-hidden="true" fill="currentColor" className={styles.star} /> {t(byGame ? 'stats.qualityOnlyShort' : 'stats.goodQualityShort')}</>
    : byGame && !gameFiltered && t('stats.allGamesShort');
  return (
    <section className={styles.highlights} aria-label={t('stats.highlights')}>
      {best && (
        <article className={`${styles.highlight} ${styles.best}`} style={archetypeStyle(rowColors(best.row, group))}>
          <h3>{t(group === 'deck' ? 'stats.strongestDeck' : 'stats.strongestArchetype')}</h3>
          <Link to={destination(best.row.id)} className={styles.highlightName}>
            <RowMark row={best.row} group={group} size="lg" decorative />
            <span>{names.get(best.row.id)}</span>
          </Link>
          <p className={styles.highlightValue}>
            <strong>
              <Percentage count={best.wins} total={best.count} />
            </strong>{' '}
            {t(byGame ? 'stats.gameWins' : 'stats.matchWins')}
          </p>
          <p className={styles.highlightNote}>
            {t('stats.strongestBasis', {
              low: whole.format(best.interval[0]), high: whole.format(best.interval[1]),
              n: counts.format(best.count), unit: t(sampleUnit(measure), { count: best.count }),
            })}
          </p>
        </article>
      )}
      <article className={styles.highlight}>
        <h3>{t('stats.dataTitle')}</h3>
        <dl className={styles.sample}>
          <div><dt>{t(sampleUnit(measure), { count: total })}</dt><dd>{counts.format(total)}</dd></div>
          <div><dt>{t(group === 'deck' ? 'stats.decks' : 'stats.archetypes')}</dt><dd>{counts.format(rows.length)}</dd></div>
        </dl>
        {(sampleLabel || unclassified > 0) && (
          <p className={styles.highlightNote}>
            {sampleLabel}
            {unclassified > 0 && <>{sampleLabel && ' · '}{t('stats.hiddenRows', { count: unclassified })}</>}
          </p>
        )}
      </article>
    </section>
  );
}

/** Headline figures of one archetype or deck. */
function Summary({ row, measure }: { row: Row; measure: Measure }) {
  const t = useT();
  const { counts, whole } = useFormats();
  if (measure === 'games') return (
    <dl className={styles.kpis} aria-label={t('stats.summary')}>
      <div>
        <dt>{t('stats.gamesLong')}</dt>
        <dd>{counts.format(row.games ?? 0)}</dd>
      </div>
      <div>
        <dt>{t('stats.gameRateLong')}</dt>
        <dd>{gameRate(row) == null ? '—' : <Percentage count={row.gameWins ?? 0} total={row.games ?? 0} />}</dd>
      </div>
      <div>
        <dt>{t('stats.durationLong')}</dt>
        <dd>{formatDuration(averageGameMs(row))}</dd>
      </div>
    </dl>
  );
  const interval = wilson(row.wins, row.n);
  return (
    <dl className={styles.kpis} aria-label={t('stats.summary')}>
      <div>
        <dt>{t('stats.winRateLong')}</dt>
        <dd>
          <Percentage count={row.wins} total={row.n} />
          {interval && <small>{t('stats.interval', { range: `${whole.format(interval[0])}–${whole.format(interval[1])}` })}</small>}
        </dd>
      </div>
      <div>
        <dt>{t('stats.matchesLong')}</dt>
        <dd>
          {counts.format(row.n)}
          <small>{t('stats.results', { w: row.wins, d: row.draws, l: row.losses })}</small>
        </dd>
      </div>
    </dl>
  );
}

function Fraction({ count, total }: { count: number; total: number }) {
  const { counts } = useFormats();
  return (
    <>
      <Percentage count={count} total={total} />{' '}
      <small>
        ({counts.format(count)}/{counts.format(total)})
      </small>
    </>
  );
}

/**
 * Mulligans and kept opening hands, in the same shape as a player's own deck analysis:
 * results by number of mulligans, and each card's win rate with and without it in the kept hand.
 */
function MulliganSection({ row, hands, Section }: { row: Row; hands: Hands | undefined; Section: 'h2' | 'h3' }) {
  const t = useT();
  const { counts, rates, decimals, points } = useFormats();
  const rate = mulliganRate(row);
  const average = ratio(row.mulligans, row.mulliganKnown);
  const baseline = hands?.games ? hands.wins / hands.games : null;
  // Very small samples swing wildly. Prefer cards seen in at least three hands when there are any.
  const minimum = hands?.cards.some((card) => card.games >= 3) ? 3 : 1;
  const cards = (hands?.cards ?? [])
    .filter((card) => card.games >= minimum)
    .sort((a, b) => b.wins / b.games - a.wins / a.games || b.games - a.games || a.name.localeCompare(b.name));
  const buckets = hands?.mulligans ?? [];
  const cardsTitle = t('stats.cardsTitle');
  const mulligansTitle = t('stats.byMulligans');
  return (
    <section id="stats-cards" className={styles.section} aria-labelledby="stats-cards-heading">
      <Section id="stats-cards-heading">{t('stats.mulliganTitle')}</Section>
      {row.mulliganKnown ? (
        <p className={styles.perspective}>
          {t('stats.mulliganLine', {
            rate: rate == null ? '—' : rates.format(rate),
            average: average == null ? '—' : decimals.format(average),
            count: counts.format(row.mulliganKnown),
          })}
        </p>
      ) : (
        <p className={styles.state}>{t('stats.noHands')}</p>
      )}
      <div className={styles.panels}>
        <section className={styles.panel} aria-label={mulligansTitle}>
          <h4>{mulligansTitle}</h4>
          {buckets.length ? (
            <table className={[styles.table, styles.cardTable].join(' ')} aria-label={mulligansTitle}>
              <thead>
                <tr>
                  <th scope="col">{t('stats.mulligan')}</th>
                  <th scope="col" className={styles.numeric}>
                    {t('stats.gamesWon')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {buckets.map((bucket) => (
                  <tr key={bucket.count}>
                    <th scope="row">
                      {bucket.count === 0
                        ? t('stats.keptSevenShort')
                        : t('stats.mulliganCount', { count: bucket.count, plus: bucket.count >= 3 ? '+' : '' })}
                    </th>
                    <td className={styles.numeric}>
                      <Fraction count={bucket.wins} total={bucket.games} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={styles.note}>{t('stats.noHands')}</p>
          )}
        </section>
        <section className={styles.panel} aria-label={cardsTitle}>
          <h4>{cardsTitle}</h4>
          {!hands?.games || baseline == null ? (
            <p className={styles.note}>{t('stats.noCardHands')}</p>
          ) : (
            <>
              <p className={styles.note}>
                {t('stats.cardsBaseline', { rate: rates.format(baseline), count: counts.format(hands.games) })}
              </p>
              <div className={styles.tableScroll}>
                <table className={[styles.table, styles.cardTable].join(' ')} aria-label={cardsTitle}>
                  <thead>
                    <tr>
                      <th scope="col">{t('stats.card')}</th>
                      <th scope="col" className={styles.numeric}>
                        {t('stats.withCard')}
                      </th>
                      <th scope="col" className={styles.numeric}>
                        {t('stats.withoutCard')}
                      </th>
                      <th scope="col" className={styles.numeric}>
                        <abbr title={t('stats.deltaLong')}>{t('stats.delta')}</abbr>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {cards.map((card) => {
                      const otherGames = hands.games - card.games;
                      const otherWins = hands.wins - card.wins;
                      const delta = (card.wins / card.games - baseline) * 100;
                      return (
                        <tr key={card.name}>
                          <th scope="row">
                            <CardPreviewName card={{ name: card.name }} />
                          </th>
                          <td className={styles.numeric}>
                            <Fraction count={card.wins} total={card.games} />
                          </td>
                          <td className={styles.numeric}>
                            <Fraction count={otherWins} total={otherGames} />
                          </td>
                          <td className={[styles.numeric, delta > 0 ? styles.up : delta < 0 ? styles.down : ''].join(' ')}>
                            {points.format(delta)} pp
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className={styles.note}>{t('stats.cardsNote', { minimum })}</p>
            </>
          )}
        </section>
      </div>
    </section>
  );
}

/** The exact list of a deck, or the cards most lists of an archetype share. */
function ListSection({ list, group, Section }: { list: DeckList | CommonCards | null | undefined; group: Group; Section: 'h2' | 'h3' }) {
  const t = useT();
  const { whole, decimals } = useFormats();
  const title = t(group === 'deck' ? 'stats.listTitle' : 'stats.commonTitle');
  const share = (card: { lists: number; copies: number }, lists: number) => (
    <span title={t('stats.commonCardHint', { lists: card.lists, total: lists })}>{whole.format(card.lists / lists)}</span>
  );
  return (
    <section className={styles.section} aria-labelledby="stats-list-heading">
      <Section id="stats-list-heading" className={styles.visuallyHidden}>{title}</Section>
      {!list ? (
        <p className={styles.state}>{t('stats.noList')}</p>
      ) : list.kind === 'deck' ? (
        <DeckListView label={title} main={list.main} sideboard={list.sideboard} />
      ) : (
        <>
          <p className={styles.perspective}>{t('stats.commonIntro', { count: list.lists })}</p>
          <DeckListView label={title} counted={false}
            main={list.main.map((card) => ({ name: card.name, amount: decimals.format(card.copies), note: share(card, list.lists) }))}
            sideboard={list.sideboard.map((card) => ({ name: card.name, amount: decimals.format(card.copies), note: share(card, list.lists) }))} />
        </>
      )}
    </section>
  );
}

/**
 * Results grouped by archetype or deck, with their matchups, opening-hand cards and lists.
 * The global page and a tournament's statistics tab share it; `path` and `scope` keep its links on that page.
 */
export function StatisticsPanel({
  tournamentId,
  path,
  scope,
  headingLevel = 1,
}: {
  tournamentId?: string;
  path: string;
  /** query parameters that keep the panel's page, e.g. the tournament tab */
  scope?: Record<string, string>;
  headingLevel?: 1 | 2;
}) {
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastView = useRef<{ key: string; scope: string; selection: string; origin: string } | null>(null);
  const sideboardDescription = useId();
  const t = useT();
  const { counts } = useFormats();
  const [search, setSearch] = useSearchParams();
  const group: Group = search.get('group') === 'deck' ? 'deck' : 'archetype';
  const format = search.get('format') || '';
  const goodQuality = search.get('goodQuality') === 'true';
  const requestedSideboard = search.get('sideboard');
  const sideboard = requestedSideboard === 'with' || requestedSideboard === 'without' ? requestedSideboard : '';
  const excludeTimedDraws = search.get('excludeTimedDraws') === 'true';
  const selection = search.get('selected') || '';
  const requestedSort = search.get('sort') as SortKey;
  const requestedView = search.get('view') as View;
  const savedView: View = views.includes(requestedView) ? requestedView : 'matchups';
  const requestedMeasure = search.get('measure');
  // Older links predate the tabs. A game-specific view, filter or sort keeps its meaning.
  const legacyGameLink = sideboard || excludeTimedDraws || savedView === 'hands'
    || (requestedSort !== 'name' && sortKeys.games.includes(requestedSort));
  const measure: Measure = requestedMeasure === 'matches' ? 'matches'
    : requestedMeasure === 'games' || legacyGameLink ? 'games' : 'matches';
  const byGame = measure === 'games';
  const sort = sortKeys[measure].includes(requestedSort) ? requestedSort : defaultSort[measure];
  const descending = (!requestedSort || requestedSort === sort) ? search.get('dir') !== 'asc' : true;
  const view = !byGame && savedView === 'hands' ? 'matchups' : savedView;
  const endpoint = tournamentId
    ? tournamentApi + '/' + encodeURIComponent(tournamentId) + '/statistics'
    : '/api/playtesting/statistics';
  function params({
    nextGroup = group, nextFormat = format, selected, order = [sort, descending],
    nextView = 'matchups', quality = goodQuality, nextMeasure = measure,
  }: {
    nextGroup?: Group;
    nextFormat?: string;
    selected?: string;
    order?: [SortKey, boolean];
    nextView?: View;
    quality?: boolean;
    nextMeasure?: Measure;
  }) {
    const query = new URLSearchParams(scope);
    for (const [key, value] of search) {
      if (!scope || !Object.hasOwn(scope, key)) query.append(key, value);
    }
    query.set('group', nextGroup);
    setOptionalParam(query, 'format', nextFormat);
    setOptionalParam(query, 'selected', selected);
    setOptionalParam(query, 'view', selected && nextView !== 'matchups' ? nextView : undefined);
    setOptionalParam(query, 'goodQuality', quality ? 'true' : undefined);
    setOptionalParam(query, 'measure', nextMeasure === 'games' || byGame || requestedMeasure === 'matches' ? nextMeasure : undefined);
    const customSort = sortKeys[nextMeasure].includes(order[0]) && (order[0] !== defaultSort[nextMeasure] || !order[1]);
    setOptionalParam(query, 'sort', customSort ? order[0] : undefined);
    setOptionalParam(query, 'dir', customSort ? (order[1] ? 'desc' : 'asc') : undefined);
    return query;
  }
  function changeGameFilter(filter: GameFilter, value?: string) {
    setSearch((previous) => {
      const query = new URLSearchParams(previous);
      setOptionalParam(query, filter, value);
      return query;
    }, { preventScrollReset: true });
  }
  const api = new URLSearchParams({ group });
  if (format) api.set('format', format);
  if (goodQuality) api.set('goodQuality', 'true');
  if (byGame && sideboard) api.set('sideboard', sideboard);
  if (byGame && excludeTimedDraws) api.set('excludeTimedDraws', 'true');
  const viewScope = measure + ':' + endpoint + '?' + api.toString();
  if (selection) api.set('selected', selection);
  const query = api.toString();
  const stats = useQuery({
    queryKey: [endpoint, query],
    queryFn: ({ signal }) => request<Statistics>(endpoint + '?' + query, undefined, signal),
  });
  const data = stats.data;
  const detail = data?.selected;
  const shownFormat = format || data?.format || '';
  const link = (g: Group, selected?: string) => path + '?' + params({ nextGroup: g, selected });
  const selectedView = { selected: selection, nextView: savedView };
  const sortHref = (key: SortKey, down: boolean) => path + '?' + params({ ...selectedView, order: [key, down] });
  const viewHref = (next: View) => path + '?' + params({ selected: selection, nextView: next, nextMeasure: next === 'hands' ? 'games' : measure });
  const qualityHref = (on: boolean) => path + '?' + params({ ...selectedView, quality: on });
  const measureHref = (nextMeasure: Measure) => path + '?' + params({ ...selectedView, nextMeasure });
  const groupName = t(group === 'deck' ? 'stats.decks' : 'stats.archetypes');
  const names = displayNames(detail ? [...(data?.rows ?? []), detail, ...detail.matchups] : (data?.rows ?? []), group, t);
  const title = detail ? names.get(detail.id) : t(tournamentId ? 'stats.tournamentTitle' : 'stats.globalTitle');
  const measuredRows = (detail ? detail.matchups : data?.rows ?? []).filter((row) => sampleCount(row, measure) > 0);
  const tableRows = sortRows(measuredRows, sort, descending, names);
  const label = detail ? t('stats.opponent') : t(group === 'deck' ? 'stats.deck' : 'stats.archetype');
  const unavailable = !!selection && !!data && !detail;
  useEffect(() => {
    // The target may arrive asynchronously. Focus once per navigation, never on a background refetch.
    const previous = lastView.current;
    if (!data || previous?.key === location.key) return;
    const returning = previous?.scope === viewScope && !!previous.selection;
    const origin = returning ? previous.origin : selection;
    if (selection) {
      if (previous?.selection !== selection) heading.current?.focus();
    }
    else if (returning) document.getElementById('stats-row-' + origin)?.focus();
    lastView.current = { key: location.key, scope: viewScope, selection, origin };
  }, [data, location.key, viewScope, selection]);
  const Title = headingLevel === 1 ? 'h1' : 'h2';
  const Section = headingLevel === 1 ? 'h2' : 'h3';
  const formats = Array.from(new Set([...(data?.formats ?? []), ...(shownFormat ? [shownFormat] : [])]));
  const viewIcons = { matchups: Swords, hands: ListChecks, list: Layers } as const;
  const viewLabel = (v: View) => t(v === 'matchups' ? 'stats.matchups' : v === 'hands' ? 'stats.mulliganTitle' : group === 'deck' ? 'stats.listTitle' : 'stats.commonTitle');
  const total = (byGame ? data?.games : data?.matches) ?? 0;
  return (
    <>
      <nav className={styles.viewTabs} aria-label={t('stats.measure')}>
        {measures.map((m) => (
          <Link key={m} to={measureHref(m)} preventScrollReset aria-current={m === measure ? 'page' : undefined}>
            {t(m === 'matches' ? 'stats.matchesShort' : 'stats.gamesShort')}
          </Link>
        ))}
      </nav>
      <div className={styles.topBar}>
        <nav className={styles.tabs} aria-label={t('stats.grouping')}>
          {(['archetype', 'deck'] as const).map((g) => (
            <Link key={g} to={link(g)} aria-current={g === group ? 'page' : undefined}>
              {t(g === 'deck' ? 'stats.decks' : 'stats.archetypes')}
            </Link>
          ))}
        </nav>
        <div className={styles.filters}>
          <div className={styles.segmented} role="group" aria-label={t(byGame ? 'stats.sampleFilter' : 'stats.matchesFilter')}>
            <Link to={qualityHref(false)} replace preventScrollReset aria-pressed={!goodQuality} className={styles.segment}>
              {t(byGame ? 'stats.allGames' : 'stats.allMatches')}
            </Link>
            <Link to={qualityHref(true)} replace preventScrollReset aria-pressed={goodQuality} className={styles.segment}
              title={t('stats.qualitySampleNote')}>
              <Star size={14} aria-hidden="true" fill={goodQuality ? 'currentColor' : 'none'} />
              {t('stats.goodQualityShort')}
            </Link>
          </div>
          <label className={styles.format}>
            <span>{t('stats.format')}</span>
            <select value={shownFormat} onChange={(e) => setSearch(params({ nextFormat: e.currentTarget.value }))}>
              {(tournamentId || !formats.length) && <option value="">{t('stats.allFormats')}</option>}
              {formats.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {byGame && <div className={styles.gameFilters} role="group" aria-label={t('stats.gameFilters')}>
        <label className={styles.format}>
          <span>{t('stats.sideboardFilter')}</span>
          <select value={sideboard} aria-describedby={sideboardDescription}
            onChange={(e) => changeGameFilter('sideboard', e.currentTarget.value)}>
            <option value="">{t('stats.sideboardAll')}</option>
            <option value="with">{t('stats.sideboardWith')}</option>
            <option value="without">{t('stats.sideboardWithout')}</option>
          </select>
        </label>
        <span id={sideboardDescription} className={styles.visuallyHidden}>{t('stats.sideboardScope')}</span>
        <Switch checked={excludeTimedDraws} label={t('stats.excludeTimedDraws')}
          onCheckedChange={(checked) => changeGameFilter('excludeTimedDraws', checked ? 'true' : undefined)} />
      </div>}
      <header className={[styles.hero, headingLevel === 2 ? styles.compact : '', detail ? styles.detailHero : ''].join(' ')}
        style={detail ? archetypeStyle(rowColors(detail, group)) : undefined}>
        {(detail || unavailable) && (
          <Link className={styles.parentLink} to={link(group)}>
            <ArrowLeft size={14} aria-hidden="true" />
            {t('stats.backGroups', { group: groupName })}
          </Link>
        )}
        {detail ? (
          <div className={styles.detailTitle}>
            <RowMark row={detail} group={group} size="xl" />
            <div>
              <Title ref={heading} tabIndex={-1}>{title}</Title>
              <div className={styles.meta}>
                <span>{detail.format}</span>
                {group === 'deck' && detail.archetype && <span>{detail.archetype}</span>}
                {goodQuality && <span className={styles.qualityChip}><Star size={12} aria-hidden="true" fill="currentColor" />{t('stats.goodQualityShort')}</span>}
                {detail.source && (
                  <a className={styles.source} href={detail.source} target="_blank" rel="noopener noreferrer">
                    {t('stats.source')}
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          </div>
        ) : (
          <>
            <Title ref={heading} tabIndex={-1}>{title}</Title>
            {data && !unavailable && (
              <p className={styles.subtitle}>
                {t('stats.subtitle', {
                  format: shownFormat || t('stats.allFormats'),
                  n: counts.format(total),
                  unit: t(sampleUnit(measure), { count: total }),
                })}
              </p>
            )}
          </>
        )}
        {detail && <Summary row={detail} measure={measure} />}
      </header>
      {stats.isPending ? (
        <p role="status" className={styles.state}>
          {t('cup.loading')}
        </p>
      ) : stats.isError ? (
        <div role="alert" className={styles.state}>
          <p>{t('stats.loadError')}</p>
          <Button onClick={() => void stats.refetch()}>{t('cup.retry')}</Button>
        </div>
      ) : unavailable ? (
        <p className={styles.state}>{t('stats.unavailable')}</p>
      ) : detail ? (
        <>
          <nav className={styles.viewTabs} aria-label={t('stats.sections')}>
            {views.map((v) => {
              const Icon = viewIcons[v];
              return (
                <Link key={v} to={viewHref(v)} replace preventScrollReset aria-current={v === view ? 'page' : undefined}>
                  <Icon size={16} aria-hidden="true" />
                  {viewLabel(v)}
                </Link>
              );
            })}
          </nav>
          {view === 'matchups' && (
            <section className={styles.section} aria-label={t('stats.matchups')}>
              <p className={styles.perspective}>{t('stats.perspective', { name: title ?? '' })}</p>
              {tableRows.length ? (
                <ResultTable
                  rows={tableRows}
                  names={names}
                  heading={label}
                  group={group}
                  measure={measure}
                  selected={detail}
                  destination={(selected) => link(group, selected)}
                  sort={sort}
                  descending={descending}
                  sortHref={sortHref}
                />
              ) : (
                <p className={styles.state}>{t('stats.emptyOpponents')}</p>
              )}
            </section>
          )}
          {view === 'hands' && <MulliganSection row={detail} hands={detail.hands} Section={Section} />}
          {view === 'list' && <ListSection list={detail.list} group={group} Section={Section} />}
        </>
      ) : (
        <section className={styles.results}>
          {data && <Highlights data={data} names={names} group={group} measure={measure} destination={(selected) => link(group, selected)}
            goodQuality={goodQuality} gameFiltered={!!sideboard || excludeTimedDraws} />}
          <Section>{t('stats.ranking')}</Section>
          {tableRows.length ? (
            <>
              <ResultTable
                rows={tableRows}
                names={names}
                heading={label}
                group={group}
                measure={measure}
                destination={(selected) => link(group, selected)}
                sort={sort}
                descending={descending}
                sortHref={sortHref}
              />
              <p className={styles.note}>{t(byGame ? 'stats.gameSampleNote' : 'stats.sampleNote')}</p>
            </>
          ) : (
            <p className={styles.state}>{t(byGame ? 'stats.emptyGames' : 'stats.empty')}</p>
          )}
        </section>
      )}
    </>
  );
}

export function PublicStatistics() {
  const { id } = useParams();
  const t = useT();
  const [search] = useSearchParams();
  // A tournament's statistics are a tab of its own page; keep old links and their filters working.
  if (id) {
    const query = new URLSearchParams(search);
    query.set('tab', 'stats');
    return <Navigate replace to={tournamentPath(id) + '?' + query} />;
  }
  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <nav className={styles.nav} aria-label={t('stats.navigation')}>
          <Link to="/">
            <ArrowLeft size={17} aria-hidden="true" />
            {t('cup.home')}
          </Link>
          <Link to="/tournaments">
            {t('cup.all')}
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
        </nav>
        <StatisticsPanel path="/statistics" />
      </div>
    </main>
  );
}
