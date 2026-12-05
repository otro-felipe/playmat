import type { Translate } from '../i18n';
import type { BotDecision, CostReduction, ReplayOption, ResourceChoice, ResourceCost } from './botTournamentApi';

export function resourceCostText(t: Translate, cost: ResourceCost): string {
  const count = cost.amount;
  switch (cost.kind) {
    case 'exile': return count == null ? t('botCup.costExile') : t('botCup.costExileCount', { count });
    case 'discard': return count == null ? t('botCup.costDiscard') : t('botCup.costDiscardCount', { count });
    case 'sacrifice': return count == null ? t('botCup.costSacrifice') : t('botCup.costSacrificeCount', { count });
    case 'mana': return cost.mana ? t('botCup.costMana', { mana: cost.mana }) : t('botCup.costPay');
    case 'pay_life': return count == null ? t('botCup.costLife') : t('botCup.costLifeCount', { count });
    case 'collect_evidence': return count == null ? t('botCup.costEvidence') : t('botCup.costEvidenceCount', { count });
    case 'alternative': return cost.alternatives?.map(item => resourceCostText(t, item)).join(t('botCup.costOrSeparator')) || t('botCup.costPay');
    default: return t('botCup.costPay');
  }
}

export function reductionReceipt(t: Translate, reduction?: CostReduction) {
  return [
    typeof reduction?.generic_saved === 'number' && t('botCup.genericManaSaved', { count: reduction.generic_saved }),
    typeof reduction?.redundant_cards === 'number' && t('botCup.redundantExiles', { count: reduction.redundant_cards }),
  ].filter((value): value is string => typeof value === 'string');
}

export function resourceChoiceText(t: Translate, context: ResourceChoice, options: readonly ReplayOption[]) {
  const [option] = options;
  if (!option) return;
  const response = typeof option.value === 'boolean' ? option.value
    : option.type === 'yes' ? true : option.type === 'decline' ? false : undefined;
  const costs = context.costs ?? [];
  const kind = option.choice_cost?.kind ?? costs[0]?.kind;
  if (context.stage === 'select_amount' && kind === 'exile' && typeof option.value === 'number') {
    return t('botCup.costExileCount', { count: option.value });
  }
  if (context.stage === 'select_alternative') {
    const cost = option.choice_cost ?? (response === undefined ? undefined : costs[response ? 0 : 1]);
    if (cost) {
      const label = resourceCostText(t, cost);
      return t('botCup.chooseCost', { cost: label[0].toLocaleLowerCase() + label.slice(1) });
    }
  }
  if (context.stage === 'offer' && response !== undefined) {
    return t(context.reason === 'ward'
      ? response ? 'botCup.payWard' : 'botCup.declineWard'
      : response ? 'botCup.acceptCost' : 'botCup.declineCost');
  }
  if (context.stage === 'select_cards') {
    const cards = options.flatMap(({ card }) => card ? [`[[${card}]]`] : []).join(', ');
    if (cards) {
      if (kind === 'exile') return t('botCup.selectExile', { cards });
      if (kind === 'discard') return t('botCup.selectDiscard', { cards });
      if (kind === 'sacrifice') return t('botCup.selectSacrifice', { cards });
    }
  }
}

export function replayDecisionText(t: Translate, decision: BotDecision, choices: readonly ReplayOption[]) {
  const context = decision.context?.choice_context;
  if (context) {
    const text = resourceChoiceText(t, context, choices);
    if (text) return text;
  }
  const [chosen] = choices;
  if (chosen?.type === 'pass') return t('botChallenge.pass');
  if (decision.kind === 'priority' && chosen?.card) {
    return t(chosen.type === 'ability' ? 'botCup.actionActivate' : 'botCup.actionPlay', { card: `[[${chosen.card}]]` });
  }
  if (decision.kind === 'target' && choices.length) {
    const targets = choices.flatMap(({ card, player }) => card ? [`[[${card}]]`]
      : player ? [t(player === 'self' ? 'botCup.targetSelf' : 'botChallenge.opponent')] : []);
    if (targets.length) return t('botCup.actionTarget', { targets: targets.join(', ') });
  }
  const selected = decision.selected;
  return typeof selected === 'string' ? selected : selected?.label ?? selected?.name ?? selected?.kind;
}
