import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describeAgentDecision, projectedChoices } from '../dist/engine-core.mjs';
import { createMcpServer } from '../src/server.mjs';

const gameId = '00000000-0000-4000-8000-000000000001';
const otherGame = '00000000-0000-4000-8000-000000000002';
const choice = (id, kind = 'amount', instruction = 'Choose an amount') => ({
  id, kind, instruction, choices: [{ id: `${id}-answer`, type: 'number', label: `Answer for ${id}` }],
});

async function fixture(t, { first = choice('first'), onResponse = () => {}, evidence = true, initial = {}, authorized = () => true, actor = {}, chatCursor } = {}) {
  const listeners = new Set();
  const applied = [];
  const players = [
    { id: 'pilot', yourSeat: true, battlefield: [] },
    { id: 'rival', yourSeat: false, battlefield: [] },
  ];
  let state = {
    gameId, cursor: 42, epoch: 1, turn: 3, status: 'active', activePlayerId: 'pilot',
    phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN', priority: 'self', decision: first,
    stack: [], players, ownHand: [],
    ...(evidence ? { sequenceEvidence: {
      epoch: 'fixture', resolutionRevision: 0, resolutions: {}, publicActions: { pilot: 0, rival: 0 },
      informationRevision: 0, combatRevision: 0, combatDamage: [],
    } } : {}),
    ...initial,
  };
  const update = (patch) => {
    state = { ...state, cursor: state.cursor + 1, ...patch };
    for (const listener of listeners) listener();
  };
  const engine = {
    chatCursor,
    snapshot: () => state,
    subscribe: (handler) => { listeners.add(handler); return () => listeners.delete(handler); },
    async respond(decisionId, choiceId, value, line) {
      const answer = { decisionId, choiceId, value, ...(line && { line }) };
      applied.push(answer);
      await onResponse(answer, update, state);
      return { submitted: true, gameId, cursor: state.cursor };
    },
  };
  const server = createMcpServer({
    authorize: async (token) => token === 'fixture' && authorized() ? { accountId: 'fixture', engineName: 'pilot', scopes: ['play'], ...actor } : null,
    createEngine: () => engine,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new Client({ name: 'isolated-line-fixture', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`), {
    requestInit: { headers: { Authorization: 'Bearer fixture' } },
  }));
  t.after(async () => { await client.close(); server.closeAllConnections(); server.close(); });
  const call = async (name, args, options) => {
    const r = await client.callTool({ name, arguments: args }, undefined, options);
    return { isError: r.isError === true, result: JSON.parse(r.content[0].text), structured: r.structuredContent };
  };
  const request = {
    gameId, cursor: state.cursor, commandId: 'round-1', actions: [
      { kind: 'choose', decisionId: first.id, choiceId: first.choices[0].id, value: 2 },
    ],
  };
  return { call, request, applied, update, listTools: () => client.listTools(),
    rawCall: (name, args) => client.callTool({ name, arguments: args }) };
}

test('[PM-LINE-MCP-1] a cross-field schema rejection returns the failing action without starting the line', async (t) => {
  const f = await fixture(t);
  const { isError, result, structured } = await f.call('play_line', { ...f.request, view: 'compact', actions: [
    ...f.request.actions, { kind: 'pass_until', destination: 'current_turn' },
  ] });
  assert.equal(isError, false);
  assert.deepEqual(structured, result);
  assert.equal(result.code, 'invalid_line_arguments');
  assert.equal(result.status, 'rejected');
  assert.equal(result.stage, 'schema');
  assert.equal(result.actionIndex, 1);
  assert.deepEqual(result.issues[0].path, ['actions', 1]);
  assert.match(result.issues[0].message, /current_turn/);
  assert.equal(result.cursor, f.request.cursor);
  assert.equal(result.appliedDecisions, 0);
  assert.equal(result.planOwnsExecution, false);
  assert.equal(result.commandId, f.request.commandId);
  assert.deepEqual(f.applied, []);
});

test('[PM-LINE-02] the native MCP schema accepts unique stop events and rejects invalid lists before playing', async (t) => {
  const f = await fixture(t, { first: readyToPass('main') });
  const pass = { kind: 'pass_until', destination: 'current_turn', step: 'PRECOMBAT_MAIN', priority: 'self' };
  for (const stopOn of [['new_spell', 'new_spell'], ['opponent_action']]) {
    const { result } = await f.call('play_line', { ...f.request, actions: [{ ...pass, stopOn }] });
    assert.equal(result.code, 'invalid_line_arguments');
    assert.equal(result.stage, 'schema');
    assert.equal(result.appliedDecisions, 0);
    assert.equal(result.issues[0].path[2], 'stopOn');
  }
  const { result } = await f.call('play_line', { ...f.request, actions: [{ ...pass, stopOn: [] }] });
  assert.equal(result.status, 'completed');
  assert.equal(result.lastDestination.step, 'PRECOMBAT_MAIN');
  assert.equal(result.state.decision.id, 'main');
  assert.deepEqual(f.applied, []);
});

test('a target role alone rejects the whole line and identifies both supported target guards', async (t) => {
  const f = await fixture(t);
  const { result } = await f.call('play_line', { ...f.request, actions: [...f.request.actions, {
    kind: 'choose', guard: { kind: 'target', targetRole: 0 }, select: { objectId: 'visible-target' },
  }] });
  assert.equal(result.code, 'invalid_line_arguments');
  assert.equal(result.actionIndex, 1);
  for (const field of ['guard.targetSourceId', 'guard.targetRole', 'select.objectId', 'guard.instruction'])
    assert.ok(result.message.includes(field), 'Missing repair field '+field);
  assert.equal(result.appliedDecisions, 0);
  assert.deepEqual(f.applied, []);
});

test('both documented choose target guards match and apply the exact public option', async (t) => {
  const guide = await readFile(new URL('../guides/turn-planning.md', import.meta.url), 'utf8');
  const section = guide.split('### Guard a target prompt')[1]?.split(/\n#{1,3} /)[0] ?? '';
  const actions = [...section.matchAll(/```json\s*([\s\S]*?)```/g)].map(match => JSON.parse(match[1]));
  assert.equal(actions.length, 2);
  const ids = { '<source-id>': 'visible-source', '<target-id>': 'rival' };
  for (const action of actions) {
    const step = JSON.parse(JSON.stringify(action), (_key, value) => typeof value === 'string' ? ids[value] ?? value : value);
    const first = { id: 'current', kind: 'target', targetSourceId: 'visible-source', targetRole: 0,
      instruction: 'Select target player', choices: [
        { id: 'option-self', type: 'player', objectId: 'pilot', label: 'Pilot' },
        { id: 'option-rival', type: 'player', objectId: 'rival', label: 'Rival' },
      ] };
    const f = await fixture(t, { first, onResponse: (_, update) => update({ decision: readyToPass('after-target') }) });
    const {result} = await f.call('play_line', { ...f.request, actions: [step] });
    assert.equal(result.status, 'completed', result.stopReason);
    assert.deepEqual(f.applied.map(answer => answer.choiceId), ['option-rival']);

    const differentPrompt = step.guard.instruction
      ? { ...first, instruction: first.instruction + '?' }
      : { ...first, targetSourceId: 'a-different-visible-source' };
    const mismatch = await fixture(t, { first: differentPrompt });
    const stopped = await mismatch.call('play_line', { ...mismatch.request, actions: [step], waitMs: 100 });
    assert.equal(stopped.result.status, 'interrupted');
    assert.deepEqual(mismatch.applied, []);
  }
});

test('[PM-LINE-MCP-1] native stale line transport preserves the preflight rejection and safe retry details', async (t) => {
  const f = await fixture(t);
  f.update({ decision: choice('new') });
  const { isError, result, structured } = await f.call('play_line', { ...f.request, view: 'compact' });
  assert.equal(isError, false);
  assert.deepEqual(structured, result);
  assert.equal(result.code, 'stale_decision');
  assert.equal(result.status, 'rejected');
  assert.equal(result.stage, 'preflight');
  assert.equal(result.requestedCursor, f.request.cursor);
  assert.equal(result.cursor, result.state.cursor);
  assert.equal(result.appliedDecisions, 0);
  assert.equal(result.gameId, f.request.gameId);
  assert.equal(result.state.cursor, f.request.cursor + 1);
  assert.equal(result.recovery, 'replan_from_state');
  assert.deepEqual(f.applied, []);
});

test('a pass destination already reached completes with zero native decisions', async t => {
  const f = await fixture(t, { first: readyToPass('end'), initial: { phase: 'END', step: 'END_TURN' } });
  const { result } = await f.call('play_line', { ...f.request, actions: [
    { kind: 'pass_until', destination: 'end_step', policy: 'if_no_play' },
  ] });
  assert.equal(result.status, 'completed');
  assert.equal(result.appliedDecisions, 0);
  assert.equal(result.requestedCursor, result.state.cursor);
  assert.equal(result.lastSubmission, undefined);
  assert.deepEqual(f.applied, []);
});

test('a recovered receipt exposes the current decision cursor and retains its historical progress', async (t) => {
  const f = await fixture(t, { onResponse: (_, update) => update({ decision: choice('second') }) });
  const { result: initial } = await f.call('play_line', { ...f.request, waitMs: 100 });
  assert.equal(initial.status, 'completed');
  f.update({ decision: choice('third') });
  for (const view of ['full', 'compact']) {
    const { result } = await f.call('wait_for_decision', { gameId, commandId: f.request.commandId, view });
    assert.equal(result.needsAgent, true);
    assert.equal(result.cursor, result.state.cursor);
    assert.equal(result.progressCursor, initial.cursor);
    assert.equal(result.state.decision.id, 'third');
  }
  const { result: recovered } = await f.call('play_line', f.request);
  const { result: continued } = await f.call('play_line', {
    gameId, cursor: recovered.cursor, commandId: 'third-answer',
    actions: [{ kind: 'choose', decisionId: 'third', choiceId: 'third-answer', value: 1 }], waitMs: 100,
  });
  assert.equal(continued.status, 'completed');
  assert.deepEqual(f.applied.map(r => r.decisionId), ['first', 'third']);
});

test('[PM-LINE-MCP-2] the turn guide examples pass the published native MCP input contracts', async (t) => {
  const f = await fixture(t);
  const { result: { text: guide } } = await f.call('get_guide', { guideId: 'turn-planning' });
  const examples = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, body]) => JSON.parse(body));
  const lines = examples.filter(({ actions }) => actions);
  const commandIds = new Set(lines.map(line => line.commandId));
  for (const id of ['rage-lethal-001', 'skip-unavailable-land-001', 'resolve-visible-response-001',
    'animate-and-attack-001', 'burn-and-land-001', 'order-triggers-001',
    'land-cast-attack-001', 'burst-at-own-nemesis-001', 'rage-valiant-001', 'cast-valiant-attack-001', 'valiant-attack-002', 'saga-entry-001', 'opening-land-after-bottom', 'pass-to-own-draw-001', 'opening-upkeep-draw-001', 'shock-to-combat-001']) {
    assert.ok(commandIds.has(id), `Missing guide example ${id}`);
  }
  const explained = lines.find(line => line.commandId === 'shock-to-combat-001');
  assert.match(explained.explanation, /^I cast \[Shock\]\(card:\/\/Shock\) at my opponent before combat\.\n\n- \*\*Chosen line\*\*.+\n- \*\*Alternative\*\*.+\n- \*\*Why\*\*/);
  const { tools } = await f.listTools();
  const { explanation, reasoning } = tools.find(tool => tool.name === 'play_line').inputSchema.properties;
  assert.match(explanation.description, /Markdown/);
  assert.match(explanation.description, /first-person sentence/i);
  assert.match(explanation.description, /blank line/i);
  assert.match(tools.find(tool => tool.name === 'play_line').description, /public chat summary/i);
  assert.match(reasoning.description, /Markdown/);
  assert.match(explained.explanation, /before combat/i);
  assert.match(explained.explanation, /if they respond/i);
  assert.match(explained.explanation, /waiting could/i);
  const forecast = lines.find(line => line.commandId === 'cast-valiant-attack-001');
  assert.equal(forecast.expectedStackIds, undefined);
  assert.equal(forecast.declineExiledCard.stackId, undefined);
  assert.ok(forecast.actions.every(action => action.reevaluateAfter === undefined));
  assert.deepEqual(forecast.actions.map(a => a.kind), ['play', 'play', 'choose', 'attack', 'pass_until']);
  assert.equal(forecast.actions[0].select.objectId, forecast.declineExiledCard.sourceId);
  assert.ok(forecast.actions[1].expectTriggers.some(t => t.sourceId === forecast.declineExiledCard.sourceId && t.abilityText === forecast.declineExiledCard.abilityText));
  assert.deepEqual(forecast.actions[3].attackers, [forecast.declineExiledCard.sourceId]);
  assert.equal(forecast.actions[4].destination, 'end_step');
  assert.equal(examples[0].commandId, 'rage-lethal-001', 'The XMage fixture binds the first JSON example');
  assert.equal(examples[0].actions[0].select.objectId, '<rage-object-id>');
  for (const id of ['rage-lethal-001', 'respond-with-shock-001', 'rage-valiant-001']) {
    const cast = lines.find(line => line.commandId === id).actions.find(action => action.targets);
    for (const target of cast.targets) {
      assert.equal(target.select.zone, 'battlefield');
      assert.equal(target.targetZone, undefined, 'the card location does not establish the prompt domain');
    }
  }
  const passToEnd = [{ kind: 'pass_until', destination: 'end_step', policy: 'if_no_play' }];
  const combat = lines.find(line => line.commandId === 'shock-to-combat-001');
  assert.deepEqual(combat.actions.map(action => action.kind), ['play', 'pass_until']);
  assert.deepEqual(combat.actions[1], { kind: 'pass_until', destination: 'current_turn', step: 'BEGIN_COMBAT', priority: 'self', policy: 'if_no_play' });
  assert.ok(combat.actions[0].targets?.length === 1 && combat.actions[0].payWith?.length === 1);
  const withoutLand = lines.find(line => line.commandId === 'skip-unavailable-land-001');
  assert.deepEqual(withoutLand.actions, passToEnd, 'Recover from an unavailable land without queuing it again');
  const continuation = lines.find(line => line.commandId === 'resolve-visible-response-001');
  assert.deepEqual(continuation.expectedStackIds.toSorted(),
    ['<burst-lightning-stack-id>', '<fatal-push-stack-id>', '<prowess-trigger-stack-id>'],
    'Adopt both the opposing response and the two previously visible friendly objects');
  assert.deepEqual(continuation.actions, passToEnd);
  for (const args of lines) {
    const { isError, result } = await f.call('play_line', args);
    assert.equal(isError, false, args.commandId);
    assert.equal(result.stage, 'preflight', JSON.stringify(result.issues));
    assert.equal(result.code, 'stale_decision', args.commandId);
    assert.equal(result.appliedDecisions, 0);
  }
  const recover = examples.find(({ timeoutMs }) => timeoutMs);
  assert.equal(recover.commandId, lines[0].commandId);
  assert.equal(recover.gameId, lines[0].gameId);
  const { result } = await f.call('wait_for_decision', recover);
  assert.equal(result.code, 'unknown_command');
  assert.deepEqual(f.applied, []);
});

test('[PM-LINE-WAIT-1] published command waits and skipped opening draw run through native HTTP', async t => {
  const openingPhase = { turn: 1, phase: 'BEGINNING', step: 'UPKEEP', priority: 'self' };
  const f = await fixture(t, {
    first: readyToPass('upkeep'), initial: openingPhase,
    onResponse: (_answer, update) => update({ phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN', decision: readyToPass('main') }),
  });
  const { result: { text } } = await f.call('get_guide', { guideId: 'turn-planning' });
  const examples = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, json]) => JSON.parse(json));
  const opening = examples.find(args => args.commandId === 'opening-upkeep-draw-001');
  const { result: skipped } = await f.call('play_line', { ...opening, cursor: f.request.cursor });
  assert.equal(skipped.reason, 'destination_skipped');
  assert.equal(skipped.lastDestination.step, 'PRECOMBAT_MAIN');
  assert.equal(skipped.needsAgent, true);
  assert.equal(f.applied.length, 1);
  const [line, wait] = examples.filter(args => args.commandId === 'pass-to-own-draw-001');
  assert.equal(line.waitMs, 0);
  assert.deepEqual(wait, { gameId: line.gameId, commandId: line.commandId, timeoutMs: 25000, view: 'compact' });
  f.update({ priority: 'opponent', decision: null });
  const { result: first } = await f.call('play_line', { ...line, cursor: skipped.state.cursor + 1 });
  assert.equal(first.waitingFor, 'opponent');
  const bad = await f.rawCall('wait_for_decision', { ...wait, timeoutMs: 45000 });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /timeoutMs/);
  assert.match(bad.content[0].text, /25000/);
  const pending = f.call('wait_for_decision', wait);
  f.update({ sequenceEvidence: { epoch: 'fixture', resolutionRevision: 0, resolutions: {},
    publicActions: { pilot: 0, rival: 1 }, informationRevision: 0, combatRevision: 0, combatDamage: [] } });
  const response = readyToPass('rival-response');
  response.choices.push({ id: 'response', type: 'object' });
  f.update({ priority: 'self', decision: response });
  const { result: stopped } = await pending;
  assert.equal(stopped.sequenceId, first.sequenceId);
  assert.equal(stopped.reason, 'opponent_action');
  assert.equal(stopped.needsAgent, true);
  const cursorWait = examples.find(args => args.afterCursor === 982);
  f.update({ priority: 'self', decision: readyToPass('fresh') });
  const { result: fresh } = await f.call('wait_for_decision', { ...cursorWait, afterCursor: stopped.state.cursor });
  assert.equal(fresh.state.decision.id, 'fresh');
  assert.equal(f.applied.length, 1);
});

test('the London guide answers each observed decision with the current cursor and choice', async (t) => {
  const guide = await readFile(new URL('../guides/turn-planning.md', import.meta.url), 'utf8');
  const examples = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, body]) => JSON.parse(body))
    .filter(({ commandId }) => ['london-redraw-001', 'london-bottom-002', 'london-keep-003'].includes(commandId));
  const hand = Array.from({ length: 7 }, (_, index) => ({ id: 'card-' + index, name: 'Forest', types: ['LAND'] }));
  const openingHand = hand.map(card => ({ ...card, id: 'opening-' + card.id }));
  const prompts = [
    { id: 'opening-decision', kind: 'mulligan', choices: [{ id: 'take-mulligan', label: 'Mulligan' }] },
    { id: 'bottom-decision', kind: 'mulliganBottom', choices: [{ id: 'bottom-forest', card: hand[0] }] },
    { id: 'redrawn-decision', kind: 'mulligan', choices: [{ id: 'keep-six', label: 'Keep' }] },
  ];
  assert.equal(examples.length, prompts.length, 'Show Mulligan, the bottom-card choice and Keep as separate calls');
  const cursor = examples[0].cursor;
  const f = await fixture(t, { first: prompts[0], initial: { cursor, turn: 0, ownHand: openingHand, step: null },
    onResponse: ({ decisionId }, update) => {
      const index = prompts.findIndex(prompt => prompt.id === decisionId);
      update({ decision: prompts[index + 1] ?? choice('next'), ownHand: index === 0 ? hand : hand.slice(1) });
    },
  });
  for (const [index, args] of examples.entries()) {
    assert.equal(args.actions.length, 1, 'Leave the next decision to its observed prompt');
    const { result } = await f.call('play_line', args);
    assert.equal(result.appliedDecisions, 1, args.commandId);
    assert.equal(result.state.decision.id, prompts[index + 1]?.id ?? 'next');
  }
  assert.deepEqual(f.applied.map(({ decisionId, choiceId }) => [decisionId, choiceId]),
    prompts.map(({ id, choices }) => [id, choices[0].id]));
});

test('[PM-LINE-MCP-2] native tool discovery advertises both compact and full player views', async (t) => {
  const f = await fixture(t);
  const { tools } = await f.listTools();
  for (const name of ['get_game_state', 'play_line', 'wait_for_decision']) {
    const { inputSchema } = tools.find((tool) => tool.name === name);
    assert.deepEqual(inputSchema.properties.view.enum, ['full', 'compact']);
    assert.ok(!inputSchema.required?.includes('view'));
  }
});

test('[PM-LINE-01/03] one call applies the complete declared line and returns the next decision', async (t) => {
  const f = await fixture(t, {
    onResponse: ({ decisionId }, update) => {
      update({ decision: decisionId === 'first' ? choice('second', 'amount', 'Choose the next amount') : choice('next') });
    },
  });
  const request = { ...f.request, actions: [...f.request.actions, {
    kind: 'choose', guard: { kind: 'amount', instruction: 'Choose the next amount' },
    select: { label: 'Answer for second' }, value: [1, 0],
  }] };
  const { isError, result } = await f.call('play_line', request);
  assert.equal(isError, false, JSON.stringify(result));
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.appliedDecisions, 2);
  assert.equal(result.planOwnsExecution, false);
  assert.equal(result.state.decision.id, 'next');
  assert.deepEqual(f.applied.map(({ value }) => value), [2, [1, 0]]);
});

test('[PM-LINE-01/03] an exact observed choice waits for the new callback without implying another move', async (t) => {
  const f = await fixture(t, { evidence: false, onResponse: (_answer, update) => {
    setTimeout(() => update({ decision: choice('later') }), 25);
  } });
  const { isError, result } = await f.call('play_line', f.request);
  assert.equal(isError, false, JSON.stringify(result));
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.state.decision.id, 'later');
  assert.equal(f.applied.length, 1);
});

test('[PM-LINE-03] same-key retry recovers a pending line and one wait returns its fresh decision', async (t) => {
  const sent = Promise.withResolvers();
  const f = await fixture(t, { onResponse: (_answer, update) => {
    update({ priority: 'opponent', decision: null });
    sent.resolve();
  } });
  const { result: running } = await f.call('play_line', { ...f.request, waitMs: 0 });
  assert.equal(running.status, 'running');
  assert.equal(running.planOwnsExecution, true);
  await sent.promise;
  const { result: retry } = await f.call('play_line', { ...f.request, waitMs: 1 });
  assert.equal(retry.sequenceId, running.sequenceId);
  const conflict = await f.call('play_line', { ...f.request, actions: [{ ...f.request.actions[0], value: 3 }] });
  assert.equal(conflict.isError, false);
  assert.equal(conflict.result.code, 'key_conflict');
  assert.equal(conflict.result.recovery, 'recover_original_command');
  assert.equal((await f.call('wait_for_decision', { gameId: otherGame, commandId: f.request.commandId })).isError, true);
  assert.equal((await f.call('wait_for_decision', { gameId, commandId: 'unknown' })).result.code, 'unknown_command');
  const next = f.call('wait_for_decision', { gameId, commandId: f.request.commandId, timeoutMs: 1000 });
  f.update({ priority: 'self', decision: choice('returned') });
  const { result: stopped } = await next;
  assert.equal(stopped.sequenceId, running.sequenceId);
  assert.equal(stopped.event, 'line_stopped');
  assert.equal(stopped.state.decision.id, 'returned');
  assert.equal(stopped.appliedDecisions, 1);
  const { result: afterStop } = await f.call('play_line', f.request);
  assert.equal(afterStop.sequenceId, running.sequenceId);
  assert.equal(f.applied.length, 1);
});

test('[PM-LINE-03] losing the response after an accepted choice leaves a recoverable line', async (t) => {
  const sent = Promise.withResolvers();
  const f = await fixture(t, { onResponse: (_answer, update) => {
    update({ priority: 'opponent', decision: null });
    sent.resolve();
  } });
  const controller = new AbortController();
  const lost = assert.rejects(f.call('play_line', f.request, { signal: controller.signal }));
  await sent.promise;
  controller.abort();
  await lost;

  f.update({ priority: 'self', decision: choice('returned') });
  const { result } = await f.call('play_line', f.request);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.state.decision.id, 'returned');
  assert.equal(f.applied.length, 1);
});

test('[PM-LINE-03] an information interruption includes its next actionable callback within the original wait', async (t) => {
  const f = await fixture(t, { onResponse: (_answer, update, state) => {
    update({
      decision: null,
      ownHand: [{ id: 'fresh-card', name: 'Drawn card' }],
      sequenceEvidence: { ...state.sequenceEvidence, informationRevision: 1 },
    });
    setTimeout(() => update({ decision: choice('after-draw') }), 25);
  } });
  const { result } = await f.call('play_line', f.request);
  assert.equal(result.status, 'interrupted');
  assert.equal(result.reason, 'new_information');
  assert.equal(result.state.decision.id, 'after-draw');
  assert.equal(result.state.ownHand[0].id, 'fresh-card');
  assert.equal(result.needsAgent, true);
  assert.equal(f.applied.length, 1);
});

for (const status of ['game_over', 'match_over', 'sideboarding']) {
  test(`an observed ${status} ends a line without claiming its queued decisions or replaying its last answer`, async t => {
    const ack = Promise.withResolvers();
    const sent = Promise.withResolvers();
    const f = await fixture(t, { onResponse: async (_answer, update) => {
      update({ status, decision: null, ...(status === 'sideboarding' && { epoch: 2, sideboard: { submitted: false } }) });
      sent.resolve();
      await ack.promise;
    } });
    const line = { ...f.request, actions: [...f.request.actions, { kind: 'choose', guard: { kind: 'amount', instruction: 'Choose the next amount' }, select: { label: 'Answer for second' }, value: 1 }] };
    const { result: running } = await f.call('play_line', { ...line, waitMs: 0 });
    assert.equal(running.planOwnsExecution, true, JSON.stringify(running));
    await sent.promise;
    ack.resolve();
    const args = { gameId, commandId: line.commandId };
    for (const reply of [await f.call('wait_for_decision', args), await f.call('play_line', line)]) {
      assert.equal(reply.result.status, 'ended');
      assert.equal(reply.result.reason, status);
      assert.equal(reply.result.event, status);
      assert.equal(reply.result.appliedDecisions, 1);
      assert.equal(reply.result.planOwnsExecution, false);
      assert.equal(reply.result.needsAgent, status === 'sideboarding');
      assert.ok(!reply.result.error);
    }
    assert.equal(f.applied.length, 1);
  });
}

test('a terminal callback does not hide a rejected answer or an invalidated plan', async t => {
  for (const cause of ['rejected', 'rollback']) {
    const f = await fixture(t, { onResponse: (_answer, update) => {
      if (cause === 'rollback') update({ epoch: 2, decision: null, rollbackRequest: { id: 'rewind' } });
      update({ status: 'game_over', decision: null, rollbackRequest: null });
      if (cause === 'rejected') throw new Error('Engine did not acknowledge the response');
    } });
    let { result } = await f.call('play_line', f.request);
    if (result.planOwnsExecution) ({ result } = await f.call('wait_for_decision', { gameId, commandId: f.request.commandId }));
    assert.equal(result.status, 'interrupted');
    assert.equal(result.reason, cause === 'rollback' ? 'invalidated' : 'action_failed');
    assert.equal(result.appliedDecisions, cause === 'rollback' ? 1 : 0);
  }
});

test('a grant that expires at the terminal callback cannot read the outcome', async t => {
  let allowed = true;
  const f = await fixture(t, { authorized: () => allowed, onResponse: (_answer, update) => {
    allowed = false;
    update({ status: 'match_over', decision: null });
  } });
  const { result } = await f.call('play_line', f.request);
  assert.equal(result.status, 'interrupted');
  assert.equal(result.reason, 'authorization_expired');
  assert.equal(result.state, null);
  assert.equal(result.appliedDecisions, 1);
});

test('[PM-LINE-03] a decision wait can return a rollback vote without a gameplay prompt', async (t) => {
  const f = await fixture(t);
  const next = f.call('wait_for_decision', { gameId, afterCursor: f.request.cursor, timeoutMs: 1000 });
  f.update({ decision: null, rollbackRequest: { id: 'rewind-1' } });
  const { result } = await next;
  assert.equal(result.event, 'rollback');
  assert.equal(result.state.rollbackRequest.id, 'rewind-1');
});

test('[PM-LINE-03] a rollback callback invalidates a running line and returns the pending vote', async (t) => {
  const submitted = Promise.withResolvers();
  const f = await fixture(t, { onResponse: (_answer, update) => {
    update({ priority: 'opponent', decision: null });
    submitted.resolve();
  } });
  const { result: running } = await f.call('play_line', { ...f.request, waitMs: 0 });
  assert.equal(running.planOwnsExecution, true);
  await submitted.promise;

  const invalidWait = await f.call('wait_for_decision', {
    gameId, commandId: f.request.commandId, afterCursor: f.request.cursor,
  });
  assert.equal(invalidWait.result.code, 'invalid_line_wait');

  const next = f.call('wait_for_decision', { gameId, commandId: f.request.commandId, timeoutMs: 1000 });
  // EngineSeat invalidates the epoch when it publishes USER_REQUEST_DIALOG.
  f.update({ epoch: 2, rollbackRequest: { id: 'rewind-1' } });
  const { result } = await next;
  assert.equal(result.sequenceId, running.sequenceId);
  assert.equal(result.event, 'rollback');
  assert.equal(result.reason, 'invalidated');
  assert.equal(result.planOwnsExecution, false);
  assert.equal(result.needsAgent, true);
  assert.equal(result.state.rollbackRequest.id, 'rewind-1');
  assert.equal(f.applied.length, 1);
});

test('[PM-LINE-03] a rollback wakes a command wait even while its engine acknowledgement is pending', async (t) => {
  const submitted = Promise.withResolvers();
  const acknowledge = Promise.withResolvers();
  const f = await fixture(t, { onResponse: async () => {
    submitted.resolve();
    await acknowledge.promise;
  } });
  t.after(() => acknowledge.resolve());
  const { result: running } = await f.call('play_line', { ...f.request, waitMs: 0 });
  assert.equal(running.planOwnsExecution, true);
  await submitted.promise;
  const next = f.call('wait_for_decision', { gameId, commandId: f.request.commandId, timeoutMs: 200 });
  f.update({ epoch: 2, decision: null, rollbackRequest: { id: 'rewind-2' } });
  const { result } = await next;
  assert.equal(result.event, 'rollback');
  assert.equal(result.needsAgent, true);
  assert.equal(result.state.rollbackRequest.id, 'rewind-2');
  assert.equal(f.applied.length, 1);
  acknowledge.resolve();
});

test('[PM-LINE-03] a pending rollback takes priority over filters and gameplay', async (t) => {
  const f = await fixture(t, { initial: { rollbackRequest: { id: 'pending' } } });
  const { result } = await f.call('wait_for_decision', { gameId, afterCursor: f.request.cursor });
  assert.equal(result.event, 'rollback');
  assert.equal((await f.call('play_line', f.request)).result.code, 'rollback_pending');
  assert.equal((await f.call('submit_decision', {
    gameId, cursor: f.request.cursor, decisionId: 'first', choiceId: 'first-answer', idempotencyKey: 'pending-choice',
  })).result.code, 'rollback_pending');
  assert.deepEqual(f.applied, []);
});

test('[PM-LINE-03] an opt-in compact view retains exact options and available state fields', async (t) => {
  const cottage = { id: 'cottage', name: 'Restless Cottage', types: ['LAND', 'CREATURE'], power: '4', toughness: '4',
    hints: ['Use this permanent as a mana source or animate it.'], rules: ['Restless Cottage enters tapped.'], setCode: 'WOE', cardNumber: '258' };
  const first = { id: 'first', kind: 'priority', instruction: 'Play spells and abilities',
    choices: [{ id: 'tap', label: cottage.name, objectId: cottage.id, type: 'manaAbility', card: cottage }] };
  const f = await fixture(t, { first, initial: { ownHand: [cottage] } });
  const { result: full } = await f.call('get_game_state', { gameId });
  const { result: compact } = await f.call('get_game_state', { gameId, view: 'compact' });
  const { setCode, cardNumber, ...playable } = cottage;
  assert.deepEqual(compact.ownHand, [playable]);
  const { card, ...choiceWithoutCard } = first.choices[0];
  assert.deepEqual(compact.decision.choices, [{ ...choiceWithoutCard, cardRef: cottage.id }]);
  assert.equal(compact.cursor, full.cursor);
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(full)));
});

test('[PM-LINE-MCP-3] the native catalog describes when a land and a terminal pass can execute', async (t) => {
  const f = await fixture(t);
  const { tools } = await f.listTools();
  const { properties } = tools.find(tool => tool.name === 'play_line').inputSchema;
  assert.match(properties.actions.description, /at most one.*pass_priority.*pass_until.*last/i);
  const play = properties.actions.items.anyOf.find(action => action.properties.kind?.const === 'play');
  assert.match(play.properties.playAs.description, /canPlayLand:true/);
});

for (const variant of ['absent-choice', 'unmatched-selector', 'ambiguous-selector', 'unavailable-spell']) {
  test(`[PM-LINE-SEM-7] an unavailable play stops before its queued pass: ${variant}`, async (t) => {
    const mountain = { id: 'mountain-1', name: 'Mountain', types: ['LAND'] };
    const other = { ...mountain, id: 'mountain-2' };
    const legalChoices = variant === 'ambiguous-selector' ? [mountain, other]
      : variant === 'unmatched-selector' ? [other] : [];
    const first = { id: 'main', kind: 'priority', choices: [
      { id: 'pass', type: 'pass' },
      ...legalChoices.map(card => ({ id: card.id, card, type: 'object', canPlayLand: true })),
    ] };
    const f = await fixture(t, { first, initial: { ownHand: [mountain, other] } });
    const play = variant === 'unavailable-spell' ? { kind: 'play', select: { objectId: 'missing-spell' } }
      : { kind: 'play', playAs: 'land', select: variant === 'ambiguous-selector'
        ? { cardName: 'Mountain', zone: 'hand' } : { objectId: mountain.id, zone: 'hand' } };
    const { result } = await f.call('play_line', { ...f.request, actions: [play, { kind: 'pass_priority' }] });
    const expected = { 'ambiguous-selector': 'ambiguous_choice', 'unavailable-spell': 'illegal_choice' };
    assert.equal(result.reason, expected[variant] ?? 'land_play_unavailable');
    if (result.reason === 'land_play_unavailable') assert.match(result.error.message, /canPlayLand:true/);
    assert.equal(result.status, 'interrupted');
    assert.equal(result.stage, 'execution');
    assert.equal(result.error.actionIndex, 0);
    assert.equal(result.appliedDecisions, 0);
    assert.deepEqual(f.applied, []);
  });
}

for (const actions of [
  [{ kind: 'pass_priority' }, { kind: 'pass_until', destination: 'my_draw' }],
  [{ kind: 'pass_until', destination: 'end_step' }, { kind: 'pass_priority' }],
  [{ kind: 'pass_priority' }, { kind: 'attack', attackers: [] }],
]) {
  test(`[PM-LINE-MCP-3] preflight explains a premature ${actions[0].kind} before ${actions[1].kind}`, async (t) => {
    const f = await fixture(t);
    const { result } = await f.call('play_line', { ...f.request, actions });
    assert.equal(result.status, 'rejected');
    assert.equal(result.stage, 'preflight');
    assert.equal(result.code, 'bad_sequence');
    assert.equal(result.actionIndex, 0);
    assert.match(result.message, /at most one.*pass_priority.*pass_until.*last/i);
    assert.equal(result.appliedDecisions, 0);
    assert.deepEqual(f.applied, []);
  });
}

for (const newResponse of [false, true]) {
  test(`[PM-LINE-FLOW-3] adopted response stack ${newResponse ? 'stops for a later opposing spell' : 'resolves to the end step'}`, async (t) => {
    const stack = [
      { id: 'push', name: 'Fatal Push', controllerId: 'rival' },
      { id: 'prowess', abilityText: 'Prowess', abilityType: 'TRIGGERED_NONMANA', controllerId: 'pilot' },
      { id: 'burst', name: 'Burst Lightning', controllerId: 'pilot' },
    ];
    const priority = id => ({ id, kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] });
    const f = await fixture(t, { first: priority('after-response'), initial: { stack },
      onResponse: ({ choiceId }, update, state) => {
        assert.equal(choiceId, 'pass');
        const evidence = state.sequenceEvidence;
        if (newResponse && state.stack.length === 2) {
          update({ stack: [{ id: 'new-spell', name: 'Shock', controllerId: 'rival' }, ...state.stack],
            sequenceEvidence: { ...evidence, publicActions: { pilot: 0, rival: 1 } }, decision: priority('new-response') });
          return;
        }
        const [resolved, ...remaining] = state.stack;
        const revision = evidence.resolutionRevision + 1;
        update({ stack: remaining, decision: priority('after-' + resolved.id),
          sequenceEvidence: { ...evidence, resolutionRevision: revision, resolutions: { ...evidence.resolutions, [resolved.id]: revision } },
          ...(remaining.length === 0 && { phase: 'END', step: 'END_TURN' }) });
      },
    });
    const { result } = await f.call('play_line', { ...f.request, expectedStackIds: stack.map(card => card.id),
      actions: [{ kind: 'pass_until', destination: 'end_step', policy: 'if_no_play' }] });
    assert.equal(result.status, newResponse ? 'interrupted' : 'completed', JSON.stringify(result));
    if (newResponse) {
      assert.equal(result.reason, 'opponent_action');
      assert.equal(result.state.stack[0].id, 'new-spell');
    } else {
      assert.equal(result.state.step, 'END_TURN');
      assert.deepEqual(result.state.stack, []);
    }
    assert.deepEqual(f.applied.map(answer => answer.decisionId), newResponse
      ? ['after-response', 'after-push'] : ['after-response', 'after-push', 'after-prowess']);
  });
}

for (const variant of ['channel-only', 'land-only', 'land-and-channel', 'different-source', 'two-land-faces']) {
  test(`[PM-LINE-01] Boseiju land intent acts only on a verified land action: ${variant}`, async (t) => {
    const boseiju = { id: 'boseiju', name: 'Boseiju, Who Endures', cardId: 'boseiju', types: ['LAND'] };
    const landPlayable = variant !== 'channel-only';
    const first = { id: 'first', kind: 'priority', choices: [{ id: 'land-object', type: 'object', card: boseiju,
      objectId: boseiju.id, ...(landPlayable ? { canPlayLand: true } : {}) }] };
    const picker = { id: 'picker', kind: 'panel', panelKind: 'chooseAbility', sourceObjectId: variant === 'different-source' ? 'different-land' : boseiju.id,
      choices: [{ id: 'channel', label: 'Channel', abilityType: 'ACTIVATED_NONMANA' },
        { id: 'land', label: 'Play Boseiju, Who Endures', abilityType: 'PLAY_LAND' },
        ...(variant === 'two-land-faces' ? [{ id: 'other-land', label: 'Play the other face', abilityType: 'PLAY_LAND' }] : []),
      ] };
    const f = await fixture(t, { first, initial: { ownHand: [boseiju] }, onResponse: ({ choiceId }, update, state) => {
      assert.notEqual(choiceId, 'channel');
      if (variant !== 'land-only' && choiceId === 'land-object') update({ decision: picker });
      else update({ decision: choice('after', 'priority'), ownHand: [], players: [{ ...state.players[0], battlefield: [boseiju] }, state.players[1]] });
    } });
    const { result } = await f.call('play_line', { ...f.request, actions: [
      { kind: 'play', playAs: 'land', select: { cardId: boseiju.id, zone: 'hand' } },
    ] });
    if (!landPlayable) {
      assert.equal(result.reason, 'land_play_unavailable');
      assert.deepEqual(f.applied, []);
    } else if (variant === 'different-source' || variant === 'two-land-faces') {
      assert.equal(result.reason, 'response_available');
      assert.equal(result.state.decision.id, picker.id);
      assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['land-object']);
    } else {
      assert.equal(result.status, 'completed', JSON.stringify(result));
      assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), variant === 'land-only' ? ['land-object'] : ['land-object', 'land']);
    }
  });
}

test('[PM-LINE-03] a stale request returns the current same-game state without sending an answer', async (t) => {
  const f = await fixture(t);
  f.update({ decision: choice('new') });
  const stale = await f.call('play_line', f.request);
  assert.equal(stale.isError, false);
  assert.equal(stale.result.code, 'stale_decision');
  assert.equal(stale.result.state.decision.id, 'new');
  const foreign = await f.call('play_line', { ...f.request, gameId: otherGame });
  assert.equal(foreign.isError, true);
  assert.equal(foreign.result.state, undefined);
  assert.equal(f.applied.length, 0);
});

const landActivations = [
  { name: 'Mutavault', text: "{1}: Mutavault becomes a 2/2 creature with all creature types until end of turn. It's still a land." },
  { name: "Mishra's Factory", text: "{1}: Mishra's Factory becomes a 2/2 Assembly-Worker artifact creature until end of turn. It's still a land." },
];

function priorityWithActivations(land, abilities, hasManaAbility = true) {
  const prompt = { kind: 'priority', text: 'Play spells and abilities', options: {} };
  const view = { step: 'PRECOMBAT_MAIN', players: [{ playerId: 'pilot', battlefield: { [land.id]: land } }],
    canPlayObjects: { objects: { [land.id]: {
      basicManaAbilities: hasManaAbility ? [{ id: 'mana-id', abilityType: 'ACTIVATED_MANA', value: '{T}: Add {C}.' }] : [],
      other: abilities,
    } } } };
  return describeAgentDecision(projectedChoices({ playerId: 'pilot', view, prompt,
    interaction: { mode: 'priority', prompt, headline: prompt.text, mainButton: null, secondaryButtons: [],
      clickable: new Map([[land.id, { type: 'uuid', id: land.id }]]) } }, 'priority-before'));
}

async function activationFixture(t, { name, text }, variant) {
  const land = { id: 'creature-land', name, types: ['LAND'], rules: ['{T}: Add {C}.', text] };
  const mana = { id: 'mana-source', name: 'Mountain', types: ['LAND'] };
  const own = { id: 'pilot', yourSeat: true, battlefield: [land, mana] };
  const rival = { id: 'rival', yourSeat: false, battlefield: [], life: 20 };
  const pass = { id: 'pass', label: 'Pass', type: 'pass' };
  const animation = { id: 'animate', label: text, type: 'option', abilityType: 'ACTIVATED_NONMANA', abilityId: 'animation-id' };
  const activation = { id: 'animation-on-stack', sourceId: land.id, abilityType: animation.abilityType,
    abilityText: text, controllerId: own.id };
  const template = text.replaceAll(name, '{this}');
  const summary = template.length > 50 ? template.slice(0, 49) + '...' : template;
  const ambiguous = variant === 'ambiguous-summary' || variant === 'ambiguous-full-rule';
  if (ambiguous) land.rules.push(text.replace('until end of turn', 'until your next turn'));
  const legalId = variant === 'unavailable-ability' ? 'other-ability-id' : animation.abilityId;
  const first = priorityWithActivations(land, [
    { id: legalId, abilityType: animation.abilityType, value: summary },
    ...(ambiguous ? [{ id: 'other-animation', abilityType: animation.abilityType, value: summary }] : []),
  ], variant !== 'direct');
  const [projected] = first.choices[0].nonManaAbilities;
  assert.equal(projected.abilityText, ambiguous ? undefined : text);
  if (variant === 'legacy-unique-summary') delete projected.abilityText;
  const second = { id: 'picker', kind: 'panel', sourceObjectId: land.id, choices: [
    { id: 'make-mana', type: 'option', label: '{T}: Add {C}.', abilityType: 'ACTIVATED_MANA', abilityId: 'mana-id' },
    variant === 'changed-option' ? { ...animation, abilityId: 'different-ability-id' } : animation,
  ] };
  const anyTarget = variant === 'any-target-ability';
  const targeted = variant === 'targeted-ability' || anyTarget;
  if (anyTarget) rival.battlefield.push({ id: 'public-creature', name: 'Test creature', types: ['CREATURE'] });
  const target = { id: 'target', kind: 'target', targetSourceId: land.id, targetRole: 0, targetZone: anyTarget ? 'ALL' : 'BATTLEFIELD',
    choices: [{ id: 'choose-creature', type: 'object', objectId: 'public-creature' }] };
  const pay = { id: 'cost', kind: 'payMana', paymentSourceId: variant === 'changed-payment' ? 'other' : land.id,
    choices: [{ id: 'tap-source', type: 'manaAbility', objectId: mana.id, card: mana,
      manaAbilities: [{ abilityId: 'mountain-id', manaColors: ['R'] }] }] };
  const afterPay = { id: 'resolve', kind: 'priority', choices: [pass] };
  let abilityText = text;
  if (variant === 'from-priority') abilityText = projected.abilityText;
  if (variant === 'ambiguous-full-rule') abilityText = land.rules.at(-1);
  if (variant === 'copied-summary' || variant === 'ambiguous-summary') abilityText = projected.label;
  const requestAction = { kind: 'activate', sourceId: first.choices[0].objectId,
    abilityId: variant === 'unavailable-ability' ? animation.abilityId : projected.abilityId, abilityText,
    ...(targeted ? { targets: [anyTarget ? { select: { objectId: 'public-creature', zone: 'battlefield' }, role: 0 }
      : { select: { objectId: 'public-creature' }, targetZone: 'BATTLEFIELD', role: 0 }] } : {}),
    ...(variant === 'unwitnessed-activation' ? {} : { payWith: [{ sourceId: mana.id, color: 'R' }] }) };
  const f = await fixture(t, {
    first, initial: { players: [own, rival] },
    onResponse: ({ decisionId, choiceId }, update, state) => {
      if (decisionId === first.id) {
        assert.equal(choiceId, 'object-creature-land');
        if (variant === 'direct') update({ decision: pay });
        else if (variant === 'unwitnessed-activation') update({ decision: afterPay });
        else update({ decision: second });
      } else if (decisionId === second.id) {
        assert.equal(choiceId, 'animate');
        update({ decision: targeted ? target : pay, stack: [{ ...activation, unpaid: true,
          abilityText: variant === 'changed-stack' ? 'An unintended activation' : text }] });
      } else if (decisionId === target.id) {
        assert.equal(choiceId, 'choose-creature');
        update({ decision: pay, stack: [{ ...activation, unpaid: true, targets: ['public-creature'] }] });
      } else if (decisionId === pay.id) {
        assert.equal(choiceId, 'tap-source');
        update({ decision: afterPay, stack: [activation], players: [{ ...own, battlefield: [land, { ...mana, tapped: true }] }, rival] });
      } else if (decisionId === afterPay.id) {
        assert.equal(choiceId, 'pass');
        if (variant === 'rival-response') {
          update({ sequenceEvidence: { ...state.sequenceEvidence, publicActions: { pilot: 0, rival: 1 } },
            stack: [activation, { id: 'rival-spell', controllerId: rival.id, name: 'Lightning Bolt' }],
            decision: { id: 'respond-to-rival', kind: 'priority', choices: [pass] } });
        } else {
          update({ sequenceEvidence: { ...state.sequenceEvidence, resolutionRevision: 1, resolutions: { [activation.id]: 1 } },
            decision: { id: 'after-animation', kind: 'priority', choices: [pass] }, stack: [],
            players: [{ ...own, battlefield: [{ ...land, types: ['LAND', 'CREATURE'] }, { ...mana, tapped: true }] }, rival] });
        }
      } else assert.fail('The fixture received an unplanned decision');
    },
  });
  return { ...f, actions: variant === 'unwitnessed-activation'
    ? [requestAction, { kind: 'choose', select: { label: 'Pass' }, guard: { kind: 'priority' } }]
    : [requestAction] };
}

test('[PM-LINE-SEM-5] a summary truncated inside its source marker can identify only a unique full rule', () => {
  const name = 'Card $&';
  const template = '{1}: Choose a color. Until end of turn, target {this} becomes that color.';
  const label = template.slice(0, 49) + '...';
  assert.ok(label.endsWith('{t...'));
  const text = template.replace('{this}', () => name);
  const card = { id: 'fixture', name, rules: [text] };
  const ability = { id: 'color', abilityType: 'ACTIVATED_NONMANA', value: label };
  const projected = (abilities) => priorityWithActivations(card, abilities).choices[0].nonManaAbilities;
  assert.equal(projected([ability])[0].abilityText, text);
  assert.ok(projected([ability, { ...ability, id: 'another' }]).every(option => !option.abilityText));
});

test('[PM-LINE-SEM-5] native tool discovery publishes a typed activation action', async (t) => {
  const f = await fixture(t);
  const { tools } = await f.listTools();
  const schema = tools.find(({ name }) => name === 'play_line').inputSchema;
  const activation = schema.properties.actions.items.anyOf.find(({ properties }) => properties.kind?.const === 'activate');
  assert.deepEqual(activation?.required, ['kind', 'sourceId', 'abilityId', 'abilityText']);
  assert.ok(activation.properties.payWith);
  assert.ok(activation.properties.targets);
  const choose = schema.properties.actions.items.anyOf.find(({ properties }) => properties.kind?.const === 'choose');
  assert.ok(choose.properties.expectAbility, 'Existing guarded ability selections remain discoverable');
});

for (const land of landActivations) {
  test(`[PM-LINE-SEM-5] native line activates ${land.name}, pays the exact source and follows its resolution`, async (t) => {
    const f = await activationFixture(t, land, 'from-priority');
    const { isError, result } = await f.call('play_line', { ...f.request, actions: f.actions, view: 'compact' });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.state.decision.id, 'after-animation');
    assert.deepEqual(result.state.players[0].battlefield.map(({ types, tapped }) => [types, tapped]),
      [[['LAND', 'CREATURE'], undefined], [['LAND'], true]]);
    assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['object-creature-land', 'animate', 'tap-source', 'pass']);
  });
}

for (const [variant, applied] of [
  ['direct', ['object-creature-land', 'tap-source', 'pass']],
  ['legacy-unique-summary', ['object-creature-land', 'animate', 'tap-source', 'pass']],
  ['targeted-ability', ['object-creature-land', 'animate', 'choose-creature', 'tap-source', 'pass']],
  ['any-target-ability', ['object-creature-land', 'animate', 'choose-creature', 'tap-source', 'pass']],
]) {
  test(`[PM-LINE-SEM-5] native activation handles ${variant}`, async (t) => {
    const input = variant === 'any-target-ability' ? { name: 'Targeted fixture permanent', text: '{1}: This permanent deals 1 damage to any target.' }
      : variant === 'targeted-ability' ? { name: 'Targeted fixture permanent', text: '{1}: Target creature gets +1/+1 until end of turn.' }
      : landActivations[0];
    const f = await activationFixture(t, input, variant);
    const { result } = await f.call('play_line', { ...f.request, actions: f.actions });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), applied);
  });
}

for (const [variant, expected, applied] of [
  ['copied-summary', 'illegal_choice', []],
  ['ambiguous-summary', 'illegal_choice', []],
  ['ambiguous-full-rule', 'illegal_choice', []],
  ['unavailable-ability', 'illegal_choice', []],
  ['unwitnessed-activation', 'response_available', ['object-creature-land']],
  ['changed-option', 'illegal_choice', ['object-creature-land']],
  ['changed-stack', 'state_changed', ['object-creature-land', 'animate']],
  ['changed-payment', 'response_available', ['object-creature-land', 'animate']],
  ['rival-response', 'opponent_action', ['object-creature-land', 'animate', 'tap-source', 'pass']],
]) {
  test(`[PM-LINE-SEM-5] native activation stops at ${variant}`, async (t) => {
    const f = await activationFixture(t, landActivations[0], variant);
    const { result } = await f.call('play_line', { ...f.request, actions: f.actions });
    assert.equal(result.reason, expected, JSON.stringify(result));
    assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), applied);
  });
}

for (const variant of ['exact', 'wrong-assignment', 'unexpected-prompt', 'mixed-selectors', 'duplicate-attacker']) {
  test(`[PM-LINE-COMBAT-2] native play_line binds the defender to the intended attacker: ${variant}`, async (t) => {
    const attacker = { id: 'attacker', controllerId: 'pilot' };
    const walker = { id: 'walker', controllerId: 'rival', types: ['PLANESWALKER'] };
    const declare = (id) => ({ id, kind: 'declareAttackers', choices: [
      { id: 'toggle-attacker', card: attacker, objectId: attacker.id },
      { id: 'confirm', intent: 'confirm_attack' }, { id: 'attack-all', intent: 'attack_all' },
    ] });
    const f = await fixture(t, { first: declare('declare'),
      initial: { step: 'DECLARE_ATTACKERS', combat: [], players: [
        { id: 'pilot', yourSeat: true, battlefield: [attacker] }, { id: 'rival', life: 20, battlefield: [walker] },
      ] },
      onResponse({ choiceId }, update) {
        if (choiceId === 'toggle-attacker') {
          update({ decision: { id: 'pick-destination', kind: 'target',
            instruction: variant === 'unexpected-prompt' ? 'Select target planeswalker' : 'Select a player, planeswalker, or battle to attack',
            choices: [{ id: 'wrong', objectId: 'rival' }, { id: 'right', objectId: walker.id, card: walker }] } });
        } else if (choiceId === 'right') {
          update({ decision: declare('confirm-selection'), combat: [{ defenderId: variant === 'wrong-assignment' ? 'rival' : walker.id,
            attackers: [attacker], blockers: [], isBlocked: false }] });
        } else {
          assert.equal(choiceId, 'confirm');
          update({ decision: { id: 'declared', kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] } });
        }
      },
    });
    const { tools } = await f.listTools();
    const actions = tools.find(({ name }) => name === 'play_line').inputSchema.properties.actions;
    assert.ok(JSON.stringify(actions).includes('"defenderId"'), 'Native tool discovery exposes the exact defender');
    const attack = { kind: 'attack', assignments: [{ attackerId: attacker.id, defenderId: walker.id }] };
    if (variant === 'mixed-selectors') attack.attackers = 'all';
    if (variant === 'duplicate-attacker') attack.assignments.push({ attackerId: attacker.id, defenderId: 'rival' });
    const { isError, result } = await f.call('play_line', { ...f.request, actions: [attack] });
    assert.equal(isError, false);
    const expectedAnswerIds = {
      exact: ['toggle-attacker', 'right', 'confirm'], 'wrong-assignment': ['toggle-attacker', 'right'],
      'unexpected-prompt': ['toggle-attacker'], 'mixed-selectors': [], 'duplicate-attacker': [],
    };
    assert.equal(result.status, variant === 'exact' ? 'completed' : expectedAnswerIds[variant].length ? 'interrupted' : 'rejected',
      JSON.stringify(result));
    if (!expectedAnswerIds[variant].length) assert.equal(result.code, 'invalid_line_arguments');
    assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), expectedAnswerIds[variant]);
  });
}

for (const variant of ['player-default', 'walker-only']) {
  test(`[PM-LINE-COMBAT-2] a plain attacker list attacks the opposing player beside a planeswalker: ${variant}`, async (t) => {
    const attacker = { id: 'attacker', controllerId: 'pilot' };
    const walker = { id: 'walker', controllerId: 'rival', types: ['PLANESWALKER'] };
    const declare = (id) => ({ id, kind: 'declareAttackers', choices: [
      { id: 'toggle-attacker', card: attacker, objectId: attacker.id }, { id: 'confirm', intent: 'confirm_attack' },
    ] });
    const f = await fixture(t, { first: declare('declare'),
      initial: { step: 'DECLARE_ATTACKERS', combat: [], players: [
        { id: 'pilot', yourSeat: true, battlefield: [attacker] }, { id: 'rival', life: 20, battlefield: [walker] },
      ] },
      onResponse({ choiceId }, update) {
        if (choiceId === 'toggle-attacker') {
          update({ decision: { id: 'pick-destination', kind: 'target', instruction: 'Select a player, planeswalker, or battle to attack',
            choices: [...(variant === 'player-default' ? [{ id: 'player', objectId: 'rival' }] : []), { id: 'to-walker', objectId: walker.id, card: walker }] } });
        } else if (choiceId === 'player') {
          update({ decision: declare('confirm-selection'), combat: [{ defenderId: 'rival', attackers: [attacker], blockers: [], isBlocked: false }] });
        } else {
          assert.equal(choiceId, 'confirm');
          update({ decision: { id: 'declared', kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] } });
        }
      },
    });
    const { result } = await f.call('play_line', { ...f.request, actions: [{ kind: 'attack', attackers: [attacker.id] }] });
    if (variant === 'player-default') {
      assert.equal(result.status, 'completed', JSON.stringify(result));
      assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['toggle-attacker', 'player', 'confirm']);
    } else {
      assert.equal(result.reason, 'response_available', JSON.stringify(result));
      assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['toggle-attacker']);
    }
  });
}

for (const variant of ['source-defender', 'explicit-walker']) {
  test(`[PM-LINE-COMBAT-2] a token created tapped and attacking joins the planned defender: ${variant}`, async (t) => {
    const text = "Whenever this creature attacks, create a 1/1 red Goblin creature token that's tapped and attacking.";
    const den = { id: 'den', controllerId: 'pilot', name: 'Den of the Bugbear', types: ['LAND', 'CREATURE'], rules: [text] };
    const walker = { id: 'walker', controllerId: 'rival', types: ['PLANESWALKER'] };
    const trigger = { id: 'den-trigger', name: 'Ability', controllerId: 'pilot', abilityType: 'TRIGGERED_NONMANA', sourceId: den.id, abilityText: text, rules: [text] };
    const combat = [{ defenderId: 'rival', attackers: [den], blockers: [], isBlocked: false }];
    const declare = (id) => ({ id, kind: 'declareAttackers', choices: [
      { id: 'toggle-den', card: den, objectId: den.id }, { id: 'confirm', intent: 'confirm_attack' },
    ] });
    const defenderPrompt = (id) => ({ id, kind: 'target', instruction: 'Select a player, planeswalker, or battle to attack',
      choices: [{ id: `${id}-player`, objectId: 'rival' }, { id: `${id}-walker`, objectId: walker.id, card: walker }] });
    const f = await fixture(t, { first: declare('declare'),
      initial: { step: 'DECLARE_ATTACKERS', combat: [], players: [
        { id: 'pilot', yourSeat: true, battlefield: [den] }, { id: 'rival', life: 20, battlefield: [walker] },
      ] },
      onResponse({ choiceId }, update, state) {
        if (choiceId === 'toggle-den') update({ decision: defenderPrompt('attack-target') });
        else if (choiceId === 'attack-target-player') update({ decision: declare('confirm-selection'), combat });
        else if (choiceId === 'confirm') update({ stack: [trigger], decision: { id: 'resolve', kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] } });
        else if (choiceId === 'pass') update({ decision: defenderPrompt('token'),
          sequenceEvidence: { ...state.sequenceEvidence, resolutions: { [trigger.id]: 1 }, resolutionRevision: 1 } });
        else {
          assert.equal(choiceId, variant === 'source-defender' ? 'token-player' : 'token-walker');
          update({ stack: [], decision: { id: 'after', kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] } });
        }
      },
    });
    const attack = { kind: 'attack', assignments: [{ attackerId: den.id, defenderId: 'rival' }],
      expectTriggers: [{ sourceId: den.id, abilityText: text }], ...(variant === 'explicit-walker' ? { tokenDefenderId: walker.id } : {}) };
    const { result } = await f.call('play_line', { ...f.request, actions: [attack] });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['toggle-den', 'attack-target-player', 'confirm', 'pass',
      variant === 'source-defender' ? 'token-player' : 'token-walker']);
  });
}

test('[PM-LINE-SEM-3] native MCP accepts the exact own-hand Ward discard guard', async (t) => {
  const card = { id: 'kumano', cardId: 'kumano', name: 'Kumano Faces Kakkazan' };
  const ward = { id: 'discard-cost', kind: 'target', targetZone: 'HAND', targetSourceId: 'trespasser',
    instruction: 'Select a card (discard cost)', choices: [{ id: 'discard-kumano', card, objectId: card.id }] };
  const f = await fixture(t, { first: ward, initial: { ownHand: [card] }, onResponse: (_choice, update) => {
    update({ ownHand: [], decision: choice('next', 'priority') });
  } });
  const { result } = await f.call('play_line', { ...f.request, actions: [{
    kind: 'choose', guard: { kind: 'target', targetZone: 'HAND', targetSourceId: 'trespasser',
      instruction: 'Select a card (discard cost)' }, select: { objectId: card.id, zone: 'hand' },
  }] });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.state.ownHand.length, 0);
  assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['discard-kumano']);
});


test('[PM-LINE-REPLAY-1] one authored explanation reaches the first decision and survives receipt recovery', async t => {
  const f = await fixture(t, { onResponse: (_, update) => update({ decision: null, status: 'ended' }) });
  const args = { ...f.request, reasoning: 'Save removal for the creature that can block next turn.' };
  await f.call('play_line', args);
  await f.call('play_line', args);
  assert.equal(f.applied.length, 1);
  assert.deepEqual(f.applied[0].line, { commandId: args.commandId, reasoning: args.reasoning });
  const conflict = await f.call('play_line', { ...args, reasoning: 'Different objective' });
  assert.equal(conflict.result.code, 'key_conflict');
});

const readyToPass = (id) => ({ id, kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] });
const button = (id, label, answer) => ({ id, type: 'button', label, answer });

for (const label of ['Even', 'Odd', 'changed instruction']) {
  test(`[PM-AC-09-RESPONSES] the guide preselects the Extinction Event question: ${label}`, async (t) => {
    const guide = await readFile(new URL('../guides/turn-planning.md', import.meta.url), 'utf8');
    const example = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, body]) => JSON.parse(body))
      .find(({ commandId }) => commandId === 'extinction-even-001');
    assert.ok(example, 'Supply a copyable cast and labeled question');
    const spell = { id: 'event', cardId: 'event', name: 'Extinction Event', types: ['SORCERY'],
      rules: ['Choose odd or even. Exile each creature with mana value of the chosen quality.'] };
    const initial = readyToPass('cast');
    initial.choices.push({ id: 'cast-event', type: 'object', objectId: spell.id, card: spell });
    const parity = { id: 'parity', kind: 'question', instruction: label === 'changed instruction' ? 'Another question?' : 'Odd or even?',
      choices: [button('button-0', 'Even', false), button('button-1', 'Odd', true)] };
    const f = await fixture(t, { first: initial, initial: { ownHand: [spell] },
      onResponse: ({ decisionId }, update, state) => {
        if (decisionId === 'cast') {
          update({ ownHand: [], stack: [{ ...spell, id: 'stack-event', controllerId: 'pilot' }], decision: readyToPass('resolve') });
        } else if (decisionId === 'resolve') {
          update({ decision: parity, sequenceEvidence: { ...state.sequenceEvidence, resolutions: { 'stack-event': 1 }, resolutionRevision: 1 } });
        } else {
          assert.equal(decisionId, 'parity');
          update({ stack: [], decision: readyToPass('after') });
        }
      } });
    const actions = example.actions;
    actions[0].select.objectId = spell.id;
    assert.equal(actions[1].select.label, 'Even');
    if (label === 'Odd') actions[1].select.label = label;
    const { result } = await f.call('play_line', { ...example, cursor: f.request.cursor, actions });
    const choices = f.applied.map(({ choiceId }) => choiceId);
    if (label === 'changed instruction') {
      assert.equal(result.reason, 'response_available');
      assert.equal(result.state.decision.id, 'parity');
      assert.deepEqual(choices, ['cast-event', 'pass']);
    } else {
      assert.equal(result.status, 'completed', JSON.stringify(result.error));
      assert.deepEqual(choices, ['cast-event', 'pass', label === 'Odd' ? 'button-1' : 'button-0']);
    }
  });
}

test('[PM-AC-09-RESPONSES] a Yes/No question accepts its boolean answer', async (t) => {
  const first = { id: 'kicker', kind: 'question', instruction: 'Pay Kicker {4} ?',
    choices: [button('kicker-yes', 'Yes', true), button('kicker-no', 'No', false)] };
  const f = await fixture(t, { first, onResponse: (_answer, update) => update({ decision: readyToPass('after') }) });
  const { result } = await f.call('play_line', { ...f.request, actions: [
    { kind: 'choose', guard: { kind: 'question', instruction: first.instruction }, select: { answer: false } },
  ] });
  assert.equal(result.status, 'completed');
  assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['kicker-no']);
});

for (const optionalCosts of ['decline', 'pay', undefined]) {
  test(`[PM-LINE-SEM-6] a play answers its kicker question with optionalCosts: ${optionalCosts ?? 'omitted'}`, async (t) => {
    const burst = { id: 'burst', cardId: 'burst', name: 'Burst Lightning', types: ['INSTANT'],
      rules: ['Kicker {4}', 'Burst Lightning deals 2 damage to any target. If this spell was kicked, it deals 4 damage instead.'] };
    const mountain = { id: 'mountain', cardId: 'mountain', name: 'Mountain', types: ['LAND'], controllerId: 'pilot' };
    const first = { id: 'cast', kind: 'priority', choices: [{ id: 'pass', type: 'pass' }, { id: 'cast-burst', type: 'object', objectId: burst.id, card: burst }] };
    const f = await fixture(t, { first, initial: { ownHand: [burst], players: [
      { id: 'pilot', yourSeat: true, battlefield: [mountain] }, { id: 'rival', yourSeat: false, life: 20, battlefield: [] }] },
      onResponse({ choiceId }, update, state) {
        if (choiceId === 'cast-burst') update({ decision: { id: 'kicker', kind: 'question', instruction: 'Pay Kicker {4} ?', sourceObjectId: burst.id,
          choices: [button('button-0', 'No', false), button('button-1', 'Yes', true)] } });
        else if (choiceId.startsWith('button-')) update({ decision: { id: 'target', kind: 'target', targetRole: 0, targetSourceId: burst.id,
          instruction: 'Select any target', choices: [{ id: 'rival-target', type: 'object', objectId: 'rival' }] } });
        else if (choiceId === 'rival-target') update({ decision: { id: 'pay', kind: 'payMana', choices: [{ id: 'tap-mountain', type: 'manaAbility', objectId: mountain.id, card: mountain }] } });
        else if (choiceId === 'tap-mountain') update({ ownHand: [], stack: [{ ...burst, id: 'burst-stack', controllerId: 'pilot', targets: ['rival'] }],
          decision: readyToPass('resolve') });
        else if (choiceId === 'pass') update({ stack: [], decision: readyToPass('after'),
          players: state.players.map((player) => player.yourSeat ? player : { ...player, life: 18 }),
          sequenceEvidence: { ...state.sequenceEvidence, resolutions: { 'burst-stack': 1 }, resolutionRevision: 1 } });
      } });
    const play = { kind: 'play', select: { objectId: burst.id, zone: 'hand' }, when: 'priority',
      targets: [{ role: 0, select: { objectId: 'rival' } }], payWith: [mountain.id], ...(optionalCosts ? { optionalCosts } : {}) };
    const { result } = await f.call('play_line', { ...f.request, cursor: f.request.cursor, actions: [play] });
    if (!optionalCosts) {
      assert.equal(result.reason, 'response_available', JSON.stringify(result));
      assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['cast-burst']);
      return;
    }
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(f.applied.map(({ choiceId }) => choiceId),
      ['cast-burst', optionalCosts === 'pay' ? 'button-1' : 'button-0', 'rival-target', 'tap-mountain', 'pass']);
  });
}

test('[PM-AC-09-RESPONSES] a Liliana discard rejects the tail and teaches the exact observed-choice recovery', async (t) => {
  const ownCard = { id: 'own-land', name: 'Castle Embereth', types: ['LAND'], rules: ['{T}: Add {R}.'] };
  const stackObject = { id: 'loyalty-stack', controllerId: 'rival', abilityType: 'ACTIVATED_NONMANA',
    abilityText: '+1: Each player discards a card.' };
  const first = { id: 'discard', kind: 'target', instruction: 'Select a card to discard', targetZone: 'HAND',
    choices: [{ id: 'discard-land', type: 'object', objectId: ownCard.id, card: ownCard }] };
  const f = await fixture(t, { first, initial: { stack: [stackObject], ownHand: [ownCard] },
    onResponse: (_answer, update, state) => update({ stack: [], ownHand: [], decision: readyToPass('after'),
      players: state.players.map(player => player.yourSeat ? player : { ...player, graveyard: [{ id: 'shown', name: 'Forest' }] }) }) });
  const choose = { kind: 'choose', decisionId: first.id, choiceId: first.choices[0].id };
  const { result: initial } = await f.call('get_game_state', { gameId, view: 'compact' });
  assert.deepEqual(initial.ownHand[0].rules, ownCard.rules);
  const request = { ...f.request, expectedStackIds: [stackObject.id], actions: [choose, { kind: 'pass_priority' }] };
  const { result } = await f.call('play_line', { ...request, view: 'compact' });
  assert.equal(result.code, 'reevaluation_required');
  assert.equal(result.stage, 'preflight');
  assert.equal(result.appliedDecisions, 0);
  assert.deepEqual(f.applied, []);
  assert.equal(result.state.ownHand[0].rules, undefined);
  assert.equal(result.state.decision.choices[0].cardRef, ownCard.id);
  assert.deepEqual(result.state.decision.choices[0].playLineAction, choose);
  const { result: full } = await f.call('play_line', { ...request, view: 'full' });
  assert.deepEqual(full.state.ownHand[0].rules, ownCard.rules);
  assert.match(result.message, /only.*decisionId.*choiceId.*inspect/i);
  const observed = result.state.decision;
  const { result: recovered } = await f.call('play_line', { gameId, cursor: result.state.cursor, commandId: 'discard-only',
    actions: [{ kind: 'choose', decisionId: observed.id, choiceId: observed.choices[0].id }] });
  assert.equal(recovered.reason, 'opponent_state_changed');
  assert.equal(recovered.appliedDecisions, 1);
  assert.deepEqual(f.applied.map(({ choiceId }) => choiceId), ['discard-land']);
});

test('[PM-AC-09-RESPONSES] an observed numeric decision includes its requested value in recovery', async (t) => {
  const first = choice('pay-life');
  const f = await fixture(t, { first, initial: { stack: [{ id: 'draw', controllerId: 'pilot', types: ['SORCERY'],
    rules: ['Draw a card.'] }] }, onResponse: (_answer, update) => update({ stack: [], decision: readyToPass('after') }) });
  const { result } = await f.call('play_line', { ...f.request, actions: [...f.request.actions, { kind: 'pass_priority' }] });
  assert.equal(result.code, 'reevaluation_required');
  assert.equal(result.appliedDecisions, 0);
  assert.match(result.message, /value/i);
  const { result: recovered } = await f.call('play_line', { ...f.request, commandId: 'pay-only' });
  assert.equal(recovered.appliedDecisions, 1);
  assert.deepEqual(f.applied.map(({ choiceId, value }) => [choiceId, value]), [['pay-life-answer', 2]]);
});

for (const boundary of ['reached', 'rival', 'information', 'mandatory', 'missed-step', 'changed-turn', 'unavailable']) {
  test(`[PM-LINE-WINDOW] one command reaches postcombat and plays there, or returns at ${boundary}`, async (t) => {
    const land = { id: 'mountain', cardId: 'mountain', name: 'Mountain', types: ['LAND'], rules: ['{T}: Add {R}.'] };
    const shock = { id: 'shock', cardId: 'shock', name: 'Shock', controllerId: 'pilot', types: ['INSTANT'] };
    const firstMountain = { ...land, id: 'first-mountain' },
      secondMountain = { ...land, id: 'second-mountain' };
    const mage = { id: 'mage', cardId: 'mage', name: 'Soul-Scar Mage', controllerId: 'pilot', types: ['CREATURE'] };
    const swift = { id: 'swift', name: 'Monastery Swiftspear', controllerId: 'pilot', types: ['CREATURE'] };
    const option = (card, id) => ({ id, type: 'object', objectId: card.id, card });
    const priority = (id, ...options) => ({ id, kind: 'priority', choices: [{ id: 'pass', type: 'pass' }, ...options] });
    const first = priority('land', { ...option(land, 'land-choice'), canPlayLand: true });
    const own = { id: 'pilot', yourSeat: true, battlefield: [swift, firstMountain, secondMountain] },
      other = { id: 'rival', life: 20, battlefield: [] };
    const evidence = {
      epoch: 'fixture',
      publicActions: { pilot: 0, rival: 0 },
      resolutionRevision: 0,
      resolutions: {},
      informationRevision: 0,
      combatRevision: 0,
      combatDamage: [],
    };
    const triggered = { id: 'prowess', abilityType: 'TRIGGERED_NONMANA', sourceId: 'swift', abilityText: 'Prowess', controllerId: 'pilot' };
    const stackShock = { ...shock, id: 'stack-shock' };
    const guide = await readFile(new URL('../guides/turn-planning.md', import.meta.url), 'utf8');
    const json = [...guide.matchAll(/```json\s*([\s\S]*?)```/g)]
      .map((hit) => hit[1])
      .find((example) => example.includes('"red-full-turn-001"'));
    assert.ok(json, 'The actual published full-turn example is required');
    const ids = {
      '<mountain-in-hand-id>': land.id,
      '<shock-id>': shock.id,
      '<opponent-id>': 'rival',
      '<first-mountain-id>': firstMountain.id,
      '<swiftspear-id>': swift.id,
      '<full-visible-prowess-text>': 'Prowess',
      '<soul-scar-mage-id>': mage.id,
      '<second-mountain-id>': secondMountain.id,
    };
    const request = JSON.parse(
      json.replace(/<[^>]+>/g, (token) => {
        assert.ok(Object.hasOwn(ids, token));
        return ids[token];
      }),
    );
    const played = [];
    const f = await fixture(t, {
      first,
      initial: { cursor: request.cursor, players: [own, other], ownHand: [land, shock, mage], sequenceEvidence: evidence },
      onResponse({ decisionId, choiceId }, update, state) {
        played.push([state.step, choiceId]);
        switch (decisionId) {
          case 'land':
            return update({
              ownHand: [shock, mage],
              players: [{ ...own, battlefield: [swift, firstMountain, secondMountain, land] }, other],
              decision: priority('cast', option(shock, 'cast-shock')),
            });
          case 'cast':
            return update({
              ownHand: [mage],
              stack: [stackShock],
              decision: {
                id: 'target',
                kind: 'target',
                targetSourceId: shock.id,
                targetRole: 0,
                choices: [{ id: 'opponent', type: 'object', objectId: 'rival' }],
              },
            });
          case 'target':
            return update({
              decision: { id: 'pay', kind: 'payMana', choices: [{ ...option(firstMountain, 'tap'), type: 'manaAbility' }] },
            });
          case 'pay':
            return update({ stack: [stackShock, triggered], decision: priority('resolve-trigger') });
          case 'resolve-trigger':
            return update({
              stack: [stackShock],
              sequenceEvidence: { ...evidence, resolutionRevision: 1, resolutions: { prowess: 1 } },
              decision: priority('resolve-shock'),
            });
          case 'resolve-shock':
            return update({
              stack: [],
              sequenceEvidence: { ...evidence, resolutionRevision: 2, resolutions: { prowess: 1, 'stack-shock': 2 } },
              players: [{ ...own, battlefield: [swift, { ...firstMountain, tapped: true }, secondMountain, land] }, other],
              decision: priority('beginning'),
            });
          case 'beginning':
            return update({
              step: 'DECLARE_ATTACKERS',
              decision: { id: 'attack', kind: 'declareAttackers', choices: [option(swift, 'attack-swift')] },
            });
          case 'attack':
            return update({
              combat: [{ attackers: [swift], blockers: [] }],
              decision: { id: 'confirm', kind: 'declareAttackers', choices: [{ id: 'confirm-attack', intent: 'confirm_attack' }] },
            });
          case 'confirm':
            return update({ step: 'END_COMBAT', decision: priority('end-combat') });
          case 'end-combat': {
            const frame = {
              step: 'POSTCOMBAT_MAIN',
              phase: 'POSTCOMBAT_MAIN',
              decision: priority('postcombat', option(mage, 'cast-mage')),
            };
            if (boundary === 'rival') frame.sequenceEvidence = { ...state.sequenceEvidence, publicActions: { pilot: 0, rival: 1 } };
            if (boundary === 'information') frame.ownHand = [mage, { id: 'unseen', name: 'New card' }];
            if (boundary === 'mandatory') frame.decision = { id: 'mandatory', kind: 'target', choices: [{ id: 'unknown-target' }] };
            if (boundary === 'missed-step') frame.step = 'END_TURN';
            if (boundary === 'changed-turn') Object.assign(frame, { turn: 4, activePlayerId: 'rival' });
            if (boundary === 'unavailable') frame.decision = priority('postcombat');
            return update(frame);
          }
          case 'postcombat':
            return update({
              ownHand: [],
              stack: [{ ...mage, id: 'stack-mage' }],
              decision: { id: 'post-pay', kind: 'payMana', choices: [{ ...option(secondMountain, 'tap-other'), type: 'manaAbility' }] },
            });
          case 'post-pay':
            return update({ decision: priority('resolve-mage') });
          case 'resolve-mage':
            return update({
              stack: [],
              sequenceEvidence: {
                ...state.sequenceEvidence,
                resolutionRevision: 3,
                resolutions: { ...state.sequenceEvidence.resolutions, 'stack-mage': 3 },
              },
              decision: priority('advance'),
            });
          case 'advance':
            return update({ turn: 4, activePlayerId: 'rival', decision: priority('rival-turn') });
          case 'rival-turn':
            return update({
              turn: 5,
              activePlayerId: 'pilot',
              step: 'DRAW',
              phase: 'BEGINNING',
              ownHand: [{ id: 'drawn', name: 'New draw' }],
              sequenceEvidence: { ...state.sequenceEvidence, informationRevision: 1 },
              decision: priority('draw'),
            });
          default:
            assert.fail('Unexpected engine callback');
        }
      },
    });
    const { result } = await f.call('play_line', request);
    assert.equal(
      result.status,
      boundary === 'reached' ? 'completed' : 'interrupted',
      JSON.stringify({ code: result.code, reason: result.reason, actionIndex: result.actionIndex }),
    );
    const reasons = {
      rival: 'opponent_action',
      information: 'new_information',
      mandatory: 'response_available',
      'missed-step': 'destination_skipped',
      'changed-turn': 'destination_skipped',
      unavailable: 'illegal_choice',
    };
    if (boundary !== 'reached') assert.equal(result.reason, reasons[boundary]);
    assert.deepEqual(
      played.filter(([, id]) => id === 'cast-mage'),
      boundary === 'reached' ? [['POSTCOMBAT_MAIN', 'cast-mage']] : [],
    );
    assert.deepEqual(
      played.slice(0, 10).map(([, id]) => id),
      ['land-choice', 'cast-shock', 'opponent', 'tap', 'pass', 'pass', 'pass', 'attack-swift', 'confirm-attack', 'pass'],
    );
    const applied = played.length;
    const replay = await f.call('wait_for_decision', { gameId, commandId: request.commandId });
    assert.equal(replay.result.appliedDecisions, applied);
    assert.equal(played.length, applied);
    if (boundary === 'reached') assert.equal(result.lastDestination.step, 'DRAW');
  });
}

for (const variant of ['declared', 'ambiguous', 'announced-question', 'unannounced-question', 'source-spent', 'source-reused']) {
  const ambiguous = variant === 'ambiguous';
  const question = variant.endsWith('-question');
  test(`[PM-LINE-PAY] four declared sources and mana pickers: ${variant}`, async (t) => {
    const card = { id: 'four-mana-spell', cardId: 'four-mana-spell', name: 'Fixture creature', types: ['CREATURE'], controllerId: 'pilot' };
    const colors = ['B', 'G', 'B', 'G'];
    const sources = colors.map((color, i) => ({ id: 'source-' + i, name: 'Land ' + i, types: ['LAND'] }));
    const option = (id, color) => ({ abilityId: id, abilityType: 'ACTIVATED_MANA', manaColors: [color] });
    const options = (i) => [
      option('black-' + i, 'B'),
      option('green-' + i, 'G'),
      ...(ambiguous && i === 2 ? [option('second-black', 'B')] : []),
    ];
    const pay = (i) => ({
      id: 'pay-' + i,
      kind: 'payMana',
      paymentSourceId: card.id,
      choices: sources.slice(i).map((land, k) => ({
        id: 'tap-' + land.id,
        type: 'manaAbility',
        objectId: land.id,
        card: land,
        manaAbilities: options(i + k),
      })),
    });
    const promptAt = i => {
      const prompt = pay(i);
      if (variant === 'source-reused' && i === 2) prompt.choices.unshift(pay(0).choices[0]);
      return prompt;
    };
    const picker = (i) => ({
      id: 'picker-' + i,
      kind: 'panel',
      sourceObjectId: sources[i].id,
      choices: options(i).map((ability) => ({ id: 'use-' + ability.abilityId, type: 'option', ...ability })),
    });
    const first = {
      id: 'initial',
      kind: 'priority',
      choices: [
        { id: 'cast', objectId: card.id, type: 'object', card },
        { id: 'pass', type: 'pass' },
      ],
    };
    const priority = (id) => ({ id, kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] });
    const f = await fixture(t, {
      first,
      initial: {
        ownHand: [card],
        players: [
          { id: 'pilot', yourSeat: true, battlefield: sources },
          { id: 'rival', battlefield: [] },
        ],
      },
      onResponse({ decisionId }, update, state) {
        if (decisionId === 'initial') return update({ ownHand: [], stack: [{ ...card, id: 'on-stack' }], decision: pay(0) });
        if (decisionId.startsWith('pay-')) {
          const i = Number(decisionId.slice(-1));
          return update({ decision: variant === 'source-reused' && i === 2 ? { ...picker(0), id: 'picker-2' } : picker(i) });
        }
        if (decisionId.startsWith('picker-')) {
          const i = Number(decisionId.slice(-1));
          const afterPayment = question
            ? {
                id: 'question',
                kind: 'question',
                instruction: 'Use the optional effect?',
                choices: [
                  { id: 'yes', type: 'button', label: 'Yes', answer: true },
                  { id: 'no', type: 'button', label: 'No', answer: false },
                ],
              }
            : priority('resolve');
          return update({ decision: i === 3 ? afterPayment : promptAt(i + 1) });
        }
        if (decisionId === 'question') return update({ decision: priority('resolve') });
        assert.equal(decisionId, 'resolve');
        return update({
          decision: priority('finished'),
          stack: [],
          sequenceEvidence: { ...state.sequenceEvidence, resolutionRevision: 1, resolutions: { 'on-stack': 1 } },
        });
      },
    });
    const { result } = await f.call('play_line', {
      ...f.request,
      actions: [
        {
          kind: 'play',
          select: { objectId: card.id, zone: 'hand' },
          payWith: sources.map((land, i) => ({ sourceId: i === 2 && ['source-spent', 'source-reused'].includes(variant) ? sources[0].id : land.id, color: colors[i], ...(i === 3 ? { abilityId: 'green-3' } : {}) })),
        },
        ...(variant === 'announced-question'
          ? [{ kind: 'choose', guard: { kind: 'question', instruction: 'Use the optional effect?' }, select: { answer: false } }]
          : []),
      ],
    });
    if (variant === 'source-spent') {
      assert.deepEqual([result.status, result.reason, result.actionIndex, result.error.paymentIndex, result.appliedDecisions],
        ['interrupted', 'source_unavailable', 0, 2, 5]);
      assert.deepEqual(result.state.decision.choices.map(c => c.payWithOptions[0].sourceId), ['source-2', 'source-3']);
      assert.deepEqual(f.applied.map(a => a.choiceId), ['cast', 'tap-source-0', 'use-black-0', 'tap-source-1', 'use-green-1']);
      assert.equal((await f.call('wait_for_decision', { gameId, commandId: f.request.commandId })).result.appliedDecisions, 5);
      return;
    }
    assert.equal(
      result.status,
      ambiguous || variant === 'unannounced-question' ? 'interrupted' : 'completed',
      JSON.stringify([result.reason, result.actionIndex, result.appliedDecisions]),
    );
    const paid = ['cast', 'tap-source-0', 'use-black-0', 'tap-source-1', 'use-green-1', 'tap-source-2'];
    if (variant === 'source-reused') paid[5] = 'tap-source-0';
    if (ambiguous) assert.equal(result.reason, 'ambiguous_choice');
    else {
      paid.push(variant === 'source-reused' ? 'use-black-0' : 'use-black-2', 'tap-source-3', 'use-green-3');
      if (variant === 'unannounced-question') assert.equal(result.reason, 'response_available');
      else {
        if (question) paid.push('no');
        paid.push('pass');
      }
    }
    assert.deepEqual(
      f.applied.map((a) => a.choiceId),
      paid,
    );
    assert.equal((await f.call('wait_for_decision', { gameId, commandId: f.request.commandId })).result.appliedDecisions, paid.length);
    assert.equal(f.applied.length, paid.length);
  });
}

for (const kind of ['mulligan', 'mulliganBottom', 'target', 'question']) {
  test(`[PM-LINE-CHOICE] ${kind} exposes an exact action for each visible option and rejects an obsolete prompt without acting`, async t => {
    const type = ['target', 'mulliganBottom'].includes(kind) ? 'object' : 'button';
    const decision = { id: 'current-prompt', kind, choices: [
      { id: 'visible-first', type, label: 'First option' }, { id: 'visible-second', type, label: 'Second option' },
    ] };
    const f = await fixture(t, { first: decision, initial: { priority: 'none' }, onResponse: (_answer, update) =>
      update({ decision: { id: 'next-prompt', kind: 'question', choices: [{ id: 'yes', type: 'button', label: 'Yes' }] } }) });
    const expected = decision.choices.map(({id}) => ({kind:'choose', decisionId:decision.id, choiceId:id}));
    const read = await f.call('get_game_state', {gameId, view:'compact'});
    const wait = await f.call('wait_for_decision', { gameId, view:'full' });
    assert.deepEqual(read.result.decision.choices.map(c => c.playLineAction), expected);
    assert.deepEqual(wait.result.state.decision.choices.map(c => c.playLineAction), expected);
    const old = await f.call('play_line', { ...f.request, actions:[{...expected[0], decisionId:'obsolete-prompt'}] });
    assert.equal(old.result.status,'rejected');
    assert.equal(old.result.stage,'preflight');
    assert.equal(old.result.code,'stale_decision');
    assert.equal(old.result.appliedDecisions,0);
    assert.equal(old.result.actionIndex,0);
    assert.deepEqual(old.result.issues[0].path,['actions',0,'decisionId']);
    assert.equal(old.result.state.cursor,42);
    assert.deepEqual(old.result.state.decision.choices.map(c=>c.playLineAction),expected);
    assert.equal(f.applied.length,0);
    const chosen = old.result.state.decision.choices[1].playLineAction;
    const applied = await f.call('play_line', {gameId,cursor:old.result.state.cursor,commandId:'chosen',actions:[chosen],waitMs:500,view:'compact'});
    assert.equal(applied.result.appliedDecisions,1);
    assert.deepEqual(f.applied.map(a=>a.choiceId),['visible-second']);
    assert.deepEqual(applied.result.state.decision.choices[0].playLineAction,{kind:'choose',decisionId:'next-prompt',choiceId:'yes'});
    const recovered = await f.call('wait_for_decision',{gameId,commandId:'chosen',view:'compact'});
    assert.deepEqual(recovered.result.state.decision,applied.result.state.decision);
    assert.equal(f.applied.length,1);
  });
}

test('[PM-LINE-CHOICE] ordinary priority, unfilled numeric values and rollback never advertise executable choices', async t => {
  const f=await fixture(t,{ first:{id:'p',kind:'priority',choices:[{id:'pass',type:'pass'}]} });
  for (const patch of [null,{decision:choice('quantity')},{decision:{id:'v',kind:'question',choices:[{id:'yes',type:'button'}]},rollbackRequest:{id:'vote'}}]){
    if(patch)f.update(patch);
    const read=await f.call('get_game_state',{gameId});
    assert.ok(read.result.decision.choices.every(c=>!c.playLineAction));
  }
});

test('[PM-LINE-CHOICE] an obsolete second exact choice preserves the applied first choice and offers the actual next decision', async t => {
  const first={id:'question-a',kind:'question',choices:[{id:'yes-a',type:'button'}]};
  const next={id:'question-b',kind:'question',choices:[{id:'no-b',type:'button'}]};
  const f=await fixture(t,{first,onResponse:(_answer,update)=>update({decision:next})});
  const answer={kind:'choose',decisionId:first.id,choiceId:'yes-a'};
  const {result}=await f.call('play_line',{...f.request,actions:[answer,answer],waitMs:500});
  assert.equal(result.status,'interrupted');
  assert.equal(result.reason,'stale_decision');
  assert.equal(result.actionIndex,1);
  assert.equal(result.error.field,'decisionId');
  assert.equal(result.appliedDecisions,1);
  assert.deepEqual(f.applied.map(a=>a.choiceId),['yes-a']);
  assert.deepEqual(result.state.decision.choices[0].playLineAction,{kind:'choose',decisionId:next.id,choiceId:'no-b'});
});

test('[PM-LINE-CHOICE] running lines and other game IDs cannot produce new actionable options', async t => {
  const first={id:'reserve-choice',kind:'question',choices:[{id:'answer',type:'button'}]};
  let acknowledge;
  const accepted=new Promise(resolve=>{acknowledge=resolve});
  const f=await fixture(t,{first,async onResponse(_answer,update){
    await accepted;update({decision:{...first,id:'next-question'}});
  }});
  try {
    const {result}=await f.call('play_line',{...f.request,actions:[{kind:'choose',decisionId:first.id,choiceId:'answer'}],waitMs:0});
    assert.equal(result.planOwnsExecution,true);
    assert.ok(result.state.decision.choices.every(c=>!c.playLineAction));
    const read=await f.call('get_game_state',{gameId,view:'compact'});
    assert.ok(read.result.decision.choices.every(c=>!c.playLineAction));
    const other=await f.call('get_game_state',{gameId:otherGame});
    assert.equal(other.isError,true);
    assert.ok(!JSON.stringify(other.result).includes('reserve-choice'));
  } finally {
    acknowledge();
  }
  await f.call('wait_for_decision',{gameId,commandId:f.request.commandId,timeoutMs:500});
});

const cryptOption = { id: 'object-crypt', type: 'object', objectId: 'crypt', nonManaAbilities: [{ abilityId: 'exile' }] };
const freeSpell = { id: 'free', type: 'object', card: { id: 'free', manaCost: '{0}' } };
const optionalPriority = (id, ...options) => ({ id, kind: 'priority', choices: [{ id: 'pass', type: 'pass' }, ...options] });
const observedBoundary = { kind: 'pass_until', destination: 'current_turn', step: 'END_TURN', priority: 'self', policy: 'if_no_play' };

for (const outcome of ['unchanged', 'new free spell', 'new ability on same object', 'mandatory target', 'rival trigger', 'new information']) {
  test('copied optional-priority continuation protects ' + outcome, async t => {
    const f = await fixture(t, { first: optionalPriority('first', cryptOption), initial: { ownHand: [freeSpell.card] }, onResponse: ({ decisionId, choiceId }, update, state) => {
      assert.equal(choiceId, 'pass');
      if (decisionId === 'first') return update({ step: 'BEGIN_COMBAT', decision: optionalPriority('second', cryptOption) });
      if (decisionId === 'second') return update({ step: 'DECLARE_ATTACKERS', decision: optionalPriority('third', cryptOption) });
      if (decisionId === 'third') {
        const patch = {
          unchanged: { step: 'END_TURN', decision: optionalPriority('last', cryptOption) },
          'new free spell': { decision: optionalPriority('free', cryptOption, freeSpell) },
          'new ability on same object': { decision: optionalPriority('changed', { ...cryptOption, nonManaAbilities: [...cryptOption.nonManaAbilities, { abilityId: 'draw' }] }) },
          'mandatory target': { decision: { id: 'trigger-target', kind: 'target', choices: [{ id: 'legal', type: 'object' }] } },
          'rival trigger': { decision: optionalPriority('trigger', cryptOption), stack: [{ id: 'opponent-trigger', controllerId: 'rival', abilityType: 'TRIGGERED' }] },
          'new information': { decision: optionalPriority('reveal', cryptOption), sequenceEvidence: { ...state.sequenceEvidence, informationRevision: 1 } },
        }[outcome];
        return update(patch);
      }
      assert.fail('submitted an unapproved choice at ' + decisionId);
    } });
    const stopped = (await f.call('play_line', { ...f.request, actions: [
      { kind: 'choose', decisionId: 'first', choiceId: 'pass' }, observedBoundary,
    ] })).result;
    assert.equal(stopped.reason, 'response_available');
    assert.deepEqual(f.applied.map(a => a.decisionId), ['first']);
    const hints = stopped.priorityOptions;
    assert.ok(hints, 'the actual if_no_play interruption must explain the available alternatives');
    assert.match(hints.respondNow, /current|open/i);
    assert.deepEqual(hints.passOnce, { kind: 'pass_priority' });
    assert.deepEqual(hints.declineKnown, { ...observedBoundary, policy: 'decline_optional', declineFromDecisionId: 'second' });
    const next = (await f.call('play_line', { gameId, cursor: stopped.state.cursor, commandId: 'known-opts', actions: [hints.declineKnown] })).result;
    assert.deepEqual(f.applied.map(a => a.decisionId), ['first', 'second', 'third']);
    assert.equal(next.status, outcome === 'unchanged' ? 'completed' : 'interrupted');
    if (['new free spell', 'new ability on same object','mandatory target'].includes(outcome)) assert.equal(next.reason, 'response_available');
    if (outcome === 'new information') assert.equal(next.reason, 'new_information');
    assert.equal(next.priorityOptions, undefined);
    const recovered = (await f.call('wait_for_decision', { gameId, commandId: stopped.commandId, timeoutMs: 100 })).result;
    assert.equal(recovered.priorityOptions, undefined, 'retained receipt cannot suggest passing an old window');
  });
}
test('a scoped decline is bound to the observed priority and executes no prefix', async t => {
  const f = await fixture(t, { first: optionalPriority('now', cryptOption) });
  const action = { ...observedBoundary, policy: 'decline_optional', declineFromDecisionId: 'previous' };
  const call = async (actions) => (await f.call('play_line', { ...f.request, actions })).result;
  assert.equal((await call([action])).code, 'stale_decision');
  assert.equal((await call([{ kind: 'choose', decisionId: 'now', choiceId: 'pass' }, { ...action, declineFromDecisionId: 'now' }])).status, 'rejected');
  assert.equal((await call([{ ...action, policy: 'if_no_play' }])).status, 'rejected');
  assert.deepEqual(f.applied, []);
});

test('the copyable single pass yields exactly once and retains the next optional play', async t => {
  const f = await fixture(t, { first: optionalPriority('first', cryptOption), onResponse: ({ decisionId, choiceId }, update) => {
    assert.deepEqual([decisionId, choiceId], ['first', 'pass']);
    update({ decision: optionalPriority('second', cryptOption) });
  } });
  const stopped = (await f.call('play_line', { ...f.request, actions: [observedBoundary] })).result;
  assert.deepEqual(f.applied, []);
  const result = (await f.call('play_line', { gameId, cursor: stopped.state.cursor, commandId: 'only-once',
    actions: [stopped.priorityOptions.passOnce] })).result;
  assert.equal(result.status, 'completed');
  assert.equal(result.state.decision.id, 'second');
  assert.equal(result.priorityOptions, undefined);
  assert.deepEqual(f.applied.map(a => a.choiceId), ['pass']);
});

for (const [context, first, initial] of [
  ['a required target', { id: 'target', kind: 'target', choices: [{ id: 'forced', type: 'object' }] }, {}],
  ['an existing rival stack object', optionalPriority('respond', cryptOption), { stack: [{ id: 'rival-trigger', controllerId: 'rival', abilityType: 'TRIGGERED' }] }],
]) {
  test('original safe-pass receipt gives no priority shortcut for ' + context, async t => {
    const f = await fixture(t, { first, initial });
    const result = (await f.call('play_line', { ...f.request, actions: [observedBoundary] })).result;
    assert.equal(result.status, 'interrupted');
    assert.equal(result.priorityOptions, undefined);
    assert.deepEqual(f.applied, []);
  });
}

test('[PM-LINE-PAY-REF] same-name Mountains and Mutavault expose exact own payment options before casting and at the cost', async t => {
  const mountains = ['mountain-a', 'mountain-b'].map(id => ({ id, name: 'Mountain', types: ['LAND'] }));
  const vault = { id: 'mutavault', name: 'Mutavault', types: ['LAND'] };
  const dual = { id: 'dual', name: 'Multicolor land', types: ['LAND'] };
  const enemy = { id: 'enemy-land', name: 'Mountain', types: ['LAND'] };
  const grouped = (card, colors) => ({ id: 'click-' + card.id, card, objectId: card.id, type: 'object',
    manaAbilities: colors.map(color => ({ abilityId: card.id + '-' + color, manaColors: [color] })) });
  const choices = [...mountains.map(m => grouped(m, ['R'])), grouped(vault, ['C']), grouped(dual, ['B', 'G']), grouped(enemy, ['R'])];
  const f = await fixture(t, { first: { id: 'priority', kind: 'priority', choices }, initial: {
    players: [{ id: 'pilot', yourSeat: true, battlefield: [...mountains, vault, dual] }, { id: 'rival', battlefield: [enemy] }],
  }, onResponse(_, update) { update({ decision: { id: 'next', kind: 'priority', choices: [{ id: 'pass', type: 'pass' }] } }); } });
  const read = async () => (await f.call('get_game_state', { gameId, view: 'compact' })).result.decision.choices;
  const before = await read();
  assert.deepEqual(before.slice(0, 2).map(c => c.payWithOptions?.[0].sourceId), mountains.map(m => m.id));
  assert.deepEqual(before[2].payWithOptions, [{ sourceId: vault.id, abilityId: 'mutavault-C', color: 'C' }]);
  assert.deepEqual(before[3].payWithOptions, ['B', 'G'].map(color => ({ sourceId: dual.id, abilityId: 'dual-' + color, color })));
  assert.equal(before[4].payWithOptions, undefined);
  f.update({ decision: { id: 'cost', kind: 'payMana', choices: [choices[1], choices[3]] } });
  const cost = await read();
  assert.deepEqual(cost[0].playLineAction, { kind: 'choose', decisionId: 'cost', choiceId: 'click-mountain-b' });
  assert.deepEqual(cost[1].payWithOptions, before[3].payWithOptions);
  const actionable = (await f.call('get_game_state', { gameId, view: 'compact' })).result;
  const submit = async (commandId, action) => (await f.call('play_line', { gameId, cursor: actionable.cursor,
    commandId, actions: [action], view: 'compact' })).result;
  const stale = await submit('old-source-prompt', { ...cost[0].playLineAction, decisionId: 'previous-payment' });
  assert.deepEqual([stale.code, stale.appliedDecisions], ['stale_decision', 0]);
  const missing = await submit('wrong-source', { kind: 'choose', decisionId: 'cost', select: { objectId: 'fictional' } });
  assert.deepEqual([missing.reason, missing.appliedDecisions, missing.error.field], ['source_unavailable', 0, 'select']);
  const recovered = await submit('tap-current-mountain', cost[0].playLineAction);
  assert.deepEqual([recovered.appliedDecisions, f.applied.map(a => a.choiceId)], [1, ['click-mountain-b']]);
});

test('[PM-LINE-PAY-REF] invalid second payment for a cast is rejected before submission, with a copyable correction', async t => {
  const mountain = { id: 'mountain-a', name: 'Mountain', types: ['LAND'] };
  const spell = { id: 'nemesis', cardId: 'nemesis', name: 'Screaming Nemesis', types: ['CREATURE'] };
  const choices = [{ id: 'cast', type: 'object', objectId: spell.id, card: spell },
    { id: 'tap-a', type: 'manaAbility', objectId: mountain.id, card: mountain }];
  const f = await fixture(t, { first: { id: 'priority', kind: 'priority', choices }, initial: {
    ownHand: [spell], players: [{ id: 'pilot', yourSeat: true, battlefield: [mountain] }] },
    onResponse(_, update) { update({ decision: { id: 'pay', kind: 'payMana', paymentSourceId: spell.id, choices: [choices[1]] } }); } });
  const { result } = await f.call('play_line', { ...f.request, view: 'compact', actions: [
    { kind: 'play', select: { objectId: spell.id }, payWith: [mountain.id, 'fabricated-id'] },
  ] });
  assert.deepEqual([result.status, result.code, result.appliedDecisions, result.actionIndex], ['rejected', 'source_unavailable', 0, 0]);
  assert.deepEqual(result.issues[0].path, ['actions', 0, 'payWith', 1]);
  assert.deepEqual(result.state.decision.choices[1].payWithOptions, [{ sourceId: mountain.id }]);
  assert.deepEqual(f.applied, []);
});

test('[PM-LINE-STACK-PASS] visible stack priority offers one deliberate pass and preserves the new rival response', async t => {
  const pass = { id: 'pass', type: 'pass', label: 'Pass' };
  const instant = { id: 'rival-spell', controllerId: 'rival', name: 'Public spell' };
  const stack = [instant];
  const f = await fixture(t, { first: { id: 'first', kind: 'priority', choices: [pass] }, initial: { stack },
    onResponse(_, update, state) {
      update({ stack: [...stack, { id: 'rival-response', controllerId: 'rival' }],
        decision: { id: 'next', kind: 'priority', choices: [pass] },
        sequenceEvidence: { ...state.sequenceEvidence, publicActions: { pilot: 0, rival: 1 } } });
    } });
  const reads = async () => (await f.call('get_game_state', { gameId, view: 'compact' })).result.decision.choices[0];
  const option = await reads();
  assert.deepEqual(option.playLineAction, { kind: 'pass_priority' });
  assert.deepEqual(f.applied, []);
  const r = (await f.call('play_line', { ...f.request, actions: [option.playLineAction] })).result;
  assert.deepEqual(f.applied.map(a => a.decisionId), ['first']);
  assert.deepEqual(r.state.stack.map(x => x.id), ['rival-spell', 'rival-response']);
  f.update({ priority: 'opponent' });
  assert.equal((await reads()).playLineAction, undefined);
  f.update({ rollbackRequest: { id: 'request' }, priority: 'self' });
  assert.equal((await reads()).playLineAction, undefined);
});

for (const laterSource of ['land-played', 'fabricated-later']) {
  test('[PM-LINE-PAY-REF] preflight defers a later resource until its announcement: ' + laterSource, async t => {
    const land = { id: 'land-played', cardId: 'mountain', name: 'Mountain', types: ['LAND'] };
    const spell = { id: 'spell', cardId: 'spell', name: 'Fixture spell', types: ['INSTANT'] };
    const landPlay = { id: 'land', type: 'object', card: land, objectId: land.id, canPlayLand: true };
    const cast = { id: 'cast', type: 'object', card: spell, objectId: spell.id };
    const tap = { id: 'tap', type: 'object', card: land, objectId: land.id };
    const priority = (id, c) => ({ id, kind: 'priority', choices: [c] });
    const f = await fixture(t, { first: priority('land-prompt', landPlay), initial: { ownHand: [land, spell] },
      onResponse({ choiceId }, update, state) {
        if (choiceId === 'land') return update({ players: state.players.map(player => player.yourSeat ? { ...player, battlefield: [land] } : player),
          ownHand: [spell], decision: priority('cast-prompt', cast) });
        if (choiceId === 'cast') return update({ ownHand: [], decision: { id: 'pay', kind: 'payMana', paymentSourceId: spell.id, choices: [tap] },
          stack: [{ ...spell, id: 'on-stack', controllerId: 'pilot' }] });
        if (choiceId === 'tap') return update({ decision: priority('resolve', { id: 'pass', type: 'pass' }) });
        update({ stack: [], decision: priority('finished', { id: 'pass-later', type: 'pass' }),
          sequenceEvidence: { ...state.sequenceEvidence, resolutionRevision: 1, resolutions: { 'on-stack': 1 } } });
      } });
    const r = (await f.call('play_line', { ...f.request, actions: [
      { kind: 'play', playAs: 'land', select: { objectId: land.id, zone: 'hand' } },
      { kind: 'play', select: { objectId: spell.id, zone: 'hand' }, payWith: [laterSource] },
    ] })).result;
    if (laterSource === land.id) {
      assert.deepEqual([r.status, f.applied.map(a => a.choiceId)], ['completed', ['land', 'cast', 'tap', 'pass']]);
    } else {
      assert.deepEqual([r.reason, r.actionIndex, r.error.paymentIndex, f.applied.map(a => a.choiceId)],
        ['source_unavailable', 1, 0, ['land']]);
    }
  });
}

test('[PM-LINE-PAY-REF] a second activation cannot spend a missing Mountain; only current Den and Mutavault choices are returned', async t => {
  const lands = ['Den of the Bugbear', 'Mutavault'].map((name, i) => ({
    id: i ? 'vault' : 'den', name, types: ['LAND'], rules: ['{T}: Add {C}.', `{1}: ${name} becomes a creature until end of turn.`],
  }));
  const mountains = Array.from({ length: 4 }, (_, i) => ({ id: 'red-' + i, name: 'Mountain', types: ['LAND'] }));
  const abilities = lands.map((card, i) => ({ id: 'animation-' + i, abilityType: 'ACTIVATED_NONMANA', value: card.rules[1] }));
  // A sole legal nonmana ability can open its own payment directly.
  const priority = lands.map((land, i) => ({ ...priorityWithActivations(land, [abilities[i]], false), id: 'activate-' + i }));
  const payment = (source, options, index) => ({ id: 'pay-' + source.id + '-' + index, kind: 'payMana', paymentSourceId: source.id,
    choices: options.map(card => ({ id: 'tap-' + card.id, type: 'object', card, objectId: card.id })) });
  const activate = (card, i) => ({ kind: 'activate', sourceId: card.id, abilityId: abilities[i].id, abilityText: card.rules[1],
    payWith: i ? [mountains[0].id] : mountains.map(c => c.id) });
  const pass = { id: 'pass', type: 'pass' };
  const f = await fixture(t, { first: priority[0], initial: {
    players: [{ id: 'pilot', yourSeat: true, battlefield: [...lands, ...mountains] }, { id: 'rival', battlefield: [] }],
  }, onResponse({ decisionId }, update, state) {
    if (decisionId === 'activate-0') return update({ decision: payment(lands[0], mountains, 0) });
    if (decisionId.startsWith('pay-den-')) {
      const i = Number(decisionId.at(-1));
      if (i < 3) return update({ decision: payment(lands[0], mountains.slice(i + 1), i + 1) });
      return update({ decision: { id: 'resolve', kind: 'priority', choices: [pass] },
        stack: [{ id: 'on-stack', sourceId: lands[0].id, controllerId: 'pilot', abilityType: 'ACTIVATED_NONMANA', abilityText: lands[0].rules[1] }] });
    }
    if (decisionId === 'resolve') return update({ stack: [], decision: priority[1],
      sequenceEvidence: { ...state.sequenceEvidence, resolutionRevision: 1, resolutions: { 'on-stack': 1 } } });
    assert.equal(decisionId, 'activate-1');
    update({ decision: payment(lands[1], lands, 0) });
  } });
  const out = (await f.call('play_line', { ...f.request, view: 'compact', actions: lands.map(activate) })).result;
  assert.deepEqual([out.reason, out.actionIndex, out.error.paymentIndex, out.appliedDecisions], ['source_unavailable', 1, 0, 7]);
  assert.deepEqual(out.state.decision.choices.map(c => c.payWithOptions[0].sourceId), lands.map(c => c.id));
  const again = (await f.call('wait_for_decision', { gameId, commandId: f.request.commandId })).result;
  assert.deepEqual([again.appliedDecisions, f.applied.length], [7, 7]);
});

test('[PM-LINE-COPY] T4 priority returns the current legal land and spell at cursor 450 after a rejected object', async t => {
  const land = { id: 'forest-object', cardId: 'forest-print', name: 'Forest', types: ['LAND'] };
  const spell = { id: 'spell-object', cardId: 'spell-print', name: 'Test instant', types: ['INSTANT'] };
  const hidden = { id: 'unknown-object', name: 'Face-down card', faceDown: true };
  const landOption = { id: 'land-choice', type: 'object', card: land, objectId: land.id, canPlayLand: true };
  const spellOption = { id: 'spell-choice', type: 'object', card: spell, objectId: spell.id, spellAbilities: [{ abilityId: 'spell-ability' }] };
  const priority = (id, choices) => ({ id, kind: 'priority', choices });
  const first = priority('main-4', [landOption, spellOption, { ...spellOption, id: 'opaque', card: hidden, objectId: hidden.id },
    { id: 'untyped', type: 'object', card: { ...spell, id: 'cycling' }, objectId: 'cycling' }]);
  const f = await fixture(t, { first, initial: { turn: 4, cursor: 450, ownHand: [land, spell, hidden] },
    onResponse({ choiceId }, update, state) {
      if (choiceId === landOption.id) return update({ ownHand: [spell], decision: priority('after-land', [spellOption]),
        players: state.players.map(player => player.yourSeat ? { ...player, battlefield: [land] } : player) });
      assert.equal(choiceId, spellOption.id);
      update({ decision: { id: 'required', kind: 'target', choices: [{ id: 'target-1', type: 'object' }] },
        ownHand: [], stack: [{ ...spell, controllerId: 'pilot', id: 'spell-stack' }] });
    } });
  const submit = async (commandId, cursor, actions) => (await f.call('play_line', { gameId, commandId, cursor, actions, view: 'compact' })).result;
  const bad = await submit('bad-object', 450, [{ kind: 'play', select: { objectId: land.cardId } }]);
  assert.deepEqual([bad.reason, bad.state.cursor, bad.appliedDecisions], ['illegal_choice', 450, 0]);
  const repeat = await submit('another-bad-object', 450, [{ kind: 'play', select: { objectId: spell.cardId } }]);
  assert.deepEqual([repeat.reason, repeat.state.cursor, repeat.appliedDecisions], ['illegal_choice', 450, 0]);
  const [playLand, cast, opaque, untyped] = repeat.state.decision.choices;
  assert.deepEqual(playLand.playLineAction, { kind: 'play', playAs: 'land', select: { zone: 'hand', objectId: land.id } });
  assert.deepEqual(cast.playLineAction, { kind: 'play', select: { zone: 'hand', objectId: spell.id } });
  assert.equal(opaque.playLineAction, undefined);
  assert.equal(untyped.playLineAction, undefined);
  const executed = await submit('copy-line', 450, [playLand.playLineAction, cast.playLineAction]);
  assert.deepEqual(f.applied.map(a => a.choiceId), [landOption.id, spellOption.id]);
  assert.equal(executed.state.decision.id, 'required');
});

test('[PM-LINE-COPY] stack priority exposes exact spell and nonmana abilities with distinct identities', async t => {
  const land = { id: 'land', name: 'Creature land', types: ['LAND'], rules: ['{T}: Add {C}.', '{1}: Draw a card.', '{2}: Untap this land.'] };
  const ability = (id, value) => ({ id, abilityType: 'ACTIVATED_NONMANA', value });
  const abilities = [ability('draw', land.rules[1]), ability('untap', land.rules[2])];
  const playable = { id: 'instant', cardId: 'instant-print', name: 'Visible instant', types: ['INSTANT'] };
  const addSpell = choice => ({ ...choice, choices: [...choice.choices,
    { id: 'cast', type: 'object', objectId: playable.id, card: playable, spellAbilities: [{ abilityId: 'cast-id' }] }] });
  const f = await fixture(t, { first: addSpell(priorityWithActivations(land, abilities)), initial: {
    players: [{ id: 'pilot', yourSeat: true, battlefield: [land], graveyard: [playable] }, { id: 'rival', battlefield: [] }],
    stack: [{ id: 'rival-spell', controllerId: 'rival' }], activePlayerId: 'rival' } });
  const read = async () => (await f.call('get_game_state', { gameId, view: 'compact' })).result.decision.choices;
  const [group, cast] = await read();
  assert.equal(group.playLineAction, undefined);
  const expected = abilities.map(({ id, value }) => ({ kind: 'activate', sourceId: land.id, abilityId: id, abilityText: value, when: 'priority' }));
  assert.deepEqual(group.nonManaAbilities.map(a => a.playLineAction), expected);
  assert.deepEqual(cast.playLineAction, { kind: 'play', when: 'priority', select: { zone: 'graveyard', objectId: playable.id } });
  f.update({ decision: priorityWithActivations(land, abilities.slice(0, 1)) });
  assert.deepEqual((await read())[0].playLineAction, expected[0]);
  f.update({ priority: 'opponent' });
  assert.equal((await read())[0].playLineAction, undefined);
});

test('[PM-LINE-COPY] T6 at declaration, the actual all-attack button leaves the engine’s next choice pending', async t => {
  const all = { id: 'button-0', type: 'button', intent: 'attack_all', label: 'All attack' };
  const confirm = { id: 'button-1', type: 'button', intent: 'confirm_attack', label: 'No Attacks' };
  const prompt = { id: 'declaration', kind: 'declareAttackers', choices: [all, confirm] };
  const pass = { id: 'pass', type: 'pass' };
  const priority = id => ({ id, kind: 'priority', choices: [pass] });
  const f = await fixture(t, { first: priority('main'), initial: { cursor: 724, turn: 6 },
    onResponse({ decisionId }, update) {
      if (decisionId === 'main') return update({ cursor: 730, phase: 'COMBAT', step: 'BEGIN_COMBAT', decision: priority('begin') });
      if (decisionId === 'begin') return update({ cursor: 740, step: 'DECLARE_ATTACKERS', decision: prompt });
      update({ decision: { id: 'defender', kind: 'target', choices: [{ id: 'defender-1', type: 'object' }] } });
    } });
  const bad = (await f.call('play_line', { ...f.request, view: 'compact', actions: [
    { kind: 'attack', attackers: ['unavailable-creature'] }, { kind: 'pass_until', destination: 'my_draw', policy: 'if_no_play' },
  ] })).result;
  assert.deepEqual([bad.reason, bad.state.cursor, bad.appliedDecisions], ['illegal_choice', 740, 2]);
  const retry = (await f.call('play_line', { ...f.request, cursor: 740, commandId: 'wrong-button', view: 'compact',
    actions: [{ kind: 'choose', decisionId: prompt.id, choiceId: 'nonexistent' }] })).result;
  assert.deepEqual([retry.reason, retry.state.cursor, retry.appliedDecisions], ['illegal_choice', 740, 0]);
  const choices = retry.state.decision.choices;
  assert.deepEqual(choices.map(c => c.playLineAction), [all, confirm].map(c => ({ kind: 'choose', decisionId: prompt.id, choiceId: c.id })));
  const recover = (await f.call('play_line', { ...f.request, cursor: 740, commandId: 'click-all', actions: [choices[0].playLineAction] })).result;
  assert.deepEqual(f.applied.map(a => a.choiceId), ['pass', 'pass', all.id]);
  assert.equal(recover.state.decision.id, 'defender');
  f.update({ decision: { id: 'block', kind: 'declareBlockers', choices: [{ id: 'confirm', type: 'button', intent: 'confirm_block' }] } });
  const current = (await f.call('get_game_state', { gameId })).result;
  assert.deepEqual(current.decision.choices[0].playLineAction, { kind: 'choose', decisionId: 'block', choiceId: 'confirm' });
  const stale = (await f.call('play_line', { gameId, cursor: current.cursor, commandId: 'old-button', actions: [choices[0].playLineAction] })).result;
  assert.equal(stale.code, 'stale_decision');
  assert.equal(f.applied.length, 3);
});

test('[PM-LINE-COPY] choosing one of two visible spell abilities selects only that picker row', async t => {
  const card = { id: 'public-card-object', cardId: 'public-card-print', name: 'Front face', types: ['INSTANT'] };
  const spells = [{ abilityId: 'first-face', label: 'Front face' }, { abilityId: 'second-face', label: 'Other face' }];
  const source = { id: 'spell', type: 'object', objectId: card.id, card, spellAbilities: spells };
  const f = await fixture(t, { first: { id: 'first', kind: 'priority', choices: [source] }, initial: { ownHand: [card] },
    onResponse({ choiceId }, update) {
      if (choiceId === 'spell') return update({ decision: { id: 'picker', kind: 'panel', sourceObjectId: card.id,
        choices: spells.map(a => ({ id: a.abilityId, type: 'option', abilityId: a.abilityId, spellName: a.label, abilityType: 'SPELL' })) } });
      assert.equal(choiceId, 'second-face');
      update({ decision: { id: 'choose-cost', kind: 'question', choices: [{ id: 'yes', type: 'button', label: 'Yes' }] },
        stack: [{ ...card, id: 'stack-id', controllerId: 'pilot', name: 'Other face' }] });
    } });
  const initial = (await f.call('get_game_state', { gameId, view: 'compact' })).result;
  const choice = initial.decision.choices[0];
  assert.equal(choice.playLineAction, undefined);
  const actions = choice.spellAbilities.map(a => a.playLineAction);
  assert.deepEqual(actions.map(a => a.spellAbilityId), spells.map(a => a.abilityId));
  const receipt = (await f.call('play_line', { ...f.request, actions: [actions[1]] })).result;
  assert.deepEqual(f.applied.map(a => a.choiceId), ['spell', 'second-face']);
  assert.equal(receipt.state.decision.id, 'choose-cost');
});

for (const [name, types, manaCost, immediatelyPlayable] of [
  ['Gut Shot', ['INSTANT'], '{R/P}', true],
  ['Ornithopter', ['ARTIFACT', 'CREATURE'], '{0}', false],
  ['Mountain', ['LAND'], '', false],
]) {
  test('PM-LINE-IMPULSE a voluntary decline on Valiant returns the newly exiled ' + name + ' before passing the underlying spell', async (t) => {
    const trigger = { id: 'valiant', sourceId: 'challenger', controllerId: 'pilot', abilityType: 'TRIGGERED_NONMANA',
      abilityText: 'Whenever this creature becomes the target of a spell or ability you control for the first time each turn, exile the top card of your library. You may play that card this turn.' };
    const rage = { id: 'rage', controllerId: 'pilot', types: ['INSTANT'], rules: ['Target creature gets +1/+0 until end of turn.'] };
    const card = { id: 'exiled', cardId: 'formerly-unknown', name, types, manaCost };
    const first = readyToPass('before-exile');
    const f = await fixture(t, { first, initial: { stack: [trigger, rage] },
      onResponse: ({ decisionId }, update, state) => {
        assert.equal(decisionId, first.id, 'No pass is authorized on the next priority');
        const decision = readyToPass('after-exile');
        if (immediatelyPlayable) decision.choices.push({ id: 'alternate-life-payment', type: 'object', objectId: card.id, card });
        update({ stack: [rage], decision, players: state.players.map(player => player.yourSeat ? { ...player, exile: [card] } : player),
          sequenceEvidence: { ...state.sequenceEvidence, resolutionRevision: 1, resolutions: { valiant: 1 } } });
      } });
    const result = (await f.call('play_line', { ...f.request, expectedStackIds: [trigger.id, rage.id], actions: [
      { kind: 'pass_until', destination: 'end_step', policy: 'decline_optional', declineFromDecisionId: first.id },
    ] })).result;
    assert.equal(result.reason, 'new_information');
    assert.equal(result.state.players.find(player => player.yourSeat).exile[0].name, name);
    assert.deepEqual(result.state.stack.map(object => object.id), [rage.id]);
    assert.equal(result.state.decision.id, 'after-exile');
    assert.deepEqual(f.applied.map(action => action.decisionId), [first.id]);
  });
}

for (const variant of ['free spell', 'alternate life cost', 'missing witness', 'other trigger', 'different source', 'two reveals', 'second visible card',
  'rival response', 'mandatory choice', 'unrelated option', 'object moved', 'different trigger text', 'attempt to cast outcome', 'same-name play', 'source blink', 'next turn']) {
  test('[PM-LINE-IMPULSE-WAIVER] observed Valiant with an explicit one-card waiver: ' + variant, async t => {
    const rule = 'Whenever this creature becomes the target of a spell or ability you control for the first time each turn, exile the top card of your library. Until end of turn, you may play that card.';
    const ember = { id: 'ember', cardId: 'ember', name: 'Emberheart Challenger', zoneChangeCounter: 2, rules: [rule] };
    const ability = { id: 'valiant', sourceId: ember.id, controllerId: 'pilot', abilityType: 'TRIGGERED_NONMANA', abilityText: rule };
    const card = { id: 'free', cardId: 'free', ...(variant === 'alternate life cost'
      ? { name: 'Gut Shot', manaCost: '{R/P}', types: ['INSTANT'] }
      : { name: 'Ornithopter', manaCost: '{0}', types: ['ARTIFACT', 'CREATURE'] }) };
    const players = [{ id: 'pilot', yourSeat: true, battlefield: [ember], exile: [] }, { id: 'rival', battlefield: [] }];
    const f = await fixture(t, { first: readyToPass('resolve'), initial: { players, stack: [ability] },
      onResponse: ({ decisionId, choiceId }, update, state) => {
        assert.equal(choiceId, 'pass', 'The waiver can never use the revealed card');
        if (decisionId === 'resolve-again') {
          return update({ stack: [], players: [{ ...players[0], exile: [{ ...card, id: 'free-copy', cardId: 'free-copy' }] }, players[1]],
            decision: readyToPass('after-second'), sequenceEvidence: { ...state.sequenceEvidence, resolutions: { later: 2 },
              resolutionRevision: 2, informationRevision: 2, ownImpulseExile: { stackId: 'later', sourceId: ember.id, cardId: 'free-copy', informationRevision: 2 } } });
        }
        if (decisionId === 'resolve') {
          const witness = { stackId: variant === 'other trigger' ? 'other' : ability.id, sourceId: variant === 'different source' ? 'copy' : ember.id,
            cardId: card.id, informationRevision: 1 };
          const next = readyToPass('next');
          next.choices.push({ id: 'free-cost', type: 'object', objectId: card.id, card });
          if (variant === 'unrelated option') next.choices.push({ id: 'other-option', type: 'special' });
          return update({ stack: [], players: [{ ...players[0], exile: [card] }, players[1]],
            ...(variant === 'second visible card' ? { revealed: [{ cards: [{ id: 'another' }] }] } : {}),
            ...(variant === 'source blink' ? { players: [{ ...players[0], battlefield: [{ ...ember, zoneChangeCounter: 4 }], exile: [card] }, players[1]] } : {}),
            ...(variant === 'next turn' ? { turn: 4 } : {}),
            decision: variant === 'mandatory choice' ? choice('must-choose') : next,
            sequenceEvidence: { ...state.sequenceEvidence, resolutions: { valiant: 1 }, resolutionRevision: 1,
              informationRevision: variant === 'two reveals' ? 2 : 1,
              publicActions: { rival: variant === 'rival response' ? 1 : 0 },
              ownImpulseExile: variant === 'missing witness' ? undefined : witness } });
        }
        assert.equal(decisionId, 'next');
        update({ step: variant === 'object moved' ? 'POSTCOMBAT_MAIN' : 'END_TURN', decision: readyToPass('done'),
          ...(variant === 'object moved' ? { sequenceEvidence: { ...state.sequenceEvidence, ownImpulseExile: undefined } } : {}) });
      } });
    const args = { ...f.request, expectedStackIds: [ability.id], declineExiledCard: { sourceId: ember.id,
      abilityText: variant === 'different trigger text' ? 'Draw a card.' : rule, stackId: ability.id },
      actions: [...(['attempt to cast outcome','same-name play'].includes(variant) ? [{ kind: 'play',
          select: variant === 'same-name play' ? { cardName: card.name } : { zone: 'exile', objectId: card.id } }] : []),
        { kind: 'pass_until', destination: 'end_step', policy: 'if_no_play' }] };
    const { result } = await f.call('play_line', args);
    if (variant === 'different trigger text' || ['attempt to cast outcome','same-name play'].includes(variant)) {
      assert.equal(result.status, 'rejected'); assert.equal(result.appliedDecisions, 0);
    } else if (variant === 'free spell' || variant === 'alternate life cost') {
      assert.equal(result.status, 'completed'); assert.deepEqual(f.applied.map(x => x.decisionId), ['resolve', 'next']);
      assert.equal((await f.call('play_line', args)).result.commandId, f.request.commandId);
      assert.equal(f.applied.length, 2);
      const { declineExiledCard: _oldConsent, ...unconsented } = args;
      const conflicted = (await f.call('play_line', unconsented)).result;
      assert.equal(conflicted.code, 'key_conflict');
      f.update({ turn: 5, step: 'PRECOMBAT_MAIN', players, decision: readyToPass('resolve-again'), stack: [{ ...ability, id: 'later' }] });
      const next = (await f.call('play_line', { ...unconsented, commandId: 'next-physical-trigger', cursor: result.state.cursor + 1, expectedStackIds: ['later'] })).result;
      assert.equal(next.reason, 'new_information', 'The first command cannot authorize the later trigger of the same card');
      assert.deepEqual(f.applied.map(x => x.decisionId), ['resolve','next','resolve-again']);
    } else {
      const expected = { 'rival response': 'opponent_action', 'mandatory choice': 'response_available',
        'unrelated option': 'response_available', 'object moved': 'state_changed', 'source blink': 'state_changed', 'next turn': 'turn_changed' };
      assert.equal(result.reason, expected[variant] ?? 'new_information', JSON.stringify([result.reason, result.code]));
      assert.deepEqual(f.applied.map(x => x.decisionId), variant === 'object moved' ? ['resolve','next'] : ['resolve']);
    }
  });
}

test('[PM-LINE-PUBLIC] play_line publishes at first dispatch, once per command, accepting up to 4000 characters', async t => {
  const f = await fixture(t, {onResponse: (_, update) => update({decision:null, status:'ended'})});
  const explanation = '🃏'.repeat(4000);
  const args = {...f.request, explanation};
  for (const invalid of [{explanation:explanation+'🃏'}, {explanation:'   '}, {explanation,reasoning:'legacy'}]) {
    assert.equal((await f.rawCall('play_line',{...args,...invalid})).isError,true);
    assert.equal(f.applied.length,0);
  }
  await f.call('play_line',args);
  await f.call('play_line',args);
  assert.deepEqual(f.applied.map(answer=>answer.line),[{commandId:args.commandId,explanation}]);
  assert.equal((await f.call('play_line',{...args,explanation:'Revised'})).result.code,'key_conflict');
});

test('[PM-LINE-PUBLIC] play_turn uses its sequence ID for the authored explanation', async t => {
  const f = await fixture(t, {onResponse: (_, update) => update({decision:null, status:'ended'})});
  const {gameId,cursor,actions}=f.request;
  const explanation = 'A'.repeat(3999) + '🃏';
  const turn = {gameId, cursor, actions, finish:'none'};
  assert.equal((await f.rawCall('play_turn', {...turn, explanation: explanation+'🃏'})).isError, true);
  assert.equal(f.applied.length, 0);
  const {result} = await f.call('play_turn', {...turn, explanation:'   '+explanation+'   '});
  await f.call('get_sequence_status',{gameId,sequenceId:result.sequenceId});
  assert.deepEqual(f.applied.map(answer=>answer.line),[{commandId:result.sequenceId,explanation}]);
});

test('[PM-LINE-04] every core guide example passes the published play_line schema', async (t) => {
  const guide = await readFile(new URL('../guides/core.md', import.meta.url), 'utf8');
  const examples = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, body]) => JSON.parse(body));
  assert.ok(examples.length >= 6, 'The core guide shows a minimal line for each common shape');
  for (const example of examples) {
    const f = await fixture(t);
    const { isError, result } = await f.call('play_line', { ...example, gameId: f.request.gameId, cursor: f.request.cursor });
    assert.equal(isError, false, `${example.commandId}: ${JSON.stringify(result)}`);
    assert.notEqual(result.code, 'invalid_line_arguments', `${example.commandId}: ${JSON.stringify(result.issues)}`);
  }
  const f = await fixture(t);
  const { result } = await f.call('play_line', { ...f.request, actions: [{ kind: 'choose', guard: { kind: 'mulligan' }, select: { label: 'Keep' } }] });
  assert.equal(result.code, 'invalid_line_arguments', 'The guide names this unguarded keep as rejected');
  for (const misplaced of [{ kind: 'pass_until', destination: 'my_upkeep', expectedStackIds: ['stack-id'] }]) {
    const reply = await f.rawCall('play_line', { ...f.request, actions: [misplaced] });
    assert.equal(reply.structuredContent?.code, 'invalid_line_arguments', 'expectedStackIds inside an action is a schema rejection');
    assert.match(reply.content[0].text, /expectedStackIds/);
  }
});

test('[PM-LINE-RECOVERY] March X preflight exposes one open choice, then a partial payment resumes once', async t => {
  const amount = { ...choice('march-x', 'panel', 'Choose the value of X'), amount: { min: 0, max: 4 } };
  const paymentPanel = { id: 'march-payment', kind: 'payMana', choices: [
    { id: 'confirm-cost', type: 'button' }, { id: 'optional-source', type: 'object' },
  ] };
  const firstPayment = { id: 'source-payment', kind: 'payMana', choices: [
    { id: 'tap-land', type: 'manaAbility', objectId: 'untapped-land' },
  ] };
  const target = { id: 'dispute-target', kind: 'target', choices: [
    { id: 'first-creature', type: 'object' }, { id: 'other-creature', type: 'object' },
  ] };
  const f = await fixture(t, { first: amount, initial: { stack: [
    { id: 'dispute', name: 'Academic Dispute', controllerId: 'rival', types: ['INSTANT'], rules: ['Learn.'] }
  ] }, onResponse: ({ decisionId }, update) => {
    if (decisionId === amount.id) update({ decision: paymentPanel });
    else if (decisionId === paymentPanel.id) update({ decision: firstPayment, stack: [] });
    else update({ decision: decisionId === firstPayment.id ? target : readyToPass('next') });
  } });
  const inventory = await f.listTools();
  const actionsSchema = inventory.tools.find(tool => tool.name === 'play_line').inputSchema.properties.actions;
  const chooseSchema = actionsSchema.items.anyOf.find(action => action.properties.kind.const === 'choose');
  assert.equal(chooseSchema.additionalProperties, false);
  assert.ok(chooseSchema.properties.value);
  assert.equal(chooseSchema.properties.x, undefined);
  const badField = await f.rawCall('play_line', { ...f.request, actions: [
    { kind: 'choose', decisionId: amount.id, choiceId: amount.choices[0].id, x: 2 },
  ] });
  assert.equal(badField.structuredContent?.code, 'invalid_line_arguments');
  assert.deepEqual(badField.structuredContent.issues[0].path, ['actions', 0, 'x']);
  assert.equal(badField.structuredContent.nextAction.appliedDecisions, 0);
  assert.ok(badField.structuredContent.nextAction.requires.includes('actions[0].value'));
  const invalid = await f.call('play_line', { ...f.request, expectedStackIds: ['dispute'], actions: [...f.request.actions, { kind: 'pass_priority' }], view: 'compact' });
  assert.equal(invalid.result.code, 'reevaluation_required');
  const x = invalid.structured.nextAction;
  assert.equal(x.kind, 'answer_prompt');
  assert.equal(x.appliedDecisions, 0);
  assert.equal(x.cursor, invalid.result.state.cursor);
  assert.equal(x.decisionId, amount.id);
  assert.deepEqual(x.arguments.actions, [{ kind: 'choose', decisionId: amount.id }]);
  assert.deepEqual(x.requires, ['commandId', 'actions[0].choiceId', 'actions[0].value']);
  assert.deepEqual(f.applied, []);

  const example = (await readFile(new URL('../guides/core.md', import.meta.url), 'utf8'))
    .match(/\*\*Choose X[^\n]*\n[\s\S]*?```json\n([^\x60]+)\n```/);
  assert.ok(example, 'the startup guide provides a callable numeric example');
  const xArgs = JSON.parse(example[1]);
  Object.assign(xArgs, { gameId, cursor: x.cursor });
  Object.assign(xArgs.actions[0], { decisionId: x.decisionId, choiceId: amount.choices[0].id });
  const paidX = (await f.call(x.tool, xArgs)).result;
  assert.equal(paidX.appliedDecisions, 1);
  assert.deepEqual(f.applied.map(a => [a.choiceId, a.value]), [['march-x-answer', 2]]);

  // The tournament recovery occurred on the later payMana panel, not on the numeric X choice.
  const confirmed = (await f.call('play_line', { ...f.request, cursor: paidX.cursor, commandId: 'overplanned-payment',
    expectedStackIds: ['dispute'], actions: [
      { kind: 'choose', decisionId: paymentPanel.id, choiceId: 'confirm-cost' }, { kind: 'pass_priority' },
    ] })).result;
  assert.equal(confirmed.code, 'reevaluation_required');
  assert.equal(confirmed.appliedDecisions, 0);
  assert.deepEqual(confirmed.nextAction.requires, ['commandId', 'actions[0].choiceId']);
  const paymentArgs = confirmed.nextAction.arguments;
  assert.deepEqual(paymentArgs.actions, [{ kind: 'choose', decisionId: paymentPanel.id }]);
  paymentArgs.actions[0].choiceId = 'confirm-cost';
  const fresh = (await f.call('play_line', { ...paymentArgs, commandId: 'confirm-payment-only' })).result;
  assert.equal(fresh.appliedDecisions, 1);
  const paid = { ...f.request, commandId: 'pay-at-source', cursor: fresh.cursor, actions: [
    { kind: 'choose', decisionId: firstPayment.id, choiceId: 'tap-land' },
    { kind: 'choose', guard: { kind: 'question', instruction: 'Pay another cost?' }, select: { answer: false } }
  ], view: 'compact' };
  const partial = (await f.call('play_line', paid)).result;
  assert.equal(partial.status, 'interrupted');
  assert.equal(partial.nextAction.appliedDecisions, 1);
  assert.equal(partial.nextAction.decisionId, target.id);
  assert.deepEqual(partial.nextAction.arguments.actions, [{ kind: 'choose', decisionId: target.id }]);
  assert.equal((await f.call('play_line', paid)).result.sequenceId, partial.sequenceId);
  const resume = partial.nextAction.arguments;
  resume.actions[0].choiceId = 'other-creature';
  await f.call(partial.nextAction.tool, { ...resume, commandId: 'resume-from-target' });
  assert.deepEqual(f.applied.map(a => a.choiceId), ['march-x-answer', 'confirm-cost', 'tap-land', 'other-creature']);
});

test('[PM-LINE-RECOVERY] a competing or malformed plan recovers the owning command even from a stale cursor', async t => {
  const sent = Promise.withResolvers();
  const f = await fixture(t, { onResponse: (_, update) => {
    update({ priority: 'opponent', decision: null }); sent.resolve();
  } });
  const first = (await f.call('play_line', { ...f.request, waitMs: 0 })).result;
  await sent.promise;
  const wait = { gameId, commandId: f.request.commandId, view: 'compact' };
  assert.equal(first.nextAction.kind, 'wait_for_command');
  assert.deepEqual(first.nextAction.arguments, wait);
  for (const actions of [f.request.actions, [{ kind: 'choose' }]]) {
    const rejected = (await f.call('play_line', { ...f.request, commandId: 'competing', actions })).result;
    assert.deepEqual(rejected.nextAction.arguments, wait);
    assert.equal(rejected.nextAction.appliedDecisions, 0);
  }
  f.update({ priority: 'self', decision: choice('second') });
  const recovered = (await f.call(first.nextAction.tool, wait)).result;
  assert.equal(recovered.nextAction.decisionId, 'second');
  assert.equal(recovered.appliedDecisions, 1);
  assert.equal(f.applied.length, 1);
});

test('[PM-LINE-RECOVERY] no assigned player or authorized game returns no foreign state, decisions or cursor', async t => {
  const canonical = await fixture(t, { actor: { playerSelectionEnabled: true, connectionId: 'own-connection' } });
  const denied = (await canonical.call('play_line', { ...canonical.request, gameId: otherGame })).result;
  assert.equal(denied.code, 'player_required');
  assert.deepEqual(denied.nextAction, { kind: 'select_player', appliedDecisions: 0, tool: 'list_players', arguments: {} });
  assert.equal(denied.state, undefined);
  const playerId = '00000000-0000-4000-8000-000000000005';
  const unassigned = await fixture(t, { actor: { playerId, connectionId: 'own-connection', ownsReservation: true } });
  const closed = (await unassigned.call('play_line', { ...unassigned.request, gameId: otherGame, playerId })).result;
  assert.equal(closed.code, 'player_table_required');
  assert.deepEqual(closed.nextAction, { kind: 'inspect_reservation', appliedDecisions: 0,
    tool: 'get_player_reservation', arguments: { playerId } });
  const legacy = await fixture(t);
  const wrong = (await legacy.call('play_line', { ...legacy.request, gameId: otherGame })).result;
  assert.equal(wrong.code, 'forbidden_game');
  assert.deepEqual(wrong.nextAction, { kind: 'game_unavailable', appliedDecisions: 0 });
  assert.equal(wrong.state, undefined);
  assert.equal(canonical.applied.length + unassigned.applied.length + legacy.applied.length, 0);
});

test('[PM-LINE-RECOVERY] acknowledgement loss and terminal states cannot invite another submission', async t => {
  const f = await fixture(t, { onResponse: () => { throw Error('fixture lost acknowledgement'); } });
  const result = (await f.call('play_line', f.request)).result;
  assert.equal(result.nextAction.kind, 'resync');
  assert.equal(result.nextAction.tool, 'resync_game');
  assert.equal(result.nextAction.decisionId, undefined);
  const malformed = (await f.call('play_line', { ...f.request, actions: [{ kind: 'choose' }] })).result;
  assert.equal(malformed.nextAction.tool, 'resync_game');
  assert.equal(f.applied.length, 1);
  f.update({ status: 'match_over', decision: null });
  const end = (await f.call('wait_for_decision', { gameId, commandId: f.request.commandId })).result;
  assert.equal(end.nextAction.kind, 'match_finished');
  assert.equal(end.nextAction.tool, undefined);
  assert.equal(end.nextAction.decisionId, undefined);
});

test('[PM-LINE-RECOVERY] a stopped plan with no prompt waits for the seat; a disconnected projection refreshes', async t => {
  const f = await fixture(t);
  for (const [status, kind, tool] of [['active','wait_for_decision','wait_for_decision'], ['disconnected','refresh_state','get_game_state']]) {
    f.update({ status, decision: null, priority: 'opponent' });
    const result = (await f.call('play_line', f.request)).result;
    assert.equal(result.nextAction.kind, kind);
    assert.equal(result.nextAction.tool, tool);
    assert.equal(result.nextAction.decisionId, undefined);
    assert.equal(result.nextAction.cursor, status === 'active' ? result.state.cursor : undefined);
  }
  assert.equal(f.applied.length, 0);
});


test('[PM-LINE-RECOVERY] receipt assembly failure after dispatch recovers only the original command', async t => {
  let fail = true;
  const f = await fixture(t, { actor: { scopes: ['play', 'chat'] },
    onResponse: (_, update) => update({ decision: choice('next') }),
    chatCursor: () => {
      if (fail) {
        fail = false;
        throw Error('fixture response unavailable after engine acceptance');
      }
      return null;
    },
  });
  const lost = await f.call('play_line', f.request);
  assert.equal(lost.result.code, 'operation_failed');
  assert.deepEqual(lost.result.nextAction, { kind: 'recover_receipt', appliedDecisions: null,
    tool: 'wait_for_decision', arguments: { gameId, commandId: f.request.commandId, view: 'compact' } });
  const recovered = await f.call(lost.result.nextAction.tool, lost.result.nextAction.arguments);
  assert.equal(recovered.result.status, 'completed');
  assert.equal(recovered.result.appliedDecisions, 1);
  assert.equal(f.applied.length, 1);
});
