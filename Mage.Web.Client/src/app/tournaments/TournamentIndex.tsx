import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDate, formatNumber, useT } from '../i18n';
import { ArchetypeMark } from '../ui/Archetype';
import { archetypeIdentity, archetypeStyle } from '../ui/archetypeIdentity';
import { useCardImage } from '../../core/images/useCardImage';
import { tournamentPath, type MetaArchetype, type MetaCard, type Summary, type TournamentMeta } from './tournamentApi';
import styles from './TournamentIndex.module.css';

type Order = 'appearances' | 'winRate';
const RECENT_EVENTS = 10;

const percent = (value: number) => formatNumber(value, { style: 'percent', maximumFractionDigits: 0 });

function sortArchetypes(rows: MetaArchetype[], order: Order) {
  const rate = (row: MetaArchetype) => row.winRate ?? -1;
  return [...rows].sort((a, b) =>
    order === 'winRate'
      ? rate(b) - rate(a) || b.series - a.series || b.appearances - a.appearances || a.name.localeCompare(b.name)
      : b.appearances - a.appearances || rate(b) - rate(a) || a.name.localeCompare(b.name),
  );
}

/** Every archetype of the finished tournaments, top to bottom, by appearances or by series win rate. */
export function MetaBreakdown({ meta }: { meta: TournamentMeta }) {
  const t = useT();
  const [order, setOrder] = useState<Order>('appearances');
  const rows = useMemo(() => sortArchetypes(meta.archetypes, order), [meta.archetypes, order]);
  return (
    <section className={styles.panel} aria-labelledby="meta-heading">
      <header className={styles.band}>
        <h2 id="meta-heading">{t('cup.metaTitle')}</h2>
        {meta.format && <span>{meta.format}</span>}
      </header>
      <p className={styles.summary}>{t('cup.metaSummary', { tournaments: meta.tournaments, series: meta.series })}</p>
      {rows.length ? (
        <>
          <div className={styles.sorter} role="group" aria-label={t('cup.metaSort')}>
            {(['appearances', 'winRate'] as const).map((key) => (
              <button key={key} type="button" aria-pressed={order === key} onClick={() => setOrder(key)}>
                {t(key === 'appearances' ? 'cup.metaAppearances' : 'cup.metaWinRate')}
              </button>
            ))}
          </div>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{t('cup.metaArchetype')}</th>
                <th scope="col" aria-sort={order === 'appearances' ? 'descending' : 'none'}>{t('cup.metaAppearances')}</th>
                <th scope="col" aria-sort={order === 'winRate' ? 'descending' : 'none'}>{t('cup.metaWinRate')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const identity = archetypeIdentity(row.name, row.colors);
                return (
                  <tr key={row.name} style={archetypeStyle(identity.colors)} data-unknown={identity.colors ? undefined : ''}>
                    <th scope="row">
                      <span className={styles.archetype}>
                        <ArchetypeMark name={row.name} colors={row.colors} size="sm" />
                        <span>{row.name}</span>
                      </span>
                    </th>
                    <td className={styles.count}>{row.appearances}</td>
                    <td
                      className={styles.rate}
                      title={t('cup.metaRecord', { wins: row.wins, losses: row.losses, draws: row.draws, series: row.series })}
                    >
                      {row.winRate == null ? (
                        <span className={styles.none}>—</span>
                      ) : (
                        <>
                          <span className={styles.bar} aria-hidden="true">
                            <span style={{ width: `${row.winRate * 100}%` }} />
                          </span>
                          <span className={styles.value}>{percent(row.winRate)}</span>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className={styles.note}>{t('cup.metaNote')}</p>
        </>
      ) : (
        <p className={styles.empty}>{t('cup.metaEmpty')}</p>
      )}
    </section>
  );
}

/** Each tournament, newest first: its players and, once finished, the archetype that won it. */
export function TournamentEvents({ tournaments }: { tournaments: Summary[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? tournaments : tournaments.slice(0, RECENT_EVENTS);
  return (
    <section className={styles.panel} aria-labelledby="events-heading">
      <header className={styles.band}>
        <h2 id="events-heading">{t('cup.eventsTitle')}</h2>
      </header>
      {tournaments.length ? (
        <ul className={styles.events}>
          {shown.map((cup) => {
            const champion = cup.status === 'finished' ? cup.champion : undefined;
            const identity = champion ? archetypeIdentity(champion.archetype, champion.colors) : null;
            return (
              <li key={cup.id} style={identity ? archetypeStyle(identity.colors) : undefined} data-won={champion ? '' : undefined}>
                <Link to={tournamentPath(cup.id)} className={styles.event}>
                  <span className={styles.eventText}>
                    <strong>{cup.name}</strong>
                    <small>
                      {cup.createdAt != null && <time dateTime={new Date(cup.createdAt).toISOString()}>{formatDate(cup.createdAt, { day: '2-digit', month: '2-digit', year: '2-digit' })}</time>}
                      {cup.createdAt != null && ' · '}
                      {cup.status === 'finished'
                        ? t('cup.players', { count: cup.playerCount ?? cup.registeredCount })
                        : t('cup.count', { count: cup.registeredCount, capacity: cup.capacity })}
                    </small>
                  </span>
                  {champion ? (
                    <span className={styles.winner}>
                      <ArchetypeMark name={champion.archetype} colors={champion.colors} size="sm" />
                      <span className={styles.winnerText}>
                        <span>{champion.archetype ?? t('cup.archetypeHidden')}</span>
                        {champion.name && <small>{champion.name}</small>}
                      </span>
                    </span>
                  ) : (
                    <span className={styles.state} data-status={cup.status}>{t(`cup.${cup.status}`)}</span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.empty}>{t('cup.empty')}</p>
      )}
      {tournaments.length > RECENT_EVENTS && (
        <button type="button" className={styles.more} aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('cup.eventsRecent', { count: RECENT_EVENTS }) : t('cup.eventsAll', { count: tournaments.length })}
        </button>
      )}
    </section>
  );
}

function CardRow({ card, rank }: { card: MetaCard; rank: number }) {
  const t = useT();
  const art = useCardImage({ name: card.name }, 'front', 'art_crop');
  return (
    <li className={styles.card}>
      <span className={styles.rank}>{rank}</span>
      <span className={styles.art} aria-hidden="true">{art && <img src={art} alt="" loading="lazy" />}</span>
      <span className={styles.cardName}>{card.name}</span>
      <span className={styles.cardRate}>
        <strong>{percent(card.winRate)}</strong>
        <small>{t('cup.cardHands', { count: card.games })}</small>
      </span>
    </li>
  );
}

/** The nonland cards whose kept opening hands won most often, whatever the archetype. */
export function TopCards({ meta }: { meta: TournamentMeta }) {
  const t = useT();
  return (
    <section className={styles.panel} aria-labelledby="cards-heading">
      <header className={styles.band}>
        <h2 id="cards-heading">{t('cup.cardsTitle')}</h2>
      </header>
      {meta.cards.length ? (
        <>
          <ol className={styles.cards}>
            {meta.cards.map((card, i) => <CardRow key={card.name} card={card} rank={i + 1} />)}
          </ol>
          <p className={styles.note}>{t('cup.cardsNote', { hands: meta.hands, min: meta.minHands ?? 0 })}</p>
        </>
      ) : (
        <p className={styles.empty}>{t('cup.cardsEmpty')}</p>
      )}
    </section>
  );
}
