use super::parts::Contours;
use super::skin::{shell_of, skin_of};
use super::zones::{base_tweak, layer_prints, layer_strategy, lightning_fits, zone_tweak};
use crate::lightning::Lightning;
use crate::modifiers::Tweak;
use crate::strategy::{classicize, pure, ResolvedStrategy};
use crate::toolpath::{combine_cap, sparse_stacks, ShellBand, SparseBead};
use crate::{BlendMode, Gyroid3d, SliceSettings, StrategyId, ZHopMode};

pub(super) fn pattern_label(strategy: &ResolvedStrategy) -> String {
    if strategy.gyroid_3d && strategy.pattern == crate::strategy::InfillPattern::Gyroid {
        "gyroid3d".into()
    } else {
        strategy.pattern.as_str().into()
    }
}

pub(super) fn resolve(
    mut strategy: ResolvedStrategy,
    settings: &SliceSettings,
) -> ResolvedStrategy {
    if settings.classic {
        strategy = classicize(strategy);
    }
    if !settings.feature_speeds {
        strategy.feature_speeds = false;
    }
    if !settings.infill_combine {
        strategy.infill_combine = 1;
    }
    if let Some(mode) = settings.seam.mode() {
        strategy.seam = mode;
        strategy.inner_follows_seam = true;
    }
    if !settings.classic {
        match settings.gyroid_3d {
            Gyroid3d::Off => strategy.gyroid_3d = false,
            Gyroid3d::Blend => {}
            Gyroid3d::On => {
                strategy.pattern = crate::strategy::InfillPattern::Gyroid;
                strategy.gyroid_3d = true;
                strategy.lightning_range_mm = 0.0;
            }
        }
        if strategy.gyroid_3d
            && strategy.pattern == crate::strategy::InfillPattern::Gyroid
            && strategy.toughness >= 0.75
            && settings.infill_combine
        {
            strategy.infill_combine = strategy.infill_combine.max(2);
        }
        strategy.z_hop = match settings.z_hop {
            ZHopMode::Off => ZHopMode::Off,
            ZHopMode::Always => ZHopMode::Always,
            ZHopMode::Smart => ZHopMode::Smart,
            ZHopMode::Blend => strategy.z_hop,
        };
        if settings.classic {
            strategy.z_hop = ZHopMode::Off;
        }
    }
    if let Some(speeds) = &settings.printer_speeds {
        strategy = speeds.tune(strategy);
    }
    strategy
}

pub(super) fn shaft_scales(supports: &[crate::support::SupportLayer], mult: f64) -> Vec<f64> {
    let m = if mult < 1.0 {
        1
    } else {
        mult.round().clamp(1.0, 4.0) as u32
    };
    let has = |i: usize| {
        supports
            .get(i)
            .map(|s| !s.sparse.is_empty() || !s.disks.is_empty())
            .unwrap_or(false)
    };
    let mut scale = vec![0.0; supports.len()];
    let mut since = 0u32;
    for (i, slot) in scale.iter_mut().enumerate() {
        if !has(i) {
            since = 0;
            continue;
        }
        since += 1;
        // A second shaft can keep the layer nonempty after the first
        // ends. Finish the stack under each interface, or the last shaft
        // bead below that contact may be skipped altogether.
        let under_contact = supports.get(i + 1).is_some_and(|s| !s.interface.is_empty());
        if since >= m || !has(i + 1) || under_contact {
            *slot = since as f64;
            since = 0;
        }
    }
    scale
}

/// One layer's sparse beads: its base zone's, and each footprint's (the
/// modifier volumes and reinforcement sections `layer_prints` gives it, in
/// that order).
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct LayerSparse {
    pub base: SparseBead,
    pub zones: Vec<SparseBead>,
}

impl LayerSparse {
    /// The bead of footprint `zone`, or of the base zone for `None`.
    pub fn of(&self, zone: Option<usize>) -> SparseBead {
        match zone {
            None => self.base,
            Some(k) => self.zones.get(k).copied().unwrap_or_default(),
        }
    }
}

/// Each layer's sparse beads, for the strategy of the low side and, on a
/// region split, the high side (every bead `Own` otherwise): the one plan
/// the layers' sparse infill follows when layers combine.
///
/// Each zone of a layer stacks on its own: the base zone under the height
/// range the layer is planned with, each modifier volume and reinforcement
/// section under its own tweak. A zone's layer stacks when that zone prints
/// sparse infill a bead of a layer above may stand in for (no skin, not
/// solid, not empty, not pruned). The area of every zone stays the same
/// only while the layer's footprints do, so stacks never reach across a
/// layer where any footprint starts, ends, moves or changes its tweak:
/// there every zone's stacks end. With no footprints the part is one span
/// and the base zone is the whole layer. Each stack's height is the sum of
/// its layers' real heights, within the cap of every strategy in it.
pub(super) fn sparse_beads(
    blend: &BlendMode,
    settings: &SliceSettings,
    cut: &Contours,
    lightning: Option<&Lightning>,
    nozzle_diameter: f64,
) -> (Vec<LayerSparse>, Vec<LayerSparse>) {
    let bands = &cut.bands;
    let n = bands.len();
    // Each layer's zones as `object_layer` plans them: the base zone's tweak
    // and every footprint's, and the footprints as they are.
    let (zones, footprints): (Vec<Vec<Option<Tweak>>>, Vec<String>) = bands
        .iter()
        .enumerate()
        .map(|(i, band)| {
            let range = base_tweak(settings, band.z);
            let prints = layer_prints(settings, blend, band.z, &cut.contours[i], range);
            let tweaks = std::iter::once(range)
                .chain(prints.iter().map(|p| Some(zone_tweak(range, p))))
                .collect();
            (tweaks, format!("{prints:?}"))
        })
        .unzip();
    // Spans of layers whose footprints are all the same: no stack crosses
    // from one span to the next.
    let mut spans: Vec<std::ops::Range<usize>> = Vec::new();
    for i in 0..n {
        match spans.last_mut() {
            Some(span) if footprints[i] == footprints[i - 1] => span.end = i + 1,
            _ => spans.push(i..i + 1),
        }
    }
    let plan = |pick: &dyn Fn(f64) -> ResolvedStrategy| -> Vec<LayerSparse> {
        // What zone `k` (0 the base) of layer `i` lets a stack do.
        let stack_layer = |i: usize, k: usize| -> StackLayer {
            let base = pick(bands[i].z);
            let s = match zones[i][k] {
                Some(tweak) => tweak.apply(base),
                None => base,
            };
            let skin = skin_of([&cut.skins[0][i], &cut.skins[1][i]], &s);
            let shell = shell_of(&skin, &cut.contours[i], &s, settings.line_width);
            // Grown lightning prints this layer's branches, and none when it
            // has none.
            let grown = lightning.filter(|l| lightning_fits(&s, l, settings.line_width));
            let prints = match grown {
                Some(l) => !l.layers[i].segments.is_empty() && sparse_stacks(&s, true, cut.roofs[i]),
                None => sparse_stacks(&s, false, cut.roofs[i]),
            };
            StackLayer {
                height: bands[i].height,
                stacks: shell == ShellBand::Interior && prints,
                most: s.infill_combine.max(1),
                cap: combine_cap(&s, nozzle_diameter),
            }
        };
        let mut out: Vec<LayerSparse> = zones
            .iter()
            .map(|z| LayerSparse {
                base: SparseBead::Own,
                zones: vec![SparseBead::Own; z.len() - 1],
            })
            .collect();
        for span in &spans {
            // Every layer of a span has the same footprints.
            for k in 0..zones[span.start].len() {
                let layers: Vec<StackLayer> = span.clone().map(|i| stack_layer(i, k)).collect();
                for (i, bead) in span.clone().zip(stack_beads(&layers)) {
                    let bead = bead.map_or(SparseBead::Covered, SparseBead::Stack);
                    match k {
                        0 => out[i].base = bead,
                        _ => out[i].zones[k - 1] = bead,
                    }
                }
            }
        }
        out
    };
    match blend {
        BlendMode::ByRegion { .. } => (
            plan(&|_| resolve(pure(StrategyId::Toughness), settings)),
            plan(&|_| resolve(pure(StrategyId::Speed), settings)),
        ),
        other => (
            plan(&|z| layer_strategy(other, z, settings)),
            zones
                .iter()
                .map(|z| LayerSparse {
                    base: SparseBead::Own,
                    zones: vec![SparseBead::Own; z.len() - 1],
                })
                .collect(),
        ),
    }
}

/// One layer as the stacking of beads sees it.
#[derive(Clone, Copy, Debug)]
pub(super) struct StackLayer {
    /// The layer's real height, mm.
    pub height: f64,
    /// It prints the feature, and a bead of a layer above may stand in for
    /// it. A layer that does not breaks the stack: no bead reaches across it.
    pub stacks: bool,
    /// The most layers, this one included, one bead may stand in for.
    pub most: u32,
    /// The tallest bead this layer's feature may be laid as, mm.
    pub cap: f64,
}

/// Each layer's bead when layers stack: `Some(height)`, the sum of the real
/// heights of the layers the bead stands in for, this one on top; `None`
/// when the bead of a layer above stands in for it. A layer that does not
/// stack keeps its own height.
///
/// Each stack runs up from the layer over a break, and takes the next layer
/// while the stack stays within every member's `most` and its real height
/// within every member's `cap`. So the top layer under a break always prints,
/// and with equal heights a run is cut in stacks of `most`, the remainder on
/// top. The skip pattern, the cap and the bead height all come from here.
pub(super) fn stack_beads(layers: &[StackLayer]) -> Vec<Option<f64>> {
    let mut out: Vec<Option<f64>> = layers.iter().map(|l| Some(l.height)).collect();
    let mut i = 0;
    while i < layers.len() {
        if !layers[i].stacks {
            i += 1;
            continue;
        }
        let (mut sum, mut most, mut cap) = (layers[i].height, layers[i].most, layers[i].cap);
        let mut top = i;
        while let Some(next) = layers.get(top + 1).filter(|l| l.stacks) {
            let count = (top + 2 - i) as u32;
            if count > most.min(next.most) || sum + next.height > cap.min(next.cap) {
                break;
            }
            sum += next.height;
            most = most.min(next.most);
            cap = cap.min(next.cap);
            top += 1;
        }
        for slot in &mut out[i..top] {
            *slot = None;
        }
        out[top] = Some(sum);
        i = top + 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{shaft_scales, stack_beads, StackLayer};

    #[test]
    fn a_continuing_shaft_cannot_skip_the_last_bead_under_another_contact() {
        use crate::support::{Disk, NodeId, SupportLayer};
        let patch = |x: f64| vec![[x, 0.0], [x + 2.0, 0.0], [x + 2.0, 1.0], [x, 1.0]];
        for tree in [false, true] {
            let mut layers = vec![SupportLayer::default(); 5];
            for (i, layer) in layers.iter_mut().enumerate() {
                for (id, x) in [(0, 0.0), (1, 10.0)] {
                    if id == 1 && i >= 3 {
                        layer.interface.push(patch(x));
                    } else if tree {
                        layer.disks.push(Disk {
                            xy: [x, 0.0],
                            r: 0.6,
                            node: NodeId(id),
                        });
                    } else {
                        layer.sparse.push(patch(x));
                    }
                }
            }
            // At 2x, layer 2 used to be skipped because shaft 0 continues.
            assert_eq!(shaft_scales(&layers, 2.0)[..3], [0.0, 2.0, 1.0]);
            assert_eq!(shaft_scales(&layers, 4.0)[2], 3.0);
            assert_eq!(shaft_scales(&layers, 1.0), vec![1.0; 5]);
        }
    }

    fn layer(height: f64, most: u32, cap: f64) -> StackLayer {
        StackLayer {
            height,
            stacks: true,
            most,
            cap,
        }
    }

    /// The rule main used, as it was in `combine_bead`: the layer `rem`
    /// interior layers from the top of a run of `run` prints a bead of
    /// `span × h`, with groups of `min(most, floor(cap / h))` counted down
    /// from the top and the remainder at the top; `None` skips the layer.
    fn old_rule(h: f64, most: u32, cap: f64, rem: u32, run: u32) -> Option<f64> {
        let h = h.max(0.05);
        let max_n = ((cap / h).floor() as u32).max(1);
        let every = most.max(1).min(max_n);
        if every <= 1 {
            return Some(h);
        }
        let from_end = rem - 1;
        let last = match run % every {
            0 => every,
            m => m,
        };
        let span = if from_end < last {
            if from_end != 0 {
                return None;
            }
            last
        } else {
            if (from_end - last) % every != 0 {
                return None;
            }
            every
        };
        Some(h * span as f64)
    }

    /// Equal layers: the walk skips the same layers and lays the same bead
    /// heights, to the bit, as main's rule, for nozzles 0.2 to 1.2 mm, layers
    /// 0.05 to 0.6 mm, both caps (`0.75 ×` and `1 ×` the nozzle) and the
    /// counts the strategies use. This includes 0.6 mm at 0.2 mm with 3D
    /// gyroid, 0.3 mm at 0.1 mm and 1.2 mm at 0.4 and 0.45 mm, where the
    /// float sum of the heights lands a hair above the cap. Layers under
    /// 0.05 mm are left out: main planned them as 0.05 mm.
    #[test]
    fn equal_layers_stack_as_main_did() {
        let mut checked = 0;
        for n in 4..=24 {
            let nozzle = n as f64 / 20.0;
            for cap in [0.75 * nozzle, nozzle] {
                for k in 5..=60 {
                    let h = k as f64 / 100.0;
                    for most in [1, 2, 3] {
                        for run in 1..=9u32 {
                            let layers = vec![layer(h, most, cap); run as usize];
                            let got = stack_beads(&layers);
                            for (i, bead) in got.iter().enumerate() {
                                let want = old_rule(h, most, cap, run - i as u32, run);
                                assert_eq!(
                                    bead.map(f64::to_bits),
                                    want.map(f64::to_bits),
                                    "nozzle {nozzle} cap {cap} h {h} most {most} run {run} layer {i}"
                                );
                                checked += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 100_000);
    }

    /// Adaptive slope_ramp, layer 39: a 0.08 mm layer over a 0.2 mm one.
    /// The stack is 0.28 mm, not two of the top layer's 0.08.
    #[test]
    fn a_stack_is_the_sum_of_its_real_heights() {
        let layers = [layer(0.2, 2, 0.4), layer(0.08, 2, 0.4)];
        assert_eq!(stack_beads(&layers), vec![None, Some(0.28)]);
    }

    /// The cap is checked on the real sum: two 0.2 mm layers fit a 0.4 mm
    /// cap, a 0.2 mm and a 0.28 mm do not, so each prints alone.
    #[test]
    fn the_cap_holds_the_real_sum() {
        let layers = [layer(0.2, 2, 0.4), layer(0.28, 2, 0.4), layer(0.12, 2, 0.4)];
        assert_eq!(stack_beads(&layers), vec![Some(0.2), None, Some(0.4)]);
        let three = [
            layer(0.08, 3, 0.3),
            layer(0.08, 3, 0.3),
            layer(0.16, 3, 0.3),
        ];
        assert_eq!(stack_beads(&three), vec![None, Some(0.16), Some(0.16)]);
    }

    /// A layer that does not stack (skin, solid, nothing printed) keeps its
    /// own height, and no stack reaches across it.
    #[test]
    fn a_layer_that_does_not_stack_ends_the_stacks_on_both_sides() {
        let mut solid = layer(0.2, 2, 0.4);
        solid.stacks = false;
        let layers = [
            layer(0.2, 2, 0.4),
            solid,
            layer(0.2, 2, 0.4),
            layer(0.2, 2, 0.4),
        ];
        assert_eq!(
            stack_beads(&layers),
            vec![Some(0.2), Some(0.2), None, Some(0.4)]
        );
    }

    /// Where the strategy changes from layer to layer, a stack keeps within
    /// every member's count and cap.
    #[test]
    fn a_stack_keeps_every_members_limits() {
        let layers = [layer(0.1, 3, 0.3), layer(0.1, 3, 0.3), layer(0.1, 1, 0.3)];
        assert_eq!(stack_beads(&layers), vec![None, Some(0.2), Some(0.1)]);
    }
}
