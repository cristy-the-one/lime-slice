//! The stages of the last interactive slices, kept in memory. Each stage is
//! keyed on exactly what it and the stages before it read, so a request
//! takes every stage whose inputs did not change and computes only from the
//! first one whose inputs did.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};

use super::patch::Shown;
use super::{Contours, JoinedLayer, PartPaths, PartTour, PartTravels, SliceSettings, SupportPlan};
use crate::adaptive::LayerBand;
use crate::gcode::PlateLayer;
use crate::mesh::Mesh;
use crate::modifiers::Tweak;
use crate::strategy::BlendMode;
use crate::support::edit::{EditOutcome, SupportEdit};

/// Supports with edits applied on a kept base.
pub(super) struct Edited {
    pub edits: Vec<SupportEdit>,
    pub plan: SupportPlan,
    pub outcomes: Vec<EditOutcome>,
}

/// One kept support plan: the supports grown and painted with no edits, and
/// the last edited state on them. A request whose edits extend that state's
/// edits applies only the new ones.
struct SupportEntry {
    grow: [u8; 32],
    paint: [u8; 32],
    base: Arc<SupportPlan>,
    edited: Option<Arc<Edited>>,
}

/// The supports a lookup found. `painted` is false when only the grown
/// trees match and every layer still needs painting under the request's
/// settings.
pub(super) struct FoundSupports {
    pub base: Arc<SupportPlan>,
    pub edited: Option<Arc<Edited>>,
    pub painted: bool,
}

/// The newest plate's layers, and the preview the last reply drew from them.
struct Last {
    layers: Arc<Vec<PlateLayer>>,
    shown: Option<Arc<Shown>>,
}

/// Most recent first, at most `cap` values.
pub(super) struct Shelf<T> {
    cap: usize,
    items: Vec<([u8; 32], Arc<T>)>,
}

impl<T> Shelf<T> {
    const fn new(cap: usize) -> Self {
        Self {
            cap,
            items: Vec::new(),
        }
    }

    fn get(&mut self, key: &[u8; 32]) -> Option<Arc<T>> {
        let at = self.items.iter().position(|(k, _)| k == key)?;
        let item = self.items.remove(at);
        let value = Arc::clone(&item.1);
        self.items.insert(0, item);
        Some(value)
    }

    /// The most recent value `pick` takes, left where it is.
    fn find(&self, pick: impl Fn(&T) -> bool) -> Option<Arc<T>> {
        self.items
            .iter()
            .find(|(_, v)| pick(v))
            .map(|(_, v)| Arc::clone(v))
    }

    fn put(&mut self, key: [u8; 32], value: Arc<T>) {
        self.items.retain(|(k, _)| *k != key);
        self.items.insert(0, (key, value));
        self.items.truncate(self.cap);
    }
}

pub(super) struct Kept {
    contours: Shelf<Contours>,
    toolpaths: Shelf<PartPaths>,
    tours: Shelf<PartTour>,
    travels: Shelf<PartTravels>,
    supports: Vec<SupportEntry>,
    support_cap: usize,
    /// Each object's newest layers as joined, by comb key, so the next plan
    /// of the same part joins again only the layers whose supports or way in
    /// changed.
    joins: Shelf<Vec<JoinedLayer>>,
    last: Option<Last>,
}

static KEEP: AtomicBool = AtomicBool::new(false);
static KEPT: Mutex<Kept> = Mutex::new(Kept {
    contours: Shelf::new(2),
    toolpaths: Shelf::new(2),
    tours: Shelf::new(2),
    travels: Shelf::new(2),
    supports: Vec::new(),
    support_cap: 3,
    joins: Shelf::new(2),
    last: None,
});

/// Room for a plate of `objects`: every object's stages plus one older entry
/// per shelf, so changing one object never evicts another.
pub(super) fn fit(objects: usize) {
    let mut kept = kept();
    let cap = objects.max(1) + 1;
    kept.contours.cap = cap;
    kept.toolpaths.cap = cap;
    kept.tours.cap = cap;
    kept.travels.cap = cap;
    kept.joins.cap = cap;
    kept.support_cap = (2 * objects + 1).max(3);
}

/// A stage the kept slices hold, one shelf each.
pub(super) trait Stage: Sized {
    fn shelf(kept: &mut Kept) -> &mut Shelf<Self>;
}

impl Stage for Contours {
    fn shelf(kept: &mut Kept) -> &mut Shelf<Self> {
        &mut kept.contours
    }
}

impl Stage for PartPaths {
    fn shelf(kept: &mut Kept) -> &mut Shelf<Self> {
        &mut kept.toolpaths
    }
}

impl Stage for PartTour {
    fn shelf(kept: &mut Kept) -> &mut Shelf<Self> {
        &mut kept.tours
    }
}

impl Stage for PartTravels {
    fn shelf(kept: &mut Kept) -> &mut Shelf<Self> {
        &mut kept.travels
    }
}

/// Keep the stages of the last interactive slices in memory, so a support
/// edit or a settings change recomputes only what it changed. For
/// long-running shells; off by default, and turning it off forgets them.
pub fn keep_support_bases(on: bool) {
    KEEP.store(on, Ordering::Relaxed);
    if !on {
        let mut kept = kept();
        kept.contours.items.clear();
        kept.toolpaths.items.clear();
        kept.tours.items.clear();
        kept.travels.items.clear();
        kept.supports.clear();
        kept.joins.items.clear();
        kept.last = None;
    }
}

pub(super) fn on() -> bool {
    KEEP.load(Ordering::Relaxed)
}

fn kept() -> std::sync::MutexGuard<'static, Kept> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The kept `T` under `key`, else what `make` returns, kept under `key`.
/// `reused` says which. Nothing is held locked while `make` runs.
pub(super) fn stage<T: Stage>(
    key: &[u8; 32],
    reused: &mut bool,
    make: impl FnOnce() -> Result<T, String>,
) -> Result<Arc<T>, String> {
    if let Some(found) = T::shelf(&mut kept()).get(key) {
        *reused = true;
        return Ok(found);
    }
    let made = Arc::new(make()?);
    T::shelf(&mut kept()).put(*key, Arc::clone(&made));
    Ok(made)
}

/// The newest kept `T` that `pick` takes. A stage whose key missed reuses
/// from it each layer whose own inputs are the same.
pub(super) fn newest<T: Stage>(pick: impl Fn(&T) -> bool) -> Option<Arc<T>> {
    T::shelf(&mut kept()).find(pick)
}

/// The supports kept for `keys`: painted under the same settings, else
/// only grown under the same support settings.
pub(super) fn supports(keys: &Keys) -> Option<FoundSupports> {
    let kept = kept();
    let found = |e: &SupportEntry, painted| FoundSupports {
        base: Arc::clone(&e.base),
        edited: e.edited.clone(),
        painted,
    };
    if let Some(e) = kept.supports.iter().find(|e| e.paint == keys.paint) {
        return Some(found(e, true));
    }
    kept.supports
        .iter()
        .find(|e| e.grow == keys.grow)
        .map(|e| found(e, false))
}

/// Make these supports the most recent, replacing the entry painted the
/// same way, and drop the oldest past the capacity.
pub(super) fn keep_supports(keys: &Keys, base: Arc<SupportPlan>, edited: Option<Arc<Edited>>) {
    let mut kept = kept();
    kept.supports.retain(|e| e.paint != keys.paint);
    kept.supports.insert(
        0,
        SupportEntry {
            grow: keys.grow,
            paint: keys.paint,
            base,
            edited,
        },
    );
    let cap = kept.support_cap;
    kept.supports.truncate(cap);
}

/// The newest join of the part `keys` names under any overrides. A layer
/// with the same part layer, supports, and way in joins to the same paths.
pub(super) fn prior(keys: &Keys) -> Option<Arc<Vec<JoinedLayer>>> {
    kept().joins.get(&keys.layers.comb)
}

pub(super) fn keep_joined(keys: &Keys, joined: Arc<Vec<JoinedLayer>>) {
    kept().joins.put(keys.layers.comb, joined);
}

/// The newest plate's layers and the preview a reply drew from them.
pub(super) fn plate_prior() -> Option<(Arc<Vec<PlateLayer>>, Arc<Shown>)> {
    let kept = kept();
    let last = kept.last.as_ref()?;
    Some((Arc::clone(&last.layers), last.shown.clone()?))
}

/// Make `layers` the newest plate's. Its preview is not drawn yet.
pub(super) fn keep_plate(layers: Arc<Vec<PlateLayer>>) {
    kept().last = Some(Last {
        layers,
        shown: None,
    });
}

/// Record that a reply drew `shown` from `layers`. A newer plate that
/// replaced them since wins.
pub(super) fn show(layers: &Arc<Vec<PlateLayer>>, shown: Shown) {
    if let Some(last) = kept()
        .last
        .as_mut()
        .filter(|l| Arc::ptr_eq(&l.layers, layers))
    {
        last.shown = Some(Arc::new(shown));
    }
}

/// One key per stage. Each hashes the settings whole, less the fields only
/// later stages read, so a setting added later misses the cache instead of
/// reusing a stale stage.
#[derive(Clone)]
pub(super) struct Keys {
    /// The cut: mesh, nozzle, and layer settings. No blend.
    pub contours: [u8; 32],
    /// The part's own toolpaths.
    pub toolpaths: [u8; 32],
    /// The part's tour, before combing.
    pub order: [u8; 32],
    /// The part's combing and z-hop. Two plans with this key join the same
    /// part.
    pub comb: [u8; 32],
    /// The supports as grown, before painting.
    pub grow: [u8; 32],
    /// The supports painted.
    pub paint: [u8; 32],
    /// Everything but the edits, the preview base, and the job.
    pub whole: [u8; 32],
    /// The part stages' keys without the overrides and the ironing.
    pub layers: LayerKeys,
}

/// The part stages' keys with the mesh, the overrides and the ironing left
/// out. The cut, ranges, volumes, and ironing are what differs layer by
/// layer, so two plans with the same layer key share every layer whose own
/// inputs, and whose inputs from the stage before, are the same. Fuzzy skin
/// is not left out: it moves every outer wall, so a change replans the
/// toolpaths.
#[derive(Clone)]
pub(super) struct LayerKeys {
    pub toolpaths: [u8; 32],
    pub order: [u8; 32],
    pub comb: [u8; 32],
}

impl Keys {
    /// These keys for supports grown among the other objects `ground` names.
    /// The part's stages keep their keys.
    pub(super) fn grounded(&self, ground: &[u8; 32]) -> Keys {
        let mix = |key: &[u8; 32]| -> [u8; 32] {
            let mut hash = Sha256::new();
            hash.update(key);
            hash.update(ground);
            hash.finalize().into()
        };
        Keys {
            grow: mix(&self.grow),
            paint: mix(&self.paint),
            whole: mix(&self.whole),
            ..self.clone()
        }
    }
}

pub(super) fn keys(
    mesh: &Mesh,
    bands: &[LayerBand],
    blend: &BlendMode,
    settings: &SliceSettings,
    nozzle_diameter: f64,
    floor: Option<crate::support::FloorPlane>,
) -> Keys {
    let mut mesh_hash = Sha256::new();
    for tri in &mesh.triangles {
        for v in tri {
            for c in v {
                mesh_hash.update(c.to_bits().to_le_bytes());
            }
        }
    }
    mesh_hash.update(format!("{:x}|", nozzle_diameter.to_bits()));
    // On a plate the bands follow the other objects too, so they are an
    // input of their own.
    for b in bands {
        mesh_hash.update(b.z.to_bits().to_le_bytes());
        mesh_hash.update(b.height.to_bits().to_le_bytes());
    }
    let blank = SliceSettings::default();
    let whole = SliceSettings {
        support_edits: Vec::new(),
        include_skeleton: false,
        preview_base: None,
        job: blank.job,
        baseline: blank.baseline,
        compare: blank.compare,
        include_gcode: blank.include_gcode,
        include_preview: blank.include_preview,
        // Flow scales filament length at emit. The cut and the toolpaths do not move.
        flow: blank.flow,
        // Retract length and speed change the emitted retract move, not the cut.
        retract_length: blank.retract_length,
        retract_speed: blank.retract_speed,
        // A minimum layer time scales the emitted feeds, not the cut.
        min_layer_time_s: blank.min_layer_time_s,
        min_layer_speed_mm_s: blank.min_layer_speed_mm_s,
        ..settings.clone()
    };
    let no_emit = SliceSettings {
        arc_fit: blank.arc_fit,
        classic_estimator: blank.classic_estimator,
        junction_deviation_mm: blank.junction_deviation_mm,
        ..whole.clone()
    };
    let comb = SliceSettings {
        supports: blank.supports,
        support_angle: blank.support_angle,
        support_style: blank.support_style,
        branch_angle: blank.branch_angle,
        tip_diameter: blank.tip_diameter,
        trunk_diameter: blank.trunk_diameter,
        support_avoidance: blank.support_avoidance,
        support_strict_stacking: blank.support_strict_stacking,
        support_paint_join: blank.support_paint_join,
        support_slow_fragile: blank.support_slow_fragile,
        support_gentle_speed_mm_s: blank.support_gentle_speed_mm_s,
        support_gentle_accel_mm_s2: blank.support_gentle_accel_mm_s2,
        support_tree_brim_mm: blank.support_tree_brim_mm,
        support_anchor_mm: blank.support_anchor_mm,
        support_hold_thin: blank.support_hold_thin,
        support_needle_contacts: false,
        support_source: blank.support_source,
        support_height_mult: blank.support_height_mult,
        support_paint: Vec::new(),
        // The part stages plan without the object's speed cap. `finish`
        // applies it to the joined layers.
        object_tweak: Tweak {
            speed: None,
            ..settings.object_tweak
        },
        ..no_emit.clone()
    };
    let order = SliceSettings {
        combing: blank.combing,
        z_hop: blank.z_hop,
        z_hop_height: blank.z_hop_height,
        z_hop_min_travel: blank.z_hop_min_travel,
        ..comb.clone()
    };
    let toolpaths = SliceSettings {
        travel_opt: blank.travel_opt,
        scarf_seam: blank.scarf_seam,
        scarf_length: blank.scarf_length,
        scarf_steps: blank.scarf_steps,
        scarf_start_height: blank.scarf_start_height,
        scarf_start_flow: blank.scarf_start_flow,
        ..order.clone()
    };
    let contours = SliceSettings {
        seam: blank.seam,
        ironing: blank.ironing,
        fuzzy_skin: blank.fuzzy_skin,
        seam_paint: Vec::new(),
        reinforcement: Vec::new(),
        variable_width: blank.variable_width,
        overhang_control: blank.overhang_control,
        hanging_rows: blank.hanging_rows,
        classic: blank.classic,
        feature_speeds: blank.feature_speeds,
        infill_combine: blank.infill_combine,
        gyroid_3d: blank.gyroid_3d,
        overrides: blank.overrides.clone(),
        // Walls, infill, and a speed cap change the beads, not the outline.
        object_tweak: blank.object_tweak,
        ..toolpaths.clone()
    };
    let grow = SliceSettings {
        supports: settings.supports,
        support_angle: settings.support_angle,
        support_style: settings.support_style,
        branch_angle: settings.branch_angle,
        tip_diameter: settings.tip_diameter,
        trunk_diameter: settings.trunk_diameter,
        support_avoidance: settings.support_avoidance,
        support_strict_stacking: settings.support_strict_stacking,
        support_paint_join: settings.support_paint_join,
        support_hold_thin: settings.support_hold_thin,
        support_source: settings.support_source,
        support_paint: settings.support_paint.clone(),
        ..contours.clone()
    };
    let paint = SliceSettings {
        supports: settings.supports,
        support_angle: settings.support_angle,
        support_style: settings.support_style,
        branch_angle: settings.branch_angle,
        tip_diameter: settings.tip_diameter,
        trunk_diameter: settings.trunk_diameter,
        support_avoidance: settings.support_avoidance,
        support_strict_stacking: settings.support_strict_stacking,
        support_paint_join: settings.support_paint_join,
        support_slow_fragile: settings.support_slow_fragile,
        support_gentle_speed_mm_s: settings.support_gentle_speed_mm_s,
        support_gentle_accel_mm_s2: settings.support_gentle_accel_mm_s2,
        support_tree_brim_mm: settings.support_tree_brim_mm,
        support_anchor_mm: settings.support_anchor_mm,
        support_needle_contacts: settings.support_needle_contacts,
        support_hold_thin: settings.support_hold_thin,
        support_source: settings.support_source,
        support_height_mult: settings.support_height_mult,
        support_paint: settings.support_paint.clone(),
        // Support paths are never loops, so where a loop starts never reaches them.
        seam: blank.seam,
        ironing: blank.ironing,
        fuzzy_skin: blank.fuzzy_skin,
        seam_paint: Vec::new(),
        reinforcement: Vec::new(),
        // Supports stay global: ranges, volumes, and an object's infill,
        // walls, and speed change only the part.
        overrides: blank.overrides.clone(),
        object_tweak: blank.object_tweak,
        ..toolpaths.clone()
    };
    let key = |s: &SliceSettings, blend: Option<&BlendMode>| -> [u8; 32] {
        let mut hash = mesh_hash.clone();
        hash.update(format!("{blend:?}|{s:?}"));
        hash.finalize().into()
    };
    // The layer keys leave the mesh out: each layer hashes what it reads of
    // the cut, so a plan of an edited mesh reuses every layer the edit did
    // not reach. The part's box and the nozzle are the same for all layers.
    let mut frame = Sha256::new();
    frame.update(format!("{:x}|", nozzle_diameter.to_bits()));
    if let Some((min, max)) = mesh.bounds() {
        for c in min.iter().chain(&max) {
            frame.update(c.to_bits().to_le_bytes());
        }
    }
    let bare = |s: &SliceSettings| -> [u8; 32] {
        let s = SliceSettings {
            overrides: blank.overrides.clone(),
            ironing: blank.ironing,
            reinforcement: Vec::new(),
            ..s.clone()
        };
        let mut hash = frame.clone();
        hash.update(format!("layers|{blend:?}|{s:?}"));
        hash.finalize().into()
    };
    // The belt floor changes where supports land. It is mixed only when set,
    // so a cartesian key, and a belt that did not ask, keeps its bytes.
    let stamp = |key: [u8; 32]| -> [u8; 32] {
        let Some(floor) = floor else {
            return key;
        };
        let mut hash = Sha256::new();
        hash.update(key);
        hash.update(b"|belt-floor|");
        for bits in [floor.tan_a(), floor.y_shift(), floor.z_drop()] {
            hash.update(bits.to_le_bytes());
        }
        hash.finalize().into()
    };
    Keys {
        layers: LayerKeys {
            toolpaths: bare(&toolpaths),
            order: bare(&order),
            comb: bare(&comb),
        },
        contours: key(&contours, None),
        toolpaths: key(&toolpaths, Some(blend)),
        order: key(&order, Some(blend)),
        comb: key(&comb, Some(blend)),
        grow: stamp(key(&grow, Some(blend))),
        paint: stamp(key(&paint, Some(blend))),
        whole: key(&whole, Some(blend)),
    }
}
