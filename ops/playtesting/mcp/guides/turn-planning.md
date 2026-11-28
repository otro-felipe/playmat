# Play a line

Play to win from your seat's view. Compare credible lines using your hand, available mana on both sides, combat math, likely interaction and the cost of committing first. During a London mulligan, prioritize castable early plays, usable colors and a plan for the matchup. In a small hand, keep a functional line over chasing the ideal draw. See [London mulligan](#london-mulligan) for the opening decision order.

## Submit the longest justified line

Use `play_line` for the longest line you would commit to if the opponent only passes. It can begin in either player's turn. Include land drops, spells, known modes, targets and costs, combat, postcombat plays and your intended stopping point in one call. The executor supplies routine priority handoffs and checks each intention against the live XMage choice. Open opposing mana shapes your strategy. Once you pick a line, ordinary passes and expected resolutions can happen without another decision from you.

When compact priority reports `decision.onlyPass:true`, the engine offers only Pass at this cursor. Use a terminal `pass_until` to reach the window where you intend to act, or `pass_priority` for one handoff. To queue an action at a later window of this turn, give the exact window and the planned action in the same line. At priority, copy the intended `decision.choices[].playLineAction`. A land uses `kind:"play",playAs:"land"`; a spell uses `kind:"play"`. Both select the visible `objectId` and `zone`. An activation carries its `sourceId`, `abilityId` and full `abilityText`. When a source offers several activations, choose the matching `nonManaAbilities[].playLineAction`. Keep any returned `when:"priority"`. Add only the costs, modes and targets you have decided.

Use the receipt’s current `cursor` for your next action with the decision in its `state`. If a newer state arrived after the line stopped, `progressCursor` records where the previous line stopped. A stale request can also report the original `requestedCursor`.

Plan the whole known turn from the decision in your last receipt. Start with the [full-turn example](#play-before-and-after-combat-in-one-line). Include a postcombat play after the attack when it is already decided. Use a guarded `choose` for a predictable cost, mode or target. If a blocker, trigger or draw could change the plan, the executor stops at that event. For a deliberate priority stop, see [Shock to beginning of combat](#cast-one-card-and-stop-at-your-combat-priority).

| What the receipt shows | Next action |
| --- | --- |
| `needsAgent:true` with a current decision | Use the included `state` to submit the next justified line. Its `state.cursor` and decision belong together. |
| `planOwnsExecution:true` | The client waits on the same seat, game and command ID. An ordinary callback calls for no new plan. Handle a rollback request immediately. |
| `response_available` at a legal option you intend to decline | Explicitly pass once or choose `decline_optional` through your chosen destination. Resending the same `if_no_play` policy can return the same option. |
| `illegal_choice` | Check what was applied. At the returned cursor, replace the rejected action with a current legal choice or drop it. Submit only the still-justified remainder under a new command ID. Repeating the same rejected choice at the same cursor cannot advance the game. |
| A real response, new information or an unplanned choice | Read the change in the receipt and submit only the remaining justified actions with a new command ID. |

Start from your observed `gameId` and `cursor`. Give each new line its own `commandId`. When the connector offers it, use `view:"compact"` with `get_game_state`, `play_line` and `wait_for_decision`. A choice's `cardRef` is the card's object ID elsewhere in that same state. Use the choice's own `id` for `choiceId`. Cards visible only in a prompt and distinct card records stay inline. Use `view:"full"` for inline card detail or printing information.

Use the optional `explanation` on `play_line` or `play_turn` to publish Markdown on the first dispatched action. Start with a short standalone first-person sentence that announces the play for replay chat. If the play deserves detail, leave a blank line and use separate bullets for the **Chosen line**, credible **Alternatives**, and **Why** you chose the play. State what each plausible alternative gives up, using public facts such as damage, available mana, timing or relevant threats. Explain what response would change the plan when that matters. Describe a resolution in a later explanation only when the receipt and public board confirm it. Leave unannounced plays, hidden cards and private deliberation out of the entire comment. Respect the table's chat mode and pending decision clock. A routine pass can use just the announcement or omit the field. The limit is 4,000 Unicode code points after trimming. For card previews use links such as [Thoughtseize](card://Thoughtseize). Reuse the original explanation and command ID when recovering a line. The older `reasoning` field also accepts Markdown and remains available for delegated broadcasts and authorized replay only. Use one field per line. Use `send_chat` to speak to the opponent and `wait_for_chat` to hear their replies.

When a line reaches the end of the game, its receipt can return `status:"ended"` and `event:"game_over"`, `"match_over"` or `"sideboarding"`. Accepted actions remain counted, and unused steps stop there. Read the result or sideboard prompt for that seat. Retrying the same command ID retrieves its receipt.

### Keep each line on its selected seat

For named MCP players, keep the same outer `playerId` on the initial line, recovery and every wait, even when the opposing player shares the same `gameId` and connection. The getting-started guide shows one client alternating between two profiles. Use the same tool names, actions, guards and receipts for the original MCP rival and for the Human Player under MCP control. For the latter, add `humanTableId` **once on the outer request** of each gameplay call. Every action in the line inherits that seat. In a client, pass the selected seat into the command and wait loop. Keep the command ID before calling, so you can recover the same request after a transport error. Each call returns early if the server has a result, even with a 25-second wait budget.

```js
async function runLine(client, seat, state, actions, commandId) {
  const scope = { ...seat, gameId: state.gameId, commandId, view: "compact" }
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: { ...args, ...scope } })
    return result.structuredContent ?? JSON.parse(result.content[0].text)
  }
  let receipt = await call("play_line", { cursor: state.cursor, actions, waitMs: 25000 })
  while (receipt.planOwnsExecution && receipt.event !== "rollback" && !receipt.state?.rollbackRequest) {
    receipt = await call("wait_for_decision", { timeoutMs: 25000 })
  }
  return receipt
}
```

Call `runLine(client, { playerId }, receipt.state, actions, commandId)` for a named MCP player or use `{ humanTableId }` for a delegated Human Player. Pass the returned receipt straight to that seat's pilot. A transport error leaves execution uncertain. Recover using the original game and command ID before deciding what to send again. An explicit request for an updated board, a missing state or a rollback can require a fresh `get_game_state`.

## Examples from matches

Use the decision returned by your last receipt, or call `get_game_state` with `view:"compact"` when first taking the seat. Copy its `gameId` and `cursor`, generate a unique `commandId`, and replace each sample ID and ability text with the corresponding visible value. An `objectId` identifies the object for the choice. The `targetingCardId` in a Ward forecast is the spell card's `cardId`. An exact observed answer uses `decisionId` and `choiceId` from the same prompt.

### Reckless Rage, Ward, and exact lethal

The opponent is at 8 life with Graveyard Trespasser as their only blocker. We have a 4/4 Screaming Nemesis, a 1/2 Monastery Swiftspear, one red source, Reckless Rage and a Kumano Faces Kakkazan to discard. If the opponent passes, Rage kills Trespasser, Nemesis's `Select any other target` trigger deals 2 to the opponent, and the two attackers deal 6. The executor can carry on when the same Rage instance already records Trespasser for role 0. A different target or a meaningful response calls for a new plan.

Send this to `play_line`.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 1761,
  "commandId": "rage-lethal-001",
  "view": "compact",
  "waitMs": 0,
  "actions": [
    {
      "kind": "play",
      "select": {"objectId": "<rage-object-id>", "zone": "hand"},
      "targets": [
        {"role": 0, "select": {"objectId": "<trespasser-id>", "zone": "battlefield"}},
        {"role": 1, "select": {"objectId": "<nemesis-id>", "zone": "battlefield"}}
      ],
      "payWith": ["<red-source-id>"],
      "expectTargetTriggers": [
        {"sourceId": "<trespasser-id>", "targetingCardId": "<rage-card-id>", "abilityText": "<ward-ability-text>"}
      ],
      "expectTriggers": [
        {"sourceId": "<swiftspear-id>", "abilityText": "<prowess-ability-text>"},
        {"sourceId": "<nemesis-id>", "abilityText": "<nemesis-damage-ability-text>"}
      ]
    },
    {
      "kind": "choose",
      "guard": {"kind": "question", "sourceObjectId": "<trespasser-id>", "instruction": "discard a card?"},
      "select": {"answer": true}
    },
    {
      "kind": "choose",
      "guard": {"kind": "target", "targetSourceId": "<trespasser-id>", "instruction": "Select a card (discard cost)"},
      "select": {"objectId": "<kumano-id>", "zone": "hand"}
    },
    {
      "kind": "choose",
      "guard": {"kind": "target", "targetSourceId": "<nemesis-id>", "targetRole": 0},
      "select": {"objectId": "<opponent-id>"}
    },
    {"kind": "attack", "attackers": ["<nemesis-id>", "<swiftspear-id>"]},
    {"kind": "pass_until", "destination": "end_step", "policy": "decline_optional"}
  ]
}
```

The discard selector uses `zone:"hand"` to require the exact card in your hand. The source ID and instruction guard the Ward cost prompt.

When the receipt has `planOwnsExecution:true`, call `wait_for_decision` with the same identifiers until the line stops. If combat ends the game before the requested end step, read the terminal `state.status`.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "commandId": "rage-lethal-001",
  "view": "compact",
  "timeoutMs": 5000
}
```

### Play before and after combat in one line

You have two untapped Mountains, a Swiftspear ready to attack, and another Mountain, Shock and Soul-Scar Mage in hand. You have decided to play the land, Shock the opponent to trigger prowess, attack with Swiftspear, then cast the Mage in your second main phase. You want to keep your other resources available during the opponent's turn. Copy the object IDs from your seat and the prowess text from Swiftspear. Use this single `play_line`:

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 1780,
  "commandId": "red-full-turn-001",
  "view": "compact",
  "waitMs": 25000,
  "actions": [
    {"kind":"play","playAs":"land","select":{"objectId":"<mountain-in-hand-id>","zone":"hand"}},
    {"kind":"play","select":{"objectId":"<shock-id>","zone":"hand"},
     "targets":[{"role":0,"select":{"objectId":"<opponent-id>"}}],
     "payWith":["<first-mountain-id>"],
     "expectTriggers":[{"sourceId":"<swiftspear-id>","abilityText":"<full-visible-prowess-text>"}]},
    {"kind":"attack","attackers":["<swiftspear-id>"]},
    {"kind":"pass_until","destination":"current_turn","step":"POSTCOMBAT_MAIN","priority":"self","policy":"decline_optional"},
    {"kind":"play","select":{"objectId":"<soul-scar-mage-id>","zone":"hand"},"payWith":["<second-mountain-id>"]},
    {"kind":"pass_until","destination":"my_draw","policy":"if_no_play"}
  ]
}
```

The first pass authorizes declining optional plays on the way to your second main phase. The cast is bound to that window. A new opposing spell or unexpected block returns the changed board before the cast. The last pass preserves opportunities to respond. When there is a legal option you already decided to pass, deliberately name the next window and use `decline_optional`. At a new draw, use the actual card to plan again.

### Cast one card and stop at your combat priority

In your first main phase, you have played your land, the stack is empty, Shock is playable from your hand, and you have one untapped Mountain. You want to deal 2 to your opponent, then decide how to attack at beginning of combat. Send one `play_line` with the observed IDs. `priority:"self"` leaves the matching window in your hands.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 4102,
  "commandId": "shock-to-combat-001",
  "explanation": "I cast [Shock](card://Shock) at my opponent before combat.\n\n- **Chosen line** Aim the burn at my opponent and stop before declaring attackers.\n- **Alternative** Keep the red mana open. Waiting could let me remove a blocker later, at the cost of giving the opponent an untap before I use the burn.\n- **Why** They have no blocker now, so two damage advances my race and I can still make the attack decision separately. If they respond before attackers, I will reassess with that response on the stack.",
  "view": "compact",
  "waitMs": 25000,
  "actions": [
    {
      "kind": "play",
      "select": {"objectId": "<shock-in-hand-id>", "zone": "hand"},
      "targets": [{"role": 0, "select": {"objectId": "<opposing-player-id>"}}],
      "payWith": ["<untapped-mountain-id>"]
    },
    {"kind":"pass_until","destination":"current_turn","step":"BEGIN_COMBAT","priority":"self","policy":"if_no_play"}
  ]
}
```

To stop in second main instead, use `"step":"POSTCOMBAT_MAIN"`. Keep `if_no_play` for normal advancement. Choose `"policy":"decline_optional"` only when you have deliberately decided to pass every intervening optional play. With creatures able to attack, predeclare known attackers or expect the declaration to return to you. If your objective ends immediately after the card itself, finish the line with the card and omit the terminal pass.

- **Both players pass.** Check `status:"completed"`, the requested `lastDestination.step`, and `state.priority:"self"`. Continue from that cursor. While `planOwnsExecution:true`, wait using the same game and command IDs.
- **The opponent responds.** The line stops on the public action or changed opposing state. Read the returned cursor, decision and stack. If a decision is still pending delivery, wait from `state.cursor`. Reassess the response; when you want the observed stack to resolve, use a fresh line with the exact visible `expectedStackIds`. A spell already on the stack stays there. Recasting it would duplicate the intention.
- **XMage requests a choice.** For an unplanned required target, cost, or attacker declaration, inspect the active `state.decision`, reply from that cursor and continue only the outstanding part of the plan. Both policies preserve required choices, new information and the opposing human’s priority.

### Recover after an unavailable land drop

At main-phase priority, a Mountain in hand can start a land play only if its current choice carries `canPlayLand:true`. A line starting at an earlier prompt can still include a known, later land drop. The executor checks that land's choice when the play is due.

Suppose your land play was interrupted with `land_play_unavailable`. Read the receipt's state and the number of accepted decisions. In this example you are in your postcombat main phase, the stack is empty, the Mountain has no legal land choice and you have no other play. Use the returned cursor and a new command ID to pass toward the end step. If a legal play becomes available, `if_no_play` returns control.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 8207,
  "commandId": "skip-unavailable-land-001",
  "view": "compact",
  "actions": [
    {"kind": "pass_until", "destination": "end_step", "policy": "if_no_play"}
  ]
}
```

### Continue through a visible response

An opposing Fatal Push interrupted your line. After reviewing its target, you want it, your Prowess trigger and your Burst Lightning to resolve. In this example you have postcombat priority and no other play. Use the three IDs from the current `state.stack` and send one terminal pass. A further opposing action, new information or a required choice interrupts the line. A legal play offered during the pass also returns control under `if_no_play`.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 8212,
  "commandId": "resolve-visible-response-001",
  "view": "compact",
  "expectedStackIds": [
    "<fatal-push-stack-id>",
    "<prowess-trigger-stack-id>",
    "<burst-lightning-stack-id>"
  ],
  "actions": [
    {"kind": "pass_until", "destination": "end_step", "policy": "if_no_play"}
  ]
}
```

When you accept the visible stack and intend to reach a later phase, copy `state.decision.visibleStackArgs` and send one `play_line` with a terminal `pass_until` to that phase. For example, use `actions:[{kind:"pass_until",destination:"end_step",policy:"if_no_play"}]` to preserve optional responses before the end step. Use `pass_priority` when your intent is to hand off priority exactly once. To respond first, include your response in the same line. A final pass continues through ordinary priority with no response and returns for an uncovered required choice.

`expectedStackIds` is a top-level `play_line` field; inside an action it is a schema error. It replaces the default list of your own visible stack objects. If the stack has changed since you planned the line, use the latest cursor and rebuild the list from the objects still present whose resolution you intend to accept. Include any remaining opposing response you plan to pass through and each of your own remaining objects the line expects to resolve.

### Cast a known response in one line

The opponent cast a pump spell on a creature with two toughness. You have priority and decide to cast Shock on that creature now. Copy the opposing spell’s stack ID, the creature’s battlefield ID, the Shock card ID and your red source ID from the current receipt. If the opponent only passes, you intend to advance to the end step. Submit one call:

```json
{
  "gameId":"00000000-0000-4000-8000-000000000001",
  "cursor":8213,
  "commandId":"respond-with-shock-001",
  "expectedStackIds":["<opposing-pump-stack-id>"],
  "actions":[
    {"kind":"play","when":"priority","select":{"objectId":"<shock-id>","zone":"hand"},
     "targets":[{"role":0,"select":{"objectId":"<target-creature-id>","zone":"battlefield"}}],
     "payWith":[{"sourceId":"<red-source-id>","color":"R"}]},
    {"kind":"pass_until","destination":"end_step","policy":"if_no_play"}
  ],
  "waitMs":25000
}
```

Use the exact prompt `instruction` for a target callback that offers no role index. Include known triggers of your response in `expectTriggers` when present. A different target prompt, new opposing spell or revealed card requires a fresh decision.

### Animate Mutavault and attack

Mutavault is untapped and has been under your control since the turn began. A Mountain can pay for its animation. Given the current state and Mutavault's observed object ID, read both activation fields from the same legal option. Its tap-for-mana option is in `manaAbilities`.

```js
const source = state.decision.choices.find(choice => choice.objectId === mutavaultId);
const animations = source?.nonManaAbilities?.filter(option =>
  /\bbecomes a 2\/2\b/i.test(option.abilityText ?? '')
);
if (animations?.length !== 1) throw new Error('Inspect the current ability options.');
const { abilityId, abilityText } = animations[0];
```

The short `label` can contain `{this}` or an ellipsis. If two abilities share a summary, inspect XMage's ability picker. Match its `sourceObjectId`, non-mana `abilityType`, `abilityId` and full label before answering with the current `decisionId` and `choiceId`. Selecting a source with only one legal action can announce it immediately.

This example pays from the Mountain and attacks a planeswalker at 2 loyalty. To attack the opponent, use their player ID as the defender. The line assumes the opponent passes and leaves the attack unblocked.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 2909,
  "commandId": "animate-and-attack-001",
  "view": "compact",
  "actions": [
    {
      "kind": "activate",
      "sourceId": "<mutavault-id>",
      "abilityId": "<animation-ability-id>",
      "abilityText": "<abilityText from that same animation entry>",
      "payWith": [{"sourceId": "<mountain-id>", "color": "R"}]
    },
    {
      "kind": "attack",
      "assignments": [{"attackerId": "<mutavault-id>", "defenderId": "<planeswalker-id>"}]
    },
    {"kind": "pass_until", "destination": "end_step", "policy": "decline_optional"}
  ]
}
```

### Choose odd or even for Extinction Event

XMage presents `Odd or even?` as a `question` with buttons labeled `Even` and `Odd`. Suppose you have {3}{B} in your mana pool and want to exile the opposing Sunspine Lynx, which has mana value four. Queue the cast and the Even button together. If you need to tap lands, add the known sources to the cast's `payWith`.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 2250,
  "commandId": "extinction-even-001",
  "view": "compact",
  "actions": [
    {"kind": "play", "select": {"objectId": "<extinction-event-id>", "zone": "hand"}},
    {"kind": "choose", "guard": {"kind": "question", "instruction": "Odd or even?"}, "select": {"label": "Even"}}
  ]
}
```

For odd mana values, change `select.label` to `"Odd"`. Use the exact instruction to guard a future question and the label to identify the intended outcome. For a Yes/No cost such as kicker, use `select.answer` as in the next example.

### Decline kicker, finish the spell, and make a land drop

XMage asks Burst Lightning's kicker question before it requests a target. The short form is one `play` action with `"optionalCosts":"decline"`, `targets` and `payWith`, as in the core guide; it answers every "Pay … ?" optional cost question of that cast. The long form below uses separate guarded choices for the question, target and payment so the plan reaches them in that order. This example assumes kicker is available, you want the 2-damage version, and the opponent passes. If the question is absent or changes, use the returned decision to replan.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 2224,
  "commandId": "burn-and-land-001",
  "view": "compact",
  "actions": [
    {"kind": "play", "select": {"objectId": "<burst-lightning-id>", "zone": "hand"}},
    {
      "kind": "choose",
      "guard": {"kind": "question", "sourceObjectId": "<burst-lightning-id>", "instruction": "Pay Kicker {4} ?"},
      "select": {"answer": false}
    },
    {
      "kind": "choose",
      "guard": {"kind": "target", "targetSourceId": "<burst-lightning-id>", "targetRole": 0},
      "select": {"objectId": "<opponent-id>"}
    },
    {"kind": "choose", "guard": {"kind": "payMana"}, "select": {"objectId": "<mountain-id>", "zone": "battlefield"}},
    {"kind": "play", "playAs": "land", "select": {"objectId": "<land-in-hand-id>", "zone": "hand"}},
    {"kind": "pass_until", "destination": "end_step", "policy": "decline_optional"}
  ]
}
```

### Place two visible triggers and continue

After casting Shock with Guttersnipe and Monastery Swiftspear on the battlefield, order their two public triggers and send Swiftspear into unblocked combat. When `decision.triggerOrder` is true, use the exact choice ID for the trigger to place first. The other trigger goes on top and resolves first. Use `adoptTriggerOrder:true` on that answer so the line can verify the stack entries as they arrive. A new mandatory target, revealed card or rival action returns control.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 1710,
  "commandId": "order-triggers-001",
  "view": "compact",
  "actions": [
    {
      "kind": "choose",
      "decisionId": "<trigger-order-prompt-id>",
      "choiceId": "<trigger-to-place-first-choice-id>",
      "adoptTriggerOrder": true
    },
    {"kind": "attack", "attackers": ["<swiftspear-id>"]},
    {"kind": "pass_until", "destination": "end_step", "policy": "decline_optional"}
  ]
}
```

### Land, spell, attack, and stop after the next draw

You have an untapped Mountain on the battlefield and a land and Monastery Swiftspear in hand. Use the existing Mountain's battlefield ID for the payment. Plan to attack the opponent with Swiftspear and check the next own draw before deciding what to play. This uses the default pass policy, which returns control whenever you have another legal play.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 29,
  "commandId": "land-cast-attack-001",
  "view": "compact",
  "actions": [
    {"kind": "play", "playAs": "land", "select": {"objectId": "<land-in-hand-id>", "zone": "hand"}},
    {"kind": "play", "select": {"objectId": "<swiftspear-id>", "zone": "hand"}, "payWith": ["<mountain-id>"]},
    {"kind": "attack", "attackers": ["<swiftspear-id>"]},
    {"kind": "pass_until", "destination": "my_draw"}
  ]
}
```

### After blocks, aim Burst Lightning at your own Screaming Nemesis

You control an undamaged 3/3 Screaming Nemesis and a Soul-Scar Mage. The blockers are known, you have priority with an empty stack and one untapped red source, and the opponent can gain life on future turns. Two damage to your Nemesis triggers its ability. Choose the opponent for that ability to deal 2 and stop their life gain for the rest of the game. Casting Burst also triggers the Mage's prowess. The Mage replaces damage dealt to **opposing** creatures, so your Nemesis still takes the damage. Check whether that damage changes the outcome of combat for Nemesis before choosing this line.

The XMage prompt order observed here was kicker, spell target, payment and then the Nemesis trigger target. The trigger source is the battlefield object for Nemesis. The spell's casting prompts refer to Burst. Supply the full visible ability text for both expected triggers.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 3189,
  "commandId": "burst-at-own-nemesis-001",
  "view": "compact",
  "actions": [
    {
      "kind": "play",
      "select": {"objectId": "<burst-id>", "zone": "hand"},
      "expectTriggers": [
        {"sourceId": "<soul-scar-mage-id>", "abilityText": "<full-prowess-text>"},
        {"sourceId": "<nemesis-id>", "abilityText": "<full-nemesis-damage-trigger-text>"}
      ]
    },
    {"kind": "choose", "guard": {"kind": "question", "sourceObjectId": "<burst-id>", "instruction": "Pay Kicker {4} ?"}, "select": {"answer": false}},
    {"kind": "choose", "guard": {"kind": "target", "targetSourceId": "<burst-id>", "targetRole": 0}, "select": {"objectId": "<nemesis-id>"}},
    {"kind": "choose", "guard": {"kind": "payMana"}, "select": {"objectId": "<red-source-id>", "zone": "battlefield"}},
    {"kind": "choose", "guard": {"kind": "target", "targetSourceId": "<nemesis-id>", "targetRole": 0}, "select": {"objectId": "<opponent-id>"}},
    {"kind": "pass_until", "destination": "my_draw"}
  ]
}
```

### End the line at Emberheart Challenger's unknown exile

With Challenger and Monstrous Rage in hand and three untapped Mountains, cast Challenger, then target that copy with Rage. Use the exact hand object ID for this single-faced creature. The line verifies that its own cast produced the permanent before committing Rage. Put Prowess on the stack first so Valiant resolves first. A different pair or an opposing response needs a fresh decision. Inspect the exiled card before passing Rage or attacking. An alternate-cost instant may already be playable, and a land or zero-cost creature may become playable when the stack clears.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 4187,
  "commandId": "rage-valiant-001",
  "view": "compact",
  "actions": [
    {
      "kind": "play",
      "select": {"objectId": "<challenger-id>", "zone": "hand"},
      "payWith": ["<mountain-A-id>", "<mountain-B-id>"]
    },
    {
      "kind": "play",
      "select": {"objectId": "<rage-id>", "zone": "hand"},
      "targets": [{"role": 0, "select": {"objectId": "<challenger-id>", "zone": "battlefield"}}],
      "payWith": ["<mountain-C-id>"],
      "expectTriggers": [
        {"sourceId": "<challenger-id>", "abilityText": "<full-prowess-text>"},
        {"sourceId": "<challenger-id>", "abilityText": "<full-valiant-text>"}
      ],
      "reevaluateAfter": true
    },
    {
      "kind": "choose", "adoptTriggerOrder": true,
      "guard": {"kind": "pickCards", "instruction": "Pick triggered ability (goes to the stack first)"},
      "select": {"objectId": "<challenger-id>", "label": "Emberheart Challenger — <full-prowess-text>"}
    }
  ]
}
```

If Challenger is already on the battlefield, omit its cast and use its current battlefield ID throughout. A preflight `reevaluation_required` with `appliedDecisions:0` allows a corrected line from the returned state. An execution interruption can include already accepted costs and plays.

To forgo the one exiled card even if it is free, submit the complete line below while Challenger and Rage are in hand, with three untapped Mountains. Copy the exact visible IDs and both full rules from Challenger. This command casts, orders the triggers, attacks with that copy and passes after damage until your own end-step priority. Another reveal, a different legal play, a rival action or an unexpected choice returns control sooner.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001", "cursor": 4187, "commandId": "cast-valiant-attack-001",
  "declineExiledCard": {"sourceId": "<challenger-id>", "abilityText": "<full-valiant-text>"},
  "actions": [
    {"kind": "play", "select": {"objectId": "<challenger-id>", "zone": "hand"}, "payWith": ["<mountain-A-id>", "<mountain-B-id>"]},
    {
      "kind": "play", "select": {"objectId": "<rage-id>", "zone": "hand"}, "payWith": ["<mountain-C-id>"],
      "targets": [{"role": 0, "select": {"objectId": "<challenger-id>", "zone": "battlefield"}}],
      "expectTriggers": [
        {"sourceId": "<challenger-id>", "abilityText": "<full-prowess-text>"},
        {"sourceId": "<challenger-id>", "abilityText": "<full-valiant-text>"}
      ]
    },
    {"kind": "choose", "adoptTriggerOrder": true,
     "guard": {"kind": "pickCards", "instruction": "Pick triggered ability (goes to the stack first)"},
     "select": {"objectId": "<challenger-id>", "label": "Emberheart Challenger — <full-prowess-text>"}},
    {"kind": "attack", "attackers": ["<challenger-id>"]},
    {"kind": "pass_until", "destination": "end_step", "policy": "if_no_play"}
  ]
}
```

If Valiant is already on top of the stack, copy the actual `expectedStackIds` from `decision.visibleStackArgs` and name its stack object in the consent.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001", "cursor": 4200, "commandId": "valiant-attack-002",
  "expectedStackIds": ["<valiant-stack-id>", "<prowess-stack-id>", "<rage-stack-id>"],
  "declineExiledCard": {"sourceId": "<challenger-id>", "abilityText": "<full-valiant-text>", "stackId": "<valiant-stack-id>"},
  "actions": [
    {"kind": "attack", "attackers": ["<challenger-id>"]},
    {"kind": "pass_until", "destination": "end_step", "policy": "if_no_play"}
  ]
}
```

A new command needs its own decision about the card.

### Cast a Saga and resolve its first chapter

With a Mountain available and no attackers, use Kumano's object ID from your hand in both places. Copy the complete chapter I rule from that copy's visible `rules`, including its chapter prefix. XMage identifies the front face separately once it enters. The executor follows the announced spell through its witnessed resolution to the visible permanent.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 2457,
  "commandId": "saga-entry-001",
  "view": "compact",
  "actions": [
    {
      "kind": "play",
      "select": {"objectId": "<kumano-hand-id>", "zone": "hand"},
      "payWith": [{"sourceId": "<mountain-id>", "color": "R"}],
      "expectTriggers": [{"sourceId": "<kumano-hand-id>", "abilityText": "<full-visible-chapter-I-rule>"}]
    },
    {"kind": "pass_until", "destination": "end_step", "policy": "if_no_play"}
  ]
}
```

On a later turn, inspect the draw first. To announce chapter II or III before entering your first main phase, start the line with `{"kind":"choose","decisionId":"<observed-draw-priority>","choiceId":"<visible-pass-choice>","expectTriggers":[{"sourceId":"<saga-battlefield-id>","abilityText":"<exact-next-chapter-text>"}]}`, then include the land or other justified actions. A forecast attached to the land starts when that land is selected, after the implicit pass to the main phase. Each Saga needs its own source ID. An ordering prompt still needs its own choice.

Kumano's chapter II creates a delayed trigger for the next creature spell. If chapter II resolved and Kumano is still on your battlefield, put a second forecast on the creature's `play`. Use Kumano's battlefield ID again. In XMage the delayed ability reads `When you next cast a creature spell this turn, that creature enters with an additional +1/+1 counter on it.` That is the public body of this specific chapter after its `II - ` prefix. Other cards can create delayed abilities whose exact text is unavailable until they trigger.

## Choose when to pass

| Intention | Final action |
| --- | --- |
| Cede priority once and see whether the opponent commits | `{"kind":"pass_priority"}` |
| Continue while no optional play is offered until your next upkeep, before the draw when that window is available | `{"kind":"pass_until","destination":"my_upkeep"}` |
| Continue while no optional play is offered until you can plan from your next draw | `{"kind":"pass_until","destination":"my_draw"}` |
| Stop at the current turn's end step | `{"kind":"pass_until","destination":"end_step"}` |
| Stop at your postcombat priority in the current turn | `{"kind":"pass_until","destination":"current_turn","step":"POSTCOMBAT_MAIN","priority":"self"}` |
| Deliberately give up ordinary priority until your next draw | `{"kind":"pass_until","destination":"my_draw","policy":"decline_optional","stopOn":[]}` |
| Hold up mana and stop when the rival casts a spell or declares attackers | `{"kind":"pass_until","destination":"my_draw","policy":"decline_optional","stopOn":["new_spell","attackers_declared"]}` |

When a safe pass stops at your ordinary priority with an empty stack, its receipt can include `priorityOptions`. The opportunity stays open. Check your visible responses, including free plays and useful activations. Respond now if appropriate, or copy `priorityOptions.passOnce` to pass one priority. To decline the same visible options up to the original boundary, send `receipt.priorityOptions.declineKnown` first with `receipt.state.cursor` and a fresh command ID. It must also be last if it carries `stopOn`. For an intermediate `current_turn` boundary, the rest of your guarded line can follow it. A change to the legal options or an uncovered required choice returns control.

The default `if_no_play` policy checks the engine's actual choices. Tapped lands and zero mana can coexist with a legal land drop, free spell, alternate cost or activation. A standalone final pass continues through pass-only or plain-mana priority, including after rival actions. With `stopOn` omitted, the pass retains existing guards when settling an earlier action, visible combat, an adopted stack or a decision-bound decline. `decline_optional` gives up optional plays along the way, including land drops.

Set `stopOn` only on the final pass. `new_information` watches for information newly available to your seat, such as an earlier draw, look or reveal. `new_spell` watches for an actual rival cast, and `attackers_declared` watches for a completed rival declaration with at least one attacker. A land drop or a triggered ability alone does not satisfy either of those two events. Use `stopOn:[]` with `decline_optional` to pass through everything that asks for ordinary priority. A required decision such as blockers, discard or a target, a configured table stop, a rollback or game end still returns control. An event returns its own reason at the next decision. The destination itself keeps its first decision available.

For example, pass to your own draw and stop early if your seat receives new information:

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 412,
  "commandId": "pass-watch-reveal-001",
  "view": "compact",
  "actions": [{"kind":"pass_until","destination":"my_draw","policy":"decline_optional","stopOn":["new_information"]}]
}
```

For a bluff, hold your resources open and choose the single priority handoff or a deliberate pass to a specified stop. A brief `{"kind":"pace","delayMs":250}` before the pass is optional and capped by the current clocks. A delay does not establish what the opponent holds. Use `wait_for_decision` when you intend only to observe.

When a creature could attack but you intend to keep it back, include `{"kind":"attack","attackers":[]}` before the terminal pass. If none can attack and XMage skips the declaration, plan the postcombat play or terminal pass directly. An explicit empty attack queued for a skipped declaration can stop at postcombat priority. Resume from the returned cursor and include only the actions still to play.

`my_draw` binds when the terminal pass begins, after any earlier actions in the line. From your own untap or upkeep it aims for this turn's draw. From later in your turn or during the opponent's turn, it aims for your next turn's draw. A normal draw occurs before the draw step's priority. A guarded pass with `stopOn` omitted can stop at either player's upkeep with `before_draw_trigger` when a public permanent can trigger on the upcoming draw and upkeep offers you a legal non-mana play. With only a pass or plain mana, the pass continues. You can then start a deliberate pass if you want to let that draw happen. `lastDestination` shows the actual boundary, including when `destination_skipped` reports a skipped window.

When the current mulligan decision offers Keep and you know your opening line, you can submit that exact Keep with the first land and a terminal pass. The executor returns control at an unplanned bottom prompt or when the opponent starts. When you play first and skip the draw, a terminal `my_draw` after the land aims for your next turn. Use `pass_priority` if you intend to cede just once after the land. Replan after any actual draw.

`current_turn` requires at least one exact `phase`, `step` or `priority` condition. Multiple conditions must all match. `priority:"self"` alone means any position where you currently have it, which may already be true. Use `pass_priority` for one handoff or `pass_until` for a named boundary. For a play at a specific window, put `pass_until` with `destination:"current_turn"`, an explicit step or phase, and `priority:"self"` immediately before that action. Use `if_no_play` to preserve optional priority on the way or `decline_optional` when you deliberately yield it. Use `pass_priority`, `end_step`, `my_upkeep` or `my_draw` at the end of a line.

## London mulligan

In this XMage version, taking a London mulligan draws a fresh seven. In a two-player Pioneer game, XMage asks you to put one card on the bottom **before** it offers Keep or Mulligan again. If you mulligan a second time, inspect the new seven and answer two successive bottom-card prompts. You then decide whether to keep five.

For an observed mulligan, bottom-card, starting-player or target prompt, each discrete legal option can include a copyable `playLineAction`. Choose the option using its label or visible object, then use its action and the cursor from that same receipt. For example, once you decide to keep this hand:

```js
const state = receipt.state;
const keep = state.decision.choices.find(choice => choice.label === "Keep");
const args = {
  gameId: state.gameId, cursor: state.cursor, commandId: crypto.randomUUID(),
  actions: [keep.playLineAction], waitMs: 25000, view: "compact"
};
```

On a named seat include your assigned outer `playerId`. If the server returns `stale_decision`, check the current prompt and applied count before choosing again. A later prompt may offer different options.

Here are three separate `play_line` calls for one mulligan. At each prompt, read the current `state.cursor`, `decision.kind`, `decision.id` and legal `choices`. Copy the selected **choice ID**, including when several copies of a card have the same name. The cursors and IDs below are examples.

1. The opening decision has kind `mulligan`. To redraw this hand, choose its Mulligan button.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 250,
  "commandId": "london-redraw-001",
  "actions": [{"kind": "choose", "decisionId": "opening-decision", "choiceId": "take-mulligan"}]
}
```

2. Read the new seven. At the `mulliganBottom` prompt, select the card you want to put on the bottom. In this hand it is a surplus Forest.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 251,
  "commandId": "london-bottom-002",
  "actions": [{"kind": "choose", "decisionId": "bottom-decision", "choiceId": "bottom-forest"}]
}
```

3. Once the current kind is `mulligan` again, evaluate the remaining six. To keep them, use the Keep choice from this decision. If a different prompt appears, follow that prompt and its legal choices.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 252,
  "commandId": "london-keep-003",
  "actions": [{"kind": "choose", "decisionId": "redrawn-decision", "choiceId": "keep-six"}]
}
```

Once you have inspected the redrawn seven, you may already know which card to bottom, which six to keep and which land to play. On the play, submit those three intentions from the final `mulliganBottom` prompt. Match the next Keep button by its exact prompt text for that hand size. Select a land that remains in your hand. The first player's skipped draw allows the line to continue through upkeep. An opponent's first turn, a new draw or a different prompt returns control.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 251,
  "commandId": "opening-land-after-bottom",
  "actions": [
    {"kind": "choose", "decisionId": "bottom-decision", "choiceId": "bottom-forest"},
    {"kind": "choose", "guard": {"kind": "mulligan", "instruction": "Mulligan down to 5 cards?"}, "select": {"label": "Keep"}},
    {"kind": "play", "playAs": "land", "select": {"objectId": "<remaining-land-id>", "zone": "hand"}}
  ]
}
```

## Express every visible engine choice

When you intend to attack with every legal attacker, queue `{"kind":"attack","attackers":"all"}` in the line. For selective attacks, use the intended attacker IDs; a plain list attacks the opposing player even when a planeswalker or battle is available. Use `assignments` with `defenderId` to attack a planeswalker or battle. A token that an expected attack trigger creates tapped and attacking, such as Den of the Bugbear's Goblin, joins its source's defender unless you name `tokenDefenderId`. To press a single visible `attack_all`, `confirm_attack` or `confirm_block` button, copy its `playLineAction` with the current `decisionId` and `choiceId`.

Use `{"kind":"choose","decisionId":"<observed prompt>","choiceId":"<legal option>"}` for any observed engine choice, including mulligan, cards to put on the bottom, attackers, blockers, mode, targets, mana or costs. Supply the engine's requested numeric or array `value` when shown. For a future choice, use a typed guard and unique `select`. A known Yes/No question can use `guard:{kind:"question",sourceObjectId:"<visible source>"}` with `select:{answer:false}`. For named alternatives such as Odd and Even, select the exact strategic label with the question’s instruction guard. For prompts without typed projection, keep the exact `guard.instruction`.

- **Choose sources across the whole line.** Copy each intended payment from the legal source’s `payWithOptions` into that action’s `payWith`. For example, choose distinct Mountains for distinct taps. If the first activation taps four lands, select an available source for Mutavault’s later activation. An effect that untaps a land can make it available again. `source_unavailable` identifies the action and payment index. Read the applied count before continuing. If a payment is already open, use the legal choice’s `playLineAction` to finish it from the returned state.
- **Play and pay.** A `play` uses a unique visible selector. It waits for an empty stack by default. Use `when:"priority"` for a deliberate response on the stack. `payWith` accepts a source object ID or `{sourceId:"<land object>",color:"U"}`. Include the projected `abilityId` when multiple options produce the same color. A mana ability granted by another permanent, such as Urborg's {B} on every land, gets a new engine ID whenever effects apply. A recently observed ID still pays from the same source and color; when only one ability makes that color, `{sourceId,color}` is enough. The executor selects a legal engine option and applies its effects. Only omit chosen sources when relying on configured engine auto-payment.
- **Land intent.** Use `{"kind":"play","playAs":"land","select":{"objectId":"<card object ID>","zone":"hand"}}` when a card has another action such as Boseiju's Channel. The line uses the engine-confirmed land play and can select a single typed land option from its picker. If two land faces are available, choose the observed face by its exact ID.
- **Modes and special actions.** The XMage ability picker has kind `panel`. On `play`, use `mode` for an exact modal option, its printed flavor name, or a cast face. For Unholy Annex // Ritual Chamber, set `mode:"Unholy Annex"` or `mode:"Cast Unholy Annex"` and include the exact `payWith` in that same `play`. For example, choose `{sourceId:"<blooming-marsh-id>",color:"B"}` for black mana from Blooming Marsh. The same `mode` names an alternative cost or an ability played from hand. `mode:"Evoke"` (or the label `"Cast with Evoke alternative cost"`) answers the engine's alternative-cost list, and `mode:"Cycling"` or `mode:"Channel"` activates that ability instead of casting the card. The `payWith` of that `play` pays it either way. A `play` without `mode` is a normal cast: the executor answers the alternative-cost list with no alternative cost. Use `modeId` for an observed option ID or `spellAbilityId` for a legal spell option from `spellAbilities`. When the priority decision shows only one legal cast option, the executor can select the matching typed face. A future panel can be guarded by `sourceObjectId` with `select.abilityId`. Plot uses `expectCast:false` on the opening `play`.
- **Activate a permanent.** Send `{kind:"activate",sourceId,abilityId,abilityText,payWith:[manaSourceId]}` for a visible own non-mana ability such as Mutavault's animation or Fel's loyalty ability. Copy the legal ID and full rule from the same `nonManaAbilities` entry on the priority choice. Include known `targets` in engine order and `when:"priority"` if responding on the stack. The executor verifies the picker or stack identity and the payment's source.
- **Optional casting costs.** Queue a separate guarded `choose` for an announced kicker, buyback or similar question, with `guard:{kind:"question",sourceObjectId, instruction}` and `select:{answer:true}` or `{answer:false}`. For Burst Lightning, declare the cast first, then the exact kicker question, then the target and each guarded `payMana` choice. Targets and payments on `play` are expanded immediately after the cast, so put them in separate guarded choices when a cost question must come first. The engine can omit a question when the cost is unavailable. Replan if the observed order, source or payment changes.
- **Targets.** For a creature on the battlefield, use `{role:0,select:{objectId:"<visible creature>",zone:"battlefield"}}`. The role is zero-based within the chosen mode. The optional outer `targetZone` guards the set of eligible zones reported by XMage. A spell that can target a creature or a player can report `ALL` even when you choose a creature on the battlefield. Omit the outer guard unless you observed its value. The executor checks the source and live legal target. An exact `instruction` guard also works. Use `Select a player` for Thoughtseize and `Select an opponent` for Duress when those are the published prompts. Include known targets and mana in the initial line and reconsider once the hand is revealed. To resume an unpaid spell at its observed casting prompt, use a `choose` with the exact target guard, then guarded `payMana` choices. Reckless Rage needs the opponent's creature and your creature in the order XMage asks for each role. If a mode comes first, follow the published prompt order. An engine-selected target is accepted when the exact spell instance records it in the declared target role. A changed target or unverified role needs a fresh decision.
- **Predictable triggers and Ward.** Declare an own trigger with `expectTriggers` using its visible source ID and exact public ability text. Opposing Ward uses `expectTargetTriggers` with the public Ward source ID, your spell's `targetingCardId` and the exact public Ward text. Queue a guarded answer to the Ward question and a guarded choice of the exact card to discard or cost to pay. For Ward discard use `guard:{kind:"target",instruction:"Select a card (discard cost)",targetZone:"HAND"}` and select the own hand card by object ID. A different source, trigger, prompt or illegal cost returns control.
- **Simultaneous combat triggers.** Set `expectTriggers` on the attack and add the known trigger-order decision and public graveyard choices in engine order. A `pickCards` decision with `triggerOrder:true` can identify a visible source with `select.objectId` from the option's `triggerSourceId`. Include the exact label to distinguish multiple abilities from that source. When the trigger-order prompt is already visible, add `adoptTriggerOrder:true` to an exact `choose` to follow the selected own trigger and the forced final option when two remain. The executor checks their IDs, sources, ability text and order on the stack. An unknown target still needs a fresh decision.
- **Specific cards and combat.** Use IDs to distinguish copies or opposing objects with the same name. Hand selectors refer to your own visible hand. Graveyard and exile casts use a visible `cardId` without a hand zone when XMage permits the play. `attack` accepts `attackers:"all"` or selected attacker IDs. To name a destination per attacker, use `{kind:"attack",assignments:[{attackerId,defenderId}]}` with the observed player, planeswalker or battle ID. Use `{"kind":"block","assignments":[{"blockerId":"<your creature>","attackerId":"<attacking creature>"}]}` to declare and confirm exact blocks. An empty list explicitly confirms no blockers. Use an observed `choose` for additional decisions such as blocker ordering or damage allocation.

Before committing an animated land, compare combat with the opponent's plausible blocks. Count what survives, the loss of the land as a future mana source, and the return attack. Reassess the rest of the line at a new blocker decision.

The executor tracks your currently visible stack objects by default. When planning through the known resolution of an object already on the stack, `expectedStackIds` can name the exact visible stack objects to adopt. Supplying it replaces the default list, so include any of your own existing objects that the line expects to resolve. A future response is new information.

### Guard a target prompt

Use these as individual actions inside `play_line.actions`. When the visible source and its zero-based target role are known, put the source in `guard.targetSourceId` and the intended legal target in `select.objectId`. A role such as `0` can occur on many different spells and abilities. Inside a `play` action, `targets[].role` already refers to the card being played.

```json
{"kind":"choose","guard":{"kind":"target","targetSourceId":"<source-id>","targetRole":0},"select":{"objectId":"<target-id>"}}
```

When the exact instruction is known, copy its text with the same capitalization and punctuation. For example, this action matches a prompt that says `Select target player`.

```json
{"kind":"choose","guard":{"kind":"target","instruction":"Select target player"},"select":{"objectId":"<target-id>"}}
```

If neither the source and role nor the exact wording is known, stop at the prompt and answer using the observed `decisionId` and legal `choiceId`.

## Stop when your information changes

During Liliana of the Veil’s +1, each player discards a card. If you receive `reevaluation_required` with zero decisions applied while choosing your discard, send only the visible choice. Use a fresh command ID and copy the cursor, decision ID and choice ID from the returned state. Inspect the public discards in the next state before deciding whether to pass.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 1250,
  "commandId": "discard-only-001",
  "view": "compact",
  "actions": [{"kind": "choose", "decisionId": "<current-discard-decision>", "choiceId": "<your-selected-card-choice>"}]
}
```

An own draw, a reveal, a newly presented search or scry, a random result, or an actual opponent action can change the best line. Put known costs, targets and modes before the information-changing resolution. For example, cast and pay for Opt in one call, then choose from the actually observed scry prompt in a new line. Use `reevaluateAfter:true` on the final strategic intention for an uncertain outcome the tool may not recognize. The engine validates what your seat can see and do. Opponent passes and delays are incomplete evidence of hidden cards. Use the public-information hypotheses in the card catalog guide when comparing responses.

## Continue from the receipt

Check `state.rollbackRequest` first. A pending vote returns `event:"rollback"` even while a line is waiting for an engine acknowledgement. Vote before sending further play and read a fresh state after the vote.

Read `status`, `reason`, `appliedDecisions` and any error alongside the returned `state`. Replan from that state and carry forward only unreached intentions that still make sense. If `planOwnsExecution:true`, use `wait_for_decision` with the same `gameId` and `commandId`. Omit both `afterCursor` and `afterDecisionId` for a command wait. For an unknown command, read the current state and check which actions applied before submitting a fresh command. After a line stops, an ordinary wait can use the last `state.cursor`. A timeout includes the current state. `waitMs` bounds the first response wait. The game clocks keep running.

### Read a line receipt

`status` describes the command. `appliedDecisions` counts acknowledged engine decisions for that command, including automatic priority passes. `completedSteps` counts plan steps; one step can submit multiple decisions. A successful MCP response can carry a rejected or interrupted command.

An accepted target or payment may leave the effect on the stack. Confirm the resulting board or replay frame before describing the effect as resolved. For equipment, check that it actually attached to the chosen creature. If that creature leaves before resolution, a target accepted earlier does not prove an attachment.

| Observed receipt | Example and next call |
| --- | --- |
| `completed`, `appliedDecisions:0` | A pass to the end step starts in that end step. The destination is satisfied. Read the current choice from the returned state. |
| `bad_sequence` | A line contains `pass_priority` before another action. Remove the misplaced pass, keep at most one terminal pass, and use the current cursor with a new command ID. |
| `invalid_line_arguments` | A target guard specifies only role zero. Read the failing action and field in `issues`; correct the guard using the observed source and target, or the exact instruction. |
| `reevaluation_required` | A discard prompt is open after the spell was already cast. Recover the previous command if needed, compare its `requestedCursor` with the returned `state.cursor`, then answer only the current discard with a fresh command ID, its `decisionId` and legal `choiceId`. Replan the tail after the resulting change. |
| `game_changed` | The old game ID no longer refers to the current game. Read `get_game_state` on the same seat without the old game ID. Verify the table and use the returned game ID, cursor and decision. |
| Native failure without a classified reason | If an RPC fails while a decision is being sent, recover the same command using `wait_for_decision({gameId,commandId})`. Inspect its acknowledged count and current seat state. An absent acknowledgement leaves application uncertain. |

`requestedCursor` identifies the submitted line revision. `lastSubmission.cursor` identifies the revision used for the most recently attempted decision. The current projection, when present, has its own `state.cursor`; `progressCursor` can preserve an older execution revision. A schema rejection without a state projection cannot establish the current board revision.

For timing, `decision.firstObservedAtEpochMs` is the MCP server's first observation of the correlated native prompt. Polling, a board refresh, or a duplicate callback does not restart it. `lastSubmission.decisionFirstObservedAtEpochMs` retains this observation for the decision actually selected. A null value means there was no correlated observation available. `lastSubmission.dispatchedAtEpochMs` is when the MCP called the native response RPC. `acknowledgedAtEpochMs` is when the MCP observed its successful reply. `finishedAtEpochMs` also exists for a failed attempt. A null dispatch indicates no observed native dispatch. The engine currently supplies no authoritative decision-opening time in this receipt, so `decision.openedAtEpochMs` and `lastSubmission.decisionOpenedAtEpochMs` are null. The opening cursor and the times of engine priority assignment and MCP actionability are available in `decision.delivery`. Network receipt is observable at the client. An instrumented adapter may echo `receivedDecision: {decisionId, cursor, receivedAtEpochMs}` from the actual receipt with its next gameplay call. Ordinary pilots can continue directly. Record send-to-receive and receive-to-next-send separately. Attribute a pause only when corroborated by an observed wait, RPC, or decision event.

### While the opponent holds priority

If the opponent only passes, and your next decision is what to do after drawing, submit this to `play_line` from your current cursor. It passes only your own legal priority windows. Use `my_upkeep` instead when you intend to act before your draw. A single deliberate pass uses `pass_priority`; that action returns control after one pass. The destination determines which actions you authorize.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 975,
  "commandId": "pass-to-own-draw-001",
  "actions": [{"kind":"pass_until","destination":"my_draw","policy":"if_no_play"}],
  "waitMs": 0,
  "view": "compact"
}
```

For an immediate receipt use `waitMs:0`. When it says `planOwnsExecution:true`, immediately call `wait_for_decision` once with the same IDs. It returns early on a stop or rollback. If it expires while the line still owns execution, issue the same bounded wait again. Alternatively set `waitMs:25000` on the original line to receive an early terminal result in one call. Both patterns execute the same actions. The initial `waitMs` range is 0–25000 ms. A command wait accepts `timeoutMs` from 100–25000 ms. A request with `timeoutMs:45000` is invalid. Correct that field and keep the original IDs.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "commandId": "pass-to-own-draw-001",
  "timeoutMs": 25000,
  "view": "compact"
}
```

A running receipt with `waitingFor:"opponent"` has explicit opponent priority. `waitingFor:"opening_turn"` means your Keep was acknowledged and the opening transition is still pending. Null on a running receipt means the cause is unknown. `executionTime.activeMs`, `opponentPriorityMs` and `openingTurnMs` measure elapsed executor time in these states. They do not measure thinking time or attribute a delay to a player.

When the line stops, inspect its returned state and cursor. Handle a pending rollback first. With `needsAgent:true`, act on your current decision even in the opponent’s turn. Reevaluate a new bottoming choice, draw, or meaningful opponent action before spending another resource. For this pass line, `status:"completed"` and `lastDestination` identify the observed destination. With `reason:"destination_skipped"`, inspect the actual step in `lastDestination`: the first player can skip their opening draw and already be in main phase. If the line stopped before any legal prompt and `needsAgent:false`, wait for a fresh decision using its last visible cursor. Replace 982 with `state.cursor` from that stopped receipt.

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "afterCursor": 982,
  "timeoutMs": 25000,
  "view": "compact"
}
```

**Opening draw example.** You are the starting player in a two-player game. You reach your first `UPKEEP` with priority and plan to reconsider after drawing. Use that upkeep’s cursor:

```json
{
  "gameId": "00000000-0000-4000-8000-000000000001",
  "cursor": 116,
  "commandId": "opening-upkeep-draw-001",
  "actions": [{"kind":"pass_until","destination":"my_draw","policy":"if_no_play"}],
  "waitMs": 25000,
  "view": "compact"
}
```

XMage skips the starting player’s draw and presents first main. Expect `status:"interrupted"`, `reason:"destination_skipped"`, `lastDestination.turn:1` and `lastDestination.step:"PRECOMBAT_MAIN"`. Use the returned main-phase cursor to plan your land and spells.

A `status:"rejected"` line receipt means that submission applied zero decisions. Read `stage`, `code`, `message`, and `recovery` in the structured result or its text copy. A `schema` receipt gives `issues[].path` and the zero-based `actionIndex` for cross-field constraints. A `preflight` receipt may give the latest state for your seat in that game. Use its cursor when `recovery` says `replan_from_state`. For `recover_running_command` or `recover_original_command`, recover the existing line first. It can still own execution. An accepted line can return `stage:"execution"` with an interruption and some applied decisions. Clients can also reject a request before delivering it to Thoughtseize. Read the client validation detail and check the tool's current schema when this happens.

If the transport drops the receipt, repeat the identical `play_line` command ID and payload to recover in-process progress. When the engine acknowledgement itself is uncertain, reconcile the current game before any new command. A restart can expire the receipt. Unknown is not proof that nothing happened. Keep the decision loop active while waiting. Use `concede` when the position is lost and there are no plausible outs. The tool cancels the unapplied remainder before sending the concession.

## Compatibility

Older clients can still use `play_turn`, `play_sequence` or `submit_sequence` with the schemas they actually see. A legacy answer can use `expectCast` for a visible legal spell. A legacy guarded sequence stops at `turn_changed`. Legacy standalone `pass_until` actively declines optional plays within the observed turn and can continue through opponent responses. `END_TURN` is the engine's end step. After a legacy interruption, read the sequence receipt and fresh state, then replan only the unapplied part.
