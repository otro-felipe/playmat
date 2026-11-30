import { describe, expect, test, vi } from 'vitest';
import { AnalysisRequestError, analysisClient, analysisEntryPath, analysisRoutes } from './analysisApi';

const json = (value: unknown, status = 200) => Promise.resolve(new Response(value === undefined ? null : JSON.stringify(value), { status }));

function recorder(response: () => Promise<Response> = () => json({ ok: true })) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return response();
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

describe('analysis API adapters (SPEC 3.3)', () => {
  test('reads the analyses of a match, an analysis and its game and fork frames', async () => {
    const { calls, fetcher } = recorder(() => json({ total: 0, events: [] }));
    await analysisClient.matchAnalyses('m 1', undefined, fetcher);
    await analysisClient.analysis('an/1', undefined, fetcher);
    await analysisClient.frames('an-1', { kind: 'game', id: 'g1' }, 40, 40, undefined, fetcher);
    await analysisClient.frames('an-1', { kind: 'fork', id: 'f1' }, 0, 40, undefined, fetcher);
    expect(calls.map(({ url }) => url)).toEqual([
      '/api/playtesting/matches/m%201/analyses',
      '/api/playtesting/analyses/an%2F1',
      '/api/playtesting/analyses/an-1/games/g1/frames?start=40&count=40',
      '/api/playtesting/analyses/an-1/forks/f1/frames?start=0&count=40',
    ]);
    expect(calls[0].init?.credentials).toBe('same-origin');
  });

  test('staff marks an analysis featured and deletes it', async () => {
    const { calls, fetcher } = recorder(() => json(undefined, 204));
    await analysisClient.setFeatured('an-1', true, fetcher);
    await analysisClient.remove('an-1', fetcher);
    expect(calls[0]).toMatchObject({ url: '/api/playtesting/analyses/an-1/featured', init: { method: 'POST', body: '{"featured":true}' } });
    expect(calls[1]).toMatchObject({ url: '/api/playtesting/analyses/an-1', init: { method: 'DELETE' } });
  });

  test('Explorar starts at a game or a fork cursor, polls a seat, sends its rpc and ends the session', async () => {
    const { calls, fetcher } = recorder(() => json({ sessionId: 's1', gameId: 'sandbox', seats: [] }));
    await analysisClient.startExplore({ gameId: 'g1', forkId: undefined, cursor: 12, analysisId: 'an-1' }, fetcher);
    await analysisClient.startExplore({ gameId: 'g1', forkId: 'f1', cursor: 3 }, fetcher);
    await analysisClient.exploreEvents('s1', 'alice', null, 25000, undefined, fetcher);
    await analysisClient.exploreEvents('s1', 'alice', 7, 0, undefined, fetcher);
    await analysisClient.exploreRpc('s1', 'alice', 'sendPlayerBoolean', ['g', '', true], fetcher);
    await analysisClient.endExplore('s1', fetcher, true);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ gameId: 'g1', cursor: 12, analysisId: 'an-1' });
    // a fork start never sends the game too: the contract asks for one or the other
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ forkId: 'f1', cursor: 3 });
    expect(calls[2].url).toBe('/api/playtesting/explore/s1/seats/alice/events?waitMs=25000');
    expect(calls[3].url).toBe('/api/playtesting/explore/s1/seats/alice/events?waitMs=0&after=7');
    expect(calls[4]).toMatchObject({ url: '/api/playtesting/explore/s1/seats/alice/rpc', init: { method: 'POST' } });
    expect(JSON.parse(String(calls[4].init?.body))).toEqual({ method: 'sendPlayerBoolean', params: ['g', '', true] });
    expect(calls[5]).toMatchObject({ url: '/api/playtesting/explore/s1', init: { method: 'DELETE', keepalive: true } });
  });

  test('errors carry the status, the server message and its code', async () => {
    const { fetcher } = recorder(() => json({ error: 'Forks of this game are unavailable', code: 'fork_unavailable_legacy' }, 409));
    const failure = await analysisClient.startExplore({ gameId: 'g1', cursor: 1 }, fetcher).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AnalysisRequestError);
    expect(failure).toMatchObject({ status: 409, message: 'Forks of this game are unavailable', code: 'fork_unavailable_legacy' });
  });

  test('routes: the Análisis button goes straight to a lone featured analysis, else to the list', () => {
    expect(analysisEntryPath('m1', 1, 'an-1')).toBe('/analyses/an-1');
    expect(analysisEntryPath('m1', 1, null)).toBe('/matches/m1/analyses');
    expect(analysisEntryPath('m1', 3, 'an-1')).toBe('/matches/m1/analyses');
    expect(analysisRoutes.game('an-1', 'g1', { cursor: 4, fork: 'f1' })).toBe('/analyses/an-1/games/g1?fork=f1&cursor=4');
    expect(analysisRoutes.explore({ forkId: 'f1', gameId: 'g1', cursor: 0, analysisId: 'an-1' })).toBe('/explore?forkId=f1&cursor=0&analysisId=an-1');
  });
});
