use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProductionRestriction {
    Unrestricted,
    CreatureSpell,
    LandAbility,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProductionOption {
    pub mana: Mana,
    pub restriction: ProductionRestriction,
}

/// Each source can contribute at most one option. Complex or dependent production can be omitted.
pub struct ManaProduction {
    pub sources: Vec<(ObjId, Vec<ProductionOption>)>,
    pub unsupported: Vec<ObjId>,
    pub mana_replacement: bool,
    pub restricted_pool: bool,
}

/// Counts a modal land face as one land in the deck. The name used for draws is the card's front name.
pub fn deck_land_name(def: &CardDef) -> Option<&str> {
    (def.is(CardType::Land) || def.back.as_ref().is_some_and(|back| back.is(CardType::Land)))
        .then_some(def.name.as_str())
}

/// Evidence for paying hypothetical full costs, in the current state and without initiating actions.
/// Resource-consuming, repeated, indirectly generated and replacement-dependent mana is conservative.
pub fn mana_production(game: &Game, seat: Seat) -> ManaProduction {
    let mut result = ManaProduction {
        sources: Vec::new(),
        unsupported: Vec::new(),
        mana_replacement: cards::any_replacement(game, cards::EventType::TappedForMana),
        restricted_pool: !game.player(seat).conditional_pool.is_empty(),
    };
    if result.mana_replacement {
        return result;
    }

    let available = payment_abilities(game, seat);
    // Pay-life activations and painlands are independent only if all offered sources can be used
    // without exhausting life. Keep free alternatives if that conservative bound does not hold.
    let life_required: i32 = available.iter().map(|(source, abilities)| {
        abilities.iter().map(|(index, _, _)| {
            life_incidental(game, seat, *source, &game.obj(*source).def.abilities[*index])
        }).max().unwrap_or(0)
    }).sum();
    let allow_life_costs = game.player(seat).life > life_required;
    let allow_life_damage = allow_life_costs && !cards::any_replacement(game, cards::EventType::DamagePlayer);

    for (source, abilities) in available {
        let mut options = Vec::new();
        for (index, mana, kind) in abilities {
            let ability = &game.obj(source).def.abilities[index];
            if !tap_for_mana_extra(game, seat, source, &[mana]).is_empty() && ability.taps_source() {
                result.unsupported.push(source);
            }
            if mana.total() == 0 {
                continue;
            }
            let Some(restriction) = represented_restriction(ability) else {
                result.unsupported.push(source);
                continue;
            };
            if !ability.taps_source() || !independent_costs(ability, allow_life_costs, allow_life_damage) {
                result.unsupported.push(source);
                continue;
            }
            let mut add = |mana| {
                let option = ProductionOption { mana, restriction };
                if !options.contains(&option) {
                    options.push(option);
                }
            };
            match ability {
                AbilityDef::ConditionalManaAbility { color: None, colorless: false, mana: None, .. }
                | AbilityDef::AnyColorManaAbility { .. }
                | AbilityDef::ActivateIfConditionAnyColorManaAbility { .. }
                | AbilityDef::AnyColorPermanentTypesManaAbility { .. }
                | AbilityDef::AnyColorLandsProduceManaAbility { .. } => {
                    add_choices(mana, &mut add);
                }
                AbilityDef::ColorlessManaAbility { .. } if kind == ManaKind::AnyColor => add_choices(mana, &mut add),
                AbilityDef::WhiteManaAbility { .. }
                | AbilityDef::BlueManaAbility { .. }
                | AbilityDef::BlackManaAbility { .. }
                | AbilityDef::RedManaAbility { .. }
                | AbilityDef::GreenManaAbility { .. }
                | AbilityDef::ColorlessManaAbility { .. }
                | AbilityDef::ColoredManaAbility { .. }
                | AbilityDef::ActivateIfConditionManaAbility { .. }
                | AbilityDef::ConditionalColorManaAbility { .. }
                | AbilityDef::ConditionalManaAbility { .. }
                | AbilityDef::ManaAbility { make: ManaMake::Fixed { .. }, .. } => add(mana),
                _ => result.unsupported.push(source),
            }
        }
        if !options.is_empty() {
            result.sources.push((source, options));
        }
    }
    // Static grants are additive in the engine. Flag them if the direct source enumeration
    // did not include their mana. Fetches and other no-mana land activations are indirect.
    for source in game.battlefield.iter().copied() {
        let object = game.obj(source);
        if object.controller != seat || object.tapped || activations_forbidden(game, source) {
            continue;
        }
        let granted = game.granted_abilities(source).iter().any(|ability| ability.mana().is_some());
        let indirect_land = game.has_type(source, CardType::Land)
            && !object.def.abilities.iter().any(|ability| ability.mana().is_some())
            && object.def.abilities.iter().any(|ability| ability.activated().is_some());
        if granted || indirect_land {
            result.unsupported.push(source);
        }
    }
    result.unsupported.sort_unstable();
    result.unsupported.dedup();
    result
}

fn life_incidental(game: &Game, seat: Seat, source: ObjId, ability: &AbilityDef) -> i32 {
    let costs: i32 = ability.mana_costs().iter().filter_map(|cost| match cost {
        CostDef::PayLifeCost { amount } => Some(*amount),
        _ => None,
    }).sum();
    let damage: i32 = ability.mana_effects().iter().filter_map(|effect| match effect {
        EffectDef::DamageControllerEffect { amount } => Some(game.value(amount, seat, source, 0).max(0)),
        _ => None,
    }).sum();
    costs + damage
}

fn independent_costs(ability: &AbilityDef, allow_life_costs: bool, allow_life_damage: bool) -> bool {
    ability.mana_effects().iter().all(|effect| allow_life_damage && matches!(effect, EffectDef::DamageControllerEffect { .. }))
        && ability.mana_costs().iter().all(|cost| allow_life_costs && matches!(cost, CostDef::PayLifeCost { .. }))
}

fn represented_restriction(ability: &AbilityDef) -> Option<ProductionRestriction> {
    match ability {
        AbilityDef::ConditionalManaAbility { spend: None, land_abilities: true, combination: false, .. } => {
            Some(ProductionRestriction::LandAbility)
        }
        AbilityDef::ConditionalManaAbility {
            spend: None, chosen_type: false, land_abilities: false, combination: false,
            creature_abilities: false, filter_abilities: false, any_abilities: false, filter, ..
        } if matches!(filter.0.as_slice(), [Pred::Type { t: CardType::Creature }]) => {
            Some(ProductionRestriction::CreatureSpell)
        }
        AbilityDef::ConditionalManaAbility { .. } => None,
        _ => Some(ProductionRestriction::Unrestricted),
    }
}

fn add_choices(amounts: Mana, add: &mut impl FnMut(Mana)) {
    for color in Color::ALL {
        let amount = amounts.colored[color.index()];
        if amount > 0 {
            add(Mana::of(color, amount));
        }
    }
    if amounts.colorless > 0 {
        add(Mana { colorless: amounts.colorless, ..Mana::default() });
    }
}
