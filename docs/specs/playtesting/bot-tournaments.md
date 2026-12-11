# Ruleset bot tournaments

## BOT-AC-001 — A blind first round starts when registration is open and all seats are filled

An administrator can prepare a Pioneer tournament with a fixed seat count, format, and number of series per pair. Only admin accounts participate in the pilot. Each owner registers a version of their own bot. Draft and open entries are sealed from other owners. Opening a full draft, or filling the last seat in an open tournament, atomically freezes the registered versions, exposes the roster and creates precisely one job for each planned series. Games one start with the opponent archetype hidden. Later games reveal it before sideboarding.

## BOT-AC-002 — Owners publish validated immutable versions

A bot has a declared archetype. A version contains a Pioneer main deck, sideboard and ruleset. Invalid or unsupported versions are rejected. A failing validation leaves earlier versions unchanged. OAuth writes require the approved account connection and its capability. A profile credential and a different bot owner cannot read or edit a private bot. Tournament creation and opening require tournament administration consent for OAuth clients.

## BOT-AC-003 — Durable checkpoints and scheduled rounds

A worker can lease a series only when its engine revision matches the tournament. A worker on a different revision leaves the series pending and does not consume a lease attempt. A leased worker publishes independently retrievable replay pages and commits each game once. A replacement worker resumes from completed checkpoints. Expired leases cannot amend published results. Finishing every series in a trial round starts a ten-minute preparation window. At the deadline the next round freezes the latest valid version from that window or carries forward the version already in play. The same policy drives the second trial round and the final. A failed technical series stops the round without scoring it. The failed pilot remains in public history and the administrator may create a replacement draft.

## BOT-AC-004 — Public replay and final standings

The public viewer can retrieve frozen decks and rulesets, the game index and immutable compressed pages while jobs run. A public download resolves a page through a tournament game manifest. Clients may request `includeDownloadUrls=1` on a completed game manifest to get short-lived direct object links on the available pages. Signed manifests are uncached and preserve the stable download paths as fallbacks. The trial rounds do not change final standings. Final standings use series victories per confrontation with a 49.9–50.1% inclusive draw band, followed by the head-to-head minitable for tied bots. Ties remaining after the minitable share a place.

## BOT-AC-005 — Read only the frozen round details needed for review

The round endpoint and `get_bot_tournament_round` accept optional `view` (`full` or `summary`) and `botId` arguments. The default full view retains the existing response. The summary includes the round settings, pairings and frozen version metadata. It omits deck lists and rulesets. A bot ID filters only the version list, leaving round settings and pairings intact. A valid ID without a frozen version in this round returns not found. Scoped reads follow the same rules for sealed rounds as the default view.

## BOT-AC-006 — Ordered replay publication with bounded buffering

The worker publishes the first replay page before consuming the next capture record. For subsequent pages it may assemble one page while one earlier page is compressing or publishing. Each object upload and page registration finishes before publication of the following page begins. Cursors, page boundaries and hashes retain their deterministic ordering. The game checkpoint waits for publication of all pages. On an invalid capture, a failed write or a lost lease, the worker drains its active page publication and returns without committing a game.

## BOT-LOCAL-AC-001 — Import a completed local tournament

An authorized administrator can publish each game's outcome from a completed local Pioneer BO3 tournament. Version 1 accepts three rounds and results alone. The server validates the round-robin schedule and series outcomes, recomputes standings, and records or reuses bots owned by the authenticated account. A repeated upload with the same local tournament ID and content returns the original publication. A different result for that ID is rejected. The imported tournament is marked as local and creates no simulation jobs.

## BOT-LOCAL-AC-002 — Attach and review a local replay

After a results import, the uploading account can attach the locally captured spectator timeline for each game. The server validates bounded gzip pages, cursor order and checksums before publishing the entire game replay. A repeated attachment with the same content returns success. The same web viewer can inspect both hands and the rules recorded in each game. Pending attachments leave the game outcome available while the replay link is unavailable. Public replay pages use the same retrieval paths as server-run tournaments. Exact simulation input stays in the local tournament archive.

## BOT-LOCAL-AC-003 — Publish more rounds with donated snapshots and opening-hand evidence

A version 2 import accepts up to nine consecutive completed rounds and scores only the last as the final. A round can include one published snapshot per bot. Each snapshot contains the main deck, sideboard and ruleset that played that round. The server reuses immutable version IDs for identical contents and publishes round-specific versions through the existing full and summary reads. Series and replay IDs keep the same format. The tournament index includes the names and archetypes of all first-place finishers, including shared winners.

Version 2 can include per-card, per-bot and per-opponent counts for wins, losses and draws with and without the card in the kept opening hand after mulligans. Known evidence cannot exceed the completed game outcomes at that scope, and the remaining observations are reported as unknown. The public round card-winrates endpoint accepts the bot, optional opponent, limit and a cursor tied to that scope. Rates describe the sample and can vary with the strategy or deck version.

## BOT-LOCAL-AC-010 — Import an expanded local round robin

Local imports support up to 16 bots, 120 BO3 series per pairing and 40,000 total BO3 series in one request. The public proxy and the results endpoint both accept at most 20 MiB of JSON for the import. Four rounds of 13 bots produce 37,440 series. Online tournament creation retains its roster and pairing limits.

## BOT-CHALLENGE-AC-001 — Play a frozen imported bot

A bot with a version donated from the final round of a published local tournament has a public challenge. The challenge can select that exact version. The visitor supplies a pasted Pioneer deck. A signed-in visitor can select a saved Pioneer deck from the library they can read. The server validates the challenger’s deck and instantiates the bot’s immutable main deck, sideboard, optional companion and ruleset. The database receives no challenge results or game actions.

The running game uses a short-lived, scoped browser cookie. Every accepted action names the currently visible decision ID and one of its offered option IDs. The game shows the human seat’s view and legal options. Stale decisions and foreign sessions are rejected. Capacity is bounded and an idle, finished or closed game releases its process.

## BOT-CHALLENGE-AC-002 — Continue through the Rust engine

The product spawns the local Rust solving-engine binary in challenge mode. The engine receives the frozen deck and ruleset and the visitor’s deck. The product advances the game through its JSON lines protocol and projects its responses into the browser challenge. Its timeout, response bounds and exit handling protect the product if the engine fails.

| Scenario | Integration coverage |
| --- | --- |
| BOT-AC-001, BOT-AC-002 | `ops/playtesting/product/bot-tournaments.test.mjs` — prepares sealed entries and starts the complete roster once |
| BOT-AC-003 | `ops/playtesting/product/bot-tournaments.test.mjs` — a worker on a different revision keeps the first attempt available to the pinned worker |
| BOT-AC-003, BOT-AC-004 | `ops/playtesting/product/bot-tournaments.test.mjs` — resumes a lease, opens the preparation windows and scores the final |
| BOT-AC-001, BOT-AC-002, BOT-AC-004 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — HTTP admin consent, sealed entries and integrity-checked public replay delivery |
| BOT-AC-003, BOT-AC-004 | `ops/playtesting/bot-worker/native-worker.test.mjs` — original Rust capture and independent worker recovery of an official BO3 |
| BOT-AC-001, BOT-AC-003 | `ops/playtesting/product/bot-tournaments.test.mjs` — permits a replacement pilot after a terminal technical failure |
| BOT-AC-005 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — bounds public round details while preserving frozen versions and sealed rounds |
| BOT-AC-005 | `ops/playtesting/mcp/test/bot-tournaments.test.mjs` — forwards optional frozen round summary and bot scopes to Product |
| BOT-AC-006 | `ops/playtesting/bot-worker/replay.test.mjs` — preserves first-page availability, bounds read-ahead, waits for the final write and drains failures |
| BOT-LOCAL-AC-001, BOT-LOCAL-AC-002 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — publishes local results under the uploader, retries safely and retrieves verified replay pages |
| BOT-LOCAL-AC-010 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — checks the proxy and product body limits, validates a four-round local import with 13 bots and 120 series per pairing, upgrades legacy constraints twice and verifies idempotent publication |
| BOT-LOCAL-AC-003 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — imports six rounds with frozen versions, final winners and paginated card evidence |
| BOT-CHALLENGE-AC-001 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — anonymous deck, browser isolation, capacity, legal actions and cleanup |
| BOT-CHALLENGE-AC-002 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — reads a saved deck and answers real Rust prompts with `PLAYMAT_TEST_CHALLENGE_ENGINE` |
