# Ruleset bot tournaments

## BOT-AC-001 — A blind first round starts when registration is open and all seats are filled

An administrator can prepare a Pioneer tournament with a fixed seat count, format, and number of series per pair. Only admin accounts participate in the pilot. Each owner registers a version of their own bot. Draft and open entries are sealed from other owners. Opening a full draft, or filling the last seat in an open tournament, atomically freezes the registered versions, exposes the roster and creates precisely one job for each planned series. Games one start with the opponent archetype hidden. Later games reveal it before sideboarding.

## BOT-AC-002 — Owners publish validated immutable versions

A bot has a declared archetype. A version contains a Pioneer main deck, sideboard and ruleset. Invalid or unsupported versions are rejected. A failing validation leaves earlier versions unchanged. OAuth writes require the approved account connection and its capability. A profile credential and a different bot owner cannot read or edit a private bot. Tournament creation and opening require tournament administration consent for OAuth clients.

## BOT-AC-003 — Durable checkpoints and scheduled rounds

A leased worker publishes independently retrievable replay pages and commits each game once. A replacement worker resumes from completed checkpoints. Expired leases cannot amend published results. Finishing every series in a trial round starts a ten-minute preparation window. At the deadline the next round freezes the latest valid version from that window or carries forward the version already in play. The same policy drives the second trial round and the final. A failed technical series stops the round without scoring it. The failed pilot remains in public history and the administrator may create a replacement draft.

## BOT-AC-004 — Public replay and final standings

The public viewer can retrieve frozen decks and rulesets, the game index and immutable compressed pages while jobs run. A public download resolves a page through a tournament game manifest. Clients may request `includeDownloadUrls=1` on a completed game manifest to get short-lived direct object links on the available pages. Signed manifests are uncached and preserve the stable download paths as fallbacks. The trial rounds do not change final standings. Final standings use series victories per confrontation with a 49.9–50.1% inclusive draw band, followed by the head-to-head minitable for tied bots. Ties remaining after the minitable share a place.

| Scenario | Integration coverage |
| --- | --- |
| BOT-AC-001, BOT-AC-002 | `ops/playtesting/product/bot-tournaments.test.mjs` — prepares sealed entries and starts the complete roster once |
| BOT-AC-003, BOT-AC-004 | `ops/playtesting/product/bot-tournaments.test.mjs` — resumes a lease, opens the preparation windows and scores the final |
| BOT-AC-001, BOT-AC-002, BOT-AC-004 | `ops/playtesting/product/bot-tournaments-http.test.mjs` — HTTP admin consent, sealed entries and integrity-checked public replay delivery |
| BOT-AC-003, BOT-AC-004 | `ops/playtesting/bot-worker/native-worker.test.mjs` — original Rust capture and independent worker recovery of an official BO3 |
| BOT-AC-001, BOT-AC-003 | `ops/playtesting/product/bot-tournaments.test.mjs` — permits a replacement pilot after a terminal technical failure |
