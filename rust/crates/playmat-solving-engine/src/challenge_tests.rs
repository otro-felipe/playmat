use super::*;
use serde_json::{json, Value};
use std::io::Cursor;

fn challenge_request() -> Value {
    json!({"seed":7,"first":0,"turn_cap":3,"open_archetypes":true,
        "archetypes":["human","opponent"],
        "decks":[{"main":{"Island":60}},{"main":{"Mountain":56,"Shock":4}}],
        "rulesets":[{"id":"human","version":"manual","archetype":"human","rules":[]},
          {"id":"opponent","version":"1","archetype":"opponent","rules":[
           {"id":"opponent-keeps","title":"Keep at seven","explanation":"Keep the first hand.",
            "priority":1,"decision":"mulligan","then":{"type":"keep"}}]}]})
}

#[test]
fn challenge_sends_only_human_state_and_refuses_a_different_prompt() {
    let input = format!("{}\n{}\n", challenge_request(), json!({"id":999,"option":"option-1"}));
    let mut output = Vec::new();
    challenge::run(&playmat_engine::cards(), &mut Cursor::new(input), &mut output).unwrap();
    let wire: Vec<Value> = String::from_utf8(output).unwrap().lines()
        .map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(wire[0]["type"], "decision");
    assert_eq!(wire[0]["decision"], "mulligan");
    assert_eq!(wire[0]["view"]["opponentHands"], json!({}));
    let me = wire[0]["view"]["myPlayerId"].as_str().unwrap();
    assert_eq!(me.len(), 36, "the board's player ids are UUIDs");
    assert_eq!(wire[0]["view"]["players"][0]["playerId"], me);
    assert_eq!(wire[0]["board"]["method"], "GAME_ASK");
    assert_eq!(wire[0]["board"]["data"]["options"]["webPrompt"], "mulligan");
    assert!(!wire[0].to_string().contains("Shock"));
    assert_eq!(wire[1]["type"], "finished");
    assert_eq!(wire[1]["status"], "incomplete");
}

#[test]
fn challenge_remains_a_game_against_the_published_ruleset() {
    struct Pass;
    impl challenge::HumanSeat for Pass {
        fn choose(&mut self, _: &Game, _: usize, _: &str, _: Option<&Query>, _: &Observation, options: &[OptionView]) -> Result<Answer, String> {
            options.first().map(|option| option.answer.clone()).ok_or_else(|| "missing option".into())
        }
    }
    let request = serde_json::from_value(challenge_request()).unwrap();
    let result = play_game(&playmat_engine::cards(), request, None, Some(&mut Pass)).unwrap();
    assert!(result.decisions.iter().any(|row| row.seat == 1 && row.rule_id.as_deref() == Some("opponent-keeps")));
}

#[test]
fn challenge_streams_the_bots_decisions_and_the_board_from_the_humans_seat() {
    #[derive(Default)]
    struct Watch { decisions: Vec<Value>, boards: Vec<Value> }
    impl challenge::HumanSeat for Watch {
        fn choose(&mut self, _: &Game, _: usize, _: &str, _: Option<&Query>, _: &Observation, options: &[OptionView]) -> Result<Answer, String> {
            options.iter().find(|option| matches!(option.kind, "keep" | "pass")).or(options.first())
                .map(|option| option.answer.clone()).ok_or_else(|| "missing option".into())
        }
        fn step(&mut self, game: &Game, decision: Option<Value>) -> Result<(), String> {
            self.boards.push(playmat_engine::view::game_view(game, 0, &["You", "Ruleset Bot"]));
            if let Some(decision) = decision {
                self.decisions.push(decision);
            }
            Ok(())
        }
    }
    let mut request: GameRequest = serde_json::from_value(challenge_request()).unwrap();
    request.trace = false;
    let mut watch = Watch::default();
    play_game(&playmat_engine::cards(), request, None, Some(&mut watch)).unwrap();
    let keep = watch.decisions.iter().find(|row| row["rule_id"] == "opponent-keeps").expect("the bot's mulligan decision");
    assert_eq!(keep["seat"], 1);
    assert_eq!(keep["decision"], "mulligan");
    assert!(watch.decisions.iter().all(|row| row["seat"] == 1));
    assert!(watch.boards.len() > watch.decisions.len(), "committed boards arrive between decisions");
    assert!(watch.boards.iter().all(|view| view["opponentHands"] == json!({}) && view["myPlayerId"] == "P0"));
}

/// The board's calls drive the game: a click the decision can't take is asked again, never an error.
#[test]
fn challenge_answers_the_boards_calls_with_the_hosts_ids() {
    fn wire(input: String) -> Vec<Value> {
        let mut output = Vec::new();
        challenge::run(&playmat_engine::cards(), &mut Cursor::new(input), &mut output).unwrap();
        String::from_utf8(output).unwrap().lines().map(|line| serde_json::from_str(line).unwrap())
            .filter(|message: &Value| message["type"] != "step").collect()
    }
    let request = challenge_request();
    let keep = json!({"id":1,"call":{"type":"boolean","value":false}});
    let first = wire(format!("{request}\n{keep}\n"));
    assert_eq!(first[0]["decision"], "mulligan");
    let priority = &first[1];
    assert_eq!(priority["type"], "decision");
    assert_eq!(priority["decision"], "priority");
    assert_eq!(priority["board"]["method"], "GAME_SELECT");
    let id = priority["id"].as_u64().unwrap();
    let hand: Vec<String> = priority["view"]["myHand"].as_object().unwrap().keys().cloned().collect();
    let playable: Vec<String> = priority["view"]["canPlayObjects"]["objects"].as_object().unwrap().keys().cloned().collect();
    assert!(!playable.is_empty() && playable.iter().all(|card| hand.contains(card)), "the board's ids name the hand's cards");
    // an id nobody has: the same decision again
    let unknown = json!({"id":id,"call":{"type":"uuid","value":"00000000-0000-4000-8000-000000000000"}});
    let again = wire(format!("{request}\n{keep}\n{unknown}\n"));
    assert_eq!(again[2]["type"], "decision");
    assert_eq!(again[2]["decision"], "priority");
    // the land, clicked: played
    let land = json!({"id":id,"call":{"type":"uuid","value":playable[0]}});
    let played = wire(format!("{request}\n{keep}\n{land}\n"));
    let after = &played[2];
    assert_eq!(after["type"], "decision");
    assert!(after["view"]["players"][0]["battlefield"].as_object().unwrap().contains_key(&playable[0]),
        "the card keeps its id on the battlefield");
    // F5: passes now and until the next turn
    let pass = json!({"id":id,"call":{"type":"action","value":"PASS_PRIORITY_UNTIL_NEXT_TURN"}});
    let passed = wire(format!("{request}\n{keep}\n{pass}\n"));
    assert!(passed[2]["type"] == "finished" || passed[2]["view"]["turn"].as_u64() > priority["view"]["turn"].as_u64());
}
