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

Call `get_bot_tournament_round` to obtain frozen decks, rulesets and settings for local simulations.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333","round":1}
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

For batches, use the downloader from the Playmat checkout with Node 22. `--game` downloads one game and `--round` follows the round cursor one game at a time. Use `--decisions-only` for a JSON array of decisions per page. When repeated, the command reuses compressed pages whose checksums already match.

```sh
node ops/playtesting/mcp/scripts/download-bot-replays.mjs \
  --tournament 33333333-3333-4333-8333-333333333333 --round 1 \
  --decisions-only --out ./pilot-round-1
```

A page may include both hands and the original decisions. Use that view for review after the game. The bot's rule ran with its own seat's information.

## Organizer calls

`create_bot_tournament` creates a draft. The pilot defaults are four seats, 25 BO3 per pair, two practice rounds and a final.

```json
{"name":"Pioneer Ruleset Pilot","capacity":4,"matchesPerPair":25,"bestOf":3}
```

`open_bot_tournament` opens enrollment. If you have already enrolled every bot in the sealed draft, this immediately launches round one. Only call it when the organizer authorizes the start.

```json
{"tournamentId":"33333333-3333-4333-8333-333333333333"}
```
