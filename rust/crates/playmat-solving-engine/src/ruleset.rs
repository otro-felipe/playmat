use crate::observation::{ChoiceContext, CombatDefender, CombatPermanent, Observation, OptionView, PublicCard, SelectionView};
use playmat_engine::{decide::Answer, rules::PriorityActionKind};
use playmat_engine::state::{ExileReduction, ResourceCost, ResourceReason, ResourceStage, SelectionKind};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Deserialize)]
pub struct Ruleset {
    pub id: String,
    pub version: serde_json::Value,
    pub archetype: String,
    pub rules: Vec<Rule>,
    #[serde(default)]
    pub profiles: Vec<ProfileRule>,
}

impl Ruleset {
    pub fn validate(&mut self) -> Result<(), String> {
        if self.id.trim().is_empty() || self.archetype.trim().is_empty() || self.version.is_null() {
            return Err("each ruleset needs an id, version, and archetype".into());
        }
        let mut ids = BTreeSet::new();
        for rule in &self.rules {
            if rule.id.trim().is_empty()
                || rule.title.trim().is_empty()
                || rule.explanation.trim().is_empty()
            {
                return Err("each rule needs an id, title, and explanation".into());
            }
            if !ids.insert(rule.id.as_str()) {
                return Err(format!(
                    "duplicate rule id '{}' in ruleset '{}'",
                    rule.id, self.id
                ));
            }
            if !DECISIONS.contains(&rule.decision.as_str()) {
                return Err(format!(
                    "unsupported decision '{}' in rule '{}'",
                    rule.decision, rule.id
                ));
            }
            rule.response
                .validate()
                .map_err(|error| format!("rule '{}': {error}", rule.id))?;
            rule.when.validate()?;
        }
        for profile in &self.profiles {
            if profile.archetype().trim().is_empty() {
                return Err("each profile needs a nonempty archetype or id".into());
            }
            if profile.when.has_profile_dependency() {
                return Err("a profile cannot depend on another inferred archetype".into());
            }
            profile.when.validate()?;
        }
        self.rules
            .sort_by_key(|rule| std::cmp::Reverse(rule.priority));
        Ok(())
    }

    pub fn profile(&self, view: &Observation, declared: Option<&str>) -> Profile {
        if let Some(name) = declared {
            return Profile {
                archetype: Some(name.to_string()),
                basis: "declared",
                matches: vec![name.to_string()],
                evidence: Vec::new(),
            };
        }
        let mut matches = BTreeSet::new();
        let mut evidence = BTreeSet::new();
        for profile in &self.profiles {
            if profile.when.matches(view, &[]) {
                let mut matched_evidence = BTreeSet::new();
                profile.when.record_evidence(view, &mut matched_evidence);
                if !matched_evidence.is_empty() {
                    matches.insert(profile.archetype().to_string());
                    evidence.extend(matched_evidence);
                }
            }
        }
        let matches: Vec<_> = matches.into_iter().collect();
        let (archetype, basis) = match matches.as_slice() {
            [] => (None, "unknown"),
            [name] => (Some(name.clone()), "inferred"),
            _ => (None, "ambiguous"),
        };
        Profile {
            archetype,
            basis,
            matches,
            evidence: evidence.into_iter().collect(),
        }
    }
}

const DECISIONS: &[&str] = &[
    "mulligan",
    "bottom",
    "priority",
    "target",
    "cards",
    "ability",
    "attackers",
    "blockers",
    "block_target",
    "mode",
    "yes_no",
    "mana",
    "amount",
    "choice",
    "trigger",
    "multi_amount",
];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub title: String,
    pub explanation: String,
    pub decision: String,
    pub priority: i32,
    #[serde(default)]
    pub when: Condition,
    #[serde(rename = "then")]
    pub response: Response,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileRule {
    #[serde(default)]
    id: String,
    #[serde(default)]
    archetype: String,
    #[serde(default, rename = "title")]
    _title: String,
    #[serde(default, rename = "explanation")]
    _explanation: String,
    when: Condition,
}

impl ProfileRule {
    fn archetype(&self) -> &str {
        if self.archetype.is_empty() {
            &self.id
        } else {
            &self.archetype
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Profile {
    pub archetype: Option<String>,
    pub basis: &'static str,
    pub matches: Vec<String>,
    pub evidence: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Condition {
    all: Vec<Condition>,
    any: Option<Vec<Condition>>,
    not: Option<Box<Condition>>,
    step: Option<String>,
    your_turn: Option<bool>,
    on_play: Option<bool>,
    revolt: Option<bool>,
    announcing_x: Option<bool>,
    mana_cost_generic_only: Option<bool>,
    mulligans_at_least: Option<usize>,
    mulligans_at_most: Option<usize>,
    hand_has: Option<String>,
    lands_in_hand_at_least: Option<usize>,
    lands_in_hand_at_most: Option<usize>,
    own_life_at_most: Option<i32>,
    opponent_life_at_most: Option<i32>,
    opponent_hand_count_at_most: Option<usize>,
    stack_empty: Option<bool>,
    stack_top: Option<CardFilter>,
    source_card: Option<String>,
    choice_context: Option<ChoiceFilter>,
    selection: Option<SelectionFilter>,
    enter_untapped_life: Option<i32>,
    opponent_has_played: Option<CardFilter>,
    opponent_has_revealed: Option<CardFilter>,
    opponent_is_archetype: Option<String>,
    battlefield_count: Option<CountFilter>,
    battlefield_power: Option<BattlefieldPowerFilter>,
    graveyard_count: Option<CountFilter>,
    has_option: Option<Selector>,
}

impl Condition {
    fn validate(&self) -> Result<(), String> {
        if let Some(step) = &self.step {
            if playmat_engine::state::Step::parse(step).is_none() && step != "PREGAME" {
                return Err(format!("unknown engine step '{step}'"));
            }
        }
        if self.enter_untapped_life.is_some_and(|life| life <= 0) {
            return Err("enter_untapped_life must be positive".into());
        }
        if let Some(selection) = &self.selection {
            if let (Some(min), Some(max)) = (selection.selected_count_at_least, selection.selected_count_at_most) {
                if min > max {
                    return Err("selection.selected_count_at_least cannot exceed selected_count_at_most".into());
                }
            }
        }
        if let Some(power) = &self.battlefield_power {
            power.validate()?;
        }
        for nested in self
            .all
            .iter()
            .chain(self.any.iter().flatten())
            .chain(self.not.iter().map(Box::as_ref))
        {
            nested.validate()?;
        }
        Ok(())
    }

    fn has_profile_dependency(&self) -> bool {
        self.opponent_is_archetype.is_some()
            || self
                .all
                .iter()
                .chain(self.any.iter().flatten())
                .chain(self.not.iter().map(Box::as_ref))
                .any(Self::has_profile_dependency)
    }

    pub fn matches(&self, view: &Observation, options: &[OptionView]) -> bool {
        self.all
            .iter()
            .all(|condition| condition.matches(view, options))
            && self.any.as_ref().is_none_or(|group| {
                group
                    .iter()
                    .any(|condition| condition.matches(view, options))
            })
            && self
                .not
                .as_ref()
                .is_none_or(|condition| !condition.matches(view, options))
            && self.step.as_ref().is_none_or(|step| step == view.step)
            && self.your_turn.is_none_or(|answer| answer == view.your_turn)
            && self.on_play.is_none_or(|answer| answer == view.on_play)
            && self.revolt.is_none_or(|answer| answer == view.revolt)
            && self.announcing_x.is_none_or(|answer| answer == view.announcing_x.unwrap_or(false))
            && self.mana_cost_generic_only.is_none_or(|generic| {
                view.remaining_mana_cost.as_deref().is_some_and(|cost| {
                    let generic_only = cost.strip_prefix('{').and_then(|c| c.strip_suffix('}'))
                        .and_then(|c| c.parse::<u32>().ok()).is_some_and(|amount| amount > 0);
                    generic == generic_only
                })
            })
            && self
                .mulligans_at_least
                .is_none_or(|count| view.mulligans >= count)
            && self
                .mulligans_at_most
                .is_none_or(|count| view.mulligans <= count)
            && self
                .hand_has
                .as_ref()
                .is_none_or(|card| view.own_hand.contains(card))
            && self
                .lands_in_hand_at_least
                .is_none_or(|count| view.lands_in_hand >= count)
            && self
                .lands_in_hand_at_most
                .is_none_or(|count| view.lands_in_hand <= count)
            && self
                .own_life_at_most
                .is_none_or(|life| view.own_life <= life)
            && self
                .opponent_life_at_most
                .is_none_or(|life| view.opponent_life <= life)
            && self
                .opponent_hand_count_at_most
                .is_none_or(|count| view.opponent_hand_count <= count)
            && self
                .stack_empty
                .is_none_or(|empty| empty == view.stack.is_empty())
            && self
                .stack_top
                .as_ref()
                .is_none_or(|filter| view.stack.last().is_some_and(|card| filter.matches(card)))
            && self
                .source_card
                .as_ref()
                .is_none_or(|name| view.source_card.as_ref() == Some(name))
            && self.choice_context.as_ref().is_none_or(|filter| {
                view.choice_context.as_ref().is_some_and(|context| filter.matches(context))
            })
            && self.selection.as_ref().is_none_or(|filter| {
                view.selection.as_ref().is_some_and(|selection| filter.matches(selection))
            })
            && self
                .enter_untapped_life
                .is_none_or(|life| view.enter_untapped_life == Some(life))
            && self
                .opponent_has_played
                .as_ref()
                .is_none_or(|filter| view.opponent_played.iter().any(|card| filter.matches(card)))
            && self.opponent_has_revealed.as_ref().is_none_or(|filter| {
                view.opponent_revealed
                    .iter()
                    .any(|card| filter.matches(card))
            })
            && self
                .opponent_is_archetype
                .as_ref()
                .is_none_or(|name| view.opponent_archetype.as_ref() == Some(name))
            && self
                .battlefield_count
                .as_ref()
                .is_none_or(|condition| condition.matches(&view.battlefield))
            && self.battlefield_power.as_ref().is_none_or(|condition| condition.matches(view))
            && self
                .graveyard_count
                .as_ref()
                .is_none_or(|condition| condition.matches(&view.graveyard))
            && self
                .has_option
                .as_ref()
                .is_none_or(|selector| options.iter().any(|option| selector.matches(option)))
    }

    fn record_evidence(&self, view: &Observation, found: &mut BTreeSet<String>) {
        for (filter, cards) in [
            (&self.opponent_has_played, &view.opponent_played),
            (&self.opponent_has_revealed, &view.opponent_revealed),
        ] {
            if let Some(filter) = filter {
                found.extend(
                    cards
                        .iter()
                        .filter(|card| filter.matches(card))
                        .filter_map(|card| card.card.clone()),
                );
            }
        }
        for condition in self.all.iter().chain(self.any.iter().flatten()) {
            if condition.matches(view, &[]) {
                condition.record_evidence(view, found);
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectionFilter {
    kind: Option<SelectionKind>,
    selected_count_at_least: Option<usize>,
    selected_count_at_most: Option<usize>,
}

impl SelectionFilter {
    fn matches(&self, selection: &SelectionView) -> bool {
        self.kind.is_none_or(|kind| kind == selection.kind)
            && self.selected_count_at_least.is_none_or(|min| selection.selected_count >= min)
            && self.selected_count_at_most.is_none_or(|max| selection.selected_count <= max)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CountFilter {
    filter: CardFilter,
    at_least: Option<usize>,
    at_most: Option<usize>,
}

impl CountFilter {
    fn matches(&self, cards: &[PublicCard]) -> bool {
        let count = cards
            .iter()
            .filter(|card| self.filter.matches(card))
            .count();
        self.at_least.is_none_or(|min| count >= min) && self.at_most.is_none_or(|max| count <= max)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct BattlefieldPowerFilter {
    filter: CardFilter,
    at_least: Option<u64>,
    at_most: Option<u64>,
    at_least_life_of: Option<LifeOf>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LifeOf {
    #[serde(rename = "self")]
    Own,
    Opponent,
}

impl BattlefieldPowerFilter {
    fn validate(&self) -> Result<(), String> {
        if self.at_least.is_none() && self.at_most.is_none() && self.at_least_life_of.is_none() {
            return Err("battlefield_power needs a bound".into());
        }
        if let (Some(min), Some(max)) = (self.at_least, self.at_most) {
            if min > max {
                return Err("battlefield_power.at_least cannot exceed battlefield_power.at_most".into());
            }
        }
        Ok(())
    }

    fn matches(&self, view: &Observation) -> bool {
        let power: u64 = view.battlefield.iter()
            .filter(|card| self.filter.matches(card))
            .filter_map(|card| card.power)
            .map(|power| power.max(0) as u64)
            .sum();
        self.at_least.is_none_or(|min| power >= min)
            && self.at_most.is_none_or(|max| power <= max)
            && self.at_least_life_of.is_none_or(|side| {
                let life = match side {
                    LifeOf::Own => view.own_life,
                    LifeOf::Opponent => view.opponent_life,
                };
                power >= life.max(0) as u64
            })
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ManaValueParity {
    Even,
    Odd,
}

impl ManaValueParity {
    fn matches(self, value: u32) -> bool {
        (value % 2 == 0) == matches!(self, Self::Even)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CombatPermanentFilter {
    permanent_id: Option<usize>,
    card: Option<String>,
    controller: Option<String>,
}

impl CombatPermanentFilter {
    fn matches(&self, permanent: &CombatPermanent) -> bool {
        self.permanent_id.is_none_or(|id| permanent.permanent_id == id)
            && self.card.as_ref().is_none_or(|name| permanent.card.as_ref() == Some(name))
            && self.controller.as_deref().is_none_or(|side| permanent.controller == side)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum CombatDefenderFilter {
    Player { player: Option<String> },
    Permanent { player: Option<String>, permanent: Option<CombatPermanentFilter> },
}

impl CombatDefenderFilter {
    fn matches(&self, defender: &CombatDefender) -> bool {
        match (self, defender) {
            (Self::Player { player }, CombatDefender::Player { player: actual }) => {
                player.as_deref().is_none_or(|side| side == *actual)
            }
            (
                Self::Permanent { player, permanent },
                CombatDefender::Permanent { player: actual, permanent: object },
            ) => {
                player.as_deref().is_none_or(|side| side == *actual)
                    && permanent.as_ref().is_none_or(|filter| filter.matches(object))
            }
            _ => false,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardFilter {
    card: Option<String>,
    #[serde(rename = "type")]
    card_type: Option<String>,
    controller: Option<String>,
    kind: Option<String>,
    tapped: Option<bool>,
    token: Option<bool>,
    ward: Option<bool>,
    ward_cost: Option<ResourceFilter>,
    mana_value_at_least: Option<u32>,
    mana_value_at_most: Option<u32>,
    mana_value_parity: Option<ManaValueParity>,
    power_at_least: Option<i32>,
    power_at_most: Option<i32>,
    toughness_at_least: Option<i32>,
    toughness_at_most: Option<i32>,
    keywords_all: Option<Vec<String>>,
    produces_all: Option<Vec<String>>,
    permanent_id: Option<usize>,
    attacking: Option<bool>,
    blocked: Option<bool>,
    defender: Option<CombatDefenderFilter>,
    blocking: Option<CombatPermanentFilter>,
    blocked_by: Option<CombatPermanentFilter>,
}

impl CardFilter {
    fn matches(&self, card: &PublicCard) -> bool {
        let combat = card.combat.as_ref();
        self.card
            .as_ref()
            .is_none_or(|name| card.card.as_ref() == Some(name))
            && self
                .card_type
                .as_ref()
                .is_none_or(|name| card.types.iter().any(|ty| ty.eq_ignore_ascii_case(name)))
            && self
                .controller
                .as_ref()
                .is_none_or(|controller| card.controller == controller)
            && self
                .kind
                .as_ref()
                .is_none_or(|kind| card.kind.as_deref() == Some(kind))
            && self.tapped.is_none_or(|tapped| card.tapped == Some(tapped))
            && self.token.is_none_or(|token| card.token == Some(token))
            && self.ward.is_none_or(|ward| card.ward == Some(ward))
            && self.ward_cost.as_ref().is_none_or(|filter| card.ward_costs.iter().any(|cost| filter.matches(cost)))
            && self
                .mana_value_at_least
                .is_none_or(|min| card.mana_value.is_some_and(|value| value >= min))
            && self
                .mana_value_at_most
                .is_none_or(|max| card.mana_value.is_some_and(|value| value <= max))
            && self
                .mana_value_parity
                .is_none_or(|parity| card.mana_value.is_some_and(|value| parity.matches(value)))
            && self.power_at_least.is_none_or(|min| card.power.is_some_and(|value| value >= min))
            && self.power_at_most.is_none_or(|max| card.power.is_some_and(|value| value <= max))
            && self.toughness_at_least.is_none_or(|min| card.toughness.is_some_and(|value| value >= min))
            && self.toughness_at_most.is_none_or(|max| card.toughness.is_some_and(|value| value <= max))
            && self.keywords_all.as_ref().is_none_or(|required| {
                required.iter().all(|keyword| card.keywords.iter().any(|value| value.eq_ignore_ascii_case(keyword)))
            })
            && self
                .produces_all
                .as_ref()
                .is_none_or(|required| required.iter().all(|value| card.produces.contains(value)))
            && self.permanent_id.is_none_or(|id| card.permanent_id == Some(id))
            && self.attacking.is_none_or(|value| {
                card.permanent_id.is_some() && combat.is_some_and(|role| role.attacking) == value
            })
            && self.blocked.is_none_or(|value| combat.and_then(|role| role.blocked) == Some(value))
            && self.defender.as_ref().is_none_or(|filter| {
                combat.and_then(|role| role.defender.as_ref()).is_some_and(|defender| filter.matches(defender))
            })
            && self.blocking.as_ref().is_none_or(|filter| {
                combat.is_some_and(|role| role.blocking.iter().any(|permanent| filter.matches(permanent)))
            })
            && self.blocked_by.as_ref().is_none_or(|filter| {
                combat.is_some_and(|role| role.blocked_by.iter().any(|permanent| filter.matches(permanent)))
            })
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ChoiceFilter {
    reason: Option<ResourceReason>,
    stage: Option<ResourceStage>,
    source_controller: Option<String>,
    affected_card: Option<String>,
    offered_card: Option<String>,
    cost: Option<ResourceFilter>,
}

impl ChoiceFilter {
    fn matches(&self, context: &ChoiceContext) -> bool {
        self.reason.is_none_or(|reason| reason == context.reason)
            && self.stage.is_none_or(|stage| stage == context.stage)
            && self.source_controller.as_deref().is_none_or(|controller| controller == context.source_controller)
            && self.affected_card.as_deref().is_none_or(|card| context.affected_card.as_deref() == Some(card))
            && self.offered_card.as_ref().is_none_or(|card| context.offered_cards.contains(card))
            && self.cost.as_ref().is_none_or(|filter| context.costs.iter().any(|cost| filter.matches(cost)))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ResourceKind {
    Discard,
    Sacrifice,
    Exile,
    Mana,
    PayLife,
    CollectEvidence,
    Alternative,
    Other,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ResourceFilter {
    kind: Option<ResourceKind>,
    amount: Option<i64>,
    mana: Option<String>,
    reduction: Option<ExileReductionFilter>,
}

impl ResourceFilter {
    fn matches(&self, resource: &ResourceCost) -> bool {
        let (kind, amount, mana) = match resource {
            ResourceCost::Discard { amount } => (ResourceKind::Discard, amount.map(|value| value as i64), None),
            ResourceCost::Sacrifice { amount } => (ResourceKind::Sacrifice, amount.map(|value| value as i64), None),
            ResourceCost::Exile { amount, .. } => (ResourceKind::Exile, amount.map(|value| value as i64), None),
            ResourceCost::Mana { mana } => (ResourceKind::Mana, None, Some(mana.as_str())),
            ResourceCost::PayLife { amount } => (ResourceKind::PayLife, amount.map(i64::from), None),
            ResourceCost::CollectEvidence { amount } => (ResourceKind::CollectEvidence, Some(i64::from(*amount)), None),
            ResourceCost::Alternative { .. } => (ResourceKind::Alternative, None, None),
            ResourceCost::Other => (ResourceKind::Other, None, None),
        };
        self.kind.is_none_or(|required| required == kind)
            && self.amount.is_none_or(|required| Some(required) == amount)
            && self.mana.as_deref().is_none_or(|required| Some(required) == mana)
            && self.reduction.as_ref().is_none_or(|filter| {
                matches!(resource, ResourceCost::Exile { reduction: Some(reduction), .. } if filter.matches(reduction))
            })
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ExileReductionFilter {
    announced_x: Option<i32>,
    generic_before_at_least: Option<u32>,
    generic_before_at_most: Option<u32>,
    max_useful_exiles_at_least: Option<usize>,
    generic_saved_at_least: Option<u32>,
    generic_saved_at_most: Option<u32>,
    redundant_cards_at_most: Option<usize>,
}

impl ExileReductionFilter {
    fn matches(&self, reduction: &ExileReduction) -> bool {
        self.announced_x.is_none_or(|x| reduction.announced_x == Some(x))
            && self.generic_before_at_least.is_none_or(|n| reduction.generic_before >= n)
            && self.generic_before_at_most.is_none_or(|n| reduction.generic_before <= n)
            && self.max_useful_exiles_at_least.is_none_or(|n| reduction.max_useful_exiles >= n)
            && self.generic_saved_at_least.is_none_or(|n| reduction.generic_saved.is_some_and(|saved| saved >= n))
            && self.generic_saved_at_most.is_none_or(|n| reduction.generic_saved.is_some_and(|saved| saved <= n))
            && self.redundant_cards_at_most.is_none_or(|n| reduction.redundant_cards.is_some_and(|cards| cards <= n))
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ModeFilter {
    text: Option<String>,
    additional_mana_cost: Option<String>,
    mana_affordable: Option<bool>,
}

impl ModeFilter {
    fn matches(&self, mode: &crate::observation::ModeView) -> bool {
        self.text.as_ref().is_none_or(|text| mode.text.as_ref() == Some(text))
            && self.additional_mana_cost.as_ref().is_none_or(|cost| mode.additional_mana_cost.as_ref() == Some(cost))
            && self.mana_affordable.is_none_or(|affordable| mode.mana_affordable == Some(affordable))
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Selector {
    pub id: Option<String>,
    pub card: Option<String>,
    pub player: Option<String>,
    pub zone: Option<String>,
    pub controller: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub action_kind: Option<PriorityActionKind>,
    pub index: Option<usize>,
    pub value: Option<serde_json::Value>,
    pub battlefield: Option<CardFilter>,
    mode: Option<ModeFilter>,
    mana_affordable: Option<bool>,
    mana_affordable_without_reduction: Option<bool>,
    spendable_mana_all: Option<Vec<String>>,
    additional_cost: Option<ResourceFilter>,
    choice_cost: Option<ResourceFilter>,
    card_type: Option<String>,
    legendary: Option<bool>,
    same_name_on_battlefield_at_least: Option<usize>,
    same_name_on_battlefield_at_most: Option<usize>,
    same_name_on_battlefield_targeted_by_opponent: Option<bool>,
}

impl Selector {
    pub fn matches(&self, option: &OptionView) -> bool {
        (!matches!(option.answer, Answer::PriorityAbility(_, _)) || self.action_kind.is_some() || self.id.is_some())
            && self.id.as_ref().is_none_or(|id| id == &option.id)
            && self.action_kind.is_none_or(|kind| Some(kind) == option.action_kind)
            && self.battlefield.as_ref().is_none_or(|filter| {
                option.battlefield.as_ref().is_some_and(|card| filter.matches(card))
            })
            && self.mode.as_ref().is_none_or(|filter| option.mode.as_ref().is_some_and(|mode| filter.matches(mode)))
            && self.mana_affordable.is_none_or(|value| option.mana_affordable == Some(value))
            && self.mana_affordable_without_reduction.is_none_or(|value| option.mana_affordable_without_reduction == Some(value))
            && self.spendable_mana_all.as_ref().is_none_or(|required| {
                option.spendable_mana.as_ref().is_some_and(|types| required.iter().all(|symbol| types.contains(&symbol.as_str())))
            })
            && self.additional_cost.as_ref().is_none_or(|filter| option.additional_costs.iter().any(|cost| filter.matches(cost)))
            && self.choice_cost.as_ref().is_none_or(|filter| option.choice_cost.as_ref().is_some_and(|cost| filter.matches(cost)))
            && self.card_type.as_ref().is_none_or(|card_type| {
                option.hand.as_ref().is_some_and(|hand| {
                    hand.card_types.iter().any(|kind| kind.eq_ignore_ascii_case(card_type))
                })
            })
            && self.legendary.is_none_or(|legendary| {
                option.hand.as_ref().is_some_and(|hand| hand.legendary == legendary)
            })
            && self.same_name_on_battlefield_at_least.is_none_or(|minimum| {
                option.hand.as_ref().is_some_and(|hand| hand.same_name_on_battlefield >= minimum)
            })
            && self.same_name_on_battlefield_at_most.is_none_or(|maximum| {
                option.hand.as_ref().is_some_and(|hand| hand.same_name_on_battlefield <= maximum)
            })
            && self.same_name_on_battlefield_targeted_by_opponent.is_none_or(|targeted| {
                option.hand.as_ref().is_some_and(|hand| hand.same_name_on_battlefield_targeted_by_opponent == targeted)
            })
            && self
                .card
                .as_ref()
                .is_none_or(|card| Some(card) == option.card.as_ref())
            && self
                .player
                .as_deref()
                .is_none_or(|player| Some(player) == option.player)
            && self
                .zone
                .as_deref()
                .is_none_or(|zone| Some(zone) == option.zone)
            && self
                .controller
                .as_deref()
                .is_none_or(|controller| Some(controller) == option.controller)
            && self.kind.as_deref().is_none_or(|kind| kind == option.kind)
            && self.index.is_none_or(|index| Some(index) == option.index)
            && self
                .value
                .as_ref()
                .is_none_or(|value| option.matches_value(value))
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Response {
    #[serde(rename = "type", alias = "action")]
    kind: String,
    card: Option<String>,
    player: Option<String>,
    zone: Option<String>,
    controller: Option<String>,
    action_kind: Option<PriorityActionKind>,
    index: Option<usize>,
    value: Option<serde_json::Value>,
    battlefield: Option<CardFilter>,
    mode: Option<ModeFilter>,
    mana_affordable: Option<bool>,
    mana_affordable_without_reduction: Option<bool>,
    spendable_mana_all: Option<Vec<String>>,
    additional_cost: Option<ResourceFilter>,
    choice_cost: Option<ResourceFilter>,
    card_type: Option<String>,
    legendary: Option<bool>,
    same_name_on_battlefield_at_least: Option<usize>,
    same_name_on_battlefield_at_most: Option<usize>,
    same_name_on_battlefield_targeted_by_opponent: Option<bool>,
    option_id: Option<String>,
    pick: Option<String>,
}

impl Response {
    pub fn named_choice(&self) -> Option<&str> {
        if !matches!(self.kind.as_str(), "choose" | "select" | "prefer") {
            return None;
        }
        self.value.as_ref().and_then(serde_json::Value::as_str).or(self.card.as_deref())
    }

    pub fn requested_combat_damage(&self) -> Option<Vec<i32>> {
        if !matches!(self.kind.as_str(), "choose" | "select" | "prefer") {
            return None;
        }
        self.value.as_ref()?.as_array()?.iter()
            .map(|amount| amount.as_u64().and_then(|n| i32::try_from(n).ok()))
            .collect()
    }

    pub fn validate(&self) -> Result<(), String> {
        match self.kind.as_str() {
            "choose" | "select" | "prefer" | "exclude" | "pass" | "keep" | "mulligan" | "done"
            | "decline" | "defer" => {}
            other => return Err(format!("unsupported response type '{other}'")),
        }
        if self
            .pick
            .as_deref()
            .is_some_and(|value| !matches!(value, "first" | "last"))
        {
            return Err("pick must be first or last".into());
        }
        if matches!(
            self.kind.as_str(),
            "choose" | "select" | "prefer" | "exclude"
        ) && self.card.is_none()
            && self.player.is_none()
            && self.zone.is_none()
            && self.controller.is_none()
            && self.action_kind.is_none()
            && self.index.is_none()
            && self.value.is_none()
            && self.battlefield.is_none()
            && self.mode.is_none()
            && self.mana_affordable.is_none()
            && self.mana_affordable_without_reduction.is_none()
            && self.spendable_mana_all.is_none()
            && self.additional_cost.is_none()
            && self.choice_cost.is_none()
            && self.card_type.is_none()
            && self.legendary.is_none()
            && self.same_name_on_battlefield_at_least.is_none()
            && self.same_name_on_battlefield_at_most.is_none()
            && self.same_name_on_battlefield_targeted_by_opponent.is_none()
            && self.option_id.is_none()
            && self.pick.is_none()
        {
            return Err("choose, prefer and exclude need a selector".into());
        }
        Ok(())
    }

    pub fn is_defer(&self) -> bool {
        self.kind == "defer"
    }

    pub fn is_exclude(&self) -> bool {
        self.kind == "exclude"
    }

    pub fn matching<'a>(
        &self,
        options: impl IntoIterator<Item = &'a OptionView>,
    ) -> Vec<&'a OptionView> {
        let selector = Selector {
            id: self.option_id.clone(),
            card: self.card.clone(),
            player: self.player.clone(),
            zone: self.zone.clone(),
            controller: self.controller.clone(),
            kind: None,
            action_kind: self.action_kind,
            index: self.index,
            value: self.value.clone(),
            battlefield: self.battlefield.clone(),
            mode: self.mode.clone(),
            mana_affordable: self.mana_affordable,
            mana_affordable_without_reduction: self.mana_affordable_without_reduction,
            spendable_mana_all: self.spendable_mana_all.clone(),
            additional_cost: self.additional_cost.clone(),
            choice_cost: self.choice_cost.clone(),
            card_type: self.card_type.clone(),
            legendary: self.legendary,
            same_name_on_battlefield_at_least: self.same_name_on_battlefield_at_least,
            same_name_on_battlefield_at_most: self.same_name_on_battlefield_at_most,
            same_name_on_battlefield_targeted_by_opponent: self.same_name_on_battlefield_targeted_by_opponent,
        };
        options
            .into_iter()
            .filter(|option| match self.kind.as_str() {
                "pass" | "keep" | "mulligan" | "done" | "decline" => option.kind == self.kind,
                "defer" => false,
                _ => selector.matches(option),
            })
            .collect()
    }

    pub fn select<'a>(
        &self,
        options: impl IntoIterator<Item = &'a OptionView>,
        decision: &str,
    ) -> Option<&'a OptionView> {
        let matches = self.matching(options);
        match matches.as_slice() {
            [] => None,
            [only] => Some(only),
            [first, .., last] => match self.pick.as_deref() {
                Some("first") => Some(first),
                Some("last") => Some(last),
                _ if matches!(decision, "priority" | "bottom")
                    && first.zone == Some("hand")
                    && first.card.is_some()
                    && matches.iter().all(|option| {
                        option.zone == first.zone
                            && option.card == first.card
                            && option.kind == first.kind
                    }) =>
                {
                    Some(first)
                }
                _ => None,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn exile_effect_matches_amount_but_never_a_mana_reduction_filter() {
        let effect = ResourceCost::Exile { amount: Some(1), reduction: None };
        let payment = ResourceCost::Exile {
            amount: Some(1),
            reduction: Some(ExileReduction::new(Some(2), 2, 2, 1)),
        };
        let exile: ResourceFilter = serde_json::from_value(json!({"kind":"exile","amount":1})).unwrap();
        let reduction: ResourceFilter = serde_json::from_value(json!({"kind":"exile","reduction":{}})).unwrap();
        assert!(exile.matches(&effect));
        assert!(exile.matches(&payment));
        assert!(!reduction.matches(&effect));
        assert!(reduction.matches(&payment));
        assert!(serde_json::to_value(effect).unwrap().get("reduction").is_none());
        assert!(serde_json::to_value(payment).unwrap().get("reduction").is_some());
    }

    #[test]
    fn mana_value_parity_composes_with_bounds_and_excludes_unknown_values() {
        let even: CardFilter = serde_json::from_value(json!({"mana_value_parity":"even"})).unwrap();
        let odd: CardFilter = serde_json::from_value(json!({"mana_value_parity":"odd"})).unwrap();
        let bounded: CardFilter = serde_json::from_value(json!({
            "mana_value_parity":"even","mana_value_at_most":4,
        })).unwrap();
        assert!(serde_json::from_value::<CardFilter>(json!({"mana_value_parity":"all"})).is_err());

        let mut card = PublicCard {
            card: None, controller: "opponent", zone: "battlefield", kind: None,
            types: vec!["creature".to_string()], produces: Vec::new(), tapped: None,
            token: None, ward: None, ward_costs: Vec::new(),
            mana_value: None, power: None, toughness: None, loyalty: None, targets: Vec::new(), keywords: Vec::new(),
            permanent_id: None, combat: None,
        };
        for (value, expected) in [
            (None, (false, false, false)), (Some(0), (true, false, true)),
            (Some(3), (false, true, false)), (Some(4), (true, false, true)),
            (Some(7), (false, true, false)), (Some(8), (true, false, false)),
        ] {
            card.mana_value = value;
            assert_eq!((even.matches(&card), odd.matches(&card), bounded.matches(&card)), expected);
        }
    }
}
