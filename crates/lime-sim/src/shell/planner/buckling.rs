//! What a plan for the buckling load factor says of itself (`modal.rs` plans it).
//!
//! The pre-stress is the static solve of the chosen load. Plate Kg is built
//! from each triangle's own membrane force, including on a fold. There is no
//! membrane Kg and no beam Kg.

/// Carried on every buckling result.
pub const IDEAL_BUCKLING: &str = "This is the ideal buckling load. A curved wall, or one that isn't perfectly flat, can buckle well below it.";

/// One decimal, or a whole number when the tenth is zero: 3.1, 0.9, 2, 1.5.
fn times(x: f64) -> String {
    let tenth = (x * 10.0).round() / 10.0;
    if (tenth - tenth.round()).abs() < 1e-9 {
        format!("{}", tenth.round() as i64)
    } else {
        format!("{tenth:.1}")
    }
}

pub fn buckles_at(now: f64, was: f64) -> String {
    format!("Buckles at {}× the load (was {}×).", times(now), times(was))
}

pub fn already_enough(holds: f64, asked: f64) -> String {
    format!(
        "The wall already holds {}× this load before it buckles, above the {}× asked. No ribs needed.",
        times(holds),
        times(asked)
    )
}

pub fn reached_short(reached: f64, asked: f64) -> String {
    format!(
        "Reached {}× of the {}× asked: no further rib pays enough.",
        times(reached),
        times(asked)
    )
}

pub fn against_case(name: &str) -> String {
    format!("Against case: {name}")
}

pub(super) fn ideal_notes(vent: bool) -> Vec<String> {
    let mut notes = vec![IDEAL_BUCKLING.to_string()];
    if vent {
        notes.push("Venting was skipped: a buckling plan is not notched.".to_string());
    }
    notes
}

/// Carried by a buckling plan that has ribs: the same sentence a frequency plan gives.
pub const AS_TRACED: &str = "Loose ends are not extended or closed, and ribs stay at full height.";

pub(super) fn notes(
    lam: [f64; 2],
    asked: f64,
    unreached: Option<f64>,
    no_ribs: bool,
    vent: bool,
) -> Vec<String> {
    let mut notes = vec![IDEAL_BUCKLING.to_string()];
    if no_ribs && lam[0] + 1e-9 >= asked {
        notes.push(already_enough(lam[0], asked));
    } else if no_ribs {
        notes.push(reached_short(lam[1], asked));
    } else {
        notes.push(buckles_at(lam[1], lam[0]));
        if unreached.is_some() {
            notes.push(reached_short(lam[1], asked));
        }
        // As a frequency plan, a buckling plan leaves each trace where it stopped and
        // plans no comparisons. Say so, or the card's loose-end line reads as a fault.
        notes.push(AS_TRACED.to_string());
    }
    if vent {
        notes.push("Venting was skipped: a buckling plan is not notched.".to_string());
    }
    notes
}

#[cfg(test)]
mod sentences {
    use super::{against_case, already_enough, buckles_at, reached_short, IDEAL_BUCKLING};

    #[test]
    fn the_owners_sentences_are_verbatim() {
        assert_eq!(
            IDEAL_BUCKLING,
            "This is the ideal buckling load. A curved wall, or one that isn't perfectly flat, can buckle well below it."
        );
        assert_eq!(
            buckles_at(3.1, 0.9),
            "Buckles at 3.1× the load (was 0.9×)."
        );
        assert_eq!(
            already_enough(3.2, 2.0),
            "The wall already holds 3.2× this load before it buckles, above the 2× asked. No ribs needed."
        );
        assert_eq!(
            reached_short(1.7, 3.0),
            "Reached 1.7× of the 3× asked: no further rib pays enough."
        );
        assert_eq!(against_case("edge push"), "Against case: edge push");
        assert_eq!(buckles_at(1.5, 2.0), "Buckles at 1.5× the load (was 2×).");
    }
}
