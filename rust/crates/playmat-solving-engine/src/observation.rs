use playmat_engine::card::{AbilityDef, CardDef, CardType};
use playmat_engine::decide::{Answer, Query};
use playmat_engine::rules::{PriorityActionKind, ward_mana_unpayable};
use playmat_engine::state::{
    Game, ObjId, ResourceCost, ResourceReason, ResourceStage, Seat, SelectionKind, StackItem, Step, Target, Zone,
};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

pub const MANA_SYMBOLS: [&str; 6] = ["W", "U", "B", "R", "G", "C"];

pub fn relative(seat: Seat, other: Seat) -> &'static str {
    if seat == other {
        "self"
    } else {
        "opponent"
    }
}

pub fn zone_name(zone: Zone) -> &'static str {
    match zone {
        Zone::Library => "library",
        Zone::Hand => "hand",
        Zone::Battlefield => "battlefield",
        Zone::Graveyard => "graveyard",
        Zone::Stack => "stack",
        Zone::Exile => "exile",
        Zone::Command => "command",
        Zone::Outside => "outside",
    }
}

pub fn visible_name(game: &Game, seat: Seat, id: ObjId) -> Option<&str> {
    let object = game.obj(id);
    let shown = game
        .revealed
        .iter()
        .any(|reveal| reveal.cards.iter().any(|(card, _)| *card == id))
        || game
            .revealed_hand_choice
            .as_ref()
            .is_some_and(|choice| choice.chooser == seat && choice.shown.contains(&id))
        || game
            .looked_card_choice
            .as_ref()
            .is_some_and(|choice| choice.chooser == seat && choice.cards.contains(&id))
        || game
            .looked_at
            .iter()
            .any(|look| look.viewer == seat && look.cards.contains(&id));
    let own_hand = object.owner == seat && matches!(object.zone, Zone::Hand | Zone::Outside);
    let public = matches!(
        object.zone,
        Zone::Battlefield | Zone::Graveyard | Zone::Stack | Zone::Exile | Zone::Command
    );
    (shown || own_hand || public && !object.face_down && !object.exiled_face_down)
        .then(|| object.name())
}

fn has_prowess(game: &Game, id: ObjId) -> bool {
    // The card export represents prowess as a triggered ability headed by the keyword.
    let effective_prowess = |ability: &AbilityDef| {
        matches!(ability, AbilityDef::TriggeredAbility { rule, .. }
            if rule.split_ascii_whitespace().next() == Some("Prowess"))
            && game.has_ability(id, ability)
    };
    game.obj(id).def.abilities.iter().any(effective_prowess)
        || game.granted_abilities(id).iter().any(effective_prowess)
}

fn public_loyalty(game: &Game, id: ObjId) -> Option<i32> {
    let object = game.obj(id);
    if object.zone != Zone::Battlefield || object.phased_out {
        return None;
    }
    let loyalty = object.counter("loyalty");
    (loyalty > 0 || !object.face_down && game.has_type(id, CardType::Planeswalker)).then_some(loyalty)
}

/// Allocate references in public battlefield order, independent of raw IDs allocated in hidden zones.
#[derive(Default)]
pub struct CombatReferences {
    seen: HashMap<(ObjId, u32), usize>,
}

impl CombatReferences {
    pub fn observe(&mut self, game: &Game) {
        let combat = self.during(game).is_some();
        for &id in game.battlefield.iter() {
            let object = game.obj(id);
            if object.phased_out || (object.face_down && !combat) {
                continue;
            }
            let next = self.seen.len() + 1;
            self.seen.entry((id, object.zcc)).or_insert(next);
        }
    }

    pub fn during(&self, game: &Game) -> Option<&Self> {
        game.step
            .is_some_and(|step| (Step::BeginCombat..=Step::EndCombat).contains(&step))
            .then_some(self)
    }

    fn id(&self, game: &Game, id: ObjId) -> Option<usize> {
        let object = game.obj(id);
        if object.zone != Zone::Battlefield || object.phased_out {
            return None;
        }
        self.seen.get(&(id, object.zcc)).copied()
    }

    pub fn permanent(&self, game: &Game, seat: Seat, id: ObjId) -> Option<CombatPermanent> {
        Some(CombatPermanent {
            permanent_id: self.id(game, id)?,
            card: visible_name(game, seat, id).map(str::to_string),
            controller: relative(seat, game.obj(id).controller),
            loyalty: public_loyalty(game, id),
        })
    }

    fn roles(&self, game: &Game, seat: Seat, id: ObjId) -> Option<CombatRoles> {
        let object = game.obj(id);
        let attacking = object.attacking.is_some() || object.attacking_pw.is_some();
        if !attacking && object.blocking.is_empty() && object.blocked_by.is_empty() {
            return None;
        }
        let defender = object.attacking.and_then(|player| {
            let player = relative(seat, player);
            match object.attacking_pw {
                Some((id, zcc)) if game.obj(id).zcc == zcc => self
                    .permanent(game, seat, id)
                    .map(|permanent| CombatDefender::Permanent { player, permanent }),
                Some(_) => None,
                None => Some(CombatDefender::Player { player }),
            }
        });
        // A zone change clears the departing permanent's side of a block before the old references are discarded.
        let blocking = object
            .blocking
            .iter()
            .filter(|attacker| game.obj(**attacker).blocked_by.contains(&id))
            .filter_map(|attacker| self.permanent(game, seat, *attacker))
            .collect::<Vec<_>>();
        let blocked_by = object
            .blocked_by
            .iter()
            .filter(|blocker| game.obj(**blocker).blocking.contains(&id))
            .filter_map(|blocker| self.permanent(game, seat, *blocker))
            .collect::<Vec<_>>();
        let minimum_blockers = attacking.then(|| playmat_engine::rules::min_blocked_by(game, id)).filter(|minimum| *minimum > 1);
        (attacking || !blocking.is_empty() || !blocked_by.is_empty()).then_some(CombatRoles {
            attacking,
            defender,
            blocked: attacking.then_some(object.blocked),
            minimum_blockers,
            blocking,
            blocked_by,
        })
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct CombatPermanent {
    pub permanent_id: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    pub controller: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loyalty: Option<i32>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CombatDamageView {
    pub source: CombatPermanent,
    pub recipients: Vec<CombatDamageRecipient>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CombatDamageRecipient {
    pub permanent: CombatPermanent,
    pub amount: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum CombatDefender {
    Player { player: &'static str },
    Permanent { player: &'static str, permanent: CombatPermanent },
}

#[derive(Clone, Debug, Serialize)]
pub struct CombatRoles {
    pub attacking: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub defender: Option<CombatDefender>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minimum_blockers: Option<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blocking: Vec<CombatPermanent>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blocked_by: Vec<CombatPermanent>,
}

/// A target the player can identify publicly from the spell or ability already on the stack.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum PublicTarget {
    Player { player: &'static str },
    Card {
        #[serde(skip_serializing_if = "Option::is_none")]
        card: Option<String>,
        zone: &'static str,
        controller: &'static str,
    },
}

impl PublicTarget {
    fn visible(game: &Game, seat: Seat, target: Target, zcc: Option<u32>) -> Option<Self> {
        match target {
            Target::Player(player) => Some(Self::Player { player: relative(seat, player) }),
            Target::Obj(id) => {
                let object = game.obj(id);
                if zcc != Some(object.zcc) || object.phased_out {
                    return None;
                }
                let concealed = object.face_down || object.exiled_face_down;
                match object.zone {
                    Zone::Battlefield | Zone::Stack => {},
                    Zone::Graveyard | Zone::Exile | Zone::Command if !concealed => {},
                    _ => return None,
                }
                Some(Self::Card {
                    card: (!concealed).then(|| object.name().to_string()),
                    zone: zone_name(object.zone),
                    controller: relative(seat, object.controller),
                })
            }
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct PublicCard {
    pub card: Option<String>,
    pub controller: &'static str,
    pub zone: &'static str,
    pub kind: Option<&'static str>,
    pub types: Vec<String>,
    /// Nominal symbols from the card's mana abilities. Actual payment still checks conditions and restrictions.
    pub produces: Vec<String>,
    pub tapped: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ward: Option<bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ward_costs: Vec<ResourceCost>,
    pub mana_value: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub power: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub toughness: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loyalty: Option<i32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<PublicTarget>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permanent_id: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub combat: Option<CombatRoles>,
}

impl PublicCard {
    pub fn seen(name: &str, def: &CardDef) -> Self {
        Self::new(Some(name), Some(def), "opponent", "public", None, None)
    }

    fn new(
        name: Option<&str>,
        def: Option<&CardDef>,
        controller: &'static str,
        zone: &'static str,
        tapped: Option<bool>,
        kind: Option<&'static str>,
    ) -> Self {
        let mut nominal = [false; 6];
        for mana in def.into_iter().flat_map(|def| &def.abilities).filter_map(AbilityDef::mana) {
            for (produced, amount) in nominal.iter_mut().zip(mana.colored.into_iter().chain([mana.colorless])) {
                *produced |= amount > 0;
            }
        }
        let produces = MANA_SYMBOLS.into_iter().zip(nominal)
            .filter_map(|(symbol, produced)| produced.then(|| symbol.to_string()))
            .collect();
        Self {
            card: name.map(str::to_string),
            controller,
            zone,
            kind,
            produces,
            tapped,
            token: None,
            ward: None,
            ward_costs: Vec::new(),
            types: def.map(card_types).unwrap_or_default(),
            mana_value: def.map(CardDef::mana_value),
            power: None,
            toughness: None,
            loyalty: None,
            targets: Vec::new(),
            keywords: Vec::new(),
            permanent_id: None,
            combat: None,
        }
    }

    fn object(game: &Game, seat: Seat, id: ObjId, combat: Option<&CombatReferences>) -> Self {
        let object = game.obj(id);
        let name = visible_name(game, seat, id);
        let def = (name.is_some()
            || object.face_down && matches!(object.zone, Zone::Battlefield | Zone::Stack))
        .then_some(object.def.as_ref());
        let mut public = Self::new(
            name,
            def,
            relative(seat, object.controller),
            zone_name(object.zone),
            (object.zone == Zone::Battlefield).then_some(object.tapped),
            None,
        );
        if object.zone == Zone::Battlefield {
            public.token = Some(object.token);
            public.loyalty = public_loyalty(game, id);
            public.ward_costs = playmat_engine::rules::ward_costs(game, id);
            public.ward = Some(!public.ward_costs.is_empty());
        }
        if object.zone == Zone::Battlefield && game.has_type(id, CardType::Creature) {
            if !public.types.iter().any(|kind| kind == "creature") {
                public.types.push("creature".into());
            }
            let (power, toughness) = game.power_toughness(id);
            public.power = Some(power);
            public.toughness = Some(toughness);
            public.keywords = [
                ("flying", AbilityDef::FlyingAbility),
                ("haste", AbilityDef::HasteAbility),
                ("menace", AbilityDef::MenaceAbility),
                ("trample", AbilityDef::TrampleAbility),
                ("double strike", AbilityDef::DoubleStrikeAbility),
            ]
            .into_iter()
            .filter_map(|(keyword, ability)| game.has_ability(id, &ability).then_some(keyword))
            .collect();
            if has_prowess(game, id) {
                public.keywords.push("prowess");
            }
        }
        if let Some(references) = combat {
            public.permanent_id = references.id(game, id);
            if public.permanent_id.is_some() {
                public.combat = references.roles(game, seat, id);
            }
        }
        public
    }

    fn stack(game: &Game, seat: Seat, item: &StackItem) -> Self {
        let id = item.card;
        let visible = visible_name(game, seat, id).is_some();
        let def = game.item_def(item);
        let mana_value = game.stack_mana_value(item);
        let characteristics_visible = visible || game.obj(id).face_down;
        let mut public = Self::new(
            visible.then_some(def.name.as_str()),
            characteristics_visible.then_some(def.as_ref()),
            relative(seat, item.controller),
            "stack",
            None,
            Some(if mana_value.is_some() { "spell" } else { "ability" }),
        );
        public.mana_value = if characteristics_visible { mana_value } else { None };
        public.targets = item.targets.iter().enumerate().flat_map(|(group, targets)| {
            targets.iter().enumerate().filter_map(move |(index, &target)| {
                let zcc = item.target_zcc.get(group).and_then(|counts| counts.get(index)).copied();
                PublicTarget::visible(game, seat, target, zcc)
            })
        }).collect();
        public
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct ChoiceContext {
    pub reason: ResourceReason,
    pub stage: ResourceStage,
    pub source_controller: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affected_card: Option<String>,
    pub costs: Vec<ResourceCost>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub offered_cards: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SelectedChoice {
    Player { player: &'static str },
    Card {
        #[serde(skip_serializing_if = "Option::is_none")]
        card: Option<String>,
        controller: &'static str,
        zone: &'static str,
    },
}

#[derive(Clone, Debug, Serialize)]
pub struct SelectionView {
    pub kind: SelectionKind,
    pub minimum: usize,
    pub maximum: Option<usize>,
    pub selected_count: usize,
    pub selected: Vec<SelectedChoice>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Observation {
    #[serde(skip)]
    pub turn: u32,
    pub step: &'static str,
    pub your_turn: bool,
    pub on_play: bool,
    pub revolt: bool,
    pub mulligans: usize,
    pub own_hand: Vec<String>,
    pub lands_in_hand: usize,
    pub own_life: i32,
    pub opponent_life: i32,
    pub own_mana_pool: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manabase: Option<crate::manabase::ManaBaseObservation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_mana_cost: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub announcing_x: Option<bool>,
    pub opponent_hand_count: usize,
    pub stack: Vec<PublicCard>,
    pub battlefield: Vec<PublicCard>,
    pub graveyard: Vec<PublicCard>,
    pub source_card: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choice_context: Option<ChoiceContext>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<SelectionView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enter_untapped_life: Option<i32>,
    pub seen_opponent: Vec<String>,
    pub revealed_opponent: Vec<String>,
    pub opponent_archetype: Option<String>,
    pub archetype_basis: &'static str,
    pub archetype_evidence: Vec<String>,
    #[serde(skip)]
    pub opponent_played: Vec<PublicCard>,
    #[serde(skip)]
    pub opponent_revealed: Vec<PublicCard>,
}

impl Observation {
    pub fn current(
        game: &Game,
        seat: Seat,
        first: Seat,
        mulligans: usize,
        pregame: bool,
        query: Option<&Query>,
        played: &BTreeMap<String, PublicCard>,
        revealed: &BTreeMap<String, PublicCard>,
        combat: Option<&CombatReferences>,
    ) -> Self {
        let opponent = game.opponent(seat);
        let player = game.player(seat);
        let other = game.player(opponent);
        let entry_payment = game
            .enter_untapped_payment
            .filter(|payment| {
                matches!(query, Some(Query::YesNo { .. })) && game.obj(payment.source).controller == seat
            })
            .and_then(|payment| {
                visible_name(game, seat, payment.source).map(|name| (name, payment.life))
            });
        let resource = game.resource_choice.as_ref().filter(|choice| {
            choice.chooser == seat && matches!((choice.stage, query),
                (ResourceStage::Offer | ResourceStage::SelectAlternative, Some(Query::YesNo { .. })) |
                (ResourceStage::SelectAmount, Some(Query::Amount { .. })) |
                (ResourceStage::SelectCards, Some(Query::Cards { .. })))
        });
        let source = resource.and_then(|choice| visible_name(game, seat, choice.source)).map(str::to_string)
            .or_else(|| entry_payment.map(|(name, _)| name.to_string())).or_else(|| match query {
            Some(Query::ChooseAbility { source, .. }) => {
                visible_name(game, seat, *source).map(str::to_string)
            }
            Some(Query::MultiAmount { source: Some(source), items, .. }) if !items.is_empty() => {
                visible_name(game, seat, *source).map(str::to_string)
            }
            Some(Query::Priority { .. }) | None => None,
            _ => game
                .resolving_item
                .as_ref()
                .or_else(|| game.stack.last())
                .and_then(|item| PublicCard::stack(game, seat, item).card),
        });
        Self {
            turn: game.turn,
            step: if pregame {
                "PREGAME"
            } else {
                game.step.map(|step| step.name()).unwrap_or("PREGAME")
            },
            your_turn: !pregame && game.active == Some(seat),
            on_play: first == seat,
            revolt: player.permanent_left,
            mulligans,
            own_hand: hand_names(game, seat),
            lands_in_hand: player
                .hand
                .iter()
                .filter(|id| game.obj(**id).is(CardType::Land))
                .count(),
            own_life: player.life,
            opponent_life: other.life,
            own_mana_pool: player.mana_pool.total(),
            manabase: None,
            remaining_mana_cost: match query {
                Some(Query::PlayMana { cost, .. }) => Some(cost.clone()),
                _ => None,
            },
            announcing_x: (matches!(query, Some(Query::Amount { .. }))
                && game.spell_x_payment.is_some_and(|payment| payment.chooser == seat)).then_some(true),
            opponent_hand_count: other.hand.len(),
            stack: game
                .stack
                .iter()
                .map(|item| PublicCard::stack(game, seat, item))
                .collect(),
            battlefield: game
                .battlefield
                .iter()
                .map(|object| PublicCard::object(game, seat, *object, combat))
                .collect(),
            graveyard: [player, other]
                .iter()
                .flat_map(|player| player.graveyard.iter())
                .map(|object| PublicCard::object(game, seat, *object, None))
                .collect(),
            source_card: source,
            choice_context: resource.map(|choice| {
                let eligible = match query {
                    Some(Query::Cards { objs, .. }) if !choice.offered_cards.is_empty() => objs,
                    _ => &choice.offered_cards,
                };
                ChoiceContext {
                    reason: choice.reason,
                    stage: choice.stage,
                    source_controller: relative(seat, choice.source_controller),
                    affected_card: choice.affected.and_then(|id| visible_name(game, seat, id)).map(str::to_string),
                    costs: choice.costs.clone(),
                    offered_cards: eligible.iter().filter_map(|id| visible_name(game, seat, *id).map(str::to_string)).collect(),
                }
            }),
            selection: game.ordered_selection.as_ref().filter(|selection| {
                selection.chooser == seat && matches!(query, Some(Query::Target { .. } | Query::Cards { .. }))
            }).map(|selection| SelectionView {
                kind: selection.kind,
                minimum: selection.minimum,
                maximum: (selection.maximum != usize::MAX).then_some(selection.maximum),
                selected_count: selection.selected.len(),
                selected: selection.selected.iter().map(|target| match *target {
                    Target::Player(player) => SelectedChoice::Player { player: relative(seat, player) },
                    Target::Obj(id) => SelectedChoice::Card {
                        card: visible_name(game, seat, id).map(str::to_string),
                        controller: relative(seat, game.obj(id).controller),
                        zone: zone_name(game.obj(id).zone),
                    },
                }).collect(),
            }),
            enter_untapped_life: entry_payment.map(|(_, life)| life),
            seen_opponent: played.keys().cloned().collect(),
            revealed_opponent: revealed.keys().cloned().collect(),
            opponent_archetype: None,
            archetype_basis: "unknown",
            archetype_evidence: Vec::new(),
            opponent_played: played.values().cloned().collect(),
            opponent_revealed: revealed.values().cloned().collect(),
        }
    }
}

pub fn hand_names(game: &Game, seat: Seat) -> Vec<String> {
    game.player(seat)
        .hand
        .iter()
        .map(|id| game.obj(*id).name().to_string())
        .collect()
}

#[derive(Clone, Debug, Serialize)]
pub struct ModeView {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub additional_mana_cost: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mana_affordable: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
pub struct HandCardView {
    pub card_types: Vec<String>,
    pub legendary: bool,
    pub same_name_on_battlefield: usize,
    pub same_name_on_battlefield_targeted_by_opponent: bool,
}

impl HandCardView {
    fn current(game: &Game, seat: Seat, def: &CardDef) -> Self {
        let mut same_name_on_battlefield = 0;
        let mut targeted_by_opponent = false;
        for id in game.battlefield.iter().copied().filter(|id| {
            game.obj(*id).controller == seat && visible_name(game, seat, *id) == Some(def.name.as_str())
        }) {
            same_name_on_battlefield += 1;
            targeted_by_opponent =
                targeted_by_opponent || playmat_engine::rules::battlefield_targeted_by_opponent(game, id);
        }
        Self {
            card_types: card_types(def),
            legendary: def.supertypes.iter().any(|kind| kind.eq_ignore_ascii_case("legendary")),
            same_name_on_battlefield,
            same_name_on_battlefield_targeted_by_opponent: targeted_by_opponent,
        }
    }
}

fn card_types(def: &CardDef) -> Vec<String> {
    def.types.iter().map(|kind| format!("{kind:?}").to_lowercase()).collect()
}

#[derive(Clone, Debug, Serialize)]
pub struct OptionView {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<PriorityActionKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub player: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zone: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub controller: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battlefield: Option<PublicCard>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<ModeView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mana_affordable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mana_affordable_without_reduction: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spendable_mana: Option<Vec<&'static str>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub additional_costs: Vec<ResourceCost>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choice_cost: Option<ResourceCost>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ability_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub combat_damage: Option<CombatDamageView>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub hand: Option<HandCardView>,
    #[serde(skip)]
    pub answer: Answer,
}

impl OptionView {
    pub fn matches_value(&self, value: &serde_json::Value) -> bool {
        self.value.as_ref() == Some(value)
            || self.combat_damage.as_ref().zip(value.as_array()).is_some_and(|(damage, amounts)| {
                damage.recipients.iter().map(|to| Some(i64::from(to.amount)))
                    .eq(amounts.iter().map(serde_json::Value::as_i64))
            })
    }

    pub fn new(
        game: &Game,
        seat: Seat,
        decision: &str,
        ordinal: usize,
        answer: Answer,
        references: Option<&CombatReferences>,
    ) -> Self {
        let mut choice = Self {
            id: format!("option-{}", ordinal + 1),
            kind: "unknown",
            action_kind: None,
            card: None,
            player: None,
            zone: None,
            controller: None,
            index: None,
            value: None,
            battlefield: None,
            mode: None,
            mana_affordable: None,
            mana_affordable_without_reduction: None,
            spendable_mana: None,
            additional_costs: Vec::new(),
            choice_cost: None,
            ability_text: None,
            combat_damage: None,
            hand: None,
            answer,
        };
        match &choice.answer {
            Answer::Obj(id) | Answer::Ability(id, _) | Answer::PriorityAbility(id, _) => {
                let object = game.obj(*id);
                choice.card = visible_name(game, seat, *id).map(str::to_string);
                choice.zone = Some(zone_name(object.zone));
                choice.controller = Some(relative(seat, object.controller));
                if object.zone == Zone::Battlefield {
                    let combat = references.and_then(|refs| refs.during(game));
                    let mut permanent = PublicCard::object(game, seat, *id, combat);
                    if !object.face_down && choice.card.is_some() {
                        permanent.permanent_id = references.and_then(|refs| refs.id(game, *id));
                    }
                    choice.battlefield = Some(permanent);
                }
                if matches!(decision, "cards" | "bottom")
                    && matches!(choice.answer, Answer::Obj(_))
                    && object.zone == Zone::Hand
                    && object.owner == seat
                    && choice.card.is_some()
                {
                    choice.hand = Some(HandCardView::current(game, seat, &object.def));
                }
                if decision == "priority" && matches!(choice.answer, Answer::Obj(_))
                    && object.zone == Zone::Hand && object.controller == seat && choice.card.is_some()
                    && !object.is(CardType::Land)
                {
                    choice.additional_costs = object.def.spell.costs.iter()
                        .map(ResourceCost::from).filter(ResourceCost::uses_cards).collect();
                }
                choice.kind = if let Answer::Ability(_, index) | Answer::PriorityAbility(_, index) = choice.answer {
                    choice.index = Some(index);
                    if choice.card.is_some() && object.def.abilities.get(index).is_some() {
                        choice.ability_text = playmat_engine::view::ability_text(game, *id, index);
                    }
                    "ability"
                } else {
                    if decision == "mana" && choice.card.is_some() {
                        let mut sources = object.def.abilities.iter().enumerate()
                            .filter(|(_, ability)| ability.mana().is_some());
                        if let (Some((index, _)), None) = (sources.next(), sources.next()) {
                            if !game.granted_abilities(*id).iter().any(|ability| ability.mana().is_some()) {
                                choice.ability_text = playmat_engine::view::ability_text(game, *id, index);
                            }
                        }
                    }
                    "card"
                };
            }
            Answer::Player(player) => {
                choice.kind = "player";
                choice.player = Some(relative(seat, *player));
            }
            Answer::Bool(value) => {
                choice.value = Some(serde_json::json!(value));
                if decision == "yes_no" {
                    if *value && (game.mana_kicker_unpayable == Some(seat) || ward_mana_unpayable(game, seat)) {
                        choice.mana_affordable = Some(false);
                    }
                    choice.choice_cost = game.resource_choice.as_ref()
                        .filter(|choice| choice.chooser == seat && choice.stage == ResourceStage::SelectAlternative)
                        .and_then(|choice| choice.costs.get(usize::from(!value))).cloned();
                }
                choice.kind = match (decision, value) {
                    ("priority", false) => "pass",
                    ("mulligan", true) => "mulligan",
                    ("mulligan", false) => "keep",
                    ("attackers" | "blockers", true) => "done",
                    (_, false) => "decline",
                    _ => "yes",
                };
            }
            Answer::Mode(index) => {
                choice.kind = "mode";
                choice.index = Some(*index);
                choice.mode = visible_mode(game, seat, *index);
            }
            Answer::Trigger(index) => {
                choice.kind = "trigger";
                choice.index = Some(*index);
            }
            Answer::Int(value) => {
                choice.kind = "number";
                choice.value = Some(serde_json::json!(value));
                if let Some(payment) = game.spell_x_payment.filter(|payment| decision == "amount" && payment.chooser == seat) {
                    choice.mana_affordable = payment.with_reduction.supports(*value);
                    choice.mana_affordable_without_reduction = payment.without_reduction.supports(*value);
                }
                if let Some(context) = game.resource_choice.as_ref().filter(|context| {
                    context.chooser == seat && context.stage == ResourceStage::SelectAmount
                }) {
                    if let (Ok(amount), [ResourceCost::Exile { reduction: Some(reduction), .. }]) =
                        (usize::try_from(*value), context.costs.as_slice())
                    {
                        choice.choice_cost = Some(ResourceCost::Exile {
                            amount: Some(amount),
                            reduction: Some(reduction.for_amount(amount)),
                        });
                    }
                }
            }
            Answer::Text(value) | Answer::ManaType(value) => {
                choice.kind = if value == "special" && decision == "attackers" {
                    "attack_all"
                } else {
                    "text"
                };
                choice.value = Some(serde_json::json!(value));
            }
            Answer::ModeDone => choice.kind = "done",
            Answer::ModeCancel => choice.kind = "decline",
            Answer::Stop => choice.kind = "stop",
            Answer::Unknown => {}
        }
        choice
    }
}

fn visible_mode(game: &Game, seat: Seat, index: usize) -> Option<ModeView> {
    let item = game.moding.as_ref().or_else(|| game.stack.last())?;
    let name = visible_name(game, seat, item.card)?;
    let text = playmat_engine::view::mode_texts(game, item).get(index).map(|text| text.replace("{this}", name));
    let additional_mana_cost = if item.ability.is_none() {
        game.item_def(item).spell.modes.get(index).and_then(|mode| mode.cost.clone())
    } else {
        None
    };
    let mana_affordable = playmat_engine::rules::spell_mode_mana_affordable(game, seat, item.card, index);
    (text.is_some() || additional_mana_cost.is_some() || mana_affordable.is_some()).then_some(ModeView {
        text,
        additional_mana_cost,
        mana_affordable,
    })
}
