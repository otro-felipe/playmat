#!/usr/bin/env node
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const gameIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-g(?:[1-9]|1[0-2])$/i;
const kinds = ['chosen', 'excluded', 'fallback'] as const;
type Kind = (typeof kinds)[number];
type Outcome = 'won' | 'lost' | 'drawn';
type Outcomes = Record<Outcome, number>;

type AnalysisOptions = {
  input: string;
  tournamentId: string;
  botId: string;
  round: number;
  opponentId?: string;
  ruleId?: string;
  kind?: Kind;
  limit?: number;
  exampleLimit?: number;
  alternativeExamples?: boolean;
  exampleOffset?: number;
  profiles?: boolean;
  profileOffset?: number;
  decisionMatchups?: boolean;
  decision?: string;
  matchupOffset?: number;
  minGames?: number;
};

type Bot = { id: string; versionId: string; name?: string; archetype?: string };
type Manifest = {
  id: string;
  roundNumber: number;
  ordinal: number;
  status: string;
  bots: [Bot, Bot];
  result: { winner: number | null };
  artifact: { pageCount: number; decisionCount: number };
  pages: { pageNumber: number; artifact: { url: string } }[];
};
type Game = { id: string; matchId: string; ordinal: number; seat: number; manifest: Manifest; outcome: Outcome };
type Decision = {
  id: number;
  seat: number;
  decision: string;
  turn: number;
  step: string;
  rule_id: string | null;
  fallback: boolean;
  guarded: boolean;
  overridden?: boolean;
  excluded_by: string[];
  options: unknown[];
  chosen?: unknown;
  observation?: { opponent_archetype?: string | null; archetype_basis?: string; archetype_evidence?: string[];
    source_card?: string | null };
};
type SpellManaPayment = {
  id: number;
  seat: number;
  status: 'paid' | 'canceled';
  card: string | null;
  mana_cost: string;
  turn: number;
  step: string;
  priority_decision_id?: number;
  last_mana_decision_id?: number;
};
type PaymentExample = {
  gameId: string;
  attemptId: number;
  decisionId: number | null;
  priorityDecisionId: number | null;
  lastManaDecisionId: number | null;
  pageNumber: number;
  turn: number;
  step: string;
  card: string | null;
  manaCost: string;
  ruleId: string | null;
  replayPath: string;
};
type PublicInference = { profile: string; basis: 'inferred'; evidence: string[]; turn: number; decisionId: number; pageNumber: number };
type ProfileSeat = { seat: number; botId: string; observed: boolean; first?: PublicInference };
type Example = {
  gameId: string;
  decisionId: number;
  pageNumber: number;
  turn: number;
  step: string;
  replayPath: string;
};
type Row = {
  kind: Kind;
  ruleId: string | null;
  decision: string;
  activations: number;
  withAlternatives: number;
  guarded: number;
  games: Set<string>;
  gamesWithAlternatives: Set<string>;
  series: Set<string>;
  gameOutcomes: Outcomes;
  examples: Example[];
};
type SemanticOption = {
  type: string;
  card?: string;
  player?: string;
  zone?: string;
  controller?: string;
  index?: number;
  value?: string | number | boolean;
  mode?: { text?: string; additional_mana_cost?: string };
};
type MatchupRow = {
  opponentId: string;
  opponentName?: string;
  opponentArchetype?: string;
  decision: string;
  step: string;
  sourceCard: string | null;
  source: ReturnType<typeof decisionSource>;
  ruleId: string | null;
  chosen: SemanticOption;
  activations: number;
  games: number;
  gameOutcomes: Outcomes;
  examples: (Example & { outcome: Outcome })[];
};

function integer(value: number, minimum: number, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function semanticOption(raw: unknown): SemanticOption | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { type, card, player, zone, controller, index, value, mode } = raw as Partial<SemanticOption>;
  if (!type || typeof type !== 'string' || type === 'stop' || type === 'unknown') return undefined;
  const modeText = typeof mode?.text === 'string' ? mode.text : undefined;
  const modeCost = typeof mode?.additional_mana_cost === 'string' ? mode.additional_mana_cost : undefined;
  return {
    type,
    ...(typeof card === 'string' && { card }), ...(typeof player === 'string' && { player }),
    ...(typeof zone === 'string' && { zone }), ...(typeof controller === 'string' && { controller }),
    ...(typeof index === 'number' && { index }),
    ...((typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') && { value }),
    ...((modeText !== undefined || modeCost !== undefined) && { mode: { text: modeText, additional_mana_cost: modeCost } }),
  };
}

function decisionSource(decision: Decision) {
  if (decision.guarded) return 'guard';
  if (decision.overridden) return 'override';
  if (decision.rule_id) return 'rule';
  return decision.fallback ? 'fallback' : 'engine';
}

const emptyOutcomes = (): Outcomes => ({ won: 0, lost: 0, drawn: 0 });
const gameCount = ({ won, lost, drawn }: Outcomes) => won + lost + drawn;

async function readJSON(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function selectedGames({ input, tournamentId, round, botId, opponentId }: AnalysisOptions) {
  const games: Game[] = [];
  const sourcePath = '/api/playtesting/bot-tournaments/' + tournamentId + '/games/';
  for (const entry of await readdir(input, { withFileTypes: true })) {
    const id = entry.name;
    if (!entry.isDirectory() || !gameIdPattern.test(id)) continue;
    const manifest = await readJSON(path.join(input, id, 'manifest.json')) as Manifest | undefined;
    if (manifest?.roundNumber !== round || manifest.status !== 'finished') continue;
    const firstPage = manifest.pages?.[0]?.artifact?.url;
    if (!firstPage || new URL(firstPage, 'https://replay.invalid').pathname !== sourcePath + id + '/pages/0') continue;
    const seat = manifest.bots?.findIndex(bot => bot.id === botId);
    if (seat !== 0 && seat !== 1) continue;
    if (opponentId && manifest.bots[1 - seat]?.id !== opponentId) continue;
    if (manifest.id !== id || !uuid.test(manifest.bots[seat].versionId) || ![0, 1, null].includes(manifest.result?.winner)
      || !integer(manifest.ordinal, 1) || !integer(manifest.artifact?.decisionCount, 0)
      || manifest.artifact?.pageCount !== manifest.pages.length) {
      throw new Error('Invalid manifest for ' + id);
    }
    const { winner } = manifest.result;
    const outcome = winner === null ? 'drawn' : winner === seat ? 'won' : 'lost';
    games.push({ id, matchId: id.slice(0, 36), ordinal: manifest.ordinal, seat, manifest, outcome });
  }
  return games.sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id));
}

async function readDecisions(folder: string, pageNumber: number, gameId: string) {
  const file = path.join(folder, 'page-' + String(pageNumber).padStart(5, '0'));
  const full = await readJSON(file + '.json') as { decisions: Decision[]; spellManaPayments?: SpellManaPayment[];
    events: { cursor: number; decision?: { id: number } }[] } | undefined;
  const decisions = full?.decisions ?? await readJSON(file + '.decisions.json') as Decision[] | undefined;
  const payments = (full ? full.spellManaPayments : await readJSON(file + '.spell-mana-payments.json')) as SpellManaPayment[] | undefined;
  if (decisions === undefined) throw new Error('Missing decoded page ' + pageNumber + ' for ' + gameId);
  if (!Array.isArray(decisions)) throw new Error('Invalid decisions on page ' + pageNumber + ' for ' + gameId);
  if (payments !== undefined && !Array.isArray(payments)) throw new Error('Invalid spell mana payments on page ' + pageNumber + ' for ' + gameId);
  const frames = new Map<number, number>();
  for (const { cursor, decision } of full?.events ?? []) {
    if (decision && integer(cursor, 0)) frames.set(decision.id, cursor);
  }
  return { decisions, frames, payments: payments ?? [] };
}

function recordPublicInference(seat: ProfileSeat, decision: Decision, pageNumber: number) {
  const { opponent_archetype: profile, archetype_basis: basis, archetype_evidence: evidence } = decision.observation ?? {};
  if (typeof basis !== 'string' || !Array.isArray(evidence) || !evidence.every(card => typeof card === 'string')) return;
  seat.observed = true;
  if (basis === 'inferred' && typeof profile === 'string' && profile && evidence.length &&
    (!seat.first || decision.id < seat.first.decisionId)) {
    seat.first = { profile, basis, evidence, turn: decision.turn, decisionId: decision.id, pageNumber };
  }
}

export async function analyzeBotRules(options: AnalysisOptions) {
  const { input, tournamentId, botId, round, ruleId, kind, opponentId, alternativeExamples = false,
    limit = 25, exampleLimit = 5, exampleOffset = 0, profiles = false, profileOffset = 0,
    decisionMatchups = false, decision: decisionFilter, matchupOffset = 0, minGames = 1 } = options;
  if (!uuid.test(tournamentId) || !uuid.test(botId) || (opponentId && !uuid.test(opponentId)) || !integer(round, 1, 9)) {
    throw new Error('Provide a tournament ID, bot ID and round from 1 to 9');
  }
  if ((kind !== undefined && !kinds.includes(kind)) || !integer(limit, 1, 100) ||
    !integer(exampleLimit, 0, 25) || !integer(exampleOffset, 0) || !integer(profileOffset, 0) || !integer(matchupOffset, 0)) {
    throw new Error('Use a valid kind, 1 to 100 rows, 0 to 25 examples per row and nonnegative offsets');
  }
  if (!integer(minGames, 1)) throw new Error('Use a positive integer for minimum game count');
  const games = await selectedGames(options);
  const versionIds = new Set(games.map(game => game.manifest.bots[game.seat].versionId));
  if (versionIds.size > 1) throw new Error('Multiple frozen versions for the same bot and round');
  const [versionId = null] = versionIds;
  const coverage = { games: games.length, series: new Set(games.map(game => game.matchId)).size, prompts: 0, promptsWithAlternatives: 0 };
  const groups = new Map<string, Row>();
  const matchupGroups = new Map<string, MatchupRow>();
  const matchupBaselines = new Map<string, Outcomes>();
  const coverageByDecision = new Map<string, { decision: string; prompts: number; promptsWithAlternatives: number }>();
  const gameOnes = profiles ? games.filter(game => game.id.endsWith('-g1')) : [];
  const requestedProfiles = new Set(gameOnes.slice(profileOffset, profileOffset + limit).map(game => game.id));
  const gameOneProfiles = [];
  const paymentCounts = { attempts: 0, paid: 0, canceled: 0 };
  const gamesWithPayments = new Set<string>();
  const seriesWithPayments = new Set<string>();
  const gamesWithCancellations = new Set<string>();
  const seriesWithCancellations = new Set<string>();
  const paymentExamples: PaymentExample[] = [];
  const replayLink = (id: string, frame?: number) =>
    '/tournaments/bots/' + tournamentId + '/replay/' + id + (frame === undefined ? '' : '?frame=' + frame);
  function recordMatchup(game: Game, decision: Decision, pageNumber: number, frame: number | undefined, counted: Set<string>) {
    if (decisionFilter !== undefined && decision.decision !== decisionFilter) return;
    const source = decisionSource(decision);
    const selectedRule = source === 'rule' ? decision.rule_id : null;
    if ((ruleId !== undefined && selectedRule !== ruleId) || kind === 'excluded' || (kind === 'chosen' && !selectedRule) ||
      (kind === 'fallback' && source !== 'fallback' && source !== 'guard')) return;
    const chosen = semanticOption(decision.chosen);
    if (!chosen) return;
    const offered = new Set<string>();
    for (const raw of decision.options) {
      const option = semanticOption(raw);
      if (option) offered.add(JSON.stringify(option));
    }
    if (offered.size < 2 || !offered.has(JSON.stringify(chosen))) return;

    const opponent = game.manifest.bots[1 - game.seat];
    const sourceCard = decision.observation?.source_card ?? null;
    const key = JSON.stringify([opponent.id, decision.decision, decision.step, sourceCard, source, selectedRule, chosen]);
    let row = matchupGroups.get(key);
    if (!row) {
      row = {
        opponentId: opponent.id, opponentName: opponent.name, opponentArchetype: opponent.archetype,
        decision: decision.decision, step: decision.step, sourceCard, source, ruleId: selectedRule, chosen,
        activations: 0, games: 0, gameOutcomes: emptyOutcomes(), examples: [],
      };
      matchupGroups.set(key, row);
    }
    row.activations++;
    if (counted.has(key)) return;
    counted.add(key);
    const exampleIndex = row.games++;
    row.gameOutcomes[game.outcome]++;
    if (exampleIndex >= exampleOffset && exampleIndex - exampleOffset < exampleLimit) {
      row.examples.push({ gameId: game.id, decisionId: decision.id, pageNumber, turn: decision.turn, step: decision.step,
        outcome: game.outcome, replayPath: replayLink(game.id, frame) });
    }
  }

  function record(game: Game, decision: Decision, occurrence: Kind, id: string | null, pageNumber: number, frame: number | undefined) {
    if ((ruleId !== undefined && id !== ruleId) || (kind !== undefined && occurrence !== kind)) return;
    const key = JSON.stringify([occurrence, id, decision.decision]);
    let row = groups.get(key);
    if (!row) {
      row = {
        kind: occurrence, ruleId: id, decision: decision.decision, activations: 0, withAlternatives: 0, guarded: 0,
        games: new Set(), gamesWithAlternatives: new Set(), series: new Set(),
        gameOutcomes: emptyOutcomes(), examples: [],
      };
      groups.set(key, row);
    }
    row.activations++;
    const hasAlternatives = decision.options.length > 1;
    if (hasAlternatives) {
      row.withAlternatives++;
      row.gamesWithAlternatives.add(game.id);
    }
    if (occurrence === 'fallback' && decision.guarded) row.guarded++;
    if (!row.games.has(game.id)) {
      row.games.add(game.id);
      row.gameOutcomes[game.outcome]++;
    }
    row.series.add(game.matchId);
    const exampleIndex = (alternativeExamples ? row.withAlternatives : row.activations) - 1;
    if ((!alternativeExamples || hasAlternatives) && exampleIndex >= exampleOffset && exampleIndex - exampleOffset < exampleLimit) {
      row.examples.push({ gameId: game.id, decisionId: decision.id, pageNumber, turn: decision.turn, step: decision.step,
        replayPath: replayLink(game.id, frame) });
    }
  }

  for (const game of games) {
    const seen = new Set<number>();
    const countedMatchups = decisionMatchups ? new Set<string>() : null;
    if (countedMatchups) {
      const opponent = game.manifest.bots[1 - game.seat];
      const baseline = matchupBaselines.get(opponent.id) ?? emptyOutcomes();
      baseline[game.outcome]++;
      matchupBaselines.set(opponent.id, baseline);
    }
    const paymentPrompts = new Map<number, Pick<Decision, 'seat' | 'decision' | 'rule_id' | 'fallback'>>();
    const frameCursors = new Map<number, number>();
    let attemptsSeen = 0;
    const folder = path.join(input, game.id);
    const profileSeats = requestedProfiles.has(game.id)
      ? game.manifest.bots.map<ProfileSeat>((bot, seat) => ({ botId: bot.id, seat, observed: false })) : null;
    for (const [pageNumber, page] of game.manifest.pages.entries()) {
      if (page.pageNumber !== pageNumber) throw new Error('Replay page order changed for ' + game.id);
      const { decisions, frames, payments } = await readDecisions(folder, pageNumber, game.id);
      for (const [id, cursor] of frames) frameCursors.set(id, cursor);
      for (const decision of decisions) {
        if (!integer(decision.id, 1) || seen.has(decision.id) || (decision.seat !== 0 && decision.seat !== 1)
          || !Array.isArray(decision.options) || !Array.isArray(decision.excluded_by)) {
          throw new Error('Invalid or repeated decision on page ' + pageNumber + ' for ' + game.id);
        }
        seen.add(decision.id);
        if (decision.decision === 'priority' || decision.decision === 'mana') {
          const { seat, decision: prompt, rule_id, fallback } = decision;
          paymentPrompts.set(decision.id, { seat, decision: prompt, rule_id, fallback });
        }
        if (profileSeats) recordPublicInference(profileSeats[decision.seat], decision, pageNumber);
        if (decision.seat !== game.seat) continue;
        let promptCoverage = coverageByDecision.get(decision.decision);
        if (!promptCoverage) {
          promptCoverage = { decision: decision.decision, prompts: 0, promptsWithAlternatives: 0 };
          coverageByDecision.set(decision.decision, promptCoverage);
        }
        promptCoverage.prompts++;
        coverage.prompts++;
        if (decision.options.length > 1) {
          promptCoverage.promptsWithAlternatives++;
          coverage.promptsWithAlternatives++;
        }
        const frame = frames.get(decision.id);
        if (countedMatchups) recordMatchup(game, decision, pageNumber, frame, countedMatchups);
        if (decision.rule_id) record(game, decision, 'chosen', decision.rule_id, pageNumber, frame);
        for (const excluded of new Set(decision.excluded_by)) record(game, decision, 'excluded', excluded, pageNumber, frame);
        if (decision.fallback) record(game, decision, 'fallback', null, pageNumber, frame);
      }
      for (const payment of payments) {
        if (!payment || payment.id !== ++attemptsSeen || (payment.seat !== 0 && payment.seat !== 1)
          || (payment.status !== 'paid' && payment.status !== 'canceled') || !integer(payment.turn, 0)
          || typeof payment.step !== 'string' || (payment.card !== null && typeof payment.card !== 'string')
          || !payment.mana_cost || typeof payment.mana_cost !== 'string') {
          throw new Error('Invalid spell mana payment on page ' + pageNumber + ' for ' + game.id);
        }
        const priorityId = payment.priority_decision_id;
        const manaId = payment.last_mana_decision_id;
        const priority = priorityId === undefined ? undefined : paymentPrompts.get(priorityId);
        const mana = manaId === undefined ? undefined : paymentPrompts.get(manaId);
        if ((priorityId !== undefined && (priority?.seat !== payment.seat || priority?.decision !== 'priority'))
          || (manaId !== undefined && (mana?.seat !== payment.seat || mana?.decision !== 'mana'))
          || (priorityId !== undefined && manaId !== undefined && priorityId >= manaId)) {
          throw new Error('Invalid spell mana payment decision link for ' + game.id);
        }
        if (payment.seat !== game.seat || (ruleId !== undefined && priority?.rule_id !== ruleId)
          || (kind === 'chosen' && !priority?.rule_id) || (kind === 'fallback' && !priority?.fallback)
          || kind === 'excluded') continue;
        paymentCounts.attempts++;
        paymentCounts[payment.status]++;
        gamesWithPayments.add(game.id);
        seriesWithPayments.add(game.matchId);
        if (payment.status !== 'canceled') continue;
        gamesWithCancellations.add(game.id);
        seriesWithCancellations.add(game.matchId);
        const exampleIndex = paymentCounts.canceled - 1;
        if (exampleIndex >= exampleOffset && exampleIndex - exampleOffset < exampleLimit) {
          const decisionId = priorityId ?? manaId ?? null;
          paymentExamples.push({
            gameId: game.id, attemptId: payment.id, decisionId, priorityDecisionId: priorityId ?? null,
            lastManaDecisionId: manaId ?? null, pageNumber, turn: payment.turn, step: payment.step,
            card: payment.card, manaCost: payment.mana_cost, ruleId: priority?.rule_id ?? null,
            replayPath: replayLink(game.id, decisionId === null ? undefined : frameCursors.get(decisionId)),
          });
        }
      }
    }
    if (seen.size !== game.manifest.artifact.decisionCount) throw new Error('Decision count does not match ' + game.id);
    if (profileSeats) gameOneProfiles.push({ gameId: game.id, round, seats: profileSeats.map(({ seat, botId, first, observed }) =>
      first ? { seat, botId, status: 'inferred', ...first }
        : { seat, botId, status: observed ? 'no_public_inference' : 'profile_trace_missing' }) });
  }
  const rows = [...groups.values()].sort((a, b) =>
    b.gamesWithAlternatives.size - a.gamesWithAlternatives.size || b.withAlternatives - a.withAlternatives ||
    b.activations - a.activations || (a.ruleId ?? '').localeCompare(b.ruleId ?? '') ||
    a.decision.localeCompare(b.decision) || a.kind.localeCompare(b.kind));
  const matchups = [...matchupGroups].filter(([, row]) => row.games >= minGames).sort(([keyA, a], [keyB, b]) =>
    a.gameOutcomes.won / a.games - b.gameOutcomes.won / b.games || b.games - a.games || keyA.localeCompare(keyB));
  return {
    tournamentId, round, botId, versionId, ...(opponentId && { opponentId }), coverage, totalRows: rows.length,
    coverageByDecision: [...coverageByDecision.values()].sort((a, b) => a.decision.localeCompare(b.decision)),
    spellManaPayments: {
      ...paymentCounts, gamesWithRecords: gamesWithPayments.size, seriesWithRecords: seriesWithPayments.size,
      gamesWithCancellations: gamesWithCancellations.size, seriesWithCancellations: seriesWithCancellations.size,
      examples: paymentExamples, nextExampleOffset: paymentExamples.length && exampleOffset + exampleLimit < paymentCounts.canceled
        ? exampleOffset + exampleLimit : null,
    },
    ...(profiles && { gameOneProfiles, nextProfileOffset: profileOffset + limit < gameOnes.length ? profileOffset + limit : null }),
    ...(decisionMatchups && { decisionMatchups: {
      association: 'descriptive', unit: 'game', minGames, totalRows: matchups.length,
      nextMatchupOffset: matchupOffset + limit < matchups.length ? matchupOffset + limit : null,
      rows: matchups.slice(matchupOffset, matchupOffset + limit).map(([, row]) => {
        const baseline = matchupBaselines.get(row.opponentId)!;
        const matchupGames = gameCount(baseline);
        const matchupWinRate = baseline.won / matchupGames;
        const winRate = row.gameOutcomes.won / row.games;
        return { ...row, winRate, matchupGames, matchupWinRate, deltaWinRate: winRate - matchupWinRate,
          nextExampleOffset: row.examples.length && exampleOffset + exampleLimit < row.games ? exampleOffset + exampleLimit : null };
      }),
    } }),
    rows: rows.slice(0, limit).map(({ games, gamesWithAlternatives, series, ...row }) => ({
      ...row, games: games.size, gamesWithAlternatives: gamesWithAlternatives.size, series: series.size,
      nextExampleOffset: row.examples.length && exampleOffset + exampleLimit < (alternativeExamples ? row.withAlternatives : row.activations)
        ? exampleOffset + exampleLimit : null,
    })),
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      input: { type: 'string', default: './bot-replays' }, tournament: { type: 'string' }, bot: { type: 'string' },
      round: { type: 'string' }, opponent: { type: 'string' }, rule: { type: 'string' }, kind: { type: 'string' },
      limit: { type: 'string', default: '25' }, examples: { type: 'string', default: '5' }, 'example-offset': { type: 'string', default: '0' },
      'alternative-examples': { type: 'boolean' },
      profiles: { type: 'boolean' }, 'profile-offset': { type: 'string', default: '0' },
      'decision-matchups': { type: 'boolean' }, decision: { type: 'string' },
      'matchup-offset': { type: 'string', default: '0' }, 'min-games': { type: 'string', default: '1' },
    } });
    if (!values.tournament || !values.bot || !values.round) throw new Error('Provide --tournament, --bot and --round');
    const result = await analyzeBotRules({
      input: values.input, tournamentId: values.tournament, botId: values.bot, round: Number(values.round),
      opponentId: values.opponent, ruleId: values.rule, kind: values.kind as Kind | undefined,
      alternativeExamples: values['alternative-examples'],
      profiles: values.profiles, profileOffset: Number(values['profile-offset']),
      decisionMatchups: values['decision-matchups'], decision: values.decision,
      matchupOffset: Number(values['matchup-offset']), minGames: Number(values['min-games']),
      limit: Number(values.limit), exampleLimit: Number(values.examples), exampleOffset: Number(values['example-offset']),
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
