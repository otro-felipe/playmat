import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useT } from '../i18n';
import { ArchetypeMark } from '../ui/Archetype';
import { CardPreviewName } from '../ui/CardMarkdown';
import { BotIdentity } from './BotArchetype';
import { RuleCard, type RuleKind } from './BotRuleCard';
import type { FrozenRound, FrozenVersion } from './botTournamentApi';
import { archetypeLabel, archetypeMarkName, archetypeTint, deltaHeat } from './botStats';
import { earlierRules } from './ruleWords';
import {
  changeGroups, gameTally, groupAgainst, matchupDelta, ruleChanges, shift, versionChanges,
  type CardChange, type ChangeGroup, type Series, type VersionChanges, type Zone, type ZoneChange,
} from './roundChanges';
import styles from './BotTournaments.module.css';

const percent = (value: number) => `${Math.round(value * 100)}%`;
const points = (value: number) => `${Math.round(value * 100) > 0 ? '+' : Math.round(value * 100) < 0 ? '−' : '±'}${Math.abs(Math.round(value * 100))}`;
const direction = (delta: number) => Math.round(delta * 100) > 0 ? 'up' : Math.round(delta * 100) < 0 ? 'down' : 'flat';
const kindOf = (zone: Zone): RuleKind => zone === 'sideboard' ? 'sideboard' : zone === 'profiles' ? 'profile' : 'rule';
type Bot = { version: FrozenVersion; prior?: FrozenVersion; changes?: VersionChanges; groups: ChangeGroup[] };
const deckChanges = (changes?: VersionChanges) => changes ? changes.main.length + changes.sideboardCards.length : 0;

function Counts({ changes }: { changes?: VersionChanges }) {
  const t = useT();
  if (!changes?.total) return null;
  const rules = ruleChanges(changes);
  const cards = deckChanges(changes);
  return <span className={styles.changeCounts}>
    {(['added', 'changed', 'removed'] as const).map((kind) => {
      const count = rules.filter((change) => change.kind === kind).length;
      return count > 0 && <small key={kind} data-change={kind}>{t(`botCup.change.${kind}`)} {count}</small>;
    })}
    {cards > 0 && <small data-change="changed">{t('botChanges.deckCount', { count: cards })}</small>}
  </span>;
}

function Rate({ before, after }: { before: number; after: number }) {
  return <span className={styles.rateShift} data-direction={direction(after - before)}>
    {percent(before)} → <strong>{percent(after)}</strong> <small>{points(after - before)}</small>
  </span>;
}

function CardChanges({ cards }: { cards: CardChange[] }) {
  return <span className={styles.cardCounts}>{cards.map(({ name, count }) =>
    <span key={name} data-change={count > 0 ? 'added' : 'removed'}>{count > 0 ? '+' : '−'}{Math.abs(count)} <CardPreviewName card={{ name }} /></span>)}</span>;
}

/** One changed rule as it reads everywhere (When / If / Does, with its JSON); a rewritten one shows now and before. */
function ChangedRule({ change, bot }: { change: ZoneChange; bot: Bot }) {
  const t = useT();
  const { version, prior } = bot;
  const kind = kindOf(change.zone);
  const cards = [...version.deck.main, ...version.deck.sideboard];
  const earlier = change.zone === 'rules' && change.kind !== 'removed' ? earlierRules(version.ruleset.rules ?? [], change.item) : [];
  if (change.kind !== 'changed') return <div className={styles.changedRule} data-kind={change.kind}>
    <small className={styles.changeBadge} data-change={change.kind}>{t(change.kind === 'added' ? 'botChanges.added' : 'botChanges.removed')}</small>
    <RuleCard data={change.item} cards={cards} kind={kind} earlier={earlier} />
  </div>;
  return <div className={styles.changedRule} data-kind="changed">
    <div className={styles.ruleVersions}>
      <div data-side="now">
        <small className={styles.changeBadge} data-change="added">{t('botChanges.now')} · v{version.number}</small>
        <RuleCard data={change.item} cards={cards} kind={kind} earlier={earlier} />
      </div>
      <div data-side="before">
        <small className={styles.changeBadge} data-change="removed">{t('botChanges.before')}{prior ? ` · v${prior.number}` : ''}</small>
        <RuleCard data={change.before!} cards={cards} kind={kind} />
      </div>
    </div>
  </div>;
}

/** A collapsible group of changes: the general ones, or those written against one archetype (in its colours). */
function Group({ title, archetype, count, children }: { title: string; archetype?: string | null; count: number; children: ReactNode }) {
  return <details className={styles.changeGroup} open style={archetype ? archetypeTint(archetype) : undefined} data-archetype={!!archetype}>
    <summary>
      {archetype && <ArchetypeMark name={archetypeMarkName(archetype)} size="sm" />}
      <span>{title}</span> <small>{count}</small>
    </summary>
    <div className={styles.ruleList}>{children}</div>
  </details>;
}

function GeneralGroup({ bot }: { bot: Bot }) {
  const t = useT();
  const general = bot.groups[0]?.changes ?? [];
  const { changes } = bot;
  const cards = deckChanges(changes);
  if (!changes || (!general.length && !cards)) return null;
  return <Group title={t('botChanges.general')} count={general.length + cards}>
    {cards > 0 && <div className={styles.deckChange}>
      {changes.main.length > 0 && <p><strong>{t('botCup.mainDeck')}</strong> <CardChanges cards={changes.main} /></p>}
      {changes.sideboardCards.length > 0 && <p><strong>{t('botCup.deckSideboard')}</strong> <CardChanges cards={changes.sideboardCards} /></p>}
    </div>}
    {general.map((change) => <ChangedRule key={change.zone + change.id} change={change} bot={bot} />)}
  </Group>;
}

function ArchetypeGroup({ bot, group }: { bot: Bot; group: ChangeGroup }) {
  const t = useT();
  return <Group title={t('botChanges.against', { archetype: archetypeLabel(group.archetype!) })} archetype={group.archetype} count={group.changes.length}>
    {group.changes.map((change) => <ChangedRule key={change.zone + change.id} change={change} bot={bot} />)}
  </Group>;
}

function BotHeader({ bot, children }: { bot: Bot; children?: ReactNode }) {
  const t = useT();
  return <header className={styles.changeHeader} style={archetypeTint(bot.version.archetype)}>
    <BotIdentity bot={bot.version} size="md" />
    {children}
    {bot.prior && <small>{t('botChanges.version', { from: bot.prior.number, to: bot.version.number })}</small>}
  </header>;
}

/** Everything one bot rewrote: the general changes, then one group per archetype it wrote against. */
function BotChanges({ bot }: { bot: Bot }) {
  const t = useT();
  return <section className={styles.botChanges} aria-label={bot.version.name}>
    <BotHeader bot={bot} />
    {!bot.changes?.total ? <p className={styles.muted}>{t('botChanges.noRuleChanges')}</p> : <>
      <GeneralGroup bot={bot} />
      {bot.groups.slice(1).map((group) => <ArchetypeGroup key={group.archetype} bot={bot} group={group} />)}
    </>}
  </section>;
}

/** One bot's side of a matchup: what it wrote against this opponent, and its general changes. */
function FaceSide({ bot, opponent, current, previous }: { bot: Bot; opponent: Bot; current: FrozenRound; previous: FrozenRound }) {
  const t = useT();
  const moved = matchupDelta(current, previous, bot.version.botId, opponent.version.botId);
  const against = groupAgainst(bot.groups, opponent.version.archetype);
  const general = (bot.groups[0]?.changes.length ?? 0) > 0 || deckChanges(bot.changes) > 0;
  return <section className={styles.botChanges} aria-label={bot.version.name}>
    <BotHeader bot={bot}>{moved && <span><small>{t('botChanges.gameRate')}</small> <Rate before={moved.from} after={moved.to} /></span>}</BotHeader>
    {!against && !general ? <p className={styles.muted}>{t('botChanges.unchanged')}</p> : <>
      {against ? <ArchetypeGroup bot={bot} group={against} />
        : <p className={styles.muted}>{t('botChanges.noneAgainst', { archetype: archetypeLabel(opponent.version.archetype) })}</p>}
      <GeneralGroup bot={bot} />
    </>}
  </section>;
}

/** Each bot's change in games won against each other bot since the previous round; a cell opens the face-off. */
function DeltaMatrix({ bots, current, previous, chosen, pick }: {
  bots: Bot[]; current: FrozenRound; previous: FrozenRound; chosen: [string, string] | null; pick(row: string, column: string): void;
}) {
  const t = useT();
  return <div className={styles.tableScroll}>
    <table className={styles.matrix}>
      <thead><tr>
        <td />
        {bots.map(({ version: column }) => <th key={column.botId} scope="col" title={column.name}>
          <span className={styles.matrixColumn}><ArchetypeMark name={archetypeMarkName(column.archetype)} size="sm" /><span>{column.name}</span></span>
        </th>)}
        <th scope="col">{t('botChanges.overall')}</th>
      </tr></thead>
      <tbody>{bots.map(({ version: row }) => {
        const before = gameTally(previous.pairings, row.botId);
        const after = gameTally(current.pairings, row.botId);
        const overall = before && after ? shift(before, after) : null;
        return <tr key={row.botId}>
          <th scope="row"><BotIdentity bot={row} /></th>
          {bots.map(({ version: column }) => {
            if (column.botId === row.botId) return <td key={column.botId} className={styles.mirror} aria-hidden="true" />;
            const moved = matchupDelta(current, previous, row.botId, column.botId);
            if (!moved) return <td key={column.botId} className={styles.mirror}>—</td>;
            return <td key={column.botId} style={{ '--heat': deltaHeat(moved.delta) } as CSSProperties}>
              <button type="button" aria-pressed={chosen?.[0] === row.botId && chosen[1] === column.botId}
                onClick={() => pick(row.botId, column.botId)}
                aria-label={t('botChanges.cell', { bot: row.name, opponent: column.name, from: percent(moved.from), to: percent(moved.to), delta: points(moved.delta) })}>
                <strong>{points(moved.delta)}</strong>
                <small>{percent(moved.from)} → {percent(moved.to)}</small>
              </button>
            </td>;
          })}
          <td className={styles.overall}>{overall && <Rate before={overall.from} after={overall.to} />}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function MatchupLine({ current, previous, bot, opponent }: { current: FrozenRound; previous: FrozenRound; bot: string; opponent: string }) {
  const t = useT();
  const moved = matchupDelta(current, previous, bot, opponent);
  if (!moved) return null;
  const record = ({ wins, losses, draws }: Series) => `${wins}–${losses}${draws ? `–${draws}` : ''}`;
  return <p className={styles.muted}>{t('botChanges.games', { before: moved.before.games, after: moved.after.games })}
    {moved.series && <> · {t('botChanges.series', { before: record(moved.series.before), after: record(moved.series.after) })}</>}</p>;
}

/**
 * What changed between two rounds: each bot's rewritten rules (general, then by the archetype they target), how
 * every matchup's games won moved, and a matchup's two sides face to face.
 */
export function RoundChanges({ current, previous }: { current: FrozenRound; previous: FrozenRound }) {
  const t = useT();
  const [botId, setBotId] = useState('');
  const [chosen, setChosen] = useState<[string, string] | null>(null);
  const faceoff = useRef<HTMLElement>(null);
  const bots: Bot[] = current.versions.map((version) => {
    const prior = previous.versions.find((item) => item.botId === version.botId);
    const changes = prior && versionChanges(version, prior);
    return { version, prior, changes, groups: changes ? changeGroups(changes) : [] };
  });
  const changed = bots.filter((bot) => bot.changes?.total).sort((a, b) => b.changes!.total - a.changes!.total);
  const unchanged = bots.filter((bot) => !bot.changes?.total);
  const selected = bots.find((bot) => bot.version.botId === botId) ?? changed[0] ?? bots[0];
  const [left, right] = chosen?.map((id) => bots.find((bot) => bot.version.botId === id)) ?? [];
  const item = (bot: Bot) => <li key={bot.version.botId}>
    <button type="button" aria-pressed={bot === selected} style={archetypeTint(bot.version.archetype)} onClick={() => setBotId(bot.version.botId)}>
      <BotIdentity bot={bot.version} />
      <Counts changes={bot.changes} />
    </button>
  </li>;
  return <>
    <section className={styles.panel} aria-labelledby="bot-changes">
      <h2 id="bot-changes">{t('botChanges.title', { from: previous.number, to: current.number })}</h2>
      <p className={styles.muted}>{t('botChanges.intro', { from: previous.number })}</p>
      <div className={styles.changeBrowser}>
        <ul className={styles.changeBotList} aria-label={t('botChanges.bots')}>
          {changed.map(item)}
          {unchanged.length > 0 && <li className={styles.changeBotHeading} aria-hidden="true">{t('botChanges.unchanged')}</li>}
          {unchanged.map(item)}
        </ul>
        {selected && <BotChanges bot={selected} />}
      </div>
    </section>

    <section className={styles.panel} aria-labelledby="bot-deltas">
      <h2 id="bot-deltas">{t('botChanges.matrix')}</h2>
      <p className={styles.muted}>{t('botChanges.matrixHint', { from: previous.number })}</p>
      <DeltaMatrix bots={bots} current={current} previous={previous} chosen={chosen} pick={(row, column) => {
        setChosen([row, column]);
        requestAnimationFrame(() => faceoff.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
      }} />
    </section>

    <section ref={faceoff} className={styles.panel} aria-labelledby="bot-faceoff" aria-live="polite">
      <h2 id="bot-faceoff">{left && right
        ? t('botChanges.vs', { bot: left.version.name, opponent: right.version.name }) : t('botChanges.faceoff')}</h2>
      {left && right ? <>
        <MatchupLine current={current} previous={previous} bot={left.version.botId} opponent={right.version.botId} />
        <div className={styles.changeSides}>
          <FaceSide bot={left} opponent={right} current={current} previous={previous} />
          <FaceSide bot={right} opponent={left} current={current} previous={previous} />
        </div>
      </> : <p className={styles.muted}>{t('botChanges.pick')}</p>}
    </section>
  </>;
}
