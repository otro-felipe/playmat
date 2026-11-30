# Admin analyses, agent forks and Explorar: technical design

Product decisions are in `DECISIONS.md` (binding). This file fixes the architecture and the contracts between the
three layers so they can be built in parallel. Paths: J = `Mage.Server/src/main/java/mage/server/`,
E = `Mage/src/main/java/mage/`, P = `ops/playtesting/product/`, M = `ops/playtesting/mcp/src/`,
W = `Mage.Web.Client/src/`.

If a contract below turns out to be impossible as written, the implementer changes it, records the change in the
"Contract changes" section at the end of this file, and keeps the other layers' expectations in mind.

## 1. Core idea: a game is (basis, inputs)

Every restore path in the engine today restarts at the start of a turn; nothing resumes mid-turn. The engine can,
however, re-run a game deterministically from its seed and its decks by replaying the raw responses of its human
seats (`E/game/trace/DecisionLog.java`, positional object refs, proven by `DecisionLogTest`; MCP agents are HUMAN
seats, so they are covered).

So a fork at any decision point is: start a new game from the source game's **basis** (seed, decks, match context),
replay the source's recorded **inputs** that happened before the fork cursor, then **hand off to live** play. The RNG
state at the hand-off is exactly the source's (decision (a)). A fork's own recording contains the same basis plus all
its inputs (replayed prefix included), so forks of forks, and resuming a paused fork after a deploy, use the very same
mechanism. No mid-turn snapshots and no Java-serialized state across deploys.

Limits, enforced with clear error codes:
- Only games recorded **after this ships** are forkable (older games have no basis/inputs). Older games can still be
  analysed; forking them returns `fork_unavailable_legacy`.
- Games with a COMPUTER seat are not forkable (`fork_unsupported_ai_seat`): Java AI search is wall-clock bounded and
  its choices are not logged.
- Cursors after an in-game rollback are not forkable (`fork_unsupported_rollback`).
- If the re-run diverges (trace hash mismatch, e.g. an engine change between the source game and the fork), the fork
  fails with `fork_diverged` and the input seq where it diverged.

## 2. Engine (Java) contract

### 2.1 Recording (all forkable games: ≥1 human seat, no COMPUTER seat)
- Every such game gets an effective seed that is known and recorded (generate one from SecureRandom when
  `gameOptions.seed` is null). Seeded behaviour of existing games must not change.
- `DecisionLog` recording (with auto-passes) is attached to every HUMAN seat of forkable games, not only Rust-AI games.
- The replay NDJSON (`J/replay/ReplayRecorder.java`) gets **protected** records that are never served to players or
  spectators:
  - First record: `{"kind":"fork-basis","version":1,"t":…,"basis":{…}}`. `basis` is opaque to product except
    `basis.seats[]` = `{seatKey, playerId, name}` (seatKey = normalized engine name, same as `game_players.engine_key`)
    and `basis.gameNumber`. It carries everything the engine needs (seed, per-seat deck lists after sideboarding, match
    options, wins so far, who chose to play first, engine fingerprint).
  - One record per consumed human response, written when the response is consumed (so its line index orders it
    against frames): `{"kind":"input","seq":n,"seat":"<seatKey>","t":…,"input":{…opaque DecisionLog entry…},
    "trace":"<state hash after applying it>","replayed":<true only for prefix inputs of a fork>}`.
- `ReplayStore.page()` native events and product `projectReplayEvent` (whitelist) must keep dropping these records
  (add tests on both sides).
- `ReplayInfo` gets `analysisFork: {forkId, segment, status}` for fork recordings (status: `ended` | `stopped` |
  `paused` | `diverged`), absent for normal games.

### 2.2 Internal HTTP (on `J/Health.java`'s loopback port 17173, product-only, same protection as existing `/internal/*`)
- `POST /internal/analysis/fork`:
  `{forkId, mode:"agent"|"sandbox", segment, basis, inputs:[input records], seats:[{seatKey}]}` → `{tableId}`.
  `inputs` is the prefix to replay (product already cut it at the cursor).
  - `agent`: creates a non-rated, no-rollback, no-spectator two-seat HUMAN table whose seats are reserved by
    seatKey. A user joins a reserved seat through the existing `roomJoinTable` RPC with a new optional parameter
    `forkSeat: "<seatKey>"` plus the table password returned by this call (`{tableId, password}`). The match starts as
    soon as both seats are filled; the prefix re-runs with clocks disabled, then play is live.
  - `sandbox`: the engine seats two internal sandbox users itself (no network session; see 2.3), starts at once, and
    records nothing (no replay file, no product rows).
- `GET /internal/analysis/fork/:forkId` → `{state:"waiting"|"replaying"|"live"|"paused"|"ended"|"stopped"|"diverged"|
  "failed", tableId, gameId, inputs:<count>, error?:{code, seq?, message}}`.
- `POST /internal/analysis/fork/:forkId/stop` → ends the fork game, recording finished with status `stopped`.
- `POST /internal/analysis/fork/:forkId/pause` → ends it with status `paused` (resumable). On JVM shutdown (deploy),
  every live agent fork is paused this way before exit; every sandbox is dropped.
- Fork and sandbox games are **excluded** from `activeGames`/`gamesRunning` in `/healthz` (so deploy drains never
  wait for them); `/healthz` adds `analysisGames`.
- Fork games never reach career, rating, stats or tournament code paths.

### 2.3 Sandbox seats (Explorar)
For `mode:"sandbox"` each seat is driven over HTTP by product on behalf of one staff browser:
- `GET /internal/analysis/sandbox/:forkId/seats/:seatKey/events?after=<seq>&waitMs=<0..25000>` →
  `{events:[{seq, method, data}], next}`: exactly the client callbacks the WebSocket would push to that seat's user
  (same JSON codec and shape as the web client's notifications), long-polled.
- `POST /internal/analysis/sandbox/:forkId/seats/:seatKey/rpc` `{method, params}` → `{result}` where `method` is one
  of the web RPC game methods a seat uses (`sendPlayerUUID`, `sendPlayerBoolean`, `sendPlayerString`,
  `sendPlayerInteger`, `sendPlayerManaType`, `gameJoin`/state refresh, concede excluded), executed as that seat.
- `DELETE /internal/analysis/sandbox/:forkId`. Sandboxes idle for 30 minutes are dropped.

## 3. Product and MCP contract

### 3.1 Data (new `P/admin-analysis.sql`, idempotent, loaded after `review-permissions.sql`)
Suggested tables (implementer may refine):
- `admin_analyses(id uuid pk, match_id → matches ON DELETE CASCADE, title, author_account_id → accounts, model,
  featured bool, revision int, overview jsonb, created_at, updated_at, deleted_at)`; at most one featured per match.
- `admin_analysis_games(analysis_id, game_id, archive_revision, summary jsonb, pk(analysis_id, game_id))`.
- `admin_analysis_entries(analysis_id, game_id, cursor, seat_key, …same fields as review_annotations…, trivial bool,
  revision, unique(analysis_id, game_id, cursor, seat_key))`.
- `admin_analysis_revisions(analysis_id, revision, at, author_account_id, model, tool, summary, payload jsonb)`:
  append-only history of every write ("versions").
- `analysis_forks(id, analysis_id, parent_fork_id null, source_game_id, source_fork_id null, source_cursor, title,
  hypothesis, conclusion, result jsonb, status, seats jsonb (pilot kind/name/model per seatKey), created_at, …)` and
  `analysis_fork_segments(fork_id, segment, object_key, checksum, status, frames, inputs)`.
- Fork recordings are archived from the replay scan into these tables (by `ReplayInfo.analysisFork`), **never** into
  `games`/`matches`/`game_players`, so stats, history and career never see them.
- Matches with at least one non-deleted analysis are exempt from history pruning (`pruneMatchHistory`).

### 3.2 Visibility
- Staff (`accounts.tournament_admin`) see every analysis.
- Otherwise an analysis is visible to whoever can see the match's replay: completed tournament pairings are public
  (anyone, signed in or not) **once the tournament has ended**; private matches are visible to their participants.
- Deleted analyses are invisible to everyone; only staff delete (soft delete).

### 3.3 HTTP API for the web client (JSON, `P/product.mjs` routes)
- `GET /api/playtesting/matches/:matchId/analyses` → `{matchId, analyses:[AnalysisCard]}` where
  `AnalysisCard = {id, title, author:{username}, model, featured, createdAt, updatedAt, revision,
  coverage:[{gameId, gameNumber, entries, complete}]}`.
- `GET /api/playtesting/analyses/:id` → `Analysis`:
  ```
  {id, matchId, title, author:{username}, model, featured, createdAt, updatedAt, revision,
   match:{format, bestOf, tournament?:{id, name, pairingId}, players:[{seatKey, name, deckName?, archetype?, wins}]},
   overview:{summary, players:[{seatKey, grade, summary, keyMoments:[{gameId, cursor, kind:"mistake"|"success", text}]}],
             forkConclusions},
   games:[{gameId, gameNumber, winnerSeatKey, result, turns, summary, turningPoint:{cursor, text}|null,
           entries:[Entry]}],
   forks:[Fork], history:[{revision, at, author, model, tool, summary}]}
  Entry = {cursor, frameCursor, seatKey, turn, actionKind, actionText, actionCard, assessment, category, confidence,
           rationale, benefit, risk, retrospective, trivial, alternatives:[…], opponentResponses:[…], sources:[…]}
  Fork = {id, parentForkId, sourceGameId, sourceForkId, sourceCursor, title, hypothesis, conclusion, status,
          seats:[{seatKey, name, pilot:{kind:"agent"|"human", name, model}}], result:{winnerSeatKey, summary}|null,
          frames, createdAt, updatedAt}
  ```
  `category` uses the stored categories (`brilliant, best, good, acceptable, inaccuracy, blunder, equivalent,
  insufficient, unrated`), so `W/app/replay/ReplayDecision.tsx` `ReviewRating` icons/colours apply. Summaries are
  Markdown. Mulligan and sideboard decisions are ordinary entries (`actionKind` tells them apart).
- `GET /api/playtesting/analyses/:id/games/:gameId/frames?start&count` and
  `GET /api/playtesting/analyses/:id/forks/:forkId/frames?start&count` → `{total, events:[Frame]}`:
  `Frame = {cursor, t, view?, log?, hands?: Record<playerId, Record<cardId, CardView>>,
  knowledge?: Record<playerId, {lookedAt?, revealed?, topCard?}>}`. `view` has the same public shape as the private
  replay page (`projectReplayEvent`), `hands` holds every seat's hand and `knowledge` what each seat privately knows at
  that frame (the "reveal" toggle shows the union). For a fork, events start at the fork point; the first event
  carries `origin:{gameId|forkId, cursor}`, and cursors are the fork's own (segments concatenated).
- `analysisCount` (and `featuredAnalysisId`) is added to the history match rows (`/api/playtesting/matches`) and to
  tournament pairings, so the UI can show the Análisis button only when there is something.
- Staff only (browser session): `POST /api/playtesting/analyses/:id/featured {featured}`,
  `DELETE /api/playtesting/analyses/:id`.
- Explorar, staff only: `POST /api/playtesting/explore {gameId?|forkId?, analysisId?, cursor}` →
  `{sessionId, gameId, seats:[{seatKey, playerId, name}]}`;
  `GET /api/playtesting/explore/:sessionId/seats/:seatKey/events?after&waitMs` and
  `POST /api/playtesting/explore/:sessionId/seats/:seatKey/rpc` (proxies of 2.3, with the staff check);
  `DELETE /api/playtesting/explore/:sessionId`.

### 3.4 MCP tools (staff agents only)
New OAuth scope `analyses:manage`, granted exactly like `tournaments:manage` (canonical `mcp_<username>` account of a
`tournament_admin`), re-checked on every call. Tools:
- `list_analyses {matchId}`, `get_analysis {analysisId}`, `create_analysis {matchId, title, model}`,
  `delete_analysis`, `set_featured_analysis`.
- `read_analysis_evidence {gameId|forkId, cursor?, count?, turn?, scope:"seat"|"full", seatId?}` (any match, staff).
- `save_analysis_entries {analysisId, gameId, archiveRevision, entries:[entry schema of save_review_annotations +
  trivial?]}` (upsert by cursor+seat, `expectedRevision` optimistic concurrency, batch ≤24, same normalisation rules).
- `mark_trivial_entries {analysisId, gameId, cursors?:[…], fromCursor?, toCursor?}` (bulk).
- `save_analysis_game {analysisId, gameId, summary, turningPoint?}` and `save_analysis_overview {analysisId,
  overview}`.
- `create_analysis_fork {analysisId, source:{gameId}|{forkId}, cursor, title, hypothesis, seats:[{seatKey,
  pilot:"agent"|"human"}]}` → `{forkId, status, invitations:[{seatKey, kind, joinToken|inviteUrl}]}`.
  `get_analysis_fork`, `stop_analysis_fork`, `resume_analysis_fork`, `save_fork_conclusion {forkId, conclusion,
  result?}`.
- Pilots (fresh sessions, ordinary `play` scope) join a fork seat with `join_analysis_fork {joinToken}` and then play
  with the usual tools; they see only their seat. Human invitations use the existing human invitation flow and land
  in the normal game screen.
- A new guide `admin-analysis` (Markdown in `ops/playtesting/mcp/guides/`) and a prompt `analyze_playmat_series`
  describe the workflow: load the series, evaluate every decision of every game (bulk-mark trivials), grade from the
  decider's knowledge at the time, write per-game summaries and the overview, run forks to test hypotheses and write
  their conclusions. Strategy guidance stays in the canonical strategy guide.

## 4. Web client
- Entry points: an **Análisis** button next to Replay in history (`W/app/history/PracticeMatchRow.tsx`,
  `HistoryScreen.tsx` `MatchRow`) and tournament pairings (`W/app/tournaments/TournamentPairings.tsx`), shown when
  `analysisCount > 0`.
- Routes (public, no sign-in needed, lazy): `/matches/:matchId/analyses` (list, featured first),
  `/analyses/:analysisId` (series overview), `/analyses/:analysisId/games/:gameId` (per-game analysis; `?cursor=`,
  `?fork=`), `/explore` (staff, `?gameId|forkId&cursor`).
- Per-game analysis: board (reuse `MatchStage` in replay mode / `ProjectedBoard`), the evaluation of the selected
  decision (reuse `ReplayReviewPanel` pieces), and a **lichess-style move tree**: the main line of decisions with
  their rating icon/colour, collapsed trivial runs, fork branches nested at their source cursor (forks of forks nested
  deeper), branch markers on the scrubber, keyboard navigation. Toggle between the analysis replay and the clean
  replay (existing screens). "Reveal" toggle = union of all seats' knowledge.
- Series overview: per-game result, turning point, key moments per player, grade per player, fork conclusions,
  coverage, author/model, revision history.
- Explorar (staff only): from any cursor of a public replay or of an analysis, start a sandbox and play both seats with
  the live game UI: one `GameSession` per seat fed by the sandbox events endpoint, the stage follows the seat that must
  act (manual switch available), both hands visible. Nothing is saved; leaving or restarting from another cursor
  deletes the session.
- i18n: every string in `en/*.ts` and `es.ts`. Desktop only.

## Contract changes
(Implementers: record any change to the contracts above here, with the reason.)

### Product + MCP (recorded by the product implementer)
- **Engine calls** (`P/admin-analysis.mjs` `createAnalysisEngine`): every request carries `x-playmat-internal: analysis`.
  `POST /internal/analysis/fork` must answer `{tableId, password, roomId}` (`roomId` is needed for the human
  invitation row; a sandbox may also return `gameId`, otherwise product polls `GET …/fork/:id` for `gameId`). Errors are
  read from `{error:{code, message, seq?}}` (or a top-level `code`); a 4xx with a code is surfaced to staff as 409 + code.
- **Agent pilot join**: `join_analysis_fork` calls `roomJoinTable` with `forkSeat` as the positional parameter right after
  `password`: `rpc.call('roomJoinTable', '', roomId, tableId, userName, 'HUMAN', 1, deck, password, forkSeat)`. The deck
  is a placeholder `{name:'Analysis fork', cards:[], sideboard:[]}`; the engine must take the seat's deck from the basis
  and ignore it. The joining user name is the pilot's own engine name, not the original player name.
- **Human seat**: product inserts an ordinary `invitations` row (`mode='friend'`, `creator_key='mcp_<staff username>'`,
  invitee = the named account, or unlisted when no `account` is given) for the fork table, with new columns
  `analysis_fork_id`/`analysis_fork_seat`. Invitation views (`GET /api/playtesting/invites/:tableId`, claim) gain
  `analysisFork:{forkId, seatKey}`; the web join flow must pass that `seatKey` as `forkSeat` to `roomJoinTable` with the
  claimed password. The engine should admit fork seats by password + `forkSeat` (the table has no human host for
  `/internal/invites` admission). `create_analysis_fork` seats accept an optional `account` for a human seat; at most one
  human seat per fork.
- **Fork cursors**: a fork's own timeline is, for each archived segment in order, the records after the last input with
  `replayed:true` (or after `fork-basis` when there is none). A fork-of-fork cursor maps to (segment, raw index) and
  replays that segment's inputs with raw index < it. Resume replays every input of the last archived segment.
- **Fork recordings in the scan**: any staged file whose ReplayInfo has `analysisFork` is archived to
  `analysis-forks/v1/<forkId>/<segment>/<sha>.ndjson.gz`; product reads `tableId`, `matchId`, `gameId`, `winner`,
  `result`, `reviewVersion`. An interrupted (`.part`) fork recording is archived as `paused`. A `.match.json` whose
  `matchId` is a fork segment's match is consumed without a `matches` row and releases its pilots' table reservations.
  A segment archived as `paused` (deploy) is auto-resumed by product with fresh invitations (`get_analysis_fork`).
- **HTTP additions** (all JSON errors may carry `code`): `Entry` also has `revision`, `assessment` and optional
  `decisionEvidence`; `games[]` may carry `archiveRevision`; frames responses are `{gameId|forkId, total, start, events}`
  (fork responses also carry top-level `origin`); tournament pairings with analyses also carry `analysisMatchId` (the
  match to open `/matches/:matchId/analyses`). `POST /featured` and `DELETE` accept a staff browser session or the staff
  MCP connection. Explore RPC accepts `sendPlayerUUID|Boolean|String|Integer|ManaType`, `sendPlayerAction`, `gameJoin`,
  `gameRefresh` (the engine must still refuse a CONCEDE action). Sandboxes are per staff account, at most 3 live.
- **MCP-only product routes** (staff connection with `analyses:manage`, rechecked against the OAuth connection on every
  call): `POST matches/:id/analyses`, `POST analyses/:id/games/:gameId/entries`, `POST …/trivial`,
  `PUT analyses/:id/games/:gameId`, `PUT analyses/:id/overview`, `POST analyses/:id/forks`, `GET analysis-evidence`,
  `GET|POST analysis-forks/:forkId[/stop|/resume|/conclusion]`, and `POST analysis-forks/join` (any `play` agent with a
  token).

### Web (recorded by the web implementer)
- **Explore events**: the first poll omits `after` (product reads it as 0), later polls send the previous page's `next`.
  The web client assumes event `seq` starts at 1, so `after=0` means "from the start". Events without `objectId` are
  delivered as events of the sandbox `gameId`; `messageId` falls back to `seq`; a `state` header (patches) is honoured.
- **Explore rpc**: `{method, params}` where `params` is the exact positional array the WebSocket JSON-RPC call would
  send, including the `''` session placeholder (e.g. `sendPlayerBoolean` → `[gameId, '', true, null, null]`).
  `sendPlayerAction` is forwarded (GameSession needs it for mana auto-payment and pass-until actions); the client
  refuses `CONCEDE` itself, and the engine must refuse it too. The live client's `gameResync`/`gameStateResync` are
  sent as `gameRefresh` with the same positional params (`[gameId, '']`).
- **Explore seats**: a seat's `playerId` may be `null`; the web client then takes it from the seat's own view
  (`GameView.myPlayerId`), so the engine's views for a sandbox seat must carry `myPlayerId`.
- **Pairings**: the Análisis button uses `analysisMatchId ?? matchId`.
- **Tournament replay Explorar**: the staff Explorar button in `/tournaments/:id/pairings/:pairingId/replay` needs the
  frame snapshot (`…/replay?gameId&frame`) to carry the frame's event `cursor`; until product adds it the button stays
  hidden there (it is available from the private replay and from the analysis view).
- **MatchStage**: in play mode the stage now draws an opponent's `replayHands` (only Explorar passes them), so Explorar
  shows both hands while a seat plays.
- **Fork seat join (human invitation)**: when the invitation view or claim carries `analysisFork`, the web join flow
  skips the deck picker and calls the raw `roomJoinTable` RPC with the claimed password and `forkSeat = seatKey` right
  after it, with the placeholder deck `{name:'Analysis fork', cards:[], sideboard:[]}` (the generated API has no
  `forkSeat` parameter yet; once regenerated the call can move to `api.roomJoinTable`).
- **Tournament replay frames**: each frame from `GET /api/playtesting/tournaments/:id/pairings/:pairingId/replay?gameId&frame=`
  now carries `cursor`, the raw record index of that frame in the archived game (the cursor space of analysis entries,
  `create_analysis_fork` and `POST /api/playtesting/explore`). Protected records still never appear in frames.

### Engine (recorded by the engine implementer)
- **Internal HTTP**: every `/internal/analysis/*` request needs `X-Playmat-Internal: analysis` and no `Origin` (else
  403). `POST /internal/analysis/fork`, `GET …/fork/:forkId`, `POST …/stop`, `POST …/pause` and
  `DELETE /internal/analysis/sandbox/:forkId` all answer the same fork view:
  `{forkId, mode, segment, state, tableId, roomId, gameId, password (agent only), inputs, prefixInputs,
  seats:[{seatKey, name, joined, playerId}], error?}`. Posting the same `forkId` + `segment` again while it runs returns
  the same view; another segment while it runs is `409 fork_active`. States are as in 2.2, plus `failed` (its game could
  not start). Errors are `{error:{code, message, seq?}}`: `invalid_request` 400, `fork_not_found` 404,
  `fork_unavailable_legacy` 422, `fork_unsupported_ai_seat` 422, `fork_unsupported_multiplayer` 422 (not two seats),
  `fork_unsupported_start` 422 (a recovery-resumed, puzzle or Rust-hosted start), `fork_unsupported_rollback` 422 (with
  the `seq` of the rollback), `fork_active` 409, `sandbox_closed` 409, `engine_unavailable` 503, `fork_failed` 500. A
  diverged fork's view has `state:"diverged"` and `error:{code:"fork_diverged", seq, message}`.
- **fork-basis**: written first in every recording of a game with a human seat. A game that can't be forked gets
  `{version:1, unsupported:"<code above>", sourceGameId, matchId, gameNumber, seats:[{seatKey, playerId, name, human}]}`
  (product can refuse it without calling the engine). A forkable basis is
  `{version:1, engine:{stateFingerprint, commit}, sourceGameId, matchId, gameNumber, seed:"<64-bit as a string>",
  chooserSeat:<int|null>, seats:[{seatKey, playerId, name, wins, deck, userData}], match:{…rules…}}`. Seeds the server
  chooses for this are not announced in the game log.
- **input records**: `input` is `{seat, target?, bool?, int?, string?, manaType?, manaPlayer?}` for an answer, or
  `{seat, action, target?|string?}` for an action kept in its place: a `PlayerAction` name (pass-until F-keys, mana
  payment modes, trigger order, automatic answers, hold priority), `UNDO`, `ROLLBACK` (seat -1, record `seat:null`) or
  `HAND_OFF` (a fork went live: the seat gets its pilot's settings). `trace` is the state hash when the input is taken,
  before it applies (state fingerprint + random generator position), `null` for actions. Input records are written past
  the 20,000-event cap. `seq` is the index in the game's own log, from 0, contiguous.
- **A fork's recording**: while it replays its prefix only input records are written (`replayed:true`; no frames, log
  lines, prompts or decision evidence). Then one `HAND_OFF` input per seat (`replayed:false`), then a protected
  `{"kind":"fork-live","t":…,"seq":<prefixInputs>}` marker, then the fork's first frame. Product's "after the last
  `replayed:true` input" rule holds. `ReplayInfo.analysisFork` is `{forkId, segment, status, mode:"agent",
  seats:[{seatKey, playerId, name}], prefixInputs, divergedSeq?}` (`status`: `ended|stopped|paused|diverged`, or
  `failed`). A fork's recording always has `reviewVersion: 2` (every seat's evidence), no `.active.json`, no spectator
  broadcast; the fork's match still gets its `.match.json`. Fork recordings are left out of the native replay list.
- **roomJoinTable `forkSeat`**: optional 9th parameter (index 8, after `password`). With it, the user takes that seat
  key's reserved seat with the fork's password; the deck parameter is ignored (any object); joining the same seat again
  answers `true`; ordinary joins of a fork table are refused. Pilots' player names are their own user names.
- **Sandbox**: `POST …/fork` with `mode:"sandbox"` answers once the game runs, with `gameId` and each seat's
  `playerId` (sandbox players carry the original seat names). Events page:
  `{events:[{seq, method, objectId, messageId, data}], next, gap?, closed?, forkState}` (`gap`: messages after `after`
  were dropped, rejoin; at most 2000 kept per seat). RPC `params` may be an object (`{data, playerId, action}`) or the
  WebSocket call's positional array with the `''` session placeholder. Methods: `sendPlayerUUID|String|Boolean|Integer|
  ManaType`, `sendPlayerAction` (CONCEDE, ROLLBACK_TURNS and hand permissions are refused, 400), and
  `gameJoin|gameRefresh|gameResync|gameStateResync` (sends `GAME_INIT` and the open question again). Answer `{result}`.
- **Forks have no clocks and no idle timeout**, one game (`winsNeeded` 1); the game's end ends the fork (`ended`). On
  JVM shutdown agent forks are paused and sandboxes dropped; product resumes from the paused recording.
- **Human seats in a fork**: a browser plays a fork seat only when product's `/internal/human-seat/manual` answers 200
  for the fork's table (the same check as other product tables).
- `/healthz` `analysisGames` is an integer; the health listener now runs on a thread pool (long polls don't block it).

### Integration (recorded by the integration engineer, verified on the packaged stack)
- **Fork cursor = before the decision.** The engine writes a seat's input records before the `action` record they
  produce, so a cursor naming an `action` record (every analysis entry's `cursor`) now cuts the prefix at the first
  input of the deciding seat's contiguous run of answers before it (frames, logs and draws in between are skipped;
  another seat's input or an earlier action ends the run). Any other cursor (a frame, a log line, an input) keeps the
  inputs strictly before it (`P/admin-analysis.mjs` `decisionCut`). Applies to `create_analysis_fork`, forks of forks
  and `POST /api/playtesting/explore`. Before this, forking at an entry replayed the decision itself.
- **Fork segments map back to the source seats.** Every segment is its own engine game (new player IDs, pilot user
  names). Product stores `ReplayInfo.analysisFork.seats` per segment (`analysis_fork_segments.seats`) and rewrites a
  segment's non-protected records to the source seats' player IDs and names when a fork is read (frames, evidence,
  fork-of-fork prefixes). Fork frames therefore show the original player names, and `hands`/`knowledge` are keyed by
  the source player IDs across segments.
- **Explorar seats** carry the sandbox game's own `playerId`s (from the engine's sandbox answer), never the source
  game's; `null` only when the engine did not report them.
- **Resume after deploy** runs from the archive scan (`forkArchive.resumePaused`). A fork still `waiting` for its
  pilots when the engine restarted has no recording; product starts that segment again from the same prefix with
  fresh invitations (the old tokens and the old human invitation are cancelled).
- **Fork tables by ID.** Fork tables stay out of the lobby list; `roomGetTableById` now finds them, and the web join
  flow always looks up an `analysisFork` invitation's table by ID (named invitees included). `/internal/human-seat/manual`
  needs no fork-specific handling: a fork table has no `human_match_seats` row, so an enabled account's browser seat is
  allowed, and the seat itself is admitted only with the claimed password + `forkSeat`.
- The web fork join uses the regenerated `api.roomJoinTable(…, password, forkSeat)`.
