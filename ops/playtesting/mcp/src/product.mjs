import { randomUUID } from 'node:crypto';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { ToolError } from './game-seat.mjs';
import { botTournamentRequest, botTournamentResponse, isBotTournamentOperation } from './bot-tournaments.mjs';

const analysisOperations = new Set(['list_analyses', 'get_analysis', 'create_analysis', 'delete_analysis', 'set_featured_analysis',
  'read_analysis_evidence', 'save_analysis_entries', 'mark_trivial_entries', 'save_analysis_game', 'save_analysis_overview',
  'create_analysis_fork', 'get_analysis_fork', 'stop_analysis_fork', 'resume_analysis_fork', 'save_fork_conclusion', 'join_analysis_fork']);

export function createProductClient(baseUrl, publicUrl) {
  const base = new URL(baseUrl);
  if (!['127.0.0.1', '::1', '[::1]', 'localhost'].includes(base.hostname)) {
    throw new Error('The Thoughtseize product service must bind on loopback.');
  }

  async function request(token, path, { method = 'GET', body, playerId, inviteToken, perspective } = {}) {
    return fetch(new URL(path, base), {
      method, redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        ...(playerId && { 'X-Playmat-Player-Id': playerId }),
        ...(inviteToken && { 'X-Playmat-Invite-Token': inviteToken }),
        ...(perspective && { 'X-Playmat-Perspective': perspective }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function authorize(token, playerId) {
    const reply = await request(token, '/internal/verify', { playerId });
    if ([401, 403, 404].includes(reply.status)) return null;
    if (!reply.ok) throw new Error('Thoughtseize authorization service unavailable.');
    const actor = await reply.json();
    if (!Array.isArray(actor.scopes)) return null;
    const scopes = new Set(actor.scopes);
    if (scopes.has('play') || scopes.has('library')) scopes.add('catalog');
    if (scopes.has('library')) scopes.add('decks');
    return { ...actor, scopes: [...scopes] };
  }

  async function operation(token, name, input, playerId) {
    // A history perspective travels as a header, never inside a request body.
    const { perspective, ...args } = input ?? {};
    const encode = encodeURIComponent;
    const root = '/api/playtesting';
    let path;
    let config;
    switch (name) {
      case 'create_tournament':
        path = root + '/tournaments';
        config = { method: 'POST', body: args };
        break;
      case 'list_tournaments':
        path = root + '/tournaments';
        break;
      case 'get_tournament':
        path = root + '/tournaments/' + encode(args.tournamentId);
        break;
      case 'start_tournament':
      case 'stop_tournament':
      case 'void_tournament': {
        const { tournamentId, ...expected } = args;
        const action = name.slice(0, -'_tournament'.length);
        path = root + '/tournaments/' + encode(tournamentId) + '/' + action;
        config = { method: 'POST', body: expected };
        break;
      }
      case 'inspect_tournament_reservations':
        path = root + '/tournaments/' + encode(args.tournamentId) + '/reservations';
        break;
      case 'release_stale_tournament_reservation': {
        const { tournamentId, ...expected } = args;
        path = root + '/tournaments/' + encode(tournamentId) + '/reservations/release';
        config = { method: 'POST', body: expected };
        break;
      }
      case 'join_tournament':
      case 'wait_for_next_round':
        path = root + '/tournaments/' + encode(args.tournamentId) + (name === 'join_tournament' ? '/join' : '/wait');
        config = { method: 'POST', body: name === 'join_tournament' ? { deckId: args.deckId } : (args.readyTableId ? { readyTableId: args.readyTableId } : {}) };
        break;
      case 'list_players':
        path = root + '/players'+(args.availableOnly?'?availableOnly=true':'');
        break;
      case 'create_player_slot':
        path = root + '/player-slots';
        config = { method:'POST', body:args };
        break;
      case 'rename_player_slot':
        path = root + '/player-slots/' + encode(args.targetPlayerId);
        config = { method: 'PATCH', body: { displayName: args.displayName } };
        break;
      case 'player_reservation': {
        const { playerId, ...body } = args;
        path = '/internal/player-reservations/' + encode(playerId);
        config = { method: 'POST', body };
        break;
      }
      case 'list_joinable_games':
        path = `${root}/invites?limit=${args.limit}`+(args.tableId?'&tableId='+encode(args.tableId):'');
        break;
      case 'inspect_game_invite':
        path = `${root}/invites/${encode(args.tableId)}`;
        break;
      case 'get_game_invite':
        path = `${root}/invites/${encode(args.tableId)}/claim`;
        config = { method: 'POST', body: { displayName: args.displayName, acceptSpectatorVisibility: args.acceptSpectatorVisibility, expectedSpectatorVisibility: args.expectedSpectatorVisibility, provider: args.provider, model: args.model, reasoningEffort: args.reasoningEffort } };
        break;
      case 'create_game_invite':
        path = `${root}/invites`;
        config = { method: 'POST', body: args };
        break;
      case 'list_deck_archetypes':
        path = `${root}/deck-archetypes?format=${encode(args.format)}`;
        break;
      case 'list_human_matches':
        path = '/internal/human-seat/list';
        config = { method: 'POST', body: {} };
        break;
      case 'human_seat_settings':
        path = '/internal/human-seat/' + encode(args.tableId) + '/settings';
        config = { method: 'POST', body: {} };
        break;
      case 'create_human_invitation':
        path = '/internal/human-seat/' + encode(args.tableId) + '/invite';
        config = { method: 'POST', body: args };
        break;
      case 'list_human_decks':
        path = `${root}/decks?library=personal`;
        break;
      case 'list_decks':
        path = `${root}/decks?library=${encode(args.library ?? 'agent')}`;
        break;
      case 'get_deck':
        path = `${root}/decks/${encode(args.deckId)}`;
        break;
      case 'create_deck':
      case 'update_deck':
        path = `${root}/decks/${args.deckId ? encode(args.deckId) : randomUUID()}`;
        config = {
          method: 'PUT',
          body: { ...(args.library && { library: args.library }), name: args.name, format: args.format, archetype: args.archetype, data: args.deck, expectedRevision: args.expectedRevision ?? 0 },
        };
        break;
      case 'list_matches': {
        const params = new URLSearchParams({ limit: String(args.limit) });
        if (args.format) params.set('format', args.format);
        if (args.cursor) params.set('cursor', args.cursor);
        path = `${root}/matches?${params}`;
        break;
      }
      case 'get_match':
        path = `${root}/matches/${encode(args.matchId)}`;
        break;
      case 'get_replay':
        path = `${root}/replays/${encode(args.gameId)}?start=${args.start}&count=${args.count}`;
        break;
      case 'evaluate_match':
        path = `${root}/evaluations/${encode(args.gameId)}?start=${args.start}&count=${args.count}`;
        break;
      case 'score_match_evaluation':
        path = `${root}/evaluations/${encode(args.gameId)}`;
        config = { method: 'POST', body: { positions: args.positions } };
        break;
      case 'get_match_review':
        path = args.matchId ? `${root}/review/matches/${encode(args.matchId)}` : `${root}/review/games/${encode(args.gameId)}`;
        if (args.archiveOnly) path += '?archiveOnly=true';
        break;
      case 'read_review_evidence':
      case 'list_review_annotations': {
        const { gameId, ...values } = args;
        const params = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined));
        const resource = name === 'read_review_evidence' ? 'evidence' : 'annotations';
        path = `${root}/review/games/${encode(gameId)}/${resource}?${params}`;
        break;
      }
      case 'save_review_annotations':
        path = `${root}/review/games/${encode(args.gameId)}/annotations`;
        config = { method: 'POST', body: { archiveRevision: args.archiveRevision, entries: args.entries } };
        break;
      case 'save_game_quality':
        path = `${root}/review/games/${encode(args.gameId)}/quality`;
        config = { method: 'PUT', body: { archiveRevision: args.archiveRevision, goodQuality: args.goodQuality,
          qualityReason: args.qualityReason, qualityAnchor: args.qualityAnchor } };
        break;
      case 'run_theory_study':
        path = `${root}/theory/studies`;
        config = { method: 'POST', body: args };
        break;
      case 'get_theory_study':
        path = `${root}/theory/studies/${encode(args.studyId)}`;
        break;
      case 'search_theory_tactics':
        path = `${root}/theory/tactics`;
        config = { method: 'POST', body: args };
        break;
      case 'export_matches':
        path = `${root}/exports`;
        config = { method: 'POST', body: { gameIds: args.gameIds, mode: 'handle' } };
        break;
      case 'list_analyses':
        path = `${root}/matches/${encode(args.matchId)}/analyses`;
        break;
      case 'create_analysis':
        path = `${root}/matches/${encode(args.matchId)}/analyses`;
        config = { method: 'POST', body: { title: args.title, model: args.model } };
        break;
      case 'get_analysis':
        path = `${root}/analyses/${encode(args.analysisId)}`;
        break;
      case 'delete_analysis':
        path = `${root}/analyses/${encode(args.analysisId)}`;
        config = { method: 'DELETE' };
        break;
      case 'set_featured_analysis':
        path = `${root}/analyses/${encode(args.analysisId)}/featured`;
        config = { method: 'POST', body: { featured: args.featured } };
        break;
      case 'read_analysis_evidence': {
        const params = new URLSearchParams(Object.entries(args).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
        path = `${root}/analysis-evidence?${params}`;
        break;
      }
      case 'save_analysis_entries':
        path = `${root}/analyses/${encode(args.analysisId)}/games/${encode(args.gameId)}/entries`;
        config = { method: 'POST', body: { archiveRevision: args.archiveRevision, entries: args.entries } };
        break;
      case 'mark_trivial_entries': {
        const { analysisId, gameId, ...range } = args;
        path = `${root}/analyses/${encode(analysisId)}/games/${encode(gameId)}/trivial`;
        config = { method: 'POST', body: range };
        break;
      }
      case 'save_analysis_game':
        path = `${root}/analyses/${encode(args.analysisId)}/games/${encode(args.gameId)}`;
        config = { method: 'PUT', body: { summary: args.summary, ...(args.turningPoint ? { turningPoint: args.turningPoint } : {}) } };
        break;
      case 'save_analysis_overview':
        path = `${root}/analyses/${encode(args.analysisId)}/overview`;
        config = { method: 'PUT', body: { overview: args.overview } };
        break;
      case 'create_analysis_fork': {
        const { analysisId, ...fork } = args;
        path = `${root}/analyses/${encode(analysisId)}/forks`;
        config = { method: 'POST', body: fork };
        break;
      }
      case 'get_analysis_fork':
        path = `${root}/analysis-forks/${encode(args.forkId)}`;
        break;
      case 'stop_analysis_fork':
      case 'resume_analysis_fork':
        path = `${root}/analysis-forks/${encode(args.forkId)}/${name === 'stop_analysis_fork' ? 'stop' : 'resume'}`;
        config = { method: 'POST', body: {} };
        break;
      case 'save_fork_conclusion':
        path = `${root}/analysis-forks/${encode(args.forkId)}/conclusion`;
        config = { method: 'POST', body: { conclusion: args.conclusion, ...(args.result ? { result: args.result } : {}) } };
        break;
      case 'join_analysis_fork':
        path = `${root}/analysis-forks/join`;
        config = { method: 'POST', body: { joinToken: args.joinToken, ...(args.model ? { model: args.model } : {}) } };
        break;
      default: {
        const botRequest = botTournamentRequest(name, args);
        if (!botRequest) throw new ToolError('invalid_operation', 'No such Thoughtseize operation.');
        ({ path, config } = botRequest);
      }
    }
    const response = await request(token, path, { ...config, playerId, perspective,
      ...(['list_joinable_games','inspect_game_invite','get_game_invite'].includes(name) && {inviteToken:args.inviteToken}) });
    if (!response.ok) {
      if (name === 'start_tournament' && response.status === 409) {
        const result = await response.json().catch(() => null);
        if (result?.error === 'The connected player count changed') {
          throw new ToolError('attendance_changed', 'The connected player count did not match expectedPlayers. Read the current tournament standings before retrying.');
        }
        throw new ToolError('start_conflict', 'The start could not be applied. Read the tournament status and reuse the original requestId and expectedPlayers to recover its receipt.');
      }
      if (name === 'stop_tournament' && response.status === 409) {
        throw new ToolError('stop_conflict', 'The stop could not be applied. Verify the current round and reuse the original requestId and expectedRound for an accepted stop.');
      }
      if (name === 'void_tournament' && response.status === 409) {
        throw new ToolError('void_conflict', 'Annulment requires a finished tournament with settled pairings and games. Use the original requestId to recover an accepted annulment receipt.');
      }
      if (name === 'release_stale_tournament_reservation' && response.status === 409) {
        throw new ToolError('reservation_conflict', 'This reservation could not be verified for release. Inspect the tournament reservations again.');
      }
      if (name === 'create_tournament' && response.status === 409) {
        throw new ToolError('request_conflict', 'This requestId was already used with different tournament settings. Reuse the original settings to recover its links, or choose a new requestId for a different event.');
      }
      if (name === 'player_reservation' && response.status === 409) {
        throw new ToolError('player_busy', 'This player already has a reservation. Check its current table before retrying.');
      }
      if (response.status === 409 && path.startsWith(root + '/review/')) {
        const result = await response.json().catch(() => null);
        if (result?.error === 'Wait for the completed match and its replay archive' || result?.error === 'Replay is not ready for review') {
          throw new ToolError('review_not_ready', 'Wait for the whole match and its replay archive.');
        }
        if (name === 'save_game_quality') {
          throw new ToolError('review_conflict', 'Check the current archive revision, evidence anchor and ending cause before retrying the verdict.');
        }
        throw new ToolError('review_conflict', 'Read the current archive and annotation revisions before retrying.');
      }
      if (name === 'get_bot_tournament_game_reproduction' && response.status === 409) {
        const result = await response.json().catch(() => null);
        const detail = typeof result?.error === 'string' ? result.error : 'Wait for the official round to finish.';
        throw new ToolError('replay_not_ready', detail);
      }
      if (isBotTournamentOperation(name) && [400, 403, 404, 409, 422, 429, 503].includes(response.status)) {
        const result = await response.json().catch(() => null);
        if (typeof result?.code === 'string' && /^[a-z_]{3,48}$/.test(result.code) && typeof result.error === 'string') {
          throw new ToolError(result.code, result.error);
        }
        if ([400, 422].includes(response.status) && typeof result?.error === 'string') {
          throw new ToolError('invalid_input', result.error);
        }
      }
      if (analysisOperations.has(name)) {
        const result = await response.json().catch(() => null);
        if (typeof result?.code === 'string' && /^[a-z_]{3,48}$/.test(result.code)) {
          throw new ToolError(result.code, result.error ?? 'The analysis operation was refused.');
        }
        if (response.status === 409) throw new ToolError('revision_conflict', typeof result?.error === 'string' ? result.error : 'Read the analysis again before retrying.');
        if (response.status === 400 && typeof result?.error === 'string') throw new ToolError('invalid_input', result.error);
      }
      if (response.status === 409 && (name === 'evaluate_match' || name === 'score_match_evaluation')) {
        throw new ToolError('replay_not_ready', 'Wait for the completed game to be archived.');
      }
      const known = {
        400: ['invalid_input', 'The requested operation did not accept the supplied inputs.'],
        401: ['unauthorized', 'The credential is no longer authorized.'],
        403: ['forbidden', 'This account does not have permission for that operation.'],
        404: ['not_found', 'That authorized resource is unavailable.'],
        409: ['revision_conflict', 'The revision or invitation changed. Read the latest state before retrying.'],
        413: ['too_large', 'Request a smaller export.'],
      }[response.status] ?? ['product_unavailable', 'The product service could not verify completion.'];
      throw new ToolError(...known);
    }
    const data = response.status === 204 ? { accepted: true } : await response.json();
    if (isBotTournamentOperation(name)) return botTournamentResponse(name, data, args, publicUrl);
    if (name === 'create_tournament') {
      const path = '/tournaments/' + encode(data.id);
      const publicLink = publicUrl ? new URL(path, publicUrl).href : path;
      return { id: data.id, publicUrl: publicLink, adminUrl: publicLink + '/admin' };
    }
    if (name === 'export_matches' && typeof data.path === 'string' && data.path.startsWith('/api/playtesting/')) {
      return { ...data, ...(publicUrl ? { downloadUrl: new URL(data.path, publicUrl).href } : {}) };
    }
    if (['create_game_invite', 'create_human_invitation'].includes(name) && data.tableId === args.tableId) {
      return { ...data, inviteLink: publicUrl ? new URL(`/join/${encode(args.tableId)}`, publicUrl).href : `/join/${encode(args.tableId)}` };
    }
    if (name === 'get_game_invite') return data.invite ?? data;
    if (['create_analysis_fork', 'get_analysis_fork', 'resume_analysis_fork'].includes(name) && Array.isArray(data.invitations)) {
      return { ...data, invitations: data.invitations.map(invite => invite.inviteUrl && publicUrl
        ? { ...invite, inviteUrl: new URL(invite.inviteUrl, publicUrl).href } : invite) };
    }
    return data;
  }

  async function eventRequest(token, method, params, playerId) {
    const response = await request(token, '/internal/mcp-events/' + method, { method: 'POST', body: params, playerId });
    const data = await response.json();
    if (response.ok) return data;
    if (data.rpcCode === -32015) throw new McpError(-32015, 'Callback verification failed', { reason: data.reason });
    if (response.status < 500) throw new McpError(-32602, data.error ?? 'Invalid event request.');
    throw new McpError(-32603, 'The Thoughtseize event service is unavailable.');
  }

  async function publishSeatEvent(operation, payload) {
    const response = await fetch(new URL('/internal/mcp-events/seat', base), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3500),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation, ...payload }),
    });
    await response.body?.cancel();
    if (!response.ok) throw Error('The Thoughtseize event service did not accept the game decision.');
  }

  return { authorize, operation, eventRequest, publishSeatEvent };
}
