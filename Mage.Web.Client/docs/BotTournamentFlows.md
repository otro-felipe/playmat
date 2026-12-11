# Bot tournament browser flows

The product's authenticated API controls admin access, version ownership and round freezes. The browser uses that API with the existing Playmat cookie. Public pages use the same URLs without a login or engine seat.

| Scenario | Given / when / then |
| --- | --- |
| BOT-WEB-01 | An admin creates a Pioneer draft with four seats and 25 BO3s per pairing. Creation navigates to the draft without opening entry or starting round one. |
| BOT-WEB-02 | An observer opens a public tournament. The browser displays frozen versions and round results. Opening the replay chooser loads replay links. Organizing controls are unavailable to the observer. |
| BOT-WEB-03 | An observer follows a replay frame link. The browser verifies and decodes the corresponding block only, renders both hands on the original Playmat board and explains the decision at that cursor. The decision gradient uses the actor's registered archetype regardless of the board orientation. |
| BOT-WEB-04 | Someone downloads an invalid, oversized or corrupt block. The browser displays a recoverable error and renders no substitute state or decision from an adjacent cursor. |
| BOT-WEB-05 | An admin adds an owned version while registration is sealed. Starting a full draft requires a separate, explicit confirmation, and that confirmation describes the automatic round start. |
| BOT-WEB-07 | An observer opens a tournament imported from a local run. The detail shows its origin. Pairings use the registered bot names. The replay chooser links each available replay and identifies games awaiting upload. |
| BOT-WEB-08 | An observer opens a local replay link. The browser verifies and decodes the uploaded Gzip page, displays both hands and explains the selected decision. A previously shared link whose upload is pending shows that state and can retry. An invalid Gzip page follows the same error recovery as a Zstandard page. |
| BOT-WEB-09 | The registration roster and final standings show each registered bot name with its Pioneer catalog archetype. Historical Greasefang aliases share one label, while an explicitly named Abzan or Esper variant retains its palette. Waste Not has a separate black archetype from Mono Black Control. |
| BOT-WEB-10 | The public index identifies each tournament and its winners when available. Opening a completed tournament exposes the rounds and distinguishes series wins from game wins with separate denominators. |
| BOT-WEB-11 | An observer compares two successive frozen rounds in an imported tournament. The browser identifies added, removed and changed rules and separate main deck and sideboard quantity differences. |
| BOT-WEB-12 | An observer selects a bot and opponent in a round with opening-hand evidence. The browser pages observed game win rates with and without the card in the kept opening hand, labels the sizes of both samples and shows their difference in percentage points. |
| BOT-WEB-13 | The observer opens the round's replay chooser. The browser begins fetching at that point, requests subsequent pages by cursor, separates available from pending replays, and returns focus to the chooser button on close. |
| BOT-WEB-14 | Anyone opens a frozen version's challenge link. A guest pastes a Pioneer list. A signed-in player can also select a saved Pioneer deck. The challenge starts against the linked version and renders the human player's board and legal options. |
| BOT-WEB-15 | A player selects a legal option. The browser submits its exact engine ID against its current prompt and waits for the next state. A stale prompt refreshes the session. Finishing the game displays the result, and terminating an active challenge requests confirmation. |

Component tests live in `src/app/botTournaments/BotTournaments.test.tsx`. Browser coverage for the binary worker and direct seeking lives in `e2e/private-spectator-bot-replay.spec.ts`.

An admin can also paste one JSON document containing `deck` and `ruleset`. BOT-WEB-06 verifies that publishing creates an owned version and leaves enrollment and release as separate actions.
