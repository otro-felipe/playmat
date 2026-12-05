# Ruleset tournament MCP

## BTM-001 — Owner and organizer scopes

An authorized account connection can create bots, publish immutable bot revisions and enroll its own bots using the library grant. During the pilot the product enforces admin participation and bot ownership. The tournament management grant is required to create a draft or open its enrollment. A profile connection cannot use account-level operations. Creating a draft leaves round one unqueued.

- BTM-AC-001: A fresh MCP session advertises the correct grants. A profile connection and an account lacking the library grant cannot send a version to the product.
- BTM-AC-002: The connector forwards a valid frozen version and preserves safe product validation errors. A tournament draft and enrollment are distinct operations.

## BTM-002 — Public official evidence

An authenticated MCP reader can retrieve public tournaments, frozen round configuration and a paginated game manifest. One replay request returns the manifest and download references, not compressed bytes. The public website supports anonymous viewing.

- BTM-AC-003: A reader can page official games and request replay or trace references for one game without a management grant. A live cursor is provisional.
- BTM-AC-004: A reader can retrieve the exact reproduction input of a game from a finished round. The request includes the original worker's live replay mode and display identity. The MCP returns the full signed 64-bit seed as decimal text and refuses requests for rounds that are still active.
- BTM-AC-005: A reader can analyze verified local downloads for one bot and frozen round. The report distinguishes selected rules, effective exclusions and fallback. It counts prompts, distinct games and distinct series and exposes bounded examples with exact game, page and decision IDs. The report displays coverage for the downloaded sample.
- BTM-AC-006: A reader can request the first traced public archetype inference for both seats in downloaded game-one replays. The report cites the inference turn, decision and public evidence, distinguishes absent inference from absent profile telemetry, and ignores declared archetypes.
- BTM-AC-007. The local report counts engine-observed spell mana attempts, canceled payments, distinct games and distinct series independently of priority rule activations. A reader can page cancellation evidence from full and decisions-only downloads. Rule filters require a traced priority link. Older replays without terminal payment evidence contribute no recorded attempts.

The scenarios reference the matching test names in [the transport suite](../../ops/playtesting/mcp/test/bot-tournaments.test.mjs) and [the analysis suite](../../ops/playtesting/mcp/test/analyze-bot-rules.test.mjs).
