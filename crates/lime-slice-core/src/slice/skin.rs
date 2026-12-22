use crate::adaptive::LayerBand;
use crate::poly::{
    boolean_diff, boolean_intersect, has_core, holds_circle, loop_bounds, offset_loops,
    resolve_nonzero, signed_area, Loop,
};
use crate::strategy::ResolvedStrategy;
use crate::toolpath::{island_loops, solid_row_angle, ShellBand, Skin, SkinRows, STRIP_MM};
use rayon::iter::{IntoParallelIterator, ParallelIterator};
use std::sync::Arc;

pub(super) fn roof_distances(
    bands: &[LayerBand],
    contours: &[Vec<Loop>],
    wall_stack: f64,
) -> Vec<f64> {
    let n = bands.len();
    let roof: Vec<bool> = (0..n)
        .into_par_iter()
        .map(|i| {
            i + 1 >= n
                || exposed_past_walls(
                    &contours[i],
                    contours.get(i + 1).map(Vec::as_slice).unwrap_or(&[]),
                    wall_stack,
                )
        })
        .collect();
    let mut dist = vec![0.0; n];
    let mut since = 0.0;
    for i in (0..n).rev() {
        if roof[i] {
            since = 0.0;
        }
        dist[i] = since;
        since += bands[i].height;
    }
    dist
}

/// Each layer's skin at both pairs of shell depths `shell_depths` gives,
/// speed's first. A floor is the area of a layer that the layer below does
/// not cover, and a roof the area the layer above does not cover; the first
/// layer is all floor and the last all roof. A layer's bottom skin is every
/// floor whose underside is within the bottom depth below its top, and its
/// top skin every roof within the top depth above it, each clipped to the
/// layer. Inside a closed part neither reaches, so it prints as interior.
///
/// With `shallow`, a floor or roof thinner than the walls is kept, and the
/// walls are taken off the joined skin instead. A slope so shallow that each
/// layer steps past half the walls exposes such a strip on every layer: alone
/// each is closed by the walls, but the strips of the shell depth together
/// make a skin, and without it the slab between the walls prints hollow. Its
/// floors are one layer deeper than the shell: the first is strands laid over
/// a support's gap, or over air, and carries little.
///
/// With `under_walls`, a layer whose walls stand, a whole wall stack wide, on
/// the interior of the layer below gets top skin under them, `UNDER_WALLS_MM`
/// deep: see `under_walls`. Without it those walls print on whatever sparse
/// infill is there, which is nothing where no roof asked for lightning.
///
/// A floor that comes whole in one layer also names the way its rows run, so
/// that a support can lay its own across them.
pub(super) fn skin_regions(
    bands: &[LayerBand],
    contours: &[Vec<Loop>],
    line_width: f64,
    wall_stack: f64,
    shallow: bool,
    under_walls: bool,
) -> [Vec<Arc<Skin>>; 2] {
    let n = bands.len();
    let exposed = |current: &[Loop], other: &[Loop]| {
        if shallow {
            uncovered(current, Some(&[other.to_vec()]))
        } else {
            exposed_core(current, other, wall_stack)
        }
    };
    let floors: Vec<Vec<Loop>> = (0..n)
        .into_par_iter()
        .map(|i| match i {
            0 => contours[0].clone(),
            _ => exposed(&contours[i], &contours[i - 1]),
        })
        .collect();
    let rows: Vec<Vec<SkinRows>> = (0..n)
        .into_par_iter()
        .map(|i| match i {
            0 => Vec::new(),
            _ => whole_faces(&floors[i], line_width, bands[i].index, shallow),
        })
        .collect();
    let roofs: Vec<Vec<Loop>> = (0..if shallow { 0 } else { n })
        .into_par_iter()
        .map(|i| match contours.get(i + 1) {
            None => contours[i].clone(),
            Some(above) => exposed(&contours[i], above),
        })
        .collect();
    let ceilings: Vec<Vec<Loop>> = if under_walls {
        (0..n)
            .into_par_iter()
            .map(|i| match contours.get(i + 1) {
                Some(above) => self::under_walls(&contours[i], above, wall_stack),
                None => Vec::new(),
            })
            .collect()
    } else {
        Vec::new()
    };
    let at = |(bottom, top): (f64, f64)| -> Vec<Arc<Skin>> {
        (0..n)
            .into_par_iter()
            .map(|i| {
                let current = &contours[i];
                // The lowest floor and the highest roof in reach of the shell.
                let floor = (0..=i).rev().take_while(|&f| {
                    let dist = bands[f..=i].iter().fold(0.0, |d, b| d + b.height);
                    let strands = if shallow { bands[f].height } else { 0.0 };
                    dist <= bottom + strands + 1e-6
                });
                let floor = floor.last().unwrap_or(i + 1);
                let roof = (i..n).take_while(|&r| {
                    let above = bands[i + 1..=r].iter().rev();
                    above.fold(0.0, |d, b| d + b.height) <= top
                });
                let roof = roof.last().map_or(i, |r| r + 1);
                let over = (i..ceilings.len()).take_while(|&r| {
                    let above = bands[i + 1..=r].iter();
                    above.fold(0.0, |d, b| d + b.height) <= UNDER_WALLS_MM + 1e-6
                });
                let mut over: Vec<Loop> = over.flat_map(|r| ceilings[r].clone()).collect();
                let (bottom, top) = if shallow {
                    let below = floor.checked_sub(1).map(|j| &contours[j..i]);
                    let bare = uncovered(current, contours.get(i + 1..=roof));
                    let top = if over.is_empty() {
                        bare
                    } else {
                        over.extend(bare);
                        clipped_union(current, over)
                    };
                    (
                        cored(uncovered(current, below), wall_stack),
                        cored(top, wall_stack),
                    )
                } else {
                    let under = floors[floor..=i].concat();
                    over.splice(0..0, roofs[i..roof].concat());
                    (clipped_union(current, under), clipped_union(current, over))
                };
                Arc::new(Skin {
                    bottom,
                    top,
                    rows: rows[i].clone(),
                })
            })
            .collect()
    };
    [at(SPEED_SHELLS), at(TOUGH_SHELLS)]
}

/// The rows of each piece of `floor` that comes whole in one layer: wider
/// both ways than the strip a slope adds to a layer. They run the way the
/// skin of layer `index` runs anyway.
///
/// A strand laid over a gap is thinner than the row it gets, so with
/// `strands` the rows close up until each touches the last. A face one layer
/// thick was a curtain of loose threads.
fn whole_faces(floor: &[Loop], line_width: f64, index: usize, strands: bool) -> Vec<SkinRows> {
    let wide = |island: &Vec<Loop>| {
        loop_bounds(island).is_some_and(|(lo, hi)| (0..2).all(|d| hi[d] - lo[d] > STRIP_MM))
            && holds_circle(island, STRIP_MM * 0.5)
    };
    island_loops(floor)
        .into_iter()
        .filter(wide)
        .map(|face| SkinRows {
            angle: solid_row_angle(&face, line_width, index),
            pitch: if strands { STRAND_PITCH } else { 1.0 },
            region: offset_loops(&face, line_width * 2.0),
        })
        .collect()
}

/// Row to row, the strands that close a face laid over a gap, in line widths.
const STRAND_PITCH: f64 = 0.85;

/// How far the rows of a short bridge run on over what holds its ends, mm.
const BRIDGE_END_MM: f64 = 3.0;

/// Core of an exposed island, past half the walls, that makes it skin, mm².
pub(super) const SKIN_CORE_MM2: f64 = 0.05;

/// How deep the skin under walls standing on interior reaches, mm.
pub(super) const UNDER_WALLS_MM: f64 = 1.2;

/// Where the walls of `above` stand on the interior of `current`, past the
/// walls of `current`, grown back to the width of those walls. Only a stretch
/// a whole wall stack wide counts: a slope steps its walls in by less than
/// that a layer and stands on the walls below, while a lip or a comb born
/// over a slot lands its walls on nothing.
pub(super) fn under_walls(current: &[Loop], above: &[Loop], wall_stack: f64) -> Vec<Loop> {
    if current.is_empty() || above.is_empty() {
        return Vec::new();
    }
    let core = offset_loops(current, -wall_stack);
    if core.is_empty() {
        return Vec::new();
    }
    let band = boolean_diff(above, &offset_loops(above, -wall_stack));
    let landed = boolean_intersect(&core, &band);
    let wide: Vec<Loop> = island_loops(&landed)
        .into_iter()
        .filter(|island| has_core(island, wall_stack * 0.48, SKIN_CORE_MM2))
        .flatten()
        .collect();
    if wide.is_empty() {
        return wide;
    }
    offset_loops(&wide, wall_stack * 0.5 + 0.05)
}

/// Bottom and top shell depths, mm: speed's, and a strategy's over 0.6 toughness.
pub(super) const SPEED_SHELLS: (f64, f64) = (0.6, 0.6);
pub(super) const TOUGH_SHELLS: (f64, f64) = (1.2, 1.0);

/// Mark on each layer's skins the short bridges, no longer than `max_span`,
/// that print without support at overhang angle `angle_deg`: the same
/// bridges the support demand leaves out.
pub(super) fn mark_bridges(
    skins: &mut [Vec<Arc<Skin>>; 2],
    bands: &[LayerBand],
    contours: &[Vec<Loop>],
    angle_deg: f64,
    max_span: f64,
) {
    let found: Vec<Vec<SkinRows>> = (0..bands.len())
        .into_par_iter()
        .map(|i| {
            crate::support::layer_bridges(bands, contours, i, angle_deg, max_span)
                .into_iter()
                .map(|b| SkinRows {
                    region: offset_loops(&b.region, BRIDGE_END_MM),
                    angle: b.angle,
                    pitch: 1.0,
                })
                .collect()
        })
        .collect();
    for set in skins.iter_mut() {
        for (skin, bridges) in set.iter_mut().zip(&found) {
            if !bridges.is_empty() {
                let rows = &mut Arc::make_mut(skin).rows;
                rows.splice(0..0, bridges.iter().cloned());
            }
        }
    }
}

/// The skin of a layer, of `skins` at both shell depths, for `strategy`.
pub(super) fn skin_of(skins: [&Arc<Skin>; 2], strategy: &ResolvedStrategy) -> Arc<Skin> {
    Arc::clone(skins[usize::from(strategy.toughness > 0.6)])
}

/// The band a layer over `contour` is in for `strategy`, whose skin `skin` is.
/// Skin that lies all under the walls prints nothing, so the layer is interior
/// and its infill combines. On a belt every layer has such a hairline, along
/// each face that is plumb or flat.
pub(super) fn shell_of(
    skin: &Skin,
    contour: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
) -> ShellBand {
    let band = skin.shell();
    if band == ShellBand::Interior || strategy.infill_combine <= 1 {
        return band;
    }
    let inside = offset_loops(contour, -line_width * strategy.walls as f64);
    let shows = |area: &[Loop]| {
        let shown = boolean_intersect(&inside, area);
        shown.iter().map(|l| signed_area(l)).sum::<f64>() >= SKIN_CORE_MM2
    };
    if shows(&skin.bottom) || shows(&skin.top) {
        band
    } else {
        ShellBand::Interior
    }
}

/// The part of `layer` inside any of `pieces`, which may overlap.
pub(super) fn clipped_union(layer: &[Loop], pieces: Vec<Loop>) -> Vec<Loop> {
    if pieces.is_empty() || layer.is_empty() {
        return Vec::new();
    }
    boolean_intersect(layer, &resolve_nonzero(pieces))
}

/// The islands of `current` that `other` does not cover, each kept only when
/// it reaches deeper than the walls. A thinner strip along the outline, as on
/// a slope, is closed by the walls; an island with any core left is skin.
pub(super) fn exposed_core(current: &[Loop], other: &[Loop], wall_stack: f64) -> Vec<Loop> {
    if current.is_empty() {
        return Vec::new();
    }
    if other.is_empty() {
        return current.to_vec();
    }
    let exposed = boolean_diff(current, other);
    island_loops(&exposed)
        .into_iter()
        .filter(|island| has_core(island, wall_stack * 0.5, SKIN_CORE_MM2))
        .flatten()
        .collect()
}

/// Every part of `current` that one of `others` does not cover, however thin.
/// `None` stands for layers past the end of the part, which cover nothing.
///
/// That is all of it but what they all have in common. The strips each leaves
/// of the next come out the same put together, in many more pieces.
fn uncovered(current: &[Loop], others: Option<&[Vec<Loop>]>) -> Vec<Loop> {
    let mut common = Vec::new();
    for (k, other) in others.unwrap_or_default().iter().enumerate() {
        common = if k == 0 {
            other.clone()
        } else {
            boolean_intersect(&common, other)
        };
        if common.is_empty() {
            break;
        }
    }
    boolean_diff(current, &common)
}

/// The islands of `skin` with a core past half the walls, as `exposed_core`
/// keeps them.
pub(super) fn cored(skin: Vec<Loop>, wall_stack: f64) -> Vec<Loop> {
    if skin.is_empty() {
        return skin;
    }
    island_loops(&skin)
        .into_iter()
        .filter(|island| has_core(island, wall_stack * 0.5, SKIN_CORE_MM2))
        .flatten()
        .collect()
}

/// `current` has area `other` does not cover, reaching deeper than the walls:
/// a roof when `other` is the layer above, a floor when it is the layer below.
/// A thinner strip along the outline, as on a slope, is closed by the walls.
pub(super) fn exposed_past_walls(current: &[Loop], other: &[Loop], wall_stack: f64) -> bool {
    if current.is_empty() {
        return false;
    }
    if other.is_empty() {
        return true;
    }
    let exposed = boolean_diff(current, other);
    if exposed.is_empty() {
        return false;
    }
    let core = offset_loops(&exposed, -wall_stack * 0.5);
    core.iter().map(|l| signed_area(l)).sum::<f64>() >= 1.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::poly::boolean_union;

    #[test]
    fn what_a_stack_leaves_bare_is_every_strip_its_layers_leave() {
        let rect = |x: f64, y: f64, w: f64, h: f64| -> Loop {
            vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
        };
        let area = |loops: &[Loop]| loops.iter().map(|l| signed_area(l)).sum::<f64>();
        let layer = [rect(0.0, 0.0, 20.0, 10.0)];
        // A slope of 1 mm steps with a post beside it, over a pocket.
        let mut pocket = rect(12.0, 4.0, 3.0, 3.0);
        pocket.reverse();
        let others = [
            vec![rect(1.0, 0.0, 20.0, 10.0), rect(-3.0, 0.0, 3.5, 2.0)],
            vec![rect(2.0, 0.0, 20.0, 10.0), pocket],
            vec![rect(3.0, 0.0, 20.0, 10.0)],
        ];
        let strips: Vec<Loop> = others
            .iter()
            .flat_map(|other| boolean_diff(&layer, other))
            .collect();
        let bare = uncovered(&layer, Some(&others));
        assert!((area(&bare) - (30.0 + 9.0)).abs() < 1e-6, "{bare:?}");
        assert!(area(&boolean_diff(&strips, &bare)).abs() < 1e-6);
        assert!(area(&boolean_diff(&bare, &boolean_union(&strips, &[]))).abs() < 1e-6);
        // Past the end of the part, and over a layer with nothing on it.
        assert_eq!(area(&uncovered(&layer, None)), 200.0);
        assert_eq!(area(&uncovered(&layer, Some(&[Vec::new()]))), 200.0);
    }
}
