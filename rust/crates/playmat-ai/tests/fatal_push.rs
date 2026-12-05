use playmat_ai::policy::Policy;
use playmat_engine::card::CardType;
use playmat_engine::decide::{Answer, Decider, Passer, Query};
use playmat_engine::rules;
use playmat_engine::state::{Game, ObjId, Seat, Step, Zone};
use std::sync::Arc;

struct CastPush {
    spell: ObjId,
    tried: bool,
    forced_target: Option<ObjId>,
    offered: Vec<ObjId>,
    chosen: Option<ObjId>,
    policy: Policy,
}

impl Decider for CastPush {
    fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
        match query {
            Query::Priority { playable } if seat == 0 && !self.tried && playable.contains(&self.spell) => {
                self.tried = true;
                Answer::Obj(self.spell)
            }
            Query::Target { objs, .. } => {
                self.offered = objs.clone();
                let answer =
                    self.forced_target.map(Answer::Obj).unwrap_or_else(|| self.policy.answer(game, seat, query));
                if let Answer::Obj(target) = answer {
                    self.chosen = Some(target);
                }
                answer
            }
            Query::PlayMana { .. } => self.policy.answer(game, seat, query),
            _ => Passer.answer(game, seat, query),
        }
    }

    fn stop_after(&mut self, _game: &Game, step: Step) -> bool {
        step == Step::PrecombatMain
    }
}

fn push_against(creatures: &[&str], left: Option<Seat>, forced: Option<usize>) -> (Game, Vec<ObjId>, CastPush) {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 7);
    game.turn = 2;
    game.active = Some(0);
    game.priority = Some(0);
    game.step = Some(Step::PrecombatMain);
    let mut put = |name, owner, zone| {
        let mut def = db.get(name).unwrap();
        if name == "Mutavault" {
            // Set up the battlefield state after the land's animation has resolved.
            let animated = Arc::make_mut(&mut def);
            animated.types.push(CardType::Creature);
            animated.power = 2;
            animated.toughness = 2;
        }
        let card = game.create_obj(def, owner, Zone::Outside);
        game.move_to(card, zone);
        card
    };
    let spell = put("Fatal Push", 0, Zone::Hand);
    put("Swamp", 0, Zone::Battlefield);
    let creatures: Vec<_> = creatures.iter().map(|name| put(*name, 1, Zone::Battlefield)).collect();
    if let Some(controller) = left {
        let departed = put("Forest", controller, Zone::Battlefield);
        game.move_to(departed, Zone::Graveyard);
    }
    let mut decider = CastPush {
        spell,
        tried: false,
        forced_target: forced.map(|i| creatures[i]),
        offered: Vec::new(),
        chosen: None,
        policy: Policy::version(2),
    };
    rules::play_from_priority(&mut game, &mut decider, 0);
    assert!(decider.tried);
    (game, creatures, decider)
}

#[test]
fn quick_pushes_animated_mutavault_over_nemesis_without_own_revolt() {
    for left in [None, Some(1)] {
        let (game, creatures, decider) = push_against(&["Screaming Nemesis", "Mutavault"], left, None);
        assert!(creatures.iter().all(|id| decider.offered.contains(id)));
        assert_eq!(decider.chosen, Some(creatures[1]));
        assert_eq!(game.obj(creatures[1]).zone, Zone::Graveyard);
        assert_eq!(game.obj(creatures[0]).zone, Zone::Battlefield);
    }
}

#[test]
fn quick_pushes_three_and_four_mana_threats_with_own_revolt() {
    for threat in ["Screaming Nemesis", "Sunspine Lynx"] {
        let (game, creatures, decider) = push_against(&["Mutavault", threat, "Colossal Dreadmaw"], Some(0), None);
        assert!(creatures.iter().all(|id| decider.offered.contains(id)));
        assert_eq!(decider.chosen, Some(creatures[1]));
        assert_eq!(game.obj(creatures[1]).zone, Zone::Graveyard);
        assert_eq!(game.obj(creatures[2]).zone, Zone::Battlefield);
    }
}

#[test]
fn quick_keeps_its_old_preference_when_no_offered_target_can_be_destroyed() {
    let (game, creatures, decider) = push_against(&["Screaming Nemesis", "Colossal Dreadmaw"], None, None);
    assert_eq!(decider.chosen, Some(creatures[1]));
    assert!(creatures.iter().all(|id| game.obj(*id).zone == Zone::Battlefield));
}

#[test]
fn an_explicit_nemesis_target_is_legal_without_revolt() {
    let (game, creatures, decider) = push_against(&["Screaming Nemesis", "Mutavault"], None, Some(0));
    assert!(decider.offered.contains(&creatures[0]));
    assert_eq!(decider.chosen, Some(creatures[0]));
    assert!(creatures.iter().all(|id| game.obj(*id).zone == Zone::Battlefield));
}
