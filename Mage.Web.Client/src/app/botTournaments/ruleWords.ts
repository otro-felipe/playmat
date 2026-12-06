import type { Rule } from './botTournamentApi';
import type { MessageKey, Translate } from '../i18n';
import messages from '../i18n/en/botTournaments';

/** Rule fields whose string value names a card. */
export const cardKeys = new Set(['card', 'hand_has', 'source_card', 'affected_card']);
/** Keys that only group or frame their contents and print no label of their own. */
export const silentKeys = new Set(['filter']);

const known = (key: string): key is MessageKey => Object.hasOwn(messages, key);
export const humanize = (key: string) => key.replaceAll(/[_-]+/g, ' ').trim().replace(/^./, (first) => first.toUpperCase());

/** A message from the rule vocabulary, or the raw word made readable when the vocabulary has none. */
export function word(t: Translate, family: 'key' | 'value' | 'do' | 'decision', name: string) {
  const key = `botRule.${family}.${name.toLowerCase()}`;
  return known(key) ? t(key) : humanize(name);
}

/** A condition key read as a label and a comparison: `lands_in_hand_at_least` → "Lands in hand", "≥". */
export function conditionLabel(t: Translate, key: string): { label: string; operator: string | null } {
  const match = /^(.*?)_?(at_least|at_most)$/.exec(key);
  if (!match) return { label: silentKeys.has(key) ? '' : word(t, 'key', key), operator: null };
  return { label: match[1] ? word(t, 'key', match[1]) : '', operator: match[2] === 'at_least' ? '≥' : '≤' };
}

/** A rule's name: its title, or its id spelled out. */
export const ruleName = (rule: { title?: string; archetype?: string; id?: string; decision?: string }) =>
  rule.title ?? (rule.id ? humanize(rule.id) : rule.archetype ? humanize(rule.archetype) : rule.decision ? humanize(rule.decision) : '');

/**
 * The rules the engine tries before this one at the same moment. It sorts a ruleset by priority (ties keep their
 * order) and takes the first rule whose conditions hold and that picks an option, so a rule acts only when none of
 * these did. Rules that only exclude options or defer never decide, so they are left out.
 */
export function earlierRules(all: Rule[], rule: Rule): Rule[] {
  if (!rule.decision || typeof rule.priority !== 'number') return [];
  const index = all.indexOf(rule);
  return all.filter((other, position) => other !== rule && other.decision === rule.decision
    && typeof other.priority === 'number'
    && (other.priority > rule.priority! || (other.priority === rule.priority && position < index))
    && !['defer', 'exclude'].includes(String(other.then?.type)))
    .sort((a, b) => b.priority! - a.priority!);
}
