use super::assemble::support_z_gap;
use super::brims::{belt_lines, belt_trunks, merge_spans, subtract_spans, BeltBrim};
use super::elapsed_ms;
use super::parts::{Contours, SupportPlan};
use super::regions::{split_edge, split_extrusions, split_rects, support_half_rects, RegionSplit};
use super::resolve::{resolve, shaft_scales};
use super::zones::layer_strategy;
use crate::poly::{boolean_union, clip_to_rect, distance_to_outline, in_solid, loop_bounds, Loop};
use crate::strategy::{
    pure, support_density, support_interface_density, support_speed, ResolvedStrategy,
};
use crate::support::tree::Foot;
use crate::support::{
    clear_of, clip_half, contact_clear, gap_above, gap_under, Disk, FloorPlane,
    SupportLayer, SupportOpts, Supports,
};
use crate::toolpath::{
    bed_feet, off_trunks, plan_belt_support, plan_body, plan_brim_lines, plan_interface,
    plan_support, plan_support_brim, plan_support_walls, plan_tree_support,
    BeltLine, Contact, Extrusion, SkinRows, Stand,
};
use crate::{
    BlendMode, PathKind, SliceSettings, Stage, StrategyId, SupportSource, SupportStyle, Watch,
};
use rayon::iter::{IntoParallelRefIterator, ParallelIterator};
use std::borrow::Cow;
use std::sync::Arc;
use std::time::Instant;

/// Supports for the part of `cut`, grown among `solid` when other objects
/// stand near, else among the part alone.
pub(super) fn plan_supports(
    cut: &Contours,
    blend: &BlendMode,
    settings: &SliceSettings,
    solid: Option<Arc<Vec<Vec<Loop>>>>,
    floor: Option<FloorPlane>,
    watch: &Watch,
) -> Result<SupportPlan, String> {
    let support_started = Instant::now();
    let mut opts = SupportOpts {
        angle_deg: settings.support_angle,
        z_gap: support_z_gap(settings),
        style: settings.support_style,
        branch_angle_deg: settings.branch_angle,
        tip_diameter: settings.tip_diameter,
        trunk_diameter: settings.trunk_diameter.max(settings.tip_diameter + 0.6),
        density: support_seed_weight(blend),
        load_factor: support_load_factor(blend),
        max_tip_spacing: support_tip_spacing(blend),
        job: settings.job,
        bead_width: settings.line_width,
        line_width: settings.line_width,
        bridge_mm: settings.support_bridge_mm,
        hold_thin: settings.support_hold_thin,
        ..SupportOpts::default()
    };
    opts.floor = floor;
    opts.avoidance = settings.support_avoidance && settings.support_style == SupportStyle::Tree;
    opts.strict_stacking =
        settings.support_strict_stacking && settings.support_style == SupportStyle::Tree;
    opts.source = settings.support_source;
    if settings.support_paint_join {
        opts.paint_join_mm = crate::support::PAINT_JOIN_MM;
    }
    if let Some(xy) = settings.support_xy_gap_mm {
        opts.xy_gap = xy;
    }
    if let Some(layers) = settings.support_interface_layers {
        opts.interface_layers = layers;
    }
    watch.begin(Stage::Supports, cut.bands.len().max(1) as u32);
    if watch.stopped(settings.job) {
        return Err("cancelled".into());
    }
    if !settings.supports {
        let in_air = cut.in_air(opts.angle_deg, &[], 0.0, settings.support_bridge_mm);
        if watch.stopped(settings.job) {
            return Err("cancelled".into());
        }
        watch.fill();
        return Ok(SupportPlan {
            supports: Arc::new(Supports::none(cut.bands.len(), &opts)),
            coverage: Vec::new(),
            in_air: Some(in_air),
            shaft: vec![0.0; cut.bands.len()],
            paths: (0..cut.bands.len()).map(|_| Arc::new(Vec::new())).collect(),
            solid: None,
            support_ms: elapsed_ms(support_started),
            toolpath_ms: 0.0,
        });
    }
    let among = solid.as_deref().map_or(&cut.contours, |s| s);
    let supports = Supports::build_with(
        &cut.bands,
        &cut.contours,
        among,
        &settings.support_paint,
        &opts,
        watch,
    );
    let Some(supports) = supports.filter(|_| !watch.stopped(settings.job)) else {
        return Err("cancelled".into());
    };
    let coverage = supports.coverage(&cut.bands, among);
    let support_ms = elapsed_ms(support_started);
    let shaft = shaft_scales(&supports.layers, settings.support_height_mult);
    let toolpath_started = Instant::now();
    let all: Vec<usize> = (0..cut.bands.len()).collect();
    let paths = paint(
        cut, among, &supports, &shaft, &all, blend, settings, watch, false, floor,
    )
    .into_iter()
    .map(Arc::new)
    .collect();
    let toolpath_ms = elapsed_ms(toolpath_started);
    // Painted only leaves the rest of the part to print over air, so say so.
    let in_air = (opts.source == SupportSource::Paint).then(|| {
        cut.in_air(
            opts.angle_deg,
            &settings.support_paint,
            opts.paint_join_mm,
            settings.support_bridge_mm,
        )
    });
    if watch.stopped(settings.job) {
        return Err("cancelled".into());
    }
    watch.fill();
    Ok(SupportPlan {
        supports: Arc::new(supports),
        coverage,
        in_air,
        shaft,
        paths,
        solid,
        support_ms,
        toolpath_ms,
    })
}

/// Support paths for each layer `which` names, in its order. `among` is what
/// the supports grew among: the part, and any object standing near it.
#[allow(clippy::too_many_arguments)]
pub(super) fn paint(
    cut: &Contours,
    among: &[Vec<Loop>],
    supports: &Supports,
    shaft: &[f64],
    which: &[usize],
    blend: &BlendMode,
    settings: &SliceSettings,
    watch: &Watch,
    count: bool,
    floor: Option<FloorPlane>,
) -> Vec<Vec<Extrusion>> {
    let (min, max) = cut.bounds;
    let layers = &supports.layers;
    // A belt foot spreads as wide as a trunk, as a trunk on the bed does.
    let spread = 0.5 * settings.trunk_diameter.max(settings.tip_diameter + 0.6) * 0.95;
    let (brims, anchors) = match floor {
        Some(floor) => belt_lines(cut, supports, floor, settings, spread),
        None => (Vec::new(), Vec::new()),
    };
    let z_gap = support_z_gap(settings);
    let carried = settings
        .support_interface_layers
        .unwrap_or_else(|| SupportOpts::default().interface_layers)
        .max(1) as usize;
    let mut painted: Vec<Vec<Extrusion>> = which
        .par_iter()
        .map(|&i| {
            let band = &cut.bands[i];
            let Some(layer) = layers.get(i).filter(|_| !watch.stopped(settings.job)) else {
                return Vec::new();
            };
            let feet = supports.belt_feet(&cut.bands, i, spread);
            let over = |k: usize| merged(among, gap_above(&cut.bands, k, z_gap));
            let round = Round {
                layer: i,
                over: if layer.interface.is_empty() {
                    Vec::new()
                } else {
                    let last = i.checked_sub(1).map_or(Cow::Borrowed(&[][..]), over);
                    std::iter::once(last)
                        .chain((i..=i + carried).map(over))
                        .collect()
                },
                below: merged(among, gap_under(&cut.bands, i, z_gap)),
                clear: contact_clear(settings.line_width, z_gap),
                faces: if layer.interface.is_empty() {
                    Vec::new()
                } else {
                    let faces = |k: usize| {
                        gap_above(&cut.bands, i + k - 1, z_gap)
                            .flat_map(|n| &cut.skins[0][n].rows)
                            .map(move |rows| (k, rows))
                    };
                    (2..carried + 2).flat_map(faces).collect()
                },
                under: i.checked_sub(1).map(|k| &layers[k]),
            };
            let paths = support_paths(
                band.z,
                band.height,
                &cut.contours[i],
                layer,
                shaft.get(i).copied().unwrap_or(0.0),
                blend,
                settings,
                min,
                max,
                i,
                floor,
                &feet,
                brims.get(i).and_then(Option::as_ref),
                anchors.get(i).and_then(Option::as_ref),
                &round,
            );
            if count {
                watch.tick();
            }
            paths
        })
        .collect();
    if settings.support_needle_contacts && floor.is_some() {
        debug_assert!(which.iter().copied().eq(0..cut.bands.len()));
        // Walk down so every backing check sees the original continuous line.
        for i in (1..painted.len().saturating_sub(1)).rev() {
            if cut.contours[i + 1].is_empty()
                || layers[i].interface.is_empty()
                || layers[i - 1].interface.is_empty()
            {
                continue;
            }
            let (below, here) = painted.split_at_mut(i);
            let (current, above) = here.split_first_mut().unwrap();
            needle_contacts(current, &below[i - 1], &above[0], &layers[i].interface);
        }
    }
    painted
}

/// A tip row must cross the full width of a thin strip and sit on an
/// identical continuous road. Keep split lines and wider roofs intact.
/// Check each strip locally so an unrelated tree does not veto the layer.
pub(super) fn needle_contacts(
    paths: &mut Vec<Extrusion>,
    below: &[Extrusion],
    above: &[Extrusion],
    interface: &[Loop],
) {
    const MAX_WIDTH: f64 = 0.8;
    const MIN_LENGTH: f64 = 4.0;
    let strips: Vec<_> = interface
        .iter()
        .filter(|ring| crate::poly::signed_area(ring) > 0.0)
        .filter_map(|ring| loop_bounds(std::slice::from_ref(ring)))
        .filter(|(min, max)| max[0] - min[0] >= MIN_LENGTH && max[1] - min[1] <= 1.1 * MAX_WIDTH)
        .collect();
    if strips.is_empty() {
        return;
    }

    let eligible = |row: &Extrusion| {
        let &[a, b] = row.points.as_slice() else {
            return false;
        };
        let w = row.width;
        if row.kind != PathKind::SupportInterface
            || w > MAX_WIDTH
            || (a[1] - b[1]).abs() > 0.1 * w
            || (a[0] - b[0]).abs() < MIN_LENGTH
        {
            return false;
        }
        let full_strip = strips.iter().any(|(min, max)| {
            max[1] - min[1] <= 1.1 * w
                && a[1] >= min[1]
                && a[1] <= max[1]
                && (a[0].min(b[0]) - min[0]).abs() < 0.1 * w
                && (a[0].max(b[0]) - max[0]).abs() < 0.1 * w
        });
        if !full_strip
            || !below.iter().any(|p| {
                p.kind == PathKind::SupportInterface
                    && p.width >= w
                    && (p.points == [a, b] || p.points == [b, a])
            })
        {
            return false;
        }
        // Never interrupt the load path to an upper interface or branch.
        !above.iter().any(|p| {
            p.points.windows(2).any(|seg| {
                let pad = w.max(p.width);
                (0..2).all(|d| {
                    seg[0][d].min(seg[1][d]) <= a[d].max(b[d]) + pad
                        && seg[0][d].max(seg[1][d]) >= a[d].min(b[d]) - pad
                })
            })
        })
    };
    let Some(first) = paths.iter().position(&eligible) else {
        return;
    };
    let tail = paths.split_off(first);
    for row in tail {
        if !eligible(&row) {
            paths.push(row);
            continue;
        }
        // One bead long, at most 2 mm centre to centre (45 degree belt coupon).
        // Pin both ends so the first bead can land from either direction.
        let [a, b] = [row.points[0], row.points[1]];
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = dx.hypot(dy);
        let intervals = ((length - row.width) / 2.0).ceil() as usize;
        let at = |t: f64| [a[0] + dx * t, a[1] + dy * t];
        paths.extend((0..=intervals).map(|k| {
            let start = (length - row.width) * k as f64 / intervals as f64;
            let mut tip = row.clone();
            tip.points[0] = at(start / length);
            tip.points[1] = at((start + row.width) / length);
            tip.speed = tip.speed.min(20.0);
            tip
        }));
    }
}

/// What lies round one layer of support, which its paths keep to.
pub(super) struct Round<'a> {
    /// Which layer it is.
    pub(super) layer: usize,
    /// The part in the gap over the last layer, over this one, and over the
    /// next ones that stand on its interface. Empty without interface.
    pub(super) over: Vec<Cow<'a, [Loop]>>,
    /// The part in the gap under it.
    pub(super) below: Cow<'a, [Loop]>,
    /// From either to the nearest support centreline, mm.
    pub(super) clear: f64,
    /// The faces among `over` that come whole in one layer, each with its
    /// place there.
    pub(super) faces: Vec<(usize, &'a SkinRows)>,
    /// The support one layer down. `None` on the first layer.
    pub(super) under: Option<&'a SupportLayer>,
}

/// The outlines of `among` on `layers`, as one region.
fn merged(among: &[Vec<Loop>], layers: std::ops::Range<usize>) -> Cow<'_, [Loop]> {
    let mut parts = layers
        .filter_map(|k| among.get(k))
        .filter(|p| !p.is_empty());
    let Some(first) = parts.next() else {
        return Cow::Borrowed(&[]);
    };
    parts.fold(Cow::Borrowed(first.as_slice()), |all, next| {
        Cow::Owned(boolean_union(&all, next))
    })
}

/// `disks` without what of them would print on `part`, the layer they stand
/// on, or nearer to it than `apart`.
fn off_part(disks: &[Disk], part: &[Loop], apart: f64) -> Vec<Disk> {
    disks
        .iter()
        .filter_map(|d| {
            if in_solid(part, d.xy[0], d.xy[1]) {
                return None;
            }
            let r = d.r.min(distance_to_outline(part, d.xy) - apart);
            (r >= LEAST_DISK_R).then_some(Disk { r, ..*d })
        })
        .collect()
}

/// The thinnest branch printed beside the part, radius mm.
const LEAST_DISK_R: f64 = 0.3;

/// Paths printed from one layer's support regions and branches.
#[allow(clippy::too_many_arguments)]
pub(super) fn support_paths(
    z: f64,
    height: f64,
    contours: &[Loop],
    layer: &SupportLayer,
    shaft_scale: f64,
    blend: &BlendMode,
    settings: &SliceSettings,
    min: [f64; 3],
    max: [f64; 3],
    layer_index: usize,
    floor: Option<FloorPlane>,
    feet: &[Foot],
    belt_brim: Option<&BeltBrim>,
    belt_anchor: Option<&BeltBrim>,
    round: &Round<'_>,
) -> Vec<Extrusion> {
    let line_width = settings.line_width;
    // A support that stands on the part leaves the layer on it empty, as its
    // top leaves one under the part: printed straight on a face along the
    // layers it was one piece with it.
    let landed;
    let layer = if round.below.is_empty() || settings.classic {
        layer
    } else {
        let off = |region: &[Loop]| clear_of(region, &round.below, round.clear);
        landed = SupportLayer {
            sparse: off(&layer.sparse),
            interface: off(&layer.interface),
            walls: off(&layer.walls),
            disks: off_part(&layer.disks, &round.below, round.clear - line_width * 0.5),
        };
        &landed
    };
    let (disks, foot, foot_fill) = belt_trunks(&layer.disks, feet, floor, z, contours, settings);
    // On a flat bed the trunks of layer 0 are their feet, filled as a belt
    // foot is. `disks` stays whole for the support brim.
    let foot_fill = foot_fill.as_deref();
    let (trunks, foot) = if floor.is_none() && layer_index == 0 && !disks.is_empty() {
        let (thin, feet) = bed_feet(&disks, line_width);
        (Cow::Owned(thin), feet)
    } else {
        (Cow::Borrowed(&disks[..]), foot)
    };
    // A grid column on the belt falls along gravity, which moves it in slice
    // Y from layer to layer. Its lines fall with it, through a point fixed
    // in the lab, so each layer's lines stand on the lines below.
    let through = floor.map(|floor| [0.0, -z * floor.tan_a()]);
    // A column the slender rule widened on a flat bed prints as one body with
    // its widening. The classic planner fills it with its own grid lines
    // carried on, which start from the edge of the column as it was, so they
    // stand on the lines under them as the widening grows.
    let widened;
    let walls_strategy = (settings.classic && !layer.walls.is_empty()).then(|| match blend {
        BlendMode::ByRegion { .. } => resolve(pure(StrategyId::Toughness), settings),
        other => layer_strategy(other, z, settings),
    });
    let (sparse, through) = match &walls_strategy {
        None if layer.walls.is_empty() => (&layer.sparse[..], through),
        None => {
            widened = boolean_union(&layer.sparse, &layer.walls);
            (&widened[..], through)
        }
        Some(strategy) => {
            let spacing = (line_width / support_density(strategy)).clamp(line_width * 1.05, 8.0);
            let pin = loop_bounds(&layer.sparse)
                .map(|(min, max)| [max[0] - spacing * 0.5, min[1] + spacing * 0.5]);
            widened = boolean_union(&layer.sparse, &layer.walls);
            (&widened[..], pin)
        }
    };
    // Only supports standing on layer 0 are on the bed. A belt has no flat
    // bed there (`skirt` is off); its brim comes from `belt_brim`.
    let brim_mm = if layer_index == 0 && settings.skirt {
        settings.support_tree_brim_mm.unwrap_or(0.0)
    } else {
        0.0
    };
    let plan = SupportPlanner {
        round,
        belt: floor.map(|floor| {
            // Layers lie along the belt `height / sin a` apart.
            let along = |z: f64| z * floor.tan_a().hypot(1.0) / floor.tan_a();
            BeltLine {
                y: floor.y_max(z) - line_width * 0.5,
                rise: floor.y_max(z) - floor.y_max(z - height),
                fall: floor.fall(height),
                wall: (along(z) / BELT_WALL_MM).floor()
                    != (along(z - height) / BELT_WALL_MM).floor(),
            }
        }),
        crossed: settings.classic,
        needles: settings.support_needle_contacts,
    };
    let mut paths = Vec::new();
    match blend {
        BlendMode::ByRegion { axis, at_mm } => {
            let split = split_rects(*axis, *at_mm, min, max, contours);
            let tough = resolve(pure(StrategyId::Toughness), settings);
            let speed = resolve(pure(StrategyId::Speed), settings);
            emit_supports(
                &mut paths,
                sparse,
                &layer.interface,
                &trunks,
                &foot,
                foot_fill,
                shaft_scale,
                height,
                &tough,
                &speed,
                Some(split),
                line_width,
                through,
                &plan,
            );
        }
        other => {
            let resolved = layer_strategy(other, z, settings);
            emit_supports(
                &mut paths,
                sparse,
                &layer.interface,
                &trunks,
                &foot,
                foot_fill,
                shaft_scale,
                height,
                &resolved,
                &resolved,
                None,
                line_width,
                through,
                &plan,
            );
        }
    }
    if let Some(strategy) = walls_strategy.as_ref().filter(|_| shaft_scale > 0.0) {
        let density = support_density(strategy);
        let mut walls = plan_support_walls(&layer.walls, strategy, line_width, density);
        if shaft_scale > 1.01 {
            for path in &mut walls {
                path.bead_height = height * shaft_scale;
            }
        }
        paths.extend(walls);
    }
    if let Some(anchor) = belt_anchor {
        // The anchor crosses the support beads on its line, which ties the
        // feet to it; a bead that runs along the anchor is left to itself.
        let along: Vec<[f64; 2]> = paths
            .iter()
            .flat_map(|p| p.points.windows(2))
            .filter(|w| w.iter().all(|q| (q[1] - anchor.y).abs() < line_width))
            .map(|w| [w[0][0].min(w[1][0]), w[0][0].max(w[1][0])])
            .collect();
        let spans = subtract_spans(&anchor.spans, &merge_spans(along));
        let strategy = match blend {
            BlendMode::ByRegion { .. } => resolve(pure(StrategyId::Toughness), settings),
            other => layer_strategy(other, z, settings),
        };
        // The anchor goes down first, so the layer's feet print onto a line
        // already stuck to the belt.
        let lines = plan_brim_lines(&spans, anchor.y, &strategy, line_width);
        paths.splice(0..0, lines);
    }
    if brim_mm > 1e-6 || belt_brim.is_some() {
        let strategy = match blend {
            BlendMode::ByRegion { .. } => resolve(pure(StrategyId::Toughness), settings),
            other => layer_strategy(other, z, settings),
        };
        if brim_mm > 1e-6 {
            let region = boolean_union(sparse, &layer.interface);
            let gap = settings
                .support_xy_gap_mm
                .unwrap_or_else(|| SupportOpts::default().xy_gap);
            paths.extend(plan_support_brim(
                &region, &disks, contours, &strategy, line_width, brim_mm, gap,
            ));
        }
        if let Some(brim) = belt_brim {
            paths.extend(plan_brim_lines(&brim.spans, brim.y, &strategy, line_width));
        }
    }
    if let Some(gentle) = settings.gentle() {
        print_gently(&mut paths, gentle);
    }
    paths
}

/// Every support path at the gentle feed and acceleration, the interface at
/// the interface feed when that is slower. The same for every support style:
/// a grid line, a tree tip, a trunk, a foot, and a brim alike. Never faster
/// than the path already was.
pub(super) fn print_gently(paths: &mut [Extrusion], gentle: Gentle) {
    for path in paths.iter_mut() {
        let speed = match path.kind {
            PathKind::SupportInterface => gentle.speed.min(GENTLE_INTERFACE_MM_S),
            PathKind::Support => gentle.speed,
            _ => continue,
        };
        path.speed = path.speed.min(speed);
        path.accel = path.accel.min(gentle.accel);
    }
}

/// How supports print when they print gently.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Gentle {
    pub speed: f64,
    pub accel: f64,
}

/// Support feed under "Print supports gently" when the request names none.
/// Half the Speed strategy's 80 mm/s support feed, and the Toughness
/// strategy's outer wall feed.
pub(crate) const GENTLE_SUPPORT_MM_S: f64 = 40.0;
/// Support acceleration under "Print supports gently" when the request
/// names none. A 40 mm/s line is at speed within 0.4 mm, so it costs almost
/// no time over the feed alone, while the head pushes a standing support
/// with under 60 % of the Speed strategy's 3500 mm/s².
pub(crate) const GENTLE_SUPPORT_ACCEL: f64 = 2000.0;
/// Support interface under "Print supports gently".
pub(super) const GENTLE_INTERFACE_MM_S: f64 = 30.0;

#[allow(clippy::too_many_arguments)]
pub(super) fn support_seed_weight(blend: &BlendMode) -> f64 {
    match blend {
        BlendMode::Single { strategy } => match strategy {
            StrategyId::Toughness => 1.0,
            StrategyId::Speed => 0.15,
        },
        BlendMode::Weight { toughness } => toughness.clamp(0.0, 1.0),
        BlendMode::ByLayer { .. } => 0.45,
        BlendMode::ByRegion { .. } => 0.55,
    }
}

/// 0 is speed, 1 is toughness. Mixed blends sit between them.
pub(super) fn support_toughness(blend: &BlendMode) -> f64 {
    match blend {
        BlendMode::Single { strategy } => match strategy {
            StrategyId::Toughness => 1.0,
            StrategyId::Speed => 0.0,
        },
        BlendMode::Weight { toughness } => toughness.clamp(0.0, 1.0),
        BlendMode::ByLayer { .. } => 0.45,
        BlendMode::ByRegion { .. } => 0.55,
    }
}

/// Interface may bridge this far to the tip that carries it.
/// Speed is 10.8 mm; toughness keeps a 3.5 mm contact grid.
pub(super) fn support_tip_spacing(blend: &BlendMode) -> f64 {
    let t = support_toughness(blend);
    (10.8 - 7.3 * t).clamp(3.2, 12.0)
}

/// Tip-units one tip-sized cross-section may carry.
/// Speed is 5.2; toughness is 1.5, so trunks stay more numerous.
pub(super) fn support_load_factor(blend: &BlendMode) -> f64 {
    let t = support_toughness(blend);
    (5.2 - 3.7 * t).clamp(1.05, 8.0)
}

/// Along the belt, the walls of a wide support that lie on it are this far
/// apart, mm. They print at the belt's own slow feed: one on every layer
/// covered the belt and took a third of a body's time.
const BELT_WALL_MM: f64 = 1.2;

/// How one layer's support regions become beads.
pub(super) struct SupportPlanner<'a> {
    pub(super) round: &'a Round<'a>,
    /// Where the layer meets the belt.
    pub(super) belt: Option<BeltLine>,
    /// Lines crossed on one layer, as the classic planner lays them.
    pub(super) crossed: bool,
    /// Interface strips print as one straight line, for needle contacts.
    pub(super) needles: bool,
}

/// A contact row past the belt line by no more than this, in beads, is set
/// down on it. So close to the row it carries it still does not touch it, and
/// without it a slope's last rows over the belt had nothing under them.
const SET_DOWN: f64 = 1.0 / 3.0;

impl SupportPlanner<'_> {
    /// `region` up to where a row can still be set down on the belt.
    fn to_belt(&self, region: &[Loop], line_width: f64) -> Vec<Loop> {
        match self.belt {
            Some(belt) => clip_half(region, belt.y + line_width * SET_DOWN),
            None => region.to_vec(),
        }
    }

    /// Trunks print as tubes on a belt, where most of their layers print
    /// alone.
    fn tubes(&self) -> bool {
        self.belt.is_some() && !self.crossed
    }

    fn contact(&self) -> Contact<'_> {
        Contact {
            over: &self.round.over,
            layer: self.round.layer,
            clear: self.round.clear,
            faces: &self.round.faces,
            under: self.round.under.map_or(&[], |last| &last.interface),
        }
    }

    /// The columns over `region`, beside the `interface` and its `rows` on the
    /// layer.
    fn body(
        &self,
        region: &[Loop],
        (interface, rows): (&[Loop], &[Extrusion]),
        strategy: &ResolvedStrategy,
        line_width: f64,
        through: Option<[f64; 2]>,
    ) -> Vec<Extrusion> {
        let density = support_density(strategy);
        if self.crossed {
            return plan_support(region, strategy, line_width, density, false, through);
        }
        let under: Option<Vec<Loop>> = self.round.under.map(|last| {
            let support = [&last.sparse, &last.walls, &last.interface];
            let loops = support.into_iter().flatten();
            loops.chain(self.round.below.iter()).cloned().collect()
        });
        let (interface, rows) = if self.needles {
            (&[][..], &[][..])
        } else {
            (interface, rows)
        };
        let stand = Stand {
            interface,
            rows,
            phase: through.map_or(0.0, |p| p[1]),
            under: under.as_deref(),
            belt: self.belt,
        };
        plan_body(region, strategy, line_width, density, stand)
    }

    /// The rows the part lies on, over `region` and the `column` beside it.
    pub(super) fn interface(
        &self,
        region: &[Loop],
        column: &[Loop],
        strategy: &ResolvedStrategy,
        line_width: f64,
    ) -> Vec<Extrusion> {
        let density = support_interface_density(strategy);
        if self.crossed {
            return plan_support(region, strategy, line_width, density, true, None);
        }
        if self.needles {
            return plan_belt_support(region, strategy, line_width, density, true, None);
        }
        let mut rows = plan_interface(
            &self.to_belt(region, line_width),
            &self.to_belt(column, line_width),
            strategy,
            line_width,
            density,
            self.contact(),
        );
        if let Some(belt) = self.belt {
            for p in rows.iter_mut().flat_map(|row| &mut row.points) {
                p[1] = p[1].min(belt.y);
            }
        }
        rows
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_supports(
    paths: &mut Vec<Extrusion>,
    support: &[Loop],
    interface: &[Loop],
    disks: &[Disk],
    feet: &[Loop],
    foot_fill: Option<&[Loop]>,
    shaft_scale: f64,
    layer_height: f64,
    low: &ResolvedStrategy,
    high: &ResolvedStrategy,
    split: Option<RegionSplit>,
    line_width: f64,
    through: Option<[f64; 2]>,
    plan: &SupportPlanner<'_>,
) {
    if support.is_empty() && interface.is_empty() && disks.is_empty() && feet.is_empty() {
        return;
    }
    let paint = |paths: &mut Vec<Extrusion>,
                 region_s: &[Loop],
                 region_i: &[Loop],
                 disks: &[Disk],
                 feet: &[Loop],
                 strategy: &ResolvedStrategy| {
        let rows = plan.interface(region_i, region_s, strategy, line_width);
        if shaft_scale > 0.0 {
            // A layer may hold both: columns under the wide faces, and trees
            // under the rest.
            let columns = off_trunks(region_s, disks, feet);
            let mut sparse = plan.body(&columns, (region_i, &rows), strategy, line_width, through);
            if !disks.is_empty() || !feet.is_empty() {
                sparse.extend(plan_tree_support(
                    disks, feet, foot_fill, plan.tubes(), strategy, line_width,
                ));
            }
            if shaft_scale > 1.01 {
                for path in &mut sparse {
                    path.bead_height = layer_height * shaft_scale;
                }
            }
            paths.extend(sparse);
        }
        paths.extend(rows);
    };
    if let Some((low_rect, high_rect)) = split {
        // Part rects stop 2 mm outside this layer's outline. Trunks stand in
        // the air beside that outline. Plan every branch once, then cut the
        // beads on the plane, so a trunk that leans across the cut is not
        // drawn twice and a trunk outside the outline is not dropped.
        if (!disks.is_empty() || !feet.is_empty()) && shaft_scale > 0.0 {
            let mut trunks =
                plan_tree_support(disks, feet, foot_fill, plan.tubes(), low, line_width);
            if shaft_scale > 1.01 {
                for path in &mut trunks {
                    path.bead_height = layer_height * shaft_scale;
                }
            }
            if let Some((axis, at)) = split_edge(low_rect, high_rect) {
                let (low_paths, high_paths) = split_extrusions(trunks, axis, at);
                retarget_supports(paths, low_paths, low);
                retarget_supports(paths, high_paths, high);
            } else {
                paths.extend(trunks);
            }
        }
        let (low_cover, high_cover) =
            support_half_rects(support, interface, disks, low_rect, high_rect);
        for (rect, strategy) in [(low_cover, low), (high_cover, high)] {
            let Some(rect) = rect else {
                continue;
            };
            paint(
                paths,
                &clip_to_rect(support, rect.0, rect.1),
                &clip_to_rect(interface, rect.0, rect.1),
                &[],
                &[],
                strategy,
            );
        }
    } else {
        paint(paths, support, interface, disks, feet, low);
    }
}

pub(super) fn retarget_supports(
    paths: &mut Vec<Extrusion>,
    side: Vec<Extrusion>,
    strategy: &ResolvedStrategy,
) {
    for mut path in side {
        path.strategy = strategy.id;
        path.speed = support_speed(strategy, false);
        path.travel_speed = strategy.travel_speed;
        path.accel = strategy.accel;
        path.retract_mm = strategy.retract_mm;
        path.retract_min_travel = strategy.retract_min_travel;
        path.fan = strategy.fan;
        path.travel_accel = if strategy.feature_speeds {
            strategy.travel_accel
        } else {
            strategy.accel
        };
        paths.push(path);
    }
}
