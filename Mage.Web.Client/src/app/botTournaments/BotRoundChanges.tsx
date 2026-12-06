import { useState } from 'react';
import { useT } from '../i18n';
import { CardPreviewName } from '../ui/CardMarkdown';
import { BotIdentity } from './BotArchetype';
import { RuleCard, type RuleKind } from './BotRuleCard';
import type { FrozenRound, FrozenVersion } from './botTournamentApi';
import { archetypeTint } from './botStats';
import { earlierRules } from './ruleWords';
import {
  aboutArchetype, chanceMargin, engineBuild, gameTally, matchupShifts, ruleChanges, shift, versionChanges,
  type CardChange, type MatchupShift, type RuleChange, type VersionChanges, type Zone,
} from './roundChanges';
import styles from './BotTournaments.module.css';

const SHOWN_SHIFTS = 8;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const points = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(Math.round(value * 100))}`;
const kindOf = (zone: Zone): RuleKind => zone === 'sideboard' ? 'sideboard' : zone === 'profiles' ? 'profile' : 'rule';
type Bot = { version: FrozenVersion; prior?: FrozenVersion; changes?: VersionChanges };
type Opponent = { botId: string; name: string; archetype?: string };

function Counts({ changes }: { changes?: VersionChanges }) {
  const t = useT();
  if (!changes?.total) return <small className={styles.muted}>{t('botChanges.unchanged')}</small>;
  const rules = ruleChanges(changes);
  const cards = changes.main.length + changes.sideboardCards.length;
  return <span className={styles.changeCounts}>
    {(['added', 'changed', 'removed'] as const).map((kind) => {
      const count = rules.filter((change) => change.kind === kind).length;
      return count > 0 && <small key={kind} data-change={kind}>{t(`botCup.change.${kind}`)} {count}</small>;
    })}
    {cards > 0 && <small data-change="changed">{t('botChanges.deckCount', { count: cards })}</small>}
  </span>;
}

function Rate({ before, after }: { before: number; after: number }) {
  const delta = after - before;
  return <span className={styles.rateShift} data-direction={Math.round(delta * 100) > 0 ? 'up' : Math.round(delta * 100) < 0 ? 'down' : 'flat'}>
    {percent(before)} → <strong>{percent(after)}</strong> <small>{points(delta)}</small>
  </span>;
}

function CardChanges({ cards }: { cards: CardChange[] }) {
  return <span className={styles.cardCounts}>{cards.map(({ name, count }) =>
    <span key={name} data-change={count > 0 ? 'added' : 'removed'}>{count > 0 ? '+' : '−'}{Math.abs(count)} <CardPreviewName card={{ name }} /></span>)}</span>;
}

/** One changed rule as it reads everywhere: When / If / Does with its JSON, and the version it replaced. */
function ChangedRule({ change, version, cards }: { change: RuleChange & { zone: Zone }; version: FrozenVersion; cards: { name: string }[] }) {
  const t = useT();
  const kind = kindOf(change.zone);
  const earlier = change.zone === 'rules' && change.kind !== 'removed' ? earlierRules(version.ruleset.rules ?? [], change.item) : [];
  return <div className={styles.changedRule} data-kind={change.kind}>
    {change.kind === 'removed' && <small className={styles.changeBadge} data-change="removed">{t('botChanges.removed')}</small>}
    <RuleCard data={change.item} cards={cards} kind={kind} earlier={earlier}
      change={change.kind === 'removed' ? undefined : change.kind} />
    {change.before && <details className={styles.priorRule}>
      <summary>{t('botChanges.previous')}</summary>
      <RuleCard data={change.before} cards={cards} kind={kind} />
    </details>}
  </div>;
}

/** A bot's side of a matchup: the changes written for this opponent first, then the rest folded away. */
function BotSide({ bot, opponent }: { bot: Bot; opponent: Opponent }) {
  const t = useT();
  const { version, changes } = bot;
  const cards = [...version.deck.main, ...version.deck.sideboard];
  const rules = changes ? ruleChanges(changes) : [];
  const archetype = opponent.archetype ?? '';
  const relevant = archetype ? rules.filter((change) => aboutArchetype(change.item, archetype) || (change.before && aboutArchetype(change.before, archetype))) : [];
  const other = rules.filter((change) => !relevant.includes(change));
  return <section className={styles.changeSide} style={archetypeTint(version.archetype)} aria-label={version.name}>
    <header><BotIdentity bot={version} size="md" />
      {bot.prior && <small>{t('botChanges.version', { from: bot.prior.number, to: version.number })}</small>}</header>
    {!changes?.total ? <p className={styles.muted}>{t('botChanges.noRuleChanges')}</p> : <>
      <h4>{t('botChanges.against', { archetype: opponent.name })} <small>{relevant.length}</small></h4>
      {relevant.length ? <div className={styles.ruleList}>{relevant.map((change) =>
        <ChangedRule key={change.zone + change.id} change={change} version={version} cards={cards} />)}</div>
        : <p className={styles.muted}>{t('botChanges.noneAgainst', { archetype: opponent.name })}</p>}
      {(changes.main.length > 0 || changes.sideboardCards.length > 0) && <div className={styles.deckChange}>
        <h4>{t('botChanges.deck')}</h4>
        {changes.main.length > 0 && <p><strong>{t('botCup.mainDeck')}</strong> <CardChanges cards={changes.main} /></p>}
        {changes.sideboardCards.length > 0 && <p><strong>{t('botCup.deckSideboard')}</strong> <CardChanges cards={changes.sideboardCards} /></p>}
      </div>}
      {other.length > 0 && <details className={styles.otherChanges}>
        <summary>{t('botChanges.other', { count: other.length })}</summary>
        <div className={styles.ruleList}>{other.map((change) =>
          <ChangedRule key={change.zone + change.id} change={change} version={version} cards={cards} />)}</div>
      </details>}
    </>}
  </section>;
}

function Verdict({ item, bots, engineChanged }: { item: MatchupShift; bots: Map<string, Bot>; engineChanged: boolean }) {
  const t = useT();
  const changed = [item.bot, item.opponent].filter((id) => bots.get(id)?.changes?.total);
  const games = Math.round((item.before.games + item.after.games) / 2);
  const key = !changed.length ? (engineChanged ? 'botChanges.verdictEngine' : 'botChanges.verdictNone')
    : item.clear ? 'botChanges.verdictClear' : 'botChanges.verdictChance';
  return <p className={styles.verdict} data-clear={item.clear}>{t(key, { games })}</p>;
}

/**
 * What changed between two rounds, read from the results back to the rules: the matchups that moved most, whether
 * chance or the engine could explain each, and the rules each side rewrote, the ones aimed at that opponent first.
 */
export function RoundChanges({ current, previous, entries = [] }: {
  current: FrozenRound; previous: FrozenRound; entries?: Opponent[];
}) {
  const t = useT();
  const [botFilter, setBotFilter] = useState('');
  const [chosen, setChosen] = useState('');
  const [all, setAll] = useState(false);
  const bots = new Map<string, Bot>(current.versions.map((version) => {
    const prior = previous.versions.find((item) => item.botId === version.botId);
    return [version.botId, { version, prior, changes: prior && versionChanges(version, prior) }];
  }));
  const shifts = matchupShifts(current, previous);
  const visible = shifts.filter((item) => !botFilter || item.bot === botFilter || item.opponent === botFilter);
  const key = (item: MatchupShift) => [item.bot, item.opponent].sort().join('|');
  const selected = visible.find((item) => key(item) === chosen) ?? visible[0];
  const listed = all ? visible : visible.slice(0, SHOWN_SHIFTS);
  const engines = [engineBuild(previous.engineRevision), engineBuild(current.engineRevision)];
  const engineChanged = !!engines[0] && !!engines[1] && engines[0] !== engines[1];
  const perMatchup = shifts.length ? Math.round(shifts.reduce((sum, item) => sum + item.after.games, 0) / shifts.length) : 0;
  const name = (id: string) => bots.get(id)?.version.name ?? entries.find((entry) => entry.botId === id)?.name ?? id;
  return <section className={styles.panel} aria-labelledby="bot-changes">
    <h2 id="bot-changes">{t('botChanges.title', { from: previous.number, to: current.number })}</h2>
    <p className={styles.muted}>{t('botChanges.intro')}</p>
    <div className={styles.changeContext}>
      {engines[0] && engines[1] && <p data-changed={engineChanged}>
        <strong>{t('botChanges.engine')}</strong> {engineChanged ? <><code>{engines[0]}</code> → <code>{engines[1]}</code> · {t('botChanges.engineChanged')}</>
          : <>{t('botChanges.engineSame')} · <code>{engines[1]}</code></>}
      </p>}
      {perMatchup > 0 && <p>{t('botChanges.noise', { games: perMatchup, points: chanceMargin(perMatchup) })}
        {shifts.length >= 5 && <> {t('botChanges.manyMatchups', { count: shifts.length })}</>}</p>}
    </div>

    <h3>{t('botChanges.bots')}</h3>
    <div className={styles.changeBots} role="group" aria-label={t('botChanges.bots')}>
      {[...bots.values()].map(({ version, prior, changes }) => {
        const before = gameTally(previous.pairings, version.botId);
        const after = gameTally(current.pairings, version.botId);
        const moved = before && after ? shift(before, after) : null;
        return <button key={version.botId} type="button" aria-pressed={botFilter === version.botId} style={archetypeTint(version.archetype)}
          data-unchanged={!changes?.total} onClick={() => { setBotFilter(botFilter === version.botId ? '' : version.botId); setChosen(''); setAll(false); }}>
          <BotIdentity bot={version} />
          {prior && <small>{t('botChanges.version', { from: prior.number, to: version.number })}</small>}
          <Counts changes={changes} />
          {moved && <span><small>{t('botChanges.gameRate')}</small> <Rate before={moved.from} after={moved.to} /></span>}
        </button>;
      })}
    </div>

    <h3>{t('botChanges.matchups')}</h3>
    <div className={styles.changeLayout}>
      <ol className={styles.shiftList}>
        {listed.map((item) => {
          const changed = [item.bot, item.opponent].filter((id) => bots.get(id)?.changes?.total);
          return <li key={key(item)}><button type="button" aria-pressed={item === selected} onClick={() => setChosen(key(item))}>
            <span className={styles.shiftName}>{t('botChanges.vs', { bot: name(item.bot), opponent: name(item.opponent) })}</span>
            <Rate before={item.from} after={item.to} />
            <span className={styles.shiftTags}>
              <small data-clear={item.clear}>{t(item.clear ? 'botChanges.clear' : 'botChanges.chance')}</small>
              <small>{changed.length ? t('botChanges.changedBy', { names: changed.map(name).join(' · ') }) : t('botChanges.nobodyChanged')}</small>
            </span>
          </button></li>;
        })}
        {visible.length > SHOWN_SHIFTS && <li><button type="button" className={styles.more} onClick={() => setAll(!all)}>
          {t(all ? 'botChanges.fewerMatchups' : 'botChanges.allMatchups', { count: visible.length })}</button></li>}
      </ol>
      {selected && <article className={styles.shiftDetail} aria-live="polite">
        <header>
          <h3>{t('botChanges.vs', { bot: name(selected.bot), opponent: name(selected.opponent) })}</h3>
          <p><small>{t('botChanges.gameRate')}</small> <Rate before={selected.from} after={selected.to} />
            <small> · {t('botChanges.games', { before: selected.before.games, after: selected.after.games })}</small></p>
          {selected.series && <p><small>{t('botChanges.series', {
            before: `${selected.series.before.wins}–${selected.series.before.games - selected.series.before.wins}`,
            after: `${selected.series.after.wins}–${selected.series.after.games - selected.series.after.wins}` })}</small></p>}
          <Verdict item={selected} bots={bots} engineChanged={engineChanged} />
        </header>
        <div className={styles.changeSides}>
          {[selected.bot, selected.opponent].map((id, index) => {
            const bot = bots.get(id);
            const other = index ? selected.bot : selected.opponent;
            const opponent = bots.get(other)?.version ?? entries.find((entry) => entry.botId === other);
            return bot && opponent && <BotSide key={id} bot={bot} opponent={opponent} />;
          })}
        </div>
      </article>}
    </div>
  </section>;
}
