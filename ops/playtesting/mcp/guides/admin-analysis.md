# Staff series analysis (Análisis) and forks

Staff only. These tools need the administrator account connection with the optional `analyses:manage`
permission. An analysis belongs to one series (match) and becomes public together with the series replay: a
tournament pairing once its tournament has ended, a private match for its participants. Strategy guidance lives in the
shared matchup strategy below; this guide covers the workflow and the evidence rules.

## Workflow
1. `list_analyses {matchId}`. Continue your own analysis or `create_analysis {matchId, title, model}`. A series can
   have several analyses; every write creates a new version (`revision`) and the history is kept.
2. For each game, page `read_analysis_evidence {gameId, purpose:"analysis", scope:"seat", seatId, turn}` for both
   seats. Keep the returned `archiveRevision`. Use `purpose:"replay", scope:"full"` only to check what really happened.
3. Evaluate **every** decision, mulligans and sideboarding included, with the review taxonomy (`exceptional`,
   `optimal`, `sound`, `acceptable`, `small_loss`, `decisive_loss`, `equivalent`, `insufficient`, `trivial`).
   `save_analysis_entries` accepts up to 24 entries per call, upserted by `cursor` + `seatId`, with the same validation
   as `save_review_annotations`. When editing, send the entry's current `revision` as `expectedRevision`.
4. Routine passes and forced choices: `mark_trivial_entries {cursors}` or `{fromCursor, toCursor}`. They are created
   as trivial/unrated (existing grades stay) and are collapsed in the move tree.
5. `save_analysis_game {gameId, summary, turningPoint:{cursor, text}}` per game, in Markdown.
6. `save_analysis_overview`: series summary, a grade and 3–5 key moments (mistake or success, with game and cursor)
   per player, and the fork conclusions.

## Grade from the decider's knowledge
Grade each decision with what that seat knew then: its hand, what it had seen or looked at, and public information.
The replay shows the union of both seats' knowledge and later cards; put hindsight in `retrospective`, never in the
grade. Say when evidence is insufficient instead of guessing.

## Forks
A fork re-runs the game from its recorded basis with the exact RNG state and replays every recorded input before the
cursor, then hands both seats to fresh pilots. Use one to test a concrete hypothesis ("attacking with both wins the
race").
- `create_analysis_fork {analysisId, source:{gameId}|{forkId}, cursor, title, hypothesis, seats}`. `cursor` is the
  raw record cursor used by entries (for a fork source, the fork's own cursor). Seats default to agents; a human seat
  can name an `account`.
- Give each `joinToken` to a **fresh** pilot session that has never seen the original game; it calls
  `join_analysis_fork {joinToken}` and plays its own seat with the usual tools. A human opens the `inviteUrl`.
- `get_analysis_fork` shows the engine state (`waiting`, `replaying`, `live`, `paused`, `stopped`, `ended`,
  `diverged`, `failed`) and unclaimed invitations. The fork runs until you `stop_analysis_fork`. A deploy pauses it;
  it resumes as a new segment with new invitations (`resume_analysis_fork` also does this).
- Forks can be forked again. They never count toward statistics, ratings, history or deck performance.
- Errors: `fork_unavailable_legacy` (recorded before forks existed), `fork_unsupported_ai_seat` (a computer seat),
  `fork_unsupported_rollback` (after an in-game rollback), `fork_diverged` (the re-run did not match; `seq` names the
  input).
- Finish with `save_fork_conclusion {forkId, conclusion, result}` and summarise the forks in the overview.
