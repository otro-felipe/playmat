import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpServer } from '../src/server.mjs';
import { createProductClient } from '../src/product.mjs';
import { analysisToolNames } from '../src/admin-analysis.mjs';

const MATCH = '33333333-3333-4333-8333-333333333333';
const ANALYSIS = '44444444-4444-4444-8444-444444444444';
const GAME = '55555555-5555-4555-8555-555555555555';
const FORK = '66666666-6666-4666-8666-666666666666';
const TABLE = '77777777-7777-4777-8777-777777777777';
const TOKEN = 'a'.repeat(43);

const ACTORS = new Map([
  ['staff', { accountId: 'staff-account', username: 'staff', engineName: 'mcp_staff', accountAgent: true, connectionId: 'c1', agent: true,
    scopes: ['play', 'history', 'analyses:manage'] }],
  ['player', { accountId: 'player-account', username: 'pilot', engineName: 'mcp_pilot', accountAgent: true, connectionId: 'c2', agent: true, scopes: ['play'] }],
]);

class EngineFixture {
  joined = [];
  snapshot() { return { status: 'lobby', cursor: 0, decision: null }; }
  subscribe() { return () => {}; }
  async open() {}
  async joinAnalysisFork(grant) {
    this.joined.push(grant);
    return { forkId: grant.forkId, tableId: grant.tableId, seatKey: grant.forkSeat, state: 'seated' };
  }
}

async function start(t) {
  const calls = [];
  const engines = new Map();
  const server = createMcpServer({
    authorize: async token => ACTORS.get(token) ?? null,
    createEngine: actor => {
      const engine = new EngineFixture();
      engines.set(actor.engineName, engine);
      return engine;
    },
    product: async (token, operation, args) => {
      calls.push({ token, operation, args });
      if (operation === 'join_analysis_fork') return { forkId: FORK, tableId: TABLE, password: 'p'.repeat(24), forkSeat: 'ana', segment: 1 };
      return { ok: true, operation };
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = new URL('/mcp', `http://127.0.0.1:${server.address().port}`);
  async function connect(token) {
    const client = new Client({ name: 'analysis-fixture', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    return client;
  }
  return { calls, engines, connect };
}

const parse = reply => ({ error: reply.isError ?? false, value: JSON.parse(reply.content[0].text) });

test('staff analysis tools are listed with analyses:manage and refused without it', async t => {
  const { calls, connect } = await start(t);
  const staff = await connect('staff');
  const player = await connect('player');
  const { tools } = await staff.listTools();
  for (const name of analysisToolNames) {
    const tool = tools.find(item => item.name === name);
    assert.ok(tool, name + ' is listed');
    assert.deepEqual(tool._meta.securitySchemes, [{ type: 'oauth2', scopes: ['analyses:manage'] }]);
    assert.ok(!Object.hasOwn(tool.inputSchema.properties, 'playerId'), name + ' is an account operation');
  }
  const join = tools.find(item => item.name === 'join_analysis_fork');
  assert.deepEqual(join._meta.securitySchemes, [{ type: 'oauth2', scopes: ['play'] }]);
  assert.equal(tools.find(item => item.name === 'get_analysis').annotations.readOnlyHint, true);

  const refused = parse(await player.callTool({ name: 'create_analysis', arguments: { matchId: MATCH, title: 'Final', model: 'claude-opus-5-5' } }));
  assert.equal(refused.error, true);
  assert.equal(refused.value.code, 'forbidden');
  assert.match(refused.value.message, /analyses:manage/);
  assert.equal(calls.length, 0);

  const created = parse(await staff.callTool({ name: 'create_analysis', arguments: { matchId: MATCH, title: 'Final', model: 'claude-opus-5-5' } }));
  assert.equal(created.error, false);
  assert.deepEqual(calls.at(-1), { token: 'staff', operation: 'create_analysis', args: { matchId: MATCH, title: 'Final', model: 'claude-opus-5-5' } });
  const strict = await staff.callTool({ name: 'get_analysis', arguments: { analysisId: ANALYSIS, playerId: MATCH } });
  assert.equal(strict.isError, true, 'staff operations never act as a player');

  const entry = { cursor: 12, seatId: 'ana', confidence: 'high', assessment: 'sound', rationale: 'r', benefit: 'b', risk: 'k', trivial: false };
  assert.equal(parse(await staff.callTool({ name: 'save_analysis_entries', arguments: { analysisId: ANALYSIS, gameId: GAME, archiveRevision: 'f'.repeat(64), entries: [entry] } })).error, false);
  assert.deepEqual(calls.at(-1).args.entries, [entry]);
  const tooMany = await staff.callTool({ name: 'save_analysis_entries', arguments: { analysisId: ANALYSIS, gameId: GAME, archiveRevision: 'x', entries: Array(25).fill(entry) } });
  assert.equal(tooMany.isError, true);
  const fork = parse(await staff.callTool({ name: 'create_analysis_fork', arguments: { analysisId: ANALYSIS, source: { gameId: GAME }, cursor: 40,
    title: 'Race', hypothesis: 'Attacking wins', seats: [{ seatKey: 'ana' }, { seatKey: 'bo', pilot: 'human', account: 'felipe' }] } }));
  assert.equal(fork.error, false);
  assert.deepEqual(calls.at(-1).args.seats, [{ seatKey: 'ana', pilot: 'agent' }, { seatKey: 'bo', pilot: 'human', account: 'felipe' }]);
});

test('a fresh pilot joins a fork seat through its token and the staff prompt is staff only', async t => {
  const { calls, engines, connect } = await start(t);
  const pilot = await connect('player');
  const joined = parse(await pilot.callTool({ name: 'join_analysis_fork', arguments: { joinToken: TOKEN, model: 'gpt-6.2-sol' } }));
  assert.equal(joined.error, false);
  assert.deepEqual(joined.value, { forkId: FORK, tableId: TABLE, seatKey: 'ana', state: 'seated' });
  assert.deepEqual(calls.at(-1), { token: 'player', operation: 'join_analysis_fork', args: { joinToken: TOKEN, model: 'gpt-6.2-sol' } });
  assert.equal(engines.get('mcp_pilot').joined[0].password, 'p'.repeat(24));
  const { prompts } = await pilot.listPrompts().catch(() => ({ prompts: [] }));
  assert.ok(!prompts.some(prompt => prompt.name === 'analyze_playmat_series'));
  const staff = await connect('staff');
  const prompt = await staff.getPrompt({ name: 'analyze_playmat_series', arguments: { matchId: MATCH } });
  assert.match(prompt.messages[0].content.text, /mark_trivial_entries[\s\S]*create_analysis_fork[\s\S]*decider's knowledge/);
});

test('the product client maps every analysis operation to the product HTTP contract', async t => {
  const seen = [];
  const product = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : undefined });
    if (req.url.endsWith('/forks')) {
      res.writeHead(409, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Games with a computer seat cannot be forked', code: 'fork_unsupported_ai_seat' }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url.includes('analysis-forks/') ? { invitations: [{ seatKey: 'bo', kind: 'human', inviteUrl: '/join/' + TABLE }] } : {}));
  });
  product.listen(0, '127.0.0.1');
  await once(product, 'listening');
  t.after(() => product.close());
  const client = createProductClient(`http://127.0.0.1:${product.address().port}`, 'https://thoughtseize.example');
  const run = (name, args) => client.operation('token', name, args);
  await run('list_analyses', { matchId: MATCH });
  await run('get_analysis', { analysisId: ANALYSIS });
  await run('delete_analysis', { analysisId: ANALYSIS });
  await run('set_featured_analysis', { analysisId: ANALYSIS, featured: true });
  await run('read_analysis_evidence', { gameId: GAME, purpose: 'analysis', scope: 'seat', seatId: 'ana', turn: 3 });
  await run('mark_trivial_entries', { analysisId: ANALYSIS, gameId: GAME, fromCursor: 1, toCursor: 9 });
  await run('save_analysis_game', { analysisId: ANALYSIS, gameId: GAME, summary: 'S' });
  await run('save_analysis_overview', { analysisId: ANALYSIS, overview: { summary: 'O' } });
  const fork = await run('get_analysis_fork', { forkId: FORK });
  await run('stop_analysis_fork', { forkId: FORK });
  await run('resume_analysis_fork', { forkId: FORK });
  await run('save_fork_conclusion', { forkId: FORK, conclusion: 'C' });
  await run('join_analysis_fork', { joinToken: TOKEN });
  await assert.rejects(() => run('create_analysis_fork', { analysisId: ANALYSIS, source: { gameId: GAME }, cursor: 3, title: 'T', hypothesis: 'H', seats: [] }),
    error => error.code === 'fork_unsupported_ai_seat');
  const root = '/api/playtesting';
  assert.deepEqual(seen.map(({ method, url }) => method + ' ' + url), [
    `GET ${root}/matches/${MATCH}/analyses`, `GET ${root}/analyses/${ANALYSIS}`, `DELETE ${root}/analyses/${ANALYSIS}`,
    `POST ${root}/analyses/${ANALYSIS}/featured`, `GET ${root}/analysis-evidence?gameId=${GAME}&purpose=analysis&scope=seat&seatId=ana&turn=3`,
    `POST ${root}/analyses/${ANALYSIS}/games/${GAME}/trivial`, `PUT ${root}/analyses/${ANALYSIS}/games/${GAME}`,
    `PUT ${root}/analyses/${ANALYSIS}/overview`, `GET ${root}/analysis-forks/${FORK}`, `POST ${root}/analysis-forks/${FORK}/stop`,
    `POST ${root}/analysis-forks/${FORK}/resume`, `POST ${root}/analysis-forks/${FORK}/conclusion`, `POST ${root}/analysis-forks/join`,
    `POST ${root}/analyses/${ANALYSIS}/forks`,
  ]);
  assert.deepEqual(seen[5].body, { fromCursor: 1, toCursor: 9 });
  assert.equal(fork.invitations[0].inviteUrl, 'https://thoughtseize.example/join/' + TABLE);
});
