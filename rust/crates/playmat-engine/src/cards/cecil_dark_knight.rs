//! Cecil transforms after losing life to its damage trigger at half the starting life total or below.

use super::*;

pub const HANDLERS: &[Handler] = &[Handler::condition("CecilDarkKnight.CecilDarkKnightCondition", at_half_life)];

fn at_half_life(game: &Game, controller: Seat, _: ObjId) -> bool {
    game.player(controller).life <= game.starting_life / 2
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decide::Passer;
    use std::collections::VecDeque;

    fn put(game: &mut Game, name: &str, seat: Seat) -> ObjId {
        let def = crate::cards().get(name).unwrap_or_else(|| panic!("missing Rust card: {name}"));
        let id = game.create_obj(def, seat, Zone::Hand);
        game.move_to(id, Zone::Battlefield);
        game.obj_mut(id).sick = false;
        id
    }

    fn resolve_pending(game: &mut Game) {
        let mut passer = Passer;
        check_state_and_triggered(game, &mut passer);
        assert!(!game.stack.is_empty(), "expected a triggered ability");
        while !game.stack.is_empty() {
            resolve_top(game, &mut passer);
            check_state_and_triggered(game, &mut passer);
        }
    }

    #[test]
    fn cecil_loses_the_damage_amount_then_transforms_at_half_starting_life() {
        let mut game = Game::new(2, 7);
        game.active = Some(0);
        game.starting_life = 23;
        game.player_mut(0).life = 15;
        let cecil = put(&mut game, "Cecil, Dark Knight", 0);
        assert_eq!(game.power_toughness(cecil), (2, 3));
        assert!(game.has_ability(cecil, &AbilityDef::DeathtouchAbility));
        game.obj_mut(cecil).tapped = true;

        deal_damage(&mut game, cecil, Target::Player(1), 3, false);
        resolve_pending(&mut game);
        assert_eq!(game.player(0).life, 12);
        assert_eq!(game.obj(cecil).def.name, "Cecil, Dark Knight");
        assert!(game.obj(cecil).tapped);

        deal_damage(&mut game, cecil, Target::Player(1), 1, true);
        resolve_pending(&mut game);
        assert_eq!(game.player(0).life, 11);
        assert_eq!(game.obj(cecil).def.name, "Cecil, Redeemed Paladin");
        assert_eq!(game.power_toughness(cecil), (4, 4));
        assert!(!game.obj(cecil).tapped);
        assert!(game.has_ability(cecil, &AbilityDef::LifelinkAbility));
        assert!(!game.has_ability(cecil, &AbilityDef::DeathtouchAbility));
    }

    #[test]
    fn cecil_dying_to_lethal_damage_still_costs_life() {
        let mut game = Game::new(2, 7);
        game.active = Some(0);
        game.player_mut(0).life = 12;
        let cecil = put(&mut game, "Cecil, Dark Knight", 0);
        let blocker = put(&mut game, "Runeclaw Bear", 1);
        deal_damage(&mut game, cecil, Target::Obj(blocker), 2, true);
        deal_damage(&mut game, blocker, Target::Obj(cecil), 3, true);

        resolve_pending(&mut game);
        assert_eq!(game.player(0).life, 10);
        assert_eq!(game.obj(cecil).zone, Zone::Graveyard);
        assert_eq!(game.obj(cecil).def.name, "Cecil, Dark Knight");
    }

    struct AttackWith(VecDeque<ObjId>);

    impl Decider for AttackWith {
        fn answer(&mut self, game: &Game, seat: Seat, prompt: &Query) -> Answer {
            if let Query::Attackers { .. } = prompt {
                return self.0.pop_front().map_or(Answer::Bool(false), Answer::Obj);
            }
            Passer.answer(game, seat, prompt)
        }
    }

    #[test]
    fn cecil_paladin_protects_other_attackers_until_end_of_turn() {
        let mut game = Game::new(2, 7);
        game.active = Some(0);
        game.step = Some(Step::DeclareAttackers);
        let cecil = put(&mut game, "Cecil, Dark Knight", 0);
        let attacker = put(&mut game, "Runeclaw Bear", 0);
        let stays_back = put(&mut game, "Runeclaw Bear", 0);
        transform(&mut game, cecil);

        begin_step(&mut game, &mut AttackWith(VecDeque::from([cecil, attacker])), Step::DeclareAttackers);
        resolve_pending(&mut game);
        assert!(game.has_ability(attacker, &AbilityDef::IndestructibleAbility));
        assert!(!game.has_ability(cecil, &AbilityDef::IndestructibleAbility));
        assert!(!game.has_ability(stays_back, &AbilityDef::IndestructibleAbility));
        game.step = Some(Step::CombatDamage);
        begin_step(&mut game, &mut Passer, Step::CombatDamage);
        assert_eq!(game.player(0).life, 24);
        cleanup(&mut game, &mut Passer, 0);
        assert!(!game.has_ability(attacker, &AbilityDef::IndestructibleAbility));
    }
}
