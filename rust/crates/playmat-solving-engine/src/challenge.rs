//! Interactive human seat for the same frozen ruleset runner used by local tournaments.
//!
//! The human plays on the web client's board: every question goes out as the prompt the game host renders for a live
//! game (`playmat_host::prompts`, Java's callbacks), with the host's stable object ids, and the board's answers (a
//! clicked card, a tapped land, Done) come back as the host's calls. An answer can also name one of the decision's
//! options directly.

use super::{play_game, write_json_line, Answer, CardDb, Game, GameRequest, Observation, OptionView};
use playmat_engine::decide::Query;
use playmat_host::ids::Ids;
use playmat_host::prompts;
use playmat_host::skips::{Passing, Settings};
use serde::Deserialize;
use serde_json::{json, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, BufRead, Read, Write};

pub(super) trait HumanSeat {
    fn choose(&mut self, game: &Game, id: usize, decision: &str, query: Option<&Query>, observation: &Observation,
              options: &[OptionView]) -> Result<Answer, String>;

    /// What happened between the human's prompts, from the human's seat: a decision the bot just made (`decision`,
    /// the board as the bot saw it), or the board after the engine committed a change (`None`). The client plays these
    /// back at a readable pace and keeps them for the game's replay.
    fn step(&mut self, _game: &Game, _decision: Option<serde_json::Value>) -> Result<(), String> {
        Ok(())
    }
}

struct JsonLines<'a, R, W> {
    input: &'a mut R,
    output: &'a mut W,
    /// the board last sent (in the engine's references), so an unchanged board is not sent again
    shown: Option<serde_json::Value>,
    /// the client's ids for the objects and players, stable while an object moves and in a replay of the game
    ids: Ids,
    /// the human's "pass until…" keys and priority stops, as a live game's host applies them
    passing: Passing,
    settings: Settings,
}

const NAMES: [&str; 2] = ["You", "Ruleset Bot"];
/// "Pass until…" keys the board sends as player actions
const PASS_ACTIONS: [&str; 5] = ["PASS_PRIORITY_UNTIL_TURN_END_STEP", "PASS_PRIORITY_UNTIL_NEXT_TURN",
    "PASS_PRIORITY_UNTIL_MY_NEXT_TURN", "PASS_PRIORITY_UNTIL_STACK_RESOLVED", "PASS_PRIORITY_CANCEL_ALL_ACTIONS"];

/// An answer to the open decision: one of its options, or what the board sent
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    id: usize,
    #[serde(default)]
    option: Option<String>,
    #[serde(default)]
    call: Option<Call>,
}

/// The web client's game calls (`sendPlayerUUID`, `sendPlayerBoolean`, …, `sendPlayerAction`)
#[derive(Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase", deny_unknown_fields)]
enum Call {
    Uuid(Option<String>),
    Boolean(bool),
    Integer(i32),
    String(String),
    ManaType(String),
    Action(String),
}

fn read_line(input: &mut impl BufRead, limit: u64) -> io::Result<Vec<u8>> {
    let mut line = Vec::new();
    input.take(limit + 1).read_until(b'\n', &mut line)?;
    if line.last() != Some(&b'\n') || (line.len() as u64) > limit {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "missing or oversized challenge input"));
    }
    Ok(line)
}

/// A seat's player id: a version 4 UUID made from the game's seed, the same in every replay of the game
fn player_id(seed: i64, seat: usize) -> String {
    let part = |salt: u8| {
        let mut hasher = DefaultHasher::new();
        ("challenge-player", seed, seat, salt).hash(&mut hasher);
        hasher.finish()
    };
    let (a, b) = (part(1), part(2));
    format!("{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}", (a >> 32) as u32, (a >> 16) as u16, a as u16 & 0x0fff,
        (b >> 48) as u16 & 0x3fff | 0x8000, b & 0xffff_ffff_ffff)
}

/// The question as the board's prompt (`{method, data}`), in the engine's references
fn board_prompt(game: &Game, decision: &str, query: Option<&Query>, observation: &Observation, options: &[OptionView])
    -> Value {
    let kept = 7usize.saturating_sub(observation.mulligans);
    match (decision, query) {
        ("mulligan", _) => prompts::mulligan(kept.saturating_sub(1)),
        ("bottom", _) => prompts::mulligan_bottom(game, 0, game.player(0).hand.len().saturating_sub(kept).max(1)),
        (_, Some(query)) => {
            let mut prompt = prompts::prompt(game, 0, query);
            // "Choose a card name": the names the engine offers
            if matches!(query, Query::Choice { choices, .. } if choices.is_empty()) {
                let names: Vec<&Value> = options.iter().filter_map(|option| option.value.as_ref()).collect();
                prompt["data"]["choice"]["choices"] = json!(names);
                prompt["data"]["choice"]["searchEnabled"] = json!(true);
            }
            prompt
        }
        _ => json!({"method":"GAME_SELECT", "data":{"message":"Choose", "options":{}}}),
    }
}

impl<R: BufRead, W: Write> JsonLines<'_, R, W> {
    /// The board in the client's ids, as the game host sends it
    fn board_view(&mut self, game: &Game, view: Value) -> Value {
        let mut view = self.ids.map(game, view);
        // a spell's card is the card it was in hand: the client follows the card from hand to stack by it
        if let Some(Value::Object(stack)) = view.get_mut("stack") {
            for (id, card) in stack.iter_mut() {
                if card.get("cardId").and_then(Value::as_str) == Some("?") {
                    card["cardId"] = json!(id);
                }
            }
        }
        if let Some(Value::Array(players)) = view.get_mut("players") {
            for (seat, player) in players.iter_mut().enumerate() {
                player["isHuman"] = json!(seat == 0);
            }
        }
        view
    }

    /// The answer a board call gives the open decision; none when the decision can't take it (a pass key outside
    /// priority, a card that can't be picked) and is asked again
    fn reply(&mut self, game: &Game, query: Option<&Query>, options: &[OptionView], call: Call) -> Option<Answer> {
        let answer = match call {
            Call::Action(action) => {
                let passes = PASS_ACTIONS.contains(&action.as_str()) && self.passing.press(&action, game);
                return options.iter().find(|option| option.answer == Answer::Bool(false))
                    .filter(|_| passes && matches!(query, Some(Query::Priority { .. })))
                    .map(|pass| pass.answer.clone());
            }
            Call::Uuid(Some(uuid)) => self.ids.answer(game, &uuid).unwrap_or(Answer::Unknown),
            // no id: a dialog's cancel or done
            Call::Uuid(None) => Answer::Bool(false),
            Call::Boolean(value) => Answer::Bool(value),
            Call::Integer(value) => Answer::Int(value),
            Call::String(value) => Answer::Text(value),
            Call::ManaType(value) => Answer::ManaType(value),
        };
        let fits = match query {
            // the engine asks again after an answer it can't use (a tapped land, a card that can't be cast now), as
            // Java's dialogs do
            Some(query) => query.accepts(&answer),
            // the mulligan and the cards put on the bottom are asked by the runner itself: only its options
            None => options.iter().any(|option| option.answer == answer),
        };
        fits.then_some(answer)
    }
}

impl<R: BufRead, W: Write> HumanSeat for JsonLines<'_, R, W> {
    fn choose(&mut self, game: &Game, id: usize, decision: &str, query: Option<&Query>, observation: &Observation,
              options: &[OptionView]) -> Result<Answer, String> {
        // the human's priority stops and "pass until…" keys pass without asking
        if matches!(query, Some(Query::Priority { .. })) && self.passing.passes(game, 0, &self.settings) {
            if let Some(pass) = options.iter().find(|option| option.answer == Answer::Bool(false)) {
                return Ok(pass.answer.clone());
            }
        }
        let raw = playmat_engine::view::game_view(game, 0, &NAMES);
        self.shown = Some(raw.clone());
        self.ids.clear();
        let view = self.board_view(game, raw);
        let board = board_prompt(game, decision, query, observation, options);
        let board = self.ids.map(game, board);
        let mut state = json!({"type":"decision", "id":id, "decision":decision,
                              "view":view, "board":board, "context":observation, "options":options});
        if let Some(Query::YesNo { message } | Query::Choice { message, .. }) = query {
            state["prompt"] = json!(message);
        }
        loop {
            write_json_line(self.output, &state).map_err(|error| error.to_string())?;
            let line = read_line(self.input, 4096).map_err(|error| error.to_string())?;
            let choice: Choice = serde_json::from_slice(&line).map_err(|_| "invalid challenge choice")?;
            if choice.id != id {
                return Err("challenge choice is for a different prompt".into());
            }
            match (choice.option, choice.call) {
                (Some(option), None) => {
                    return options.iter().find(|candidate| candidate.id == option)
                        .map(|candidate| candidate.answer.clone())
                        .ok_or_else(|| "challenge choice is outside the current legal options".into());
                }
                (None, Some(call)) => {
                    if let Some(answer) = self.reply(game, query, options, call) {
                        return Ok(answer);
                    }
                }
                _ => return Err("invalid challenge choice".into()),
            }
        }
    }

    fn step(&mut self, game: &Game, decision: Option<serde_json::Value>) -> Result<(), String> {
        let raw = playmat_engine::view::game_view(game, 0, &NAMES);
        if decision.is_none() && self.shown.as_ref() == Some(&raw) {
            return Ok(());
        }
        let view = self.board_view(game, raw.clone());
        let mut step = json!({"type":"step", "view":view});
        if let Some(decision) = decision {
            step["decision"] = decision;
        }
        write_json_line(self.output, &step).map_err(|error| error.to_string())?;
        self.shown = Some(raw);
        Ok(())
    }
}

pub(super) fn run(db: &CardDb, input: &mut impl BufRead, output: &mut impl Write) -> io::Result<()> {
    let request = read_line(input, 1024 * 1024).and_then(|line| {
        serde_json::from_slice::<GameRequest>(&line).map_err(io::Error::other)
    });
    let mut request = match request {
        Ok(request) => request,
        Err(_) => return write_json_line(output, &json!({"type":"error","error":"invalid challenge request"})),
    };
    request.decision_override = None;
    request.strategy_override = None;
    request.trace = false;
    request.native_replay = false;
    request.native_replay_stream = false;
    request.native_replay_live = false;
    let players = vec![player_id(request.seed, 0), player_id(request.seed, 1)];
    let ids = Ids::new(&format!("challenge-{}", request.seed), players);
    let mut human = JsonLines { input, output, shown: None, ids, passing: Passing::default(),
        settings: Settings::parse(None) };
    match play_game(db, request, None, Some(&mut human)) {
        Ok(result) => write_json_line(human.output, &json!({
            "type":"finished", "status":if result.status == "complete" { "complete" } else { "incomplete" },
            "winner":result.winner, "turns":result.turns,
        })),
        Err(_) => write_json_line(human.output, &json!({"type":"error","error":"challenge deck or ruleset is invalid"})),
    }
}
