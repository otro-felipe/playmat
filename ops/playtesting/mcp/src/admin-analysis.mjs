import { z } from 'zod'
import { analysisEntry } from './postmatch-review.mjs'
import { adminAnalysisGuide } from './guides.mjs'

const Uuid = z.uuid()
const cursor = z.number().int().min(0).max(2_147_483_647)
const seatKey = z.string().trim().min(1).max(80)
const markdown = max => z.string().trim().min(1).max(max)
const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.:/_+-]{0,95}$/)
export const analysisScope = 'analyses:manage'

export const analysisToolNames = [
  'list_analyses', 'get_analysis', 'create_analysis', 'delete_analysis', 'set_featured_analysis', 'read_analysis_evidence',
  'save_analysis_entries', 'mark_trivial_entries', 'save_analysis_game', 'save_analysis_overview',
  'create_analysis_fork', 'get_analysis_fork', 'stop_analysis_fork', 'resume_analysis_fork', 'save_fork_conclusion',
]

const overview = z.object({
  summary: markdown(12000).optional().describe('Markdown series summary: result per game and the story of the series.'),
  players: z.array(z.object({
    seatKey, grade: z.string().trim().min(1).max(24).describe('Short grade such as A-, B+ or 7/10.'),
    summary: markdown(4000).optional(),
    keyMoments: z.array(z.object({
      gameId: Uuid, cursor, kind: z.enum(['mistake', 'success']), text: markdown(900),
    }).strict()).max(10).optional().describe('Three to five key mistakes or successes of this player.'),
  }).strict()).max(8).optional(),
  forkConclusions: markdown(8000).optional().describe('Markdown: what the forks showed.'),
}).strict()

export function registerAnalysisTools(tool, fromProduct) {
  const read = (name, description, schema) => tool(name, description, schema, analysisScope, args => fromProduct(name, args), true)
  const write = (name, description, schema) => tool(name, description, schema, analysisScope, args => fromProduct(name, args))
  read('list_analyses', 'Staff: list the staff analyses of one match (series), featured first, with per-game coverage. Match IDs come from tournament pairings or the match history.', { matchId: Uuid })
  read('get_analysis', 'Staff: read one analysis with its match, overview, per-game summaries, every saved entry, forks and version history.', { analysisId: Uuid })
  write('create_analysis', 'Staff: start a new analysis of one series. Any number of analyses can exist per match; each keeps a version history. Read get_guide with guideId admin-analysis first.', {
    matchId: Uuid, title: z.string().trim().min(1).max(160), model: model.describe('The model writing this analysis.'),
  })
  write('delete_analysis', 'Staff: soft-delete an analysis. It disappears for everyone. Use only on an explicit request.', { analysisId: Uuid })
  write('set_featured_analysis', 'Staff: feature (or unfeature) one analysis of its match. Featuring one unfeatures the others.', { analysisId: Uuid, featured: z.boolean() })
  read('read_analysis_evidence', 'Staff: read bounded recorded evidence of any archived game or fork by turn or exact cursor. Analysis purpose returns one seat\'s pre-action position (grade from that knowledge); replay purpose with full scope shows both seats. Retain archiveRevision for saving.', {
    gameId: Uuid.optional(), forkId: Uuid.optional(),
    purpose: z.enum(['analysis', 'replay']).default('analysis'),
    scope: z.enum(['seat', 'full']).default('seat').describe('seat requires seatId; full is replay purpose only.'),
    seatId: seatKey.optional(), cursor: cursor.optional(), turn: z.number().int().min(0).max(1_000_000).optional(),
    count: z.number().int().min(1).max(12).optional(),
  })
  write('save_analysis_entries', 'Staff: upsert up to 24 decision evaluations of one game by cursor and seat, with the same rules as save_review_annotations. Send the game archiveRevision and, when editing, each entry\'s current revision as expectedRevision. trivial collapses the entry in the UI.', {
    analysisId: Uuid, gameId: Uuid, archiveRevision: z.string().trim().min(1).max(128),
    entries: z.array(analysisEntry).min(1).max(24),
  })
  write('mark_trivial_entries', 'Staff: mark many routine decisions of one game as trivial at once, by exact cursors or an inclusive cursor range. Missing entries are created as trivial and unrated; existing ones keep their grade and are collapsed.', {
    analysisId: Uuid, gameId: Uuid, cursors: z.array(cursor).min(1).max(4000).optional(),
    fromCursor: cursor.optional(), toCursor: cursor.optional(),
  })
  write('save_analysis_game', 'Staff: save the Markdown summary of one game and its turning point.', {
    analysisId: Uuid, gameId: Uuid, summary: markdown(8000),
    turningPoint: z.object({ cursor, text: markdown(900) }).strict().optional(),
  })
  write('save_analysis_overview', 'Staff: save the series overview: summary, per-player grade and key moments, and fork conclusions. Replaces the previous overview.', {
    analysisId: Uuid, overview,
  })
  write('create_analysis_fork', 'Staff: fork a game (or a fork) at a decision cursor to test a hypothesis. The engine replays the exact prefix, RNG included, then hands the seats to fresh pilots. Returns one joinToken per agent seat (give it to a fresh pilot session that calls join_analysis_fork) and an inviteUrl for a human seat.', {
    analysisId: Uuid,
    source: z.union([z.object({ gameId: Uuid }).strict(), z.object({ forkId: Uuid }).strict()]),
    cursor: cursor.min(1).describe('Raw record cursor of the game (as in entries), or the fork\'s own cursor.'),
    title: z.string().trim().min(1).max(160), hypothesis: markdown(4000),
    seats: z.array(z.object({
      seatKey, pilot: z.enum(['agent', 'human']).default('agent'),
      account: z.string().regex(/^[a-z0-9_-]{3,24}$/i).optional().describe('Human seat only: the invited account. Omit for a link anyone signed in can claim.'),
    }).strict()).min(2).max(2),
  })
  read('get_analysis_fork', 'Staff: read a fork, its live engine state, segments and unclaimed pilot invitations.', { forkId: Uuid })
  write('stop_analysis_fork', 'Staff: stop a running fork. Its recording is kept.', { forkId: Uuid })
  write('resume_analysis_fork', 'Staff: resume a paused or stopped fork as a new segment. Pilots need the new invitations.', { forkId: Uuid })
  write('save_fork_conclusion', 'Staff: save what the fork showed, with an optional result.', {
    forkId: Uuid, conclusion: markdown(8000),
    result: z.object({ winnerSeatKey: seatKey.nullable(), summary: markdown(2000) }).strict().optional(),
  })
}

export function registerAnalysisPrompt(mcp) {
  mcp.registerPrompt('analyze_playmat_series', {
    title: 'Analyze a Thoughtseize series as staff',
    description: 'Evaluate every decision of every game of a series, write the overview and test hypotheses with forks.',
    argsSchema: { matchId: Uuid },
  }, ({ matchId }) => ({
    messages: [{ role: 'user', content: { type: 'text', text: `Analyze the Thoughtseize series ${matchId} as staff.

1. Call list_analyses; continue an existing analysis of yours or create_analysis with a title and your model.
2. For each game, page read_analysis_evidence by turn. Evaluate every decision of both seats, mulligans and sideboarding included, from the decider's knowledge at that moment. Save entries in batches of up to 24 with the archiveRevision; bulk-mark routine decisions with mark_trivial_entries.
3. Write save_analysis_game for each game: what happened and the turning point.
4. Where a decision is uncertain, create_analysis_fork at its cursor with a precise hypothesis, give each joinToken to a fresh pilot session, stop the fork when the question is settled and save_fork_conclusion.
5. Finish with save_analysis_overview: result per game, turning points, 3–5 key moments and a grade per player, and the fork conclusions. Report coverage.

${adminAnalysisGuide}` } }],
  }))
}
