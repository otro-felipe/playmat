//! Gix: combat damage to an opponent lets the damaging creature's controller pay 1 life to draw. For {4}{B}{B}{B}
//! and discarding X, exile the targeted opponent's top X cards and let the activator play them during resolution.

use super::*;

pub const HANDLERS: &[Handler] = &[
    Handler::trigger(
        "GixYawgmothPraetor.GixYawgmothPraetorTriggeredAbility",
        "new DealsDamageToAPlayerAllTriggeredAbility(new GixYawgmothPraetorDrawEffect(), StaticFilters.FILTER_PERMANENT_CREATURE, false, SetTargetPointer.PLAYER, true, false, TargetController.OPPONENT)",
        any_batch,
    ),
    Handler::effect("GixYawgmothPraetor.GixYawgmothPraetorDrawEffect", draw_if_paid),
    Handler::effect("GixYawgmothPraetor.GixYawgmothPraetorExileEffect", exile_and_play),
];

fn draw_if_paid(game: &mut Game, d: &mut dyn Decider, cx: &EffectCx) -> Option<()> {
    let Some(player) = cx.player(0) else { return Some(()) };
    let cost = CostDef::PayLifeCost { amount: 1 };
    if can_pay_cost(game, player, cx.source_id(), &cost)
        && choose_use(game, d, player, "Pay 1 life and draw a card?")?
        && pay_cost(game, d, player, cx.source_id(), &cost)
    {
        draw(game, player, 1);
    }
    Some(())
}

enum Face {
    Front,
    Back,
    Adventure,
    Half(usize),
}

fn play_faces(game: &Game, player: Seat, card: ObjId) -> Vec<(usize, Face, Arc<CardDef>)> {
    let def = &game.obj(card).def;
    let mut faces = Vec::new();
    if !def.room.is_empty() {
        faces.extend(def.room.iter().enumerate().filter(|(i, _)| !def.aftermath || *i == 0).map(|(i, half)| {
            (i, Face::Half(i), half.clone())
        }));
    } else {
        if let Some(adventure) = &def.adventure {
            faces.push((0, Face::Adventure, adventure.clone()));
        }
        faces.push((usize::from(def.adventure.is_some()), Face::Front, def.clone()));
        if let Some(back) = &def.back {
            let index = back.abilities.iter().position(|ability| matches!(ability,
                AbilityDef::SpellAbility | AbilityDef::PlayLandAbility)).unwrap_or(0);
            faces.push((def.abilities.len() + index, Face::Back, back.clone()));
        }
    }
    faces.retain(|(_, _, face)| {
        if face.is(CardType::Land) {
            game.active == Some(player) && game.player(player).lands_played < lands_per_turn(game, player)
                && !cards::cant_play_lands(game, player)
        } else {
            // An effect grants the timing permission, but it cannot lift a prohibition on casting.
            !cant_cast_more(game, player, face) && !cant_cast_from(game, player, card, false)
                && !cards::cant_cast(game, player, card, face)
                && (game.player(player).no_noncreature_turn != Some(game.turn) || face.is(CardType::Creature))
                && game.player(player).no_spells_turn != Some(game.turn)
                && !game.any_static(|g, src, e| matches!(e, EffectDef::TeferiTimeRavelerEffect)
                    && g.obj(src).controller != player)
        }
    });
    faces
}

fn play_selected(game: &mut Game, d: &mut dyn Decider, player: Seat, card: ObjId,
    mut faces: Vec<(usize, Face, Arc<CardDef>)>) -> Option<bool>
{
    let face_names = faces.iter().map(|(_, _, def)| def.name.as_str()).collect::<Vec<_>>().join(" or ");
    if !choose_use(game, d, player, &format!("Cast spell without paying its mana cost ({face_names})?"))? {
        return Some(false);
    }
    let choice = if faces.len() == 1 {
        0
    } else {
        let abilities = faces.iter().map(|(index, _, _)| *index).collect();
        match ask(game, d, player, &Query::ChooseAbility { source: card, abilities }) {
            Answer::Ability(source, index) if source == card => {
                let Some(position) = faces.iter().position(|(face, _, _)| *face == index) else { return Some(false) };
                position
            }
            Answer::Stop => return None,
            _ => return Some(false),
        }
    };
    let (_, face, def) = faces.swap_remove(choice);
    let before = game.clone();
    let original = game.obj(card).def.clone();
    let obj = game.obj_mut(card);
    match face {
        Face::Front => {},
        Face::Back => obj.front = Some(original),
        Face::Adventure => obj.adventurer = Some(original),
        Face::Half(index) => {
            obj.adventurer = Some(original);
            obj.room_cast = Some(index);
        }
    }
    obj.def = def;
    let played = if obj.is(CardType::Land) {
        enter_battlefield(game, d, card, player, false);
        game.player_mut(player).lands_played += 1;
        note(game, EventKind::Land, Some(player), Some(card), None, 0);
        if log::kept(game) {
            let line = format!("{} plays {}", log::player(player), log::object(game, card));
            log::inform(game, line);
        }
        true
    } else {
        cast_free(game, d, player, card)
    };
    if !played { *game = before; }
    if d.stopped() { None } else { Some(played) }
}

fn exile_and_play(game: &mut Game, d: &mut dyn Decider, cx: &EffectCx) -> Option<()> {
    let player = cx.controller();
    let Some(target) = cx.player(0) else { return Some(()) };
    let exiled: Vec<ObjId> = game.player(target).library.iter().take(cx.item.x.max(0) as usize).copied().collect();
    for card in &exiled {
        game.move_to(*card, Zone::Exile);
    }
    loop {
        let mut options: Vec<_> = exiled.iter().copied().filter(|card| game.obj(*card).zone == Zone::Exile)
            .map(|card| (card, play_faces(game, player, card))).filter(|(_, faces)| !faces.is_empty()).collect();
        let count = options.len();
        let selected = match count {
            0 => break,
            1 => Some(0),
            _ => {
                let cards: Vec<_> = options.iter().map(|(card, _)| *card).collect();
                choose_cards(game, d, player, &cards, &cards, 0, 1, "card to cast")?.first()
                    .and_then(|card| cards.iter().position(|candidate| candidate == card))
            }
        };
        if let Some(index) = selected {
            let (card, faces) = options.swap_remove(index);
            if play_selected(game, d, player, card, faces)? {
                continue;
            }
        }
        if !choose_use(game, d, player, &format!("You can cast {count} more spells for free. Continue casting?"))? {
            break;
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::card::{Color, Mana};

    fn card(game: &mut Game, name: &str, seat: Seat, zone: Zone) -> ObjId {
        let id = game.create_obj(crate::cards().get(name).unwrap_or_else(|| panic!("{name} must load")), seat, zone);
        match zone {
            Zone::Battlefield => Arc::make_mut(&mut game.battlefield).push(id),
            Zone::Library => game.player_mut(seat).library.push(id),
            Zone::Hand => game.player_mut(seat).hand.push(id),
            _ => unreachable!(),
        }
        id
    }

    struct GixDecider { x: i32, pay_life: bool, plays: Vec<ObjId>, questioned: Vec<Seat> }

    impl Decider for GixDecider {
        fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
            match query {
                Query::YesNo { message } if message.contains("pay 1 life") || message.contains("Pay 1 life") => {
                    self.questioned.push(seat);
                    Answer::Bool(self.pay_life)
                }
                Query::YesNo { message } if message.starts_with("Cast spell without") => {
                    Answer::Bool(self.plays.iter().any(|c| game.obj(*c).name().is_empty() || message.contains(game.obj(*c).name())))
                }
                Query::YesNo { message } if message.contains("Continue casting") => Answer::Bool(false),
                Query::Amount { min: 0, max } => { assert!(self.x <= *max); Answer::Int(self.x) }
                Query::Target { players, .. } if players.contains(&1) => Answer::Player(1),
                Query::Cards { objs, required: true } => Answer::Obj(objs[0]),
                Query::Cards { objs, required: false } => self.plays.iter().copied().find(|c| objs.contains(c))
                    .map_or(Answer::Bool(false), Answer::Obj),
                _ => panic!("unexpected Gix question {query:?}"),
            }
        }
    }

    #[test]
    fn gix_draw_payment_belongs_to_damaging_creature_controller() {
        let mut game = Game::new(3, 1);
        card(&mut game, "Gix, Yawgmoth Praetor", 0, Zone::Battlefield);
        let attacker = card(&mut game, "Runeclaw Bear", 2, Zone::Battlefield);
        let draw = card(&mut game, "Forest", 2, Zone::Library);
        deal_damage(&mut game, attacker, Target::Player(0), 1, true);
        deal_damage(&mut game, attacker, Target::Player(1), 1, false);
        assert!(game.pending.is_empty());
        deal_damage(&mut game, attacker, Target::Player(1), 2, true);
        assert_eq!(game.pending.len(), 1);
        let trigger = game.pending.pop().unwrap();
        assert_eq!(trigger.controller, 0);
        assert_eq!(trigger.targets, vec![vec![Target::Player(2)]]);
        Arc::make_mut(&mut game.stack).push(trigger);
        let mut d = GixDecider { x: 0, pay_life: true, plays: vec![], questioned: vec![] };
        resolve_top(&mut game, &mut d);
        assert_eq!(d.questioned, [2]);
        assert_eq!(game.player(2).life, 19);
        assert_eq!(game.player(2).hand, vec![draw]);
        assert!(game.player(0).hand.is_empty());
    }

    #[test]
    fn gix_declining_life_keeps_the_card_in_the_library() {
        let mut game = Game::new(2, 1);
        let gix = card(&mut game, "Gix, Yawgmoth Praetor", 0, Zone::Battlefield);
        let draw = card(&mut game, "Swamp", 0, Zone::Library);
        deal_damage(&mut game, gix, Target::Player(1), 3, true);
        let trigger = game.pending.pop().expect("Gix triggers for itself");
        Arc::make_mut(&mut game.stack).push(trigger);
        let mut d = GixDecider { x: 0, pay_life: false, plays: vec![], questioned: vec![] };
        resolve_top(&mut game, &mut d);
        assert_eq!(d.questioned, [0]);
        assert_eq!(game.player(0).life, 20);
        assert_eq!(game.player(0).library, vec![draw]);
    }

    #[test]
    fn gix_discards_to_exile_then_plays_a_land_and_casts_x_as_zero() {
        for (active, already_played_land) in [(0, false), (0, true), (1, false)] {
            let mut game = Game::new(2, 1);
            game.active = Some(active);
            game.step = Some(Step::Upkeep);
            game.player_mut(0).lands_played = u32::from(already_played_land);
            game.player_mut(0).add_pool_mana(Mana::of(Color::B, 7), false, false);
            let gix = card(&mut game, "Gix, Yawgmoth Praetor", 0, Zone::Battlefield);
            for _ in 0..4 { card(&mut game, "Swamp", 0, Zone::Hand); }
            let land = card(&mut game, "Island", 1, Zone::Library);
            let spell = card(&mut game, "Stonecoil Serpent", 1, Zone::Library);
            let unused = card(&mut game, "Opt", 1, Zone::Library);
            let unexiled = card(&mut game, "Island", 1, Zone::Library);
            let ability = game.obj(gix).def.abilities.iter().position(|a| a.activated().is_some()).unwrap();
            let mut d = GixDecider { x: 3, pay_life: false, plays: vec![land, spell], questioned: vec![] };
            assert!(activate(&mut game, &mut d, 0, gix, ability));
            assert_eq!(game.player(0).hand.len(), 1);
            assert_eq!(game.player(0).graveyard.len(), 3);
            assert_eq!(game.player(0).mana_pool.total(), 0);
            assert_eq!(game.stack.last().unwrap().x, 3);
            assert!(game.exile.is_empty());
            resolve_top(&mut game, &mut d);
            assert_eq!(game.obj(unused).zone, Zone::Exile);
            assert_eq!(game.player(1).library, vec![unexiled]);
            assert_eq!(game.stack.last().map(|item| (item.card, item.x, item.controller)), Some((spell, 0, 0)));
            let can_land = active == 0 && !already_played_land;
            assert_eq!(game.obj(land).zone, if can_land { Zone::Battlefield } else { Zone::Exile });
            if can_land { assert_eq!(game.obj(land).controller, 0); }
            assert_eq!(game.obj(land).owner, 1);
            assert_eq!(game.player(0).lands_played, u32::from(can_land || already_played_land));
        }
    }
}
