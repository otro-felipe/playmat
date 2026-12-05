# Ruleset bot options

## BOT-OBS-AC-001 — Filter legal options by the state of their battlefield objects

A ruleset can match a legal battlefield option using its effective battlefield characteristics. This includes matching options at priority and during combat. A selector can distinguish two legal Mutavault options when only one of the cards is currently a creature. Replay options carry the characteristics used by the selector and retain their separate prompt-local IDs.

## BOT-OBS-AC-002 — Preserve hidden information on each option

A face-down battlefield candidate has the characteristics publicly visible on the battlefield and an anonymous name when the choosing seat cannot see its identity. Options for unrevealed cards in hand, library, or face-down exile retain anonymous names and omit battlefield characteristics.

| Scenario | Automated coverage |
| --- | --- |
| BOT-OBS-AC-001 | `bot_obs_ac_001_priority_selector_distinguishes_same_named_permanents` in `rust/crates/playmat-solving-engine/src/tests.rs` |
| BOT-OBS-AC-002 | `bot_obs_ac_002_option_metadata_preserves_hidden_zones_and_face_down_identity` in `rust/crates/playmat-solving-engine/src/tests.rs` |

The underlying case came from the first Pioneer practice round, game `b36dd0ad-d818-4273-9388-f436d361a77b-g1`, decision 385.

## BOT-AC-008 — The quick policy pays the remaining crew or saddle power

The engine supplies the effective power still owed when asking a seat to select creatures for Crew or Saddle. The quick policy ends the selection once the cost is covered. It prefers a single available creature with the smallest sufficient contribution and considers effective power and toughness-based replacements. A human decision can continue tapping eligible creatures after reaching the required power.

The integrated tests in `rust/crates/playmat-ai/tests/policies.rs` drive activation and resolution. They check `quick_crews_parhelion_with_greasefang_and_leaves_other_creatures_untapped`, `quick_crews_chariot_until_two_of_four_two_power_creatures_are_tapped`, `quick_counts_the_toughness_of_a_creature_that_crews_with_toughness`, `quick_saddles_fortune_without_tapping_extra_creatures` and `a_player_can_tap_more_creatures_after_meeting_the_crew_cost`.

## BOT-AC-009 — The quick policy uses free colorless mana for a generic cost

When the remaining cost is entirely generic, the quick policy picks an offered free, unconditional colorless ability over its previous choice of a restricted mana ability with a life payment. A pending colored symbol preserves the choice of the colored ability. A human can select the life-paying ability whenever the engine offers it.

The integrated tests in `rust/crates/playmat-ai/tests/policies.rs` exercise all three paths with Great Hall of the Biblioplex while casting Inevitable Defeat.
