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
    assert_eq!(wire[0]["view"]["myPlayerId"], "P0");
    assert!(!wire[0].to_string().contains("Shock"));
    assert_eq!(wire[1]["type"], "finished");
    assert_eq!(wire[1]["status"], "incomplete");
}

#[test]
fn challenge_remains_a_game_against_the_published_ruleset() {
    struct Pass;
    impl challenge::HumanSeat for Pass {
        fn choose(&mut self, _: &Game, _: usize, _: &str, _: &Observation, options: &[OptionView], _: Option<&str>) -> Result<Answer, String> {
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
        fn choose(&mut self, _: &Game, _: usize, _: &str, _: &Observation, options: &[OptionView], _: Option<&str>) -> Result<Answer, String> {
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
