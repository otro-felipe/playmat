import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { downloadBotReplays } from '../scripts/download-bot-replays.mjs';

const tournament = '33333333-3333-4333-8333-333333333333';
const game = '66666666-6666-4666-8666-666666666666-g1';
const secondGame = '66666666-6666-4666-8666-666666666666-g2';
const decisions = [{ id: 1, rule_id: 'keep-two-lands' }];
const spellManaPayments = [{ id: 1, seat: 0, status: 'canceled', turn: 2, step: 'PRECOMBAT_MAIN',
  card: 'Lightning Helix', mana_cost: '{W}{R}' }];
const raw = Buffer.from(JSON.stringify({ events: [{ cursor: 0 }], decisions, spellManaPayments }));

async function fixture(t, { codec = 'zstd', sha256, cursorMode, rawBytes = raw.length, round = 1 } = {}) {
  const packed = codec === 'gzip' ? gzipSync(raw) : zstdCompressSync(raw);
  sha256 ??= createHash('sha256').update(packed).digest('hex');
  const base = '/api/playtesting/bot-tournaments/' + tournament;
  const pagePath = codec === 'gzip' ? base + '/games/' + game + '/pages/0' : '/files/game-page';
  let reads = 0;
  const cursors = [];
  const downloadPaths = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === pagePath + '/download') {
      downloadPaths.push(url.pathname);
      if (codec === 'gzip') {
        reads++;
        return res.writeHead(200, { 'Content-Type': 'application/gzip' }).end(packed);
      }
      return res.writeHead(302, { Location: pagePath }).end();
    }
    if (url.pathname === pagePath) {
      reads++;
      return res.end(packed);
    }
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/rounds/' + round + '/games')) {
      const after = url.searchParams.get('after');
      cursors.push(after);
      const result = after ? { games: [{ id: secondGame, status: 'running' }], nextCursor: null }
        : { games: [{ id: game, status: 'finished' }], nextCursor: '1.1' };
      return res.end(JSON.stringify({ ...result, ...(cursorMode && { cursorMode }) }));
    }
    if (url.pathname.endsWith('/games/' + game)) return res.end(JSON.stringify({
      id: game, status: 'finished', artifact: { pageCount: 1, encoding: codec },
      ...(codec === 'gzip' && { source: 'local', replayAvailable: true }),
      pages: [{ pageNumber: 0, artifact: {
        bytes: packed.length, rawBytes, encoding: codec, sha256, url: pagePath, downloadUrl: pagePath + '/download',
      } }],
    }));
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const out = await mkdtemp(join(tmpdir(), 'bot-replays-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  return { out, site: 'http://127.0.0.1:' + server.address().port, reads: () => reads, cursors, downloadPaths, pagePath, packed };
}

test('[BTM-AC-003] follows the round cursor, decodes decisions and reuses a verified page', async t => {
  const { out, site, reads, cursors } = await fixture(t);
  assert.deepEqual(await downloadBotReplays({ site, tournament, round: 1, out, decisionsOnly: true }), { games: 1, pending: 1 });
  assert.deepEqual(cursors, [null, '1.1']);
  assert.deepEqual(JSON.parse(await readFile(join(out, game, 'page-00000.decisions.json'))), decisions);
  assert.deepEqual(JSON.parse(await readFile(join(out, game, 'page-00000.spell-mana-payments.json'))), spellManaPayments);
  assert.deepEqual(await downloadBotReplays({ site, tournament, game, out }), { games: 1, pending: 0 });
  assert.equal(reads(), 1);
  assert.deepEqual(await readFile(join(out, game, 'page-00000.json')), raw);
});

test('[BTM-AC-003] refuses altered objects before putting decoded data on disk', async t => {
  const { out, site } = await fixture(t, { sha256: '0'.repeat(64) });
  await assert.rejects(() => downloadBotReplays({ site, tournament, game, out }), /SHA-256/);
  await assert.rejects(() => readFile(join(out, game, 'page-00000.json')), { code: 'ENOENT' });
});

test('[BTM-AC-003] scans from the first live page when resuming a saved cursor', async t => {
  const { out, site, reads, cursors } = await fixture(t, { cursorMode: 'live' });
  assert.deepEqual(await downloadBotReplays({ site, tournament, round: 1, after: '1.1', out, decisionsOnly: true }),
    { games: 1, pending: 1, cursorMode: 'live' });
  assert.deepEqual(cursors, ['1.1', null, '1.1']);
  assert.equal(reads(), 1);
});

test('[BTM-AC-003] downloads imported gzip pages through the product proxy and reuses the verified bytes', async t => {
  const { out, site, reads, downloadPaths, pagePath, packed } = await fixture(t, { codec: 'gzip', round: 6 });
  assert.deepEqual(await downloadBotReplays({ site, tournament, round: 6, out, decisionsOnly: true }), { games: 1, pending: 1 });
  assert.deepEqual(downloadPaths, [pagePath + '/download']);
  assert.deepEqual(await readFile(join(out, game, 'page-00000.json.gz')), packed);
  assert.deepEqual(JSON.parse(await readFile(join(out, game, 'page-00000.decisions.json'))), decisions);
  assert.deepEqual(JSON.parse(await readFile(join(out, game, 'page-00000.spell-mana-payments.json'))), spellManaPayments);
  assert.deepEqual(await downloadBotReplays({ site, tournament, game, out }), { games: 1, pending: 0 });
  assert.equal(reads(), 1);
  assert.deepEqual(await readFile(join(out, game, 'page-00000.json')), raw);
});

test('[BTM-AC-003] checks gzip page checksum and rejects a decompressed size outside its manifest', async t => {
  const checksum = await fixture(t, { codec: 'gzip', sha256: '0'.repeat(64) });
  await assert.rejects(() => downloadBotReplays({ ...checksum, tournament, game }), /SHA-256/);
  await assert.rejects(() => readFile(join(checksum.out, game, 'page-00000.json.gz')), { code: 'ENOENT' });
  const bounds = await fixture(t, { codec: 'gzip', rawBytes: raw.length - 1 });
  await assert.rejects(() => downloadBotReplays({ ...bounds, tournament, game }), /Output length|larger than|wrong length/i);
  await assert.rejects(() => readFile(join(bounds.out, game, 'page-00000.json')), { code: 'ENOENT' });
});
