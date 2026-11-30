import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CardView, ChatMessage, GameView } from '../../protocol/generated/views';
import type { KnownCards } from '../spectator/SeatKnowledge';
import type { ReviewCategory } from '../replay/reviewData';

/** Typed client for the admin analyses HTTP API (docs/admin-analysis/SPEC.md 3.3). */
export const ANALYSIS_API = '/api/playtesting';

export const assessments = ['exceptional', 'optimal', 'sound', 'acceptable', 'small_loss', 'decisive_loss', 'equivalent', 'insufficient', 'trivial'] as const;
export type Assessment = typeof assessments[number];

export interface AnalysisAuthor { username: string }

export interface AnalysisCoverage { gameId: string; gameNumber: number; entries: number; complete: boolean }

export interface AnalysisCard {
  id: string;
  title: string;
  author: AnalysisAuthor;
  model: string;
  featured: boolean;
  createdAt: string | number;
  updatedAt: string | number;
  revision: number;
  coverage: AnalysisCoverage[];
}

export interface MatchAnalyses { matchId: string; analyses: AnalysisCard[] }

export interface AnalysisAlternative { line: string; legality: string; condition?: string; benefit?: string; risk?: string }
export interface AnalysisResponse { line: string; basis: string; impact?: string }
export interface AnalysisSource { url: string; date?: string; format?: string; applicability?: string }

export interface AnalysisEntry {
  cursor: number;
  frameCursor?: number | null;
  seatKey: string;
  turn?: number | null;
  actionKind?: string | null;
  actionText?: string | null;
  actionCard?: string | { id?: string; name: string; setCode?: string; cardNumber?: string } | null;
  assessment?: Assessment | string | null;
  category?: ReviewCategory | null;
  confidence?: 'low' | 'medium' | 'high' | null;
  rationale?: string | null;
  benefit?: string | null;
  risk?: string | null;
  retrospective?: string | { text?: string; observation?: string } | null;
  trivial?: boolean;
  alternatives?: AnalysisAlternative[];
  opponentResponses?: AnalysisResponse[];
  sources?: AnalysisSource[];
}

export interface AnalysisKeyMoment { gameId: string; cursor: number; kind: 'mistake' | 'success'; text: string }
export interface AnalysisPlayerOverview { seatKey: string; grade?: string | null; summary?: string | null; keyMoments?: AnalysisKeyMoment[] }
export type ForkConclusions = string | (string | { forkId?: string; text?: string; conclusion?: string })[] | null;

export interface AnalysisGame {
  gameId: string;
  gameNumber: number;
  winnerSeatKey?: string | null;
  result?: string | null;
  turns?: number | null;
  summary?: string | null;
  turningPoint?: { cursor: number; text: string } | null;
  entries: AnalysisEntry[];
}

export interface ForkSeat { seatKey: string; name: string; pilot: { kind: 'agent' | 'human'; name?: string | null; model?: string | null } }
export type ForkStatus = 'waiting' | 'replaying' | 'live' | 'paused' | 'ended' | 'stopped' | 'diverged' | 'failed' | string;

export interface AnalysisFork {
  id: string;
  parentForkId?: string | null;
  sourceGameId: string;
  sourceForkId?: string | null;
  sourceCursor: number;
  title: string;
  hypothesis?: string | null;
  conclusion?: string | null;
  status: ForkStatus;
  seats: ForkSeat[];
  result?: { winnerSeatKey?: string | null; summary?: string | null } | null;
  frames?: number;
  createdAt?: string | number;
  updatedAt?: string | number;
}

export interface AnalysisRevision { revision: number; at: string | number; author?: string | AnalysisAuthor | null; model?: string | null; tool?: string | null; summary?: string | null }

export interface AnalysisMatchPlayer { seatKey: string; name: string; deckName?: string | null; archetype?: string | null; wins: number }

export interface Analysis {
  id: string;
  matchId: string;
  title: string;
  author: AnalysisAuthor;
  model: string;
  featured: boolean;
  createdAt: string | number;
  updatedAt: string | number;
  revision: number;
  match: {
    format?: string | null;
    bestOf?: number | null;
    tournament?: { id: string; name: string; pairingId: string } | null;
    players: AnalysisMatchPlayer[];
  };
  overview?: { summary?: string | null; players?: AnalysisPlayerOverview[]; forkConclusions?: ForkConclusions } | null;
  games: AnalysisGame[];
  forks: AnalysisFork[];
  history?: AnalysisRevision[];
  /** coverage, when the server repeats the card's (otherwise derived from the games) */
  coverage?: AnalysisCoverage[];
}

export interface AnalysisFrame {
  cursor: number;
  t?: number;
  view?: GameView;
  log?: ChatMessage;
  hands?: Record<string, Record<string, CardView>>;
  knowledge?: Record<string, KnownCards>;
  origin?: { gameId?: string; forkId?: string; cursor: number };
}

export interface FramePage { total: number; events: AnalysisFrame[] }

/** Which recording a board shows: a game of the series, or one of the analysis's forks. */
export type AnalysisLine = { kind: 'game'; id: string } | { kind: 'fork'; id: string };

export interface ExploreSeat { seatKey: string; playerId: string | null; name: string }
export interface ExploreSession { sessionId: string; gameId: string; seats: ExploreSeat[] }
export interface ExploreEvent { seq: number; method: string; data: unknown; objectId?: string | null; messageId?: number; state?: unknown }
export interface ExploreEvents { events: ExploreEvent[]; next: number }
export interface ExploreStart { gameId?: string; forkId?: string; analysisId?: string; cursor: number }

export class AnalysisRequestError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

type Fetch = typeof fetch;

async function call<T>(path: string, init: RequestInit = {}, fetcher: Fetch = fetch): Promise<T> {
  const response = await fetcher(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
    headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null) as { error?: unknown; code?: unknown } | null;
    throw new AnalysisRequestError(response.status, typeof details?.error === 'string' ? details.error : 'HTTP ' + response.status,
      typeof details?.code === 'string' ? details.code : undefined);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const id = encodeURIComponent;

export const analysisPaths = {
  matchAnalyses: (matchId: string) => `${ANALYSIS_API}/matches/${id(matchId)}/analyses`,
  analysis: (analysisId: string) => `${ANALYSIS_API}/analyses/${id(analysisId)}`,
  frames: (analysisId: string, line: AnalysisLine) => line.kind === 'game'
    ? `${ANALYSIS_API}/analyses/${id(analysisId)}/games/${id(line.id)}/frames`
    : `${ANALYSIS_API}/analyses/${id(analysisId)}/forks/${id(line.id)}/frames`,
  featured: (analysisId: string) => `${ANALYSIS_API}/analyses/${id(analysisId)}/featured`,
  explore: () => `${ANALYSIS_API}/explore`,
  exploreSession: (sessionId: string) => `${ANALYSIS_API}/explore/${id(sessionId)}`,
  exploreSeat: (sessionId: string, seatKey: string) => `${ANALYSIS_API}/explore/${id(sessionId)}/seats/${id(seatKey)}`,
};

/** Web routes of the feature. */
export const analysisRoutes = {
  list: (matchId: string) => `/matches/${id(matchId)}/analyses`,
  overview: (analysisId: string) => `/analyses/${id(analysisId)}`,
  game: (analysisId: string, gameId: string, at?: { cursor?: number; fork?: string }) => {
    const query = new URLSearchParams();
    if (at?.fork) query.set('fork', at.fork);
    if (at?.cursor !== undefined) query.set('cursor', String(at.cursor));
    const search = query.toString();
    return `/analyses/${id(analysisId)}/games/${id(gameId)}${search ? '?' + search : ''}`;
  },
  explore: (start: ExploreStart) => {
    const query = new URLSearchParams();
    if (start.forkId) query.set('forkId', start.forkId);
    else if (start.gameId) query.set('gameId', start.gameId);
    query.set('cursor', String(start.cursor));
    if (start.analysisId) query.set('analysisId', start.analysisId);
    return `/explore?${query}`;
  },
};

/** Where the Análisis button of a match goes: straight to the only (featured) analysis, else the list. */
export function analysisEntryPath(matchId: string, analysisCount: number, featuredAnalysisId?: string | null) {
  return analysisCount === 1 && featuredAnalysisId ? analysisRoutes.overview(featuredAnalysisId) : analysisRoutes.list(matchId);
}

export const analysisClient = {
  matchAnalyses: (matchId: string, signal?: AbortSignal, fetcher?: Fetch) =>
    call<MatchAnalyses>(analysisPaths.matchAnalyses(matchId), { signal }, fetcher),
  analysis: (analysisId: string, signal?: AbortSignal, fetcher?: Fetch) =>
    call<Analysis>(analysisPaths.analysis(analysisId), { signal }, fetcher),
  frames: (analysisId: string, line: AnalysisLine, start: number, count: number, signal?: AbortSignal, fetcher?: Fetch) =>
    call<FramePage>(`${analysisPaths.frames(analysisId, line)}?${new URLSearchParams({ start: String(start), count: String(count) })}`, { signal }, fetcher),
  setFeatured: (analysisId: string, featured: boolean, fetcher?: Fetch) =>
    call<unknown>(analysisPaths.featured(analysisId), { method: 'POST', body: JSON.stringify({ featured }) }, fetcher),
  remove: (analysisId: string, fetcher?: Fetch) =>
    call<unknown>(analysisPaths.analysis(analysisId), { method: 'DELETE' }, fetcher),
  startExplore: (start: ExploreStart, fetcher?: Fetch) => {
    const body: ExploreStart = start.forkId ? { forkId: start.forkId, cursor: start.cursor } : { gameId: start.gameId, cursor: start.cursor };
    if (start.analysisId) body.analysisId = start.analysisId;
    return call<ExploreSession>(analysisPaths.explore(), { method: 'POST', body: JSON.stringify(body) }, fetcher);
  },
  exploreEvents: (sessionId: string, seatKey: string, after: number | null, waitMs: number, signal?: AbortSignal, fetcher?: Fetch) => {
    const query = new URLSearchParams({ waitMs: String(waitMs) });
    if (after !== null) query.set('after', String(after));
    return call<ExploreEvents>(`${analysisPaths.exploreSeat(sessionId, seatKey)}/events?${query}`, { signal }, fetcher);
  },
  exploreRpc: (sessionId: string, seatKey: string, method: string, params: unknown[], fetcher?: Fetch) =>
    call<{ result: unknown }>(`${analysisPaths.exploreSeat(sessionId, seatKey)}/rpc`, { method: 'POST', body: JSON.stringify({ method, params }) }, fetcher),
  endExplore: (sessionId: string, fetcher?: Fetch, keepalive = false) =>
    call<unknown>(analysisPaths.exploreSession(sessionId), { method: 'DELETE', keepalive }, fetcher),
};

export const analysisKeys = {
  all: ['admin-analysis'] as const,
  match: (matchId: string) => ['admin-analysis', 'match', matchId] as const,
  analysis: (analysisId: string) => ['admin-analysis', 'analysis', analysisId] as const,
  frames: (analysisId: string, line: AnalysisLine) => ['admin-analysis', 'frames', analysisId, line.kind, line.id] as const,
};

export function useMatchAnalyses(matchId: string) {
  return useQuery({
    queryKey: analysisKeys.match(matchId),
    queryFn: ({ signal }) => analysisClient.matchAnalyses(matchId, signal),
    enabled: !!matchId,
    retry: false,
  });
}

export function useAnalysis(analysisId: string) {
  return useQuery({
    queryKey: analysisKeys.analysis(analysisId),
    queryFn: ({ signal }) => analysisClient.analysis(analysisId, signal),
    enabled: !!analysisId,
    retry: false,
  });
}

export const FRAME_PAGE = 40;

/** Every frame of a game or fork, page after page; the first page renders as soon as it arrives. */
export function useAnalysisFrames(analysisId: string, line: AnalysisLine | null) {
  const query = useInfiniteQuery({
    queryKey: line ? analysisKeys.frames(analysisId, line) : ['admin-analysis', 'frames', 'none'],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => analysisClient.frames(analysisId, line!, pageParam, FRAME_PAGE, signal),
    getNextPageParam: (page, pages) => {
      const read = pages.reduce((total, item) => total + item.events.length, 0);
      return page.events.length > 0 && read < page.total ? read : undefined;
    },
    enabled: !!line && !!analysisId,
    retry: false,
    staleTime: Infinity,
  });
  return query;
}

export function useAnalysisStaffActions(analysisId: string, matchId?: string) {
  const client = useQueryClient();
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: analysisKeys.analysis(analysisId) }),
    matchId ? client.invalidateQueries({ queryKey: analysisKeys.match(matchId) }) : undefined,
  ]);
  const featured = useMutation({ mutationFn: (value: boolean) => analysisClient.setFeatured(analysisId, value), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => analysisClient.remove(analysisId), onSuccess: refresh });
  return { featured, remove };
}

/** Staff (tournament administrators of the platform) see Explorar and the featured and delete controls. */
export function useStaffViewer(enabled = true) {
  return useStaffStatus(enabled) === 'staff';
}

/** The viewer's role, or 'pending' while the platform has not answered yet. */
export function useStaffStatus(enabled = true): 'pending' | 'staff' | 'other' {
  const query = useQuery({
    queryKey: ['playtestingMe', 'staff'],
    queryFn: async () => {
      const response = await fetch(`${ANALYSIS_API}/me`, { cache: 'no-store', credentials: 'same-origin' });
      return response.ok ? ((await response.json()) as { isTournamentAdmin?: boolean }) : null;
    },
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (query.isPending && enabled) return 'pending';
  return query.data?.isTournamentAdmin === true ? 'staff' : 'other';
}

export function formatWhen(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function authorName(author: AnalysisRevision['author']): string {
  return typeof author === 'string' ? author : author?.username ?? '';
}
