//! What the wide faces of a belt stand on: the columns under them, from the
//! interface down to the belt or the part.

use rayon::prelude::*;

use super::{
    boxes_within, clip_half, components, find, join_columns, overlaps, solid_area, Bounds,
    FloorPlane,
};
use crate::adaptive::LayerBand;
use crate::audit::SLENDER_LIMIT;
use crate::poly::{
    boolean_union, clip_to_rect, drop_slivers, local_diff, local_union, loop_bounds, offset_loops,
    Loop,
};

/// A face on a belt that reaches at least this far along the plate, in any
/// direction, stands on a column, mm. A tree holds a smaller one on a tip or
/// two that meet in one trunk.
const COLUMN_FACE_MM: f64 = 8.0;

/// The pieces of `faces`, each layer's interface, that belong to a face wide
/// enough for a column. Pieces of neighbouring layers that overlap are one
/// face. `None` when no face is that wide.
pub(super) fn wide_faces(
    faces: &[Vec<Loop>],
    bands: &[LayerBand],
    floor: FloorPlane,
) -> Option<Vec<Vec<Loop>>> {
    let pieces: Vec<Vec<(Vec<Loop>, Bounds)>> = faces
        .par_iter()
        .map(|face| {
            components(face)
                .into_iter()
                .filter_map(|loops| loop_bounds(&loops).map(|b| (loops, b)))
                .collect()
        })
        .collect();
    let starts: Vec<usize> = pieces
        .iter()
        .scan(0, |at, here| {
            let start = *at;
            *at += here.len();
            Some(start)
        })
        .collect();
    let links: Vec<Vec<(usize, usize)>> = (1..pieces.len())
        .into_par_iter()
        .map(|i| {
            let mut out = Vec::new();
            for (k, (upper, a)) in pieces[i].iter().enumerate() {
                for (j, (lower, b)) in pieces[i - 1].iter().enumerate() {
                    if boxes_within(Some(*a), Some(*b), 0.0) && overlaps(lower, upper, 0.01) {
                        out.push((starts[i - 1] + j, starts[i] + k));
                    }
                }
            }
            out
        })
        .collect();
    let mut root: Vec<usize> = (0..pieces.iter().map(Vec::len).sum()).collect();
    for &(a, b) in links.iter().flatten() {
        let (a, b) = (find(&mut root, a), find(&mut root, b));
        root[a.max(b)] = a.min(b);
    }
    // Per face, its box seen from above: a plumb line keeps its place there.
    let mut plan = vec![([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]); root.len()];
    for (i, here) in pieces.iter().enumerate() {
        let fallen = floor.fall(bands[i].z);
        for (k, (_, (lo, hi))) in here.iter().enumerate() {
            let (min, max) = &mut plan[find(&mut root, starts[i] + k)];
            *min = [min[0].min(lo[0]), min[1].min(lo[1] + fallen)];
            *max = [max[0].max(hi[0]), max[1].max(hi[1] + fallen)];
        }
    }
    let wide = |r: usize| {
        let (min, max) = plan[r];
        (max[0] - min[0]).max((max[1] - min[1]) * floor.cos_a()) >= COLUMN_FACE_MM
    };
    let mut any = false;
    let out = pieces
        .iter()
        .zip(&starts)
        .map(|(here, &start)| {
            let mut kept = Vec::new();
            for (k, (loops, _)) in here.iter().enumerate() {
                if wide(find(&mut root, start + k)) {
                    any = true;
                    kept.extend(loops.iter().cloned());
                }
            }
            kept
        })
        .collect();
    any.then_some(out)
}

/// Columns that stand no further apart than this become one, mm: two thin
/// ones side by side stand less firm than one of both.
const APART_MM: f64 = 2.0;

/// What starts on each layer it names, highest layer last.
type Starts = Vec<(usize, Vec<Loop>)>;

/// The columns under `aged`, the interface each layer hands over, as they
/// stand on every layer below it, before they keep clear of the part.
///
/// A column falls along gravity until it lands on the part or meets the belt,
/// and widens on its way: see [`stout`]. Faces so far apart that their columns
/// never meet are followed side by side.
pub(super) fn carry_columns(
    aged: Vec<Vec<Loop>>,
    bands: &[LayerBand],
    contours: &[Vec<Loop>],
    gaps: &[Vec<Loop>],
    floor: Option<FloorPlane>,
    stopped: impl Fn() -> bool + Sync,
) -> Option<Vec<Vec<Loop>>> {
    let mut columns: Vec<Vec<Loop>> = vec![Vec::new(); bands.len()];
    let groups: Vec<Vec<(usize, Vec<Loop>)>> = apart(aged, bands, floor)
        .into_par_iter()
        .map(|starts| carry(starts, bands, contours, gaps, floor, &stopped))
        .collect();
    if stopped() {
        return None;
    }
    for (i, region) in groups.into_iter().flatten() {
        let here = &mut columns[i];
        if boxes_within(loop_bounds(here), loop_bounds(&region), 0.0) {
            *here = boolean_union(here, &region);
        } else {
            here.extend(region);
        }
    }
    Some(columns)
}

/// `aged` in groups whose columns stay apart all the way down. Seen from
/// above, where a plumb column keeps its place, no column reaches further past
/// its face than it takes to be `STOUT_MOST_MM` wide.
fn apart(aged: Vec<Vec<Loop>>, bands: &[LayerBand], floor: Option<FloorPlane>) -> Vec<Starts> {
    let lean = floor.map_or(1.0, FloorPlane::cos_a);
    let most = floor.map_or([0.0; 2], |_| [STOUT_MOST_MM, STOUT_MOST_MM / lean]);
    let reach = |(min, max): Bounds| -> Bounds {
        let pad = [0, 1].map(|k| (most[k] - (max[k] - min[k])).max(0.0) * 0.5 + APART_MM);
        (
            [min[0] - pad[0], min[1] - pad[1]],
            [max[0] + pad[0], max[1] + pad[1]],
        )
    };
    let mut groups: Vec<(Bounds, Starts)> = Vec::new();
    // Takes in every group `new` can meet. It may meet others once it has.
    let add = |groups: &mut Vec<(Bounds, Starts)>, mut new: (Bounds, Starts)| {
        loop {
            let (own, before) = (reach(new.0), groups.len());
            groups.retain_mut(|(bounds, starts)| {
                let meets = boxes_within(Some(reach(*bounds)), Some(own), 0.0);
                if meets {
                    let ((min, max), (lo, hi)) = (&mut new.0, *bounds);
                    *min = [min[0].min(lo[0]), min[1].min(lo[1])];
                    *max = [max[0].max(hi[0]), max[1].max(hi[1])];
                    new.1.append(starts);
                }
                !meets
            });
            if groups.len() == before {
                break;
            }
        }
        groups.push(new);
    };
    for (i, region) in aged.into_iter().enumerate() {
        let fallen = floor.map_or(0.0, |floor| floor.fall(bands[i].z));
        for piece in components(&region) {
            if let Some((min, max)) = loop_bounds(&piece) {
                let plan = ([min[0], min[1] + fallen], [max[0], max[1] + fallen]);
                add(&mut groups, (plan, vec![(i, piece)]));
            }
        }
    }
    groups
        .into_iter()
        .map(|(_, mut starts)| {
            starts.sort_by_key(|(i, _)| *i);
            starts
        })
        .collect()
}

/// One group's columns on every layer they stand on.
fn carry(
    mut starts: Starts,
    bands: &[LayerBand],
    contours: &[Vec<Loop>],
    gaps: &[Vec<Loop>],
    floor: Option<FloorPlane>,
    stopped: &(impl Fn() -> bool + Sync),
) -> Vec<(usize, Vec<Loop>)> {
    let mut out = Vec::new();
    let top = starts.last().map_or(0, |(i, _)| i + 1);
    let mut column: Vec<Loop> = Vec::new();
    // Whether it has widened or lost a piece since its gaps were closed.
    let mut changed = false;
    for i in (0..top).rev() {
        if stopped() || (column.is_empty() && starts.is_empty()) {
            break;
        }
        if !column.is_empty() {
            // One that meets the belt goes on past it until all of it is
            // through. Cut there, the last of its foot would pass for a thin
            // column, and widen again on every layer along the belt.
            out.push(match floor {
                Some(floor) => {
                    let fall = floor.fall(bands[i + 1].height);
                    for p in column.iter_mut().flatten() {
                        p[1] += fall;
                    }
                    let belt = floor.y_max(bands[i].z);
                    column.retain(|l| l.iter().any(|p| p[1] < belt));
                    (i, clip_half(&column, belt))
                }
                None => (i, column.clone()),
            });
        }
        while let Some((_, new)) = starts.pop_if(|(k, _)| *k == i) {
            column = join(column, new);
        }
        let step = steps(&bands[i], floor);
        if changed && step {
            column = join_columns(&column, APART_MM);
            changed = false;
        }
        let grown = floor.map_or(Vec::new(), |floor| stout(&column, &bands[i], floor, step));
        if !grown.is_empty() {
            column = local_union(&column, &local_diff(&grown, &gaps[i]));
            changed = true;
        }
        let whole = solid_area(&column);
        let speck = if floor.is_some() { 0.02 } else { 0.15 };
        column = drop_slivers(local_diff(&column, &contours[i]), speck);
        changed |= solid_area(&column) < whole - 1e-3;
    }
    out
}

/// `column` and what starts `new` beside it, joined where they stand no
/// further apart than `APART_MM`. The rest of it has no such gap.
fn join(column: Vec<Loop>, new: Vec<Loop>) -> Vec<Loop> {
    let Some((min, max)) = loop_bounds(&new) else {
        return column;
    };
    let pad = APART_MM + 0.5;
    let mut near = clip_to_rect(&column, min.map(|v| v - pad), max.map(|v| v + pad));
    near.extend(new);
    local_union(&column, &join_columns(&near, APART_MM))
}

/// A column on a belt widens to this under its face, mm. One a bead thick is
/// a fence, and gives way to the head.
const STOUT_MM: f64 = 2.8;
/// It gains this much on each side for every millimetre it falls until then.
const STOUT_NECK: f64 = 0.4;
/// Then it keeps to the slender rule: for every millimetre it falls it is
/// this much wider, across the belt and along it, until it is this wide.
const STOUT_TAPER: f64 = 1.0 / SLENDER_LIMIT;
const STOUT_MOST_MM: f64 = 12.0;
/// It widens so once for every stretch of this length it falls, mm. What it
/// gains in one layer is lost in the rounding of an outline.
const STOUT_STEP_MM: f64 = 2.0;
/// The narrowest column that prints as more than one line, mm.
const STOUT_LEAST_MM: f64 = 0.7;

/// Whether a column passes another `STOUT_STEP_MM` of its way down on layer
/// `band`. A layer that leans lies further down than it is thick.
fn steps(band: &LayerBand, floor: Option<FloorPlane>) -> bool {
    let lean = floor.map_or(1.0, FloorPlane::cos_a);
    let past = |z: f64| (z / lean / STOUT_STEP_MM).floor();
    past(band.z) != past(band.z - band.height)
}

/// Those of `columns` on layer `band` that stand wider one layer further down:
/// the narrow ones, and on a `step` those that keep to the slender rule.
fn stout(columns: &[Loop], band: &LayerBand, floor: FloorPlane, step: bool) -> Vec<Loop> {
    let mut grown = Vec::new();
    // A layer leans, so it holds a longer piece of a column than its cross
    // section on the plate.
    let lean = floor.cos_a();
    let taper = if step {
        STOUT_TAPER * STOUT_STEP_MM * 0.5
    } else {
        0.0
    };
    for comp in components(columns) {
        let Some((min, max)) = loop_bounds(&comp) else {
            continue;
        };
        let (across, along) = (max[0] - min[0], max[1] - min[1]);
        let grow = |size: f64, lean: f64| {
            if size < STOUT_MM {
                STOUT_NECK * band.height + (STOUT_LEAST_MM - size).max(0.0) * 0.5
            } else if size * lean < STOUT_MOST_MM {
                taper / lean
            } else {
                0.0
            }
        };
        let mut by = [grow(across, 1.0), grow(along, lean)];
        // A strip that runs askew is thin though its box is not.
        if across >= STOUT_MM && along >= STOUT_MM && !roomy(&comp, STOUT_MM * 0.5) {
            by[1] = STOUT_NECK * band.height;
        }
        let most = by[0].max(by[1]);
        if most > 0.0 {
            grown.extend(clip_to_rect(
                &offset_loops(&comp, most),
                [min[0] - by[0], min[1] - by[1]],
                [max[0] + by[0], max[1] + by[1]],
            ));
        }
    }
    grown
}

/// Whether a circle of radius `r` fits in `region`, one piece and its holes.
fn roomy(region: &[Loop], r: f64) -> bool {
    let around = |l: &Loop| -> f64 {
        l.iter()
            .zip(l.iter().cycle().skip(1))
            .map(|(p, q)| (p[0] - q[0]).hypot(p[1] - q[1]))
            .sum()
    };
    // What lies within `r` of an outline covers at most its length times `r`,
    // and a circle more around a hole. Most columns have more area than that,
    // which saves trying it.
    let holes = region.len().saturating_sub(1) as f64;
    let edge = region.iter().map(around).sum::<f64>() * r + std::f64::consts::PI * r * r * holes;
    solid_area(region) > edge || !offset_loops(region, -r).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> Loop {
        vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    }

    /// The columns under `faces`, each `(layer, face)`, over a belt they do
    /// not reach.
    fn carried(faces: &[(usize, Loop)]) -> Vec<Vec<Loop>> {
        let bands: Vec<LayerBand> = (0..100)
            .map(|index| LayerBand {
                index,
                z: (index + 1) as f64 * 0.2,
                height: 0.2,
            })
            .collect();
        let mut aged = vec![Vec::new(); bands.len()];
        for (i, face) in faces {
            aged[*i].push(face.clone());
        }
        let none = vec![Vec::new(); bands.len()];
        let floor = Some(FloorPlane::new(1.0, 0.0, 200.0));
        carry_columns(aged, &bands, &none, &none, floor, || false).unwrap()
    }

    #[test]
    fn faces_far_apart_stand_on_the_columns_each_has_alone() {
        let (a, b) = (
            (95, rect(0.0, 0.0, 9.0, 1.0)),
            (60, rect(40.0, 5.0, 1.0, 9.0)),
        );
        let both = carried(&[a.clone(), b.clone()]);
        let (a, b) = (carried(&[a]), carried(&[b]));
        for i in 0..both.len() {
            assert_eq!(both[i].len(), a[i].len() + b[i].len(), "layer {i}");
            for l in a[i].iter().chain(&b[i]) {
                assert!(both[i].contains(l), "layer {i}");
            }
        }
        assert!(!a[94].is_empty() && b[60].is_empty() && !b[59].is_empty());
    }

    #[test]
    fn columns_a_little_apart_become_one() {
        // Plumb on a 45 degree belt is a layer's height further along it.
        let near = [
            (90, rect(0.0, 0.0, 9.0, 3.0)),
            (80, rect(0.0, 6.5, 9.0, 3.0)),
        ];
        let columns = carried(&near);
        assert_eq!(components(&columns[85]).len(), 1);
        assert_eq!(components(&columns[70]).len(), 1, "{:?}", columns[70]);
        let far = [near[0].clone(), (80, rect(0.0, 9.0, 9.0, 3.0))];
        assert_eq!(components(&carried(&far)[70]).len(), 2);
    }

    #[test]
    fn a_circle_fits_where_a_strip_is_wide_enough() {
        let askew = |w: f64, l: f64| -> Vec<Loop> {
            let turn = |[x, y]: [f64; 2]| [0.8 * x - 0.6 * y, 0.6 * x + 0.8 * y];
            vec![rect(0.0, 0.0, l, w).into_iter().map(turn).collect()]
        };
        for l in [3.0, 6.0, 30.0] {
            assert!(!roomy(&askew(2.7, l), 1.4), "{l}");
            assert!(roomy(&askew(2.9, l), 1.4), "{l}");
        }
        // A frame is as thin as its sides, however much area it has.
        let mut hole = rect(2.0, 2.0, 40.0, 40.0);
        hole.reverse();
        assert!(!roomy(&[rect(0.0, 0.0, 44.0, 44.0), hole], 1.4));
    }
}
