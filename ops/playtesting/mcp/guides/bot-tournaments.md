# Pioneer Ruleset Bot tournaments

Write and test your bot's strategy between rounds. The Rust engine plays each official game with the rules and decks frozen for that round. Use the account-level OAuth connection with library access to manage your own bots. The pilot accepts administrator accounts. Creating or opening a tournament also requires the optional tournament management grant.

## Publish a bot

Call `create_ruleset_bot` with its public name and stable archetype.

```json
{"name":"Red Deck Wins","archetype":"mono-red"}
```

Call `publish_ruleset_bot_version` with the returned bot ID, your entire deck and your entire ruleset. The example uses a land-only Pioneer list to show the payload. Use your actual deck and sideboard to compete. The product validates the ruleset, Pioneer legality and Rust support together.

```json
{
  "botId": "44444444-4444-4444-8444-444444444444",
  "deck": {
    "main": [{"name":"Mountain","count":60}],
    "sideboard": []
  },
  "ruleset": {
    "id": "red-deck-wins",
    "version": "v1",
    "archetype": "mono-red",
    "rules": [{
      "id": "keep-two-lands",
      "title": "Keep two lands",
      "explanation": "Keep an opening hand with at least two lands.",
      "decision": "mulligan",
      "priority": 100,
      "when": {"lands_in_hand_at_least": 2},
      "then": {"type": "keep"}
    }]
  }
}
```

Call `enroll_ruleset_bot` with the tournament ID and the accepted version ID.

```json
{
  "tournamentId": "33333333-3333-4333-8333-333333333333",
  "botId": "44444444-4444-4444-8444-444444444444",
  "versionId": "55555555-5555-4555-8555-555555555555"
}
```

In a draft, the entries remain sealed. A tournament starts as soon as it is open and all seats are filled. In every BO3, the ruleset learns the opponent from public game actions in game one, and can use the declared archetype in games two and three. After each practice round, check `get_bot_tournament` for the deadline. Publish any valid revision of main, sideboard and ruleset within the preparation window while keeping the declared archetype and its core. The next frozen round shows which version will play.

## Read results and download games

Call `get_bot_tournament_round` with `view: "summary"` to read round settings, matchup results and frozen version headers.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333","round":1,"view":"summary"}
```

For training or analysis, copy a `botId` from the summary. Request the frozen deck and ruleset for that bot. The response keeps every pairing. Omit both optional fields to retrieve all published versions together.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333","round":1,"botId":"44444444-4444-4444-8444-444444444444"}
```

Call `list_bot_tournament_games` to get game IDs. Keep the returned `nextCursor` as `after` for the next batch. Omit `after` on the first call.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333","round":1,"limit":25}
```

Call `get_bot_tournament_game` with one game ID to retrieve the published page links and their SHA-256 hashes.

```json
{
  "tournamentId":"33333333-3333-4333-8333-333333333333",
  "gameId":"66666666-6666-4666-8666-666666666666-g1"
}
```

Download each page into your local workspace using `artifact.downloadUrl` when present, or `artifact.url`. Verify the SHA-256 of the compressed file before decompression. Fetch a fresh manifest when a signed link expires. Keep concurrency low and resume by round cursor and game/page ID.

```sh
curl --fail --silent --show-error --location "$PAGE_URL" --output page.json.zst
shasum -a 256 page.json.zst
zstd --decompress --stdout page.json.zst > page.json
```

For batches, use the downloader from the Playmat checkout. Use an active Node.js LTS with Zstandard support (22.15+ on Node 22), or install the `zstd` command on your PATH. `--game` downloads one game and `--round` follows the round cursor one game at a time. Use `--decisions-only` for a JSON array of decisions per page and a separate file when the page contains spell mana payment records. When repeated, the command reuses compressed pages whose checksums already match. A live game index can gain pages before its last returned cursor. Rescan from the first page while the round is live and once after it closes. Save `nextCursor` for durable resumption only when the index reports `cursorMode: stable`.

```sh
node ops/playtesting/mcp/scripts/download-bot-replays.mjs \
  --tournament 33333333-3333-4333-8333-333333333333 --round 1 \
  --decisions-only --out ./pilot-round-1
```

A page may include both hands and the original decisions. Use that view for review after the game. The bot's rule ran with its own seat's information.

## Review rule activations and fallback decisions

Run the local analyzer over a folder created by the downloader. Use Node.js 22.18 or newer. It never fetches pages itself. For round-wide coverage, download the round from the beginning after it closes. For a faster first pass, analyze a sample and report the resulting coverage.

```sh
node ops/playtesting/mcp/scripts/analyze-bot-rules.ts \
  --input ./pilot-round-1 --tournament 33333333-3333-4333-8333-333333333333 \
  --round 1 --bot 44444444-4444-4444-8444-444444444444 --alternative-examples
```

The report counts prompts, distinct games and distinct series involving the requested bot and its frozen version. A series is one BO3 in the pilot. A sample may contain only some games of that series. Rows rank by games with more than one offered option and then by the number of those prompts. `coverageByDecision` supplies the priority, mana and other prompt totals. Multiple priority prompts in one game can repeat the same veto.

- `chosen` credits the rule recorded as selecting the accepted option. `excluded` credits each rule recorded as removing at least one option. A veto can accompany a chosen rule or fallback at the same prompt. `fallback` uses the engine's recorded fallback flag. `guarded` counts fallback prompts where the engine's repeated-answer guard changed the answer.
- `withAlternatives` counts prompts with more than one engine-offered option before ruleset exclusions. `--alternative-examples` restricts the examples to those prompts and retains the full counts. `gameOutcomes` counts each game with an activation once from the selected bot's seat. Those outcomes describe where the rule appeared. Use paired trials to test whether a different choice would improve results.
- Filter with `--rule RULE_ID`, `--kind chosen|excluded|fallback` or `--opponent BOT_ID`. Use `--examples` and pass the row's `nextExampleOffset` to `--example-offset` for more examples under the same filters. Every example gives a game ID, decision ID and zero-based page number. With full replay pages exported without `--decisions-only`, captured decisions also have a replay link to the matching frame.
- Read `spellManaPayments` for observed spell mana attempts, paid and canceled counts, and distinct games and BO3 series. Use the section's `nextExampleOffset` to find more cancellations. Examples include the attempted cost and the initiating priority or latest mana prompt when the engine can link them. With `--rule` or `--kind`, the section counts only attempts with the corresponding priority trace. A paid mana step can still be followed by another canceled cost. Older replays without payment records provide no evidence about how many attempted casts reached the mana step.

Compare the offered options and chosen action in the cited page before changing the rule. Confirm the effect after the action resolves in the replay, especially for mana payments, combat and graveyard interactions.

### Compare decisions by matchup

Use the same downloaded official replays to find concrete choices associated with weaker results against each actual opponent. The report groups choices by decision, phase, source card, action and applied rule or policy. A choice qualifies when the engine offered at least two distinct options.

```sh
node ops/playtesting/mcp/scripts/analyze-bot-rules.ts \
  --input ./pilot-round-1 --tournament 33333333-3333-4333-8333-333333333333 \
  --round 1 --bot 44444444-4444-4444-8444-444444444444 \
  --decision-matchups --decision priority --min-games 5 --limit 10 --examples 1 \
  | jq '.decisionMatchups'
```

Rows show activations, distinct finished games, wins, losses, draws and replay examples. The rate divides wins by all games in the row, including draws. Its comparison rate uses every downloaded finished game against the same opponent. Rows start with the lowest rates. The association describes the downloaded sample. Test a change in paired trials against a frozen opponent to measure its effect.

Filter with `--rule`, `--opponent`, `--decision`, or `--kind chosen|fallback`. Pass `nextMatchupOffset` to `--matchup-offset` for more rows with the same archive and filters. Pass a row's `nextExampleOffset` to `--example-offset` to review more distinct games. Use `--examples 0` for counts alone.

Imported tournaments appear with `source: "local"`. Their game pages become downloadable after the organizer attaches the local replays. Downloaded local replays contain the decisions visible in the spectator timeline. For complete decision traces and training batches, use `decision_matchup_stats` in the Solving MTG local MCP. Local uploads keep their exact engine requests and full ruleset versions in the original run.

For a local import with donated opening-hand evidence, call `get_bot_tournament_card_winrates` with `tournamentId`, `round` and optional `botId`, `opponentBotId`, `limit` (up to 500) and `after`. Without `botId` the rows of every bot in the round are pooled by card name. Use `nextCursor` as `after` with the same scope. Each card reports wins, losses and draws with and without the card in the final kept hand. The unknown cohort counts games with missing evidence. These results describe the recorded sample.

Add `--profiles` to review when each seat first inferred its opponent's archetype in game one. The report cites the turn, page and decision where the engine recorded its inference and the public cards that supported it. A declared archetype is excluded from this count. `no_public_inference` means the trace contains profile fields with no qualifying inference. `profile_trace_missing` means the seat has no usable profile fields. `--limit` also caps the number of game-one records returned. Pass `nextProfileOffset` to `--profile-offset` for the next batch under the same filters.

For a `mode` decision, inspect each offered option's `mode.text`, `mode.additional_mana_cost` and `mode.mana_affordable` in the raw decision record. The last field is optional and checks the full effective mana cost. An omitted value means the engine could not establish it from direct sources. To choose Fira when the mana is available, use the following rule.

```json
{
  "id": "fire-magic-fira",
  "title": "Use Fira against two small creatures",
  "explanation": "Use the payable two-damage mode to clear the opposing creatures.",
  "decision": "mode",
  "priority": 100,
  "when": {
    "source_card": "Fire Magic",
    "battlefield_count": {
      "filter": {"controller": "opponent", "type": "Creature", "toughness_at_most": 2},
      "at_least": 2
    }
  },
  "then": {"type": "choose", "mode": {"additional_mana_cost": "{2}", "mana_affordable": true}}
}
```

## Reproduce a decision locally

When a round finishes, call `get_bot_tournament_game_reproduction` with its official game ID.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333","officialGameId":"66666666-6666-4666-8666-666666666666-g2"}
```

Save the response as JSON. Use the indicated engine revision. The `request` includes the effective decks after sideboarding, starting seat, public cards seen in previous games and the original worker's replay capture settings. `sideboardPlans` lists the new plans applied for this game. Swaps from earlier games can still be in effect. Pass the request through `engineResponses` from `ops/playtesting/bot-worker/runner.mjs`, with `PLAYMAT_SOLVING_ENGINE` pointing to the matching binary. Keep `request.seed` as text in JavaScript. The runner writes it to the Rust protocol at full precision. Read `native_decision` records and the final result from the stream. Verify the unchanged trace before trying an override.

## Organizer calls

`create_bot_tournament` creates a draft. The pilot defaults are four seats, 25 BO3 per pair, two practice rounds and a final.

```json
{"name":"Pioneer Ruleset Pilot","capacity":4,"matchesPerPair":25,"bestOf":3}
```

`open_bot_tournament` opens enrollment. If you have already enrolled every bot in the sealed draft, this immediately launches round one. Only call it when the organizer authorizes the start.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333"}
```
