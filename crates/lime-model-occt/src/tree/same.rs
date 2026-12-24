//! Whether an incoming op asks for what a stored node already built.

use serde_json::Value;
use std::collections::HashSet;

use super::EDGE_MATCH_MM;
use super::joints::keep_built;
use super::ops::{EdgePick, EdgeRef, FacePick, FaceRef, Neutral, Op};
use super::partition::PartitionCut;

/// Whether `incoming` asks for the op `stored` already is. A stored edge matches an index pick by
/// index and a reference by midpoint and length, since a rebuild may have renumbered it.
pub(super) fn same_request(stored: &Op, incoming: &Op) -> bool {
    // --- Split to print. The stored op keeps only the connectors that built (D6), so a retried apply of the op as
    // asked is the same step when what it placed holds what was kept.
    if let (Op::Partition { cuts: kept, .. }, Op::Partition { cuts: asked, .. }) = (stored, incoming) {
        let ids = |cut: &PartitionCut| -> HashSet<String> {
            cut.connectors
                .get("placed")
                .and_then(Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(|row| row.get("id").and_then(Value::as_str).map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default()
        };
        if kept.len() == asked.len() && kept.iter().zip(asked).all(|(k, a)| ids(k).is_subset(&ids(a))) {
            let mut trimmed = asked.clone();
            let built: HashSet<String> = kept.iter().flat_map(ids).collect();
            keep_built(&mut trimmed, &built);
            let mut asked_op = incoming.clone();
            if let Op::Partition { cuts, .. } = &mut asked_op {
                *cuts = trimmed;
            }
            return stored == &asked_op;
        }
        return false;
    }
    let (stored_edges, incoming_edges) = match (stored, incoming) {
        (
            Op::Fillet {
                edges: a,
                size: x,
                continuity: xc,
                rho: xr,
                variable: xv,
            },
            Op::Fillet {
                edges: b,
                size: y,
                continuity: yc,
                rho: yr,
                variable: yv,
            },
        ) if x == y && xc == yc && xr == yr && xv == yv && a.len() == b.len() => (a, b),
        (
            Op::Chamfer {
                edges: a,
                size: x,
                size2: x2,
                angle_deg: xa,
                flip: xf,
            },
            Op::Chamfer {
                edges: b,
                size: y,
                size2: y2,
                angle_deg: ya,
                flip: yf,
            },
        ) if x == y && x2 == y2 && xa == ya && xf == yf && a.len() == b.len() => (a, b),
        (Op::Fillet { .. } | Op::Chamfer { .. }, _) => return false,
        // DE2a. A settled move is stored where it went, so only that place is the same step again.
        (
            Op::MoveEdges { edges: a, offset: x, stay: p, settle: s },
            Op::MoveEdges { edges: b, offset: y, stay: q, settle: t },
        ) if x == y && p == q && s == t && a.len() == b.len() => (a, b),
        (Op::MoveEdges { .. }, _) => return false,
        // --- Print transitions: the edges as a blend's, the rest as stored.
        (Op::Transition { edges: a, .. }, Op::Transition { edges: b, .. }) => {
            let mut left = stored.clone();
            let mut right = incoming.clone();
            for one in [&mut left, &mut right] {
                if let Op::Transition { edges, .. } = one {
                    edges.clear();
                }
            }
            if left != right || a.len() != b.len() {
                return false;
            }
            (a, b)
        }
        // K3. A stored face matches an index pick by index, and a reference by its centre and area.
        (
            Op::Extrude {
                up_to: Some(stored_face),
                ..
            },
            Op::Extrude {
                up_to: Some(incoming_face),
                ..
            },
        ) => {
            let stored_face = *stored_face;
            let incoming_face = *incoming_face;
            let mut left = stored.clone();
            let mut right = incoming.clone();
            if let Op::Extrude { up_to, .. } = &mut left {
                *up_to = None;
            }
            if let Op::Extrude { up_to, .. } = &mut right {
                *up_to = None;
            }
            return left == right && match (stored_face, incoming_face) {
                (FacePick::Ref(have), FacePick::Index(index)) => have.index == index,
                (FacePick::Ref(have), FacePick::Ref(want)) => same_face(&have, &want),
                (have, want) => have == want,
            };
        }
        // K4: a stored face reference matches an index pick of that face, as a shell's open face does.
        (
            Op::FaceExtrude {
                face: stored_face,
                distance: stored_distance,
                draft_deg: stored_draft,
                up_to: stored_up_to,
            },
            Op::FaceExtrude {
                face: incoming_face,
                distance: incoming_distance,
                draft_deg: incoming_draft,
                up_to: incoming_up_to,
            },
        ) => {
            return stored_distance == incoming_distance
                && stored_draft == incoming_draft
                && same_face_pick(stored_face, incoming_face)
                && match (stored_up_to, incoming_up_to) {
                    (None, None) => true,
                    (Some(stored), Some(incoming)) => same_face_pick(stored, incoming),
                    _ => false,
                }
        }
        (
            Op::ReplaceFace {
                face: a_face,
                sheet: a_sheet,
            },
            Op::ReplaceFace {
                face: b_face,
                sheet: b_sheet,
            },
        ) => return a_sheet == b_sheet && same_face_pick(a_face, b_face),
        (
            Op::SplitFace {
                faces: a_faces,
                curve: a_curve,
                direction: a_dir,
            },
            Op::SplitFace {
                faces: b_faces,
                curve: b_curve,
                direction: b_dir,
            },
        ) => {
            return a_curve == b_curve
                && a_dir == b_dir
                && a_faces.len() == b_faces.len()
                && a_faces
                    .iter()
                    .zip(b_faces)
                    .all(|(a, b)| same_face_pick(a, b));
        }
        (Op::MoveFaces { faces: stored, settle: s }, Op::MoveFaces { faces: incoming, settle: t }) => {
            return s == t
                && stored.len() == incoming.len()
                && stored.iter().zip(incoming).all(|(stored, incoming)| {
                    stored.distance == incoming.distance
                        && same_face_pick(&stored.face, &incoming.face)
                })
        }
        // DE3. Settled ones are stored where they went, as an edge move is.
        (
            Op::TurnFace { face: a, point: p, axis: x, deg: d, settle: s },
            Op::TurnFace { face: b, point: q, axis: y, deg: e, settle: t },
        ) => return p == q && x == y && d == e && s == t && same_face_pick(a, b),
        (Op::MoveFeature { face: a, offset: x, settle: s, .. }, Op::MoveFeature { face: b, offset: y, settle: t, .. }) => {
            return x == y && s == t && same_face_pick(a, b);
        }
        // DE4. Every face that went is stored, the picked ones first: a retry names those.
        (Op::DeleteFaces { faces: stored }, Op::DeleteFaces { faces: incoming }) => {
            return incoming.iter().all(|one| stored.iter().any(|have| same_face_pick(have, one)))
                && stored.first().zip(incoming.first()).is_some_and(|(a, b)| same_face_pick(a, b));
        }
        (
            Op::Draft {
                faces: stored_faces,
                angle_deg: stored_angle,
                pull: stored_pull,
                neutral: stored_neutral,
            },
            Op::Draft {
                faces: incoming_faces,
                angle_deg: incoming_angle,
                pull: incoming_pull,
                neutral: incoming_neutral,
            },
        ) => {
            return stored_angle == incoming_angle
                && same_dir(stored_pull, incoming_pull)
                && stored_faces.len() == incoming_faces.len()
                && stored_faces
                    .iter()
                    .zip(incoming_faces)
                    .all(|(stored, incoming)| same_face_pick(stored, incoming))
                && same_neutral(stored_neutral, incoming_neutral)
        }
        (
            Op::Shell {
                thickness: x,
                open_faces: a,
            },
            Op::Shell {
                thickness: y,
                open_faces: b,
            },
        ) => {
            return x == y
                && a.len() == b.len()
                && a.iter().zip(b).all(|pair| match pair {
                    (FacePick::Ref(have), FacePick::Index(index)) => have.index == *index,
                    (FacePick::Ref(have), FacePick::Ref(want)) => same_face(have, want),
                    (have, want) => have == want,
                })
        }
        // The rib tool version changes face topology. Other source fields only describe the composite as typed.
        (Op::Group { steps: a, combine: p, source: x, .. }, Op::Group { steps: b, combine: q, source: y, .. }) => {
            return p == q && super::rib_tools::enabled(x) == super::rib_tools::enabled(y) && a.len() == b.len() && a.iter().zip(b).all(|(x, y)| same_request(x, y))
        }
        (Op::Group { .. }, _) | (_, Op::Group { .. }) => return false,
        _ => return stored == incoming,
    };
    stored_edges
        .iter()
        .zip(incoming_edges)
        .all(|pair| match pair {
            (EdgePick::Ref(have), EdgePick::Index(index)) => have.index == *index,
            (EdgePick::Ref(have), EdgePick::Ref(want)) => same_edge(have, want),
            (have, want) => have == want,
        })
}

/// Whether two resolved ops build the same solid. A join's `keepTool` is the plate's business, and its
/// tool's `object` and `name` only label it.
pub(super) fn same_build(a: &Op, b: &Op) -> bool {
    match (a, b) {
        (
            Op::Join {
                op: x,
                tool: t,
                relative: r,
                ..
            },
            Op::Join {
                op: y,
                tool: u,
                relative: q,
                ..
            },
        ) => x == y && t.key == u.key && t.node == u.node && r == q,
        // Keep old and compacted rib topology in distinct cache entries.
        (Op::Group { steps: a, combine: p, source: x, .. }, Op::Group { steps: b, combine: q, source: y, .. }) => {
            p == q && super::rib_tools::enabled(x) == super::rib_tools::enabled(y) && a.len() == b.len() && a.iter().zip(b).all(|(x, y)| same_build(x, y))
        }
        _ => a == b,
    }
}

fn same_dir(a: &[f64; 3], b: &[f64; 3]) -> bool {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let left = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
    let right = (b[0] * b[0] + b[1] * b[1] + b[2] * b[2]).sqrt();
    left > 1e-12 && right > 1e-12 && (dot / (left * right) - 1.0).abs() < 1e-9
}

fn same_neutral(stored: &Option<Neutral>, incoming: &Option<Neutral>) -> bool {
    match (stored, incoming) {
        (None, None) => true,
        (Some(Neutral::Face(stored)), Some(Neutral::Face(incoming))) => same_face_pick(stored, incoming),
        (
            Some(Neutral::Plane {
                origin: stored_origin,
                normal: stored_normal,
            }),
            Some(Neutral::Plane {
                origin: incoming_origin,
                normal: incoming_normal,
            }),
        ) => {
            stored_origin
                .iter()
                .zip(incoming_origin)
                .all(|(left, right)| (left - right).abs() < 1e-9)
                && same_dir(stored_normal, incoming_normal)
        }
        _ => false,
    }
}

/// A stored face matches an index pick by index, and a reference by centre and area.
fn same_face_pick(stored: &FacePick, incoming: &FacePick) -> bool {
    match (stored, incoming) {
        (FacePick::Ref(have), FacePick::Index(index)) => have.index == *index,
        (FacePick::Ref(have), FacePick::Ref(want)) => same_face(have, want),
        (have, want) => have == want,
    }
}

pub(super) fn same_face(a: &FaceRef, b: &FaceRef) -> bool {
    let d = (0..3)
        .map(|i| (a.mid[i] - b.mid[i]).powi(2))
        .sum::<f64>()
        .sqrt();
    d <= EDGE_MATCH_MM && (a.area_mm2 - b.area_mm2).abs() <= EDGE_MATCH_MM * a.area_mm2.abs().max(1.0)
}

pub(super) fn same_edge(a: &EdgeRef, b: &EdgeRef) -> bool {
    let d = (0..3)
        .map(|i| (a.mid[i] - b.mid[i]).powi(2))
        .sum::<f64>()
        .sqrt();
    d <= EDGE_MATCH_MM && (a.length_mm - b.length_mm).abs() <= EDGE_MATCH_MM
}
