import { CodeXml } from 'lucide-react';
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { ArchetypeMark } from '../ui/Archetype';
import { IconButton } from '../ui/Button';
import { CardMarkdown, CardPreviewName, type PreviewCard } from '../ui/CardMarkdown';
import { Dialog } from '../ui/Dialog';
import type { Rule } from './botTournamentApi';
import { archetypeLabel, archetypeMarkName } from './botStats';
import { cardKeys, conditionLabel, ruleName, word } from './ruleWords';
import styles from './BotTournaments.module.css';

/** Rule prose: [[Card]] links and card names in the text open their preview. */
export function RuleText({ text, cards }: { text: string; cards?: PreviewCard[] }) {
  return <>{text.split(/(\[\[[^\]\n]+\]\])/).map((part, index) => <Fragment key={index}>{
    part.startsWith('[[') && part.endsWith(']]')
      ? <CardPreviewName card={{ name: part.slice(2, -2) }} />
      : <CardMarkdown cards={cards} text={part} />
  }</Fragment>)}</>;
}

function RuleJson({ data }: { data: Rule }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <IconButton ref={button} label={t('botCup.ruleJson')} icon={<CodeXml size={16} />} onClick={() => setOpen(true)} />
    <Dialog open={open} onOpenChange={setOpen} title={ruleName(data) || t('botCup.ruleJson')} returnFocusRef={button} width="lg">
      <pre className={styles.ruleJson}>{JSON.stringify(data, null, 2)}</pre>
    </Dialog>
  </>;
}

function Archetype({ name }: { name: string }) {
  return <span className={styles.ruleArchetype}><ArchetypeMark name={archetypeMarkName(name)} size="sm" />{archetypeLabel(name)}</span>;
}

/** One value of a condition or an action, in words: a card, an archetype, a known word, a number, or a nested description. */
function Value({ name, value }: { name: string; value: unknown }) {
  const t = useT();
  if (Array.isArray(value)) return <>{value.map((item, index) =>
    <Fragment key={index}>{index > 0 && ', '}<Value name={name} value={item} /></Fragment>)}</>;
  if (value && typeof value === 'object') return <Inline value={value as Record<string, unknown>} />;
  if (typeof value === 'boolean') return <>{word(t, 'value', value ? 'yes' : 'no')}</>;
  if (typeof value === 'number') return <strong>{value}</strong>;
  const text = String(value ?? '—');
  if (cardKeys.has(name)) return <CardPreviewName card={{ name: text }} />;
  if (name === 'opponent_is_archetype' || name === 'archetype') return <Archetype name={text} />;
  if (['controller', 'source_controller', 'zone', 'kind', 'reason', 'stage', 'action_kind', 'step', 'type', 'value', 'mana_value_parity'].includes(name))
    return <>{word(t, 'value', text)}</>;
  return <>{text}</>;
}

/** A condition: its label, then a comparison or a colon, then its value. */
function Fact({ name, value }: { name: string; value: unknown }) {
  const t = useT();
  const { label, operator } = conditionLabel(t, name);
  return <span className={styles.fact}>
    {label && <span className={styles.factLabel}>{label}{operator ? '' : ':'}</span>}
    {operator && <span className={styles.factOperator}>{operator}</span>}
    <span className={styles.factValue}><Value name={name} value={value} /></span>
  </span>;
}

/** An object described in one line: each field as a fact, separated by dots. */
function Inline({ value }: { value: Record<string, unknown> }) {
  return <span className={styles.inline}>{Object.entries(value).map(([name, item], index) =>
    <Fragment key={name}>{index > 0 && <span aria-hidden="true"> · </span>}<Fact name={name} value={item} /></Fragment>)}</span>;
}

const groups = new Set(['all', 'any', 'not']);
type Entry = [string, unknown];
const entries = (value: unknown): Entry[] => Array.isArray(value) ? value.flatMap(entries)
  : value && typeof value === 'object' ? Object.entries(value) : [];

/** `none of (any of …)` says the same as `none of …`, so the inner group is dropped. */
function groupItems(name: string, value: unknown): Entry[] {
  const items = entries(value);
  return name === 'not' && items.length === 1 && items[0][0] === 'any' ? entries(items[0][1]) : items;
}

/**
 * The conditions as a list: a top-level `all` is the list itself; `any`, `not` and nested `all` become labelled groups.
 * A group that tests one thing against several values reads as one line: "Any of · In hand: A, B, C".
 */
function conditionItems(items: Entry[], top: boolean, t: ReturnType<typeof useT>): ReactNode[] {
  return items.flatMap(([name, item], index): ReactNode[] => {
    if (name === 'all' && top) return conditionItems(entries(item), true, t);
    if (!groups.has(name)) return [<li key={index}><Fact name={name} value={item} /></li>];
    const inner = groupItems(name, item);
    const label = <span className={styles.groupLabel} data-group={name}>{t(`botRule.${name as 'all' | 'any' | 'not'}`)}</span>;
    const [first] = inner;
    if (inner.length > 1 && !groups.has(first[0]) && inner.every(([key]) => key === first[0]))
      return [<li key={index} className={styles.conditionGroup}>{label} <Fact name={first[0]} value={inner.map(([, value]) => value)} /></li>];
    return [<li key={index} className={styles.conditionGroup}>{label}<ul>{conditionItems(inner, false, t)}</ul></li>];
  });
}

export function Conditions({ when }: { when?: Record<string, unknown> }) {
  const t = useT();
  const items = conditionItems(entries(when), true, t);
  return items.length ? <ul className={styles.conditions}>{items}</ul> : <span className={styles.muted}>{t('botRule.always')}</span>;
}

/** What the rule makes the bot do: a verb, then what it acts on. */
export function RuleAction({ then }: { then?: Record<string, unknown> }) {
  const t = useT();
  if (!then) return null;
  const { type, pick, ...rest } = then;
  return <span className={styles.ruleAction}>
    <strong>{typeof type === 'string' ? word(t, 'do', type) : null}</strong>
    {Object.keys(rest).length > 0 && <Inline value={pick && pick !== 'first' ? { ...rest, pick } : rest} />}
  </span>;
}

function Counts({ cards, sign }: { cards: Record<string, number>; sign: '+' | '−' }) {
  return <span className={styles.cardCounts}>{Object.entries(cards).map(([name, count]) =>
    <span key={name} data-change={sign === '+' ? 'added' : 'removed'}>{sign}{count} <CardPreviewName card={{ name }} /></span>)}</span>;
}

export type RuleKind = 'rule' | 'sideboard' | 'profile';

const SHOWN_EARLIER = 4;

function Earlier({ rules, cards }: { rules: Rule[]; cards?: PreviewCard[] }) {
  const t = useT();
  const rest = rules.length - SHOWN_EARLIER;
  return <>
    {rules.length === 1 ? t('botRule.earlierOne') : t('botRule.earlier', { count: rules.length })}
    <ul className={styles.earlier}>{rules.slice(0, SHOWN_EARLIER).map((rule, index) => <li key={rule.id ?? index}>
      <RuleText text={ruleName(rule)} cards={cards} />
      {typeof rule.priority === 'number' && <small>{rule.priority}</small>}
    </li>)}
    {rest > 0 && <li className={styles.muted}>{t('botRule.earlierMore', { count: rest })}</li>}</ul>
  </>;
}

/**
 * A strategy rule in three lines: when the bot uses it, what must be true, and what it does.
 * `matched` reads the conditions as the reason a replayed decision took this rule.
 */
export function RuleCard({ data, cards, kind = 'rule', matched = false, change, showExplanation = true, earlier = [] }: {
  data: Rule; cards?: PreviewCard[]; kind?: RuleKind; matched?: boolean; change?: 'added' | 'changed'; showExplanation?: boolean;
  /** the rules tried first at the same moment (`earlierRules`); this one acts only when none of them decided */
  earlier?: Rule[];
}) {
  const t = useT();
  const trigger = kind === 'rule' ? data.decision : kind;
  return <article className={styles.ruleCard} data-rule-change={change}>
    <header>
      <strong><RuleText text={ruleName(data)} cards={cards} /></strong>
      <div>
        {change && <small className={styles.changeBadge} data-change={change}>{t(change === 'added' ? 'botRule.new' : 'botRule.changed')}</small>}
        {typeof data.priority === 'number' && <small>{t('botCup.priority', { number: data.priority })}</small>}
        <RuleJson data={data} />
      </div>
    </header>
    {showExplanation && data.explanation && <p><RuleText text={data.explanation} cards={cards} /></p>}
    <dl className={styles.ruleLogic}>
      {trigger && <div><dt>{t('botRule.when')}</dt><dd>{word(t, 'decision', trigger)}</dd></div>}
      <div><dt>{t(matched ? 'botRule.matched' : 'botRule.if')}</dt><dd><Conditions when={data.when} /></dd></div>
      {kind === 'rule' && !matched && earlier.length > 0 && <div><dt>{t('botRule.unless')}</dt><dd><Earlier rules={earlier} cards={cards} /></dd></div>}
      {kind === 'rule' && data.then && <div><dt>{t('botRule.then')}</dt><dd><RuleAction then={data.then} /></dd></div>}
      {kind === 'profile' && data.archetype && <div><dt>{t('botRule.then')}</dt>
        <dd>{t('botRule.identifies')} <Archetype name={data.archetype} /></dd></div>}
      {kind === 'sideboard' && data.in && <div><dt>{t('botRule.cardsIn')}</dt><dd><Counts cards={data.in} sign="+" /></dd></div>}
      {kind === 'sideboard' && data.out && <div><dt>{t('botRule.cardsOut')}</dt><dd><Counts cards={data.out} sign="−" /></dd></div>}
    </dl>
  </article>;
}
