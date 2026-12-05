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
