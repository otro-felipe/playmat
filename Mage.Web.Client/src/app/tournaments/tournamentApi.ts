import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentModel } from '../ui/agentModel';
import type { ManaColor } from '../ui/archetypeIdentity';

export const tournamentApi = '/api/playtesting/tournaments';
export const tournamentPath = (id: string) => '/tournaments/' + encodeURIComponent(id);
export interface Viewer {
  isAdmin: boolean;
  canVoid?: boolean;
  accountName?: string;
  username?: string;
  entryIds?: string[];
}
export interface Entry extends AgentModel {
  id: string;
  playerId?: string;
  name: string;
  owner: string;
  kind: 'human' | 'agent';
  online: boolean;
  state: string;
  rank: number;
  points: number;
  wins: number;
  losses: number;
  ties: number;
  omw: number;
  gw: number;
  ogw: number;
  /** the published list's archetype and its own colors, once decklists are public */
  archetype?: string | null;
  colors?: ('W' | 'U' | 'B' | 'R' | 'G')[] | null;
}
/** One game of a table, with the judge's verdict. */
export interface TableGame {
  id: string;
  number: number;
  status: string;
  winner: 'a' | 'b' | 'draw' | null;
  endCause: string | null;
  goodQuality: boolean;
}
export interface Pairing {
  id: string;
  roundNumber: number;
  stage: 'swiss' | 'playoffs';
  number: number;
  a: string;
  b: string | null;
  tableId?: string;
  matchId?: string;
  completed: boolean;
  reason?: string | null;
  winsA: number;
  winsB: number;
  draws: number;
  playUrl?: string;
  watchUrl?: string;
  replayUrl?: string;
  deadlineAt?: number;
  attendanceDeadlineAt?: number;
  absentWarningIds?: string[];
  winner?: string | null;
  games?: TableGame[];
  /** staff analyses of the table's series (Análisis), once they are public */
  analysisCount?: number;
  featuredAnalysisId?: string | null;
  /** the analysed series, when the pairing row has no matchId of its own */
  analysisMatchId?: string;
}
type Card = { amount: number; cardName: string };
export interface RegisteredDeck {
  entryId: string;
  name: string;
  /** the list's public archetype (Pioneer: MTGTop8 name), when classified */
  archetype?: string | null;
  cards: Card[];
  sideboard: Card[];
}
export type TournamentStatus = 'registration' | 'playing' | 'break' | 'paused' | 'finished' | 'cancelled';
export interface Summary {
  id: string;
  name: string;
  format: string;
  template: 'attendance' | 'worlds';
  capacity: number;
  registeredCount: number;
  status: TournamentStatus;
  roundNumber: number;
  voidedAt?: number | null;
  /** list rows only */
  createdAt?: number;
  /** players who took part, once finished */
  playerCount?: number;
  /** the champion and the archetype that won, once finished */
  champion?: { name: string | null; archetype: string | null; colors: ManaColor[] | null };
}
export interface Tournament extends Summary {
  cut: 'auto' | 'none';
  swissBestOf: number;
  playoffBestOf: number;
  stage: 'registration' | 'swiss' | 'playoffs';
  coaching: boolean;
  roundsTotal: number;
  cutSize: number;
  maxAgentsPerOwner: number;
  breakMinutes: number;
  deadlineAt: number | null;
  nextRoundAt: number | null;
  nextSessionAt: number | null;
  championId: string | null;
  viewer: Viewer | null;
  participants: Entry[];
  standings: Entry[];
  pairings: Pairing[];
  deckLists: RegisteredDeck[];
}
export interface StructureRange {
  upTo: number;
  swissRounds: number;
  cutSize: number;
  roundsOnly: number;
}
export interface TournamentList {
  attendanceStructures?: StructureRange[];
  tournaments: Summary[];
  mayCreate: boolean;
  viewer: Viewer | null;
}
export type AdminAction = 'start' | 'pause' | 'resume' | 'extend' | 'structure';
export interface Participation extends AgentModel {
  tournamentId: string;
  name: string;
  kind: 'human' | 'agent';
  entryName: string;
  champion: boolean;
}
export interface Profile {
  owner: string;
  agents: (AgentModel & { id: string; name: string })[];
  participations: Participation[];
  trophies: Participation[];
}

export class TournamentRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function request<T>(
  url: string,
  body?: object,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<T> {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
    signal,
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    throw new TournamentRequestError(response.status, typeof details?.error === 'string' ? details.error : 'HTTP ' + response.status);
  }
  return response.json();
}

export function useTournamentOwner(alias: string) {
  return useQuery({
    queryKey: ['tournament-owner', alias.toLowerCase()],
    queryFn: ({ signal }) => request<Profile>(tournamentApi + '/profile/' + encodeURIComponent(alias), undefined, signal),
    retry: false,
  });
}

export function useTournament(id: string) {
  const client = useQueryClient();
  const url = tournamentApi + '/' + encodeURIComponent(id);
  const query = useQuery({
    queryKey: ['tournament', id],
    queryFn: ({ signal }) => request<Tournament>(url, undefined, signal),
    refetchOnWindowFocus: 'always',
    refetchInterval: 15_000,
  });
  useEffect(() => {
    if (!id || typeof EventSource === 'undefined') return;
    const source = new EventSource(url + '/events');
    source.addEventListener('snapshot', (event: MessageEvent<string>) => {
      try {
        const fresh: Tournament = JSON.parse(event.data);
        if (fresh?.id === id && Array.isArray(fresh.participants)) client.setQueryData(['tournament', id], fresh);
      } catch {
        void client.invalidateQueries({ queryKey: ['tournament', id] });
      }
    });
    return () => source.close();
  }, [id, client, url]);
  return query;
}

/** One archetype of the finished tournaments: how often it entered and how its series ended (mirrors aside). */
export interface MetaArchetype {
  name: string;
  colors: ManaColor[] | null;
  appearances: number;
  series: number;
  wins: number;
  losses: number;
  draws: number;
  mirrors: number;
  winRate: number | null;
}
/** A nonland card and how often the kept opening hands holding it won. */
export interface MetaCard {
  name: string;
  games: number;
  wins: number;
  winRate: number;
}
export interface TournamentMeta {
  formats: string[];
  format: string | null;
  tournaments: number;
  series: number;
  hands: number;
  minHands?: number;
  archetypes: MetaArchetype[];
  cards: MetaCard[];
}
export function useTournamentMeta() {
  return useQuery({
    queryKey: ['tournament-meta'],
    queryFn: ({ signal }) => request<TournamentMeta>(tournamentApi + '/meta', undefined, signal),
    staleTime: 60_000,
  });
}
