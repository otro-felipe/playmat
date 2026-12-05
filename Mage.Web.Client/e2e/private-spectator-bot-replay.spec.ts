import { createHash } from 'node:crypto';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { spectatorSnapshot } from './fixtures/spectatorSnapshot';

test.skip(process.env.VITE_PRIVATE_PLAYTESTING !== 'true', 'private playtesting routes');

const endpoint = '/api/playtesting/bot-tournaments/pilot/games/g1';
const event = (cursor: number) => ({
  cursor, t: cursor * 400, kind: 'decision',
  view: { ...spectatorSnapshot.view, watchedHands: spectatorSnapshot.hands },
  decision: {
    id: cursor, actor: cursor ? 'Red' : 'Waste Not', actor_seat: cursor ? 1 : 0, title: cursor ? 'Hold the bolt' : 'Keep the hand',
    selected: cursor ? 'Lightning Bolt' : 'Keep', explanation: 'Focus on the available line', source: 'rule',
  },
});
const payload = (cursor: number, encoding: 'zstd' | 'gzip' = 'zstd') => {
  const raw = Buffer.from(JSON.stringify({ events: [event(cursor)], decisions: [] }));
  const compressed = encoding === 'gzip' ? gzipSync(raw) : zstdCompressSync(raw);
  return {
    pageNumber: cursor,
    compressed,
    artifact: {
      url: endpoint + '/pages/' + cursor, sha256: createHash('sha256').update(compressed).digest('hex'),
      bytes: compressed.length, rawBytes: raw.length, firstCursor: cursor, frameCount: 1, encoding,
    },
  };
};
const pages = [payload(0), payload(1)];
const manifest = {
  id: 'g1', roundNumber: 1, matchNumber: 1, gameNumber: 1, status: 'finished',
  bots: [{ id: 'black', name: 'Waste Not', archetype: 'Waste Not', versionId: 'w1' },
    { id: 'red', name: 'Red', archetype: 'Mono Red', versionId: 'r1' }],
  artifact: { encoding: 'zstd', pageCount: 2, frameCount: 2, decisionCount: 2, gameId: 'g1', basePolicy: 'playmat-rust-quick' },
  pages: pages.map(({ pageNumber, artifact }) => ({ pageNumber, artifact })),
};

for (const width of [1440, 390]) {
  test(`[BOT-WEB-03] seeks directly to the verified decision block at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => localStorage.setItem('playmat.settings', JSON.stringify({ locale: 'en', animations: false })));
    const downloaded: number[] = [];
    await page.route('**/api/playtesting/bot-tournaments/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === endpoint) return route.fulfill({ json: manifest });
      const block = pages.find(item => item.artifact.url === path);
      if (!block) return route.fulfill({ status: 404, json: {} });
      downloaded.push(block.pageNumber);
      return route.fulfill({ contentType: 'application/octet-stream', body: block.compressed });
    });

    await page.goto('/tournaments/bots/pilot/replay/g1?frame=1');
    await expect(page.getByRole('region', { name: 'Bot decision' })).toContainText('Hold the bolt');
    await expect(page.getByRole('region', { name: 'Bot decision' })).toContainText('Red');
    await expect(page.getByRole('slider', { name: 'Replay position' })).toHaveValue('1');
    expect([...new Set(downloaded)]).toEqual([1]);
    await expect(page.getByRole('group', { name: 'Bob’s hand' }).getByRole('button', { name: 'Lightning Bolt' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Alice’s hand, 1 card' }).getByRole('listitem', { name: 'Forest' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Playback speed' })).toHaveValue('1');
    expect(await page.locator('main').evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath('bot-replay.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Previous frame' }).click();
    await expect(page.getByRole('region', { name: 'Bot decision' })).toContainText('Keep the hand');
    expect([...new Set(downloaded)]).toEqual([1, 0]);
    await page.getByRole('combobox', { name: 'Playback speed' }).selectOption('4');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Bot decision' })).toContainText('Hold the bolt');
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  });
}

test('[BOT-WEB-04] a mismatched replay checksum reports failure without rendering a decision', async ({ page }) => {
  await page.route('**/api/playtesting/bot-tournaments/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === endpoint) return route.fulfill({ json: manifest });
    const bytes = Buffer.from(pages[0].compressed);
    bytes[bytes.length - 1] ^= 1;
    return route.fulfill({ contentType: 'application/octet-stream', body: bytes });
  });
  await page.goto('/tournaments/bots/pilot/replay/g1');
  await expect(page.getByRole('alert')).toContainText('Replay block unavailable');
  await expect(page.getByRole('region', { name: 'Bot decision' })).toHaveCount(0);
});

test('[BOT-WEB-08] a pending local replay can retry and display both hands and the uploaded decision', async ({ page }) => {
  const localPages = [payload(0, 'gzip'), payload(1, 'gzip')];
  let replayAvailable = false;
  const downloaded: number[] = [];
  await page.route('**/api/playtesting/bot-tournaments/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === endpoint) return route.fulfill({ json: {
      ...manifest, source: 'local', replayAvailable,
      artifact: replayAvailable ? { ...manifest.artifact, encoding: 'gzip' } : null,
      pages: replayAvailable ? localPages.map(({ pageNumber, artifact }) => ({ pageNumber, artifact })) : [],
    } });
    const block = localPages.find(item => item.artifact.url === path);
    if (!block) return route.fulfill({ status: 404, json: {} });
    downloaded.push(block.pageNumber);
    return route.fulfill({ contentType: 'application/gzip', body: block.compressed });
  });

  await page.goto('/tournaments/bots/pilot/replay/g1?frame=1');
  const waiting = page.getByRole('status').filter({ hasText: 'Replay awaiting upload' });
  await expect(waiting).toBeVisible();
  expect(downloaded).toEqual([]);
  replayAvailable = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('region', { name: 'Bot decision' })).toContainText('Hold the bolt');
  await expect(page.getByRole('group', { name: 'Bob’s hand' }).getByRole('button', { name: 'Lightning Bolt' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Alice’s hand, 1 card' }).getByRole('listitem', { name: 'Forest' })).toBeVisible();
  expect([...new Set(downloaded)]).toEqual([1]);
});

test('[BOT-WEB-08] gzip output exceeding the advertised length is rejected even with a valid checksum', async ({ page }) => {
  const block = payload(0, 'gzip');
  const artifact = { ...block.artifact, rawBytes: block.artifact.rawBytes - 1 };
  await page.route('**/api/playtesting/bot-tournaments/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === endpoint) return route.fulfill({ json: {
      ...manifest, replayAvailable: true, artifact: { ...manifest.artifact, encoding: 'gzip' },
      pages: [{ pageNumber: 0, artifact }],
    } });
    return route.fulfill({ contentType: 'application/gzip', body: block.compressed });
  });
  await page.goto('/tournaments/bots/pilot/replay/g1');
  await expect(page.getByRole('alert')).toContainText('Replay block unavailable');
  await expect(page.getByRole('region', { name: 'Bot decision' })).toHaveCount(0);
});

test('[BOT-WEB-06] an admin can load a ruleset file in the sealed draft and publish without release', async ({ page }) => {
  const draft = {
    id: 'pilot', name: 'Pioneer pilot', status: 'draft', capacity: 4, entryCount: 0,
    matchesPerPair: 25, bestOf: 3, entries: [], rounds: [], standings: [], viewer: { isAdmin: true, username: 'Admin' },
  };
  const version = { deck: { main: [{ name: 'Swamp', count: 60 }], sideboard: [] }, ruleset: { id: 'waste-not', version: 1, rules: [] } };
  const bot = { id: 'black', name: 'Waste Not', archetype: 'Waste Not', latestVersionId: 'black-v1', latestVersionNumber: 1 };
  const posts: { path: string; body: object }[] = [];
  await page.addInitScript(() => localStorage.setItem('playmat.settings', JSON.stringify({ locale: 'en' })));
  await page.route('**/api/playtesting/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') posts.push({ path, body: route.request().postDataJSON() });
    if (path.endsWith('/bot-tournaments/pilot')) return route.fulfill({ json: draft });
    if (path.endsWith('/ruleset-bots') && route.request().method() === 'GET') {
      return route.fulfill({ json: { bots: posts.length === 2 ? [bot] : [] } });
    }
    if (path.endsWith('/ruleset-bots') || path.endsWith('/black/versions')) return route.fulfill({ json: bot });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/tournaments/bots/pilot');
  await page.getByRole('button', { name: 'Publish bot version' }).click();
  await page.getByRole('textbox', { name: 'Bot name' }).fill(bot.name);
  await page.getByRole('textbox', { name: 'Archetype' }).fill(bot.archetype);
  await page.getByLabel('Load version from a JSON file').setInputFiles({
    name: 'waste-not.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(version)),
  });
  await expect(page.getByRole('textbox', { name: 'Deck and ruleset JSON' })).toHaveValue(JSON.stringify(version));
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('option', { name: /Waste Not.*Version 1/ })).toHaveCount(1);
  expect(posts).toEqual([
    { path: '/api/playtesting/ruleset-bots', body: { name: bot.name, archetype: bot.archetype } },
    { path: '/api/playtesting/ruleset-bots/black/versions', body: version },
  ]);
  await expect(page.getByText('Sealed draft')).toBeVisible();
});
