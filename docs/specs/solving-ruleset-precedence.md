# Strategy card groups and conditional precedence

## SOL-REQ-101 — Named card groups

A ruleset can define ordered card names and refer to each group from conditions and option selectors. Membership follows the visible card name. The engine evaluates offered actions and targets using the normal legality and visibility rules.

### SOL-AC-101 — Conditional land ordering

Given a ruleset with a named mana-base group and a fastland preference conditioned on the existing land count, when it chooses a land, the early window prefers the offered fastland. Outside the window it uses the declared group order among offered options. The trace identifies the matching rule, rank and group position.

### SOL-AC-102 — Validation of groups

Given a ruleset with an unknown group reference or an empty, duplicate or invalid group definition, validation rejects it with the specific group name. Rulesets with no groups retain their current behavior.

`then.rank` is evaluated in array order over the response selector's matches. A clause whose `when` holds but whose `option` matches no eligible answer leaves the next clause available. The response selector and its `pick` apply when the rank list is exhausted. `pick: "group_order"` uses group order, then stable offer order for equivalent copies. The optional trace `preference` records the one-based rank and group position and the next option within the selected tier when available.

For example, a fastland can take precedence among land plays while its controller has at most two other lands. A separate clause can prefer Starting Town during `your_turn: true` and `turn_at_most: 6` in an ordinary two-seat start, where `turn_at_most` uses the global turn count. Neither condition predicts mana, land entry, replacement effects or opponent cards independently of the visible state.

## SOL-REQ-102 — Commitments exposed to rules

A rule can query public stack objects and their visible targets across the entire stack. Battlefield role and mana-value filters still apply at the current decision. A group identifies a class of resources that different archetypes can reuse across rule conditions and target choices.

### SOL-AC-103 — Wait for an animatable land

Given Fatal Push available and an opposing land that can animate, the configured control rules pass while the activation is on the stack. When the land resolves as a targetable creature, they cast and target it. A separate condition can authorize immediate removal when a live mana creature is already on the field.

### SOL-AC-104 — Respond to a spell under a trigger

Given an opposing spell with a visible target and a trigger above it, a rule can recognize the spell and the target before the trigger resolves.

## Traceability

| Scenario | Executable tests in `rust/crates/playmat-solving-engine/src/tests.rs` |
| --- | --- |
| SOL-AC-101 | `sol_ac_101_prioritizes_offered_group_members_with_ranked_land_context` |
| SOL-AC-102 | `sol_ac_102_rejects_invalid_group_definitions_and_references` |
| SOL-AC-103 | `sol_ac_103_casts_after_manland_commitment_or_before_accelerator_mana` |
| SOL-AC-104 | `sol_ac_104_recognizes_a_public_spell_target_beneath_a_trigger` |

## SOL-REQ-103 — Candidate replay at a recorded decision

A replay can request one replacement strategy for one seat beginning at a recorded decision. The request uses the same strategy identity and archetype. No deck, sideboard, or other seat changes are applied.

### SOL-AC-105 — Preserve the prefix and require the anchor

Given the original seed, decks, strategies and a decision anchor, the engine executes the original strategies through the preceding decision. At the anchor for the selected seat it applies the validated replacement and reports that it was applied. An unreachable anchor or a seat mismatch is reported as an error and gives no passing result.

Executable test `rust/crates/playmat-solving-engine/src/tests.rs::sol_ac_105_switches_strategy_only_at_the_assigned_anchor`.
