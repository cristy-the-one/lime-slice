use super::parts::Contours;
use super::skin::skin_of;
use super::zones::{layer_strategy, lightning_fits};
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

/// Each layer's support shaft height when shafts print every `mult` layers:
/// the sum of the real heights of the layers the shaft bead stands in for,
/// this one on top, or `0` where the layer prints no shaft, because it has
/// none or a layer above stands in for it. `stack_beads` stacks them.
pub(super) fn shaft_heights(
    supports: &[crate::support::SupportLayer],
    bands: &[crate::adaptive::LayerBand],
    mult: f64,
) -> Vec<f64> {
    let most = if mult < 1.0 {
        1
    } else {
        mult.round().clamp(1.0, 4.0) as u32
    };
    let layers: Vec<StackLayer> = supports
        .iter()
        .zip(bands)
        .map(|(s, band)| StackLayer {
            height: band.height,
            stacks: !s.sparse.is_empty() || !s.disks.is_empty(),
            most,
            // The multiplier is the user's: shafts take no nozzle cap.
            cap: f64::INFINITY,
        })
        .collect();
    stack_beads(&layers)
        .into_iter()
        .zip(&layers)
        .map(|(bead, layer)| match bead {
            Some(height) if layer.stacks => height,
            _ => 0.0,
        })
        .collect()
}

/// Each layer's sparse bead, for the strategy of the low side and, on a
/// region split, the high side (every layer `Own` otherwise): the one plan
/// the layers' sparse infill follows when layers combine.
///
/// A layer stacks when it prints sparse infill as its own layer would: no
/// skin, not solid, not pruned, under the same height range the layer is
/// planned with. Each stack's height is the sum of its layers' real heights,
/// kept within the cap of every strategy in it.
pub(super) fn sparse_beads(
    blend: &BlendMode,
    settings: &SliceSettings,
    cut: &Contours,
    lightning: Option<&Lightning>,
    nozzle_diameter: f64,
) -> (Vec<SparseBead>, Vec<SparseBead>) {
    let bands = &cut.bands;
    // The tweak `object_layer` plans the layer's base zone with: the object's
    // fields under the height range at the layer's Z.
    let object = Tweak {
        speed: None,
        ..settings.object_tweak
    };
    let plan = |pick: &dyn Fn(f64) -> ResolvedStrategy| -> Vec<SparseBead> {
        let layers: Vec<StackLayer> = bands
            .iter()
            .enumerate()
            .map(|(i, band)| {
                let base = pick(band.z);
                let s = match object.under(settings.overrides.range_at(band.z)) {
                    Some(tweak) => tweak.apply(base),
                    None => base,
                };
                let shell = skin_of([&cut.skins[0][i], &cut.skins[1][i]], &s).shell();
                // Grown lightning prints this layer's branches, and none
                // when it has none.
                let grown = lightning.filter(|l| lightning_fits(&s, l, settings.line_width));
                let prints = match grown {
                    Some(l) => !l.layers[i].is_empty() && sparse_stacks(&s, true, cut.roofs[i]),
                    None => sparse_stacks(&s, false, cut.roofs[i]),
                };
                StackLayer {
                    height: band.height,
                    stacks: shell == ShellBand::Interior && prints,
                    most: s.infill_combine.max(1),
                    cap: combine_cap(&s, nozzle_diameter),
                }
            })
            .collect();
        stack_beads(&layers)
            .into_iter()
            .map(|bead| bead.map_or(SparseBead::Covered, SparseBead::Stack))
            .collect()
    };
    match blend {
        BlendMode::ByRegion { .. } => (
            plan(&|_| resolve(pure(StrategyId::Toughness), settings)),
            plan(&|_| resolve(pure(StrategyId::Speed), settings)),
        ),
        other => (
            plan(&|z| layer_strategy(other, z, settings)),
            vec![SparseBead::Own; bands.len()],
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
            // 1e-9 mm only absorbs the rounding of the sum: three 0.1 mm
            // layers make a 0.3 mm bead under a 0.3 mm cap.
            if count > most.min(next.most) || sum + next.height > cap.min(next.cap) + 1e-9 {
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
    use super::{shaft_heights, stack_beads, StackLayer};
    use crate::adaptive::LayerBand;
    use crate::support::SupportLayer;

    fn layer(height: f64, most: u32, cap: f64) -> StackLayer {
        StackLayer {
            height,
            stacks: true,
            most,
            cap,
        }
    }

    /// What the run counter gave on equal layers: stacks of
    /// `min(most, floor(cap / h))` from the bottom, the remainder on top,
    /// each `span × h` tall.
    fn by_count(run: usize, h: f64, most: u32, cap: f64) -> Vec<Option<f64>> {
        let every = most.min(((cap / h).floor() as u32).max(1)) as usize;
        let mut out = vec![None; run];
        let mut i = 0;
        while i < run {
            let top = (i + every).min(run) - 1;
            out[top] = Some(h * (top + 1 - i) as f64);
            i = top + 1;
        }
        out
    }

    #[test]
    fn equal_layers_stack_as_the_count_did() {
        for (h, most, cap) in [
            (0.2, 2, 0.4),
            (0.1, 3, 0.75 * 0.4),
            (0.12, 3, 0.75 * 0.4),
            (0.15, 3, 0.75 * 0.4),
            (0.08, 2, 0.4),
            (0.28, 2, 0.4),
        ] {
            for run in 1..9 {
                let layers = vec![layer(h, most, cap); run];
                let got = stack_beads(&layers);
                let want = by_count(run, h, most, cap);
                assert_eq!(
                    got.iter().map(|b| b.map(f64::to_bits)).collect::<Vec<_>>(),
                    want.iter().map(|b| b.map(f64::to_bits)).collect::<Vec<_>>(),
                    "h {h} most {most} cap {cap} run {run}"
                );
            }
        }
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

    fn support(on: bool) -> SupportLayer {
        SupportLayer {
            sparse: if on {
                vec![vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]]
            } else {
                Vec::new()
            },
            interface: Vec::new(),
            disks: Vec::new(),
            walls: Vec::new(),
        }
    }

    fn bands(heights: &[f64]) -> Vec<LayerBand> {
        let mut z = 0.0;
        heights
            .iter()
            .enumerate()
            .map(|(index, &height)| {
                z += height;
                LayerBand { index, z, height }
            })
            .collect()
    }

    /// Shafts every other layer on equal layers: twice the layer height on
    /// each second layer, as the scale gave. On adaptive layers, the sum.
    #[test]
    fn support_shafts_stand_for_the_real_heights_of_their_layers() {
        let on = [true, true, true, true, true, false, true];
        let supports: Vec<SupportLayer> = on.iter().map(|&s| support(s)).collect();
        let equal = shaft_heights(&supports, &bands(&[0.2; 7]), 2.0);
        assert_eq!(equal, vec![0.0, 0.4, 0.0, 0.4, 0.2, 0.0, 0.2]);
        let mixed = shaft_heights(
            &supports,
            &bands(&[0.2, 0.08, 0.12, 0.2, 0.1, 0.2, 0.2]),
            2.0,
        );
        assert_eq!(mixed, vec![0.0, 0.28, 0.0, 0.32, 0.1, 0.0, 0.2]);
    }
}
