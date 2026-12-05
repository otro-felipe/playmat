use super::*;
use playmat_engine::card::{Cmp, Filter, Pred};
use playmat_engine::state::StackItem;
use std::sync::Arc;

const REAL_GAME_SEED: i64 = 8_950_252_518_641_316_380;

fn march_position(march: &str, x: i32) -> (Game, ObjId, ObjId) {
    let cards = playmat_engine::cards();
    let mut game = Game::new(2, REAL_GAME_SEED);
    game.active = Some(0);
    game.step = Some(Step::PrecombatMain);
    let add = |game: &mut Game, name, seat, zone| {
        let id = game.create_obj(cards.get(name).unwrap_or_else(|| panic!("missing fixture card {name}")), seat, Zone::Library);
        game.move_to(id, zone);
        id
    };
    add(&mut game, "Island", 0, Zone::Battlefield);
    add(&mut game, "Island", 0, Zone::Battlefield);
    let change = add(&mut game, "Change the Equation", 0, Zone::Hand);
    let march = add(&mut game, march, 0, Zone::Stack);
    let lizard = add(&mut game, "Magebane Lizard", 1, Zone::Battlefield);
    let trigger_index = game.obj(lizard).def.abilities.iter().position(|a| a.trigger().is_some()).unwrap();
    let mut spell = StackItem::spell(march, 0);
    spell.x = x;
    let lizard_trigger = StackItem {
        ability: Some((trigger_index, game.obj(lizard).zcc)),
        ..StackItem::spell(lizard, 1)
    };
    game.stack = Arc::new(vec![spell, lizard_trigger]);
    (game, change, march)
}

#[test]
fn change_the_equation_excludes_march_x2_and_never_targets_the_lizard_trigger() {
    for (name, x, expected_modes) in [
        ("March of Otherworldly Light", 2, [false, false]),
        ("March of Otherworldly Light", 1, [true, false]),
        ("Crackle with Power", 1, [false, true]),
        ("Crackle with Power", 2, [false, false]),
    ] {
        let (game, change, march) = march_position(name, x);
        let modes = &game.obj(change).def.spell.modes;
        assert_eq!(modes.len(), 2);
        for (mode, allowed) in modes.iter().zip(expected_modes) {
            let (players, cards) = rules::possible_targets(&game, 0, &mode.targets[0], Some(change));
            assert!(players.is_empty());
            assert_eq!(cards, if allowed { vec![march] } else { Vec::new() }, "{name} X={x}");
        }
        assert_eq!(rules::playable(&game, 0).contains(&change), expected_modes.into_iter().any(|allowed| allowed),
            "{name} X={x}: the same legality must drive priority");
    }
}

#[test]
fn both_observation_and_native_view_display_x_mana_value_for_the_spell() {
    let (game, _, _) = march_position("March of Otherworldly Light", 2);
    let observation = Observation::current(&game, 0, 0, 0, false, Some(&Query::Priority { playable: Vec::new() }),
        &BTreeMap::new(), &BTreeMap::new(), None);
    assert_eq!(observation.stack[0].card.as_deref(), Some("March of Otherworldly Light"));
    assert_eq!(observation.stack[0].kind, Some("spell"));
    assert_eq!(observation.stack[0].mana_value, Some(3));
    assert_eq!(observation.stack[1].card.as_deref(), Some("Magebane Lizard"));
    assert_eq!(observation.stack[1].kind, Some("ability"));
    assert_eq!(observation.stack[1].mana_value, None);

    let view = playmat_engine::view::game_view(&game, 0, &["UW", "Mono Red"]);
    let stack = view["stack"].as_object().unwrap();
    let march = stack.values().find(|card| card["name"] == "March of Otherworldly Light").unwrap();
    assert_eq!(march["manaValue"], 3);
    assert!(march["cardIcons"].as_array().unwrap().iter().any(|icon| icon["text"] == "x=2"));
}

#[test]
fn mana_value_counts_every_printed_x_on_the_stack_and_zero_after_leaving() {
    let (mut game, _, walker) = march_position("Hangarback Walker", 2);
    let filter = |amount| Filter(vec![Pred::Mv { cmp: Cmp::EqualTo, n: amount }]);
    assert!(game.filter_matches(&filter(4), 0, None, walker));
    assert!(!game.filter_matches(&filter(0), 0, None, walker));
    Arc::make_mut(&mut game.stack).retain(|item| item.card != walker);
    game.move_to(walker, Zone::Graveyard);
    assert!(game.filter_matches(&filter(0), 0, None, walker));
    assert!(!game.filter_matches(&filter(4), 0, None, walker));
    let observation = Observation::current(&game, 0, 0, 0, false, None,
        &BTreeMap::new(), &BTreeMap::new(), None);
    assert_eq!(observation.graveyard[0].mana_value, Some(0));
}
