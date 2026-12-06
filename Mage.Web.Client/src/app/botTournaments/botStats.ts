import type { CSSProperties } from 'react';
import { archetypeColors, canonicalArchetype } from '../../core/decks/archetypes/library.mjs';
import { archetypeIdentity, archetypeStyle } from '../ui/archetypeIdentity';
import type { Entry, Outcomes, Pairing } from './botTournamentApi';

/** Which results a win rate counts: whole series (BO3 matches) or the individual games inside them. */
export type RateMode = 'series' | 'games';

export const noOutcomes = (): Outcomes => ({ wins: 0, losses: 0, draws: 0 });
export const played = (outcomes: Outcomes) => outcomes.wins + outcomes.losses + outcomes.draws;
/** wins over everything played, draws included; null without a sample */
export const winRate = (outcomes: Outcomes | null | undefined) => outcomes && played(outcomes) ? outcomes.wins / played(outcomes) : null;

const WUBRG = /^[wubrg]{2,5}$/;

/** The archetype as people read it: the catalog's label, or a stored slug spelled out (selesnya-aggro → Selesnya Aggro). */
export function archetypeLabel(archetype: string) {
  const label = canonicalArchetype('Pioneer', archetype) ?? archetype;
  if (label !== archetype || !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(archetype)) return label;
  return archetype.split('-').map((word) => WUBRG.test(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)).join(' ');
}

/** The name whose colors draw the archetype: its own when the name carries them, else its catalog label. */
export function archetypeMarkName(archetype: string) {
  return archetypeColors(archetype) === null ? archetypeLabel(archetype) : archetype;
}

/** One pairing from `bot`'s side, or null when the two never met in this round. */
export function matchup(pairings: readonly Pairing[], bot: string, opponent: string, mode: RateMode): Outcomes | null {
  for (const pair of pairings) {
    const mine = pair.a === bot && pair.b === opponent ? 'a' : pair.b === bot && pair.a === opponent ? 'b' : null;
    if (!mine) continue;
    const counts = mode === 'series' ? pair : pair.games;
    if (!counts) return null;
    return mine === 'a'
      ? { wins: counts.aWins, losses: counts.bWins, draws: counts.draws }
      : { wins: counts.bWins, losses: counts.aWins, draws: counts.draws };
  }
  return null;
}

export type BotLine = Pick<Entry, 'botId' | 'name' | 'archetype'> & {
  rank: number;
  /** pairings won, lost and drawn: what the standings rank */
  pairings: Outcomes;
  series: Outcomes;
  /** null when the round reports no per-game results */
  games: Outcomes | null;
};

/**
 * Every bot's totals over one round's pairings, ranked by pairings won and then series win rate.
 * `ranks` (the final standings) wins over the computed order when given.
 */
export function roundLines(
  pairings: readonly Pairing[],
  bots: readonly Pick<Entry, 'botId' | 'name' | 'archetype'>[],
  ranks?: ReadonlyMap<string, number>,
): BotLine[] {
  const known = new Map(bots.map((bot) => [bot.botId, bot]));
  const ids = [...new Set([...bots.map(({ botId }) => botId), ...pairings.flatMap(({ a, b }) => [a, b])])];
  const lines = ids.map((botId) => {
    const bot = known.get(botId) ?? { botId, name: botId, archetype: '' };
    const line: BotLine = { ...bot, rank: 0, pairings: noOutcomes(), series: noOutcomes(), games: null };
    for (const pair of pairings) {
      if (pair.a !== botId && pair.b !== botId) continue;
      const opponent = pair.a === botId ? pair.b : pair.a;
      const series = matchup([pair], botId, opponent, 'series')!;
      for (const key of ['wins', 'losses', 'draws'] as const) line.series[key] += series[key];
      const games = matchup([pair], botId, opponent, 'games');
      if (games) {
        line.games ??= noOutcomes();
        for (const key of ['wins', 'losses', 'draws'] as const) line.games[key] += games[key];
      }
      // a pairing still playing counts toward neither column
      if (pair.completed !== pair.total) continue;
      const winner = pair.winner !== undefined ? pair.winner
        : series.wins === series.losses ? null : series.wins > series.losses ? botId : opponent;
      line.pairings[winner === null ? 'draws' : winner === botId ? 'wins' : 'losses']++;
    }
    return line;
  });
  lines.sort((x, y) => (ranks ? (ranks.get(x.botId) ?? Infinity) - (ranks.get(y.botId) ?? Infinity) : 0)
    || y.pairings.wins - x.pairings.wins
    || (winRate(y.series) ?? -1) - (winRate(x.series) ?? -1)
    || x.name.localeCompare(y.name));
  for (const [index, line] of lines.entries()) {
    const previous = lines[index - 1];
    line.rank = ranks?.get(line.botId) ?? (previous && previous.pairings.wins === line.pairings.wins
      && winRate(previous.series) === winRate(line.series) ? previous.rank : index + 1);
  }
  return lines;
}

/**
 * A cell's background for a win rate: green above even, red below, stronger the further from 50%.
 * Kept as a mix with the mat so the text on it keeps its contrast.
 */
export function heat(rate: number | null) {
  if (rate === null) return undefined;
  const strength = Math.round(Math.min(1, Math.abs(rate - 0.5) * 2) * 46);
  const hue = rate >= 0.5 ? 'var(--sage)' : 'var(--oxblood-lit)';
  return `color-mix(in srgb, ${hue} ${strength}%, var(--mat-900))`;
}

/** A cell's background for a change in win rate: green where it rose, red where it fell, full at 25 points. */
export function deltaHeat(delta: number) {
  const strength = Math.round(Math.min(1, Math.abs(delta) / .25) * 46);
  if (!strength) return undefined;
  return `color-mix(in srgb, ${delta > 0 ? 'var(--sage)' : 'var(--oxblood-lit)'} ${strength}%, var(--mat-900))`;
}

/** `--tint`, `--tint-end` and `--tint-gradient` in the bot's archetype colors, for surfaces drawn in them. */
export function archetypeTint(archetype: string): CSSProperties {
  return archetypeStyle(archetypeIdentity(archetypeMarkName(archetype)).colors);
}

/** The message naming what a mode counts; a BO1 tournament's series are single matches. */
export function modeLabel(mode: RateMode, bestOf: number) {
  return mode === 'games' ? 'botCup.mode.games' as const : bestOf === 3 ? 'botCup.mode.series' as const : 'botCup.mode.matches' as const;
}
