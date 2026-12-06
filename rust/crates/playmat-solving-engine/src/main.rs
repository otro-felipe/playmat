mod challenge;
mod manabase;
mod native_replay;
mod observation;
mod ruleset;

#[cfg(test)]
mod challenge_tests;

#[cfg(test)]
mod stack_mana_tests;

#[cfg(test)]
mod tests;

use manabase::ManaBaseTrace;
use native_replay::{Capture, NativeReplay};
use observation::{
    hand_names, visible_name, CombatDamageRecipient, CombatDamageView, CombatReferences, Observation,
    OptionView, PublicCard,
};
use playmat_ai::duel::{new_duel, Deck};
use playmat_ai::{
    mulligan,
    policy::{Policy, Repeats},
};
use playmat_engine::card::{CardDb, ManaCost};
use playmat_engine::decide::{Answer, Decider, Query};
use playmat_engine::rules;
use playmat_engine::state::{EventKind, Game, ObjId, OrderedSelection, Seat, SelectionKind, Step, Target, Zone};
use ruleset::{Preference, Profile, Response, Ruleset};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, BufRead, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};

#[derive(Deserialize)]
struct GameRequest {
    seed: i64,
    first: Seat,
    decks: [DeckList; 2],
    rulesets: [Ruleset; 2],
    archetypes: [String; 2],
    #[serde(default)]
    open_archetypes: bool,
    #[serde(default)]
    prior_seen: [Vec<String>; 2],
    turn_cap: u32,
    #[serde(default, rename = "override")]
    decision_override: Option<DecisionOverride>,
    strategy_override: Option<StrategyOverride>,
    #[serde(default = "trace_enabled")]
    trace: bool,
    #[serde(default)]
    record_manabase: bool,
    #[serde(default)]
    native_replay: bool,
    #[serde(default)]
    native_replay_stream: bool,
    #[serde(default)]
    native_replay_live: bool,
    #[serde(default)]
    native_replay_spectator: bool,
    native_replay_id: Option<String>,
    native_replay_names: Option<[String; 2]>,
}

fn trace_enabled() -> bool {
    true
}

#[derive(Deserialize)]
struct DeckList {
    main: BTreeMap<String, usize>,
    #[serde(default)]
    sideboard: BTreeMap<String, usize>,
    #[serde(default)]
    companion: Option<String>,
}

impl DeckList {
    fn for_engine(&self, db: &CardDb, seat: Seat) -> Result<Deck, String> {
        for (name, count) in self.main.iter().chain(self.sideboard.iter()) {
            if *count == 0 || *count > 250 {
                return Err(format!("seat {seat}: invalid quantity of '{name}'"));
            }
            if !playmat_engine::is_verified(name) || db.get(name).is_none() {
                return Err(format!(
                    "seat {seat}: '{name}' is outside the Rust verified card pool"
                ));
            }
        }
        let count: usize = self.main.values().sum();
        if !(7..=250).contains(&count) || self.sideboard.values().sum::<usize>() > 15 {
            return Err(format!("seat {seat}: unsupported deck size"));
        }
        if let Some(companion) = &self.companion {
            if companion != "Yorion, Sky Nomad" {
                return Err(format!("seat {seat}: unsupported declared companion '{companion}'"));
            }
            if count < 80 || !self.sideboard.contains_key(companion) {
                return Err(format!("seat {seat}: Yorion requires 80 main cards and a sideboard copy as companion"));
            }
        }
        Ok(Deck {
            name: format!("Seat {seat}"),
            cards: self
                .main
                .iter()
                .flat_map(|(name, count)| std::iter::repeat_n(name.clone(), *count))
                .collect(),
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DecisionOverride {
    decision_id: usize,
    #[serde(rename = "then")]
    response: Response,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StrategyOverride {
    decision_id: usize,
    seat: Seat,
    ruleset: Ruleset,
}

#[derive(Default, Serialize)]
struct HandHistory {
    initial_7: Vec<String>,
    kept_pre_bottom: Vec<String>,
    kept_post_bottom: Vec<String>,
    mulligan_draws: Vec<Vec<String>>,
}

#[derive(Serialize)]
struct PolicyExclusion {
    card: String,
    reason: &'static str,
}

#[derive(Serialize)]
struct DecisionRecord {
    id: usize,
    seat: Seat,
    decision: &'static str,
    rule_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preference: Option<Preference>,
    turn: u32,
    step: &'static str,
    observation: Observation,
    options: Vec<OptionView>,
    chosen: OptionView,
    fallback: bool,
    excluded_by: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    policy_exclusions: Vec<PolicyExclusion>,
    overridden: bool,
    guarded: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum SpellManaPaymentStatus {
    Paid,
    Canceled,
}

#[derive(Serialize)]
struct SpellManaPaymentRecord {
    id: usize,
    seat: Seat,
    turn: u32,
    step: &'static str,
    status: SpellManaPaymentStatus,
    card: Option<String>,
    mana_cost: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    priority_decision_id: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_mana_decision_id: Option<usize>,
}

struct SpellPrompt {
    decision_id: usize,
    seat: Seat,
    card: ObjId,
    zcc: u32,
    stack_depth: usize,
}

#[derive(Serialize)]
struct GameResponse {
    status: &'static str,
    winner: Option<Seat>,
    turns: u32,
    seen: [Vec<String>; 2],
    profiles: [Profile; 2],
    hands: [HandHistory; 2],
    decisions: Vec<DecisionRecord>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    spell_mana_payments: Vec<SpellManaPaymentRecord>,
    decision_count: usize,
    override_applied: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    strategy_override_applied: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    native_replay: Option<NativeReplay>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct GamePlayer<'a> {
    db: &'a CardDb,
    first: Seat,
    rulesets: [Ruleset; 2],
    declared: [Option<String>; 2],
    played: [BTreeMap<String, PublicCard>; 2],
    revealed: [BTreeMap<String, PublicCard>; 2],
    combat_references: CombatReferences,
    event_cursor: usize,
    mulligans: [usize; 2],
    policies: [Policy; 2],
    repeats: Repeats,
    decisions: Vec<DecisionRecord>,
    spell_mana_payments: Vec<SpellManaPaymentRecord>,
    manabase: Option<ManaBaseTrace>,
    next_payment_id: usize,
    priority_prompt: Option<SpellPrompt>,
    mana_prompt: Option<SpellPrompt>,
    next_id: usize,
    decision_override: Option<DecisionOverride>,
    strategy_override: Option<StrategyOverride>,
    override_applied: bool,
    strategy_override_applied: Option<bool>,
    error: Option<String>,
    trace: bool,
    human: Option<&'a mut dyn challenge::HumanSeat>,
    native_replay: Option<Capture<'a>>,
    native_replay_live: bool,
}

const MAX_DECISIONS: usize = 25_000;
const MAX_PUBLIC_NAMES: usize = 12;
const MAX_NAME_OPTIONS: usize = 24;

impl GamePlayer<'_> {
    fn capture(&mut self, game: &Game, kind: &'static str, decision_id: Option<usize>) {
        if let Some(capture) = &mut self.native_replay {
            if let Err(error) = capture.frame(game, kind, decision_id) {
                self.error.get_or_insert_with(|| format!("could not write native replay: {error}"));
                self.native_replay = None;
            }
        }
    }

    fn observe_plays(&mut self, game: &Game) {
        if let Some(events) = &game.events {
            // Failed announcements restore a Game snapshot, including its event list.
            // Only read completed plays at the engine's committed trace boundaries.
            let cursor = if self.event_cursor <= events.len() {
                self.event_cursor
            } else {
                0
            };
            for event in &events[cursor..] {
                let Some(acting) = event.player else { continue };
                let id = match (event.kind, event.source, event.target) {
                    (EventKind::Cast, _, Some(Target::Obj(id)))
                    | (EventKind::Land, Some(id), _) => id,
                    _ => continue,
                };
                let Some(card) = game.objs.get(id.0 as usize) else {
                    continue;
                };
                if !card.face_down && !card.exiled_face_down && !card.token {
                    self.played[game.opponent(acting)]
                        .entry(card.name().to_string())
                        .or_insert_with(|| PublicCard::seen(card.name(), &card.def));
                }
            }
            self.event_cursor = events.len();
        }
    }

    fn observe_reveals(&mut self, game: &Game) {
        for seat in 0..2 {
            let revealed = game
                .revealed
                .iter()
                .flat_map(|group| group.cards.iter().map(|(id, _)| *id));
            let shown = game
                .revealed_hand_choice
                .iter()
                .filter(|choice| choice.chooser == seat)
                .flat_map(|choice| choice.shown.iter().copied());
            for id in revealed.chain(shown) {
                let card = game.obj(id);
                if card.owner != seat {
                    self.revealed[seat]
                        .entry(card.name().to_string())
                        .or_insert_with(|| PublicCard::seen(card.name(), &card.def));
                }
            }
        }
    }

    fn view(
        &self,
        game: &Game,
        seat: Seat,
        pregame: bool,
        query: Option<&Query>,
    ) -> (Observation, Profile) {
        let mut view = Observation::current(
            game,
            seat,
            self.first,
            self.mulligans[seat],
            pregame,
            query,
            &self.played[seat],
            &self.revealed[seat],
            self.combat_references.during(game),
        );
        let profile = self.rulesets[seat].profile(&view, self.declared[seat].as_deref());
        view.opponent_archetype = profile.archetype.clone();
        view.archetype_basis = profile.basis;
        view.archetype_evidence.clone_from(&profile.evidence);
        (view, profile)
    }

    fn offer_card_names(
        &self, game: &Game, seat: Seat, message: &str, view: &Observation, options: &mut Vec<OptionView>,
    ) {
        if !self.db.iter().next().is_some_and(|card| card.fits_name_question(message).is_some()) {
            return;
        }
        // Keep the old reply first. Options beyond it come only from this seat's evidence or its own rules.
        if let Some(fallback) = options.first_mut() {
            if let Answer::Text(name) = &fallback.answer {
                fallback.card = self.db.get(name).map(|definition| definition.name.clone());
            }
        }
        let name_option = |name: &str, options: &[OptionView]| {
            let definition = self.db.face_for_name_choice(name)?;
            let name = &definition.name;
            if definition.fits_name_question(message) != Some(true)
                || options.iter().any(|option| option.card.as_ref() == Some(name))
            {
                return None;
            }
            let mut option = OptionView::new(game, seat, "choice", options.len(), Answer::Text(name.clone()), None);
            option.card = Some(name.clone());
            Some(option)
        };
        let public_zone = |controller| view.battlefield.iter().chain(&view.graveyard)
            .filter(move |card| card.controller == controller).filter_map(|card| card.card.as_deref());
        let visible = public_zone("opponent")
            .chain(view.seen_opponent.iter().chain(&view.revealed_opponent).map(String::as_str))
            .chain(public_zone("self"));
        let public_limit = options.len() + MAX_PUBLIC_NAMES;
        for name in visible {
            if let Some(option) = name_option(name, options) {
                options.push(option);
                if options.len() == public_limit {
                    break;
                }
            }
        }

        for rule in self.rulesets[seat].rules.iter().filter(|rule| rule.decision == "choice") {
            let Some(option) = rule.response.named_choice().and_then(|name| name_option(name, options)) else { continue };
            options.push(option);
            // A rule may ask whether its own exact name is a legal option.
            if !rule.when.matches(view, options, &self.rulesets[seat].card_groups) {
                options.pop();
            } else if options.len() == MAX_NAME_OPTIONS {
                break;
            }
        }
    }

    fn offer_combat_damage(
        &self, game: &Game, seat: Seat, id: usize, query: &Query, view: &Observation,
        options: &mut Vec<OptionView>,
    ) {
        let Query::MultiAmount { source: Some(source), items, defaults, .. } = query else { return };
        if items.is_empty() {
            return;
        }
        let Some(source) = self.combat_references.permanent(game, seat, *source) else { return };
        let Some(recipients) = items.iter()
            .map(|&item| self.combat_references.permanent(game, seat, item)).collect::<Option<Vec<_>>>()
        else { return };
        let assignment = |amounts: &[i32]| CombatDamageView {
            source: source.clone(),
            recipients: recipients.iter().cloned().zip(amounts.iter().copied())
                .map(|(permanent, amount)| CombatDamageRecipient { permanent, amount }).collect(),
        };
        if let Some(default) = options.first_mut() {
            default.combat_damage = Some(assignment(defaults));
        }
        if seat == 0 && self.human.is_some() {
            return;
        }
        let make_option = |response: &Response, options: &[OptionView]| {
            let amounts = response.requested_combat_damage()?;
            if rules::multi_amount_legality(game, query, &amounts) != Some(true) {
                return None;
            }
            let answer = Answer::Text(amounts.iter().map(i32::to_string).collect::<Vec<_>>().join(" "));
            if options.iter().any(|option| option.answer == answer) {
                return None;
            }
            let mut option = OptionView::new(game, seat, "multi_amount", options.len(), answer, None);
            option.combat_damage = Some(assignment(&amounts));
            Some(option)
        };
        for rule in self.rulesets[seat].rules.iter().filter(|rule| rule.decision == "multi_amount") {
            if let Some(option) = make_option(&rule.response, options) {
                options.push(option);
                if !rule.when.matches(view, options, &self.rulesets[seat].card_groups) {
                    options.pop();
                }
            }
        }
        if let Some(replacement) = self.decision_override.as_ref().filter(|replacement| replacement.decision_id == id) {
            if let Some(option) = make_option(&replacement.response, options) {
                options.push(option);
            }
        }
    }

    fn choose(
        &mut self,
        game: &Game,
        seat: Seat,
        decision: &'static str,
        query: Option<&Query>,
        answers: Vec<Answer>,
        fallback: Answer,
        policy_exclusions: Vec<PolicyExclusion>,
    ) -> Answer {
        if self.stopped() || self.next_id > MAX_DECISIONS {
            self.error
                .get_or_insert_with(|| "decision limit reached".into());
            return Answer::Stop;
        }
        let id = self.next_id;
        self.next_id += 1;
        if self.strategy_override.as_ref().is_some_and(|candidate| candidate.decision_id == id) {
            let candidate = self.strategy_override.take().expect("strategy override at this prompt");
            if candidate.seat != seat {
                self.error = Some(format!("strategy override at prompt {id} reached a different seat"));
                return Answer::Stop;
            }
            self.rulesets[seat] = candidate.ruleset;
            self.strategy_override_applied = Some(true);
        }
        let capture_frame = decision != "priority" || answers.len() > 1 || !policy_exclusions.is_empty();
        self.combat_references.observe(game);
        let (mut view, _) = self.view(game, seat, query.is_none(), query);
        let references = Some(&self.combat_references);
        let mut options = decision_options(game, seat, decision, answers, references);
        if matches!(query, Some(Query::PlayMana { .. })) {
            annotate_spendable_mana(game, seat, &mut options);
        }
        let legacy_parity_options = (matches!(query, Some(Query::YesNo { .. }))
            && game.mana_value_parity_chooser == Some(seat)).then(|| options.clone());
        let decision = if legacy_parity_options.is_some() {
            for option in &mut options {
                if let Answer::Bool(odd) = option.answer {
                    option.kind = "text";
                    option.value = Some(serde_json::json!(if odd { "odd" } else { "even" }));
                }
            }
            "choice"
        } else {
            decision
        };
        if let Some(Query::Choice { message, choices }) = query {
            if choices.is_empty() {
                self.offer_card_names(game, seat, message, &view, &mut options);
            }
        }
        if let Some(query @ Query::MultiAmount { .. }) = query {
            self.offer_combat_damage(game, seat, id, query, &view, &mut options);
        }
        if let Some(human) = self.human.as_mut().filter(|_| seat == 0) {
            // The human client already opens the ability picker for a card click.
            options.retain(|option| !matches!(option.answer, Answer::PriorityAbility(_, _)));
            let prompt = match query {
                Some(Query::YesNo { message } | Query::Choice { message, .. }) => Some(message.as_str()),
                _ => None,
            };
            return match options.as_slice() {
                [] => fallback,
                [only] => only.answer.clone(),
                _ => match human.choose(game, id, decision, &view, &options, prompt) {
                    Ok(answer) => answer,
                    Err(error) => { self.error = Some(error); Answer::Stop }
                },
            };
        }
        let mut excluded = BTreeSet::new();
        let mut excluded_by = Vec::new();
        let mut applied_rule = None;
        let mut preference = None;
        let groups = &self.rulesets[seat].card_groups;
        let mut proposed = None;
        let mut overridden = false;
        if let Some(replacement) = self
            .decision_override
            .as_ref()
            .filter(|replacement| replacement.decision_id == id)
        {
            if let Err(error) = replacement.response.validate_with_groups(groups) {
                self.error = Some(error);
                return Answer::Stop;
            }
            let Some((option, selected_preference)) = replacement.response
                .select_ranked(&options, decision, &view, &options, groups)
                .or_else(|| legacy_parity_options.as_ref().and_then(|legacy| {
                    replacement.response.select_ranked(legacy, "yes_no", &view, legacy, groups)
                })) else {
                self.error = Some(format!(
                    "decision override at prompt {id} is illegal or ambiguous"
                ));
                return Answer::Stop;
            };
            proposed = Some(option.answer.clone());
            preference = selected_preference;
            overridden = true;
        } else {
            for rule in &self.rulesets[seat].rules {
                let rule_options = match rule.decision.as_str() {
                    prompt if prompt == decision => &options,
                    "yes_no" => match &legacy_parity_options {
                        Some(legacy) => legacy,
                        None => continue,
                    },
                    _ => continue,
                };
                if !rule.when.matches(&view, rule_options, groups) || rule.response.is_defer() {
                    continue;
                }
                if rule.response.is_exclude() {
                    if decision != "priority" {
                        continue;
                    }
                    let before = excluded.len();
                    excluded.extend(
                        rule.response
                            .matching(&options, groups)
                            .into_iter()
                            .filter(|option| matches!(option.answer, Answer::Obj(_) | Answer::PriorityAbility(_, _)))
                            .flat_map(|matched| options.iter().filter(move |option| {
                                match (&matched.answer, &option.answer) {
                                    (Answer::Obj(id), Answer::Obj(other) | Answer::PriorityAbility(other, _)) => id == other,
                                    (Answer::PriorityAbility(id, _), Answer::Obj(other)) => id == other,
                                    _ => matched.id == option.id,
                                }
                            }))
                            .map(|option| option.id.as_str()),
                    );
                    if excluded.len() > before {
                        excluded_by.push(rule.id.clone());
                    }
                } else if let Some((option, selected_preference)) = rule.response.select_ranked(
                    rule_options.iter().filter(|option| !excluded.contains(option.id.as_str())),
                    &rule.decision,
                    &view,
                    rule_options,
                    groups,
                ) {
                    proposed = Some(option.answer.clone());
                    applied_rule = Some(rule.id.clone());
                    preference = selected_preference;
                    break;
                }
            }
        }

        let selected_fallback = proposed.is_none();
        let allowed: Vec<_> = options
            .iter()
            .filter(|option| !excluded.contains(option.id.as_str()))
            .collect();
        let chosen = proposed.unwrap_or_else(|| {
            if allowed.iter().any(|option| option.answer == fallback)
                || allowed.is_empty()
                || decision == "choice"
            {
                fallback
            } else if decision == "priority" {
                let playable: Vec<_> = allowed
                    .iter()
                    .filter_map(|option| match option.answer {
                        Answer::Obj(id) => Some(id),
                        _ => None,
                    })
                    .collect();
                self.policies[seat].priority(game, seat, &playable)
            } else {
                allowed[0].answer.clone()
            }
        });
        let guarded = if let Some(query) = query {
            let answers: Vec<_> = allowed.iter().map(|option| option.answer.clone()).collect();
            guard_response(&mut self.repeats, game, seat, query, &chosen, &answers)
        } else {
            chosen.clone()
        };
        if overridden && guarded != chosen {
            self.error = Some(format!(
                "decision override at prompt {id} failed the repeated-answer guard"
            ));
            return Answer::Stop;
        }
        self.override_applied |= overridden;
        if matches!(query, Some(Query::Priority { .. })) {
            self.policies[seat].played(&guarded);
        }
        if guarded == Answer::Stop {
            self.error = Some(format!("no engine answer at prompt {id} ({decision})"));
        }
        // A human's challenge sees the bot's visible decisions as they happen, with the same record a replay keeps.
        let bot_step = capture_frame && seat == 1 && self.human.is_some();
        if self.trace || bot_step {
            if matches!(query, Some(Query::Priority { .. })) && game.active == Some(seat)
                && game.step == Some(Step::PrecombatMain)
            {
                view.manabase = self.manabase.as_mut().and_then(|trace| trace.observe(game, seat));
            }
            let choice = options
                .iter()
                .find(|option| option.answer == guarded)
                .cloned()
                .unwrap_or_else(|| {
                    OptionView::new(game, seat, decision, options.len(), guarded.clone(), references)
                });
            let changed = guarded != chosen;
            let record = DecisionRecord {
                id,
                seat,
                decision,
                rule_id: if changed { None } else { applied_rule },
                preference: if changed { None } else { preference },
                turn: game.turn,
                step: view.step,
                observation: view,
                options,
                chosen: choice,
                fallback: selected_fallback || changed,
                excluded_by,
                policy_exclusions,
                overridden,
                guarded: changed,
            };
            if bot_step {
                let sent = serde_json::to_value(&record).map_err(|error| error.to_string())
                    .and_then(|record| self.human.as_mut().map_or(Ok(()), |human| human.step(game, Some(record))));
                if let Err(error) = sent {
                    self.error.get_or_insert(error);
                    return Answer::Stop;
                }
            }
            // without tracing, the record went to the human's seat only
            if self.trace {
                if self.native_replay_live {
                    if let Some(capture) = &mut self.native_replay {
                        if let Err(error) = capture.decision(&record) {
                            self.error.get_or_insert_with(|| format!("could not stream decision: {error}"));
                            self.native_replay = None;
                        }
                    }
                } else {
                    self.decisions.push(record);
                }
            }
        }
        if capture_frame {
            self.capture(game, "decision", Some(id));
        }
        guarded
    }

    fn mulligan(&mut self, game: &mut Game, hands: &mut [HandHistory; 2]) {
        let order = [self.first, 1 - self.first];
        let mut kept = [false; 2];
        while !kept.iter().all(|value| *value) && !self.stopped() {
            let mut going = Vec::new();
            for seat in order {
                if kept[seat] {
                    continue;
                }
                let mut options = vec![Answer::Bool(false)];
                if self.mulligans[seat] < 7 {
                    options.push(Answer::Bool(true));
                }
                let fallback = Answer::Bool(mulligan::rule_wants(game, seat, self.mulligans[seat]));
                let chosen = self.choose(game, seat, "mulligan", None, options, fallback, Vec::new());
                if chosen == Answer::Bool(true) {
                    going.push(seat);
                } else {
                    kept[seat] = true;
                }
            }
            for seat in going {
                self.mulligans[seat] += 1;
                mulligan::redraw(game, seat);
                hands[seat].mulligan_draws.push(hand_names(game, seat));
            }
        }
        for seat in order {
            hands[seat].kept_pre_bottom = hand_names(game, seat);
            for _ in 0..self.mulligans[seat] {
                if self.stopped() {
                    return;
                }
                let options = game
                    .player(seat)
                    .hand
                    .iter()
                    .copied()
                    .map(Answer::Obj)
                    .collect();
                let fallback = Answer::Obj(mulligan::rule_bottom(game, seat));
                match self.choose(game, seat, "bottom", None, options, fallback, Vec::new()) {
                    Answer::Obj(id) => mulligan::put_on_bottom(game, seat, id),
                    _ => return,
                }
            }
            hands[seat].kept_post_bottom = hand_names(game, seat);
            game.player_mut(seat).drawn = 0;
        }
    }
}

impl Decider for GamePlayer<'_> {
    fn answer(&mut self, game: &Game, seat: Seat, query: &Query) -> Answer {
        self.observe_reveals(game);
        let filtered;
        let mut policy_exclusions = Vec::new();
        let automated = seat != 0 || self.human.is_none();
        let selection = untap_selection(game, seat).filter(|_| automated);
        let query = match (query, selection) {
            (Query::Priority { playable }, _) if automated => {
                let trace = self.trace;
                let playable = self.policies[seat].playable_with_payment_vetoes(game, seat, playable, |id| {
                    if trace {
                        if let Some(name) = visible_name(game, seat, id) {
                            policy_exclusions.push(PolicyExclusion { card: name.to_owned(), reason: "terminal_mana_payment" });
                        }
                    }
                });
                filtered = Query::Priority { playable };
                &filtered
            }
            (Query::Target { players, objs, required }, Some(selection)) => {
                // Humans can click an existing selection to remove it. Bots can add a distinct
                // permanent or confirm the current selection.
                let full = selection.selected.len() >= selection.maximum;
                let objs = objs.iter().copied().filter(|id| {
                    !full && !selection.selected.contains(&Target::Obj(*id))
                }).collect();
                filtered = Query::Target { players: players.clone(), objs, required: *required };
                &filtered
            }
            _ => query,
        };
        let decision = decision_name(query);
        let mut candidates = legal_answers(game, query);
        if let Query::Blockers { creatures } = query {
            if automated && rules::complete_partial_block(game, seat, creatures).is_some() {
                candidates.retain(|answer| *answer != Answer::Bool(true));
            }
        }
        let fallback = scoped_fallback(
            self.db,
            &mut self.policies[seat],
            game,
            seat,
            query,
            &candidates,
        );
        if matches!(query, Query::Choice { choices, .. } if choices.is_empty())
            && !candidates.contains(&fallback)
        {
            candidates.push(fallback.clone());
        }
        let decision_id = self.next_id;
        let chosen = self.choose(game, seat, decision, Some(query), candidates, fallback, policy_exclusions);
        if self.trace && self.next_id > decision_id && !self.stopped() {
            match query {
                Query::Priority { .. } => {
                    self.mana_prompt = None;
                    self.priority_prompt = match chosen {
                        Answer::Obj(card) | Answer::Ability(card, _) | Answer::PriorityAbility(card, _) => Some(SpellPrompt {
                            decision_id,
                            seat,
                            card,
                            zcc: game.obj(card).zcc + 1,
                            stack_depth: game.stack.len(),
                        }),
                        _ => None,
                    };
                }
                Query::PlayMana { .. } if !game.paying_ability.get() => {
                    if let Some((card, stack_depth)) = game.paying_for.get().zip(game.unpaid).filter(|&(card, depth)| {
                        game.stack.get(depth).is_some_and(|item| item.card == card && item.ability.is_none())
                    }) {
                        self.mana_prompt = Some(SpellPrompt {
                            decision_id,
                            seat,
                            card,
                            zcc: game.obj(card).zcc,
                            stack_depth,
                        });
                    }
                }
                _ => {}
            }
        }
        chosen
    }

    fn traced(&mut self, game: &Game) {
        self.priority_prompt = None;
        self.mana_prompt = None;
        self.observe_plays(game);
        self.observe_reveals(game);
        self.capture(game, "state", None);
        if let Some(human) = self.human.as_mut() {
            if let Err(error) = human.step(game, None) {
                self.error.get_or_insert(error);
            }
        }
    }

    fn spell_mana_payment(&mut self, game: &Game, seat: Seat, spell: ObjId, cost: &ManaCost, paid: bool) {
        if !self.trace {
            return;
        }
        // Match the exact announced object before the engine can roll back its zone change.
        // A spell cast by another action or effect can have no linked priority decision.
        let matches = |prompt: &SpellPrompt| prompt.seat == seat && prompt.card == spell
            && prompt.zcc == game.obj(spell).zcc && Some(prompt.stack_depth) == game.unpaid;
        let priority_decision_id = self.priority_prompt.take_if(|prompt| matches(prompt)).map(|prompt| prompt.decision_id);
        let last_mana_decision_id = self.mana_prompt.take_if(|prompt| matches(prompt)).map(|prompt| prompt.decision_id);
        let record = SpellManaPaymentRecord {
            id: self.next_payment_id,
            seat,
            turn: game.turn,
            step: game.step.map_or("", Step::name),
            status: if paid { SpellManaPaymentStatus::Paid } else { SpellManaPaymentStatus::Canceled },
            card: visible_name(game, seat, spell).map(str::to_owned),
            mana_cost: rules::unpaid_text(cost),
            priority_decision_id,
            last_mana_decision_id,
        };
        self.next_payment_id += 1;
        if let Some(capture) = self.native_replay.as_mut().filter(|_| self.native_replay_live) {
            if let Err(error) = capture.spell_mana_payment(&record) {
                self.error.get_or_insert_with(|| format!("could not stream spell mana payment: {error}"));
                self.native_replay = None;
            }
        } else {
            self.spell_mana_payments.push(record);
        }
    }

    fn stopped(&self) -> bool {
        self.error.is_some()
    }
}

fn decision_name(query: &Query) -> &'static str {
    match query {
        Query::Priority { .. } => "priority",
        Query::PlayMana { .. } => "mana",
        Query::Target { .. } => "target",
        Query::Attackers { .. } => "attackers",
        Query::Blockers { .. } => "blockers",
        Query::BlockTarget { .. } => "block_target",
        Query::Cards { .. } => "cards",
        Query::MultiAmount { .. } => "multi_amount",
        Query::ChooseAbility { .. } => "ability",
        Query::PickTrigger { .. } => "trigger",
        Query::YesNo { .. } => "yes_no",
        Query::ChooseMode { .. } => "mode",
        Query::Amount { .. } => "amount",
        Query::Choice { .. } => "choice",
    }
}

fn untap_selection(game: &Game, seat: Seat) -> Option<&OrderedSelection> {
    game.ordered_selection.as_ref().filter(|selection| {
        selection.chooser == seat && selection.kind == SelectionKind::UntapPermanents
    })
}

fn guard_response(
    repeats: &mut Repeats,
    game: &Game,
    seat: Seat,
    query: &Query,
    chosen: &Answer,
    options: &[Answer],
) -> Answer {
    // Playmat's settle_owed emits this notification once per applied replacement. It discards the reply.
    if matches!(query, Query::Choice { message, choices } if choices.is_empty() && message == "Choose a replacement effect to apply first") {
        return chosen.clone();
    }
    // Crew and Saddle first commit any selected creatures, then finish on a round without new selections.
    // Identical Done replies are legitimate after the power cost is covered.
    if matches!(query, Query::Cards { required: false, .. })
        && *chosen == Answer::Bool(false)
        && game.creature_power_payment.is_some_and(|payment| payment.remaining <= 0)
    {
        return chosen.clone();
    }
    // An automated untap pick adds a distinct permanent or confirms the current selection.
    // Neither answer can stall, even when a second effect on the stack asks the same question.
    if matches!(query, Query::Target { .. }) && untap_selection(game, seat).is_some() {
        return chosen.clone();
    }
    let scope = match query {
        Query::Target { .. } | Query::BlockTarget { .. } => game.target_choice_scope,
        _ => None,
    };
    repeats.guard_in_scope(seat, query, scope, chosen.clone(), options)
}

fn annotate_spendable_mana(game: &Game, seat: Seat, options: &mut [OptionView]) {
    if !options.iter().any(|option| option.card.is_some()) {
        return;
    }
    let Some(sources) = rules::spendable_mana_types(game, seat) else { return };
    for option in options.iter_mut().filter(|option| option.card.is_some()) {
        let Answer::Obj(source) = option.answer else { continue };
        let types = sources.iter().find(|(id, _)| *id == source).map_or([false; 6], |(_, types)| *types);
        option.spendable_mana = Some(observation::MANA_SYMBOLS.into_iter().zip(types)
            .filter_map(|(symbol, allowed)| allowed.then_some(symbol)).collect());
    }
}

fn decision_options(
    game: &Game, seat: Seat, decision: &str, answers: Vec<Answer>, references: Option<&CombatReferences>,
) -> Vec<OptionView> {
    let mut options: Vec<_> = answers.into_iter().enumerate()
        .map(|(i, answer)| OptionView::new(game, seat, decision, i, answer, references))
        .collect();
    if decision != "priority" {
        return options;
    }
    let mut concrete = Vec::new();
    for option in options.iter_mut().filter(|option| option.card.is_some()) {
        let Answer::Obj(id) = option.answer else { continue };
        let actions = rules::priority_actions(game, seat, id);
        if let [(_, only)] = actions.as_slice() {
            option.action_kind = *only;
        } else {
            concrete.extend(actions.into_iter().filter_map(|(index, kind)| kind.map(|kind| (id, index, kind))));
        }
    }
    for (id, index, kind) in concrete {
        let mut option = OptionView::new(game, seat, decision, options.len(), Answer::PriorityAbility(id, index), references);
        option.action_kind = Some(kind);
        if matches!(kind, rules::PriorityActionKind::PlayLand | rules::PriorityActionKind::CastSpell) {
            option.kind = "card";
        }
        if kind == rules::PriorityActionKind::CastSpell {
            if let Some(legacy) = options.iter().find(|candidate| candidate.answer == Answer::Obj(id)) {
                option.additional_costs.clone_from(&legacy.additional_costs);
            }
        }
        options.push(option);
    }
    options
}

fn legal_answers(game: &Game, query: &Query) -> Vec<Answer> {
    let objects = |ids: &[playmat_engine::state::ObjId]| {
        ids.iter().copied().map(Answer::Obj).collect::<Vec<_>>()
    };
    match query {
        Query::Priority { playable } => objects(playable)
            .into_iter()
            .chain([Answer::Bool(false)])
            .collect(),
        Query::PlayMana { sources, cost } => objects(sources)
            .into_iter()
            .chain(game.priority.into_iter().flat_map(|seat| {
                ManaCost::parse(cost).into_iter().flat_map(move |unpaid| {
                    rules::floating_mana_payment_types(game, seat, &unpaid)
                        .into_iter().map(|kind| Answer::ManaType(kind.into()))
                })
            }))
            .chain([Answer::Bool(false)])
            .collect(),
        Query::Target {
            players,
            objs,
            required,
        } => players
            .iter()
            .copied()
            .map(Answer::Player)
            .chain(objects(objs))
            .chain((!*required).then_some(Answer::Bool(false)))
            .collect(),
        Query::Attackers { creatures } => creatures
            .iter()
            .copied()
            .filter(|id| {
                let creature = game.obj(*id);
                creature.attacking.is_none() && creature.attacking_pw.is_none()
            })
            .map(Answer::Obj)
            .chain([Answer::Text("special".into()), Answer::Bool(true)])
            .collect(),
        Query::Blockers { creatures } => objects(creatures)
            .into_iter()
            .chain([Answer::Bool(true)])
            .collect(),
        Query::BlockTarget { attackers } => objects(attackers),
        Query::Cards { objs, required } => objects(objs)
            .into_iter()
            .chain((!*required).then_some(Answer::Bool(false)))
            .collect(),
        Query::MultiAmount { defaults, .. } => vec![Answer::Text(
            defaults
                .iter()
                .map(i32::to_string)
                .collect::<Vec<_>>()
                .join(" "),
        )],
        Query::ChooseAbility { source, abilities } => abilities
            .iter()
            .map(|index| Answer::Ability(*source, *index))
            .collect(),
        Query::PickTrigger { count, .. } => (0..*count).map(Answer::Trigger).collect(),
        Query::YesNo { .. } => vec![Answer::Bool(false), Answer::Bool(true)],
        Query::ChooseMode { modes, can_finish } => {
            modes.iter().copied().map(Answer::Mode).chain(can_finish.then_some(Answer::ModeDone)).collect()
        }
        Query::Amount { min, max } => (*min..=(*max).min(min.saturating_add(63)))
            .map(Answer::Int)
            .collect(),
        Query::Choice { choices, .. } => choices.iter().cloned().map(Answer::Text).collect(),
    }
}

fn scoped_fallback(
    db: &CardDb,
    policy: &mut Policy,
    game: &Game,
    seat: Seat,
    query: &Query,
    candidates: &[Answer],
) -> Answer {
    match query {
        Query::Priority { playable } => {
            let visible: Vec<_> = playable
                .iter()
                .copied()
                .filter(|id| visible_name(game, seat, *id).is_some() || game.obj(*id).face_down)
                .collect();
            policy.priority(game, seat, &visible)
        }
        // The upstream quick policy may pick a card name from all objects, including unknown library cards.
        Query::Choice { message, choices } if choices.is_empty() => {
            let name = db
                .iter()
                .filter(|def| def.fits_name_question(message) == Some(true))
                .map(|def| def.name.as_str())
                .min();
            Answer::Text(
                name.unwrap_or_else(|| {
                    if message.contains("creature type") {
                        "Human"
                    } else {
                        ""
                    }
                })
                .to_string(),
            )
        }
        Query::Cards { objs, .. } | Query::Target { objs, .. }
            if objs
                .iter()
                .any(|id| visible_name(game, seat, *id).is_none()) =>
        {
            candidates.first().cloned().unwrap_or(Answer::Stop)
        }
        Query::ChooseAbility { source, abilities }
            if visible_name(game, seat, *source).is_none() =>
        {
            abilities
                .first()
                .map(|index| Answer::Ability(*source, *index))
                .unwrap_or(Answer::Stop)
        }
        Query::YesNo { .. } if rules::ward_mana_unpayable(game, seat) => Answer::Bool(false),
        _ => policy.answer(game, seat, query),
    }
}

fn play<'a>(db: &'a CardDb, request: GameRequest, stream: Option<&'a mut dyn Write>) -> Result<GameResponse, String> {
    play_game(db, request, stream, None)
}

fn play_game<'a>(db: &'a CardDb, mut request: GameRequest, stream: Option<&'a mut dyn Write>,
                 human: Option<&'a mut dyn challenge::HumanSeat>) -> Result<GameResponse, String> {
    if request.native_replay_live && (!request.native_replay_stream || !request.trace || stream.is_none()) {
        return Err("live replay requires the native frame stream and decision tracing".into());
    }
    if request.first > 1 || request.turn_cap == 0 || request.turn_cap > 250 {
        return Err("first must be 0 or 1 and turn_cap must be between 1 and 250".into());
    }
    if let Some(replacement) = &request.decision_override {
        if replacement.decision_id == 0
            || replacement.response.is_defer()
            || replacement.response.is_exclude()
        {
            return Err("override needs a prompt id and a choice".into());
        }
        replacement.response.validate()?;
    }
    for ruleset in &mut request.rulesets {
        ruleset.validate()?;
    }
    if let Some(candidate) = &mut request.strategy_override {
        let original = request.rulesets.get(candidate.seat).ok_or("invalid strategy override seat")?;
        if candidate.decision_id == 0 || candidate.ruleset.id != original.id || candidate.ruleset.archetype != original.archetype {
            return Err("strategy override needs a prompt id and the original ruleset identity and archetype".into());
        }
        candidate.ruleset.validate()?;
    }
    let decks = [
        request.decks[0].for_engine(db, 0)?,
        request.decks[1].for_engine(db, 1)?,
    ];
    let mut game = new_duel(db, [&decks[0], &decks[1]], request.seed, request.first)?;
    for (seat, deck) in request.decks.iter().enumerate() {
        let player = game.player_mut(seat);
        // Ruleset bots need the priority windows that a human client's defaults can skip.
        player.every_priority = true;
        player.sideboard = deck.sideboard.values().sum();
        for (name, count) in &deck.sideboard {
            let def = db
                .get(name)
                .ok_or_else(|| format!("missing sideboard card '{name}'"))?;
            for _ in 0..*count {
                let card = game.create_obj(def.clone(), seat, Zone::Outside);
                let player = game.player_mut(seat);
                player.outside.push(card);
                if deck.companion.as_ref() == Some(name) && player.companion.is_none() {
                    player.companion = Some(card);
                }
            }
        }
    }
    let mut hands = std::array::from_fn(|seat| HandHistory {
        initial_7: hand_names(&game, seat),
        ..HandHistory::default()
    });
    let declared = std::array::from_fn(|seat| {
        request
            .open_archetypes
            .then(|| request.archetypes[1 - seat].clone())
    });
    let played = request.prior_seen.map(|seen| {
        seen.into_iter()
            .filter_map(|name| {
                db.get(&name)
                    .map(|def| (name.clone(), PublicCard::seen(&name, &def)))
            })
            .collect()
    });
    let revealed = std::array::from_fn(|seat| {
        request.decks[1 - seat].companion.iter()
            .filter_map(|name| db.get(name).map(|def| (name.clone(), PublicCard::seen(name, &def))))
            .collect()
    });
    let mut player = GamePlayer {
        db,
        first: request.first,
        rulesets: request.rulesets,
        declared,
        played,
        revealed,
        combat_references: CombatReferences::default(),
        event_cursor: 0,
        mulligans: [0, 0],
        policies: [Policy::version(2), Policy::version(2)],
        repeats: Repeats::default(),
        decisions: Vec::new(),
        spell_mana_payments: Vec::new(),
        manabase: None,
        next_payment_id: 1,
        priority_prompt: None,
        mana_prompt: None,
        next_id: 1,
        decision_override: request.decision_override,
        strategy_override_applied: request.strategy_override.as_ref().map(|_| false),
        strategy_override: request.strategy_override,
        override_applied: false,
        error: None,
        trace: request.trace,
        human,
        native_replay_live: request.native_replay_live,
        native_replay: (request.native_replay || request.native_replay_stream).then(|| Capture::new(
            request.native_replay_id.as_deref().unwrap_or("solving-mtg-replay"),
            request.native_replay_names.unwrap_or_else(|| ["Seat 1".into(), "Seat 2".into()]),
            if request.native_replay_stream { stream } else { None },
            request.native_replay_spectator,
        )),
    };
    player.capture(&game, "opening", None);
    player.mulligan(&mut game, &mut hands);
    player.capture(&game, "state", None);
    game.events = Some(Vec::new());
    if request.trace && request.record_manabase {
        game.record_manabase = true;
        player.manabase = Some(ManaBaseTrace::after_mulligan(&game, request.first));
    }
    if !player.stopped() && rules::opening_hand_actions(&mut game, &mut player, request.first) {
        rules::play_from_priority(&mut game, &mut player, request.turn_cap + 1);
    }
    player.traced(&game);
    if player.decision_override.is_some() && !player.override_applied && player.error.is_none() {
        player.error = Some("the requested decision override was never reached".into());
    }
    if player.strategy_override_applied == Some(false) && player.error.is_none() {
        player.error = Some("the requested strategy override was never reached".into());
    }
    player.capture(&game, "final", None);
    let alive: Vec<_> = (0..2).filter(|seat| !game.player(*seat).lost).collect();
    let status = if player.error.is_some() {
        "error"
    } else if game.over {
        "complete"
    } else if game.turn >= request.turn_cap {
        "turn_limit"
    } else {
        "error"
    };
    if status == "error" && player.error.is_none() {
        player.error = Some("the engine stopped before reaching its turn limit".into());
    }
    let winner = if status == "complete" && alive.len() == 1 {
        alive.first().copied()
    } else {
        None
    };
    let profiles = std::array::from_fn(|seat| player.view(&game, seat, false, None).1);
    Ok(GameResponse {
        status,
        winner,
        turns: game.turn,
        seen: player.played.map(|map| map.into_keys().collect()),
        profiles,
        hands,
        decisions: player.decisions,
        spell_mana_payments: player.spell_mana_payments,
        decision_count: player.next_id - 1,
        override_applied: player.override_applied,
        strategy_override_applied: player.strategy_override_applied,
        native_replay: player.native_replay.map(Capture::finish),
        error: player.error,
    })
}

fn error_response(error: impl std::fmt::Display) -> serde_json::Value {
    serde_json::json!({"status":"error", "winner":null, "turns":0, "seen":[[],[]], "hands":[{},{}], "decisions":[],
        "override_applied":false, "error":error.to_string()})
}

enum Request {
    RulesetValidation { validate_ruleset: Ruleset },
    DeckValidation { validate_deck: DeckList },
    Game(GameRequest),
}

#[derive(Serialize)]
#[serde(untagged)]
enum ProtocolResponse {
    Game(Box<GameResponse>),
    Validation { status: &'static str, valid: bool },
}

fn handle(db: &CardDb, line: &str, output: &mut impl Write) -> Result<ProtocolResponse, String> {
    let value: serde_json::Value = serde_json::from_str(line).map_err(|error| error.to_string())?;
    // Select the request before deserializing it so schema errors name their exact field.
    let request = if let Some(ruleset) = value.get("validate_ruleset") {
        Request::RulesetValidation {
            validate_ruleset: serde_json::from_value(ruleset.clone())
                .map_err(|error| error.to_string())?,
        }
    } else if let Some(deck) = value.get("validate_deck") {
        Request::DeckValidation {
            validate_deck: serde_json::from_value(deck.clone())
                .map_err(|error| error.to_string())?,
        }
    } else {
        Request::Game(serde_json::from_value(value).map_err(|error| error.to_string())?)
    };
    match request {
        Request::Game(game) => Ok(ProtocolResponse::Game(Box::new(play(db, game, Some(output))?))),
        Request::RulesetValidation {
            mut validate_ruleset,
        } => {
            validate_ruleset.validate()?;
            Ok(ProtocolResponse::Validation {
                status: "complete",
                valid: true,
            })
        }
        Request::DeckValidation { validate_deck } => {
            validate_deck.for_engine(db, 0)?;
            Ok(ProtocolResponse::Validation {
                status: "complete",
                valid: true,
            })
        }
    }
}

fn write_json_line(output: &mut impl Write, response: &impl Serialize) -> io::Result<()> {
    serde_json::to_writer(&mut *output, response)?;
    writeln!(output)?;
    output.flush()
}

fn main() -> io::Result<()> {
    let db = playmat_engine::cards();
    // Keep diagnostic locations for the local operator separate from the JSON protocol.
    std::panic::set_hook(Box::new(|panic| {
        if let Some(location) = panic.location() {
            eprintln!(
                "engine panic at {}:{}:{}",
                location.file(),
                location.line(),
                location.column()
            );
        }
        if std::env::var_os("SOLVING_MTG_ENGINE_BACKTRACE").is_some() {
            eprintln!("{}", std::backtrace::Backtrace::force_capture());
        }
    }));
    let stdin = io::stdin();
    let mut output = io::BufWriter::new(io::stdout().lock());
    if std::env::args().nth(1).as_deref() == Some("--challenge") {
        return challenge::run(&db, &mut stdin.lock(), &mut output);
    }
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let result = catch_unwind(AssertUnwindSafe(|| handle(&db, &line, &mut output)));
        match result {
            Ok(Ok(response)) => write_json_line(&mut output, &response)?,
            Ok(Err(error)) => write_json_line(&mut output, &error_response(error))?,
            Err(_) => write_json_line(&mut output, &error_response("playmat engine panicked"))?,
        }
    }
    Ok(())
}
