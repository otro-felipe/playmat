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
