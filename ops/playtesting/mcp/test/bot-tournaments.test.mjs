import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpServer } from '../src/server.mjs';
import { createProductClient } from '../src/product.mjs';

const tournamentId = '33333333-3333-4333-8333-333333333333';
const botId = '44444444-4444-4444-8444-444444444444';
const versionId = '55555555-5555-4555-8555-555555555555';
const gameId = '66666666-6666-4666-8666-666666666666-g1';
const version = {
  botId,
  deck: { main: [{ name: 'Mountain', count: 60 }], sideboard: [] },
  ruleset: { id: 'red', version: 'v1', archetype: 'burn', rules: [] },
};

async function fixture(t) {
  const calls = [];
  const baseActor = { accountId: 'fixture-account', engineName: 'mcp_fixture', connectionId: 'test-connection', accountAgent: true };
  const product = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    calls.push({ method: req.method, url: req.url, body });
    res.setHeader('Content-Type', 'application/json');
    if (body?.ruleset?.version === 'invalid') {
      res.writeHead(400).end(JSON.stringify({ code: 'invalid_ruleset', error: 'Rule mulligan has an unknown condition.' }));
      return;
    }
    if (req.url.endsWith('/games/' + gameId + '/reproduction')) {
      res.end(JSON.stringify({ version: 1, gameId, engineRevision: 'frozen-engine', request: { seed: '-9223372036854775808' } }));
      return;
    }
    if (req.url.endsWith('/games/' + gameId.replace(/-g1$/, '-g2') + '/reproduction')) {
      res.writeHead(409).end(JSON.stringify({ error: 'The round must finish before reproduction inputs are available' }));
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/bot-tournaments')) {
      res.end(JSON.stringify({ id: tournamentId, status: 'draft', roundNumber: 0 }));
    } else if (req.method === 'GET' && req.url.endsWith('/games/' + gameId)) {
      const page = req.url + '/pages/0';
      res.end(JSON.stringify({ id: gameId, pages: [{ pageNumber: 0, artifact: {
        url: page + '?sha256=abc', downloadUrl: page + '/download?sha256=abc',
      } }] }));
    } else {
      res.end(JSON.stringify({ results: [] }));
    }
  });
  product.listen(0, '127.0.0.1');
  await once(product, 'listening');
  t.after(() => { product.closeAllConnections(); product.close(); });
  const api = createProductClient('http://127.0.0.1:' + product.address().port, 'https://example.test');
  const scopes = {
    organizer: ['catalog', 'library', 'tournaments:manage'],
    botOwner: ['catalog', 'library'],
    viewer: ['catalog'],
    profile: ['catalog', 'library', 'tournaments:manage'],
  };
  const mcp = createMcpServer({
    authorize: async token => scopes[token] && { ...baseActor, scopes: scopes[token], ...(token === 'profile' && { playerId: botId }) },
    createEngine: () => { assert.fail('Tournament MCP must not connect to a game seat'); },
    product: api.operation,
  });
  mcp.listen(0, '127.0.0.1');
  await once(mcp, 'listening');
  t.after(() => { mcp.closeAllConnections(); mcp.close(); });
  return { calls, connect: async token => {
    const client = new Client({ name: 'bot-tournament-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + mcp.address().port + '/mcp'),
      { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
    t.after(() => client.close());
    return client;
  } };
}

async function call(client, name, args = {}) {
  const response = await client.callTool({ name, arguments: args });
  return { error: response.isError ?? false, data: JSON.parse(response.content[0].text) };
}

test('[BTM-AC-001] tools advertise account grants and refuse profile and read-only writes', async t => {
  const { connect, calls } = await fixture(t);
  const admin = await connect('organizer');
  const { tools } = await admin.listTools();
  for (const [name, scope] of [['publish_ruleset_bot_version', 'library'], ['create_bot_tournament', 'tournaments:manage']]) {
    const tool = tools.find(value => value.name === name);
    assert.ok(tool, name);
    assert.deepEqual(tool._meta.securitySchemes, [{ type: 'oauth2', scopes: [scope] }]);
    assert.ok(!Object.hasOwn(tool.inputSchema.properties, 'playerId'));
  }
  for (const token of ['viewer', 'profile']) {
    const actor = await connect(token);
    assert.equal((await call(actor, 'publish_ruleset_bot_version', version)).data.code, 'forbidden');
  }
  assert.equal(calls.length, 0);
});

test('[BTM-AC-002] draft, publication and enrollment forward separately with validation feedback', async t => {
  const { connect, calls } = await fixture(t);
  const admin = await connect('organizer');
  const owner = await connect('botOwner');
  const draft = await call(admin, 'create_bot_tournament', { name: 'Pilot' });
  assert.equal(draft.data.status, 'draft');
  assert.equal(draft.data.publicUrl, 'https://example.test/tournaments/bots/' + tournamentId);
  const pub = await call(owner, 'publish_ruleset_bot_version', version);
  assert.equal(pub.error, false);
  const bad = await call(owner, 'publish_ruleset_bot_version', { ...version, ruleset: { ...version.ruleset, version: 'invalid' } });
  assert.deepEqual(bad, { error: true, data: { code: 'invalid_ruleset', message: 'Rule mulligan has an unknown condition.' } });
  assert.equal((await call(owner, 'enroll_ruleset_bot', { tournamentId, botId, versionId })).error, false);
  assert.deepEqual(calls.map(({ url, body }) => [url, body]), [
    ['/api/playtesting/bot-tournaments', { name: 'Pilot', capacity: 4, matchesPerPair: 25, bestOf: 3 }],
    ['/api/playtesting/ruleset-bots/' + botId + '/versions', { deck: version.deck, ruleset: version.ruleset }],
    ['/api/playtesting/ruleset-bots/' + botId + '/versions', { deck: version.deck, ruleset: { ...version.ruleset, version: 'invalid' } }],
    ['/api/playtesting/bot-tournaments/' + tournamentId + '/entries', { botId, versionId }],
  ]);
});

test('[BTM-AC-003] read-only fresh MCP gets frozen settings, cursor and a per-game manifest', async t => {
  const { connect, calls } = await fixture(t);
  const viewer = await connect('viewer');
  for (const invocation of [
    ['list_bot_tournaments', {}],
    ['get_bot_tournament_round', { tournamentId, round: 2 }],
    ['list_bot_tournament_games', { tournamentId, round: 2, after: 'previous-page', limit: 7 }],
  ]) assert.equal((await call(viewer, ...invocation)).error, false, invocation[0]);
  const manifest = await call(viewer, 'get_bot_tournament_game', { tournamentId, officialGameId: gameId });
  assert.equal(manifest.error, false);
  assert.equal(manifest.data.publicUrl, 'https://example.test/tournaments/bots/' + tournamentId + '/replay/' + gameId);
  const pageRoot = 'https://example.test/api/playtesting/bot-tournaments/' + tournamentId + '/games/' + gameId + '/pages/0';
  assert.deepEqual(manifest.data.pages[0].artifact, { url: pageRoot + '?sha256=abc', downloadUrl: pageRoot + '/download?sha256=abc' });
  assert.deepEqual(calls.map(({ url }) => url), [
    '/api/playtesting/bot-tournaments',
    '/api/playtesting/bot-tournaments/' + tournamentId + '/rounds/2',
    '/api/playtesting/bot-tournaments/' + tournamentId + '/rounds/2/games?limit=7&after=previous-page',
    '/api/playtesting/bot-tournaments/' + tournamentId + '/games/' + gameId,
  ]);
});

test('[BOT-LOCAL-AC-003] a catalog grant can read card exposure and replay indexes in round six', async t => {
  const {connect,calls} = await fixture(t);
  const viewer = await connect('viewer');
  const input = {tournamentId,round:6};
  assert.equal((await call(viewer,'get_bot_tournament_round',{...input,view:'summary'})).error,false);
  assert.equal((await call(viewer,'list_bot_tournament_games',{...input,limit:5})).error,false);
  assert.equal((await call(viewer,'get_bot_tournament_card_winrates',{
    ...input,botId,opponentBotId:versionId,limit:4,after:'sample-cursor',
  })).error,false);
  assert.equal((await call(viewer,'get_bot_tournament_card_winrates',{...input,limit:500})).error,false);
  assert.equal((await call(viewer,'get_bot_tournament_card_winrates',{...input,opponentBotId:versionId})).error,false);
  const root = '/api/playtesting/bot-tournaments/'+tournamentId+'/rounds/6';
  assert.deepEqual(calls.map(item=>item.url),[
    root+'?view=summary',root+'/games?limit=5',
    root+'/card-winrates?botId='+botId+'&exposure=opening&limit=4&opponentBotId='+versionId+'&after=sample-cursor',
    root+'/card-winrates?exposure=opening&limit=500',
    root+'/card-winrates?exposure=opening&limit=30&opponentBotId='+versionId,
  ]);
});

test('[BOT-AC-005] forwards optional frozen round summary and bot scopes to Product', async t => {
  const { connect, calls } = await fixture(t);
  const viewer = await connect('viewer');
  const input = { tournamentId, round: 2 };
  const tool = (await viewer.listTools()).tools.find(({ name }) => name === 'get_bot_tournament_round');
  assert.deepEqual(tool.inputSchema.properties.view.enum, ['full', 'summary']);
  assert.equal(tool.inputSchema.properties.botId.type, 'string');
  for (const args of [{ view: 'summary' }, { botId }, { view: 'summary', botId }]) {
    assert.equal((await call(viewer, 'get_bot_tournament_round', { ...input, ...args })).error, false);
  }
  const invalid = await viewer.callTool({ name: 'get_bot_tournament_round', arguments: { ...input, view: 'unknown' } });
  assert.equal(invalid.isError, true);
  const roundUrl = `/api/playtesting/bot-tournaments/${tournamentId}/rounds/2`;
  assert.deepEqual(calls.map(({ url }) => url), [
    roundUrl + '?view=summary',
    roundUrl + `?botId=${botId}`,
    roundUrl + `?view=summary&botId=${botId}`,
  ]);
});

test('[BTM-AC-004] retrieves closed reproduction inputs with exact seed precision and handles live rounds', async t => {
  const { connect, calls } = await fixture(t);
  const viewer = await connect('viewer');
  const liveGameId = gameId.replace(/-g1$/, '-g2');
  const accepted = await call(viewer, 'get_bot_tournament_game_reproduction', { tournamentId, officialGameId: gameId });
  assert.equal(accepted.error, false);
  assert.equal(accepted.data.request.seed, '-9223372036854775808');
  const running = await call(viewer, 'get_bot_tournament_game_reproduction', { tournamentId, officialGameId: liveGameId });
  assert.deepEqual(running, { error: true, data: {
    code: 'replay_not_ready', message: 'The round must finish before reproduction inputs are available',
  } });
  assert.deepEqual(calls.map(({ method, url }) => [method, url]), [gameId, liveGameId].map(id => [
    'GET', '/api/playtesting/bot-tournaments/' + tournamentId + '/games/' + id + '/reproduction',
  ]));
});
