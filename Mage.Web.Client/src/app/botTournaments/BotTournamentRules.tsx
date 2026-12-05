import { Fragment, useRef, useState } from 'react';
import { CodeXml } from 'lucide-react';
import { useT, type MessageKey } from '../i18n';
import { CardMarkdown, CardPreviewName, type PreviewCard } from '../ui/CardMarkdown';
import { DeckListView } from '../ui/DeckListView';
import { Dialog } from '../ui/Dialog';
import { IconButton } from '../ui/Button';
import type { BotDecision, FrozenVersion, Rule, Ruleset } from './botTournamentApi';
import { reductionReceipt, replayDecisionText, resourceChoiceText, resourceCostText } from './botDecisionText';
import styles from './BotTournaments.module.css';
import { BotIdentity } from './BotArchetype';

const humanize = (key: string) => key.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());
const label = (item: Rule) => item.title ?? item.archetype ?? item.id ?? (item.decision ? humanize(item.decision) : '');

function RuleText({ text, cards }: { text: string; cards?: PreviewCard[] }) {
  return <>{text.split(/(\[\[[^\]\n]+\]\])/).map((part, index) => <Fragment key={index}>{
    part.startsWith('[[') && part.endsWith(']]')
      ? <CardPreviewName card={{ name: part.slice(2, -2) }} />
      : <CardMarkdown cards={cards} text={part} />
  }</Fragment>)}</>;
}

function RuleValues({ value, cards, property = '' }: { value: unknown; cards?: PreviewCard[]; property?: string }) {
  if (Array.isArray(value)) return <ul>{value.map((item, index) =>
    <li key={index}><RuleValues value={item} cards={cards} property={property} /></li>)}</ul>;
  if (value && typeof value === 'object') return <ul>{Object.entries(value).map(([name, item]) => <li key={name}>
    <span className={styles.field}>{humanize(name)}</span><RuleValues value={item} cards={cards} property={name} />
  </li>)}</ul>;
  if (value == null) return <span>—</span>;
  const display = typeof value === 'string' ? value : String(value);
  return <span>{typeof value === 'string' && ['card', 'source_card', 'hand_has', 'opponent_has_played', 'opponent_has_revealed'].includes(property)
    ? <CardPreviewName card={{ name: value }} /> : <RuleText text={display} cards={cards} />}</span>;
}

function RuleJson({ data }: { data: Rule }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <IconButton ref={button} label={t('botCup.ruleJson')} icon={<CodeXml size={16} />}
      onClick={() => setOpen(true)} />
    <Dialog open={open} onOpenChange={setOpen} title={label(data) || t('botCup.ruleJson')} returnFocusRef={button} width="lg">
      <pre className={styles.ruleJson}>{JSON.stringify(data, null, 2)}</pre>
    </Dialog>
  </>;
}

function SideboardCards({ cards }: { cards: Record<string, number> }) {
  return <p className={styles.cardCounts}>{Object.entries(cards).map(([name, count]) =>
    <span key={name}>{count}× <CardPreviewName card={{ name }} /></span>)}</p>;
}

function RuleCard({ data, cards, showExplanation = true }: { data: Rule; cards?: PreviewCard[]; showExplanation?: boolean }) {
  const t = useT();
  return <article className={styles.ruleCard}>
    <header>
      <strong><RuleText text={label(data)} cards={cards} /></strong>
      <div>{typeof data.priority === 'number' && <small>{t('botCup.priority', { number: data.priority })}</small>}
        <RuleJson data={data} /></div>
    </header>
    {showExplanation && data.explanation && <p><RuleText text={data.explanation} cards={cards} /></p>}
    <dl className={styles.ruleShape}>
      {data.when && Object.keys(data.when).length > 0 && <div>
        <dt>{t('botCup.conditions')}</dt><dd><RuleValues value={data.when} cards={cards} /></dd>
      </div>}
      {data.then && Object.keys(data.then).length > 0 && <div>
        <dt>{t('botCup.response')}</dt><dd><RuleValues value={data.then} cards={cards} /></dd>
      </div>}
      {data.in && <div><dt>{t('botCup.cardIn')}</dt><dd><SideboardCards cards={data.in} /></dd></div>}
      {data.out && <div><dt>{t('botCup.cardOut')}</dt><dd><SideboardCards cards={data.out} /></dd></div>}
    </dl>
  </article>;
}

function matchupCondition(condition: unknown): boolean {
  if (Array.isArray(condition)) return condition.some(matchupCondition);
  if (!condition || typeof condition !== 'object') return false;
  return Object.entries(condition).some(([key, value]) =>
    key === 'opponent_is_archetype' || key === 'opponent_has_played' || key === 'opponent_has_revealed' || matchupCondition(value));
}

function RuleGroups({ ruleset, cards }: { ruleset: Ruleset; cards: PreviewCard[] }) {
  const t = useT();
  const all = ruleset.rules ?? [];
  const openingRules = all.filter((rule) => rule.decision === 'mulligan' || rule.decision === 'bottom');
  const nonOpening = all.filter((rule) => !openingRules.includes(rule));
  const groups: [MessageKey, Rule[]][] = [
    ['botCup.openingRules', openingRules],
    ['botCup.generalRules', nonOpening.filter((rule) => !matchupCondition(rule.when))],
    ['botCup.matchupRules', nonOpening.filter((rule) => matchupCondition(rule.when))],
    ['botCup.profiles', ruleset.profiles ?? []],
    ['botCup.sideboard', ruleset.sideboard ?? []],
  ];
  return <div className={styles.ruleGroups}>{groups.filter(([, items]) => items.length > 0).map(([title, items]) =>
    <details key={title}>
      <summary>{t(title)} <small>{items.length}</small></summary>
      <div className={styles.ruleList}>{items.map((item, index) =>
        <RuleCard key={item.id ?? item.archetype ?? index} data={item} cards={cards} />)}</div>
    </details>)}</div>;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  }
  const left = Object.entries(a);
  const right = b as Record<string, unknown>;
  return left.length === Object.keys(right).length && left.every(([name, value]) => Object.hasOwn(right, name) && sameJson(value, right[name]));
}

function ruleDiff(current: Rule[], before: Rule[]) {
  const indexOf = (items: Rule[]) => new Map(items.map((item, index) => [item.id ?? item.archetype ?? String(index), item]));
  const next = indexOf(current);
  const prior = indexOf(before);
  const beforeOrder = [...prior.keys()].filter((id) => next.has(id));
  const afterOrder = [...next.keys()].filter((id) => prior.has(id));
  const reordered = new Set(afterOrder.filter((id, index) => beforeOrder[index] !== id));
  return [...new Set([...next.keys(), ...prior.keys()])].flatMap((id) => {
    const from = prior.get(id);
    const to = next.get(id);
    const item = to ?? from;
    if (!item || (from && to && !reordered.has(id) && sameJson(from, to))) return [];
    return [{ id, item, kind: from && to ? 'changed' as const : from ? 'removed' as const : 'added' as const }];
  });
}

function cardDiff(next: FrozenVersion['deck']['main'], previous: FrozenVersion['deck']['main']) {
  const now = new Map(next.map(({ name, count }) => [name, count]));
  const before = new Map(previous.map(({ name, count }) => [name, count]));
  return [...new Set([...now.keys(), ...before.keys()])].flatMap((name) => {
    const count = (now.get(name) ?? 0) - (before.get(name) ?? 0);
    return count ? [{ name, count }] : [];
  });
}

function VersionDelta({ current, previous }: { current: FrozenVersion; previous: FrozenVersion }) {
  const t = useT();
  const groups = (['rules', 'profiles', 'sideboard'] as const).map((key) =>
    [key, ruleDiff(current.ruleset[key] ?? [], previous.ruleset[key] ?? [])] as const);
  const cards = (['main', 'sideboard'] as const).map((key) => [key, cardDiff(current.deck[key], previous.deck[key])] as const);
  const changes = [...groups.flatMap(([, items]) => items.map(({ kind }) => kind)),
    ...cards.flatMap(([, items]) => items.map(({ count }) => count > 0 ? 'added' as const : 'removed' as const))];
  return <details className={styles.delta}>
    <summary>{t('botCup.changes')}{(['added', 'removed', 'changed'] as const).map((kind) => {
      const count = changes.filter((change) => change === kind).length;
      return count > 0 && <small key={kind} data-change={kind}>{t(`botCup.change.${kind}`)} {count}</small>;
    })}</summary>
    {!changes.length && <p>{t('botCup.noChanges')}</p>}
    {groups.map(([group, items]) => items.length > 0 && <div key={group}>
      <strong>{t(`botCup.${group}`)}</strong>
      <ul>{items.map(({ id, item, kind }) => <li key={id}>
        <span data-change={kind}>{t(`botCup.change.${kind}`)}</span> <RuleText text={label(item) || id} />
      </li>)}</ul>
    </div>)}
    {cards.map(([zone, items]) => items.length > 0 && <div key={zone}>
      <strong>{t(zone === 'main' ? 'botCup.mainDeck' : 'botCup.deckSideboard')}</strong>
      <ul>{items.map(({ name, count: delta }) => <li key={name}>
        <span data-change={delta > 0 ? 'added' : 'removed'}>{delta > 0 ? '+' : '−'}{Math.abs(delta)}</span> <CardPreviewName card={{ name }} />
      </li>)}</ul>
    </div>)}
  </details>;
}

export function FrozenVersions({ versions, previous }: { versions: FrozenVersion[]; previous?: FrozenVersion[] }) {
  const t = useT();
  return <section className={styles.panel}>
    <h2>{t('botCup.versions')}</h2>
    <div className={styles.versions}>{versions.map((version) => {
      const prior = previous?.find((item) => item.botId === version.botId);
      const deck = {
        main: version.deck.main.map(({ name, count }) => ({ name, amount: count })),
        sideboard: version.deck.sideboard.map(({ name, count }) => ({ name, amount: count })),
      };
      return <article className={styles.version} key={version.botId}>
        <header><h3><BotIdentity bot={version} size="md" /></h3><p>{t('botCup.version', { number: version.number })}</p></header>
        {prior && <VersionDelta current={version} previous={prior} />}
        <details>
          <summary>{t('botCup.mainAndSideboard')}</summary>
          <DeckListView {...deck} />
        </details>
        <RuleGroups ruleset={version.ruleset} cards={[...deck.main, ...deck.sideboard]} />
        <a className={styles.download}
          href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(version, null, 2))}
          download={`${version.botId}-${version.number}.json`}>{t('botCup.downloadVersion')}</a>
      </article>;
    })}</div>
  </section>;
}

export function DecisionCard({ decision, basePolicy }: { decision?: BotDecision; basePolicy?: string }) {
  const t = useT();
  if (!decision) return <section className={styles.decision} aria-label={t('botCup.decision')}><h2>{t('botCup.frameState')}</h2></section>;
  const title = decision.title ?? decision.rule?.title ?? decision.rule_id;
  const explanation = decision.explanation ?? decision.rule?.explanation;
  const fallback = decision.provenance?.kind === 'base_policy' || decision.source === 'fallback';
  const guard = decision.provenance?.kind === 'guard';
  const source = guard ? 'guardSource' : fallback ? 'baseSource' : title ? 'ruleSource' : 'actionSource';
  const profile = typeof decision.opponent_profile === 'string' ? decision.opponent_profile : decision.opponent_profile?.archetype;
  const choices = Array.isArray(decision.chosen) ? decision.chosen : decision.chosen ? [decision.chosen] : [];
  const action = replayDecisionText(t, decision, choices);
  const resource = decision.context?.choice_context;
  const targeting = decision.kind === 'target';
  const costs = resource?.costs ?? choices.flatMap(choice =>
    (targeting ? choice.battlefield?.ward_costs : decision.kind === 'priority' ? choice.additional_costs : undefined) ?? []);
  const offeredCards = resource?.offered_cards ?? [];
  const chosenExile = choices.find(choice => choice.choice_cost?.kind === 'exile')?.choice_cost;
  const reduction = chosenExile?.reduction ?? costs.find(cost => cost.kind === 'exile')?.reduction;
  const receipt = reductionReceipt(t, reduction);
  const displayedCosts = resource?.stage === 'select_amount' ? costs.filter(cost => cost.kind !== 'exile') : costs;
  const costLabel = resource?.reason === 'effect' ? 'effectChoice'
    : resource?.reason === 'ward' || (!resource && targeting) ? 'wardCost' : 'spellCost';
  const targets = decision.kind === 'target' || decision.kind === 'block_target'
    ? choices.flatMap((choice) => choice.card ? [choice.card] : choice.player ? [choice.player] : []) : [];
  const card = decision.context?.source_card;
  const cards = [card, resource?.affected_card, ...offeredCards, ...choices.map((item) => item.card), ...(decision.options ?? []).map((item) => item.card)]
    .flatMap((name) => name ? [{ name }] : []);
  return <section className={styles.decision} data-seat={decision.actor_seat} aria-label={t('botCup.decision')}>
    <div className={styles.decisionHeader}><strong>{decision.actor}</strong><small>{t(`botCup.${source}`)}</small></div>
    <h2><RuleText text={action || decision.kind || t('botCup.decision')} cards={cards} /></h2>
    {title && !decision.rule && <strong><RuleText text={title} cards={cards} /></strong>}
    {explanation && <p><RuleText text={explanation} cards={cards} /></p>}
    {fallback && !guard && !explanation && <p className={styles.muted}>{t('botCup.baseExplanation')}
      {decision.provenance?.policy || basePolicy ? <> · {decision.provenance?.policy ?? basePolicy}</> : null}</p>}
    <dl className={`${styles.ruleShape} ${styles.decisionMetadata}`}>
      {displayedCosts.length > 0 && <div className={styles.choiceCost}>
        <dt>{t(`botCup.${costLabel}`)}</dt><dd>{displayedCosts.map(cost => resourceCostText(t, cost))
          .join(t(resource?.stage === 'select_alternative' ? 'botCup.costOrSeparator' : 'botCup.costAndSeparator'))}</dd>
      </div>}
      {reduction && <div className={styles.choiceCost}>
        <dt>{t('botCup.exileReduction')}</dt>
        <dd>{receipt.map(text => <div key={text}>{text}</div>)}
          <small>{[
            t('botCup.announcedX', { count: reduction.announced_x }),
            t('botCup.genericBeforeReduction', { count: reduction.generic_before }),
            t('botCup.genericReductionPerCard', { count: reduction.per_card }),
            t('botCup.maxUsefulExiles', { count: reduction.max_useful_exiles }),
          ].join(' · ')}</small>
        </dd>
      </div>}
      {offeredCards.length > 0 && <div className={styles.choiceCost}>
        <dt>{t('botCup.offeredExiles')}</dt><dd className={styles.cardCounts}>{offeredCards.map((name, index) =>
          <CardPreviewName key={`${name}:${index}`} card={{ name }} />)}</dd>
      </div>}
      {card && <div><dt>{t('botCup.sourceCard')}</dt><dd><CardPreviewName card={{ name: card }} />
        {resource && <small>{t(resource.source_controller === 'self' ? 'botCup.sourceSelf' : 'botCup.sourceOpponent')}</small>}
      </dd></div>}
      {resource?.affected_card && <div><dt>{t(resource.reason === 'ward' ? 'botCup.affectedSpell' : 'botCup.affectedCard')}</dt>
        <dd><CardPreviewName card={{ name: resource.affected_card }} /></dd></div>}
      {targets.length > 0 && <div><dt>{t('botCup.target')}</dt><dd><RuleText text={targets.join(', ')} cards={cards} /></dd></div>}
      {profile && <div><dt>{t('botCup.profile')}</dt><dd>{profile}</dd></div>}
    </dl>
    {!!decision.options?.length && <details>
      <summary>{t('botCup.possibleActions')} <small>{decision.options.length}</small></summary>
      <ul>{decision.options.map((option, index) => {
        const choice = resource && resourceChoiceText(t, resource, [option]);
        const costs = option.additional_costs ?? option.battlefield?.ward_costs;
        const reduction = option.choice_cost?.kind === 'exile' ? reductionReceipt(t, option.choice_cost.reduction) : [];
        return <li key={`${option.id ?? ''}:${index}`}>
          {option.mode ? <RuleText cards={cards} text={[
            option.mode.text ?? option.type,
            option.mode.additional_mana_cost,
            option.mode.mana_affordable === undefined ? undefined
              : t(option.mode.mana_affordable ? 'botCup.manaAvailable' : 'botCup.insufficientMana'),
          ].filter(Boolean).join(' · ')} /> : choice ? <RuleText text={choice} cards={cards} />
            : option.card ? <CardPreviewName card={{ name: option.card }} />
            : option.player ?? (typeof option.value === 'boolean' ? undefined : option.value) ?? option.type ?? option.id}
          {!!costs?.length && <small className={styles.choiceOptionCost}>{costs.map(cost => resourceCostText(t, cost)).join(t('botCup.costAndSeparator'))}</small>}
          {reduction.length > 0 && <small className={styles.choiceOptionCost}>{reduction.join(' · ')}</small>}
        </li>;
      })}</ul>
    </details>}
    {decision.rule && <RuleCard data={decision.rule} cards={cards} showExplanation={false} />}
  </section>;
}
