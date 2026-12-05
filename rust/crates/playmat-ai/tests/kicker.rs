use playmat_ai::policy::Policy;
use playmat_engine::decide::{Answer, Decider, Passer, Query};
use playmat_engine::rules;
use playmat_engine::state::{Game, ObjId, Seat, Step, Zone};

struct CastConsult {
    spell: ObjId,
    attempted: bool,
    force_kicker: Option<bool>,
    paid_kicker: Option<bool>,
    quick: Policy,
}

impl Decider for CastConsult {
    fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
        match query {
            Query::Priority { playable } if seat == 0 && !self.attempted && playable.contains(&self.spell) => {
                self.attempted = true;
                Answer::Obj(self.spell)
            }
            Query::YesNo { message } if seat == 0 && message.starts_with("Pay Kicker ") => {
                let answer = self
                    .force_kicker
                    .map(Answer::Bool)
                    .unwrap_or_else(|| self.quick.answer(game, seat, query));
                if let Answer::Bool(yes) = answer {
                    self.paid_kicker = Some(yes);
                }
                answer
            }
            Query::PlayMana { .. } | Query::ChooseAbility { .. } if seat == 0 => {
                self.quick.answer(game, seat, query)
            }
            _ => Passer.answer(game, seat, query),
        }
    }

    fn stop_after(&mut self, _: &Game, step: Step) -> bool {
        step == Step::PrecombatMain
    }
}

fn consult(lands: &[&str], reducer: Option<&str>, force_kicker: Option<bool>) -> (Game, ObjId, bool) {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 7);
    game.turn = 2;
    game.active = Some(0);
    game.priority = Some(0);
    game.step = Some(Step::PrecombatMain);
    let mut put = |name, zone| {
        let card = game.create_obj(db.get(name).unwrap(), 0, Zone::Outside);
        game.move_to(card, zone);
        card
    };
    for land in lands {
        put(land, Zone::Battlefield);
    }
    if let Some(reducer) = reducer {
        put(reducer, Zone::Battlefield);
    }
    for name in ["Island", "Opt", "Mountain", "Plains"] {
        put(name, Zone::Library);
    }
    let spell = put("Consult the Star Charts", Zone::Hand);
    let mut decider = CastConsult {
        spell,
        attempted: false,
        force_kicker,
        paid_kicker: None,
        quick: Policy::version(2),
    };
    rules::play_from_priority(&mut game, &mut decider, 0);
    (game, spell, decider.paid_kicker.expect("the spell attempts its actual kicker"))
}

#[test]
fn quick_declines_kicker_if_the_same_mana_is_needed_to_cast_consult() {
    for lands in [
        &["Island", "Plains"][..],
        &["Steam Vents", "Riverpyre Verge"][..],
        &["Island", "Plains", "Plains", "Plains"][..],
    ] {
        let (game, spell, kicked) = consult(lands, None, None);
        assert!(!kicked);
        assert_eq!(game.obj(spell).zone, Zone::Graveyard);
        assert_eq!(game.player(0).hand.len(), 1);
    }
}

#[test]
fn quick_accepts_kicker_when_the_combined_consult_cost_can_be_paid() {
    for (lands, reducer) in [
        (&["Island", "Island", "Plains", "Plains"][..], None),
        (&["Island", "Island", "Plains"][..], Some("Stormcatch Mentor")),
    ] {
        let (game, spell, kicked) = consult(lands, reducer, None);
        assert!(kicked);
        assert_eq!(game.obj(spell).zone, Zone::Graveyard);
        assert_eq!(game.player(0).hand.len(), 2);
    }
}

#[test]
fn an_explicit_yes_still_attempts_the_kicker_and_undoes_a_failed_cast() {
    let (game, spell, kicked) = consult(&["Island", "Plains"], None, Some(true));
    assert!(kicked);
    assert_eq!(game.obj(spell).zone, Zone::Hand);
    assert_eq!(game.player(0).hand, [spell]);
    assert!(game.battlefield.iter().all(|id| !game.obj(*id).tapped));
}
