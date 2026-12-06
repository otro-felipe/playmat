import { Download, Search } from 'lucide-react';
import { useState } from 'react';
import { useT, type MessageKey } from '../i18n';
import { CardPreviewName } from '../ui/CardMarkdown';
import { DeckListView } from '../ui/DeckListView';
import type { BotDecision, FrozenVersion, Rule } from './botTournamentApi';
import { reductionReceipt, replayDecisionText, resourceChoiceText, resourceCostText } from './botDecisionText';
import { BotIdentity } from './BotArchetype';
import { RuleCard, RuleText, type RuleKind } from './BotRuleCard';
import { archetypeLabel, archetypeTint } from './botStats';
import { ruleName } from './ruleWords';
import styles from './BotTournaments.module.css';

function matchupCondition(condition: unknown): boolean {
  if (Array.isArray(condition)) return condition.some(matchupCondition);
  if (!condition || typeof condition !== 'object') return false;
  return Object.entries(condition).some(([key, value]) =>
    key === 'opponent_is_archetype' || key === 'opponent_has_played' || key === 'opponent_has_revealed' || matchupCondition(value));
}

/** The first archetype a rule's conditions name, to group matchup rules by opponent. */
function opponentArchetype(condition: unknown): string | null {
  if (Array.isArray(condition)) return condition.map(opponentArchetype).find(Boolean) ?? null;
  if (!condition || typeof condition !== 'object') return null;
  for (const [key, value] of Object.entries(condition)) {
    if (key === 'opponent_is_archetype' && typeof value === 'string') return value;
    const nested = opponentArchetype(value);
    if (nested) return nested;
  }
  return null;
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

const ruleKey = (item: Rule, index: number) => item.id ?? item.archetype ?? String(index);

function ruleDiff(current: Rule[], before: Rule[]) {
  const indexOf = (items: Rule[]) => new Map(items.map((item, index) => [ruleKey(item, index), item]));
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

const zones = ['rules', 'profiles', 'sideboard'] as const;

function VersionDelta({ current, previous }: { current: FrozenVersion; previous: FrozenVersion }) {
  const t = useT();
  const groups = zones.map((key) => [key, ruleDiff(current.ruleset[key] ?? [], previous.ruleset[key] ?? [])] as const);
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
        <span data-change={kind}>{t(`botCup.change.${kind}`)}</span> <RuleText text={ruleName(item) || id} />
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

type Group = 'opening' | 'general' | 'matchups' | 'sideboard' | 'profiles' | 'deck';
const groupTitles: Record<Group, MessageKey> = {
  opening: 'botCup.openingRules', general: 'botCup.generalRules', matchups: 'botCup.matchupRules',
  sideboard: 'botCup.sideboard', profiles: 'botCup.profiles', deck: 'botCup.deckTab',
};

function strategyGroups(version: FrozenVersion): Record<Exclude<Group, 'deck'>, Rule[]> {
  const all = version.ruleset.rules ?? [];
  const opening = all.filter((rule) => rule.decision === 'mulligan' || rule.decision === 'bottom');
  const rest = all.filter((rule) => !opening.includes(rule));
  return {
    opening,
    general: rest.filter((rule) => !matchupCondition(rule.when)),
    matchups: rest.filter((rule) => matchupCondition(rule.when)),
    sideboard: version.ruleset.sideboard ?? [],
    profiles: version.ruleset.profiles ?? [],
  };
}

/** One bot's strategy: its rules by moment of the game, each saying when it applies, what must hold and what it does. */
function Strategy({ version, prior }: { version: FrozenVersion; prior?: FrozenVersion }) {
  const t = useT();
  const groups = strategyGroups(version);
  const order: Group[] = ['opening', 'general', 'matchups', 'sideboard', 'profiles', 'deck'];
  const available = order.filter((group) => group === 'deck' || groups[group].length > 0);
  const [chosen, setGroup] = useState<Group>(available[0]);
  const [query, setQuery] = useState('');
  const group = available.includes(chosen) ? chosen : available[0];
  const deck = {
    main: version.deck.main.map(({ name, count }) => ({ name, amount: count })),
    sideboard: version.deck.sideboard.map(({ name, count }) => ({ name, amount: count })),
  };
  const cards = [...deck.main, ...deck.sideboard];
  const changes = new Map(prior ? zones.flatMap((zone) => ruleDiff(version.ruleset[zone] ?? [], prior.ruleset[zone] ?? [])
    .flatMap(({ id, kind }) => kind === 'removed' ? [] : [[zone + ':' + id, kind] as const])) : []);
  const zoneOf = (current: Group) => current === 'sideboard' ? 'sideboard' : current === 'profiles' ? 'profiles' : 'rules';
  const kindOf = (current: Group): RuleKind => current === 'sideboard' ? 'sideboard' : current === 'profiles' ? 'profile' : 'rule';
  const needle = query.trim().toLowerCase();
  const rules = group === 'deck' ? [] : groups[group]
    .map((rule) => ({ rule, key: ruleKey(rule, (version.ruleset[zoneOf(group)] ?? []).indexOf(rule)) }))
    .filter(({ rule }) => !needle || JSON.stringify(rule).toLowerCase().includes(needle));
  const card = ({ rule, key }: (typeof rules)[number]) => <RuleCard key={key} data={rule} cards={cards} kind={kindOf(group)}
    change={changes.get(zoneOf(group) + ':' + key) as 'added' | 'changed' | undefined} />;
  const byOpponent = new Map<string, typeof rules>();
  if (group === 'matchups') for (const item of rules) {
    const archetype = opponentArchetype(item.rule.when) ?? '';
    byOpponent.set(archetype, [...byOpponent.get(archetype) ?? [], item]);
  }
  return <article className={styles.strategy} style={archetypeTint(version.archetype)}>
    <header className={styles.strategyHead}>
      <h3><BotIdentity bot={version} size="lg" /></h3>
      <p>{t('botCup.version', { number: version.number })}
        <a className={styles.download} href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(version, null, 2))}
          download={`${version.botId}-${version.number}.json`}><Download size={14} aria-hidden="true" />{t('botCup.downloadVersion')}</a>
      </p>
    </header>
    {prior && <VersionDelta current={version} previous={prior} />}
    <div className={styles.groupPicker}>
      {available.map((item) => <button key={item} type="button" aria-pressed={item === group} onClick={() => setGroup(item)}>
        {t(groupTitles[item])}{item !== 'deck' && <small>{groups[item].length}</small>}
      </button>)}
    </div>
    {group !== 'deck' && <label className={styles.ruleSearch}><Search size={16} aria-hidden="true" />
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder={t('botCup.strategySearch')} aria-label={t('botCup.strategySearch')} />
    </label>}
    {group === 'deck' ? <DeckListView {...deck} />
      : !rules.length ? <p className={styles.muted}>{t('botCup.strategyEmpty')}</p>
      : group === 'matchups' ? [...byOpponent].map(([archetype, items]) => <section key={archetype} className={styles.ruleSection}>
        {archetype && <h4>{archetypeLabel(archetype)}</h4>}
        <div className={styles.ruleList}>{items.map(card)}</div>
      </section>)
      : <div className={styles.ruleList}>{rules.map(card)}</div>}
  </article>;
}

/** Every bot's frozen strategy for the round: pick a bot on the left, read its rules on the right. */
export function Strategies({ versions, previous }: { versions: FrozenVersion[]; previous?: FrozenVersion[] }) {
  const t = useT();
  const [botId, setBot] = useState('');
  const version = versions.find((item) => item.botId === botId) ?? versions[0];
  if (!version) return <section className={styles.panel}><p className={styles.muted}>{t('botCup.versionsPending')}</p></section>;
  return <section className={styles.panel} aria-labelledby="bot-strategies">
    <h2 id="bot-strategies">{t('botCup.versions')}</h2>
    <p className={styles.muted}>{t('botCup.strategyIntro')}</p>
    <div className={styles.strategyLayout}>
      <div className={styles.strategyBots} role="group" aria-label={t('botCup.strategyBots')}>
        {versions.map((item) => <button key={item.botId} type="button" aria-pressed={item.botId === version.botId}
          style={archetypeTint(item.archetype)} onClick={() => setBot(item.botId)}>
          <BotIdentity bot={item} />
          <small>{t('botCup.ruleCount', { count: (item.ruleset.rules?.length ?? 0) + (item.ruleset.sideboard?.length ?? 0) })}</small>
        </button>)}
      </div>
      <Strategy key={version.botId} version={version} prior={previous?.find((item) => item.botId === version.botId)} />
    </div>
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
    {explanation && !decision.rule && <p><RuleText text={explanation} cards={cards} /></p>}
    {decision.rule && <RuleCard data={{ ...decision.rule, explanation: decision.rule.explanation ?? explanation }} cards={cards} matched />}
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
  </section>;
}
