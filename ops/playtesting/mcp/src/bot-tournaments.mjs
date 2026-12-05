import { z } from 'zod';

const uuid = z.uuid();
const officialGameId = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-g(?:[1-9]|1[0-2])$/i);
const tournament = { tournamentId: uuid };
const round = { ...tournament, round: z.number().int().min(1).max(9) };
const bot = { botId: uuid };
const card = z.strictObject({ name: z.string().trim().min(1).max(200), count: z.number().int().positive().max(250) });
const deck = z.strictObject({
  main: z.array(card).min(1).max(250),
  sideboard: z.array(card).max(15),
});

export const botOwnerOperations = new Set([
  'list_ruleset_bots', 'get_ruleset_bot', 'create_ruleset_bot', 'publish_ruleset_bot_version', 'enroll_ruleset_bot',
]);

const tools = [
  ['list_bot_tournaments', 'List public Ruleset Bot tournaments. For the pilot instructions, call get_guide with guideId bot-tournaments.', {}, 'catalog', true],
  ['get_bot_tournament', 'Read a public Ruleset Bot tournament, status, readiness, and the next round preparation deadline.', tournament, 'catalog', true],
  ['get_bot_tournament_round', 'Get round settings, frozen bot versions and matchup results. Use view summary for version headers, or botId to retrieve one version while keeping all pairings. The default includes every published deck and ruleset.', {
    ...round, view: z.enum(['full', 'summary']).optional().describe('Summary omits deck lists and rulesets.'),
    botId: uuid.optional().describe('Return only this bot’s frozen version. Read the bot IDs from a round summary.'),
  }, 'catalog', true],
  ['list_bot_tournament_games', 'Page the official games in one round. Save nextCursor for durable resume only in stable mode. Restart live rounds from the first page on later reads.', {
    ...round, after: z.string().min(1).max(200).optional(), limit: z.number().int().min(1).max(100).default(25),
  }, 'catalog', true],
  ['get_bot_tournament_card_winrates', 'Compare completed game results by card in published opening-hand cohorts. Returns descriptive counts and a cursor. Omit botId to pool every bot in the round (optionally only against opponentBotId). Available for local results imports with card evidence.', {
    ...round, botId: uuid.optional(), opponentBotId: uuid.optional(), after: z.string().min(1).max(1500).optional(),
    limit: z.number().int().min(1).max(500).default(30),
  }, 'catalog', true],
  ['get_bot_tournament_game', 'Get one official game manifest and compressed page links for local replay and decision analysis. Fetch the artifact links separately.', {
    ...tournament, officialGameId: officialGameId.describe('The game ID from list_bot_tournament_games.'),
  }, 'catalog', true],
  ['get_bot_tournament_game_reproduction', 'Get the exact Rust request for a game from a finished official round. The seed is a decimal string. Reproduce the original decision before testing an alternate action.', {
    ...tournament, officialGameId: officialGameId.describe('The game ID from list_bot_tournament_games.'),
  }, 'catalog', true],
  ['list_ruleset_bots', 'List the Ruleset Bots owned by this account.', {}, 'library', true],
  ['get_ruleset_bot', 'Read one of your Ruleset Bots with its published versions.', bot, 'library', true],
  ['create_ruleset_bot', 'Create an account-owned Ruleset Bot for a declared Pioneer archetype. Pilot participants require an admin account.', {
    name: z.string().trim().min(1).max(100), archetype: z.string().trim().min(1).max(100),
  }, 'library', false],
  ['publish_ruleset_bot_version', 'Publish a validated immutable ruleset, main deck and sideboard together for one of your bots. Between rounds, update while keeping the declared archetype. Check the round deadline and frozen version afterward.', {
    ...bot, deck, ruleset: z.record(z.string(), z.json()),
  }, 'library', false],
  ['enroll_ruleset_bot', 'Enter your own Ruleset Bot. Draft entries stay sealed. The final entry on an open tournament immediately starts its first official round.', {
    ...tournament, ...bot, versionId: uuid.optional(),
  }, 'library', false],
  ['create_bot_tournament', 'Create a sealed Ruleset Bot tournament draft. Requires an administrator account with tournament management permission. To allow automatic start when full, open it separately.', {
    name: z.string().trim().min(1).max(100), capacity: z.number().int().min(2).max(8).default(4),
    matchesPerPair: z.number().int().min(1).max(100).default(25), bestOf: z.union([z.literal(1), z.literal(3)]).default(3),
  }, 'tournaments:manage', false],
  ['open_bot_tournament', 'Open a draft Ruleset Bot tournament for enrollment. A full draft immediately freezes versions and starts official round one. Requires administrator tournament management permission.', tournament, 'tournaments:manage', false],
];
const operations = new Set(tools.map(([name]) => name));
export const isBotTournamentOperation = name => operations.has(name);

export function registerBotTournamentTools(tool, fromProduct) {
  for (const [name, description, schema, scope, readOnly] of tools) {
    tool(name, description, schema, scope, args => fromProduct(name, args), readOnly);
  }
}

export function botTournamentRequest(name, args) {
  const tournamentRoot = '/api/playtesting/bot-tournaments';
  const botRoot = '/api/playtesting/ruleset-bots';
  const { tournamentId, botId, round, officialGameId, limit, after, ...fields } = args;
  const byTournament = tournamentId && tournamentRoot + '/' + encodeURIComponent(tournamentId);
  const byBot = botId && botRoot + '/' + encodeURIComponent(botId);
  const post = (path, body) => ({ path, config: { method: 'POST', body } });
  const get = path => ({ path });
  switch (name) {
    case 'list_bot_tournaments': return get(tournamentRoot);
    case 'get_bot_tournament': return get(byTournament);
    case 'get_bot_tournament_round': {
      const params = new URLSearchParams();
      if (fields.view !== undefined) params.set('view', fields.view);
      if (botId !== undefined) params.set('botId', botId);
      return get(byTournament + '/rounds/' + encodeURIComponent(round) + (params.size ? '?' + params : ''));
    }
    case 'list_bot_tournament_games': {
      const params = new URLSearchParams({ limit: String(limit) });
      if (after !== undefined) params.set('after', after);
      return get(byTournament + '/rounds/' + encodeURIComponent(round) + '/games?' + params);
    }
    case 'get_bot_tournament_card_winrates': {
      const params = new URLSearchParams();
      if (botId !== undefined) params.set('botId', botId);
      params.set('exposure', 'opening');
      params.set('limit', String(limit));
      if (fields.opponentBotId !== undefined) params.set('opponentBotId', fields.opponentBotId);
      if (after !== undefined) params.set('after', after);
      return get(byTournament + '/rounds/' + encodeURIComponent(round) + '/card-winrates?' + params);
    }
    case 'get_bot_tournament_game': return get(byTournament + '/games/' + encodeURIComponent(officialGameId));
    case 'get_bot_tournament_game_reproduction':
      return get(byTournament + '/games/' + encodeURIComponent(officialGameId) + '/reproduction');
    case 'create_bot_tournament': return post(tournamentRoot, fields);
    case 'open_bot_tournament': return post(byTournament + '/open', {});
    case 'enroll_ruleset_bot': return post(byTournament + '/entries', { botId, ...fields });
    case 'list_ruleset_bots': return get(botRoot);
    case 'get_ruleset_bot': return get(byBot);
    case 'create_ruleset_bot': return post(botRoot, fields);
    case 'publish_ruleset_bot_version': return post(byBot + '/versions', fields);
  }
}

export function botTournamentResponse(name, data, args, publicUrl) {
  if (!publicUrl) return data;
  const siteLink = path => new URL(path, publicUrl).href;
  if (name === 'get_bot_tournament_game') {
    const pageLink = page => {
      const { artifact } = page;
      if (!artifact?.url?.startsWith('/api/playtesting/bot-tournaments/')) return page;
      return { ...page, artifact: { ...artifact, url: siteLink(artifact.url),
        ...(artifact.downloadUrl?.startsWith('/api/playtesting/bot-tournaments/') && { downloadUrl: siteLink(artifact.downloadUrl) }),
      } };
    };
    return {
      ...data,
      ...(Array.isArray(data.pages) && { pages: data.pages.map(pageLink) }),
      publicUrl: siteLink('/tournaments/bots/' + encodeURIComponent(args.tournamentId) + '/replay/' + encodeURIComponent(args.officialGameId)),
    };
  }
  if (['create_bot_tournament', 'get_bot_tournament', 'open_bot_tournament'].includes(name) && data.id) {
    return { ...data, publicUrl: siteLink('/tournaments/bots/' + encodeURIComponent(data.id)) };
  }
  return data;
}
