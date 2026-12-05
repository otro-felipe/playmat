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

## Expose effective prowess on public creatures

`keywords_all: ["prowess"]` matches a battlefield creature with effective prowess in both a battlefield filter and an offered object's battlefield selector. Rules can use it before the opponent's archetype is known. Prowess appears once in the decision metadata whether it comes from the creature or from a public grant. Ability loss removes it. A face-down creature's underlying card stays hidden.

The R1 position in `da9273c8-141e-4a80-9a77-ec1a4ddfa9f8-g1`, decision 44, motivated this filter. The tests in `rust/crates/playmat-solving-engine/src/tests.rs` exercise removal and target selection against a visible Soul-Scar Mage, a Fanatical Firebrand control, ability loss, and face-down visibility.

## BOT-OBS-AC-003 — Identify the life payment to enter untapped

The yes/no prompt for a permanent entering tapped unless its controller pays life exposes the visible `source_card` and the exact positive cost in `enter_untapped_life`. A ruleset can match both and decline payment. Unrelated yes/no prompts omit the new field. The engine still offers and resolves the underlying choice.

`a_ruleset_can_decline_paying_life_for_a_shockland` in `rust/crates/playmat-solving-engine/src/tests.rs` uses Steam Vents. The Extinction Event test covers the unrelated yes/no control. The worker replay suite checks that the public decision card retains this context in the archived artifact.

## BOT-OBS-AC-004 — Choose a tier using its mana evidence

Offered mode choices can carry the visible rules text and printed additional mana cost in `mode`. For a single-tier spell, the engine can also report whether distinct directly usable mana sources cover its effective casting cost. If float, a conditional ability or another payment mechanic makes the answer uncertain, the field is omitted. These observations do not alter the offered choices. Rulesets can match the nested fields in `has_option` and in a `choose` response. Replay pages retain the exact observed fields for both the selected mode and the alternatives.

`fire_magic_uses_fira_against_two_creatures_only_when_the_full_cost_is_payable` covers the three Fire Magic choices against two 1/2 creatures. It verifies the chosen mode and actual resolution with one, two and three mountains. The worker replay suite verifies that the stored frame preserves the selected mode and payment evidence. The original case came from the first Pioneer practice round, game `d5c664ea-7644-460c-8ecb-b64097901cd8-g2`, decisions 938–940.

## BOT-AC-008 — The quick policy pays the remaining crew or saddle power

The engine supplies the effective power still owed when asking a seat to select creatures for Crew or Saddle. The quick policy ends the selection once the cost is covered. It prefers a single available creature with the smallest sufficient contribution and considers effective power and toughness-based replacements. A human decision can continue tapping eligible creatures after reaching the required power.

The integrated tests in `rust/crates/playmat-ai/tests/policies.rs` drive activation and resolution. They check `quick_crews_parhelion_with_greasefang_and_leaves_other_creatures_untapped`, `quick_crews_chariot_until_two_of_four_two_power_creatures_are_tapped`, `quick_counts_the_toughness_of_a_creature_that_crews_with_toughness`, `quick_saddles_fortune_without_tapping_extra_creatures` and `a_player_can_tap_more_creatures_after_meeting_the_crew_cost`.

The ruleset runner accepts the repeated confirmations that commit and then finish a satisfied Crew or Saddle payment. A ruleset can still explicitly select an extra eligible creature. `ruleset_bots_crew_after_greasefang_resolves_before_declaring_attackers` verifies both paths through the ruleset runner and the actual attack. Local practice game `r1-c2-m2-g1`, decisions 144–145, exposed the extra tap.

## BOT-AC-009 — The quick policy uses free colorless mana for a generic cost

When the remaining cost is entirely generic, the quick policy picks an offered free, unconditional colorless ability over its previous choice of a restricted mana ability with a life payment. A pending colored symbol preserves the choice of the colored ability. A human can select the life-paying ability whenever the engine offers it.

The integrated tests in `rust/crates/playmat-ai/tests/policies.rs` exercise all three paths with Great Hall of the Biblioplex while casting Inevitable Defeat.

## BOT-AC-010 — The quick policy preserves a payable allocation of colors

When choosing among a land's offered mana abilities, the quick policy can check whether using its preferred ability would still leave enough distinct lands to pay the outstanding symbols. It chooses a different offered fixed one-mana ability only when the engine finds a full assignment with that choice and cannot find one with its preference. This check uses the current untapped sources and effective abilities, including land type changes and activation conditions. Payments involving floating mana, special actions or altered mana production use the existing policy. Explicit player and ruleset choices retain the same options and consequences.

The R1 position in `3c5db28d-1587-4ab3-bb32-44f326e52e74-g3`, decisions 130–145, supplies the regression cases in `rust/crates/playmat-ai/tests/policies.rs`. The same four lands pay Inevitable Defeat from either seat when Sacred Foundry makes white. When another land can pay white, the policy retains its choice of red. Choosing red explicitly can still make payment fail when white would be unavailable. Without any white source, the spell stays unavailable.

## Decline a mana kicker whose total cannot be paid

For a simple untargeted nonpermanent spell with one mana kicker, the quick policy may decline the kicker when even an optimistic assignment of currently available mana cannot cover the adjusted total. The check includes the base cost, mana symbols and cost reductions. It leaves uncertain payment cases to the existing policy. The prompt still allows an explicit player or ruleset choice.

The engine fixture in `rust/crates/playmat-ai/tests/kicker.rs` exercises Consult the Star Charts. In R1 game `0e52a369-fcd3-4ab9-ad76-1ca2215d36e8-g1`, decisions 277 and 373 accepted kicker for a total of `{2}{U}{U}` with only two or three untapped sources and a tapped Tablet of Discovery. Decision 464 also failed. That board had an untapped Tablet and a possible assignment of the required colors, so it calls for a review of the sources and abilities actually selected.

## BOT-AC-011 — The quick policy considers revolt when targeting Fatal Push

The quick policy prefers an offered opposing creature within Fatal Push's current mana-value limit. It uses the spell effect's limits and the engine's revolt condition for its controller. When none of the targets meets the limit, the existing target preference applies. Legal targets remain available to human players and explicit ruleset choices. The engine evaluates revolt again when the spell resolves.

`rust/crates/playmat-ai/tests/fatal_push.rs` covers the mixed Mutavault and Screaming Nemesis position from R1 game `3dbf1ef3-65eb-4334-8880-b0d4c1db2dd1-g1`, decisions 167–169. The tests also cover opposing departures, own revolt against three- and four-mana threats, keeping the prior preference with no effective target, and accepting an explicit target outside the current limit.

## BOT-OBS-AC-005 — Distinguish combat roles and visible permanent references

During combat, battlefield observations and legally offered battlefield options give each visible permanent incarnation a replay-local `permanent_id` allocated in public battlefield order. A face-down permanent can be referenced anonymously. These IDs remain stable while other permanents move, advance for new incarnations, and are absent for objects outside the battlefield. Filters can distinguish a tapped nonattacker, direct attacks on a player, attacks on a planeswalker or battle, and current blockers. A creature that has lost its last blocker still exposes its blocked status.

For example, `"battlefield": {"attacking": true, "defender": {"type": "player", "player": "self"}}` selects an offered attacker aimed directly at the choosing seat. Set `"type": "permanent"` and use `"permanent": {"card": "Karn, Scion of Urza"}` to match a particular kind of defended permanent. `blocking` and `blocked_by` take filters over `permanent_id`, `card` and relative `controller`.

The cases `a_ruleset_can_distinguish_combat_targets_and_track_blockers` and `a_public_combat_reference_survives_other_removals_and_changes_on_reentry` in `rust/crates/playmat-solving-engine/src/tests.rs` use the same name on both attackers, a tapped nonattacker, multiple blocking relations and an anonymous permanent. R1 game `9184747b-5539-48e2-8ade-08e8c42bb2dd-g1`, decision 278, motivated the feature.

## BOT-OBS-AC-006 — Assign combat damage among visible recipients

For a `multi_amount` combat damage prompt, each option gives the dealing permanent in `combat_damage.source` and the ordered list of `combat_damage.recipients`. List entries contain a public permanent reference and its assigned `amount`, including zero. For a two-recipient prompt, a rule can propose `"then": {"type": "choose", "value": [0, 3]}` to assign all three damage to the second recipient. The same vector works with `"when": {"has_option": {"value": [0, 3]}}` and for a decision override.

The engine checks each proposed vector against the current prompt. The default remains the first option with its legacy text value. Rules add only the distinct legal alternatives they request. A vector that relies on an unresolved simultaneous assignment from another attacker to the same blocker is unavailable as a ruleset option. Trample uses the marked damage and effective deathtouch to determine lethal damage. [Foundations combat damage rules update](https://magic.wizards.com/en/news/announcements/foundations-update-bulletin)

The original case was `r6-c3-m14-g1`, decision 490. `authored_combat_damage_can_kill_either_of_two_blockers` verifies a reduced position, an invalid alternative, a decision override, and replay parity. `combat_trample_requires_lethal_on_each_blocker_before_excess` verifies rejection of an underlethal allocation before excess damage can be assigned.
