use crate::observation::{visible_name, MANA_SYMBOLS};
use playmat_engine::card::Mana;
use playmat_engine::rules::{deck_land_name, mana_production, ProductionRestriction};
use playmat_engine::state::{EventKind, Game, Seat};
use serde::Serialize;
use std::collections::BTreeMap;

type CardCounts = BTreeMap<String, usize>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ManaBaseObservation {
    version: u8,
    own_turn: usize,
    opening_lands: usize,
    lands_seen: usize,
    lands_drawn: usize,
    lands_played: usize,
    lands_entered_untapped: usize,
    land_cards_seen: CardCounts,
    land_cards_drawn: CardCounts,
    land_cards_played: CardCounts,
    land_cards_entered_untapped: CardCounts,
    pool: BTreeMap<&'static str, u32>,
    sources: Vec<Source>,
    unsupported_sources: Vec<String>,
    coverage: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Source {
    card: Option<String>,
    options: Vec<Production>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Production {
    mana: [u32; 6],
    restriction: &'static str,
}

#[derive(Default)]
struct SeatEvidence {
    own_turn: usize,
    opening: CardCounts,
    seen: CardCounts,
    drawn: CardCounts,
    played: CardCounts,
    entered_untapped: CardCounts,
    last: Option<ManaBaseObservation>,
}

pub struct ManaBaseTrace {
    seats: [SeatEvidence; 2],
    event_cursor: usize,
}

impl ManaBaseTrace {
    pub fn after_mulligan(game: &Game, first: Seat) -> Self {
        let seats = std::array::from_fn(|seat| {
            let mut opening = CardCounts::new();
            for id in &game.player(seat).hand {
                if let Some(name) = deck_land_name(&game.obj(*id).def) {
                    increment(&mut opening, name);
                }
            }
            // new_duel starts at the first seat's upkeep, after its untap step.
            SeatEvidence { own_turn: usize::from(seat == first), seen: opening.clone(), opening, ..Default::default() }
        });
        Self { seats, event_cursor: 0 }
    }

    pub fn observe(&mut self, game: &Game, seat: Seat) -> Option<ManaBaseObservation> {
        self.ingest_events(game)?;
        let state = &mut self.seats[seat];
        let evidence = mana_production(game, seat);
        let sources = evidence.sources.into_iter().map(|(id, options)| Source {
            card: visible_name(game, seat, id).map(str::to_owned),
            options: options.into_iter().map(|option| Production {
                mana: mana_vector(option.mana),
                restriction: match option.restriction {
                    ProductionRestriction::Unrestricted => "unrestricted",
                    ProductionRestriction::CreatureSpell => "creature_spell",
                    ProductionRestriction::LandAbility => "land_ability",
                },
            }).collect(),
        }).collect();
        let mut unsupported_sources: Vec<String> = evidence.unsupported.into_iter().map(|id| {
            visible_name(game, seat, id).unwrap_or("face_down_permanent").to_owned()
        }).collect();
        if evidence.mana_replacement {
            unsupported_sources.push("mana_replacement".into());
        }
        if evidence.restricted_pool {
            unsupported_sources.push("restricted_mana_pool".into());
        }
        let obs = ManaBaseObservation {
            version: 1,
            own_turn: state.own_turn,
            opening_lands: state.opening.values().sum(),
            lands_seen: state.seen.values().sum(),
            lands_drawn: state.drawn.values().sum(),
            lands_played: state.played.values().sum(),
            lands_entered_untapped: state.entered_untapped.values().sum(),
            land_cards_seen: state.seen.clone(),
            land_cards_drawn: state.drawn.clone(),
            land_cards_played: state.played.clone(),
            land_cards_entered_untapped: state.entered_untapped.clone(),
            pool: MANA_SYMBOLS.into_iter().zip(mana_vector(game.player(seat).mana_pool)).collect(),
            sources,
            coverage: if unsupported_sources.is_empty() { "exact" } else { "partial" },
            unsupported_sources,
        };
        if state.last.as_ref() == Some(&obs) {
            return None;
        }
        state.last = Some(obs.clone());
        Some(obs)
    }

    fn ingest_events(&mut self, game: &Game) -> Option<()> {
        let events = game.events.as_ref()?;
        // Only settled priority boundaries reach observe; uncommitted engine actions roll back
        // before the next boundary and their events never contribute to the totals.
        for event in events.get(self.event_cursor..)? {
            let Some(seat) = event.player else { continue };
            let state = &mut self.seats[seat];
            if event.kind == EventKind::Turn {
                state.own_turn += 1;
            }
            let Some(name) = &event.manabase_card else { continue };
            match event.kind {
                EventKind::Draw => {
                    increment(&mut state.drawn, name);
                    increment(&mut state.seen, name);
                }
                EventKind::Land => increment(&mut state.played, name),
                EventKind::LandEntry if event.amount > 0 => increment(&mut state.entered_untapped, name),
                _ => {}
            }
        }
        self.event_cursor = events.len();
        Some(())
    }
}

fn mana_vector(mana: Mana) -> [u32; 6] {
    let [white, blue, black, red, green] = mana.colored;
    [white, blue, black, red, green, mana.colorless]
}

fn increment(counts: &mut CardCounts, name: &str) {
    *counts.entry(name.to_owned()).or_default() += 1;
}
