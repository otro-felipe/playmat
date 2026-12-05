import type { CardView, ChatMessage, GameView } from '../../protocol/generated/views';

export const botTournamentApi = '/api/playtesting/bot-tournaments';
export const ownedBotsApi = '/api/playtesting/ruleset-bots';
export const botTournamentPath = '/tournaments/bots';
export const tournamentEndpoint = (id: string) => botTournamentApi + '/' + encodeURIComponent(id);
export const tournamentUrl = (id: string) => botTournamentPath + '/' + encodeURIComponent(id);
export const botGameUrl = (id: string, gameId: string) => tournamentUrl(id) + '/replay/' + encodeURIComponent(gameId);
export const gameEndpoint = (id: string, gameId: string) => tournamentEndpoint(id) + '/games/' + encodeURIComponent(gameId);
export const roundEndpoint = (id: string, number: number) => tournamentEndpoint(id) + '/rounds/' + number;

export type Viewer = { isAdmin: boolean; username: string };
export type TournamentStatus = 'draft' | 'open' | 'running' | 'preparing' | 'finished' | 'failed';
export type TournamentSummary = {
  id: string; name: string; capacity: number; entryCount: number; matchesPerPair: number; bestOf: number; status: TournamentStatus;
  source?: 'local' | 'server';
};
export type RoundSummary = {
  number: number; kind: 'practice' | 'final'; status: string; completedJobs: number; totalJobs: number;
};
export type Entry = { botId: string; name: string; archetype: string; versionId?: string };
type Standing = Entry & { rank: number; wins: number; losses: number; draws: number };
export type TournamentDetail = TournamentSummary & {
  roundNumber: number; preparationEndsAt?: string | number | null;
  entries: Entry[]; rounds: RoundSummary[]; standings: Standing[]; viewer: Viewer | null;
};
export type OwnedBot = { id: string; name: string; archetype: string; latestVersionId?: string | null; latestVersionNumber?: number | null };
type Count = { name: string; count: number };
export type Rule = {
  id?: string; title?: string; explanation?: string; decision?: string; archetype?: string; priority?: number;
  when?: Record<string, unknown>; then?: Record<string, unknown>;
  in?: Record<string, number>; out?: Record<string, number>;
} & Record<string, unknown>;
export type Ruleset = { id: string; version: string | number; rules?: Rule[]; sideboard?: Rule[]; profiles?: Rule[] };
export type FrozenVersion = Entry & {
  number: number; versionId: string; sha256?: string; deck: { main: Count[]; sideboard: Count[] }; ruleset: Ruleset;
};
type Pairing = { a: string; b: string; aWins: number; bWins: number; draws: number; completed: number; total: number };
export type FrozenRound = Pick<RoundSummary, 'number' | 'kind' | 'status'> & { versions: FrozenVersion[]; pairings: Pairing[] };
export type GameBot = { id: string; name: string; archetype?: string; versionId?: string };
type ReplayEncoding = 'zstd' | 'gzip';
export type PageArtifact = {
  url: string; sha256: string; bytes: number; rawBytes: number; firstCursor: number; frameCount: number; encoding: ReplayEncoding;
};
export type ReplayPage = { pageNumber: number; artifact: PageArtifact };
export type GameSummary = {
  id: string; roundNumber: number; matchNumber: number; gameNumber: number; bots: GameBot[];
  status: 'running' | 'finished'; result?: unknown; replayAvailable?: boolean;
};
export type GameDetail = GameSummary & {
  artifact?: { encoding: ReplayEncoding; pageCount: number; frameCount: number; decisionCount: number; gameId: string; basePolicy?: string } | null;
  pages: ReplayPage[];
};
type Selected = string | { name?: string; label?: string; kind?: string };
type Option = {
  id?: string; type?: string; card?: string; player?: string; value?: string | number;
  mode?: { text?: string; additional_mana_cost?: string; mana_affordable?: boolean };
};
export type BotDecision = {
  id?: number; actor?: string; actor_seat?: number; actor_player_id?: string; source?: string; kind?: string;
  selected?: Selected; chosen?: Option | Option[]; rule_id?: string; title?: string; explanation?: string; rule?: Rule;
  options?: Option[]; context?: { source_card?: string }; excluded?: (string | { id?: string; title?: string })[];
  opponent_profile?: string | { archetype?: string; basis?: string; evidence?: string[] };
  provenance?: { kind?: string; policy?: string };
};
export type BotFrame = {
  cursor: number; t: number; kind: string; decision?: BotDecision; log?: ChatMessage;
  view: GameView & { watchedHands: Record<string, Record<string, CardView>> };
};

export function publishedRoundPath(id: string, number: number) {
  return tournamentUrl(id) + '?round=' + number;
}
