#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import * as zlib from 'node:zlib';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const gameIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-g(?:[1-9]|1[0-2])$/i;
const maxPackedPageBytes = 16 * 1024 * 1024;
const maxRawPageBytes = 48 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function decompressPage(packed, { encoding, rawBytes }) {
  if (encoding === 'gzip') {
    return zlib.gunzipSync(packed, { maxOutputLength: rawBytes });
  }
  if (typeof zlib.zstdDecompressSync === 'function') {
    return zlib.zstdDecompressSync(packed, { maxOutputLength: rawBytes });
  }
  const decoded = spawnSync('zstd', ['-q', '-d', '-c'], { input: packed, maxBuffer: rawBytes + 64 * 1024, timeout: 30_000 });
  if (decoded.error?.code === 'ENOENT') {
    throw new Error('Zstandard decoding requires Node.js 22.15+ LTS or the zstd command on PATH.');
  }
  if (decoded.error || decoded.status !== 0) throw new Error('Zstandard decoder rejected the replay page.');
  return decoded.stdout;
}

async function request(url) {
  for (let attempt = 0;; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (response.ok) return response;
    await response.body?.cancel();
    if (response.status !== 429 || attempt === 6) throw new Error('Replay download failed (HTTP ' + response.status + ')');
    const retrySeconds = Math.min(30, Math.max(1, Number(response.headers.get('retry-after')) || 1));
    await delay(retrySeconds * 1000);
  }
}

async function cacheFile(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, value, { flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function verifiedBytes(page, source, file) {
  const { bytes, rawBytes, sha256, encoding } = page;
  if (!['zstd', 'gzip'].includes(encoding) || !/^[0-9a-f]{64}$/.test(sha256)
    || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxPackedPageBytes
    || !Number.isSafeInteger(rawBytes) || rawBytes < 1 || rawBytes > maxRawPageBytes) {
    throw new Error('Invalid replay page metadata');
  }
  const valid = value => value.length === bytes && hash(value) === sha256;
  const cached = await readFile(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (cached && valid(cached)) return cached;
  const url = new URL(page.downloadUrl ?? page.url, source);
  if (url.origin !== source.origin) throw new Error('Invalid public replay page URL');
  let signed;
  if (page.signedDownloadUrl) {
    const direct = new URL(page.signedDownloadUrl);
    if (direct.protocol === 'https:' && !direct.username && !direct.password) signed = direct;
  }
  const response = signed ? await request(signed).catch(() => request(url)) : await request(url);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > bytes) throw new Error('Replay page is larger than its manifest');
    chunks.push(chunk);
  }
  const packed = Buffer.concat(chunks, size);
  if (!valid(packed)) throw new Error('Replay page does not match the SHA-256 in its manifest');
  await cacheFile(file, packed);
  return packed;
}

export async function downloadBotReplays({ site, tournament, round, game, after, out, decisionsOnly = false }) {
  const source = new URL(site);
  const validRound = Number.isInteger(round) && round>=1 && round<=9;
  if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password
      || !uuid.test(tournament) || (game ? !gameIdPattern.test(game) || round !== undefined || after !== undefined : !validRound))
    throw new Error('Provide a tournament ID and either one official game ID or a round from 1 to 9');
  const base = '/api/playtesting/bot-tournaments/' + tournament;
  const asJSON = async suffix => (await request(new URL(base + suffix, source))).json();
  async function downloadGame(id) {
    if (!gameIdPattern.test(id)) throw new Error('Invalid official game ID');
    const manifest = await asJSON('/games/' + id + '?includeDownloadUrls=1');
    if (manifest.status !== 'finished' || !manifest.pages?.length) return false;
    if (manifest.id !== id || manifest.pages.length !== manifest.artifact?.pageCount) throw new Error('Replay has an incomplete manifest');
    const folder = path.join(out, id);
    await mkdir(folder, { recursive: true });
    for (const [number, page] of manifest.pages.entries()) {
      if (page.pageNumber !== number) throw new Error('Replay page order does not match its manifest');
      const name = path.join(folder, 'page-' + String(number).padStart(5, '0'));
      const suffix = page.artifact.encoding === 'gzip' ? '.json.gz' : '.json.zst';
      const packed = await verifiedBytes(page.artifact, source, name + suffix);
      const raw = decompressPage(packed, page.artifact);
      if (raw.length !== page.artifact.rawBytes) throw new Error('Decoded replay page has the wrong length');
      const decoded = JSON.parse(raw);
      if (!Array.isArray(decoded.events) || !Array.isArray(decoded.decisions)
          || (decoded.spellManaPayments !== undefined && !Array.isArray(decoded.spellManaPayments))) {
        throw new Error('Invalid replay payload');
      }
      if (decisionsOnly) {
        await cacheFile(name + '.decisions.json', JSON.stringify(decoded.decisions) + '\n');
        if (decoded.spellManaPayments?.length) {
          await cacheFile(name + '.spell-mana-payments.json', JSON.stringify(decoded.spellManaPayments) + '\n');
        }
      } else {
        await cacheFile(name + '.json', raw);
      }
    }
    const storedPages = manifest.pages.map(({ pageNumber, artifact }) => {
      const { signedDownloadUrl, ...publicPage } = artifact;
      return { pageNumber, artifact: publicPage };
    });
    await cacheFile(path.join(folder, 'manifest.json'), JSON.stringify({ ...manifest, pages: storedPages }, null, 2) + '\n');
    return true;
  }

  if (game) {
    if (!await downloadGame(game)) throw new Error('This official game is still being recorded');
    return { games: 1, pending: 0 };
  }

  let games = 0;
  let pending = 0;
  let cursorMode;
  let cursor = after || null;
  let resumeRequested = cursor !== null;
  for (;;) {
    const params = new URLSearchParams({ limit: '25', ...(cursor && { after: cursor }) });
    const page = await asJSON('/rounds/' + round + '/games?' + params);
    cursorMode = page.cursorMode ?? cursorMode;
    // A lower ordinal can publish a new game after a live bookmark was saved.
    if (resumeRequested && cursorMode === 'live') {
      resumeRequested = false;
      cursor = null;
      continue;
    }
    resumeRequested = false;
    for (const item of page.games) {
      if (item.status === 'finished' && await downloadGame(item.id)) games++;
      else pending++;
    }
    if (page.nextCursor && cursor === page.nextCursor) throw new Error('The round cursor did not advance');
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return { games, pending, ...(cursorMode && { cursorMode }) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      site: { type: 'string', default: 'https://mtg.eigen.cl' },
      tournament: { type: 'string' }, round: { type: 'string' }, game: { type: 'string' }, after: { type: 'string' },
      out: { type: 'string', default: './bot-replays' }, 'decisions-only': { type: 'boolean' },
    } });
    const result = await downloadBotReplays({
      ...values, round: values.round === undefined ? undefined : Number(values.round), decisionsOnly: values['decisions-only'],
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.name === 'TypeError' ? 'The replay service could not be reached or returned invalid data' : error.message);
    process.exitCode = 1;
  }
}
