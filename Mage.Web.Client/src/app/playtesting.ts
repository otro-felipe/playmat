export const PRIVATE_PLAYTESTING = import.meta.env.VITE_PRIVATE_PLAYTESTING === 'true';

export interface PlaytestingInvite {
  tableId: string;
  roomId: string;
  format: string;
  password: string;
  /** an invitation to a seat of a staff analysis fork (it never counts toward statistics) */
  analysisFork?: AnalysisForkSeat;
}

export interface AnalysisForkSeat { forkId: string; seatKey: string }

export const MCP_CHAT_MODES = ['quiet', 'chatty', 'coach'] as const;
export type McpChatMode = typeof MCP_CHAT_MODES[number];

export type PlaytestingOpponent = { mode: 'friend'; guestEngineName?: string }
  | { mode: 'mcp'; chatMode: McpChatMode; guestAccountName?: string; guestPlayerId?: string; allowExternalMcp?: true };

export interface PlaytestingInvitationView {
  mode: 'friend' | 'mcp';
  unlisted?: true;
  allowExternalMcp?: boolean;
  guestEngineName: string | null;
  guestDisplayName: string | null;
  guestPlayerId?: string;
  guestAccountName?: string;
  guestOwnerName?: string | null;
  chatMode?: McpChatMode;
  analysisFork?: AnalysisForkSeat;
}

export function invitedPlayerLabel(invite: PlaytestingInvitationView) {
  return (invite.guestPlayerId && invite.guestDisplayName) || invite.guestOwnerName;
}

async function sendInviteRequest(path: string, input?: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(`/api/playtesting/invites${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input ?? {}),
    signal,
  });
  signal?.throwIfAborted();
  if (response.status === 401) {
    window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
  }
  if (!response.ok) throw new Error(input
    ? input.guestEngineName
      ? 'This invitation could not be created. Check that your selected friend has an active account.'
      : 'This invitation could not be created. Try again.'
    : 'This invitation could not be used. Ask the host for a new link.');
  return response;
}

export async function createPlaytestingInvite(invite: PlaytestingInvite, opponent: PlaytestingOpponent): Promise<void> {
  await sendInviteRequest('', { ...invite, ...opponent });
}

export async function getPlaytestingInvitation(tableId: string, signal: AbortSignal): Promise<PlaytestingInvitationView | null> {
  const response = await fetch(`/api/playtesting/invites/${encodeURIComponent(tableId)}`, { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('This invitation could not be read.');
  return response.json();
}

export async function claimPlaytestingInvite(tableId: string, signal?: AbortSignal): Promise<PlaytestingInvite> {
  const response = await sendInviteRequest(`/${encodeURIComponent(tableId)}/claim`, undefined, signal);
  const invite = await response.json() as PlaytestingInvite;
  if (invite.tableId !== tableId || typeof invite.password !== 'string') throw new Error('Invalid invitation.');
  return invite;
}
