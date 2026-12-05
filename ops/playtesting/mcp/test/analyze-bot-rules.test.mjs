import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeBotRules } from '../scripts/analyze-bot-rules.ts';

const tournamentId = '33333333-3333-4333-8333-333333333333';
const otherTournamentId = '33333333-3333-4333-8333-777777777777';
const botId = '44444444-4444-4444-8444-444444444444';
const opponentId = '55555555-5555-4555-8555-555555555555';
const otherOpponentId = '55555555-5555-4555-8555-777777777777';
const versionId = '22222222-2222-4222-8222-222222222222';
const matchA = '11111111-1111-4111-8111-111111111111';
const matchB = '11111111-1111-4111-8111-222222222222';
const matchC = '11111111-1111-4111-8111-333333333333';
const gameA = matchA + '-g1';
const gameB = matchA + '-g2';
const gameC = matchB + '-g1';

function decision(id, { seat = 0, rule = 'generic', kind = 'priority', alternatives = true, excluded = [], fallback = !rule, guarded = false } = {}) {
  return { id, seat, decision: kind, step: 'MAIN1', turn: 2, rule_id: rule, fallback, guarded,
    options: alternatives ? [{ type: 'card' }, { type: 'pass' }] : [{ type: 'pass' }],
    excluded_by: excluded, chosen: { type: 'pass' } };
}

async function archivedGame(directory, { gameId, ordinal, pages, tournament = tournamentId, round = 1, winner = 0,
  seat = 0, opponent = opponentId, status = 'finished', incomplete = false }) {
  const gameDirectory = join(directory, gameId);
  await mkdir(gameDirectory);
  const pageList = pages.map((_, number) => ({ pageNumber: number, artifact: {
    url: '/api/playtesting/bot-tournaments/' + tournament + '/games/' + gameId + '/pages/' + number,
  } }));
  await writeFile(join(gameDirectory, 'manifest.json'), JSON.stringify({
    id: gameId, roundNumber: round, ordinal, status, result: { winner },
    bots: seat === 0 ? [{ id: botId, versionId }, { id: opponent, name: 'Felipe Red', archetype: 'Mono Red' }]
      : [{ id: opponent, name: 'Felipe Red', archetype: 'Mono Red' }, { id: botId, versionId }],
    artifact: { pageCount: pages.length, decisionCount: pages.flatMap(page => page.decisions ?? page).length },
    pages: pageList,
  }));
  if (incomplete) return;
  for (const [number, page] of pages.entries()) {
    const ext = Array.isArray(page) ? '.decisions.json' : '.json';
    await writeFile(join(gameDirectory, 'page-' + String(number).padStart(5, '0') + ext), JSON.stringify(page));
  }
}

async function archive(t) {
  const input = await mkdtemp(join(tmpdir(), 'rule-analysis-'));
  t.after(() => rm(input, { recursive: true, force: true }));
  return { input, tournamentId, botId, round: 1 };
}

test('[BTM-AC-005] ranks umbrella use by decisions with alternatives and counts each game and series once', async t => {
  const options = await archive(t);
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, pages: [
    { events: [{ cursor: 24, decision: { id: 1 } }], decisions: [
      decision(1, { excluded: ['reserve'] }), decision(2, { alternatives: false }),
      decision(3, { seat: 1 }), decision(4, { rule: null, excluded: ['reserve'], guarded: true }),
    ] },
    [decision(5, { rule: 'rare', kind: 'target' }), decision(6, { rule: null, kind: 'target' })],
  ] });
  await archivedGame(options.input, { gameId: gameB, ordinal: 1, seat: 1, winner: 0, pages: [
    [decision(1, { seat: 1 }), decision(2, { seat: 1, rule: 'rare', kind: 'target', alternatives: false })],
  ] });
  await archivedGame(options.input, { gameId: gameC, ordinal: 2, opponent: otherOpponentId, winner: null,
    pages: [[decision(1), decision(2, { rule: null, alternatives: false }), decision(3, { rule: 'forced', alternatives: false })]] });
  await archivedGame(options.input, { gameId: matchC + '-g1', ordinal: 3, round: 2, pages: [[decision(1)]] });
  await archivedGame(options.input, { gameId: matchC + '-g2', ordinal: 3, tournament: otherTournamentId, pages: [[decision(1)]] });
  const report = await analyzeBotRules(options);
  assert.equal(report.versionId, versionId);
  assert.deepEqual(report.coverage, { games: 3, series: 2, prompts: 10, promptsWithAlternatives: 6 });
  assert.deepEqual(report.coverageByDecision, [
    { decision: 'priority', prompts: 7, promptsWithAlternatives: 4 },
    { decision: 'target', prompts: 3, promptsWithAlternatives: 2 },
  ]);
  assert.equal(report.rows[0].ruleId, 'generic');
  const generic = report.rows[0];
  assert.deepEqual({
    activations: generic.activations, games: generic.games, series: generic.series,
    withAlternatives: generic.withAlternatives, gamesWithAlternatives: generic.gamesWithAlternatives,
    outcomes: generic.gameOutcomes,
  }, { activations: 4, games: 3, series: 2, withAlternatives: 3, gamesWithAlternatives: 3,
    outcomes: { won: 1, lost: 1, drawn: 1 } });
  assert.deepEqual(generic.examples.map(({ gameId, decisionId, pageNumber, replayPath }) => ({ gameId, decisionId, pageNumber, replayPath })), [
    { gameId: gameA, decisionId: 1, pageNumber: 0, replayPath: '/tournaments/bots/' + tournamentId + '/replay/' + gameA + '?frame=24' },
    { gameId: gameA, decisionId: 2, pageNumber: 0, replayPath: '/tournaments/bots/' + tournamentId + '/replay/' + gameA },
    { gameId: gameB, decisionId: 1, pageNumber: 0, replayPath: '/tournaments/bots/' + tournamentId + '/replay/' + gameB },
    { gameId: gameC, decisionId: 1, pageNumber: 0, replayPath: '/tournaments/bots/' + tournamentId + '/replay/' + gameC },
  ]);
  assert.equal(report.rows.find(row => row.kind === 'excluded').activations, 2);
  assert.equal(report.rows.find(row => row.kind === 'fallback' && row.decision === 'priority').guarded, 1);
  assert.equal(report.rows.find(row => row.kind === 'fallback' && row.decision === 'target').activations, 1);
});

test('[BTM-AC-005] finds one rule and pages exact evidence for a selected opponent', async t => {
  const options = await archive(t);
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, pages: [[decision(1), decision(2)]] });
  await archivedGame(options.input, { gameId: gameB, ordinal: 1, pages: [[decision(1, { alternatives: false }), decision(2)]] });
  await archivedGame(options.input, { gameId: gameC, ordinal: 2, opponent: otherOpponentId, pages: [[decision(1)]] });
  const report = await analyzeBotRules({ ...options, ruleId: 'generic', kind: 'chosen',
    opponentId, exampleOffset: 2, exampleLimit: 1 });
  assert.equal(report.coverage.series, 1);
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].activations, 4);
  assert.deepEqual(report.rows[0].examples.map(({ gameId, decisionId }) => [gameId, decisionId]), [[gameB, 1]]);
  assert.equal(report.rows[0].nextExampleOffset, 3);
  const competing = await analyzeBotRules({ ...options, ruleId: 'generic', kind: 'chosen',
    opponentId, alternativeExamples: true, exampleOffset: 2, exampleLimit: 1 });
  assert.equal(competing.rows[0].activations, 4);
  assert.deepEqual(competing.rows[0].examples.map(({ gameId, decisionId }) => [gameId, decisionId]), [[gameB, 2]]);
  assert.equal(competing.rows[0].nextExampleOffset, null);
});

test('[BTM-AC-005] compares discretionary choices by actual opponent and distinct completed games', async t => {
  const options = await archive(t);
  const push = { type: 'card', card: 'Fatal Push', zone: 'hand', controller: 'self' };
  const pass = { type: 'pass', value: false };
  function choose(id, { chosen = push, step = 'MAIN1', alternatives = [push, pass], ...settings } = {}) {
    return { ...decision(id, settings), step, chosen: { ...chosen, id: 'option-' + id },
      options: alternatives.map((option, index) => ({ ...option, id: 'option-' + (index + 1) })) };
  }
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, winner: 1, pages: [
    { events: [{ cursor: 24, decision: { id: 1 } }], decisions: [
      choose(1), choose(2), choose(3, { chosen: pass }), choose(4, { step: 'COMBAT' }),
      choose(5, { rule: 'forced', alternatives: [push, push] }), choose(6, { seat: 1 }),
    ] },
  ] });
  await archivedGame(options.input, { gameId: gameB, ordinal: 1, seat: 1, winner: 1, pages: [[choose(1, { seat: 1, chosen: pass })]] });
  await archivedGame(options.input, { gameId: gameC, ordinal: 2, opponent: otherOpponentId, winner: null, pages: [[choose(1)]] });
  await archivedGame(options.input, { gameId: matchC + '-g1', ordinal: 3, pages: [[choose(1, { alternatives: [push] })]] });
  await archivedGame(options.input, { gameId: matchC + '-g2', ordinal: 3, status: 'running', pages: [[choose(1)]] });

  assert.equal(Object.hasOwn(await analyzeBotRules(options), 'decisionMatchups'), false);
  const report = (await analyzeBotRules({ ...options, decisionMatchups: true })).decisionMatchups;
  assert.equal(report.association, 'descriptive');
  assert.equal(report.totalRows, 4);
  assert.deepEqual(report.rows.map(row => row.winRate), [0, 0, 0, 0.5]);
  const [selected] = report.rows.filter(row => row.opponentId === opponentId && row.step === 'MAIN1' && row.chosen.card);
  assert.equal(selected.opponentName, 'Felipe Red');
  assert.equal(selected.opponentArchetype, 'Mono Red');
  assert.equal(selected.ruleId, 'generic');
  assert.deepEqual(selected.chosen, push);
  assert.equal(selected.activations, 2);
  assert.equal(selected.games, 1);
  assert.deepEqual(selected.gameOutcomes, { won: 0, lost: 1, drawn: 0 });
  assert.equal(selected.matchupGames, 3);
  assert.equal(selected.matchupWinRate, 2 / 3);
  assert.equal(selected.deltaWinRate, -2 / 3);
  assert.deepEqual(selected.examples, [{ gameId: gameA, decisionId: 1, pageNumber: 0, turn: 2, step: 'MAIN1',
    outcome: 'lost', replayPath: '/tournaments/bots/' + tournamentId + '/replay/' + gameA + '?frame=24' }]);
  assert.deepEqual(report.rows.find(row => row.opponentId === otherOpponentId).gameOutcomes, { won: 0, lost: 0, drawn: 1 });

  const script = fileURLToPath(new URL('../scripts/analyze-bot-rules.ts', import.meta.url));
  const command = [script, '--input', options.input, '--bot', botId, '--tournament', tournamentId, '--round', '1',
    '--decision-matchups', '--rule', 'generic', '--opponent', opponentId, '--limit', '1', '--min-games', '2',
    '--examples', '1', '--example-offset', '1'];
  const filtered = JSON.parse(execFileSync(process.execPath, command, { encoding: 'utf8' })).decisionMatchups;
  assert.equal(filtered.minGames, 2);
  assert.equal(filtered.totalRows, 1);
  assert.deepEqual(filtered.rows[0].chosen, pass);
  assert.equal(filtered.rows[0].games, 2);
  assert.equal(filtered.rows[0].examples[0].gameId, gameB);
  assert.equal(filtered.rows[0].examples[0].outcome, 'won');
  assert.equal(filtered.rows[0].nextExampleOffset, null);
  assert.equal(filtered.nextMatchupOffset, null);
  const pages = await Promise.all([0, 2].map(matchupOffset => analyzeBotRules({ ...options, decisionMatchups: true,
    matchupOffset, limit: 2, exampleLimit: 0 })));
  assert.equal(pages[0].decisionMatchups.nextMatchupOffset, 2);
  assert.equal(pages[1].decisionMatchups.nextMatchupOffset, null);
  assert.deepEqual(pages.flatMap(page => page.decisionMatchups.rows.map(({ examples, ...row }) => row)),
    report.rows.map(({ examples, ...row }) => ({ ...row, nextExampleOffset: null })));
  const withoutPriority = JSON.parse(execFileSync(process.execPath, [...command, '--decision', 'mulligan'],
    { encoding: 'utf8' })).decisionMatchups;
  assert.equal(withoutPriority.totalRows, 0);
  await assert.rejects(() => analyzeBotRules({ ...options, decisionMatchups: true, minGames: 0 }), /minimum game count/i);
  await assert.rejects(() => analyzeBotRules({ ...options, decisionMatchups: true, matchupOffset: -1 }), /nonnegative offsets/i);
});

test('[BTM-AC-005] separates identical mode indices by spell, displayed effect and decision source', async t => {
  const options = await archive(t);
  const fira = { type: 'mode', index: 1, mode: { text: 'Fira', additional_mana_cost: '{2}' } };
  function select(id, spell, { source = 'rule', choice = fira, offered = choice } = {}) {
    return { ...decision(id), decision: 'mode', observation: { source_card: spell },
      rule_id: source === 'rule' ? 'mode-choice' : null, fallback: source === 'fallback',
      options: [offered, { type: 'mode', index: 0 }], chosen: { ...choice, mode: { ...choice.mode, mana_affordable: true } } };
  }
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, pages: [[
    select(1, 'Fire Magic'), select(2, 'Fire Magic'), select(3, 'Other Spell'),
    select(4, 'Fire Magic', { choice: { ...fira, mode: { ...fira.mode, additional_mana_cost: '{4}' } } }),
    select(5, 'Fire Magic', { source: 'fallback' }), select(6, 'Fire Magic', { offered: { type: 'stop' } }),
  ]] });
  const report = (await analyzeBotRules({ ...options, decisionMatchups: true, decision: 'mode' })).decisionMatchups;
  assert.equal(report.totalRows, 4);
  const shared = report.rows.find(row => row.activations === 2);
  assert.equal(shared.sourceCard, 'Fire Magic');
  assert.equal(shared.ruleId, 'mode-choice');
  assert.deepEqual(shared.chosen, fira);
  const fallback = (await analyzeBotRules({ ...options, decisionMatchups: true, kind: 'fallback' })).decisionMatchups;
  assert.equal(fallback.totalRows, 1);
  assert.equal(fallback.rows[0].source, 'fallback');
  assert.equal(fallback.rows[0].ruleId, null);
});

test('[BTM-AC-007] counts engine-confirmed canceled spell mana attempts independently from rule activations', async t => {
  const options = await archive(t);
  const payment = (id, seat, status, priority) => ({ id, seat, status, card: 'Inevitable Defeat',
    mana_cost: '{1}{R}{W}{B}', turn: 4, step: 'PRECOMBAT_MAIN', priority_decision_id: priority });
  const attempted = (id, extra) => ({ ...decision(id, extra), chosen: { type: 'card', card: 'Inevitable Defeat' } });
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, pages: [
    { events: [{ cursor: 24, decision: { id: 1 } }], decisions: [attempted(1), attempted(2), attempted(3, { seat: 1 })] },
    { events: [], decisions: [], spellManaPayments: [payment(1, 0, 'canceled', 1), payment(2, 0, 'paid', 2),
      payment(3, 1, 'canceled', 3)] },
  ] });
  await archivedGame(options.input, { gameId: gameB, ordinal: 1, seat: 1, pages: [
    [attempted(1, { seat: 1 }), attempted(2, { seat: 1 })],
  ] });
  await writeFile(join(options.input, gameB, 'page-00000.spell-mana-payments.json'), JSON.stringify([
    payment(1, 1, 'canceled', 1), payment(2, 1, 'canceled', 2),
  ]));
  await archivedGame(options.input, { gameId: gameC, ordinal: 2, pages: [[attempted(1), attempted(2)]] });
  const report = await analyzeBotRules({ ...options, ruleId: 'generic', kind: 'chosen' });
  assert.equal(report.rows[0].activations, 6);
  assert.deepEqual({ ...report.spellManaPayments, examples: undefined }, {
    attempts: 4, paid: 1, canceled: 3, gamesWithRecords: 2, seriesWithRecords: 1, gamesWithCancellations: 2,
    seriesWithCancellations: 1, examples: undefined, nextExampleOffset: null,
  });
  const [first] = report.spellManaPayments.examples;
  assert.deepEqual({ gameId: first.gameId, decisionId: first.decisionId, pageNumber: first.pageNumber, replayPath: first.replayPath }, {
    gameId: gameA, decisionId: 1, pageNumber: 1, replayPath: '/tournaments/bots/' + tournamentId + '/replay/' + gameA + '?frame=24',
  });
  const second = await analyzeBotRules({ ...options, exampleOffset: 1, exampleLimit: 1 });
  assert.equal(second.spellManaPayments.examples[0].gameId, gameB);
  assert.equal(second.spellManaPayments.nextExampleOffset, 2);
});

test('[BTM-AC-007] attributes unlinked payments to the right seat and rejects a cross-seat link', async t => {
  const options = await archive(t);
  const payment = { id: 1, seat: 0, status: 'canceled', card: null, mana_cost: '{1}', turn: 2, step: 'PRECOMBAT_MAIN' };
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, pages: [
    { events: [], decisions: [decision(1, { seat: 1 })], spellManaPayments: [payment] },
  ] });
  const report = await analyzeBotRules(options);
  assert.equal(report.spellManaPayments.canceled, 1);
  assert.equal(report.spellManaPayments.examples[0].decisionId, null);
  assert.equal(report.spellManaPayments.examples[0].card, null);
  const byRule = await analyzeBotRules({ ...options, ruleId: 'generic' });
  assert.equal(byRule.spellManaPayments.canceled, 0);
  await writeFile(join(options.input, gameA, 'page-00000.json'), JSON.stringify({
    events: [], decisions: [decision(1, { seat: 1 })], spellManaPayments: [{ ...payment, priority_decision_id: 1 }],
  }));
  await assert.rejects(() => analyzeBotRules(options), /Invalid spell mana payment decision link/);
});

test('[BTM-AC-005] refuses incomplete downloads or mismatched decision counts', async t => {
  const options = await archive(t);
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, incomplete: true, pages: [[decision(1)]] });
  await assert.rejects(() => analyzeBotRules(options), /Missing decoded page 0.*-g1/);
  await writeFile(join(options.input, gameA, 'page-00000.decisions.json'), '[]');
  await assert.rejects(() => analyzeBotRules(options), /Decision count does not match.*-g1/);
});

test('[BTM-AC-006] reports the first evidenced public inference for each G1 seat only when requested', async t => {
  const options = await archive(t);
  const observed = (id, seat, turn, basis, profile = null, evidence = []) => ({
    ...decision(id, { seat }), turn,
    observation: { archetype_basis: basis, opponent_archetype: profile, archetype_evidence: evidence },
  });
  await archivedGame(options.input, { gameId: gameA, ordinal: 1, pages: [
    [observed(1, 0, 1, 'declared', 'registered', ['not-public']), decision(2, { seat: 1 }),
      observed(3, 0, 1, 'inferred', 'missing-evidence')],
    [observed(4, 0, 2, 'inferred', 'red', ['Mountain', 'Monastery Swiftspear']),
      observed(5, 0, 3, 'inferred', 'other', ['Light Up the Stage'])],
  ] });
  await archivedGame(options.input, { gameId: gameB, ordinal: 1, pages: [
    [observed(1, 0, 1, 'inferred', 'sideboarded', ['Mountain'])],
  ] });
  await archivedGame(options.input, { gameId: gameC, ordinal: 2, opponent: otherOpponentId, pages: [
    [observed(1, 0, 1, 'unknown'), observed(2, 1, 2, 'ambiguous', null, ['Swamp'])],
  ] });
  assert.equal(Object.hasOwn(await analyzeBotRules(options), 'gameOneProfiles'), false);
  const first = await analyzeBotRules({ ...options, profiles: true, limit: 1 });
  assert.deepEqual(first.gameOneProfiles, [{ gameId: gameA, round: 1, seats: [
    { seat: 0, botId, status: 'inferred', profile: 'red', basis: 'inferred',
      evidence: ['Mountain', 'Monastery Swiftspear'], turn: 2, decisionId: 4, pageNumber: 1 },
    { seat: 1, botId: opponentId, status: 'profile_trace_missing' },
  ] }]);
  assert.equal(first.nextProfileOffset, 1);
  const second = await analyzeBotRules({ ...options, profiles: true, limit: 1, profileOffset: 1 });
  assert.deepEqual(second.gameOneProfiles, [{ gameId: gameC, round: 1, seats: [
    { seat: 0, botId, status: 'no_public_inference' },
    { seat: 1, botId: otherOpponentId, status: 'no_public_inference' },
  ] }]);
  assert.equal(second.nextProfileOffset, null);
});
