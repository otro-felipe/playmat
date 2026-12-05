//! The one-decision interface (`decision::DecisionPolicy`): each shipped policy plays whole games, a policy set on a
//! table answers its seat, and MCTS plays the same game twice from the same seed.

use playmat_ai::decision::{Choice, Decision, DecisionPolicy, PolicyKind};
use playmat_ai::duel::{new_duel, Deck};
use playmat_ai::policy::Policy;
use playmat_ai::search::{Config, Table};
use playmat_engine::card::CardType;
use playmat_engine::decide::{Answer, Decider, Passer, Query};
use playmat_engine::rules;
use playmat_engine::state::{Game, ObjId, Seat, Step, Zone};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

fn deck(file: &str) -> Deck {
    let path = format!("{}/../playmat-engine/shadow-decks/tier30/{file}", env!("CARGO_MANIFEST_DIR"));
    Deck::parse(file, &std::fs::read_to_string(path).unwrap())
}

fn play(configs: [Option<Config>; 2], seed: i64, custom: Option<Box<dyn DecisionPolicy>>) -> (Game, Table) {
    let db = playmat_engine::cards();
    let decks = [deck("gw-company.txt"), deck("b-zombies.txt")];
    let mut game = new_duel(&db, [&decks[0], &decks[1]], seed, 0).unwrap();
    let mut table = Table::new(configs.to_vec());
    if let Some(p) = custom {
        table.set_policy(0, p);
    }
    rules::play_from_priority(&mut game, &mut table, 30);
    (game, table)
}

fn config(policy: PolicyKind) -> Config {
    Config { budget: 600, width: 4, policy, threads: 2, ..Config::default() }
}

fn ended(game: &Game) -> bool {
    game.player(0).lost || game.player(1).lost || game.turn >= 30
}

#[test]
fn every_shipped_policy_plays_a_whole_game() {
    for policy in [PolicyKind::Playouts, PolicyKind::Mcts, PolicyKind::Quick, PolicyKind::Random] {
        let (game, table) = play([Some(config(policy)), Some(config(PolicyKind::Playouts))], 3, None);
        assert!(!table.stopped_early(), "{policy:?} stopped early at turn {}", game.turn);
        assert!(ended(&game), "{policy:?}: the game ends");
        assert_eq!(table.policy_name(0).as_deref(), Some(policy.name()));
    }
}

#[test]
fn policies_parse_from_the_setting() {
    assert_eq!("MCTS".parse::<PolicyKind>(), Ok(PolicyKind::Mcts));
    assert_eq!("".parse::<PolicyKind>(), Ok(PolicyKind::Playouts));
    assert_eq!("search".parse::<PolicyKind>(), Ok(PolicyKind::Playouts));
    assert!("jev".parse::<PolicyKind>().is_err());
}

/// A policy from outside the crate: always the last candidate, counting its calls
struct Last(Arc<AtomicUsize>);

impl DecisionPolicy for Last {
    fn name(&self) -> &str {
        "last"
    }
    fn decide(&mut self, d: &Decision) -> Option<Choice> {
        self.0.fetch_add(1, Ordering::Relaxed);
        assert!(d.candidates.len() >= 2 && d.candidates[0] == *d.quick);
        Some(Choice { answer: d.candidates.last().unwrap().clone(), nodes: 0 })
    }
}

#[test]
fn a_set_policy_answers_its_seat() {
    let calls = Arc::new(AtomicUsize::new(0));
    let (game, table) = play(
        [Some(config(PolicyKind::Playouts)), Some(config(PolicyKind::Playouts))],
        4,
        Some(Box::new(Last(calls.clone()))),
    );
    assert!(ended(&game) && !table.stopped_early());
    assert!(calls.load(Ordering::Relaxed) > 5, "asked {} times", calls.load(Ordering::Relaxed));
    assert_eq!(table.policy_name(0).as_deref(), Some("last"));
    assert_eq!(table.stats.iter().filter(|s| s.seat == 0).count(), calls.load(Ordering::Relaxed));
}

#[test]
fn mcts_replays_the_same_game_from_the_same_seed() {
    let run = || {
        let (game, table) = play([Some(config(PolicyKind::Mcts)), Some(config(PolicyKind::Playouts))], 7, None);
        (
            game.turn,
            game.player(0).life,
            game.player(1).life,
            table.answers,
            table.stats.iter().map(|s| s.nodes).sum::<u64>(),
        )
    };
    assert_eq!(run(), run());
}

struct PayCreaturePower {
    source: ObjId,
    asked_to_activate: bool,
    quick: Option<Policy>,
}

impl Decider for PayCreaturePower {
    fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
        match query {
            Query::Priority { playable } if !self.asked_to_activate => {
                assert_eq!(seat, 0);
                assert!(playable.contains(&self.source));
                self.asked_to_activate = true;
                Answer::Obj(self.source)
            }
            Query::ChooseAbility { source, abilities } if *source == self.source => {
                Answer::Ability(*source, abilities[0])
            }
            Query::Cards { objs, required } if self.quick.is_none() => {
                assert!(!required, "a player may stop choosing creatures");
                objs.first().map(|o| Answer::Obj(*o)).unwrap_or(Answer::Bool(false))
            }
            Query::Cards { .. } => self.quick.as_mut().unwrap().answer(game, seat, query),
            _ => Passer.answer(game, seat, query),
        }
    }

    fn stop_after(&mut self, _game: &Game, step: Step) -> bool {
        step == Step::PrecombatMain
    }
}

fn pay_creature_power(source: &str, creatures: &[&str], quick: bool) -> (Game, ObjId, Vec<ObjId>) {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 7);
    game.turn = 2;
    game.active = Some(0);
    game.priority = Some(0);
    game.step = Some(Step::PrecombatMain);
    let mut play = |name| {
        let card = game.create_obj(db.get(name).unwrap(), 0, Zone::Hand);
        game.move_to(card, Zone::Battlefield);
        card
    };
    let source = play(source);
    let creatures = creatures.iter().map(|name| play(name)).collect();
    let mut decider = PayCreaturePower { source, asked_to_activate: false, quick: quick.then(|| Policy::version(2)) };
    rules::play_from_priority(&mut game, &mut decider, 0);
    assert!(decider.asked_to_activate);
    (game, source, creatures)
}

#[test]
fn quick_crews_parhelion_with_greasefang_and_leaves_other_creatures_untapped() {
    let (game, source, creatures) = pay_creature_power(
        "Parhelion II",
        &["Greasefang, Okiba Boss", "Runeclaw Bear", "Colossal Dreadmaw", "Runeclaw Bear"],
        true,
    );
    assert!(game.has_type(source, CardType::Creature));
    assert!(game.obj(creatures[0]).tapped);
    assert!(creatures[1..].iter().all(|o| !game.obj(*o).tapped));
}

#[test]
fn quick_crews_chariot_until_two_of_four_two_power_creatures_are_tapped() {
    let (game, source, creatures) = pay_creature_power("Esika's Chariot", &["Runeclaw Bear"; 4], true);
    assert!(game.has_type(source, CardType::Creature));
    assert_eq!(creatures.iter().filter(|o| game.obj(**o).tapped).count(), 2);
}

#[test]
fn quick_counts_the_toughness_of_a_creature_that_crews_with_toughness() {
    let (game, source, creatures) =
        pay_creature_power("Parhelion II", &["Giant Ox", "Runeclaw Bear", "Runeclaw Bear"], true);
    assert!(game.has_type(source, CardType::Creature));
    assert!(game.obj(creatures[0]).tapped);
    assert!(creatures[1..].iter().all(|o| !game.obj(*o).tapped));
}

#[test]
fn quick_saddles_fortune_without_tapping_extra_creatures() {
    let (game, source, creatures) = pay_creature_power("Fortune, Loyal Steed", &["Runeclaw Bear"; 3], true);
    assert!(game.obj(source).marks.iter().any(|mark| mark == "saddled2"));
    assert_eq!(creatures.iter().filter(|o| game.obj(**o).tapped).count(), 1);
}

#[test]
fn a_player_can_tap_more_creatures_after_meeting_the_crew_cost() {
    let (game, source, creatures) = pay_creature_power("Esika's Chariot", &["Runeclaw Bear"; 4], false);
    assert!(game.has_type(source, CardType::Creature));
    assert!(creatures.iter().all(|o| game.obj(*o).tapped));
}

struct CastDefeat {
    caster: Seat,
    spell: ObjId,
    trying: bool,
    policy: Policy,
    chosen_abilities: Vec<(ObjId, usize)>,
    forced_ability: Option<(ObjId, usize)>,
}

impl Decider for CastDefeat {
    fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
        match query {
            Query::Priority { playable } if seat == self.caster && !self.trying && playable.contains(&self.spell) => {
                self.trying = true;
                Answer::Obj(self.spell)
            }
            Query::ChooseAbility { source, abilities } => {
                let answer = if let Some((_, index)) = self.forced_ability.filter(|(forced, _)| forced == source) {
                    assert!(abilities.contains(&index), "the explicit mana ability remains available to players");
                    Answer::Ability(*source, index)
                } else {
                    self.policy.answer(game, seat, query)
                };
                if let Answer::Ability(source, index) = answer {
                    self.chosen_abilities.push((source, index));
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

fn defeat_board(caster: Seat, lands: &[&str], rival_land: Option<&str>) -> (Game, ObjId, ObjId, Vec<ObjId>) {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 7);
    game.turn = 2;
    game.active = Some(caster);
    game.priority = Some(caster);
    game.step = Some(Step::PrecombatMain);
    let mut put = |name, owner, zone| {
        let card = game.create_obj(db.get(name).unwrap(), owner, Zone::Outside);
        game.move_to(card, zone);
        card
    };
    let spell = put("Inevitable Defeat", caster, Zone::Hand);
    let target = put("Runeclaw Bear", 1 - caster, Zone::Battlefield);
    let lands = lands.iter().map(|name| put(name, caster, Zone::Battlefield)).collect();
    if let Some(name) = rival_land {
        put(name, 1 - caster, Zone::Battlefield);
    }
    (game, spell, target, lands)
}

fn try_defeat(game: &mut Game, caster: Seat, spell: ObjId, forced_ability: Option<(ObjId, usize)>) -> CastDefeat {
    let mut decider = CastDefeat {
        caster,
        spell,
        trying: false,
        policy: Policy::version(2),
        chosen_abilities: Vec::new(),
        forced_ability,
    };
    rules::play_from_priority(game, &mut decider, 0);
    decider
}

fn cast_defeat_with_great_hall(other_land: &str, human_pays_life: bool) -> (Game, ObjId, Option<usize>) {
    let (mut game, spell, target, lands) =
        defeat_board(0, &["Plains", "Swamp", other_land, "Great Hall of the Biblioplex"], None);
    let hall = lands[3];
    let decider = try_defeat(&mut game, 0, spell, human_pays_life.then_some((hall, 2)));
    assert!(decider.trying);
    let ability = decider.chosen_abilities.iter().find_map(|(source, index)| (*source == hall).then_some(*index));
    (game, target, ability)
}

#[test]
fn quick_uses_great_halls_free_colorless_mana_for_the_last_generic_symbol() {
    let (game, target, ability) = cast_defeat_with_great_hall("Mountain", false);
    assert_eq!(ability, Some(1));
    assert_eq!(game.obj(target).zone, Zone::Exile);
    assert_eq!(game.player(0).life, 23);
}

#[test]
fn quick_keeps_great_halls_life_payment_available_for_a_missing_color() {
    let (game, target, ability) = cast_defeat_with_great_hall("Wastes", false);
    assert_eq!(ability, Some(2));
    assert_eq!(game.obj(target).zone, Zone::Exile);
    assert_eq!(game.player(0).life, 22);
}

#[test]
fn a_player_can_pick_great_halls_life_payment_for_generic_mana() {
    let (_, _, ability) = cast_defeat_with_great_hall("Mountain", true);
    assert_eq!(ability, Some(2));
}

const PIONEER_DEFEAT_LANDS: [&str; 4] = ["Blood Crypt", "Sacred Foundry", "Riverpyre Verge", "Blazemire Verge"];

#[test]
fn quick_keeps_sacred_foundry_for_white_in_a_payable_pioneer_cast() {
    for caster in [0, 1] {
        let (mut game, spell, target, lands) =
            defeat_board(caster, &PIONEER_DEFEAT_LANDS, Some("Urborg, Tomb of Yawgmoth"));
        let decider = try_defeat(&mut game, caster, spell, None);
        assert!(decider.trying);
        assert!(decider.chosen_abilities.contains(&(lands[1], 3)), "Sacred Foundry must produce white");
        assert_eq!(game.obj(target).zone, Zone::Exile);
        assert_eq!(game.player(caster).life, 23);
        assert_eq!(game.player(1 - caster).life, 17);
    }
}

#[test]
fn quick_keeps_its_preferred_red_ability_when_another_land_can_pay_white() {
    let (mut game, spell, target, lands) =
        defeat_board(0, &["Sacred Foundry", "Clifftop Retreat", "Swamp", "Mountain"], None);
    let decider = try_defeat(&mut game, 0, spell, None);
    assert!(decider.trying && decider.chosen_abilities.contains(&(lands[0], 2)));
    assert_eq!(game.obj(target).zone, Zone::Exile);
}

#[test]
fn explicitly_spending_sacred_foundry_on_red_can_still_fail_payment() {
    let (mut game, spell, target, lands) = defeat_board(0, &PIONEER_DEFEAT_LANDS, Some("Urborg, Tomb of Yawgmoth"));
    let decider = try_defeat(&mut game, 0, spell, Some((lands[1], 2)));
    assert!(decider.trying && decider.chosen_abilities.contains(&(lands[1], 2)));
    assert_eq!(game.obj(target).zone, Zone::Battlefield);
    assert_eq!(game.obj(spell).zone, Zone::Hand);
    assert!(lands.iter().all(|id| !game.obj(*id).tapped));
}

#[test]
fn quick_cannot_cast_inevitable_defeat_without_any_white_source() {
    let mut names = PIONEER_DEFEAT_LANDS;
    names[1] = "Mountain";
    let (mut game, spell, target, lands) = defeat_board(0, &names, Some("Urborg, Tomb of Yawgmoth"));
    let decider = try_defeat(&mut game, 0, spell, None);
    assert!(!decider.trying);
    assert_eq!(game.obj(target).zone, Zone::Battlefield);
    assert_eq!(game.obj(spell).zone, Zone::Hand);
    assert!(lands.iter().all(|id| !game.obj(*id).tapped));
}
