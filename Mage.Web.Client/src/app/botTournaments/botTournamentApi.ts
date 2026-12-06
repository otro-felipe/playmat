import type { CardView, ChatMessage, GameView } from '../../protocol/generated/views';

export const botTournamentApi = '/api/playtesting/bot-tournaments';
export const ownedBotsApi = '/api/playtesting/ruleset-bots';
export const botTournamentPath = '/tournaments/bots';
export const tournamentEndpoint = (id: string) => botTournamentApi + '/' + encodeURIComponent(id);
export const tournamentUrl = (id: string) => botTournamentPath + '/' + encodeURIComponent(id);
export const botGameUrl = (id: string, gameId: string) => tournamentUrl(id) + '/replay/' + encodeURIComponent(gameId);
export const botChallengeUrl = (botId: string, versionId: string) =>
  botTournamentPath + '/play/' + encodeURIComponent(botId) + '?versionId=' + encodeURIComponent(versionId);
export const gameEndpoint = (id: string, gameId: string) => tournamentEndpoint(id) + '/games/' + encodeURIComponent(gameId);
export const roundEndpoint = (id: string, number: number) => tournamentEndpoint(id) + '/rounds/' + number;

export type Viewer = { isAdmin: boolean; username: string };
export type TournamentStatus = 'draft' | 'open' | 'running' | 'preparing' | 'finished' | 'failed';
export type Outcomes = { wins: number; losses: number; draws: number };
/** A bot's results over the final round: series (matches) and the individual games inside them. */
export type BotRecord = { series?: Outcomes; games?: Outcomes };
export type TournamentSummary = {
  id: string; name: string; capacity: number; entryCount: number; matchesPerPair: number; bestOf: number; status: TournamentStatus;
  source?: 'local' | 'server'; createdAt?: string; finishedAt?: string | null;
  winners?: (Pick<Entry, 'botId' | 'name' | 'archetype'> & BotRecord)[];
  /** the field, once it is public */
  entries?: Pick<Entry, 'botId' | 'name' | 'archetype'>[];
};
export type RoundSummary = {
  number: number; kind: 'practice' | 'final'; status: string; completedJobs: number; totalJobs: number;
};
export type Entry = { botId: string; name: string; archetype: string; versionId?: string };
export type Standing = Entry & BotRecord & { rank: number; wins: number; losses: number; draws: number };
export type TournamentDetail = Omit<TournamentSummary, 'entries'> & {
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
  number: number | string; versionId: string; sha256?: string; deck: { main: Count[]; sideboard: Count[] }; ruleset: Ruleset;
};
export type Pairing = {
  a: string; b: string; aWins: number; bWins: number; draws: number; completed: number; total: number;
  /** the bot that took the pairing, null for a drawn pairing; absent while it is still playing */
  winner?: string | null;
  games?: { aWins: number; bWins: number; draws: number };
};
type DeckZoneResponse = Count[] | Record<string, number>;
type FrozenVersionResponse = Omit<FrozenVersion, 'deck' | 'number'> & {
  number?: number | string;
  versionNumber?: number | string;
  deck: { main: DeckZoneResponse; sideboard: DeckZoneResponse };
};
export type FrozenRound = Pick<RoundSummary, 'number' | 'kind' | 'status'> & {
  versions: FrozenVersion[]; pairings: Pairing[]; cardWinratesAvailable?: boolean;
  /** the engine build the round played on, `playmat-rust@<commit>:<digest>` */
  engineRevision?: string | null;
};
export type FrozenRoundResponse = Omit<FrozenRound, 'versions'> & { versions: FrozenVersionResponse[] };

export function normalizeRound({ versions, ...round }: FrozenRoundResponse): FrozenRound {
  const counts = (zone: DeckZoneResponse) => Array.isArray(zone) ? zone : Object.entries(zone).map(([name, count]) => ({ name, count }));
  return { ...round, versions: versions.map(({ number, versionNumber, deck, ...version }) => ({
    ...version, number: number ?? versionNumber ?? version.ruleset.version,
    deck: { main: counts(deck.main), sideboard: counts(deck.sideboard) },
  })) };
}

export type GameOutcomes = Outcomes;
export type CardWinratePage = {
  cards: { name: string; with: GameOutcomes; without: GameOutcomes; unknown?: GameOutcomes }[];
  nextCursor: string | null;
};
export type GameBot = { id: string; name: string; archetype?: string; versionId?: string };
type ReplayEncoding = 'zstd' | 'gzip';
export type PageArtifact = {
  url: string; sha256: string; bytes: number; rawBytes: number; firstCursor: number; frameCount: number; encoding: ReplayEncoding;
};
export type ReplayPage = { pageNumber: number; artifact: PageArtifact };
export type GameSummary = {
  id: string; roundNumber: number; matchNumber: number; gameNumber: number; bots: GameBot[];
  status: 'running' | 'finished'; result?: unknown; replayAvailable?: boolean;
  /** the winning bot, null for a draw; absent from older responses */
  winnerBotId?: string | null;
};
export type GameDetail = GameSummary & {
  artifact?: { encoding: ReplayEncoding; pageCount: number; frameCount: number; decisionCount: number; gameId: string; basePolicy?: string } | null;
  pages: ReplayPage[];
};
type Selected = string | { name?: string; label?: string; kind?: string };
export type CostReduction = {
  announced_x: number; generic_before: number; per_card: number; max_useful_exiles: number;
  generic_saved?: number; redundant_cards?: number;
};
export type ResourceCost = {
  kind: string; amount?: number; mana?: string; alternatives?: readonly ResourceCost[]; reduction?: CostReduction;
};
export type ResourceChoice = {
  reason: 'ward' | 'spell_cost' | 'effect';
  stage: 'offer' | 'select_amount' | 'select_cards' | 'select_alternative';
  source_controller: 'self' | 'opponent';
  affected_card?: string;
  offered_cards?: readonly string[];
  costs: readonly ResourceCost[];
};
export type ReplayOption = {
  id?: string; type?: string; card?: string; player?: string; value?: string | number | boolean;
  additional_costs?: ResourceCost[]; choice_cost?: ResourceCost; battlefield?: { ward_costs?: ResourceCost[] };
  index?: number;
  mode?: { text?: string; additional_mana_cost?: string; mana_affordable?: boolean };
};
export type BotDecision = {
  id?: number; actor?: string; actor_seat?: number; actor_player_id?: string; source?: string; kind?: string;
  selected?: Selected; chosen?: ReplayOption | ReplayOption[]; rule_id?: string; title?: string; explanation?: string; rule?: Rule;
  options?: ReplayOption[]; context?: { source_card?: string; choice_context?: ResourceChoice }; excluded?: (string | { id?: string; title?: string })[];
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
