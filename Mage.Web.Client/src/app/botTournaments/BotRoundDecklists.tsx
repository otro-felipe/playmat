import { useState } from 'react';
import { useT } from '../i18n';
import { CardPreviewName } from '../ui/CardMarkdown';
import { DeckListView, type DeckListCard } from '../ui/DeckListView';
import type { FrozenRound, FrozenVersion, RoundSummary } from './botTournamentApi';
import { BotIdentity } from './BotArchetype';
import { archetypeTint } from './botStats';
import { deckHistory, type CardChange, type DeckStep } from './roundChanges';
import styles from './BotTournaments.module.css';

function Delta({ count }: { count: number }) {
  return <span className={styles.deckDelta} data-change={count > 0 ? 'added' : 'removed'}>{count > 0 ? '+' : '−'}{Math.abs(count)}</span>;
}

function Changes({ cards }: { cards: CardChange[] }) {
  return <span className={styles.cardCounts}>{cards.map(({ name, count }) =>
    <span key={name}><Delta count={count} /> <CardPreviewName card={{ name }} /></span>)}</span>;
}

/** A zone of the list, each card marked with the copies it gained since the previous round. */
function rows(zone: FrozenVersion['deck']['main'], changes?: CardChange[]): DeckListCard[] {
  const delta = new Map(changes?.map(({ name, count }) => [name, count]));
  return zone.map(({ name, count }) => {
    const moved = delta.get(name);
    return { name, amount: count, ...(moved && { note: <Delta count={moved} /> }) };
  });
}

/** The lists every bot sent for a round, as decklists, and what each changed from the rounds before. */
export function RoundDecklists({ round, rounds, earlier, loading }: {
  round: FrozenRound;
  /** every round of the tournament, to name them */
  rounds: RoundSummary[];
  /** the rounds before this one that have loaded */
  earlier: FrozenRound[];
  loading: boolean;
}) {
  const t = useT();
  const [botId, setBot] = useState('');
  const versions = round.versions;
  const version = versions.find((item) => item.botId === botId) ?? versions[0];
  if (!version) return <section className={styles.panel}><p className={styles.muted}>{t('botCup.decklistsPending')}</p></section>;
  const roundName = (number: number) => rounds.find((item) => item.number === number)?.kind === 'final'
    ? t('botCup.final') : t('botCup.round', { number });
  const history = (id: string) => deckHistory(id, [...earlier, round]);
  const steps = history(version.botId);
  const latest: DeckStep | undefined = steps[0]?.to === round.number ? steps[0] : undefined;
  return <section className={styles.panel} aria-labelledby="bot-decklists">
    <h2 id="bot-decklists">{t('botCup.decklists')}</h2>
    <p className={styles.muted}>{t('botCup.decklistsIntro')}</p>
    <div className={styles.strategyLayout}>
      <div className={styles.strategyBots} role="group" aria-label={t('botCup.strategyBots')}>
        {versions.map((item) => {
          const changed = history(item.botId)[0]?.to === round.number;
          return <button key={item.botId} type="button" aria-pressed={item.botId === version.botId}
            style={archetypeTint(item.archetype)} onClick={() => setBot(item.botId)}>
            <BotIdentity bot={item} />
            {changed && <small data-change="changed">{t('botCup.decklistChanged')}</small>}
          </button>;
        })}
      </div>
      <article className={styles.strategy} style={archetypeTint(version.archetype)}>
        <header className={styles.strategyHead}>
          <h3><BotIdentity bot={version} size="lg" /></h3>
          <p>{t('botCup.version', { number: version.number })}</p>
        </header>
        <DeckListView main={rows(version.deck.main, latest?.main)} sideboard={rows(version.deck.sideboard, latest?.sideboard)}
          label={t('botCup.decklistOf', { name: version.name })} />
        <section className={styles.deckHistory} aria-label={t('botCup.decklistHistory')}>
          <h4>{t('botCup.decklistHistory')}</h4>
          {steps.length ? steps.map((step) => <div key={step.to} className={styles.deckChange}>
            <h5>{t('botCup.decklistStep', { from: roundName(step.from), to: roundName(step.to) })}</h5>
            {step.main.length > 0 && <p><strong>{t('botCup.mainDeck')}</strong> <Changes cards={step.main} /></p>}
            {step.sideboard.length > 0 && <p><strong>{t('botCup.deckSideboard')}</strong> <Changes cards={step.sideboard} /></p>}
          </div>)
            : <p className={styles.muted}>{loading ? t('cup.loading')
              : earlier.some((item) => item.versions.some(({ botId: id }) => id === version.botId))
                ? t('botCup.decklistSame') : t('botCup.decklistFirst')}</p>}
        </section>
      </article>
    </div>
  </section>;
}
