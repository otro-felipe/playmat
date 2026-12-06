//! Interactive human seat for the same frozen ruleset runner used by local tournaments.

use super::{play_game, write_json_line, Answer, CardDb, Game, GameRequest, Observation, OptionView};
use serde::Deserialize;
use serde_json::json;
use std::io::{self, BufRead, Read, Write};

pub(super) trait HumanSeat {
    fn choose(&mut self, game: &Game, id: usize, decision: &str, observation: &Observation,
              options: &[OptionView], prompt: Option<&str>) -> Result<Answer, String>;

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
    /// the board last sent, so an unchanged board is not sent again
    shown: Option<serde_json::Value>,
}

const NAMES: [&str; 2] = ["You", "Ruleset Bot"];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    id: usize,
    option: String,
}

fn read_line(input: &mut impl BufRead, limit: u64) -> io::Result<Vec<u8>> {
    let mut line = Vec::new();
    input.take(limit + 1).read_until(b'\n', &mut line)?;
    if line.last() != Some(&b'\n') || (line.len() as u64) > limit {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "missing or oversized challenge input"));
    }
    Ok(line)
}

impl<R: BufRead, W: Write> HumanSeat for JsonLines<'_, R, W> {
    fn choose(&mut self, game: &Game, id: usize, decision: &str, observation: &Observation,
              options: &[OptionView], prompt: Option<&str>) -> Result<Answer, String> {
        let view = playmat_engine::view::game_view(game, 0, &NAMES);
        self.shown = Some(view.clone());
        let mut state = json!({"type":"decision", "id":id, "decision":decision,
                              "view":view, "context":observation, "options":options});
        if let Some(prompt) = prompt {
            state["prompt"] = json!(prompt);
        }
        write_json_line(self.output, &state).map_err(|error| error.to_string())?;
        let line = read_line(self.input, 4096).map_err(|error| error.to_string())?;
        let choice: Choice = serde_json::from_slice(&line).map_err(|_| "invalid challenge choice")?;
        if choice.id != id {
            return Err("challenge choice is for a different prompt".into());
        }
        options.iter().find(|option| option.id == choice.option).map(|option| option.answer.clone())
            .ok_or_else(|| "challenge choice is outside the current legal options".into())
    }

    fn step(&mut self, game: &Game, decision: Option<serde_json::Value>) -> Result<(), String> {
        let view = playmat_engine::view::game_view(game, 0, &NAMES);
        if decision.is_none() && self.shown.as_ref() == Some(&view) {
            return Ok(());
        }
        let mut step = json!({"type":"step", "view":view});
        if let Some(decision) = decision {
            step["decision"] = decision;
        }
        write_json_line(self.output, &step).map_err(|error| error.to_string())?;
        self.shown = step.get_mut("view").map(serde_json::Value::take);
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
    let mut human = JsonLines { input, output, shown: None };
    match play_game(db, request, None, Some(&mut human)) {
        Ok(result) => write_json_line(human.output, &json!({
            "type":"finished", "status":if result.status == "complete" { "complete" } else { "incomplete" },
            "winner":result.winner, "turns":result.turns,
        })),
        Err(_) => write_json_line(human.output, &json!({"type":"error","error":"challenge deck or ruleset is invalid"})),
    }
}
