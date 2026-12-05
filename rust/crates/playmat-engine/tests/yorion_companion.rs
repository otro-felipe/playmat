use playmat_engine::card::Mana;
use playmat_engine::decide::{Answer, Decider, Passer, Query};
use playmat_engine::rules::{play_from_priority, playable};
use playmat_engine::state::{Game, ObjId, Seat, Step, Zone};
use playmat_engine::view::game_view;

fn awaiting_companion() -> (Game, ObjId) {
    let mut game = Game::new(2, 7);
    game.active = Some(0);
    game.priority = Some(0);
    game.step = Some(Step::PrecombatMain);
    game.player_mut(0).no_stock = true;
    let card = game.create_obj(playmat_engine::cards().get("Yorion, Sky Nomad").unwrap(), 0, Zone::Outside);
    game.player_mut(0).outside.push(card);
    game.player_mut(0).companion = Some(card);
    (game, card)
}

struct TakeCompanion {
    card: Option<ObjId>,
    tap_before_cancelling: bool,
}

impl Decider for TakeCompanion {
    fn answer(&mut self, game: &Game, seat: Seat, prompt: &Query) -> Answer {
        if let Query::Priority { playable } = prompt {
            if let Some(card) = self.card.take() {
                assert!(playable.contains(&card));
                assert!(game.stack.is_empty());
                return Answer::Obj(card);
            }
            assert!(game.stack.is_empty(), "moving a companion to hand must not use the stack");
        }
        if let Query::PlayMana { sources, .. } = prompt {
            if std::mem::take(&mut self.tap_before_cancelling) {
                return Answer::Obj(sources[0]);
            }
        }
        Passer.answer(game, seat, prompt)
    }

    fn stop_after(&mut self, _: &Game, _: Step) -> bool {
        true
    }
}

#[test]
fn yorion_is_public_and_can_be_retrieved_once_at_sorcery_speed() {
    let (mut game, card) = awaiting_companion();
    for seat in 0..2 {
        let view = game_view(&game, seat, &["A", "B"]);
        assert!(view["companion"].to_string().contains("Yorion, Sky Nomad"));
    }
    assert!(!playable(&game, 0).contains(&card), "three mana are required");
    game.player_mut(0).mana_pool = Mana { colorless: 3, ..Mana::default() };
    game.step = Some(Step::Upkeep);
    assert!(!playable(&game, 0).contains(&card), "upkeep is not a main phase");
    game.step = Some(Step::PrecombatMain);
    game.active = Some(1);
    assert!(!playable(&game, 0).contains(&card), "an opponent's turn is not sorcery timing");
    game.active = Some(0);
    assert!(playable(&game, 0).contains(&card));

    play_from_priority(&mut game, &mut TakeCompanion { card: Some(card), tap_before_cancelling: false }, 0);
    assert_eq!(game.obj(card).zone, Zone::Hand);
    assert_eq!(game.player(0).mana_pool.total(), 0);
    assert!(!game.player(0).outside.contains(&card));
    assert!(game_view(&game, 1, &["A", "B"])["companion"].as_array().unwrap().is_empty());

    game.move_to(card, Zone::Outside);
    game.player_mut(0).mana_pool = Mana { colorless: 3, ..Mana::default() };
    assert!(!playable(&game, 0).contains(&card), "once per game even if it goes outside again");
}

#[test]
fn cancelling_yorions_payment_preserves_the_action_and_mana_sources() {
    let (mut game, card) = awaiting_companion();
    let plains = playmat_engine::cards().get("Plains").unwrap();
    for _ in 0..3 {
        let land = game.create_obj(plains.clone(), 0, Zone::Hand);
        game.move_to(land, Zone::Battlefield);
    }
    play_from_priority(&mut game, &mut TakeCompanion { card: Some(card), tap_before_cancelling: true }, 0);
    assert_eq!(game.obj(card).zone, Zone::Outside);
    game.priority = Some(0);
    assert!(playable(&game, 0).contains(&card));
    assert!(game.battlefield.iter().all(|land| !game.obj(*land).tapped));
}
