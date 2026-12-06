use super::*;
use serde_json::json;

#[test]
fn spectator_capture_preserves_the_board_decisions_and_both_hands_without_a_second_board() {
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type": "keep"}));
    let mut request = game_request(vec![keep.clone()]);
    request["rulesets"][1]["rules"] = json!([keep]);
    request["decks"][1]["main"] = json!({"Blood Crypt": 60});
    request["native_replay"] = json!(true);
    let mut full = simulate(request.clone());
    request["native_replay_spectator"] = json!(true);
    let mut spectator = simulate(request);
    let complete = full.as_object_mut().unwrap().remove("native_replay").unwrap();
    let compact = spectator.as_object_mut().unwrap().remove("native_replay").unwrap();
    assert_eq!(full, spectator);

    let significant_frames = |frames: &serde_json::Value| -> Vec<serde_json::Value> {
        frames["frames"].as_array().unwrap().iter()
            .filter(|frame| frame["kind"] != "state").cloned().collect()
    };
    let full_frames = significant_frames(&complete);
    let compact_frames = significant_frames(&compact);
    assert_eq!(full_frames.len(), compact_frames.len());
    assert!(full["decisions"].as_array().unwrap().iter()
        .any(|decision| decision["observation"]["source_card"] == "Blood Crypt"));
    for (expected, observed) in full_frames.iter().zip(compact_frames.iter()) {
        assert_eq!(expected["kind"], observed["kind"]);
        assert_eq!(expected["decision_id"], observed["decision_id"]);
        assert_eq!(expected["views"][0], observed["views"][0]);
        assert_eq!(observed["views"][1], json!({
            "myPlayerId": expected["views"][1]["myPlayerId"],
            "myHand": expected["views"][1]["myHand"],
        }));
    }
}

#[test]
fn streamed_replay_delivers_one_frame_per_line_before_the_final_result() {
    let db = playmat_engine::cards();
    let mut request = game_request(Vec::new());
    request["turn_cap"] = json!(1);
    request["native_replay"] = json!(true);
    let mut expected = simulate(request.clone());
    let expected_frames = std::mem::take(&mut expected["native_replay"]["frames"]);
    expected["native_replay"]["frames"] = json!([]);
    request["native_replay_stream"] = json!(true);

    let mut output = Vec::new();
    let response = handle(&db, &request.to_string(), &mut output).unwrap();
    let lines: Vec<serde_json::Value> = std::str::from_utf8(&output).unwrap()
        .lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(json!(lines.into_iter().map(|frame| frame["native_frame"].clone()).collect::<Vec<_>>()), expected_frames);
    assert_eq!(serde_json::to_value(response).unwrap(), expected);

    let mut normal_output = Vec::new();
    let normal = handle(&db, &game_request(Vec::new()).to_string(), &mut normal_output).unwrap();
    assert!(normal_output.is_empty());
    write_json_line(&mut normal_output, &normal).unwrap();
    assert_eq!(std::str::from_utf8(&normal_output).unwrap().lines().count(), 1);
    assert!(serde_json::from_slice::<serde_json::Value>(&normal_output).unwrap().get("native_replay").is_none());
}

#[test]
fn native_capture_reconstructs_playmat_views_without_changing_the_game() {
    let keeps = rule("keep-opening", "mulligan", 1, json!({}), json!({"type": "keep"}));
    let mut request = game_request(vec![keeps.clone()]);
    request["rulesets"][1]["rules"] = json!([keeps]);
    let baseline = simulate(request.clone());
    request["native_replay"] = json!(true);
    request["native_replay_names"] = json!(["Burn", "UW"]);

    let mut reconstructed = simulate(request.clone());
    assert_eq!(reconstructed, simulate(request));
    let replay = reconstructed.as_object_mut().unwrap().remove("native_replay").unwrap();
    assert_eq!(reconstructed, baseline);
    let frames = replay["frames"].as_array().unwrap();
    assert_eq!(replay["version"], 1);
    assert_eq!(frames.first().unwrap()["kind"], "opening");
    assert_eq!(frames.last().unwrap()["kind"], "final");
    assert!(frames.iter().enumerate().all(|(cursor, frame)| frame["cursor"] == cursor));
    assert!(frames.iter().any(|frame| frame["decision_id"] == 1));
    let open = &frames[0]["views"];
    assert_eq!(open[0]["players"][0]["name"], "Burn");
    assert_ne!(open[0]["myPlayerId"], open[1]["myPlayerId"]);
    let hand = |seat: usize| open[seat]["myHand"].as_object().unwrap();
    assert_eq!(hand(0).len(), 7);
    assert_eq!(hand(1).len(), 7);
    assert!(hand(0).values().all(|card| card["name"] == "Mountain"));
    assert!(hand(1).values().all(|card| card["name"] == "Island"));
    assert_eq!(open[0]["opponentHands"], json!({}));
    assert_eq!(open[1]["opponentHands"], json!({}));
    assert!(frames.iter().any(|frame| frame["views"][0]["players"][0]["battlefield"]
        .as_object().is_some_and(|board| board.keys().any(|id| hand(0).contains_key(id)))));
}

#[test]
fn native_replay_preserves_conditional_mana_payments() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let choose = |card: &str, zone: &str| json!({"type":"choose","card":card,"zone":zone,"pick":"first"});
    let hall = "Great Hall of the Biblioplex";
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("plain", "priority", 95, main.clone(), choose("Plains", "hand")),
        rule("hall", "priority", 94, main.clone(), choose(hall, "hand")),
        rule("helix", "priority", 93, main, choose("Lightning Helix", "hand")),
        rule("white", "mana", 100, json!({"source_card":"Lightning Helix"}), choose("Plains", "battlefield")),
        rule("hall-cost", "ability", 100, json!({"source_card":hall}), json!({"type":"choose","index":2})),
        rule("pass", "priority", 1, json!({}), json!({"type":"pass"})),
    ]);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(5);
    request["decks"][0]["main"] = json!({"Plains":22,"Great Hall of the Biblioplex":20,"Lightning Helix":14,"Opt":4});
    request["decks"][1]["main"] = json!({"Mountain":60});
    request["archetypes"] = json!(["jeskai", "red"]);
    request["rulesets"][0]["id"] = json!("jeskai");
    request["rulesets"][0]["archetype"] = json!("jeskai");
    request["rulesets"][1] = json!({"id":"red","version":"1","archetype":"red","rules":[]});

    let mut baseline = simulate(request.clone());
    let baseline_decisions = baseline.as_object_mut().unwrap().remove("decisions").unwrap();
    let baseline_payments = baseline.as_object_mut().unwrap().remove("spell_mana_payments").unwrap();
    let baseline_decisions = baseline_decisions.as_array().unwrap();
    assert_eq!(baseline["status"], "turn_limit");
    assert_eq!(baseline_decisions.iter().filter(|row| row["seat"] == 0 && row["decision"] == "mana"
        && row["observation"]["remaining_mana_cost"] == "{R}" && row["chosen"]["card"] == hall).count(), 2);
    assert!(baseline_decisions.iter().any(|row| row["seat"] == 1 && row["observation"]["own_life"] == 14));

    let assert_same_trace = |actual: &[serde_json::Value]| {
        assert_eq!(actual.len(), baseline_decisions.len());
        let mismatch = actual.iter().zip(baseline_decisions).position(|(a, b)| a != b);
        assert_eq!(mismatch.map(|index| &baseline_decisions[index]["id"]), None, "native replay changed a decision");
    };

    request["native_replay"] = json!(true);
    let mut captured = simulate(request.clone());
    let inline = captured.as_object_mut().unwrap();
    let replay = inline.remove("native_replay").unwrap();
    assert!(replay["frames"].as_array().is_some_and(|frames| !frames.is_empty()));
    assert_same_trace(inline.remove("decisions").unwrap().as_array().unwrap());
    assert_eq!(inline.remove("spell_mana_payments"), Some(baseline_payments.clone()));
    assert_eq!(captured, baseline);

    request["native_replay_stream"] = json!(true);
    request["native_replay_live"] = json!(true);
    let mut output = Vec::new();
    let response = handle(&playmat_engine::cards(), &request.to_string(), &mut output).unwrap();
    let mut streamed = serde_json::to_value(response).unwrap();
    streamed.as_object_mut().unwrap().remove("native_replay");
    assert_eq!(streamed.as_object_mut().unwrap().remove("decisions"), Some(json!([])));
    assert_eq!(streamed, baseline);
    let records: Vec<serde_json::Value> = std::str::from_utf8(&output).unwrap().lines()
        .map(|line| serde_json::from_str(line).unwrap()).collect();
    let records_of = |kind: &str| records.iter().filter_map(|record| record.get(kind).cloned()).collect::<Vec<_>>();
    assert_same_trace(&records_of("native_decision"));
    assert_eq!(json!(records_of("native_spell_mana_payment")), baseline_payments);
}

#[test]
fn repeated_inert_replacement_acknowledgements_do_not_stop_the_game() {
    let mut repeats = Repeats::default();
    let game = Game::new(2, 7);
    let acknowledgement = Query::Choice {
        message: "Choose a replacement effect to apply first".into(),
        choices: Vec::new(),
    };
    let genuine_choice = Query::Choice {
        message: "Choose a creature type".into(),
        choices: Vec::new(),
    };
    let answer = Answer::Text(String::new());
    for _ in 0..3 {
        assert_eq!(guard_response(&mut repeats, &game, 0, &acknowledgement, &answer, &[answer.clone()]), answer);
    }
    assert_eq!(guard_response(&mut repeats, &game, 0, &genuine_choice, &answer, &[answer.clone()]), answer);
    assert_eq!(guard_response(&mut repeats, &game, 0, &genuine_choice, &answer, &[answer.clone()]), Answer::Stop);
}

fn rule(
    id: &str,
    decision: &str,
    priority: i32,
    when: serde_json::Value,
    then: serde_json::Value,
) -> serde_json::Value {
    json!({"id": id, "title": id, "explanation": "Fixture", "decision": decision, "priority": priority, "when": when, "then": then})
}

fn game_request(a_rules: Vec<serde_json::Value>) -> serde_json::Value {
    json!({
        "seed": 21, "first": 0, "turn_cap": 3,
        "decks": [
            {"main": {"Mountain": 60}, "sideboard": {}},
            {"main": {"Island": 60}, "sideboard": {}}
        ],
        "rulesets": [
            {"id":"red", "version":"1", "archetype":"burn", "rules":a_rules},
            {"id":"blue", "version":"1", "archetype":"azorius-control", "rules":[]}
        ],
        "archetypes":["burn", "azorius-control"], "prior_seen":[[], []], "open_archetypes":false
    })
}

fn simulate(data: serde_json::Value) -> serde_json::Value {
    serde_json::to_value(
        play(
            &playmat_engine::cards(),
            serde_json::from_value(data).unwrap(),
            None,
        )
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn petrified_hamlet_a_ruleset_can_name_a_visible_or_explicit_legal_land() {
    let hamlet = "Petrified Hamlet";
    let known = "Mutavault";
    let declared = "Boseiju, Who Endures";
    let modal_front = "Emeria's Call";
    let modal_back = "Emeria, Shattered Skyclave";
    let hidden = "Cave of the Frost Dragon";
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let keep = rule("keep-hand", "mulligan", 100, json!({}), json!({"type":"keep"}));
    let play_hamlet = rule("play-hamlet", "priority", 100, main.clone(), json!({"type":"choose","card":hamlet}));
    let play_mutavault = rule("play-mutavault", "priority", 100, main,
        json!({"type":"choose","card":known}));
    let pass = rule("pass", "priority", 1, json!({}), json!({"type":"pass"}));
    let mut request = game_request(vec![keep.clone(), play_hamlet, pass.clone()]);
    request["first"] = json!(1);
    request["turn_cap"] = json!(2);
    request["decks"][0]["main"] = json!({hamlet:60});
    request["decks"][1]["main"] = json!({known:39, hidden:21});
    request["rulesets"][1]["rules"] = json!([keep, play_mutavault, pass]);

    for explicit in [None, Some(known), Some(declared), Some(modal_back)] {
        let mut request = request.clone();
        if let Some(name) = explicit {
            let rules = request["rulesets"][0]["rules"].as_array_mut().unwrap();
            rules.push(rule("name-nonland", "choice", 400, json!({"source_card":hamlet}),
                json!({"type":"choose","value":"Shock"})));
            rules.push(rule("name-nonland-front", "choice", 350, json!({"source_card":hamlet}),
                json!({"type":"choose","value":modal_front})));
            rules.push(rule("different-source", "choice", 300, json!({"source_card":"Pithing Needle"}),
                json!({"type":"choose","value":"Field of Ruin"})));
            rules.push(rule("name-land", "choice", 200,
                json!({"source_card":hamlet,"has_option":{"type":"text","value":name}}),
                json!({"type":"choose","value":name})));
            if name == declared {
                let db = playmat_engine::cards();
                for (index, land) in db.iter().filter(|def| def.fits_name_question("Land card name") == Some(true)
                    && ![hidden, "Field of Ruin", known, declared].contains(&def.name.as_str())).take(30).enumerate()
                {
                    rules.push(rule(&format!("name-catalog-{index}"), "choice", 100,
                        json!({"source_card":hamlet}), json!({"type":"choose","card":land.name})));
                }
            }
        }
        let result = simulate(request);
        let named = result["decisions"].as_array().unwrap().iter().find(|d| {
            d["decision"] == "choice" && d["observation"]["source_card"] == hamlet
        }).expect("Petrified Hamlet's trigger resolves");
        let options = named["options"].as_array().unwrap();
        assert_eq!(options[0]["id"], "option-1");
        assert_eq!(options[0]["type"], "text");
        assert_eq!(options[0]["value"], "A.I.M. Labs");
        assert!(options.iter().any(|o| o["value"] == known), "public opponent land appears as a legal name");
        for absent in [hidden, "Shock", "Field of Ruin", modal_front] {
            assert!(!options.iter().any(|o| o["value"] == absent), "unexpected name {absent}");
        }
        assert_eq!(named["chosen"]["value"], explicit.unwrap_or("A.I.M. Labs"));
        assert_eq!(named["fallback"], explicit.is_none());
        if explicit.is_some() {
            assert_eq!(named["rule_id"], "name-land");
        }
        if explicit == Some(declared) {
            assert_eq!(options.len(), MAX_NAME_OPTIONS);
            assert_eq!(named["chosen"]["card"], declared);
        }
    }
}

#[test]
fn priority_rules_can_play_or_channel_the_same_legendary_land() {
    use playmat_engine::{decide::Passer, state::ObjId};

    struct OnePriority {
        card: ObjId,
        name: &'static str,
        action_kind: &'static str,
        chosen: bool,
        finished: bool,
    }

    impl Decider for OnePriority {
        fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
            if let Query::Priority { .. } = query {
                if self.chosen {
                    self.finished = true;
                    return Answer::Stop;
                }
                assert_eq!(seat, 0);
                let answers = legal_answers(game, query);
                let options = decision_options(game, seat, "priority", answers, None);
                let legacy: ruleset::Response = serde_json::from_value(json!({
                    "type":"choose", "card": self.name, "zone":"hand"
                })).unwrap();
                let old = legacy.select(&options, "priority").expect("legacy card still resolves");
                assert_eq!(old.answer, Answer::Obj(self.card));
                assert_eq!(old.id, "option-1");
                assert_eq!(old.kind, "card");
                assert_eq!(serde_json::to_value(old).unwrap().get("action_kind"), None);
                assert_eq!(options[1].kind, "pass");
                assert_eq!(options[1].id, "option-2");

                for action in ["play_land", "channel"] {
                    let selector = json!({"action_kind":action, "card":self.name});
                    let typed_rule: ruleset::Rule = serde_json::from_value(rule(
                        "act-with-legendary-land", "priority", 100,
                        json!({"has_option":selector}),
                        json!({"type":"choose", "action_kind":action, "card":self.name}),
                    )).unwrap();
                    let observed = Observation::current(game, seat, 0, 0, false, Some(query),
                        &BTreeMap::new(), &BTreeMap::new(), None);
                    assert!(typed_rule.when.matches(&observed, &options, &ruleset::CardGroups::new()));
                    let candidate = typed_rule.response.select(&options, "priority")
                        .expect("each action is offered once");
                    let serial = serde_json::to_value(candidate).unwrap();
                    assert_eq!(serial["action_kind"], action);
                    assert_eq!(serial["card"], self.name);
                    assert_ne!(candidate.id, old.id);
                }
                let response: ruleset::Response = serde_json::from_value(json!({
                    "type":"choose", "card":self.name, "action_kind":self.action_kind
                })).unwrap();
                self.chosen = true;
                return response.select(&options, "priority").unwrap().answer.clone();
            }
            assert!(!matches!(query, Query::ChooseAbility { .. }), "the explicit rule chose the ability already");
            if let Query::Target { objs, .. } = query {
                return Answer::Obj(objs[0]);
            }
            Passer.answer(game, seat, query)
        }

        fn stopped(&self) -> bool { self.finished }
    }

    let db = playmat_engine::cards();
    for (name, mana_color) in [("Boseiju, Who Endures", 4), ("Takenuma, Abandoned Mire", 2)] {
        for action_kind in ["play_land", "channel"] {
            let mut game = Game::new(2, 123);
            game.turn = 3;
            game.active = Some(0);
            game.step = Some(Step::PrecombatMain);
            game.player_mut(0).no_stock = true;
            game.player_mut(0).mana_pool.colored[mana_color] = 4;
            let card = game.create_obj(db.get(name).unwrap(), 0, Zone::Library);
            game.move_to(card, Zone::Hand);
            let target = game.create_obj(db.get("Mutavault").unwrap(), 1, Zone::Library);
            game.move_to(target, Zone::Battlefield);
            let mut bot = OnePriority { card, name, action_kind, chosen: false, finished: false };
            playmat_engine::rules::play_from_priority(&mut game, &mut bot, 4);
            assert!(bot.chosen && bot.finished);
            if action_kind == "play_land" {
                assert_eq!(game.obj(card).zone, Zone::Battlefield);
                assert_eq!(game.player(0).lands_played, 1);
                assert!(game.stack.is_empty());
            } else {
                assert_eq!(game.obj(card).zone, Zone::Graveyard);
                assert_eq!(game.player(0).lands_played, 0);
                let channel = game.stack.last().expect("Channel went on the stack");
                assert_eq!(channel.card, card);
                assert!(channel.ability.is_some());
            }
        }
    }
}

#[test]
fn priority_action_kinds_follow_costs_timing_and_seat_visibility() {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.turn = 3;
    game.active = Some(0);
    game.step = Some(Step::PrecombatMain);
    let add = |game: &mut Game, name, seat, zone| {
        let id = game.create_obj(db.get(name).unwrap(), seat, Zone::Library);
        game.move_to(id, zone);
        id
    };
    let land = add(&mut game, "Boseiju, Who Endures", 0, Zone::Hand);
    let hidden = add(&mut game, "Takenuma, Abandoned Mire", 1, Zone::Hand);
    let spell = add(&mut game, "Llanowar Elves", 0, Zone::Hand);
    let manland = add(&mut game, "Mutavault", 1, Zone::Battlefield);
    let offered = |game: &Game, card| {
        let mut answers: Vec<_> = rules::playable(game, 0).into_iter().map(Answer::Obj).collect();
        answers.push(Answer::Obj(hidden));
        decision_options(game, 0, "priority", answers, None).into_iter()
            .filter(|option| matches!(option.answer, Answer::Obj(id) | Answer::PriorityAbility(id, _) if id == card))
            .collect::<Vec<_>>()
    };
    let kind = |option: &OptionView| serde_json::to_value(option).unwrap()["action_kind"].clone();

    let [play_land] = offered(&game, land).try_into().unwrap();
    assert_eq!(kind(&play_land), "play_land");
    assert!(offered(&game, spell).is_empty());
    game.player_mut(0).mana_pool.colored[4] = 2;
    let [cast] = offered(&game, spell).try_into().unwrap();
    assert_eq!(kind(&cast), "cast_spell");
    game.active = Some(1);
    let [channel] = offered(&game, land).try_into().unwrap();
    assert_eq!(kind(&channel), "channel");
    let [unknown] = offered(&game, hidden).try_into().unwrap();
    assert!(unknown.card.is_none() && unknown.action_kind.is_none());
    game.obj_mut(manland).controller = 0;
    assert!(offered(&game, manland).iter().any(|option| kind(option) == "activate_ability"));
}

#[test]
fn a_ruleset_can_decline_paying_life_for_a_shockland() {
    let mut request = game_request(vec![rule(
        "save-life", "yes_no", 100,
        json!({"source_card":"Steam Vents","enter_untapped_life":2}),
        json!({"type":"choose","value":false}),
    )]);
    request["turn_cap"] = json!(1);
    request["decks"][0]["main"] = json!({"Steam Vents":60});
    let result = simulate(request);
    let rows = result["decisions"].as_array().unwrap();
    let prompt = rows.iter().position(|row| row["seat"] == 0 && row["decision"] == "yes_no")
        .expect("Steam Vents offered its entry payment");
    assert_eq!(rows[prompt]["observation"]["source_card"], "Steam Vents");
    assert_eq!(rows[prompt]["observation"]["enter_untapped_life"], 2);
    assert_eq!(rows[prompt]["rule_id"], "save-life");
    assert_eq!(rows[prompt]["chosen"]["value"], false);
    assert_eq!(rows[prompt + 1]["observation"]["own_life"], 20);
    assert!(rows[prompt + 1]["observation"]["battlefield"].as_array().unwrap().iter()
        .any(|card| card["card"] == "Steam Vents" && card["tapped"] == true));
    assert!(rows[prompt + 1]["observation"].get("enter_untapped_life").is_none());
}

#[test]
fn extinction_event_runs_named_and_legacy_rules_in_priority_order_and_keeps_its_fallback() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let side_creature = |side: &str, parity: &str, bounds: serde_json::Value| {
        let mut count = bounds;
        count["filter"] = json!({"controller":side,"type":"Creature","mana_value_parity":parity});
        json!({"battlefield_count":count})
    };
    let enough_to_choose = json!({"all":[
        side_creature("self", "odd", json!({"at_least":1})),
        side_creature("opponent", "odd", json!({"at_least":1})),
        side_creature("opponent", "even", json!({"at_least":1}))
    ]});
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}));
    let cast = |name: &str| json!({"type":"choose","card":name,"zone":"hand","pick":"first"});
    let mut request = game_request(vec![
        keep.clone(),
        rule("swamp", "priority", 300, main.clone(), cast("Swamp")),
        rule("develop", "priority", 250, json!({"all":[main.clone(),side_creature("self","odd",json!({"at_most":0}))]}), cast("Graveyard Trespasser")),
        rule("sweep", "priority", 200, json!({"all":[main.clone(),enough_to_choose.clone()]}), cast("Extinction Event")),
        rule("pass", "priority", 1, json!({}), json!({"type":"pass"})),
    ]);
    request["turn_cap"] = json!(17);
    request["decks"][0]["main"] = json!({"Swamp":31,"Graveyard Trespasser":15,"Extinction Event":14});
    request["decks"][1]["main"] = json!({"Mountain":31,"Monastery Swiftspear":15,"Emberheart Challenger":14});
    request["rulesets"][1]["rules"] = json!([
        keep,
        rule("mountain", "priority", 300, main.clone(), cast("Mountain")),
        rule("swiftspear", "priority", 250, main.clone(), cast("Monastery Swiftspear")),
        rule("challenger", "priority", 240, main, cast("Emberheart Challenger")),
        rule("stay", "attackers", 100, json!({}), json!({"type":"done"})),
        rule("pass", "priority", 1, json!({}), json!({"type":"pass"})),
    ]);

    let table = [
        (vec![("named-even", "choice", 100, json!("even")), ("legacy-odd", "yes_no", 99, json!(true))],
            Some("named-even"), "even"),
        (vec![("named-odd", "choice", 100, json!("odd")), ("legacy-even", "yes_no", 99, json!(false))],
            Some("named-odd"), "odd"),
        (vec![("legacy-even", "yes_no", 100, json!(false)), ("named-odd", "choice", 99, json!("odd"))],
            Some("legacy-even"), "even"),
        (vec![("legacy-odd", "yes_no", 100, json!(true))], Some("legacy-odd"), "odd"),
        (vec![], None, "odd"),
    ];
    let parity_condition = json!({"source_card":"Extinction Event","all":[
        enough_to_choose,side_creature("self","even",json!({"at_most":0}))
    ]});
    let mut fallback_id = None;
    for (parity_rules, expected_rule, expected_parity) in table {
        let mut request = request.clone();
        request["rulesets"][0]["rules"].as_array_mut().unwrap().extend(
            parity_rules.into_iter().map(|(id, decision, priority, value)| {
                let mut when = parity_condition.clone();
                when["has_option"] = json!({"value":value});
                rule(id, decision, priority, when, json!({"type":"choose","value":value}))
            }),
        );
        let result = simulate(request);
        let rows = result["decisions"].as_array().unwrap();
        let index = rows.iter().position(|row| {
            row["decision"] == "choice" && row["observation"]["source_card"] == "Extinction Event"
        }).expect("Extinction Event offers its named parity choices");
        let row = &rows[index];
        assert_eq!(row["rule_id"].as_str(), expected_rule);
        assert_eq!(row["fallback"], expected_rule.is_none());
        if expected_rule.is_none() {
            fallback_id = row["id"].as_u64();
        }
        assert_eq!(row["chosen"]["value"], expected_parity);
        assert_eq!(row["options"].as_array().unwrap().iter().map(|option| option["value"].as_str().unwrap())
            .collect::<Vec<_>>(), ["even", "odd"]);
        assert!(row["observation"].get("enter_untapped_life").is_none());

        let afterward = rows[index + 1]["observation"]["battlefield"].as_array().unwrap();
        let odd_survived = expected_parity == "even";
        assert_eq!(afterward.iter().any(|card| card["card"] == "Monastery Swiftspear"), odd_survived);
        assert_eq!(afterward.iter().any(|card| matches!(card["card"].as_str(),
            Some("Graveyard Trespasser" | "Graveyard Glutton"))), odd_survived);
        assert_eq!(afterward.iter().any(|card| card["card"] == "Emberheart Challenger"), !odd_survived);
    }

    let id = fallback_id.unwrap();
    request["override"] = json!({"decision_id":id,"then":{"type":"choose","value":false}});
    let result = simulate(request);
    let row = result["decisions"].as_array().unwrap().iter().find(|row| row["id"] == id).unwrap();
    assert_eq!(row["overridden"], true);
    assert_eq!(row["chosen"]["value"], "even");
}

#[test]
fn generic_mana_preference_applies_only_after_the_colored_requirement() {
    let own_main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("swamp", "priority", 210, own_main.clone(), json!({"type":"choose","card":"Swamp","zone":"hand","pick":"first"})),
        rule("mutavault", "priority", 200, own_main.clone(), json!({"type":"choose","card":"Mutavault","zone":"hand","pick":"first"})),
        rule("waste", "priority", 190, own_main, json!({"type":"choose","card":"Waste Not","zone":"hand","pick":"first"})),
        rule("generic", "mana", 100, json!({"source_card":"Waste Not","mana_cost_generic_only":true}),
             json!({"type":"choose","card":"Mutavault","zone":"battlefield","pick":"first"})),
    ]);
    request["turn_cap"] = json!(9);
    request["decks"][0]["main"] = json!({"Swamp":10,"Mutavault":35,"Waste Not":15});
    let result = simulate(request);
    let decisions = result["decisions"].as_array().unwrap();
    let generic = decisions.iter().position(|row| row["rule_id"] == "generic").expect("generic payment was offered");
    assert_eq!(decisions[generic]["observation"]["remaining_mana_cost"], "{1}");
    assert_eq!(decisions[generic]["chosen"]["card"], "Mutavault");
    let colored = &decisions[generic - 1];
    assert_eq!(colored["observation"]["remaining_mana_cost"], "{1}{B}");
    assert_eq!(colored["chosen"]["card"], "Swamp");
    assert_ne!(colored["rule_id"], "generic");
}

#[test]
fn bot_obs_ac_001_priority_selector_distinguishes_same_named_permanents() {
    let own_main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let own_combat = json!({"your_turn":true,"step":"BEGIN_COMBAT","stack_empty":true});
    let vault = json!({"card":"Mutavault","controller":"self"});
    let animated = json!({"card":"Mutavault","controller":"self","type":"Creature","power_at_least":2});
    let two_vaults = json!({"battlefield_count":{"filter":vault,"at_least":2}});
    let has_animated = json!({"has_option":{
        "card":"Mutavault","zone":"battlefield","controller":"self","battlefield":animated
    }});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("play-vault", "priority", 300, own_main,
            json!({"type":"choose","card":"Mutavault","zone":"hand","pick":"first"})),
        rule("animate-first", "priority", 200, json!({"all":[
            own_combat.clone(),two_vaults.clone(),{"battlefield_count":{"filter":animated,"at_most":0}}
        ]}), json!({"type":"choose","card":"Mutavault","zone":"battlefield","pick":"first"})),
        rule("exclude-animated", "priority", 190, json!({"all":[own_combat.clone(),has_animated.clone()]}),
            json!({"type":"exclude","card":"Mutavault","zone":"battlefield","battlefield":animated})),
        rule("animate-second", "priority", 180, json!({"all":[
            own_combat,two_vaults,has_animated,{"battlefield_count":{"filter":animated,"at_most":1}}
        ]}), json!({"type":"choose","card":"Mutavault","zone":"battlefield"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["decks"][0]["main"] = json!({"Mutavault":60});
    request["turn_cap"] = json!(5);

    let result = simulate(request);
    let decisions = result["decisions"].as_array().unwrap();
    assert!(decisions.iter().any(|decision| decision["rule_id"] == "animate-first"));
    let second = decisions.iter().find(|decision| decision["rule_id"] == "animate-second")
        .expect("the ruleset should pick the unanimated copy when both legal choices have the same name");
    let options = second["options"].as_array().unwrap();
    let copies: Vec<_> = options.iter().filter(|option| {
        option["type"] == "card" && option["card"] == "Mutavault" && option["zone"] == "battlefield"
    }).collect();
    assert_eq!(copies.len(), 2);
    assert_ne!(copies[0]["id"], copies[1]["id"]);
    let animated_copy = copies.iter().find(|option| option["battlefield"]["power"] == 2).unwrap();
    let land_copy = copies.iter().find(|option| option["battlefield"]["power"].is_null()).unwrap();
    assert_eq!(animated_copy["battlefield"]["types"], json!(["land","creature"]));
    assert_eq!(land_copy["battlefield"]["types"], json!(["land"]));
    assert_eq!(second["chosen"]["id"], land_copy["id"]);
    assert_eq!(second["excluded_by"], json!(["exclude-animated"]));
}

#[test]
fn bot_obs_ac_002_option_metadata_preserves_hidden_zones_and_face_down_identity() {
    use playmat_engine::card::FaceDown;
    use std::sync::Arc;

    let db = playmat_engine::cards();
    let deck = Deck { name: "Fixture".to_owned(), cards: vec!["Mountain".to_owned(); 60] };
    let mut game = new_duel(&db, [&deck, &deck], 21, 0).unwrap();
    let vault = db.get("Mutavault").unwrap();
    for (index, zone) in [Zone::Hand, Zone::Library, Zone::Exile].into_iter().enumerate() {
        let hidden = game.create_obj(vault.clone(), 1, zone);
        if zone == Zone::Exile {
            game.obj_mut(hidden).exiled_face_down = true;
        }
        let option = OptionView::new(&game, 0, "cards", index, Answer::Obj(hidden), None);
        assert!(option.card.is_none());
        assert!(option.battlefield.is_none());
    }

    let anonymous = game.create_obj(Arc::new(vault.face_down(FaceDown::Manifest)), 1, Zone::Battlefield);
    let card = game.obj_mut(anonymous);
    card.face_down = true;
    card.face_up = Some(vault);
    let option = OptionView::new(&game, 0, "block_target", 0, Answer::Obj(anonymous), None);
    assert!(option.card.is_none());
    let public = option.battlefield.expect("a face-down battlefield candidate has public characteristics");
    assert!(public.card.is_none());
    assert_eq!(public.types, ["creature"]);
    assert_eq!(public.power, Some(2));
    assert_eq!(public.toughness, Some(2));
}

#[test]
fn a_ruleset_can_distinguish_combat_targets_and_track_blockers() {
    use playmat_engine::card::FaceDown;
    use playmat_engine::state::Step;
    use std::sync::Arc;

    let db = playmat_engine::cards();
    let deck = Deck { name: "Fixture".into(), cards: vec!["Mountain".into(); 60] };
    let mut game = new_duel(&db, [&deck, &deck], 21, 0).unwrap();
    game.step = Some(Step::DeclareBlockers);
    let add = |game: &mut Game, def, seat| {
        let id = game.create_obj(def, seat, Zone::Hand);
        game.move_to(id, Zone::Battlefield);
        id
    };
    let swiftspear = db.get("Monastery Swiftspear").unwrap();
    let direct = add(&mut game, swiftspear.clone(), 1);
    let planeswalker_attacker = add(&mut game, swiftspear.clone(), 1);
    let tapped_nonattacker = add(&mut game, swiftspear, 1);
    let planeswalker = add(&mut game, db.get("Karn, Scion of Urza").unwrap(), 0);
    let sentinel = add(&mut game, db.get("Alpine Watchdog").unwrap(), 0);
    let hidden_card = db.get("Mutavault").unwrap();
    let anonymous = add(&mut game, Arc::new(hidden_card.face_down(FaceDown::Manifest)), 0);
    {
        let object = game.obj_mut(anonymous);
        object.face_down = true;
        object.face_down_as = Some(FaceDown::Manifest);
        object.face_up = Some(hidden_card);
        object.blocking = vec![direct, planeswalker_attacker];
    }
    game.obj_mut(planeswalker).add_counters("loyalty", 4);
    let incarnation = game.obj(planeswalker).zcc;
    game.obj_mut(direct).attacking = Some(0);
    game.obj_mut(planeswalker_attacker).attacking = Some(0);
    game.obj_mut(planeswalker_attacker).attacking_pw = Some((planeswalker, incarnation));
    game.obj_mut(tapped_nonattacker).tapped = true;
    game.obj_mut(sentinel).blocking = vec![direct];
    {
        let object = game.obj_mut(direct);
        object.blocked = true;
        object.blocked_by = vec![sentinel, anonymous];
    }
    {
        let object = game.obj_mut(planeswalker_attacker);
        object.blocked = true;
        object.blocked_by = vec![anonymous];
    }

    let mut references = CombatReferences::default();
    references.observe(&game);
    let combat = references.during(&game);
    let query = Query::BlockTarget { attackers: vec![planeswalker_attacker, direct] };
    let options: Vec<_> = legal_answers(&game, &query).into_iter().enumerate()
        .map(|(i, answer)| OptionView::new(&game, 0, "block_target", i, answer, combat))
        .collect();
    let select: Response = serde_json::from_value(json!({"type":"choose","battlefield":{
        "card":"Monastery Swiftspear","attacking":true,"defender":{"type":"player","player":"self"},
        "blocked_by":{"card":"Alpine Watchdog","controller":"self"}
    }})).expect("the response can select among legally offered attackers by combat context");
    assert_eq!(select.select(&options, "block_target").map(|option| &option.answer), Some(&Answer::Obj(direct)));
    let rows = serde_json::to_value(&options).unwrap();
    let direct = &rows[1]["battlefield"];
    let other = &rows[0]["battlefield"];
    assert_ne!(direct["permanent_id"], other["permanent_id"]);
    assert_eq!(direct["combat"]["defender"], json!({"type":"player","player":"self"}));
    assert_eq!(other["combat"]["defender"]["type"], "permanent");
    assert_eq!(other["combat"]["defender"]["permanent"]["card"], "Karn, Scion of Urza");
    assert_eq!(other["combat"]["defender"]["permanent"]["loyalty"], 4);
    let defender = OptionView::new(&game, 1, "target", 0, Answer::Obj(planeswalker), combat);
    assert_eq!(serde_json::to_value(defender).unwrap()["battlefield"]["loyalty"], 4);
    assert_eq!(other["combat"]["defender"]["player"], "self");
    assert_eq!(direct["combat"]["blocked_by"].as_array().unwrap().len(), 2);
    let hidden_blocker = &direct["combat"]["blocked_by"][1];
    assert!(hidden_blocker["card"].is_null());
    assert_eq!(hidden_blocker["controller"], "self");
    assert_eq!(hidden_blocker["permanent_id"], other["combat"]["blocked_by"][0]["permanent_id"]);
    let observation = |seat| Observation::current(&game, seat, 0, 0, false, Some(&query),
        &BTreeMap::new(), &BTreeMap::new(), combat);
    let opposite = serde_json::to_value(observation(1)).unwrap();
    let board_walker = opposite["battlefield"].as_array().unwrap().iter()
        .find(|permanent| permanent["card"] == "Karn, Scion of Urza").unwrap();
    assert_eq!(board_walker["loyalty"], 4);
    let opposite = opposite["battlefield"].as_array().unwrap().iter()
        .find(|permanent| permanent["permanent_id"] == other["permanent_id"])
        .expect("both public views use the same replay reference");
    assert_eq!(opposite["combat"]["defender"]["player"], "opponent");
    assert!(opposite["combat"]["blocked_by"][0]["card"].is_null());

    let condition: ruleset::Condition = serde_json::from_value(json!({"all":[
        {"battlefield_count":{"filter":{"attacking":false,"tapped":true,"card":"Monastery Swiftspear"},"at_least":1}},
        {"battlefield_count":{"filter":{"defender":{"type":"permanent","permanent":{"card":"Karn, Scion of Urza"}}},"at_least":1}},
        {"battlefield_count":{"filter":{"blocking":{"permanent_id":direct["permanent_id"]}},"at_least":2}},
        {"battlefield_count":{"filter":{"blocking":{"permanent_id":other["permanent_id"]}},"at_least":1}}
    ]})).unwrap();
    assert!(condition.matches(&observation(0), &options, &ruleset::CardGroups::new()));

    game.move_to(anonymous, Zone::Graveyard);
    game.move_to(anonymous, Zone::Battlefield);
    references.observe(&game);
    let after = OptionView::new(&game, 0, "block_target", 0, Answer::Obj(planeswalker_attacker), references.during(&game));
    let after = serde_json::to_value(after).unwrap();
    assert_eq!(after["battlefield"]["combat"]["blocked"], true);
    assert!(after["battlefield"]["combat"]["blocked_by"].is_null());
}

#[test]
fn battlefield_power_sums_visible_attackers_against_the_player_and_checks_current_life() {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.step = Some(Step::DeclareAttackers);
    game.player_mut(0).life = 3;
    game.player_mut(1).life = 4;
    let add = |game: &mut Game, card, owner| {
        let id = game.create_obj(db.get(card).unwrap(), owner, Zone::Hand);
        game.move_to(id, Zone::Battlefield);
        id
    };
    let first = add(&mut game, "Serrated Scorpion", 1);
    let second = add(&mut game, "Alpine Watchdog", 1);
    let negative = add(&mut game, "Charix, the Raging Isle", 1);
    game.obj_mut(negative).add_counters("-1/-1", 1);
    assert_eq!(game.power_toughness(negative).0, -1);
    for id in [first, second, negative] {
        game.obj_mut(id).attacking = Some(0);
    }
    let tapped_nonattacker = add(&mut game, "Alpine Watchdog", 1);
    game.obj_mut(tapped_nonattacker).tapped = true;
    let planeswalker = add(&mut game, "Karn, Scion of Urza", 0);
    let walker_attacker = add(&mut game, "Alpine Watchdog", 1);
    let incarnation = game.obj(planeswalker).zcc;
    game.obj_mut(walker_attacker).attacking = Some(0);
    game.obj_mut(walker_attacker).attacking_pw = Some((planeswalker, incarnation));
    let mut references = CombatReferences::default();
    references.observe(&game);
    let filter = json!({"type":"creature","controller":"opponent","attacking":true,
                       "defender":{"type":"player","player":"self"}});
    let condition = |value: serde_json::Value| {
        serde_json::from_value::<ruleset::Condition>(json!({"battlefield_power":value})).unwrap()
    };
    let incoming = condition(json!({"filter":filter,"at_least":3,"at_most":3,"at_least_life_of":"self"}));
    let opponent_life = condition(json!({"filter":filter,"at_least_life_of":"opponent"}));
    let walker_power = condition(json!({"filter":{"attacking":true,
        "defender":{"type":"permanent","player":"self","permanent":{"card":"Karn, Scion of Urza"}}},
        "at_least":2,"at_most":2}));
    let observe = |game: &Game| Observation::current(game, 0, 0, 0, false, None,
        &BTreeMap::new(), &BTreeMap::new(), references.during(game));
    let view = observe(&game);
    assert!(incoming.matches(&view, &[], &ruleset::CardGroups::new()), "two actual attackers can sum to lethal, even with a negative-power attacker");
    assert!(!opponent_life.matches(&view, &[], &ruleset::CardGroups::new()));
    assert!(walker_power.matches(&view, &[], &ruleset::CardGroups::new()));
    game.player_mut(0).life = 4;
    assert!(!incoming.matches(&observe(&game), &[], &ruleset::CardGroups::new()), "the bound reads life at the current prompt");
    game.step = Some(Step::PostcombatMain);
    let absent = condition(json!({"filter":filter,"at_most":0}));
    assert!(absent.matches(&observe(&game), &[], &ruleset::CardGroups::new()), "an empty cohort sums to zero");
}

#[test]
fn battlefield_power_requires_a_valid_bound() {
    for (power, expected) in [
        (json!({"filter":{}}), "needs a bound"),
        (json!({"filter":{},"at_least":4,"at_most":3}), "cannot exceed"),
    ] {
        let request = game_request(vec![rule("sum", "priority", 10, json!({"battlefield_power":power}), json!({"type":"pass"}))]);
        let mut rules: Ruleset = serde_json::from_value(request["rulesets"][0].clone()).unwrap();
        assert!(rules.validate().unwrap_err().contains(expected));
    }
}

#[test]
fn a_public_combat_reference_survives_other_removals_and_changes_on_reentry() {
    use playmat_engine::state::Step;

    let db = playmat_engine::cards();
    let deck = Deck { name: "Fixture".into(), cards: vec!["Mountain".into(); 60] };
    let mut game = new_duel(&db, [&deck, &deck], 21, 0).unwrap();
    game.step = Some(Step::BeginCombat);
    let def = db.get("Monastery Swiftspear").unwrap();
    let earlier = game.create_obj(def.clone(), 0, Zone::Hand);
    let tracked = game.create_obj(def, 0, Zone::Hand);
    game.move_to(earlier, Zone::Battlefield);
    game.move_to(tracked, Zone::Battlefield);
    let mut references = CombatReferences::default();
    let id_of = |game: &Game, seat, references: &mut CombatReferences| {
        references.observe(game);
        let candidate = OptionView::new(game, seat, "attackers", 0, Answer::Obj(tracked), references.during(game));
        serde_json::to_value(candidate).unwrap()["battlefield"]["permanent_id"].as_u64()
    };
    let first = id_of(&game, 0, &mut references).expect("a combat candidate exposes a replay-local public reference");
    game.move_to(earlier, Zone::Graveyard);
    assert_eq!(id_of(&game, 1, &mut references), Some(first));
    game.move_to(tracked, Zone::Graveyard);
    assert_eq!(id_of(&game, 0, &mut references), None);
    game.move_to(tracked, Zone::Battlefield);
    assert_ne!(id_of(&game, 0, &mut references).unwrap(), first);
    game.step = Some(Step::PostcombatMain);
    assert_eq!(id_of(&game, 0, &mut references), None);
}

#[test]
fn a_ruleset_can_distinguish_an_empty_opponent_hand_from_one_with_cards() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("empty-hand", "priority", 100, json!({"all":[main.clone(),{"opponent_hand_count_at_most":0}]}),
             json!({"type":"pass"})),
    ]);
    request["turn_cap"] = json!(21);
    request["decks"][1]["main"] = json!({"Mountain":26,"Monastery Swiftspear":34});
    request["rulesets"][1]["rules"] = json!([
        rule("rival-keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("rival-swiftspear", "priority", 150, main.clone(), json!({"type":"choose","card":"Monastery Swiftspear","zone":"hand","pick":"first"})),
        rule("rival-mountain", "priority", 100, main, json!({"type":"choose","card":"Mountain","zone":"hand","pick":"first"})),
        rule("rival-no-attack", "attackers", 100, json!({}), json!({"type":"done"})),
    ]);
    let result = simulate(request);
    let decisions = result["decisions"].as_array().unwrap();
    let first = decisions.iter().find(|row| row["seat"] == 0 && row["step"] == "PRECOMBAT_MAIN").unwrap();
    assert!(first["observation"]["opponent_hand_count"].as_u64().unwrap() > 0);
    assert_ne!(first["rule_id"], "empty-hand");
    assert!(decisions.iter().any(|row| row["rule_id"] == "empty-hand"
        && row["observation"]["opponent_hand_count"] == 0));
}

#[test]
fn general_removal_matches_a_visible_hasty_threat_and_its_legal_target() {
    let threat = json!({"controller":"opponent","type":"Creature","power_at_least":2,
                        "toughness_at_most":2,"keywords_all":["haste"]});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("remove", "priority", 200, json!({"stack_empty":true,"battlefield_count":{"filter":threat,"at_least":1}}),
             json!({"type":"choose","card":"Fatal Push","zone":"hand","pick":"first"})),
        rule("target-threat", "target", 200, json!({"source_card":"Fatal Push"}),
             json!({"type":"choose","battlefield":threat,"pick":"first"})),
    ]);
    request["turn_cap"] = json!(9);
    request["first"] = json!(1);
    request["decks"][0]["main"] = json!({"Swamp":34,"Fatal Push":26});
    request["rulesets"][0]["rules"].as_array_mut().unwrap().extend([
        rule("land", "priority", 300, json!({"your_turn":true,"step":"PRECOMBAT_MAIN"}), json!({"type":"choose","card":"Swamp","zone":"hand","pick":"first"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["decks"][1]["main"] = json!({"Mountain":30,"Soul-Scar Mage":15,"Emberheart Challenger":15});
    for (name, should_match) in [("Emberheart Challenger", true), ("Soul-Scar Mage", false)] {
        request["rulesets"][1]["rules"] = json!([
            rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
            rule("land", "priority", 300, json!({"your_turn":true,"step":"PRECOMBAT_MAIN"}), json!({"type":"choose","card":"Mountain","zone":"hand","pick":"first"})),
            rule("mage", "priority", 200, json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true}), json!({"type":"choose","card":"Soul-Scar Mage","zone":"hand","pick":"first"})),
            rule("threat", "priority", 210, json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true}), json!({"type":"choose","card":name,"zone":"hand","pick":"first"})),
            rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
        ]);
        let result = simulate(request.clone());
        let decisions = result["decisions"].as_array().unwrap();
        assert!(decisions.iter().any(|row| row["chosen"]["card"] == name));
        assert_eq!(decisions.iter().any(|row| row["rule_id"] == "remove"), should_match);
        if should_match {
            let target = decisions.iter().find(|row| row["rule_id"] == "target-threat").expect("multiple legal targets were offered");
            assert_eq!(target["observation"]["opponent_archetype"], serde_json::Value::Null);
            assert_eq!(target["chosen"]["card"], name);
            assert!(decisions.iter().any(|row| row["seat"] == 0 && row["observation"]["graveyard"].as_array().unwrap().iter()
                .any(|card| card["card"] == name && card["controller"] == "opponent")));
        }
    }
}

#[test]
fn rulesets_match_prowess_on_a_visible_threat_and_its_offered_target() {
    let threat = json!({"controller":"opponent","type":"Creature","keywords_all":["prowess"]});
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("swamp", "priority", 300, main.clone(), json!({"type":"choose","card":"Swamp","zone":"hand","pick":"first"})),
        rule("remove", "priority", 200, json!({"stack_empty":true,"battlefield_count":{"filter":threat,"at_least":1}}),
             json!({"type":"choose","card":"Fatal Push","zone":"hand","pick":"first"})),
        rule("target-prowess", "target", 200, json!({"source_card":"Fatal Push"}),
             json!({"type":"choose","battlefield":threat,"pick":"first"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["first"] = json!(1);
    request["turn_cap"] = json!(9);
    request["decks"][0]["main"] = json!({"Swamp":34,"Fatal Push":26});
    request["decks"][1]["main"] = json!({"Mountain":30,"Fanatical Firebrand":15,"Soul-Scar Mage":15});
    request["rulesets"][1]["rules"] = json!([
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("land", "priority", 300, main.clone(), json!({"type":"choose","card":"Mountain","zone":"hand","pick":"first"})),
        rule("mage", "priority", 210, json!({"all":[main.clone(),{"battlefield_count":{
            "filter":{"card":"Fanatical Firebrand","controller":"self"},"at_least":1
        }}]}), json!({"type":"choose","card":"Soul-Scar Mage","zone":"hand","pick":"first"})),
        rule("firebrand", "priority", 200, main, json!({"type":"choose","card":"Fanatical Firebrand","zone":"hand","pick":"first"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    let result = simulate(request);
    let decisions = result["decisions"].as_array().unwrap();
    let mut before_mage = decisions.iter().take_while(|decision| decision["rule_id"] != "mage");
    assert!(before_mage.clone().any(|decision| decision["rule_id"] == "firebrand"));
    assert!(!before_mage.any(|decision| decision["rule_id"] == "remove"));

    let target = decisions.iter().find(|row| row["rule_id"] == "target-prowess")
        .expect("the visible Mage should trigger removal and be recognized among its legal targets");
    assert_eq!(target["observation"]["opponent_archetype"], serde_json::Value::Null);
    assert_eq!(target["chosen"]["card"], "Soul-Scar Mage");
    assert_eq!(target["chosen"]["battlefield"]["keywords"], json!(["prowess"]));
    assert!(target["options"].as_array().unwrap().iter().any(|option| option["card"] == "Fanatical Firebrand"));
    assert!(decisions.iter().any(|row| row["seat"] == 0 && row["observation"]["graveyard"].as_array().unwrap().iter()
        .any(|card| card["card"] == "Soul-Scar Mage" && card["controller"] == "opponent")));
}

#[test]
fn prowess_observation_uses_effective_abilities_and_respects_hidden_cards() {
    use playmat_engine::card::FaceDown;
    use playmat_engine::state::Grant;
    use std::sync::Arc;

    let db = playmat_engine::cards();
    let deck = Deck { name: "Fixture".to_owned(), cards: vec!["Mountain".to_owned(); 60] };
    let mut game = new_duel(&db, [&deck, &deck], 21, 0).unwrap();
    let mage = db.get("Soul-Scar Mage").unwrap();
    let visible = game.create_obj(mage.clone(), 1, Zone::Battlefield);
    let hidden = game.create_obj(mage.clone(), 1, Zone::Hand);
    let anonymous = game.create_obj(Arc::new(mage.face_down(FaceDown::Manifest)), 1, Zone::Battlefield);
    game.obj_mut(anonymous).face_down = true;
    game.obj_mut(anonymous).face_up = Some(mage.clone());
    let prowess = mage.abilities.iter().find(|ability| ability.triggered().is_some()).unwrap().clone();
    let option = |game: &Game, id| OptionView::new(game, 0, "target", 0, Answer::Obj(id), None);
    let visible_keywords = |game: &Game, id| option(game, id).battlefield.unwrap().keywords;

    assert_eq!(visible_keywords(&game, visible), ["prowess"]);
    assert!(option(&game, hidden).card.is_none());
    assert!(option(&game, hidden).battlefield.is_none());
    assert!(option(&game, anonymous).card.is_none());
    assert!(visible_keywords(&game, anonymous).is_empty());

    game.lost_until_eot.push((visible, game.obj(visible).zcc, prowess.clone(), game.turn));
    assert!(visible_keywords(&game, visible).is_empty());
    Arc::make_mut(&mut game.grants).push(Grant {
        target: anonymous,
        zcc: 0,
        ability: prowess,
        until_end_of_turn: true,
        until_turn_of: None,
    });
    assert!(option(&game, anonymous).card.is_none());
    assert_eq!(visible_keywords(&game, anonymous), ["prowess"]);
}

#[test]
fn keeps_best_matching_rule_when_an_earlier_answer_is_unavailable() {
    let request = game_request(vec![
        rule(
            "impossible",
            "priority",
            400,
            json!({}),
            json!({"type":"choose", "card":"Lightning Strike"}),
        ),
        rule(
            "pass",
            "priority",
            200,
            json!({"your_turn": false}),
            json!({"type":"pass"}),
        ),
        rule(
            "land",
            "priority",
            100,
            json!({"step":"PRECOMBAT_MAIN"}),
            json!({"type":"choose", "card":"Mountain", "pick":"first"}),
        ),
        rule(
            "tied",
            "priority",
            100,
            json!({"step":"PRECOMBAT_MAIN"}),
            json!({"type":"pass"}),
        ),
    ]);
    let outcome = simulate(request);
    let records = outcome["decisions"].as_array().unwrap();
    let decision = records.iter().find(|row| row["rule_id"] == "land").unwrap();
    assert_eq!(decision["chosen"]["card"], "Mountain");
    assert_eq!(decision["fallback"], false);
    assert_eq!(outcome["status"], "turn_limit");
    assert!(outcome["seen"][1]
        .as_array()
        .unwrap()
        .contains(&json!("Mountain")));
    assert!(!records.iter().any(|row| row["rule_id"] == "impossible"));
}

#[test]
fn records_seven_drawn_and_six_kept_after_one_mulligan() {
    let result = simulate(game_request(vec![
        rule(
            "mulligan",
            "mulligan",
            100,
            json!({"mulligans_at_most":0}),
            json!({"type":"mulligan"}),
        ),
        rule(
            "keep",
            "mulligan",
            100,
            json!({"mulligans_at_least":1}),
            json!({"type":"keep"}),
        ),
    ]));
    let hands = &result["hands"][0];
    assert_eq!(hands["initial_7"].as_array().unwrap().len(), 7);
    assert_eq!(hands["mulligan_draws"].as_array().unwrap().len(), 1);
    assert_eq!(hands["mulligan_draws"][0].as_array().unwrap().len(), 7);
    assert_eq!(hands["kept_pre_bottom"], hands["mulligan_draws"][0]);
    assert_eq!(hands["kept_post_bottom"].as_array().unwrap().len(), 6);
}

#[test]
fn pregame_view_does_not_disclose_rival_deck_or_archetype() {
    let mut original = game_request(vec![
        rule(
            "open",
            "mulligan",
            300,
            json!({"opponent_is_archetype":"azorius-control"}),
            json!({"type":"mulligan"}),
        ),
        rule(
            "default",
            "mulligan",
            100,
            json!({}),
            json!({"type":"keep"}),
        ),
    ]);
    let mut alternate = original.clone();
    alternate["decks"][1]["main"] = json!({"Forest":60});
    alternate["archetypes"][1] = json!("green");
    let left = simulate(original.clone());
    let right = simulate(alternate);
    assert_eq!(left["decisions"][0], right["decisions"][0]);
    assert_eq!(left["decisions"][0]["rule_id"], "default");
    original["open_archetypes"] = json!(true);
    assert_eq!(simulate(original)["decisions"][0]["rule_id"], "open");
}

#[test]
fn only_a_legal_declared_yorion_is_revealed_before_the_opening_decision() {
    let mut request = game_request(vec![]);
    request["native_replay"] = json!(true);
    request["decks"][1]["sideboard"] = json!({"Yorion, Sky Nomad":1});
    request["decks"][1]["companion"] = json!("Yorion, Sky Nomad");
    let bad = play(&playmat_engine::cards(), serde_json::from_value(request.clone()).unwrap(), None);
    assert!(matches!(bad, Err(error) if error.contains("80")));

    request["decks"][1]["main"] = json!({"Island":80});
    let result = simulate(request);
    assert!(result["native_replay"]["frames"][0]["views"][0]["companion"].to_string().contains("Yorion, Sky Nomad"));
    let first_mulligan = result["decisions"].as_array().unwrap().iter()
        .find(|row| row["decision"] == "mulligan" && row["seat"] == 0).unwrap();
    assert_eq!(first_mulligan["observation"]["revealed_opponent"], json!(["Yorion, Sky Nomad"]));
}

#[test]
fn rejects_unknown_predicates_and_unverified_sideboards() {
    let input = game_request(vec![rule(
        "typo",
        "mulligan",
        100,
        json!({"hand_hass":"Mountain"}),
        json!({"type":"keep"}),
    )]);
    assert!(serde_json::from_value::<GameRequest>(input).is_err());
    let mut input = game_request(vec![]);
    input["decks"][0]["sideboard"] = json!({"No Card With This Name":1});
    let response = play(
        &playmat_engine::cards(),
        serde_json::from_value(input).unwrap(),
        None,
    );
    assert!(matches!(response, Err(ref error) if error.contains("Rust verified")));
}

#[test]
fn blind_profiles_need_positive_public_evidence() {
    let mut input = game_request(vec![rule(
        "use-profile",
        "mulligan",
        100,
        json!({"opponent_is_archetype":"azorius-control"}),
        json!({"type":"keep"}),
    )]);
    input["rulesets"][0]["profiles"] = json!([
        {"id":"empty", "when":{}},
        {"id":"my-hand", "when":{"hand_has":"Mountain"}},
        {"id":"absence", "when":{"not":{"opponent_has_played":{"card":"Lightning Strike"}}}},
        {"id":"azorius-control", "when":{"opponent_has_played":{"card":"Island"}}}
    ]);
    let first = simulate(input.clone());
    assert_eq!(
        first["decisions"][0]["observation"]["opponent_archetype"],
        serde_json::Value::Null
    );
    assert_eq!(first["profiles"][0]["archetype"], "azorius-control");
    input["prior_seen"][0] = json!(["Island"]);
    let next = simulate(input);
    assert_eq!(next["decisions"][0]["rule_id"], "use-profile");
}

#[test]
fn replays_the_same_prefix_and_changes_only_the_requested_prompt() {
    let mut request = game_request(Vec::new());
    let baseline = simulate(request.clone());
    let options = baseline["decisions"].as_array().unwrap();
    let index = options
        .iter()
        .position(|row| {
            row["seat"] == 0 && row["decision"] == "priority" && row["chosen"]["card"] == "Mountain"
        })
        .unwrap();
    let anchor = options[index]["id"].clone();
    request["override"] = json!({"decision_id":anchor,"then":{"type":"pass"}});
    let branch = simulate(request.clone());
    assert_eq!(branch["override_applied"], true);
    let branch_rows = branch["decisions"].as_array().unwrap();
    assert_eq!(&options[..index], &branch_rows[..index]);
    assert_eq!(
        branch_rows[index]["observation"],
        options[index]["observation"]
    );
    assert_eq!(branch_rows[index]["chosen"]["type"], "pass");
    request["override"]["then"] = json!({"type":"choose","card":"Island"});
    let illegal = simulate(request);
    assert_eq!(illegal["status"], "error");
    assert_eq!(illegal["override_applied"], false);
}

#[test]
fn revolt_uses_only_permanents_controlled_by_the_acting_seat_this_turn() {
    let land = "Evolving Wilds";
    let rules = vec![
        rule("keep", "mulligan", 100, json!({"revolt":false}), json!({"type":"keep"})),
        rule(
            "play-fetch",
            "priority",
            200,
            json!({"your_turn":true,"step":"PRECOMBAT_MAIN","revolt":false}),
            json!({"type":"choose","card":land,"zone":"hand","pick":"first"}),
        ),
        rule(
            "sacrifice-fetch",
            "priority",
            190,
            json!({"your_turn":true,"step":"PRECOMBAT_MAIN","revolt":false}),
            json!({"type":"choose","card":land,"zone":"battlefield","pick":"first"}),
        ),
        rule("revolt-active", "priority", 100, json!({"revolt":true}), json!({"type":"pass"})),
        rule("revolt-inactive", "priority", 100, json!({"revolt":false}), json!({"type":"pass"})),
    ];
    let mut request = game_request(rules.clone());
    request["decks"][0]["main"] = json!({"Evolving Wilds":30,"Swamp":30});
    request["decks"][1]["main"] = request["decks"][0]["main"].clone();
    request["rulesets"][1]["rules"] = json!(rules);

    let result = simulate(request);
    assert_eq!(result["status"], "turn_limit");
    let decisions = result["decisions"].as_array().unwrap();
    for (turn, controller) in [(1, 0), (2, 1)] {
        let sacrificed = decisions.iter().position(|d| {
            d["turn"] == turn && d["seat"] == controller && d["rule_id"] == "sacrifice-fetch"
        }).expect("the active bot can legally sacrifice its own fetch land");
        assert_eq!(decisions[sacrificed]["observation"]["revolt"], false);

        for (seat, revolt, rule_id) in [
            (controller, true, "revolt-active"),
            (1 - controller, false, "revolt-inactive"),
        ] {
            assert!(decisions[sacrificed + 1..].iter().any(|d| {
                d["turn"] == turn && d["seat"] == seat && d["rule_id"] == rule_id
                    && d["observation"]["revolt"] == revolt
            }), "only the departing permanent's controller has revolt");
        }

        assert!(decisions.iter().any(|d| {
            d["turn"] == turn + 1 && d["seat"] == controller && d["rule_id"] == "revolt-inactive"
                && d["observation"]["revolt"] == false
        }), "the controller's revolt resets at the start of the next turn");
    }
}

#[test]
fn fatal_push_destroys_a_three_mana_creature_only_with_revolt() {
    let fetch = "Evolving Wilds";
    let push = "Fatal Push";
    let creature = "Screaming Nemesis";
    let other_creature = "Monastery Swiftspear";
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}));
    let pass = rule("pass", "priority", 0, json!({}), json!({"type":"pass"}));
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN"});
    let battlefield_has = |card: &str, controller: &str| {
        json!({"battlefield_count":{"filter":{"card":card,"controller":controller},"at_least":1}})
    };
    let ready = json!({"all":[main,{"stack_empty":true},
        battlefield_has(creature, "opponent"),
        battlefield_has(other_creature, "opponent"),
        {"any":[battlefield_has(fetch, "self"), {"revolt":true}]}
    ]});
    let mut request = game_request(vec![
        keep.clone(),
        rule(
            "play-fetch", "priority", 300,
            json!({"all":[main,{"battlefield_count":{"filter":{"card":fetch,"controller":"self"},"at_most":0}}]}),
            json!({"type":"choose","card":fetch,"zone":"hand","pick":"first"}),
        ),
        rule(
            "play-swamp", "priority", 200, main.clone(),
            json!({"type":"choose","card":"Swamp","zone":"hand","pick":"first"}),
        ),
        rule(
            "cast-push", "priority", 100, ready.clone(),
            json!({"type":"choose","card":push,"zone":"hand","pick":"first"}),
        ),
        rule(
            "target-nemesis", "target", 100, json!({"source_card":push}),
            json!({"type":"choose","card":creature,"controller":"opponent","pick":"first"}),
        ),
        pass.clone(),
    ]);
    request["decks"][0]["main"] = json!({"Swamp":30,"Evolving Wilds":10,"Fatal Push":20});
    request["decks"][1]["main"] = json!({"Mountain":30,"Screaming Nemesis":15,"Monastery Swiftspear":15});
    request["rulesets"][1]["rules"] = json!([
        keep,
        rule(
            "play-mountain", "priority", 200, main.clone(),
            json!({"type":"choose","card":"Mountain","zone":"hand","pick":"first"}),
        ),
        rule(
            "cast-nemesis", "priority", 100,
            json!({"all":[main,{"battlefield_count":{"filter":{"card":creature,"controller":"self"},"at_most":0}}]}),
            json!({"type":"choose","card":creature,"zone":"hand","pick":"first"}),
        ),
        rule(
            "cast-swiftspear", "priority", 90,
            json!({"all":[main,{"battlefield_count":{"filter":{"card":other_creature,"controller":"self"},"at_most":0}}]}),
            json!({"type":"choose","card":other_creature,"zone":"hand","pick":"first"}),
        ),
        pass,
    ]);
    request["first"] = json!(1);
    request["turn_cap"] = json!(12);

    let mut with_revolt = request.clone();
    with_revolt["rulesets"][0]["rules"].as_array_mut().unwrap().push(rule(
        "sacrifice-fetch", "priority", 150, ready,
        json!({"type":"choose","card":fetch,"zone":"battlefield","pick":"first"}),
    ));

    for (revolt, request) in [(false, request), (true, with_revolt)] {
        let result = simulate(request);
        assert_eq!(result["status"], "turn_limit");
        let decisions = result["decisions"].as_array().unwrap();
        let target_index = decisions.iter().position(|d| d["rule_id"] == "target-nemesis")
            .expect("Fatal Push can legally target the same creature before or after revolt");
        let target = &decisions[target_index];
        assert_eq!(target["seat"], 0);
        assert_eq!(target["chosen"]["card"], creature);
        assert_eq!(target["observation"]["revolt"], revolt);
        assert!(target["observation"]["battlefield"].as_array().unwrap().iter().any(|card| {
            card["card"] == creature && card["controller"] == "opponent" && card["mana_value"] == 3
        }));

        let resolved = decisions[target_index + 1..].iter().find(|d| {
            d["seat"] == 0 && d["turn"] == target["turn"] && d["step"] == target["step"]
                && d["decision"] == "priority" && d["observation"]["stack"].as_array().is_some_and(Vec::is_empty)
        }).expect("the active bot sees the result of Fatal Push in the same main phase");
        let contains_creature = |zone: &str| resolved["observation"][zone].as_array().unwrap()
            .iter().any(|card| card["card"] == creature && card["controller"] == "opponent");
        assert_eq!(contains_creature("battlefield"), !revolt);
        assert_eq!(contains_creature("graveyard"), revolt);
    }
}

#[test]
fn fire_magic_uses_fira_against_two_creatures_only_when_the_full_cost_is_payable() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let count = |controller: &str, card: &str, bound: &str, amount: u8| {
        json!({"battlefield_count":{"filter":{"controller":controller,"card":card},(bound):amount}})
    };
    let play = |card: &str| json!({"type":"choose","card":card,"zone":"hand","pick":"first"});
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}));
    let pass = rule("pass", "priority", 1, json!({}), json!({"type":"pass"}));
    let creature = "Soul-Scar Mage";
    for lands in [1, 2, 3] {
        let mut request = game_request(vec![
            keep.clone(),
            rule("land", "priority", 200, json!({"all":[main,count("self","Mountain","at_most",lands-1)]}), play("Mountain")),
            rule("cast", "priority", 100, json!({"all":[main,count("self","Mountain","at_least",lands),count("opponent",creature,"at_least",2)]}), play("Fire Magic")),
            rule("fira", "mode", 100,
                json!({"source_card":"Fire Magic","has_option":{"mode":{"additional_mana_cost":"{2}","mana_affordable":true}}}),
                json!({"type":"choose","mode":{"additional_mana_cost":"{2}","mana_affordable":true}})),
            pass.clone(),
        ]);
        request["first"] = json!(1);
        request["turn_cap"] = json!(8);
        request["decks"][0]["main"] = json!({"Mountain":30,"Fire Magic":30});
        request["decks"][1]["main"] = json!({"Mountain":30,(creature):30});
        request["rulesets"][1]["rules"] = json!([
            keep.clone(),
            rule("land", "priority", 200, main.clone(), play("Mountain")),
            rule("develop", "priority", 100,
                json!({"all":[main,count("self",creature,"at_most",1)]}), play(creature)),
            rule("hold", "attackers", 100, json!({}), json!({"type":"done"})),
            pass.clone(),
        ]);
        let result = simulate(request);
        let decisions = result["decisions"].as_array().unwrap();
        let index = decisions.iter().position(|d| {
            d["seat"] == 0 && d["decision"] == "mode" && d["observation"]["source_card"] == "Fire Magic"
        }).expect("Fire Magic offers modes with the same two threats");
        let prompt = &decisions[index];
        let options = prompt["options"].as_array().unwrap();
        assert_eq!(options.len(), 3, "affordability does not change the engine's choices");
        for (index, cost) in ["{0}", "{2}", "{5}"].iter().enumerate() {
            let mode = &options[index]["mode"];
            assert_eq!(mode["additional_mana_cost"], *cost);
            assert_eq!(mode["mana_affordable"], [true, lands == 3, false][index]);
            assert!(mode["text"].as_str().unwrap().contains(&format!("{} damage", index+1)));
        }
        assert_eq!(prompt["chosen"]["index"], if lands == 3 { 1 } else { 0 });
        assert_eq!(prompt["fallback"], lands < 3);
        let resolved = decisions[index+1..].iter().find(|d| {
            d["seat"] == 0 && d["turn"] == prompt["turn"] && d["decision"] == "priority"
                && d["observation"]["stack"].as_array().is_some_and(Vec::is_empty)
        }).expect("the chosen mode is paid and resolves");
        let in_zone = |zone: &str| resolved["observation"][zone].as_array().unwrap()
            .iter().filter(|c| c["card"] == creature && c["controller"] == "opponent").count();
        assert_eq!(in_zone("battlefield"), if lands == 3 { 0 } else { 2 });
        assert_eq!(in_zone("graveyard"), if lands == 3 { 2 } else { 0 });
    }
}

#[test]
fn records_failed_spell_mana_separately_from_priority_and_preserves_rollback() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let choose = |card: &str| json!({"type":"choose","card":card,"zone":"hand","pick":"first"});
    let db = playmat_engine::cards();
    for (mode_cost, outcome) in [("{2}", "canceled"), ("{0}", "paid")] {
        let mut request = game_request(vec![
            rule("keep", "mulligan", 200, json!({}), json!({"type":"keep"})),
            rule("land", "priority", 200, json!({"all":[main,{"battlefield_count":{"filter":{"controller":"self","card":"Mountain"},"at_most":0}}]}), choose("Mountain")),
            rule("cast", "priority", 100, main.clone(), choose("Fire Magic")),
            rule("choose-mode", "mode", 100, json!({"source_card":"Fire Magic"}),
                json!({"type":"choose","mode":{"additional_mana_cost":mode_cost}})),
            rule("pass", "priority", 1, json!({}), json!({"type":"pass"})),
        ]);
        request["turn_cap"] = json!(3);
        request["decks"][0]["main"] = json!({"Mountain":30,"Fire Magic":30});
        request["decks"][1]["main"] = json!({"Island":60});
        let inline = simulate(request.clone());
        let decisions = inline["decisions"].as_array().unwrap();
        let payments = inline["spell_mana_payments"].as_array().expect("the engine records payment outcomes");
        let payment = &payments[0];
        assert_eq!(payment["id"], 1);
        assert_eq!(payment["seat"], 0);
        assert_eq!(payment["card"], "Fire Magic");
        assert_eq!(payment["status"], outcome);
        assert_eq!(payment["mana_cost"], if outcome == "paid" { "{R}" } else { "{2}{R}" });
        let decision = |field: &str| {
            let id = payment[field].as_u64().expect("exact linked prompt");
            decisions.iter().find(|d| d["id"] == id).unwrap()
        };
        let priority = decision("priority_decision_id");
        assert_eq!(priority["rule_id"], "cast");
        assert_eq!(priority["chosen"]["card"], "Fire Magic");
        let mana = decision("last_mana_decision_id");
        assert_eq!(mana["decision"], "mana");
        assert_eq!(mana["observation"]["source_card"], "Fire Magic");
        if outcome == "canceled" {
            let after = decisions.iter().find(|d| d["id"].as_u64() > mana["id"].as_u64()
                && d["decision"] == "priority" && d["seat"] == 0).expect("priority after failed payment");
            assert_eq!(after["turn"], priority["turn"]);
            for field in ["own_hand", "battlefield", "stack", "own_mana_pool"] {
                assert_eq!(after["observation"][field], priority["observation"][field], "rolled back {field}");
            }
        }
        let mut untraced_request = request.clone();
        untraced_request["trace"] = json!(false);
        let untraced = simulate(untraced_request);
        assert!(untraced.get("spell_mana_payments").is_none());
        assert_eq!(untraced["status"], inline["status"]);
        assert_eq!(untraced["decision_count"], inline["decision_count"]);
        request["native_replay_stream"] = json!(true);
        request["native_replay_live"] = json!(true);
        let mut output = Vec::new();
        let response = serde_json::to_value(handle(&db, &request.to_string(), &mut output).unwrap()).unwrap();
        let streamed = std::str::from_utf8(&output).unwrap().lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap()
                .as_object_mut()?.remove("native_spell_mana_payment")).collect::<Vec<_>>();
        assert_eq!(&streamed, payments);
        assert_eq!(response["decision_count"], inline["decision_count"]);
        assert_eq!(response["status"], inline["status"]);
    }
}

#[test]
fn real_burn_target_displays_its_own_spell_and_selects_the_opponent() {
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule(
            "burn",
            "priority",
            100,
            json!({"stack_empty":true}),
            json!({"type":"choose","card":"Play with Fire"}),
        ),
        rule(
            "face",
            "target",
            100,
            json!({"source_card":"Play with Fire"}),
            json!({"type":"choose","player":"opponent"}),
        ),
    ]);
    request["decks"][0]["main"] = json!({"Mountain":30, "Play with Fire":30});
    let result = simulate(request);
    let decisions = result["decisions"].as_array().unwrap();
    let targeted = decisions
        .iter()
        .find(|row| row["rule_id"] == "face")
        .unwrap();
    assert_eq!(targeted["chosen"]["player"], "opponent");
    assert_eq!(targeted["observation"]["source_card"], "Play with Fire");
    assert!(decisions
        .iter()
        .any(|row| row["seat"] == 1 && row["observation"]["own_life"] == 18));
}

#[test]
fn ruleset_bots_crew_after_greasefang_resolves_before_declaring_attackers() {
    let fang = "Greasefang, Okiba Boss";
    let parhelion = "Parhelion II";
    let land = "Caves of Koilos";
    let spare = "Savannah Lions";
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}));
    let mut request = game_request(vec![keep.clone()]);
    request["seed"] = json!(46);
    request["first"] = json!(1);
    request["turn_cap"] = json!(9);
    request["decks"][0]["main"] = json!({"Island":60});
    // Oversample fixture components so the real engine can draw and execute the combo quickly.
    request["decks"][1]["main"] = json!({
        (land):26, (fang):8, (parhelion):8, "Thoughtseize":8, (spare):10,
    });
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN"});
    request["rulesets"][1]["rules"] = json!([
        keep,
        rule("land", "priority", 200, main.clone(), json!({"type":"choose","card":land,"zone":"hand","pick":"first"})),
        rule("seize", "priority", 190,
             json!({"all":[main.clone(),{"hand_has":parhelion}]}),
             json!({"type":"choose","card":"Thoughtseize","zone":"hand","pick":"first"})),
        rule("myself", "target", 100, json!({"source_card":"Thoughtseize"}), json!({"type":"choose","player":"self"})),
        rule("discard", "cards", 100, json!({"source_card":"Thoughtseize"}),
             json!({"type":"choose","card":parhelion,"controller":"self","pick":"first"})),
        rule("fang", "priority", 195,
             json!({"all":[main.clone(),{"graveyard_count":{"filter":{"controller":"self","card":parhelion},"at_least":1}}]}),
             json!({"type":"choose","card":fang,"zone":"hand","pick":"first"})),
        rule("cast-spare", "priority", 180, main,
             json!({"type":"choose","card":spare,"zone":"hand","pick":"first"})),
        rule("return", "target", 100, json!({"source_card":fang}), json!({"type":"choose","card":parhelion,"pick":"first"})),
        rule("crew", "priority", 100,
             json!({"your_turn":true,"step":"BEGIN_COMBAT","stack_empty":true,
                    "not":{"battlefield_count":{"filter":{"controller":"self","card":parhelion,"type":"Creature"},"at_least":1}}}),
             json!({"type":"choose","card":parhelion,"zone":"battlefield","controller":"self","pick":"first"})),
        rule("crew-with-fang", "cards", 100, json!({"source_card":parhelion}),
             json!({"type":"choose","card":fang,"zone":"battlefield","pick":"first"})),
        rule("attack", "attackers", 100, json!({}),
             json!({"type":"choose","card":parhelion,"zone":"battlefield","controller":"self","pick":"first"})),
        rule("finish-attack", "attackers", 90,
             json!({"battlefield_count":{"filter":{"controller":"self","card":parhelion,"attacking":true},"at_least":1}}),
             json!({"type":"done"})),
    ]);

    let result = simulate(request.clone());
    let decisions = result["decisions"].as_array().unwrap();
    let return_index = decisions.iter().position(|d| d["rule_id"] == "return")
        .expect("Greasefang offers Parhelion in the graveyard as a reanimation target");
    let crew_offset = decisions[return_index + 1..].iter().position(|d| d["rule_id"] == "crew")
        .expect("the active bot can crew after the trigger resolves while still in beginning of combat");
    let crew_index = return_index + 1 + crew_offset;
    let crew = &decisions[crew_index];
    assert_eq!(crew["turn"], decisions[return_index]["turn"]);
    assert_eq!(crew["seat"], 1);
    assert_eq!(crew["chosen"]["card"], parhelion);
    assert_eq!(crew["step"], "BEGIN_COMBAT");
    let attack_offset = decisions[crew_index + 1..].iter().position(|d| d["rule_id"] == "attack")
        .expect("the crewed Parhelion is a legal attacker that turn");
    let attack_index = crew_index + 1 + attack_offset;
    let attack = &decisions[attack_index];
    assert_eq!(attack["turn"], crew["turn"]);
    assert_eq!(attack["step"], "DECLARE_ATTACKERS");
    assert_eq!(attack["chosen"]["card"], parhelion);
    let payment: Vec<_> = decisions[crew_index + 1..attack_index].iter().filter(|row| {
        row["decision"] == "cards" && row["observation"]["source_card"] == parhelion
    }).collect();
    assert_eq!(payment[0]["rule_id"], "crew-with-fang");
    assert_eq!(payment[0]["chosen"]["card"], fang);
    assert!(payment.len() >= 2 && payment[1..].iter().all(|row| {
        row["chosen"]["type"] == "decline" && row["guarded"] == false
            && row["options"].as_array().unwrap().iter().any(|option| option["card"] == spare)
    }), "confirming the satisfied payment must not force an extra creature: {:?}",
        payment.iter().map(|row| (&row["chosen"], &row["guarded"])).collect::<Vec<_>>());
    assert!(attack["observation"]["battlefield"].as_array().unwrap().iter().any(|card| {
        card["card"] == spare && card["tapped"] == false
    }), "the extra creature stays untapped after payment");
    assert!(decisions[crew_index + 1..attack_index].iter().any(|d| {
        d["seat"] == 0 && d["step"] == "BEGIN_COMBAT" && d["decision"] == "priority"
            && d["observation"]["stack"].as_array().is_some_and(Vec::is_empty)
    }), "the other bot has a legal pre-attacker priority window too");
    let life_before_attack = attack["observation"]["opponent_life"].as_i64().unwrap();
    assert!(decisions[attack_index + 1..].iter().any(|d| {
        d["seat"] == 0 && d["turn"] == attack["turn"]
            && d["observation"]["own_life"].as_i64() == Some(life_before_attack - 13)
    }), "the attack deals five vehicle damage plus eight Angel damage");

    request["rulesets"][1]["rules"].as_array_mut().unwrap().push(rule(
        "crew-with-spare", "cards", 90, json!({"source_card":parhelion}),
        json!({"type":"choose","card":spare,"zone":"battlefield","pick":"first"}),
    ));
    let explicit = simulate(request);
    let decisions = explicit["decisions"].as_array().unwrap();
    assert!(decisions.iter().any(|row| row["rule_id"] == "crew-with-spare" && row["chosen"]["card"] == spare));
    let attack = decisions.iter().find(|row| row["rule_id"] == "attack").unwrap();
    assert!(attack["observation"]["battlefield"].as_array().unwrap().iter().any(|card| {
        card["card"] == spare && card["tapped"] == true
    }), "an explicit ruleset choice may still tap the extra creature");
}

fn resource_fixture_rules(lands: &[&str]) -> Vec<serde_json::Value> {
    let mut rules = vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("pass", "priority", 0, json!({}), json!({"type":"pass"})),
        rule("do-not-attack", "attackers", 100, json!({}), json!({"type":"done"})),
    ];
    for (index, land) in lands.iter().enumerate() {
        rules.push(rule(&format!("land-{index}"), "priority", 300 - index as i32,
            json!({"your_turn":true,"step":"PRECOMBAT_MAIN"}),
            json!({"type":"choose","card":land,"zone":"hand","pick":"first"})));
    }
    rules
}

fn resource_cast(card: &str, priority: i32, when: serde_json::Value) -> serde_json::Value {
    rule(card, "priority", priority, json!({"all":[
        {"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true}, when,
    ]}), json!({"type":"choose","card":card,"zone":"hand","pick":"first"}))
}

#[test]
fn fallback_pays_emptiness_evoke_using_either_color_for_both_hybrid_symbols() {
    for land in ["Plains", "Swamp"] {
        let mut white = resource_fixture_rules(&[land]);
        white.push(resource_cast("Emptiness", 200, json!({"battlefield_count":{
            "filter":{"card":land,"controller":"self","tapped":false},"at_least":2
        }})));
        let mut request = game_request(white);
        request["seed"] = json!(0);
        request["turn_cap"] = json!(5);
        request["decks"][0]["main"] = json!({(land):6, "Emptiness":3});
        let result = simulate(request);
        let payments = result["spell_mana_payments"].as_array().unwrap();
        let evoke = payments.iter().find(|p| p["seat"] == 0 && p["card"] == "Emptiness")
            .expect("the bot announces Emptiness with Evoke");
        assert_eq!(evoke["mana_cost"], "{W/B}{W/B}");
        assert_eq!(evoke["status"], "paid", "{land} pays either symbol");
        let decisions = result["decisions"].as_array().unwrap();
        let first_mana = decisions.iter().position(|d| d["decision"] == "mana"
            && d["observation"]["source_card"] == "Emptiness").unwrap();
        for (index, remaining) in ["{W/B}{W/B}", "{W/B}"].into_iter().enumerate() {
            let prompt = &decisions[first_mana + index];
            assert_eq!(prompt["observation"]["remaining_mana_cost"], remaining);
            assert_eq!(prompt["chosen"]["card"], land);
            assert_eq!(prompt["fallback"], true);
        }
    }
}

#[test]
fn burst_kicker_default_declines_a_proven_unpayable_targeted_cast_but_keeps_payable_kicker() {
    for (mana_sources, expected) in [(1, false), (5, true)] {
        let mut red = resource_fixture_rules(&["Mountain"]);
        red.push(resource_cast("Burst Lightning", 200, json!({"battlefield_count":{
            "filter":{"type":"land","controller":"self","tapped":false},"at_least":mana_sources
        }})));
        let mut request = game_request(red);
        request["seed"] = json!(0);
        request["turn_cap"] = json!(12);
        request["decks"][0]["main"] = json!({"Mountain":10,"Burst Lightning":5});
        let result = simulate(request);
        let trace = result["decisions"].as_array().unwrap();
        let kicker = trace.iter().position(|d| d["decision"] == "yes_no"
            && d["observation"]["source_card"] == "Burst Lightning")
            .unwrap_or_else(|| panic!("the optional kicker remains offered with {mana_sources} lands"));
        assert_eq!(trace[kicker]["chosen"]["value"], expected);
        let accept = trace[kicker]["options"].as_array().unwrap().iter().find(|o| o["value"] == true).unwrap();
        if !expected {
            assert_eq!(accept["mana_affordable"], false);
        }
        let payment = trace[kicker + 1..].iter().find(|d| d["decision"] == "mana").unwrap();
        assert_eq!(payment["observation"]["remaining_mana_cost"], if expected { "{4}{R}" } else { "{R}" });
    }
}

fn march_fixture(x: i32, count_selector: serde_json::Value, mana_land: &str) -> serde_json::Value {
    let march = "March of Otherworldly Light";
    let scorpion = "Serrated Scorpion";
    let mut white = resource_fixture_rules(&[mana_land]);
    white.push(resource_cast(march, 200, json!({"battlefield_count":{
        "filter":{"card":scorpion,"controller":"opponent"},"at_least":1
    }})));
    white.push(rule("choose-x", "amount", 100, json!({
        "source_card":march,"not":{"choice_context":{"stage":"select_amount"}}
    }), json!({"type":"choose","value":x})));
    white.push(rule("exile-useful-count", "amount", 200, json!({"source_card":march,"choice_context":{
        "reason":"spell_cost","stage":"select_amount","offered_card":"The Wandering Emperor",
        "cost":{"kind":"exile","reduction":{"announced_x":x,"generic_before_at_least":x}}
    }}), json!({"type":"choose","choice_cost":count_selector,"pick":"last"})));
    white.push(rule("choose-pitch-card", "cards", 100, json!({"source_card":march,"choice_context":{
        "reason":"spell_cost","stage":"select_cards","cost":{"kind":"exile"}
    }}), json!({"type":"choose","card":"The Wandering Emperor","zone":"hand","pick":"first"})));
    let mut black = resource_fixture_rules(&["Swamp"]);
    black.push(resource_cast(scorpion, 200, json!({})));
    let mut request = game_request(white);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(8);
    request["decks"][0]["main"] = json!({(mana_land):4, "The Wandering Emperor":3, (march):2});
    request["decks"][1]["main"] = json!({"Swamp":5, (scorpion):4});
    request["rulesets"][1]["rules"] = json!(black);
    simulate(request)
}

#[test]
fn march_reports_the_announced_x_cost_and_redundant_exiles_before_spending_a_card() {
    for (x, expected_exiles) in [(2, 1), (3, 2)] {
        let result = march_fixture(x, json!({"kind":"exile","reduction":{
            "generic_saved_at_least":1,"redundant_cards_at_most":0
        }}), "Plains");
        let trace = result["decisions"].as_array().unwrap();
        let exile = trace.iter().position(|choice| choice["rule_id"] == "exile-useful-count").unwrap_or_else(|| {
            let march: Vec<_> = trace.iter().filter(|choice| choice["observation"]["source_card"] == "March of Otherworldly Light")
                .take(8).map(|choice| json!({"turn":choice["turn"],"decision":choice["decision"],"chosen":choice["chosen"],
                    "rule_id":choice["rule_id"],"context":choice["observation"]["choice_context"]})).collect();
            panic!("March X={x} should ask for an exile count; status={}, trace={march:?}", result["status"]);
        });
        let amount = &trace[exile];
        let cost = &amount["observation"]["choice_context"]["costs"][0];
        assert_eq!(cost["reduction"]["announced_x"], x);
        assert_eq!(cost["reduction"]["generic_before"], x);
        assert_eq!(cost["reduction"]["max_useful_exiles"], expected_exiles);
        let offered_cards = amount["observation"]["choice_context"]["offered_cards"].as_array().unwrap();
        assert!(offered_cards.len() >= 2);
        assert!(offered_cards.iter().all(|card| card == "The Wandering Emperor" || card == "March of Otherworldly Light"));
        assert_eq!(amount["chosen"]["value"], expected_exiles);
        assert_eq!(amount["options"][0]["choice_cost"]["reduction"]["generic_saved"], 0);
        assert_eq!(amount["options"][2]["choice_cost"]["reduction"]["redundant_cards"], 2 - expected_exiles);
        let pitch = trace[exile + 1..].iter().find(|choice| choice["rule_id"] == "choose-pitch-card")
            .expect("the ruleset can distinguish choosing the promised exile cards");
        assert_eq!(pitch["chosen"]["card"], "The Wandering Emperor");
        assert_eq!(pitch["observation"]["choice_context"]["costs"][0]["amount"], expected_exiles);
    }
}

#[test]
fn march_cannot_announce_x_below_every_legal_targets_mana_value() {
    let result = march_fixture(2, json!({"kind":"exile","amount":1}), "Plains");
    let trace = result["decisions"].as_array().unwrap();
    let announcement = trace.iter().find(|row| row["rule_id"] == "choose-x").unwrap();
    let amounts = announcement["options"].as_array().unwrap();
    assert!(amounts.iter().all(|row| row["value"].as_i64().unwrap() >= 1));
    assert!(amounts.iter().any(|row| row["value"] == 1));
}

#[test]
fn march_reduces_two_generic_mana_and_keeps_the_colored_symbol() {
    let result = march_fixture(3, json!({"kind":"exile","amount":1}), "Plains");
    let trace = result["decisions"].as_array().unwrap();
    let amount = trace.iter().position(|choice| choice["rule_id"] == "exile-useful-count")
        .expect("March at X=3 offers one-card exile");
    let chosen = &trace[amount]["chosen"]["choice_cost"]["reduction"];
    assert_eq!(chosen["per_card"], 2);
    assert_eq!(chosen["generic_saved"], 2);
    let payment = trace[amount + 1..].iter().find(|choice| choice["decision"] == "mana")
        .expect("the remaining mana is still payable");
    assert_eq!(payment["observation"]["remaining_mana_cost"], "{1}{W}");
    assert!(trace[amount + 1..].iter().any(|choice| choice["rule_id"] == "choose-pitch-card"));
}

#[test]
fn x_amount_distinguishes_payable_numbers_and_optional_hand_exiles() {
    let march = march_fixture(2, json!({"kind":"exile","amount":1}), "Plains");
    let trace = march["decisions"].as_array().unwrap();
    let announce = trace.iter().find(|d| d["rule_id"] == "choose-x").unwrap();
    let numbers = announce["options"].as_array().unwrap();
    let at_x = |x| numbers.iter().find(|option| option["value"] == x).expect("expected announced X");
    assert_eq!(announce["observation"]["announcing_x"], true);
    assert_eq!(at_x(1)["mana_affordable_without_reduction"], true);
    assert_eq!(at_x(2)["mana_affordable_without_reduction"], false);
    assert_eq!(at_x(2)["mana_affordable"], true);
    assert_eq!(numbers.len(), 64);
    assert_eq!(numbers.last().unwrap()["mana_affordable"], false);
    let exile = trace.iter().find(|d| d["rule_id"] == "exile-useful-count").unwrap();
    assert!(exile["observation"].get("announcing_x").is_none());

    let mut black = resource_fixture_rules(&["Swamp"]);
    black.push(resource_cast("The Meathook Massacre", 200, json!({"battlefield_count":{
        "filter":{"type":"land","controller":"self","tapped":false},"at_least":2
    }})));
    black.push(rule("affordable-meathook-x", "amount", 200, json!({
        "source_card":"The Meathook Massacre","announcing_x":true
    }), json!({"type":"choose","mana_affordable":true,"pick":"last"})));
    let mut request = game_request(black);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(5);
    request["decks"][0]["main"] = json!({"Swamp":6,"The Meathook Massacre":3});
    let meathook = simulate(request);
    let announce = meathook["decisions"].as_array().unwrap().iter()
        .find(|d| d["rule_id"] == "affordable-meathook-x").expect("the DSL selects the only affordable X");
    assert_eq!(announce["chosen"]["value"], 0);
    assert_eq!(announce["options"][0]["mana_affordable"], true);
    assert_eq!(announce["options"][1]["mana_affordable"], false);
}

#[test]
fn x_payment_upper_bound_counts_painlands_without_assuming_damage_is_safe() {
    let result = march_fixture(2, json!({"kind":"exile","amount":1}), "Brushland");
    let announce = result["decisions"].as_array().unwrap().iter()
        .find(|d| d["rule_id"] == "choose-x").unwrap();
    assert!(announce["observation"]["battlefield"].as_array().unwrap().iter()
        .any(|permanent| permanent["card"] == "Brushland" && permanent["tapped"] == false));
    let numbers = announce["options"].as_array().unwrap();
    let one = numbers.iter().find(|option| option["value"] == 1).expect("X=1 is legal");
    assert!(one.get("mana_affordable_without_reduction").is_none());
    assert_eq!(numbers.last().unwrap()["mana_affordable"], false);
}

#[test]
fn fallback_declines_provably_unpayable_mana_ward_and_accepts_payable_ward() {
    let target = "Patchwork Automaton";
    for (lands, pay) in [(2, false), (3, true)] {
        let mut removal = resource_fixture_rules(&["Swamp"]);
        removal.push(resource_cast("Fatal Push", 200, json!({"all":[
            {"battlefield_count":{"filter":{"card":target,"controller":"opponent"},"at_least":1}},
            {"battlefield_count":{"filter":{"card":"Swamp","controller":"self","tapped":false},"at_least":lands}}
        ]})));
        let mut defending = resource_fixture_rules(&["Island"]);
        defending.push(resource_cast(target, 200, json!({})));
        let mut request = game_request(removal);
        request["seed"] = json!(0);
        request["first"] = json!(1);
        request["turn_cap"] = json!(8);
        request["decks"][0]["main"] = json!({"Swamp":13,"Fatal Push":6});
        request["decks"][1]["main"] = json!({"Island":13,(target):6});
        request["rulesets"][1]["rules"] = json!(defending);
        let result = simulate(request);
        let decisions = result["decisions"].as_array().unwrap();
        let (index, ward) = decisions.iter().enumerate().find(|(_, d)| d["seat"] == 0
            && d["decision"] == "yes_no" && d["observation"]["source_card"] == target).unwrap();
        assert_eq!(ward["observation"]["choice_context"]["costs"], json!([{"kind":"mana","mana":"{2}"}]));
        assert_eq!(ward["chosen"]["value"], pay, "{lands} Swamps, including the one spent on Fatal Push");
        let yes = ward["options"].as_array().unwrap().iter().find(|o| o["value"] == true).unwrap();
        assert_eq!(yes.get("mana_affordable"), if pay { None } else { Some(&serde_json::Value::Bool(false)) });
        assert_eq!(decisions[index + 1]["decision"] == "mana", pay);
    }
}

#[test]
fn resources_distinguish_ward_targeting_payment_and_discard_from_hexproof() {
    let trespasser = "Graveyard Trespasser";
    let glutton = "Graveyard Glutton";
    let hexproof = "Gladecover Scout";
    let ordinary = "Dusk Legion Zealot";
    let removal = "Go for the Throat";
    let present = |card| json!({"battlefield_count":{"filter":{"card":card,"controller":"opponent"},"at_least":1}});
    let mut proactive = resource_fixture_rules(&["Swamp"]);
    proactive.extend([
        resource_cast(removal, 200, json!({"all":[{"any":[present(trespasser),present(glutton)]},present(hexproof),present(ordinary)]})),
        rule("ordinary-target", "target", 200, json!({"source_card":removal,"has_option":{
            "battlefield":{"ward":true,"ward_cost":{"kind":"discard"},"controller":"opponent"}
        }}), json!({"type":"choose","battlefield":{"ward":false,"controller":"opponent"},"pick":"first"})),
        rule("ward-target", "target", 100, json!({"source_card":removal}),
            json!({"type":"choose","battlefield":{"ward":true,"controller":"opponent"},"pick":"first"})),
        rule("decline-ward", "yes_no", 200, json!({"choice_context":{
            "reason":"ward","stage":"offer","source_controller":"opponent","affected_card":removal,"cost":{"kind":"discard","amount":1}
        }}), json!({"type":"decline"})),
        rule("pay-ward", "yes_no", 100, json!({"choice_context":{
            "reason":"ward","stage":"offer","source_controller":"opponent","affected_card":removal,"cost":{"kind":"discard","amount":1}
        }}), json!({"type":"choose","value":true})),
        rule("discard-land", "cards", 100, json!({"any":[{"source_card":trespasser},{"source_card":glutton}],"choice_context":{
            "reason":"ward","stage":"select_cards","source_controller":"opponent","cost":{"kind":"discard"}
        }}), json!({"type":"choose","card":"Swamp","controller":"self","zone":"hand","pick":"first"})),
    ]);
    let mut defending = resource_fixture_rules(&["Llanowar Wastes", "Swamp"]);
    let absent = |card| json!({"battlefield_count":{"filter":{"card":card,"controller":"self"},"at_most":0}});
    defending.extend([resource_cast(hexproof, 250, absent(hexproof)),
        resource_cast(trespasser, 240, json!({"all":[absent(trespasser),absent(glutton)]})),
        resource_cast(ordinary, 230, absent(ordinary))]);
    let mut request = game_request(proactive);
    request["first"] = json!(1);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(20);
    request["decks"][0]["main"] = json!({"Swamp":42,(removal):18});
    request["decks"][1]["main"] = json!({"Llanowar Wastes":32,"Swamp":6,
        "Graveyard Trespasser":8,"Gladecover Scout":7,"Dusk Legion Zealot":7});
    request["rulesets"][1]["rules"] = json!(defending);

    for branch in ["avoid", "decline", "pay"] {
        let mut compared = request.clone();
        compared["rulesets"][0]["rules"].as_array_mut().unwrap().retain(|r| {
            (branch == "avoid" || r["id"] != "ordinary-target") &&
            (branch != "pay" || r["id"] != "decline-ward")
        });
        let result = simulate(compared);
        let rows = result["decisions"].as_array().unwrap();
        let target = rows.iter().find(|d| d["rule_id"] == if branch == "avoid" { "ordinary-target" } else { "ward-target" })
            .unwrap_or_else(|| panic!("{branch}: real target decision must apply its rule, status={}", result["status"]));
        let options = target["options"].as_array().unwrap();
        let ward_creature = |o: &serde_json::Value| o["card"] == trespasser || o["card"] == glutton;
        assert!(options.iter().any(|o| ward_creature(o) && o["battlefield"]["ward_costs"] == json!([{"kind":"discard","amount":1}])));
        assert!(!options.iter().any(|o| o["card"] == hexproof));
        if branch == "avoid" {
            assert_eq!(target["chosen"]["card"], ordinary);
        } else {
            assert!(ward_creature(&target["chosen"]));
        }
        assert_eq!(rows.iter().any(|d| d["rule_id"] == "decline-ward"), branch == "decline");
        if branch != "avoid" {
            assert_eq!(rows.iter().any(|d| d["rule_id"] == "pay-ward"), branch == "pay");
            assert_eq!(rows.iter().any(|d| d["rule_id"] == "discard-land"), branch == "pay");
        }
    }
}

#[test]
fn the_repeat_guard_still_handles_equal_retries_within_one_target_selection() {
    let mut game = Game::new(2, 0);
    let mut repeats = Repeats::default();
    let target = Query::Target { players: vec![1], objs: vec![], required: false };
    let choose = Answer::Player(1);
    let cancel = Answer::Bool(false);
    let options = [choose.clone(), cancel.clone()];
    game.target_choice_scope = Some(3);
    assert_eq!(guard_response(&mut repeats, &game, 0, &target, &choose, &options), choose);
    assert_eq!(guard_response(&mut repeats, &game, 0, &target, &choose, &options), cancel);
    game.target_choice_scope = Some(4);
    assert_eq!(guard_response(&mut repeats, &game, 0, &target, &choose, &options), choose);
}

#[test]
fn the_repeat_guard_allows_distinct_blockers_to_choose_the_same_attacker() {
    let mut game = Game::new(2, 0);
    let mut repeats = Repeats::default();
    let menace = ObjId(1);
    let other = ObjId(2);
    let target = Query::BlockTarget { attackers: vec![menace, other] };
    let choose = Answer::Obj(menace);
    let alternate = Answer::Obj(other);
    let options = [choose.clone(), alternate.clone()];

    game.target_choice_scope = Some(3);
    assert_eq!(guard_response(&mut repeats, &game, 0, &target, &choose, &options), choose);
    game.target_choice_scope = Some(4);
    assert_eq!(guard_response(&mut repeats, &game, 0, &target, &choose, &options), choose);
    assert_eq!(guard_response(&mut repeats, &game, 0, &target, &choose, &options), alternate);
}

#[test]
fn authored_combat_damage_can_kill_either_of_two_blockers() {
    let source = "Serrated Scorpion";
    let first = "Llanowar Elves";
    let second = "Elvish Mystic";
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}));
    let pass = rule("pass", "priority", 1, json!({}), json!({"type":"pass"}));
    let done_attacking = rule("done-attack", "attackers", 1, json!({}), json!({"type":"done"}));
    let has = |name, controller| json!({"battlefield_count":{
        "filter":{"card":name,"controller":controller},"at_least":1
    }});
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let choose = |name| json!({"type":"choose","card":name,"pick":"first"});
    let cast = |name| json!({"type":"choose","card":name,"zone":"hand","pick":"first"});
    let mut request = game_request(vec![
        keep.clone(),
        rule("swamp", "priority", 100, main.clone(), cast("Swamp")),
        rule("cast-scorpion", "priority", 90, json!({"all":[main.clone(),{"not":has(source,"self")}]}), cast(source)),
        pass.clone(),
        rule("attack", "attackers", 100, json!({"all":[has(first,"opponent"),has(second,"opponent"),
            {"not":{"battlefield_count":{"filter":{"card":source,"attacking":true},"at_least":1}}}
        ]}), choose(source)),
        done_attacking.clone(),
    ]);
    request["turn_cap"] = json!(10);
    request["decks"][0]["main"] = json!({"Swamp":45,(source):15});
    request["decks"][1]["main"] = json!({"Forest":30,(first):15,(second):15});
    request["rulesets"][1]["rules"] = json!([
        keep,
        rule("forest", "priority", 100, main.clone(), cast("Forest")),
        rule("cast-elves", "priority", 90, json!({"all":[main.clone(),{"not":has(first,"self")}]}), cast(first)),
        rule("cast-mystic", "priority", 80, json!({"all":[main,{"not":has(second,"self")}]}), cast(second)),
        pass,
        done_attacking,
        rule("block-first", "blockers", 100, json!({}), choose(first)),
        rule("block-second", "blockers", 90, json!({}), choose(second)),
    ]);
    let baseline = simulate(request.clone());
    let baseline_rows = baseline["decisions"].as_array().unwrap();
    let index = baseline_rows.iter().position(|d| d["decision"] == "multi_amount")
        .expect("two blockers offer combat damage assignment");
    let default = &baseline_rows[index]["chosen"];
    assert_eq!(default["id"], "option-1");
    assert_eq!(default["value"], "1 0");
    assert_eq!(baseline_rows[index]["options"].as_array().unwrap().len(), 1);
    let mut fork = request.clone();

    request["rulesets"][0]["rules"].as_array_mut().unwrap().extend([
        rule("impossible-damage", "multi_amount", 110, json!({}), json!({"type":"choose","value":[0,2]})),
        rule("kill-mystic", "multi_amount", 100, json!({"source_card":source,"has_option":{"value":[0,1]}}),
             json!({"type":"choose","value":[0,1]})),
    ]);
    let changed = simulate(request.clone());
    let changed_rows = changed["decisions"].as_array().unwrap();
    let choice = &changed_rows[index];
    assert_eq!(choice["rule_id"], "kill-mystic");
    assert_eq!(choice["chosen"]["value"], "0 1");
    assert_eq!(choice["options"].as_array().unwrap().len(), 2);
    let damage = &choice["chosen"]["combat_damage"];
    assert_eq!(damage["source"]["card"], source);
    let recipients = damage["recipients"].as_array().unwrap();
    assert_eq!(recipients[0]["permanent"]["card"], first);
    assert_eq!(recipients[0]["amount"], 0);
    assert_eq!(recipients[1]["permanent"]["card"], second);
    assert_eq!(recipients[1]["amount"], 1);
    let dies_after_damage = |rows: &[serde_json::Value], name| {
        rows[index + 1]["observation"]["graveyard"].as_array().unwrap()
            .iter().any(|card| card["card"] == name)
    };
    assert!(dies_after_damage(baseline_rows, first) && !dies_after_damage(baseline_rows, second));
    assert!(dies_after_damage(changed_rows, second) && !dies_after_damage(changed_rows, first));

    fork["override"] = json!({
        "decision_id":baseline_rows[index]["id"],"then":{"type":"choose","value":[0,1]}
    });
    let forked = simulate(fork);
    let forked_rows = forked["decisions"].as_array().unwrap();
    assert_eq!(forked_rows[index]["overridden"], true);
    assert_eq!(forked_rows[index]["chosen"], choice["chosen"]);
    assert!(dies_after_damage(forked_rows, second) && !dies_after_damage(forked_rows, first));

    request["native_replay"] = json!(true);
    let mut captured = simulate(request);
    assert!(!captured.as_object_mut().unwrap().remove("native_replay").unwrap()["frames"]
        .as_array().unwrap().is_empty());
    assert_eq!(captured, changed);
}

fn collective_brutality_fixture(mode_count: usize) -> serde_json::Value {
    let brutality = "Collective Brutality";
    let creature = "Serrated Scorpion";
    let mut caster = resource_fixture_rules(&["Swamp"]);
    caster.push(resource_cast(brutality, 200, json!({"battlefield_count":{
        "filter":{"card":creature,"controller":"opponent"},"at_least":1
    }})));
    for index in 0..mode_count {
        caster.push(rule(&format!("choose-brutality-mode-{index}"), "mode", 200 - index as i32,
            json!({"source_card":brutality}), json!({"type":"choose","index":index})));
    }
    if mode_count > 0 {
        caster.push(rule("finish-brutality-modes", "mode", 100, json!({"source_card":brutality}),
            json!({"type":"done"})));
    }
    let mut defender = resource_fixture_rules(&["Swamp"]);
    defender.push(resource_cast(creature, 200, json!({})));
    let mut request = game_request(caster);
    request["seed"] = json!(0);
    request["first"] = json!(1);
    request["turn_cap"] = json!(5);
    request["decks"][0]["main"] = json!({"Swamp":13,(brutality):6});
    request["decks"][1]["main"] = json!({"Swamp":13,(creature):6});
    request["rulesets"][1]["rules"] = json!(defender);
    simulate(request)
}

#[test]
fn collective_brutality_only_pays_for_the_number_of_selected_modes() {
    for explicit_count in 0..=3 {
        let game = collective_brutality_fixture(explicit_count);
        let count = explicit_count.max(1);
        let trace = game["decisions"].as_array().unwrap();
        let cast = trace.iter().position(|d| d["rule_id"] == "Collective Brutality").expect("legal Escalate cast");
        let announced: Vec<_> = trace.iter().skip(cast + 1).take_while(|d| d["decision"] != "priority").collect();
        let prompts: Vec<_> = announced.iter().filter(|d| d["decision"] == "mode").collect();
        assert!(prompts[0]["options"].as_array().unwrap().iter().all(|o| o["type"] != "done"));
        assert!(prompts[1]["options"].as_array().unwrap().iter().any(|o| o["type"] == "done"));
        let chosen: Vec<_> = prompts.iter().filter_map(|d| d["chosen"]["index"].as_u64()).collect();
        assert_eq!(chosen, (0..count as u64).collect::<Vec<_>>());
        assert_eq!(announced.iter().filter(|d| d["decision"] == "cards").count(), count - 1);
        assert_eq!(prompts.last().unwrap()["chosen"]["type"] == "done", count < 3);
        assert!(game["spell_mana_payments"].as_array().unwrap().iter().any(|p|
            p["card"] == "Collective Brutality" && p["status"] == "paid"));
    }
}

#[test]
fn collective_brutality_can_target_the_same_opponent_from_two_selected_modes() {
    let brutality = "Collective Brutality";
    let game = collective_brutality_fixture(3);
    let trace = game["decisions"].as_array().unwrap();
    let cast = trace.iter().position(|d| d["rule_id"] == brutality).expect("one legal Escalate cast");
    let announced: Vec<_> = trace.iter().skip(cast + 1).take_while(|d| d["decision"] != "priority").collect();
    let modes: Vec<_> = announced.iter().filter(|d| d["decision"] == "mode")
        .map(|d| d["chosen"]["index"].as_u64().unwrap()).collect();
    assert_eq!(modes, [0, 1, 2]);
    let targets: Vec<_> = announced.iter().filter(|d| d["decision"] == "target"
        && d["options"].as_array().unwrap().iter().any(|o| o["player"] == "opponent")).collect();
    assert_eq!(targets.len(), 2);
    for d in targets {
        assert_eq!(d["chosen"]["player"], "opponent");
        assert_eq!(d["guarded"], false);
    }
    assert!(game["spell_mana_payments"].as_array().unwrap().iter().any(|p| p["card"] == brutality && p["status"] == "paid"));
}

#[test]
fn resources_are_visible_before_casting_and_typed_during_own_payment() {
    let mut strategy = resource_fixture_rules(&["Blood Crypt"]);
    strategy.extend([
        resource_cast("Serrated Scorpion", 200, json!({"battlefield_count":{
            "filter":{"card":"Serrated Scorpion","controller":"self"},"at_most":1
        }})),
        rule("avoid-discard-two", "priority", 190, json!({"your_turn":true,"has_option":{
            "card":"Cathartic Reunion","additional_cost":{"kind":"discard","amount":2}
        }}), json!({"type":"exclude","additional_cost":{"kind":"discard","amount":2}})),
        resource_cast("Cathartic Reunion", 180, json!({})),
        resource_cast("Village Rites", 170, json!({"has_option":{
            "card":"Village Rites","additional_cost":{"kind":"sacrifice","amount":1}
        }})),
        rule("pick-sacrifice", "cards", 100, json!({"source_card":"Village Rites","choice_context":{
            "reason":"spell_cost","stage":"select_cards","source_controller":"self","cost":{"kind":"sacrifice","amount":1}
        }}), json!({"type":"choose","controller":"self","battlefield":{"card":"Serrated Scorpion","power_at_most":1},"pick":"first"})),
    ]);
    let mut request = game_request(strategy);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(14);
    request["decks"][0]["main"] = json!({"Blood Crypt":28,"Serrated Scorpion":12,"Village Rites":10,"Cathartic Reunion":10});
    request["rulesets"][1]["rules"] = json!(resource_fixture_rules(&["Island"]));
    let result = simulate(request);
    let rows = result["decisions"].as_array().unwrap();
    let asked = rows.iter().find(|d| d["rule_id"] == "pick-sacrifice").expect("own creature chosen for Village Rites");
    assert_eq!(asked["chosen"]["card"], "Serrated Scorpion");
    assert_eq!(asked["chosen"]["battlefield"]["token"], false);
    assert!(rows.iter().flat_map(|d| d["options"].as_array().unwrap()).any(|o| {
        o["card"] == "Cathartic Reunion" && o["additional_costs"] == json!([{"kind":"discard","amount":2}])
    }));
    assert!(!rows.iter().any(|d| d["seat"] == 0 && d["decision"] == "priority" && d["chosen"]["card"] == "Cathartic Reunion"));
}

#[test]
fn resources_identify_the_victim_choosing_a_creature_for_edicts() {
    let own_board = |card| json!({"battlefield_count":{"filter":{"card":card,"controller":"opponent"},"at_least":1}});
    for (edict, preferred, token) in [
        ("Momentum Breaker", "Soldier Token", true),
        ("Sheoldred's Edict", "Serrated Scorpion", false),
    ] {
        let mut victim = resource_fixture_rules(&["Caves of Koilos"]);
        for (priority, card) in [(200, "Resolute Reinforcements"), (190, "Serrated Scorpion")] {
            victim.push(resource_cast(card, priority, json!({"battlefield_count":{
                "filter":{"card":card,"controller":"self"},"at_most":0
            }})));
        }
        victim.push(rule("pick-edict-sacrifice", "cards", 100, json!({"source_card":edict,"choice_context":{
            "reason":"effect","stage":"select_cards","source_controller":"opponent","cost":{"kind":"sacrifice","amount":1}
        }}), json!({"type":"choose","battlefield":{"card":preferred,"controller":"self","token":token,"power_at_most":1},"pick":"first"})));
        let mut aggressor = resource_fixture_rules(&["Swamp"]);
        aggressor.push(resource_cast(edict, 200, json!({"all":[own_board("Serrated Scorpion"),own_board("Resolute Reinforcements")]})));
        aggressor.push(rule("nontoken-mode", "mode", 100, json!({"source_card":"Sheoldred's Edict"}),
            json!({"type":"choose","index":0})));
        let mut request = game_request(victim);
        request["seed"] = json!(0);
        request["turn_cap"] = json!(14);
        request["decks"][0]["main"] = json!({"Caves of Koilos":30,"Resolute Reinforcements":15,"Serrated Scorpion":15});
        request["decks"][1]["main"] = json!({"Swamp":38,(edict):22});
        request["rulesets"][1]["rules"] = json!(aggressor);

        let result = simulate(request);
        let asked = result["decisions"].as_array().unwrap().iter().find(|d| d["rule_id"] == "pick-edict-sacrifice")
            .unwrap_or_else(|| panic!("{edict}: the victim actually chooses the sacrifice (status={})", result["status"]));
        assert_eq!(asked["seat"], 0);
        assert_eq!(asked["chosen"]["card"], preferred);
        assert_eq!(asked["chosen"]["battlefield"]["token"], token);
        assert!(asked["options"].as_array().unwrap().iter().all(|o| o["type"] != "card" || o["controller"] == "self"));
    }
}

#[test]
fn resources_show_both_trespasser_faces_and_respect_ward_suppression() {
    let cards = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    let front = cards.get("Graveyard Trespasser").unwrap();
    let back = front.transform_back.clone().expect("daybound card has a nightbound face");
    for def in [front, back] {
        let permanent = game.create_obj(def, 1, Zone::Library);
        game.move_to(permanent, Zone::Battlefield);
        let target = OptionView::new(&game, 0, "target", 0, Answer::Obj(permanent), None);
        assert_eq!(serde_json::to_value(&target).unwrap()["battlefield"]["ward_costs"],
            json!([{"kind":"discard","amount":1}]));
    }
    let effect = cards.get("Nowhere to Run").unwrap();
    let effect = game.create_obj(effect, 0, Zone::Library);
    game.move_to(effect, Zone::Battlefield);
    let trespasser = *game.battlefield.first().unwrap();
    let target = OptionView::new(&game, 0, "target", 0, Answer::Obj(trespasser), None);
    let battlefield = serde_json::to_value(&target).unwrap()["battlefield"].clone();
    assert_eq!(battlefield["ward"], false);
    assert!(battlefield.get("ward_costs").is_none());
}

#[test]
fn resources_do_not_treat_a_counterspell_tax_as_ward() {
    let mut cast = resource_fixture_rules(&["Mountain"]);
    cast.push(resource_cast("Monastery Swiftspear", 100, json!({"battlefield_count":{
        "filter":{"card":"Island","controller":"opponent"},"at_least":2
    }})));
    let mut counter = resource_fixture_rules(&["Island"]);
    counter.push(rule("cast-quench", "priority", 100, json!({
        "stack_top":{"card":"Monastery Swiftspear","kind":"spell","controller":"opponent"}
    }), json!({"type":"choose","card":"Quench","zone":"hand","pick":"first"})));
    let mut request = game_request(cast);
    request["first"] = json!(1);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(12);
    request["decks"][0]["main"] = json!({"Mountain":40,"Monastery Swiftspear":20});
    request["decks"][1]["main"] = json!({"Island":40,"Quench":20});
    request["rulesets"][1]["rules"] = json!(counter);
    let result = simulate(request);
    let ask = result["decisions"].as_array().unwrap().iter().find(|d| {
        d["seat"] == 0 && d["decision"] == "yes_no" && d["observation"]["source_card"] == "Quench"
    }).expect("Quench should actually ask the caster to pay its tax");
    assert!(ask["observation"].get("choice_context").is_none());
}

#[test]
fn legendary_discard_keeps_the_backup_of_the_land_actually_targeted_by_field_of_ruin() {
    use playmat_engine::state::{StackItem, Target};
    use std::sync::Arc;

    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    let add = |game: &mut Game, name, seat, to| {
        let id = game.create_obj(db.get(name).unwrap(), seat, Zone::Library);
        game.move_to(id, to);
        id
    };
    let legend = "Takenuma, Abandoned Mire";
    let other_legend = "Boseiju, Who Endures";
    let backup = add(&mut game, legend, 0, Zone::Hand);
    let nonlegendary = add(&mut game, "Mutavault", 0, Zone::Hand);
    let absent = add(&mut game, other_legend, 0, Zone::Hand);
    let same_name_creature = add(&mut game, "Thalia, Guardian of Thraben", 0, Zone::Hand);
    let permanent = add(&mut game, legend, 0, Zone::Battlefield);
    let nonlegendary_on_board = add(&mut game, "Mutavault", 0, Zone::Battlefield);
    add(&mut game, "Thalia, Guardian of Thraben", 0, Zone::Battlefield);
    add(&mut game, legend, 1, Zone::Battlefield);
    add(&mut game, other_legend, 1, Zone::Battlefield);
    let hidden = add(&mut game, legend, 1, Zone::Hand);
    let field = add(&mut game, "Field of Ruin", 1, Zone::Graveyard);
    let ability = game.obj(field).def.abilities.iter()
        .position(|ability| ability.activated().is_some_and(|(_, _, targets, _, _)| !targets.is_empty()))
        .expect("Field has a real targeted activated ability");
    let set_target = |game: &mut Game, target| {
        let mut pending = StackItem::spell(field, 1);
        pending.ability = Some((ability, game.obj(field).zcc));
        pending.targets = vec![vec![Target::Obj(target)]];
        pending.target_zcc = vec![vec![game.obj(target).zcc]];
        game.stack = Arc::new(vec![pending]);
    };
    let candidate = json!({"card_type":"Land","legendary":true,
        "same_name_on_battlefield_at_least":1,"same_name_on_battlefield_at_most":1,
        "same_name_on_battlefield_targeted_by_opponent":false});
    let mut response = candidate.as_object().unwrap().clone();
    response.insert("type".into(), json!("choose"));
    let preference: ruleset::Rule = serde_json::from_value(rule(
        "discard-redundant-legendary-land", "cards", 100,
        json!({"has_option":candidate}), json!(response),
    )).unwrap();
    let choices = |game: &Game| {
        [backup, nonlegendary, absent, same_name_creature].into_iter().enumerate().map(|(ordinal, id)| {
            OptionView::new(game, 0, "cards", ordinal, Answer::Obj(id), None)
        }).collect::<Vec<_>>()
    };
    let select = |game: &Game, options: &[OptionView]| {
        let query = Query::Cards { objs: vec![backup, nonlegendary, absent, same_name_creature], required: true };
        let observed = Observation::current(game, 0, 0, 0, false, Some(&query),
            &BTreeMap::new(), &BTreeMap::new(), None);
        if preference.when.matches(&observed, options, &ruleset::CardGroups::new()) {
            return preference.response.select(options, "cards").map(|choice| choice.answer.clone());
        }
        None
    };

    let normal = choices(&game);
    assert_eq!(select(&game, &normal), Some(Answer::Obj(backup)));
    let serialized = serde_json::to_value(&normal).unwrap();
    assert_eq!(serialized[0]["legendary"], true);
    assert_eq!(serialized[0]["card_types"], json!(["land"]));
    assert_eq!(serialized[0]["same_name_on_battlefield"], 1);
    assert_eq!(serialized[1]["legendary"], false);
    assert_eq!(serialized[1]["same_name_on_battlefield"], 1);
    assert_eq!(serialized[2]["same_name_on_battlefield"], 0);
    assert_eq!(serialized[3]["card_types"], json!(["creature"]));

    set_target(&mut game, permanent);
    let targeted = choices(&game);
    assert_eq!(select(&game, &targeted), None);
    assert_eq!(serde_json::to_value(&targeted[0]).unwrap()["same_name_on_battlefield_targeted_by_opponent"], true);
    set_target(&mut game, nonlegendary_on_board);
    assert_eq!(select(&game, &choices(&game)), Some(Answer::Obj(backup)));

    set_target(&mut game, permanent);
    game.move_to(permanent, Zone::Exile);
    game.move_to(permanent, Zone::Battlefield);
    assert_eq!(select(&game, &choices(&game)), Some(Answer::Obj(backup)));

    for (id, decision) in [(hidden, "cards"), (backup, "priority")] {
        let option = OptionView::new(&game, 0, decision, 0, Answer::Obj(id), None);
        let visible = serde_json::to_value(&option).unwrap();
        assert!(visible.get("legendary").is_none());
        assert!(visible.get("same_name_on_battlefield").is_none());
        assert!(visible.get("same_name_on_battlefield_targeted_by_opponent").is_none());
        assert!(visible.get("card_types").is_none());
    }
}

#[test]
fn resource_context_marks_liliana_self_discard_but_not_thoughtseizes_opponent_hand_choice() {
    let liliana = "Liliana of the Veil";
    let loyalty = playmat_engine::cards().get(liliana).unwrap().abilities.iter().position(|ability| {
        ability.activated().is_some_and(|(rule, _, _, _, _)| rule.contains("Each player discards a card"))
    }).expect("Liliana's actual +1 ability");
    let mut controller = resource_fixture_rules(&["Swamp"]);
    controller.extend([
        resource_cast(liliana, 250, json!({"battlefield_count":{
            "filter":{"card":liliana,"controller":"self"},"at_most":0
        }})),
        rule("activate-liliana", "priority", 240, json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true}),
            json!({"type":"choose","card":liliana,"zone":"battlefield","controller":"self","pick":"first"})),
        rule("liliana-plus", "ability", 100, json!({"source_card":liliana}),
            json!({"type":"choose","index":loyalty})),
        rule("discard-my-duress", "cards", 100, json!({"source_card":liliana,"choice_context":{
            "reason":"effect","stage":"select_cards","source_controller":"self","cost":{"kind":"discard","amount":1}
        }}), json!({"type":"choose","card":"Duress","zone":"hand","controller":"self","pick":"first"})),
    ]);
    let mut opponent = resource_fixture_rules(&["Swamp"]);
    opponent.extend([
        resource_cast("Thoughtseize", 200, json!({"battlefield_count":{
            "filter":{"card":liliana,"controller":"opponent"},"at_least":1
        }})),
        rule("target-other-hand", "target", 100, json!({"source_card":"Thoughtseize"}),
            json!({"type":"choose","player":"opponent"})),
        rule("discard-my-aetherborn", "cards", 100, json!({"source_card":liliana,"choice_context":{
            "reason":"effect","stage":"select_cards","source_controller":"opponent","cost":{"kind":"discard","amount":1}
        }}), json!({"type":"choose","card":"Gifted Aetherborn","zone":"hand","controller":"self","pick":"first"})),
    ]);
    let mut request = game_request(controller);
    request["seed"] = json!(0);
    request["turn_cap"] = json!(12);
    request["decks"][0]["main"] = json!({"Swamp":34,(liliana):10,"Duress":16});
    request["decks"][1]["main"] = json!({"Swamp":34,"Thoughtseize":10,"Gifted Aetherborn":16});
    request["rulesets"][1]["rules"] = json!(opponent);
    let result = simulate(request);
    let decisions = result["decisions"].as_array().unwrap();
    for (seat, id, discard) in [(0, "discard-my-duress", "Duress"), (1, "discard-my-aetherborn", "Gifted Aetherborn")] {
        let decision = decisions.iter().find(|d| d["rule_id"] == id).unwrap_or_else(|| {
            let offers = decisions.iter().filter(|d| {
                d["seat"] == seat && d["decision"] == "cards" && d["observation"]["source_card"] == liliana
            }).count();
            panic!("seat {seat} should choose which own card to discard to Liliana ({offers} prompts)")
        });
        assert_eq!(decision["seat"], seat);
        assert_eq!(decision["chosen"]["card"], discard);
        assert!(decision["options"].as_array().unwrap().iter().all(|o| o["type"] != "card" || o["controller"] == "self"));
    }
    let reveal = decisions.iter().find(|d| d["decision"] == "cards" && d["observation"]["source_card"] == "Thoughtseize")
        .expect("the Thoughtseize caster chooses a card from the legally revealed hand");
    assert_eq!(reveal["seat"], 1);
    assert!(reveal["observation"].get("choice_context").is_none());
    assert!(reveal["options"].as_array().unwrap().iter().all(|o| {
        o["type"] != "card" || o["controller"] == "opponent" && o.get("card_types").is_none()
    }));
}

#[test]
fn omen_scry_exposes_exactly_the_offered_cards_to_the_choosing_seat() {
    use playmat_engine::decide::Passer;

    struct ScryProbe {
        viewer: Seat,
        top: Vec<ObjId>,
        deeper: ObjId,
        rival_top: ObjId,
        cancel: bool,
        stopped: bool,
        saw_selection: bool,
        saw_ordering: bool,
    }

    impl Decider for ScryProbe {
        fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
            let Query::Cards { objs, required } = query else {
                return Passer.answer(game, seat, query);
            };
            assert_eq!(seat, self.viewer);
            assert_eq!(objs, &self.top);
            let names: Vec<_> = objs.iter().enumerate().map(|(index, &card)| {
                OptionView::new(game, seat, "cards", index, Answer::Obj(card), None).card
            }).collect();
            assert_eq!(names, vec![Some("Opt".into()), Some("Memory Deluge".into())]);
            let rival = game.opponent(seat);
            assert!(objs.iter().all(|&card| observation::visible_name(game, rival, card).is_none()));
            assert!(observation::visible_name(game, seat, self.deeper).is_none());
            assert!(observation::visible_name(game, seat, self.rival_top).is_none());

            let visible = playmat_engine::view::game_view(game, seat, &["one", "two"]);
            // Scry gives the chooser card identities without adding a reveal to either board view.
            assert_eq!(visible["lookedAt"], json!([]));
            let hidden = playmat_engine::view::game_view(game, rival, &["one", "two"]);
            assert_eq!(hidden["lookedAt"], json!([]));

            if *required {
                self.saw_ordering = true;
                Answer::Obj(objs[0])
            } else {
                self.saw_selection = true;
                self.stopped = self.cancel;
                if self.cancel { Answer::Stop } else { Answer::Bool(false) }
            }
        }

        fn stopped(&self) -> bool {
            self.stopped
        }

        fn stop_after(&mut self, _game: &Game, _step: Step) -> bool {
            true
        }
    }

    let db = playmat_engine::cards();
    for (viewer, cancel) in [(0, false), (1, false), (0, true)] {
        let mut game = Game::new(2, 0);
        game.turn = 1;
        game.active = Some(viewer);
        game.step = Some(Step::PrecombatMain);
        let own: Vec<_> = ["Opt", "Memory Deluge", "Island"].into_iter().map(|name| {
            game.create_obj(db.get(name).unwrap().clone(), viewer, Zone::Library)
        }).collect();
        game.player_mut(viewer).library.extend(own.iter().copied());
        let rival = game.opponent(viewer);
        let rival_top = game.create_obj(db.get("Shock").unwrap().clone(), rival, Zone::Library);
        game.player_mut(rival).library.push(rival_top);
        let omen = game.create_obj(db.get("Omen of the Sea").unwrap().clone(), viewer, Zone::Hand);
        let mut probe = ScryProbe { viewer, top: own[..2].to_vec(), deeper: own[2], rival_top, cancel,
                                    stopped: false, saw_selection: false, saw_ordering: false };

        playmat_engine::rules::put_onto_battlefield(&mut game, &mut probe, omen, viewer);
        assert_eq!(game.pending.len(), 1);
        playmat_engine::rules::play_from_priority(&mut game, &mut probe, 2);

        assert!(probe.saw_selection);
        assert_eq!(probe.saw_ordering, !cancel);
        assert!(game.looked_card_choice.is_none());
        assert!(observation::visible_name(&game, viewer, own[0]).is_none());
        assert!(observation::visible_name(&game, rival, own[1]).is_none());
        if !cancel {
            assert_eq!(game.player(viewer).hand, vec![own[1]]);
            assert_eq!(game.player(viewer).library, vec![own[0], own[2]]);
        }
    }
}

#[test]
fn priority_shows_fatal_pushs_automatic_target_to_both_seats() {
    use playmat_engine::decide::Passer;

    struct TargetProbe {
        push: ObjId,
        announced: bool,
        saw: [bool; 2],
    }

    impl Decider for TargetProbe {
        fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
            match query {
                Query::Priority { playable } if seat == 0 && !self.announced && playable.contains(&self.push) => {
                    self.announced = true;
                    Answer::Obj(self.push)
                }
                Query::Priority { .. } if game.stack.last().is_some_and(|item| item.card == self.push) => {
                    let visible = serde_json::to_value(Observation::current(game, seat, 0, 0, false, Some(query),
                        &BTreeMap::new(), &BTreeMap::new(), None)).unwrap();
                    assert_eq!(visible["stack"][0]["card"], "Fatal Push");
                    assert_eq!(visible["stack"][0]["targets"], json!([
                        {"type":"card", "card":"Monastery Swiftspear", "zone":"battlefield",
                            "controller":if seat == 0 { "opponent" } else { "self" }}
                    ]));
                    self.saw[seat] = true;
                    Answer::Bool(false)
                }
                Query::PlayMana { sources, .. } => Answer::Obj(sources[0]),
                Query::Target { .. } => panic!("the only eligible opposing creature is chosen automatically"),
                _ => Passer.answer(game, seat, query),
            }
        }

        fn stop_after(&mut self, _game: &Game, _step: Step) -> bool {
            true
        }
    }

    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.turn = 1;
    game.active = Some(0);
    game.step = Some(Step::PrecombatMain);
    let push = game.create_obj(db.get("Fatal Push").unwrap(), 0, Zone::Library);
    game.move_to(push, Zone::Hand);
    for (name, seat) in [("Swamp", 0), ("Monastery Swiftspear", 1)] {
        let obj = game.create_obj(db.get(name).unwrap(), seat, Zone::Library);
        playmat_engine::rules::put_onto_battlefield(&mut game, &mut Passer, obj, seat);
    }
    let mut probe = TargetProbe { push, announced: false, saw: [false; 2] };
    playmat_engine::rules::play_from_priority(&mut game, &mut probe, 2);
    assert_eq!(probe.saw, [true, true]);
}

#[test]
fn stack_evidence_never_discloses_hidden_or_stale_target_identities() {
    use playmat_engine::card::FaceDown;
    use playmat_engine::state::{StackItem, Target};
    use std::sync::Arc;

    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    let spell = game.create_obj(db.get("Fatal Push").unwrap(), 0, Zone::Stack);
    let hand = game.create_obj(db.get("Swamp").unwrap(), 0, Zone::Hand);
    let private = db.get("Monastery Swiftspear").unwrap();
    let face_down = game.create_obj(Arc::new(private.face_down(FaceDown::Manifest)), 0, Zone::Library);
    game.move_to(face_down, Zone::Battlefield);
    let anonymous = game.obj_mut(face_down);
    anonymous.face_down = true;
    anonymous.face_up = Some(private);
    let stale = game.create_obj(db.get("Island").unwrap(), 0, Zone::Library);
    game.move_to(stale, Zone::Battlefield);
    let earlier = game.obj(stale).zcc;
    game.move_to(stale, Zone::Graveyard);
    let mut item = StackItem::spell(spell, 0);
    item.targets = vec![vec![Target::Obj(hand), Target::Obj(face_down), Target::Obj(stale), Target::Player(1)]];
    item.target_zcc = vec![vec![game.obj(hand).zcc, game.obj(face_down).zcc, earlier, 0]];
    Arc::make_mut(&mut game.stack).push(item);

    let later = serde_json::to_value(Observation::current(&game, 1, 0, 0, false, None,
        &BTreeMap::new(), &BTreeMap::new(), None)).unwrap();
    let public = &later["stack"][0]["targets"];
    assert_eq!(public, &json!([
        {"type":"card", "zone":"battlefield", "controller":"opponent"},
        {"type":"player", "player":"self"},
    ]));
}

#[test]
fn mana_source_label_describes_unambiguous_basic_payment() {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    let source = game.create_obj(db.get("Swamp").unwrap(), 0, Zone::Library);
    game.move_to(source, Zone::Battlefield);
    let payment = OptionView::new(&game, 0, "mana", 0, Answer::Obj(source), None);
    let public = serde_json::to_value(payment).unwrap();
    assert_eq!(public["ability_text"], "{T}: Add {B}.");
    let other = OptionView::new(&game, 0, "priority", 0, Answer::Obj(source), None);
    assert!(serde_json::to_value(other).unwrap().get("ability_text").is_none());
}

#[test]
fn colorless_production_is_visible_from_the_mana_ability_and_matchable_by_rules() {
    use playmat_engine::card::{AbilityDef, CardDef};
    use std::sync::Arc;

    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    let battlefield = |game: &mut Game, card: Arc<CardDef>| {
        let id = game.create_obj(card, 0, Zone::Library);
        game.move_to(id, Zone::Battlefield);
        id
    };
    let mutavault = battlefield(&mut game, db.get("Mutavault").unwrap());
    let field = battlefield(&mut game, db.get("Field of Ruin").unwrap());
    let mut decorative = (*db.get("Mutavault").unwrap()).clone();
    decorative.name = "Land with no mana ability".into();
    decorative.abilities = vec![AbilityDef::PlayLandAbility];
    let decorative = battlefield(&mut game, Arc::new(decorative));
    let options = [mutavault, field, decorative].into_iter().enumerate().map(|(index, id)| {
        OptionView::new(&game, 0, "mana", index, Answer::Obj(id), None)
    }).collect::<Vec<_>>();
    let rendered = serde_json::to_value(&options).unwrap();
    for option in &rendered.as_array().unwrap()[..2] {
        assert_eq!(option["battlefield"]["produces"], json!(["C"]));
        assert_eq!(option["ability_text"], "{T}: Add {C}.");
    }
    assert_eq!(rendered[2]["battlefield"]["produces"], json!([]));
    let colorless: ruleset::Response = serde_json::from_value(json!({
        "type":"choose", "battlefield":{"produces_all":["C"]}, "pick":"first"
    })).unwrap();
    assert_eq!(colorless.select(&options, "mana").unwrap().answer, Answer::Obj(mutavault));
    assert_eq!(colorless.matching(&options, &ruleset::CardGroups::new()).len(), 2);

    let mut restricted = Game::new(2, 0);
    restricted.turn = 3;
    restricted.active = Some(0);
    restricted.step = Some(Step::PrecombatMain);
    let qarsi = battlefield(&mut restricted, db.get("Qarsi Deceiver").unwrap());
    let shadowspear = restricted.create_obj(db.get("Shadowspear").unwrap(), 0, Zone::Library);
    restricted.move_to(shadowspear, Zone::Hand);
    let view = Observation::current(&restricted, 0, 0, 0, false, None,
        &BTreeMap::new(), &BTreeMap::new(), None);
    assert_eq!(view.battlefield[0].produces, ["C"]);
    assert!(!rules::playable(&restricted, 0).contains(&shadowspear));
    assert!(!restricted.obj(qarsi).tapped);
    battlefield(&mut restricted, db.get("Mutavault").unwrap());
    assert!(rules::playable(&restricted, 0).contains(&shadowspear));
}

#[test]
fn mana_prompt_reports_mox_colors_and_respects_the_current_spending_purpose() {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.active = Some(0);
    game.priority = Some(0);
    let add = |game: &mut Game, name, zone| {
        let id = game.create_obj(db.get(name).unwrap(), 0, Zone::Library);
        game.move_to(id, zone);
        id
    };
    let mox = add(&mut game, "Mox Amber", Zone::Battlefield);
    let legend = add(&mut game, "Tinybones, the Pickpocket", Zone::Battlefield);
    let qarsi = add(&mut game, "Qarsi Deceiver", Zone::Battlefield);
    game.obj_mut(qarsi).sick = false;
    let payment = add(&mut game, "Shadowspear", Zone::Stack);
    game.paying_for.set(Some(payment));
    game.paying_mana = true;
    let query = Query::PlayMana { cost: "{1}".into(), sources: vec![mox, qarsi] };
    let options = |game: &Game| {
        let mut options = decision_options(game, 0, "mana", legal_answers(game, &query), None);
        annotate_spendable_mana(game, 0, &mut options);
        options
    };
    let serialized = |game:&Game| serde_json::to_value(options(game)).unwrap();
    let initial = serialized(&game);
    assert_eq!(initial[0]["battlefield"]["produces"], json!(["W", "U", "B", "R", "G"]));
    assert_eq!(initial[0]["spendable_mana"], json!(["B"]));
    assert_eq!(initial[1]["spendable_mana"], json!([]), "a clickable restricted source cannot fund this spell");
    assert!(initial[2].get("spendable_mana").is_none());

    let greed: ruleset::Rule = serde_json::from_value(rule("mox-for-white", "mana", 10,
        json!({"has_option":{"card":"Mox Amber","spendable_mana_all":["W"]}}),
        json!({"type":"choose","spendable_mana_all":["W"]}))).unwrap();
    greed.response.validate().unwrap();
    let view = Observation::current(&game, 0, 0, 0, false, Some(&query),
        &BTreeMap::new(), &BTreeMap::new(), None);
    assert!(!greed.when.matches(&view, &options(&game), &ruleset::CardGroups::new()));

    let greasefang = add(&mut game, "Greasefang, Okiba Boss", Zone::Battlefield);
    assert_eq!(serialized(&game)[0]["spendable_mana"], json!(["W", "B"]));
    assert!(greed.when.matches(&view, &options(&game), &ruleset::CardGroups::new()));
    assert_eq!(greed.response.select(&options(&game), "mana").unwrap().answer, Answer::Obj(mox));
    let face_down = add(&mut game, "Ainok Survivalist", Zone::Stack);
    game.obj_mut(face_down).face_down = true;
    game.paying_for.set(Some(face_down));
    assert_eq!(serialized(&game)[1]["spendable_mana"], json!(["C"]));

    game.move_to(legend, Zone::Graveyard);
    game.move_to(greasefang, Zone::Graveyard);
    assert_eq!(serialized(&game)[0]["spendable_mana"], json!([]));
    game.paying_mana = false;
    assert!(serialized(&game)[0].get("spendable_mana").is_none());
}

fn can_finish_frozen_mana_payment(spell_name: &str, sources: &[&str], force_first_source: bool, floating_black: u32) -> bool {
    use playmat_engine::card::{Color, Mana};
    use playmat_engine::decide::Passer;

    struct PaymentProbe<'a> {
        db: &'a CardDb,
        spell: ObjId,
        forced_source: Option<ObjId>,
        attempted: bool,
        paid: bool,
        policy: Policy,
    }

    impl Decider for PaymentProbe<'_> {
        fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
            match query {
                Query::Priority { playable } if seat == 0 && !self.attempted && playable.contains(&self.spell) => {
                    self.attempted = true;
                    Answer::Obj(self.spell)
                }
                Query::Priority { .. } => Answer::Bool(false),
                Query::PlayMana { sources, .. } if self.forced_source.is_some_and(|id| sources.contains(&id)) => {
                    Answer::Obj(self.forced_source.take().unwrap())
                }
                _ => {
                    let candidates = legal_answers(game, query);
                    let answer = scoped_fallback(self.db, &mut self.policy, game, seat, query, &candidates);
                    assert!(
                        candidates.is_empty() || candidates.contains(&answer),
                        "the bot must use an offered payment response"
                    );
                    answer
                }
            }
        }

        fn spell_mana_payment(&mut self, _game: &Game, _seat: Seat, spell: ObjId, _cost: &ManaCost, paid: bool) {
            if spell == self.spell {
                self.paid = paid;
            }
        }

        fn stop_after(&mut self, _game: &Game, _step: Step) -> bool {
            true
        }
    }

    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.turn = 3;
    game.active = Some(0);
    game.step = Some(Step::PrecombatMain);
    let spell = game.create_obj(db.get(spell_name).unwrap(), 0, Zone::Library);
    game.move_to(spell, Zone::Hand);
    let mut first_source = None;
    for name in sources {
        let source = game.create_obj(db.get(name).unwrap(), 0, Zone::Library);
        rules::put_onto_battlefield(&mut game, &mut Passer, source, 0);
        game.obj_mut(source).tapped = false;
        game.obj_mut(source).sick = false;
        first_source.get_or_insert(source);
    }
    let target = game.create_obj(db.get("Monastery Swiftspear").unwrap(), 1, Zone::Library);
    rules::put_onto_battlefield(&mut game, &mut Passer, target, 1);
    let player = game.player_mut(0);
    player.mana_pool = Mana::of(Color::B, floating_black);
    player.mana_stock = player.mana_pool;
    let mut probe = PaymentProbe {
        db: &db,
        spell,
        forced_source: first_source.filter(|_| force_first_source),
        attempted: false,
        paid: false,
        policy: Policy::version(2),
    };
    rules::play_from_priority(&mut game, &mut probe, 3);
    assert!(probe.attempted, "the spell must have been payable in the initial position");
    probe.paid
}

#[test]
fn bot_can_pay_strategic_betrayal_from_both_floating_black_mana() {
    assert!(can_finish_frozen_mana_payment("Strategic Betrayal", &[], false, 2));
}

#[test]
fn bot_preserves_whites_when_a_dual_land_is_chosen_first() {
    for (spell, sources) in [
        ("Voice of Resurgence", &["Brushland", "Forest"][..]),
        ("Voice of Resurgence", &["Razorverge Thicket", "Llanowar Elves"][..]),
        ("Aven Interrupter", &["Starting Town", "Plains", "Elvish Mystic"][..]),
    ] {
        assert!(can_finish_frozen_mana_payment(spell, sources, true, 0), "{spell} must be payable with {sources:?}");
    }
}

#[test]
fn bot_does_not_pick_rockface_villages_restricted_red_to_pay_a_spell() {
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.active = Some(0);
    game.priority = Some(0);
    let rockface = game.create_obj(db.get("Rockface Village").unwrap(), 0, Zone::Library);
    game.move_to(rockface, Zone::Battlefield);
    let spell = game.create_obj(db.get("Burst Lightning").unwrap(), 0, Zone::Stack);
    std::sync::Arc::make_mut(&mut game.stack).push(playmat_engine::state::StackItem::spell(spell, 0));
    game.paying_for.set(Some(spell));
    game.mana_ability_payment = Some(ManaCost::parse("{1}").unwrap());
    let abilities: Vec<_> = game.obj(rockface).def.abilities.iter().enumerate()
        .filter(|(_, ability)| ability.mana().is_some())
        .map(|(index, _)| index).collect();
    let query = Query::ChooseAbility { source: rockface, abilities };
    let mut policy = Policy::version(2);
    let candidates = legal_answers(&game, &query);
    let Answer::Ability(_, index) = scoped_fallback(&db, &mut policy, &game, 0, &query, &candidates) else {
        panic!("expected an offered mana ability");
    };
    assert!(game.obj(rockface).def.abilities[index].mana().unwrap().colorless > 0,
        "the land's creature-only color cannot pay for Burst Lightning");
}
#[test]
fn teferi_can_choose_two_distinct_copies_without_a_repeat_guard_or_stop_after_one() {
    let teferi = "Teferi, Hero of Dominaria";
    let loyalty = playmat_engine::cards().get(teferi).unwrap().abilities.iter().position(|ability| {
        ability.activated().is_some_and(|(rule, _, _, _, _)| rule.contains("Draw a card"))
    }).unwrap();
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("play-land", "priority", 100, json!({}), json!({"type":"choose","action_kind":"play_land","pick":"first"})),
        rule("cast-teferi", "priority", 90, json!({}), json!({"type":"choose","card":teferi,"zone":"hand"})),
        rule("activate-teferi", "priority", 80, json!({}), json!({"type":"choose","card":teferi,"zone":"battlefield"})),
        rule("draw-and-untap", "ability", 100, json!({"source_card":teferi}), json!({"type":"choose","index":loyalty})),
        rule("untap-own-dual", "target", 100, json!({"source_card":teferi}),
            json!({"type":"choose","card":"Hallowed Fountain","battlefield":{"controller":"self","tapped":true},"pick":"first"})),
        rule("pass", "priority", 0, json!({}), json!({"type":"pass"})),
    ]);
    request["seed"] = json!(17);
    request["turn_cap"] = json!(13);
    request["decks"][0]["main"] = json!({"Hallowed Fountain":45,"Teferi, Hero of Dominaria":15});
    request["rulesets"][1]["rules"] = json!([rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}))]);

    let result = simulate(request.clone());
    let all = result["decisions"].as_array().unwrap();
    let consecutive = all.windows(2).find(|pair| {
        pair.iter().all(|row| row["decision"] == "target" && row["observation"]["source_card"] == teferi) &&
        pair[0]["chosen"]["card"] == "Hallowed Fountain" &&
        pair[0]["options"].as_array().unwrap().iter().filter(|option| option["card"] == "Hallowed Fountain").count() >= 2
    }).expect("T5 Teferi should offer two separate copies of Hallowed Fountain");
    assert_eq!(consecutive[1]["rule_id"], "untap-own-dual", "the second copy must follow the rule without guard substitution");
    assert_eq!(consecutive[1]["guarded"], false);
    assert_eq!(consecutive[1]["chosen"]["card"], "Hallowed Fountain");
    let offered_duals = |row: &serde_json::Value| row["options"].as_array().unwrap()
        .iter().filter(|option| option["card"] == "Hallowed Fountain").count();
    assert_eq!(offered_duals(&consecutive[1]) + 1, offered_duals(&consecutive[0]));

    let stop = rule("untap-one", "target", 200, json!({"source_card":teferi,"selection":{"kind":"untap_permanents","selected_count_at_least":1,"selected_count_at_most":1}}),
        json!({"type":"decline"}));
    request["rulesets"][0]["rules"].as_array_mut().unwrap().push(stop);
    let result = simulate(request);
    let confirmation = result["decisions"].as_array().unwrap().windows(2)
        .find(|prompts| prompts.iter().all(|row| row["rule_id"] == "untap-one"))
        .expect("both raw confirmation prompts can finish at one land");
    assert!(confirmation.iter().all(|row| row["guarded"] == false && row["chosen"]["type"] == "decline"));
    let finish = &confirmation[0];
    assert_eq!(finish["observation"]["selection"]["selected_count"], 1);
    assert_eq!(finish["observation"]["selection"]["minimum"], 0);
    assert_eq!(finish["observation"]["selection"]["maximum"], 2);
    assert_eq!(finish["observation"]["selection"]["selected"], json!([
        {"kind":"card","card":"Hallowed Fountain","controller":"self","zone":"battlefield"}
    ]));
    assert_eq!(finish["chosen"]["type"], "decline");
}

#[test]
fn duplicate_public_mana_sources_keep_distinct_permanent_ids_across_prompts() {
    let cards = playmat_engine::cards();
    let mut game = Game::new(2, 42);
    game.step = Some(Step::PrecombatMain);
    let add = |game: &mut Game, name, seat, zone| {
        let id = game.create_obj(cards.get(name).unwrap(), seat, Zone::Library);
        game.move_to(id, zone);
        id
    };
    let hidden_hand = add(&mut game, "Swamp", 1, Zone::Hand);
    let hidden_permanent = add(&mut game, "Coralhelm Guide", 1, Zone::Battlefield);
    game.obj_mut(hidden_permanent).face_down = true;
    let first = add(&mut game, "Deserted Beach", 0, Zone::Battlefield);
    let second = add(&mut game, "Deserted Beach", 0, Zone::Battlefield);
    let mut refs = CombatReferences::default();
    let visible = |game: &Game, refs: &CombatReferences, ids: &[ObjId]| {
        let options = decision_options(game, 0, "mana", ids.iter().copied().map(Answer::Obj).collect(), Some(refs));
        serde_json::to_value(options).unwrap()
    };
    refs.observe(&game);
    let initial = visible(&game, &refs, &[first, second, hidden_hand, hidden_permanent]);
    let first_id = initial[0]["battlefield"]["permanent_id"].as_u64().expect("first public copy has an identity");
    let second_id = initial[1]["battlefield"]["permanent_id"].as_u64().expect("second public copy has an identity");
    assert_ne!(first_id, second_id);
    assert_eq!([first_id, second_id], [1, 2], "private objects do not shift the public identities");
    assert!(initial[2]["battlefield"].is_null());
    assert!(initial[2]["card"].is_null());
    assert!(initial[3]["battlefield"]["permanent_id"].is_null());
    assert!(initial[3]["card"].is_null());

    game.step = Some(Step::PostcombatMain);
    refs.observe(&game);
    let next = visible(&game, &refs, &[second, first]);
    assert_eq!(next[0]["battlefield"]["permanent_id"], second_id);
    assert_eq!(next[1]["battlefield"]["permanent_id"], first_id);
    assert_ne!(initial[0]["id"], next[1]["id"]);

    game.move_to(first, Zone::Exile);
    refs.observe(&game);
    assert!(visible(&game, &refs, &[first])[0]["battlefield"].is_null());
    game.move_to(first, Zone::Battlefield);
    refs.observe(&game);
    let returned = visible(&game, &refs, &[first, second]);
    let returned_id = returned[0]["battlefield"]["permanent_id"].as_u64().expect("return makes a new public permanent");
    assert_ne!(returned_id, first_id);
    assert_ne!(returned_id, second_id);
    assert_eq!(returned[1]["battlefield"]["permanent_id"], second_id);
}

fn assert_land_animation_mana_source(
    land_name: &str,
    alternative: Option<&str>,
    floating: playmat_engine::card::Mana,
    preserves_land: bool,
) {
    use playmat_engine::card::CardType;

    struct Animate<'a> {
        db: &'a CardDb,
        land: ObjId,
        ability: usize,
        attempted: bool,
        last_source: Option<ObjId>,
        policy: Policy,
    }

    impl Decider for Animate<'_> {
        fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
            match query {
                Query::Priority { playable } if seat == 0 && !self.attempted && playable.contains(&self.land) => {
                    self.attempted = true;
                    Answer::PriorityAbility(self.land, self.ability)
                }
                Query::Priority { .. } => Answer::Bool(false),
                _ => {
                    let candidates = legal_answers(game, query);
                    let answer = scoped_fallback(self.db, &mut self.policy, game, seat, query, &candidates);
                    if matches!(query, Query::PlayMana { .. }) {
                        self.last_source = if let Answer::Obj(id) = answer { Some(id) } else { None };
                    }
                    answer
                }
            }
        }

        fn stop_after(&mut self, _game: &Game, _step: Step) -> bool {
            true
        }
    }

    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.turn = 8;
    game.active = Some(0);
    game.step = Some(Step::PrecombatMain);
    let land = game.create_obj(db.get(land_name).unwrap(), 0, Zone::Library);
    game.move_to(land, Zone::Battlefield);
    let external = alternative.map(|name| {
        let id = game.create_obj(db.get(name).unwrap(), 0, Zone::Library);
        game.move_to(id, Zone::Battlefield);
        id
    });
    let ability = game.obj(land).def.abilities.iter().position(|ability| {
        ability.activated().is_some_and(|(rule, _, _, _, _)| rule.contains("becomes a"))
    }).expect("land has an animation ability");
    let player = game.player_mut(0);
    player.mana_pool = floating;
    player.mana_stock = floating;
    let mut bot = Animate {
        db: &db, land, ability, attempted: false, last_source: None, policy: Policy::version(2),
    };

    rules::play_from_priority(&mut game, &mut bot, 8);

    assert!(bot.attempted);
    let expected_source = if preserves_land { external.unwrap() } else { land };
    assert_eq!(bot.last_source, Some(expected_source), "{land_name}, alternative: {alternative:?}");
    assert!(game.has_type(land, CardType::Creature));
    assert!(game.has_type(land, CardType::Land));
    assert_eq!(game.obj(land).tapped, !preserves_land);
    if let Some(external) = external {
        assert_eq!(game.obj(external).tapped, preserves_land);
    }
}

#[test]
fn restless_anchorage_can_pay_its_own_animation_when_other_lands_lack_the_owed_color() {
    use playmat_engine::card::{Color, Mana};

    for (color, external, preserves_land) in [
        (Color::W, "Petrified Hamlet", false),
        (Color::U, "Island", false),
        (Color::W, "Island", true),
    ] {
        let floating = Mana { colorless: 1, ..Mana::of(color, 1) };
        assert_land_animation_mana_source("Restless Anchorage", Some(external), floating, preserves_land);
    }
}

#[test]
fn mutavault_can_tap_for_its_own_animation_and_preserves_itself_when_possible() {
    use playmat_engine::card::Mana;

    assert_land_animation_mana_source("Mutavault", None, Mana::default(), false);
    assert_land_animation_mana_source("Mutavault", Some("Swamp"), Mana::default(), true);
}

#[test]
fn manabase_records_own_turn_draws_entry_state_and_permanent_options() {
    let keep = rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"}));
    for pay_life in [false, true] {
        let mut request = game_request(vec![keep.clone(), rule(
            "shock", "yes_no", 100, json!({"source_card":"Steam Vents","enter_untapped_life":2}),
            json!({"type":"choose","value":pay_life}),
        )]);
        request["record_manabase"] = json!(true);
        request["native_replay"] = json!(pay_life);
        request["first"] = json!(0);
        request["turn_cap"] = json!(5);
        request["decks"][0]["main"] = json!({"Steam Vents":60});
        request["decks"][1]["main"] = json!({"Swamp":60});
        request["rulesets"][1]["rules"] = json!([keep.clone()]);
        let response = simulate(request.clone());
        let decisions = response["decisions"].as_array().unwrap();
        let observations: Vec<_> = decisions.iter().filter_map(|d| {
            let obs = d["observation"].get("manabase")?;
            assert_eq!(d["decision"], "priority");
            assert_eq!(d["step"], "PRECOMBAT_MAIN");
            assert_eq!(d["observation"]["your_turn"], true);
            (d["seat"] == 0 && obs["own_turn"] == 3).then_some(obs)
        }).collect();
        let just_drawn = observations.first().expect("own turn 3 snapshot before the land drop");
        assert_eq!(just_drawn["opening_lands"], 7);
        assert_eq!(just_drawn["lands_drawn"], 2);
        assert_eq!(just_drawn["lands_seen"], 9);
        assert_eq!(just_drawn["land_cards_seen"], json!({"Steam Vents":9}));
        assert_eq!(just_drawn["land_cards_drawn"], json!({"Steam Vents":2}));
        assert_eq!(just_drawn["lands_played"], 2);
        assert_eq!(just_drawn["sources"].as_array().unwrap().len(), 2);

        let after_land = observations.iter().find(|obs| obs["lands_played"] == 3).unwrap();
        assert_eq!(after_land["lands_entered_untapped"], if pay_life { 3 } else { 0 });
        let sources = after_land["sources"].as_array().unwrap();
        assert_eq!(sources.len(), if pay_life { 3 } else { 2 });
        for source in sources {
            assert_eq!(source["card"], "Steam Vents");
            assert_eq!(source["options"], json!([
                {"mana":[0,1,0,0,0,0],"restriction":"unrestricted"},
                {"mana":[0,0,0,1,0,0],"restriction":"unrestricted"},
            ]));
        }
        assert_eq!(after_land["coverage"], "exact");
        assert_eq!(after_land["pool"], json!({"W":0,"U":0,"B":0,"R":0,"G":0,"C":0}));

        request["record_manabase"] = json!(false);
        let plain = simulate(request);
        let mut normalized = response;
        for d in normalized["decisions"].as_array_mut().unwrap() {
            d["observation"].as_object_mut().unwrap().remove("manabase");
        }
        assert_eq!(plain, normalized, "evidence must not affect decisions or results");
    }
}

#[test]
fn manabase_keeps_black_duals_distinct_and_reports_colorless_restrictions_and_omissions() {
    use playmat_engine::card::{Color, Mana};
    let db = playmat_engine::cards();
    let mut game = Game::new(2, 0);
    game.active = Some(0);
    game.step = Some(Step::PrecombatMain);
    game.events = Some(Vec::new());
    game.player_mut(0).mana_pool = Mana::of(Color::R, 1);
    let mut trace = ManaBaseTrace::after_mulligan(&game, 0);
    let add = |game: &mut Game, name: &str| {
        let id = game.create_obj(db.get(name).unwrap(), 0, Zone::Library);
        game.move_to(id, Zone::Battlefield);
        id
    };
    add(&mut game, "Blood Crypt");
    add(&mut game, "Godless Shrine");
    let initial = serde_json::to_value(trace.observe(&game, 0)).unwrap();
    assert_eq!(initial["sources"].as_array().unwrap().len(), 2);
    assert_eq!(initial["sources"][0]["options"].as_array().unwrap().len(), 2);
    assert_eq!(initial["sources"][1]["options"].as_array().unwrap().len(), 2);
    assert_eq!(initial["pool"]["R"], 1);
    game.player_mut(0).mana_pool = Mana::default();

    let swamp = add(&mut game, "Swamp");
    game.obj_mut(swamp).tapped = true;
    add(&mut game, "Mutavault");
    let third = serde_json::to_value(trace.observe(&game, 0)).unwrap();
    assert_eq!(third["sources"].as_array().unwrap().len(), 3);
    assert_eq!(third["sources"][2], json!({
        "card":"Mutavault", "options":[{"mana":[0,0,0,0,0,1],"restriction":"unrestricted"}],
    }));

    add(&mut game, "Sulfurous Springs");
    let village = add(&mut game, "Rockface Village");
    let choices = serde_json::to_value(trace.observe(&game, 0)).unwrap();
    assert_eq!(choices["sources"][3]["options"], json!([
        {"mana":[0,0,0,0,0,1],"restriction":"unrestricted"},
        {"mana":[0,0,1,0,0,0],"restriction":"unrestricted"},
        {"mana":[0,0,0,1,0,0],"restriction":"unrestricted"},
    ]));
    assert_eq!(choices["sources"][4]["options"], json!([
        {"mana":[0,0,0,0,0,1],"restriction":"unrestricted"},
        {"mana":[0,0,0,1,0,0],"restriction":"creature_spell"},
    ]));
    assert_eq!(choices["coverage"], "exact");
    assert!(trace.observe(&game, 0).is_none(), "avoid storing unchanged observations");

    struct ChooseBlack;
    impl Decider for ChooseBlack {
        fn answer(&mut self, _: &Game, _: Seat, _: &Query) -> Answer {
            Answer::Text("Black".into())
        }
    }
    let citadel = game.create_obj(db.get("Sunken Citadel").unwrap(), 0, Zone::Library);
    rules::put_onto_battlefield(&mut game, &mut ChooseBlack, citadel, 0);
    game.obj_mut(citadel).tapped = false;
    let with_citadel = serde_json::to_value(trace.observe(&game, 0)).unwrap();
    assert_eq!(with_citadel["sources"][5]["options"], json!([
        {"mana":[0,0,1,0,0,0],"restriction":"unrestricted"},
        {"mana":[0,0,2,0,0,0],"restriction":"land_ability"},
    ]));

    game.player_mut(0).life = 1;
    let low_life = trace.observe(&game, 0).map_or(with_citadel, |obs| serde_json::to_value(obs).unwrap());
    assert_eq!(low_life["sources"][3]["options"], json!([
        {"mana":[0,0,0,0,0,1],"restriction":"unrestricted"},
    ]), "the free activation survives, the lethal colored activations do not qualify");
    assert_eq!(low_life["unsupported_sources"], json!(["Sulfurous Springs"]));
    assert_eq!(low_life["coverage"], "partial");
    game.player_mut(0).life = 20;

    game.player_mut(0).conditional_pool.push((Mana::of(Color::R, 1), village, 2));
    add(&mut game, "Fabled Passage");
    let partial = serde_json::to_value(trace.observe(&game, 0)).unwrap();
    assert_eq!(partial["unsupported_sources"], json!(["Fabled Passage", "restricted_mana_pool"]));
    assert_eq!(partial["pool"]["R"], 0);
    assert_eq!(partial["coverage"], "partial");
}

#[test]
fn sol_ac_101_prioritizes_offered_group_members_with_ranked_land_context() {
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("land", "priority", 100, json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true}),
            json!({"type":"choose","card_group":"mana-base","action_kind":"play_land","pick":"group_order",
                "rank":[{"when":{"battlefield_count":{"filter":{"type":"land","controller":"self"},"at_most":2}},
                         "option":{"card_group":"fastlands","action_kind":"play_land"}}]})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["decks"][0]["main"] = json!({"Brushland":15,"Temple Garden":15,"Starting Town":15,"Razorverge Thicket":15});
    request["rulesets"][0]["card_groups"] = json!({
        "mana-base":["Brushland","Temple Garden","Starting Town","Razorverge Thicket"],
        "fastlands":["Razorverge Thicket"],
    });
    request["turn_cap"] = json!(9);
    let game = simulate(request);
    let decisions = game["decisions"].as_array().unwrap();
    let first = decisions.iter().find(|row| row["rule_id"] == "land").expect("land rule selected");
    assert_eq!(first["chosen"]["card"], "Razorverge Thicket");
    assert_eq!(first["preference"]["rank"], 1);
    assert_eq!(first["preference"]["card_group"], "mana-base");
    assert_eq!(first["preference"]["group_position"], 4);
    assert!(first["options"].as_array().unwrap().iter().any(|option| option["card"] == "Brushland"));
    let late = decisions.iter().find(|row| row["rule_id"] == "land" && row["turn"] == 7)
        .expect("fourth land play");
    assert_eq!(late["chosen"]["card"], "Brushland");
    assert_eq!(late["preference"]["group_position"], 1);
    assert!(late["preference"].get("rank").is_none());
}

#[test]
fn sol_ac_102_rejects_invalid_group_definitions_and_references() {
    let db = playmat_engine::cards();
    let request = game_request(vec![rule("land", "priority", 100,
        json!({"has_option":{"card_group":"missing"}}),
        json!({"type":"choose","card_group":"lands","pick":"group_order"}))]);
    let mut ruleset = request["rulesets"][0].clone();
    ruleset["card_groups"] = json!({"lands":["Brushland","Brushland"]});
    let validate = |ruleset: &serde_json::Value| {
        handle(&db, &json!({"validate_ruleset":ruleset}).to_string(), &mut Vec::new()).err().unwrap()
    };
    let repeated = validate(&ruleset);
    assert!(repeated.contains("lands") && repeated.contains("duplicate"), "{repeated}");
    ruleset["card_groups"] = json!({"lands":["Brushland"]});
    let missing = validate(&ruleset);
    assert!(missing.contains("missing") && missing.contains("unknown"), "{missing}");
}

#[test]
fn sol_ac_103_casts_after_manland_commitment_or_before_accelerator_mana() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let count = |group: &str| json!({"battlefield_count":{"filter":{
        "card_group":group,"controller":"opponent","type":"creature"
    },"at_least":1}});
    let group = |name: &str| json!({"type":"choose","card_group":name,"controller":"opponent","pick":"group_order"});
    let push = json!({"type":"choose","card_group":"cheap-removal","action_kind":"cast_spell","pick":"group_order"});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("land", "priority", 500, main.clone(), json!({"type":"choose","card":"Swamp","pick":"first"})),
        rule("mana-immediate", "priority", 400, count("accelerators"), push.clone()),
        rule("land-committed", "priority", 350, count("manlands"), push),
        rule("mana-target", "target", 400, json!({"source_card":"Fatal Push"}), group("accelerators")),
        rule("land-target", "target", 350, json!({"source_card":"Fatal Push"}), group("manlands")),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["rulesets"][0]["card_groups"] = json!({
        "cheap-removal":["Fatal Push"],"accelerators":["Elvish Mystic"],"manlands":["Mutavault"],
    });
    request["rulesets"][1]["rules"] = json!([
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("land", "priority", 500, main.clone(), json!({"type":"choose","action_kind":"play_land","pick":"first"})),
        rule("elf", "priority", 400, main, json!({"type":"choose","card":"Elvish Mystic","pick":"first"})),
        rule("animate", "priority", 300, json!({"your_turn":true,"step":"BEGIN_COMBAT","stack_empty":true,
            "battlefield_count":{"filter":{"controller":"self","card":"Mutavault","type":"creature"},"at_most":0}
        }), json!({"type":"choose","card":"Mutavault","action_kind":"activate_ability","pick":"first"})),
        rule("pay-with-forest", "mana", 300, json!({"source_card":"Mutavault"}),
            json!({"type":"choose","card":"Forest","pick":"first"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["decks"][0]["main"] = json!({"Swamp":40,"Fatal Push":20});
    request["decks"][1]["main"] = json!({"Forest":30,"Mutavault":30});
    request["turn_cap"] = json!(12);
    let game = simulate(request.clone());
    let decisions = game["decisions"].as_array().unwrap();
    assert!(!decisions.iter().any(|row| row["rule_id"] == "mana-immediate"));
    let wait = decisions.iter().find(|row| row["seat"] == 0 && row["rule_id"] == "wait"
        && row["observation"]["stack"].as_array().unwrap().iter().any(|item| item["kind"] == "ability" && item["card"] == "Mutavault"))
        .expect("wait while the animation ability is pending");
    let cast = decisions.iter().find(|row| row["rule_id"] == "land-committed").expect("Push after animation");
    assert_eq!(cast["step"], "BEGIN_COMBAT");
    assert!(wait["id"].as_u64().unwrap() < cast["id"].as_u64().unwrap());
    let push_targets = |rows: &[serde_json::Value], card| rows.iter().any(|row| {
        row["observation"]["stack"].as_array().unwrap().iter().any(|item| {
            item["card"] == "Fatal Push" && item["targets"].as_array().is_some_and(|targets| {
                targets.iter().any(|target| target["card"] == card)
            })
        })
    });
    assert!(push_targets(decisions, "Mutavault"));

    request["decks"][1]["main"] = json!({"Forest":30,"Elvish Mystic":30});
    let game = simulate(request);
    let decisions = game["decisions"].as_array().unwrap();
    let elf = decisions.iter().find(|row| row["rule_id"] == "mana-immediate").expect("immediate accelerator removal");
    assert_eq!(elf["step"], "PRECOMBAT_MAIN");
    assert!(push_targets(decisions, "Elvish Mystic"));
    assert!(!decisions.iter().any(|row| row["rule_id"] == "land-committed"));
}

#[test]
fn sol_ac_104_recognizes_a_public_spell_target_beneath_a_trigger() {
    let primary = json!({"your_turn":true,"step":"PRECOMBAT_MAIN","stack_empty":true});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("land", "priority", 500, primary.clone(), json!({"type":"choose","card":"Swamp","pick":"first"})),
        rule("respond", "priority", 400, json!({
            "stack_has":{"controller":"opponent","kind":"spell","card_group":"burn",
                "target":{"type":"player","player":"self"}},
            "stack_top":{"controller":"opponent","kind":"ability","card":"Soul-Scar Mage"},
        }), json!({"type":"choose","card":"Fatal Push","pick":"first"})),
        rule("target-mage", "target", 400, json!({"source_card":"Fatal Push"}),
            json!({"type":"choose","card":"Soul-Scar Mage","controller":"opponent","pick":"first"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["rulesets"][0]["card_groups"] = json!({"burn":["Play with Fire"]});
    request["rulesets"][1]["rules"] = json!([
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("land", "priority", 500, primary.clone(), json!({"type":"choose","card":"Mountain","pick":"first"})),
        rule("mage", "priority", 400, json!({"all":[primary.clone(),{"battlefield_count":{
            "filter":{"card":"Soul-Scar Mage","controller":"self"},"at_most":0
        }}]}), json!({"type":"choose","card":"Soul-Scar Mage","pick":"first"})),
        rule("burn", "priority", 300, json!({"all":[primary,{"battlefield_count":{
            "filter":{"card":"Soul-Scar Mage","controller":"self"},"at_least":1
        }}]}), json!({"type":"choose","card":"Play with Fire","pick":"first"})),
        rule("target-player", "target", 400, json!({"source_card":"Play with Fire"}),
            json!({"type":"choose","player":"opponent"})),
        rule("wait", "priority", 10, json!({}), json!({"type":"pass"})),
    ]);
    request["decks"][0]["main"] = json!({"Swamp":40,"Fatal Push":20});
    request["decks"][1]["main"] = json!({"Mountain":35,"Soul-Scar Mage":10,"Play with Fire":15});
    request["turn_cap"] = json!(7);
    let game = simulate(request);
    let decisions = game["decisions"].as_array().unwrap();
    let response = decisions.iter().find(|row| row["rule_id"] == "respond").expect("spell found under prowess");
    assert_eq!(response["chosen"]["card"], "Fatal Push");
    let stack = response["observation"]["stack"].as_array().unwrap();
    assert_eq!(stack.first().unwrap()["card"], "Play with Fire");
    assert_eq!(stack.last().unwrap()["card"], "Soul-Scar Mage");
    assert_eq!(stack.first().unwrap()["targets"][0], json!({"type":"player","player":"self"}));
}

#[test]
fn sol_ac_105_switches_strategy_only_at_the_assigned_anchor() {
    let main = json!({"your_turn":true,"step":"PRECOMBAT_MAIN"});
    let mut request = game_request(vec![
        rule("keep", "mulligan", 100, json!({}), json!({"type":"keep"})),
        rule("mountain", "priority", 100, main.clone(),
             json!({"type":"choose","action_kind":"play_land","card":"Mountain","pick":"first"})),
    ]);
    request["decks"][0]["main"] = json!({"Mountain":30,"Swamp":30});
    request["turn_cap"] = json!(7);
    let original = simulate(request.clone());
    let baseline = original["decisions"].as_array().unwrap();
    let at = baseline.iter().position(|row| row["rule_id"] == "mountain" && row["turn"] == 3
        && row["options"].as_array().unwrap().iter().any(|option| option["card"] == "Swamp"))
        .expect("second turn land options");
    request["strategy_override"] = json!({"decision_id": baseline[at]["id"], "seat": 0, "ruleset": {
        "id":"red", "version":"candidate", "archetype":"burn", "rules":[
            rule("swamp", "priority", 100, main,
                json!({"type":"choose","action_kind":"play_land","card":"Swamp","pick":"first"})),
        ],
    }});
    let result = simulate(request.clone());
    let actual = result["decisions"].as_array().unwrap();
    assert_eq!(actual[..at], baseline[..at]);
    assert_eq!(actual[at]["rule_id"], "swamp");
    assert_eq!(actual[at]["chosen"]["card"], "Swamp");
    assert_eq!(result["strategy_override_applied"], true);
    assert!(original.get("strategy_override_applied").is_none());

    request["strategy_override"]["decision_id"] = json!(9999);
    let missed = simulate(request);
    assert_eq!(missed["status"], "error");
    assert_eq!(missed["strategy_override_applied"], false);
}
