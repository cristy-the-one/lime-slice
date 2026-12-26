//! A study of the part as it is sliced: holds, loads and targets given by
//! where they are, not by node, so the same study solves on any grid.
//!
//! Points and directions are in the part frame, the frame the model's faces
//! are in. The slice field's `frame` takes the grid's slice-frame nodes
//! there and back. A `faces` region carries the faces' triangles: this crate
//! has no B-rep, so the caller resolves face numbers.
//!
//! The reply's `margins` are signed and relative (the sliced plan, §7): 0 is
//! on the limit, positive is inside it. Each one that is failing or tightest
//! carries a hot spot, and the safety factor's names what governs it. Three
//! rules keep the staircase surface from deciding a result (§10):
//! - the peaks the margins read are grid-cell averages: the six tets of a
//!   cell, weighted by volume. A Gauss point beside a staircase step sits
//!   at a re-entrant corner whose stress has no finite limit; on a twisted
//!   shaft it read 20% over T r / J and didn't fall with the cell size,
//!   while the cell average read −3.2% and +0.6% at two sizes;
//! - they skip boundary cells less than half full;
//! - trust comes from the governing margin at `h_xy` and at `h_xy / √2`
//!   ([`sliced_trust`]), not from the ZZ estimator. The estimator smooths
//!   across the staircase's corners and across the real stress jump between
//!   cells of different fraction, and reads both as error: on the twisted
//!   shaft it gave 0.34 and 0.25 globally and 0.64 near the peak while the
//!   surface shear was within 3.2% and 0.6%. Its numbers stay on the
//!   solution, unread by the trust word.
//!
//! The Gauss-point minimum over every cell is reported as `rawMinSafetyFactor`.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::assemble::{Hold, Load, NodeHold};
use crate::error::SimError;
use crate::fields::Solution;
use crate::material::{BeadMaxStress, Governs, MaxStress, Stress};
use crate::material::{FailureCriterion, MaterialModel};
use crate::mesh::{boundary_faces, BoundaryFace, Mesh};
use crate::slice_field::{SliceField, ROLES};
use crate::sliced::{
    fitted_grid, iterative_peak_mb, nodes_for_memory, study_peak_mb, SlicedGrid, SlicedMesh,
    PHI_MIN,
};
use crate::solve::node_graph_factor_len;
use crate::solve::{FaerLdlt, LinearSolver};
use crate::solve_cases_with;
use crate::multigrid::PMultigridPcg;
use crate::study::{Card, Request, Step};
use crate::trust::TrustLevel;
use crate::units::{cross, dot, norm, sub};

/// A boundary cell under this fraction is mostly outside the part. Its
/// stress is the staircase's, so the peaks the margins read skip it.
pub const BOUNDARY_PHI_TRUSTED: f64 = 0.5;

/// The governing margin may move this much between the two cell sizes and
/// still be `converged`.
pub const RESOLUTION_MOVE_MAX: f64 = 0.05;

/// Past this move between the two cell sizes the result is `rough`.
pub const RESOLUTION_MOVE_ROUGH: f64 = 0.15;

/// The trust word of a sliced result, and the sentence that explains a
/// downgrade. `moved` is the governing margin's relative change between
/// the two cell sizes, `None` when only one ran; `one_size_why` says why.
pub fn sliced_trust(
    provisional: bool,
    moved: Option<f64>,
    one_size_why: &str,
) -> (TrustLevel, Option<String>) {
    let (level, note) = match moved {
        None => (TrustLevel::Usable, Some(one_size_why.to_string())),
        Some(m) if m > RESOLUTION_MOVE_ROUGH => (
            TrustLevel::Rough,
            Some(format!(
                "The sliced result moved {}% between two cell sizes.",
                (m * 100.0).round()
            )),
        ),
        Some(m) if m > RESOLUTION_MOVE_MAX => (
            TrustLevel::Usable,
            Some(format!(
                "The sliced result moved {}% between two cell sizes.",
                (m * 100.0).round()
            )),
        ),
        Some(_) => (TrustLevel::Converged, None),
    };
    if provisional {
        return (TrustLevel::Rough, note);
    }
    (level, note)
}

/// Where a hold, a load or a target applies, in the part frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Region {
    /// Model faces, as triangles. A boundary face of the grid belongs to
    /// them when its centroid is within half a cell and its normal agrees.
    Faces {
        triangles: Vec<[[f64; 3]; 3]>,
    },
    Box {
        min: [f64; 3],
        max: [f64; 3],
    },
    Near {
        point: [f64; 3],
        radius: f64,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SlicedHold {
    /// The part's lowest face, where it stands on the bed.
    Bed,
    /// Every node of the grid's surface in the region, held fixed.
    Region { region: Region },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SlicedLoad {
    /// `force` newtons in all, spread over the region's surface by area.
    Force { region: Region, force: [f64; 3] },
    /// `mpa` on the region's surface, pushing into it.
    Pressure { region: Region, mpa: f64 },
    /// `torque` N·mm about the line through `origin` along `axis`, as the
    /// shear that a twisted shaft's end carries: tangential, growing with
    /// the distance from the axis.
    Torque {
        region: Region,
        origin: [f64; 3],
        axis: [f64; 3],
        torque: f64,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConstraintKind {
    #[default]
    MinSafetyFactor,
    MaxDeflectionMm,
    /// The peak displacement inside `band`: elastic enough, but not too much.
    DeflectionBandMm,
    /// The case's force over the region's mean displacement along it.
    MinStiffnessNPerMm,
    StiffnessBandNPerMm,
    /// How much the distance between the centroids of `region` and `other`
    /// changes.
    RelativeDeflectionMm,
    MaxMassG,
    MinMassG,
}

impl ConstraintKind {
    fn is_band(self) -> bool {
        matches!(self, Self::DeflectionBandMm | Self::StiffnessBandNPerMm)
    }

    fn is_floor(self) -> bool {
        matches!(
            self,
            Self::MinSafetyFactor | Self::MinStiffnessNPerMm | Self::MinMassG
        )
    }

    fn is_stiffness(self) -> bool {
        matches!(self, Self::MinStiffnessNPerMm | Self::StiffnessBandNPerMm)
    }
}

/// A target. A floor or a ceiling has a `value`; a band has `band`. It reads
/// the whole part unless it names a `region`, under the first load case
/// unless it names its `loadCase`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Constraint {
    pub kind: ConstraintKind,
    #[serde(default)]
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub band: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<Region>,
    /// The second region of a relative deflection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other: Option<Region>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_case: Option<String>,
}

/// Loads that act together. Several cases share one factorisation: each is
/// one more back-substitution.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoadCase {
    pub name: String,
    pub loads: Vec<SlicedLoad>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SlicedStudy {
    /// The cell size. Absent, the largest whose dense grid fits the cap.
    #[serde(default)]
    pub h_xy: Option<f64>,
    pub card: Card,
    pub holds: Vec<SlicedHold>,
    /// One load case, named "default". Give this or `loadCases`.
    #[serde(default)]
    pub loads: Vec<SlicedLoad>,
    #[serde(default)]
    pub load_cases: Vec<LoadCase>,
    #[serde(default)]
    pub constraints: Vec<Constraint>,
    /// Solve at a second, finer cell size to judge the result. Off is a
    /// quick look, and is at most `usable`.
    #[serde(default = "yes")]
    pub check_resolution: bool,
    /// The memory a solve may use, MB. It sets the node budget the cell
    /// size is fitted to, and whether the second cell size runs.
    #[serde(default)]
    pub memory_mb: Option<f64>,
    /// How the first cell size is solved. Absent, iteratively from
    /// [`ITERATIVE_FROM_NODES`] nodes, directly below.
    #[serde(default)]
    pub solver: SolverChoice,
    /// How the second cell size is solved. Absent, as the first, where the
    /// memory allows.
    #[serde(default)]
    pub check_solver: SolverChoice,
    /// Smooth the iterative solve on a GPU, in a build that has one and on a
    /// machine with an adapter. Off, it smooths on the CPU.
    #[serde(default = "yes")]
    pub use_gpu: bool,
    /// The grid, in nodes, from which the GPU smooths. Absent,
    /// [`crate::multigrid::GPU_FROM_NODES`].
    #[serde(default)]
    pub gpu_from_nodes: Option<usize>,
}

/// How a cell size is solved: a direct factor, or conjugate gradients
/// preconditioned by p-multigrid.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SolverChoice {
    #[default]
    Auto,
    Direct,
    Iterative,
}

/// The grid, in nodes, from which `auto` solves iteratively. Below it a
/// direct factor is exact and takes a second or two.
pub const ITERATIVE_FROM_NODES: usize = 50_000;

/// The memory a study may use when it names none, MB.
pub const DEFAULT_MEMORY_MB: f64 = 4096.0;

fn yes() -> bool {
    true
}

impl SlicedStudy {
    /// The load cases, and every target checked against them.
    fn cases(&self) -> Result<Vec<LoadCase>, SimError> {
        let cases = match (self.loads.is_empty(), self.load_cases.is_empty()) {
            (false, true) => vec![LoadCase {
                name: "default".into(),
                loads: self.loads.clone(),
            }],
            (true, false) => self.load_cases.clone(),
            (true, true) => return Err(SimError::new("This study has no load.")),
            (false, false) => return Err(SimError::new("Give loads or load cases, not both.")),
        };
        if cases.iter().any(|c| c.loads.is_empty()) {
            return Err(SimError::new("A load case has no load."));
        }
        for c in &self.constraints {
            if c.kind.is_band() {
                let ok = c.band.is_some_and(|[lo, hi]| {
                    lo.is_finite() && hi.is_finite() && lo >= 0.0 && hi > lo
                });
                if !ok {
                    return Err(SimError::new("A band needs two numbers, the lower first."));
                }
            } else if !(c.value.is_finite() && c.value > 0.0) {
                return Err(SimError::new("A target has to be a positive number."));
            }
            if c.kind.is_stiffness() && c.region.is_none() {
                return Err(SimError::new(
                    "A stiffness target needs the region it reads.",
                ));
            }
            if c.kind == ConstraintKind::RelativeDeflectionMm
                && (c.region.is_none() || c.other.is_none())
            {
                return Err(SimError::new(
                    "A relative deflection needs two regions, region and other.",
                ));
            }
            let case = match &c.load_case {
                Some(name) => cases
                    .iter()
                    .find(|k| &k.name == name)
                    .ok_or_else(|| SimError::new(format!("There is no load case named {name}.")))?,
                None => &cases[0],
            };
            if c.kind.is_stiffness()
                && !case
                    .loads
                    .iter()
                    .any(|l| matches!(l, SlicedLoad::Force { .. }))
            {
                return Err(SimError::new(format!(
                    "A stiffness target reads a force, and load case {} has none.",
                    case.name
                )));
            }
        }
        Ok(cases)
    }
}

/// Where a margin is tightest.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotSpot {
    /// In the part frame.
    pub at: [f64; 3],
    /// The slice layer the point is in, and that layer's top in the slice
    /// frame.
    pub layer: Option<u32>,
    pub layer_z_mm: Option<f64>,
    /// The role with the most volume in the cell, as the slice names it.
    pub role: String,
    /// Which allowable decided a safety factor.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub governs: Option<Governs>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Margin {
    pub kind: ConstraintKind,
    /// The floor or ceiling; 0 for a band.
    pub limit: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band: Option<[f64; 2]>,
    pub load_case: String,
    pub value: f64,
    /// Signed and relative: 0 on the limit, positive inside it. A band's is
    /// the distance to its nearer edge over its half-width: 1 at its centre,
    /// 0 at each edge.
    pub margin: f64,
    /// Inside the limit and trusted enough to say so.
    pub met: bool,
    /// Which side a band missed, as a sentence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hot_spot: Option<HotSpot>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub h_xy_mm: f64,
    pub nodes: usize,
    /// Every load case shares this many factorisations of the stiffness.
    pub factorisations: usize,
    /// The governing constraint's value at this cell size.
    pub governing_value: Option<f64>,
}

/// Independent readouts from load cases sharing one sliced mesh and factor.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseSummary {
    pub name: String,
    pub max_displacement_mm: f64,
    pub min_safety_factor: Option<f64>,
    pub raw_min_safety_factor: Option<f64>,
    pub mass_g: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlicedReport {
    pub representation: &'static str,
    pub h_xy_mm: f64,
    pub trust: TrustLevel,
    pub notes: Vec<String>,
    pub margins: Vec<Margin>,
    pub load_cases: Vec<String>,
    /// Per-case values, without asking the caller to slice and factor again.
    /// A one-case study keeps its existing wire reply.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub case_summaries: Vec<CaseSummary>,
    /// The lowest safety factor at any Gauss point of any cell, the
    /// staircase's steps and corners included.
    pub raw_min_safety_factor: Option<f64>,
    /// The lowest safety factor the margins read: cell averages, boundary
    /// cells under half full skipped.
    pub min_safety_factor: Option<f64>,
    pub max_displacement_mm: f64,
    pub mass_g: f64,
    pub resolutions: Vec<Resolution>,
    /// What `resolutions` compare: a target's kind (`maxDeflectionMm`, …),
    /// `maxDisplacementMm` when the study has no target, or `None`.
    pub governed_by: Option<String>,
    /// The first load case's solve at the first cell size.
    #[serde(skip)]
    pub solution: Option<Solution>,
    /// Every load case's solve at the first cell size, in order.
    #[serde(skip)]
    pub case_solutions: Vec<Solution>,
    #[serde(skip)]
    pub mesh: Option<SlicedMesh>,
    /// The second, finer cell size's solve, when it ran. A check at a
    /// coarser size is not kept.
    #[serde(skip)]
    pub finer: Option<(Solution, SlicedMesh)>,
    /// Slice frame to the frame the study was given in, row-major.
    #[serde(skip)]
    pub frame: [[f64; 4]; 4],
}

/// The solved part's outer surface, ready to draw: three corners a
/// triangle, in the study's frame. Each corner carries its node's
/// displacement and its cell's averaged von Mises and safety factor, the
/// values the margins read; a staircase cell under half full shows as
/// unloaded rather than as its corner peaks.
#[derive(Clone, Debug, Default)]
pub struct DrawSurface {
    pub positions: Vec<[f32; 3]>,
    pub displacement: Vec<[f32; 3]>,
    pub von_mises: Vec<f32>,
    pub safety: Vec<f32>,
}

/// One solid cell's values, the ones the margins read.
#[derive(Clone, Copy, Debug)]
pub struct CellValue {
    /// `(i, j, slab)` in the grid.
    pub key: (u32, u32, u32),
    pub volume_fraction: f64,
    /// The cell's averaged von Mises: the smeared stress.
    pub von_mises: f64,
    /// That stress in the beads themselves: the smeared stress over the
    /// fraction, which is what a strut of sparse infill carries.
    pub bead_von_mises: f64,
    pub safety: f64,
    /// A boundary cell under half full.
    pub staircase: bool,
}

/// Every solid cell's values for the first load case at the first cell size.
pub fn cell_values(report: &SlicedReport, card: &Card) -> Vec<CellValue> {
    let (Some(solution), Some(mesh)) = (report.solution.as_ref(), report.mesh.as_ref()) else {
        return Vec::new();
    };
    let allow = card.material().allowables();
    let axis = [0.0, 0.0, 1.0];
    cell_stresses(solution, mesh)
        .into_iter()
        .map(|cell| {
            let ctx = mesh.cells[cell.element].context(axis);
            let safety = match &card.beads {
                Some(b) => {
                    BeadMaxStress { beads: b }
                        .safety_governed(&Stress { v: cell.stress }, &ctx)
                        .0
                }
                None => MaxStress.safety(&Stress { v: cell.stress }, &allow, &ctx),
            };
            let phi = mesh.cells[cell.element].volume_fraction;
            let von_mises = crate::material::von_mises(&cell.stress);
            CellValue {
                key: mesh.cell_of[cell.element],
                volume_fraction: phi,
                von_mises,
                bead_von_mises: von_mises / phi.max(0.05),
                safety: if safety.is_finite() {
                    safety.min(1.0e6)
                } else {
                    1.0e6
                },
                staircase: cell.staircase,
            }
        })
        .collect()
}

/// The first load case's surface at the first cell size.
pub fn draw_surface(report: &SlicedReport, card: &Card) -> Option<DrawSurface> {
    let solution = report.solution.as_ref()?;
    let mesh = report.mesh.as_ref()?;
    let to = Affine { m: report.frame };
    // Each cell's six elements share its value. A staircase cell shows as
    // unloaded rather than as its corner peaks.
    let by_cell: std::collections::HashMap<(u32, u32, u32), (f32, f32)> = cell_values(report, card)
        .into_iter()
        .map(|c| {
            let shown = if c.staircase {
                (0.0, 1.0e6)
            } else {
                (c.von_mises as f32, c.safety as f32)
            };
            (c.key, shown)
        })
        .collect();
    let mut out = DrawSurface::default();
    for face in boundary_faces(&mesh.mesh) {
        let (vm, sf) = by_cell
            .get(&mesh.cell_of[face.element])
            .copied()
            .unwrap_or((0.0, 1.0e6));
        for &node in &face.nodes[..3] {
            let p = to.point(mesh.mesh.nodes[node]);
            let u = to.vector(solution.displacement[node]);
            out.positions.push([p[0] as f32, p[1] as f32, p[2] as f32]);
            out.displacement
                .push([u[0] as f32, u[1] as f32, u[2] as f32]);
            out.von_mises.push(vm);
            out.safety.push(sf);
        }
    }
    Some(out)
}

/// The first load case's result painted on the part's own surface: each of
/// `corners` (triangle corners in the study's frame) takes its values from
/// the cells around it, so the colours sit on the faces the user drew and
/// not on the grid's staircase. Each value is a weighted plane fitted to
/// those cells and read at the corner: the display recovery the sliced
/// plan's Model view asks for. The margins still read cell averages. Cells
/// the margins trust come first; a boundary cell under half full is used
/// only where no trusted cell is in reach. Safety is fitted as utilisation,
/// `1 / safety`, so an unloaded cell's cap doesn't swamp its neighbours.
/// Displacement is fitted from each cell's mean node displacement, for an
/// opt-in deformed view.
pub fn paint_surface(
    report: &SlicedReport,
    card: &Card,
    corners: &[[f64; 3]],
) -> Option<DrawSurface> {
    let solution = report.solution.as_ref()?;
    let mesh = report.mesh.as_ref()?;
    let to_slice = Affine { m: report.frame }.inverse()?;
    let slabs = &mesh.slabs;
    if slabs.is_empty() || mesh.h_xy <= 0.0 {
        return None;
    }
    // Per cell: summed node displacement and node count, over its elements.
    let mut moved: std::collections::HashMap<(u32, u32, u32), ([f64; 3], usize)> =
        std::collections::HashMap::new();
    for (element, cell) in mesh.mesh.elements.iter().enumerate() {
        let entry = moved.entry(mesh.cell_of[element]).or_insert(([0.0; 3], 0));
        for &node in &cell.nodes {
            let u = solution.displacement[node];
            for k in 0..3 {
                entry.0[k] += u[k];
            }
            entry.1 += 1;
        }
    }
    #[derive(Clone, Copy)]
    struct Shown {
        von_mises: f64,
        utilisation: f64,
        u: [f64; 3],
    }
    type Cells = std::collections::HashMap<(u32, u32, u32), Shown>;
    let mut trusted = Cells::new();
    let mut every = Cells::new();
    for c in cell_values(report, card) {
        let (sum, n) = moved.get(&c.key).copied().unwrap_or(([0.0; 3], 1));
        let shown = Shown {
            von_mises: c.von_mises,
            utilisation: if c.safety > 0.0 { 1.0 / c.safety } else { 0.0 },
            u: [sum[0] / n as f64, sum[1] / n as f64, sum[2] / n as f64],
        };
        every.insert(c.key, shown);
        if !c.staircase {
            trusted.insert(c.key, shown);
        }
    }
    if every.is_empty() {
        return None;
    }
    let h = mesh.h_xy;
    let centre = |key: (u32, u32, u32)| -> [f64; 3] {
        let slab = slabs[(key.2 as usize).min(slabs.len() - 1)];
        [
            mesh.origin[0] + (key.0 as f64 + 0.5) * h,
            mesh.origin[1] + (key.1 as f64 + 0.5) * h,
            0.5 * (slab[0] + slab[1]),
        ]
    };
    let slab_of = |z: f64| -> usize { slabs.partition_point(|s| s[1] < z).min(slabs.len() - 1) };
    // The cells around `q`, fitted with a plane by weighted least squares and
    // read at `q`, or None when none is in reach. The weight is a tent of a
    // cell and a half on each axis, so the 27 cells around `q` all count. A
    // plane is exact for the linear stress across a bent section, so a face
    // half a cell past the last cell centre reads the surface value, not the
    // cell's average. A small ridge on the slope keeps a part one cell thick
    // (no spread to fit along that axis) at the plain weighted mean.
    let fit = |cells: &Cells, q: [f64; 3]| -> Option<Shown> {
        let i = ((q[0] - mesh.origin[0]) / h).floor() as i64;
        let j = ((q[1] - mesh.origin[1]) / h).floor() as i64;
        let k = slab_of(q[2]) as i64;
        let mut normal = [[0.0f64; 4]; 4];
        let mut rhs = [[0.0f64; 4]; 5];
        let mut weight = 0.0;
        for a in i - 1..=i + 1 {
            for b in j - 1..=j + 1 {
                for c in k - 1..=k + 1 {
                    if a < 0 || b < 0 || c < 0 || c as usize >= slabs.len() {
                        continue;
                    }
                    let key = (a as u32, b as u32, c as u32);
                    let Some(cell) = cells.get(&key) else {
                        continue;
                    };
                    let d = sub(centre(key), q);
                    let slab = slabs[c as usize];
                    let tz = (slab[1] - slab[0]).max(1e-9);
                    let w = (1.0 - d[0].abs() / (1.5 * h)).max(0.0)
                        * (1.0 - d[1].abs() / (1.5 * h)).max(0.0)
                        * (1.0 - d[2].abs() / (1.5 * tz)).max(0.0);
                    if w <= 0.0 {
                        continue;
                    }
                    weight += w;
                    let basis = [1.0, d[0], d[1], d[2]];
                    let values = [
                        cell.von_mises,
                        cell.utilisation,
                        cell.u[0],
                        cell.u[1],
                        cell.u[2],
                    ];
                    for r in 0..4 {
                        for col in 0..4 {
                            normal[r][col] += w * basis[r] * basis[col];
                        }
                        for (v, value) in values.iter().enumerate() {
                            rhs[v][r] += w * value * basis[r];
                        }
                    }
                }
            }
        }
        if weight <= 1e-12 {
            return None;
        }
        let ridge = 1e-3 * weight * h * h;
        for r in 1..4 {
            normal[r][r] += ridge;
        }
        let solved = solve4_multi(normal, rhs);
        let mean = |b: [f64; 4]| b[0] / weight;
        let vals = match solved {
            Some(x0) => x0,
            None => [
                mean(rhs[0]),
                mean(rhs[1]),
                mean(rhs[2]),
                mean(rhs[3]),
                mean(rhs[4]),
            ],
        };
        Some(Shown {
            von_mises: vals[0].max(0.0),
            utilisation: vals[1].max(0.0),
            u: [vals[2], vals[3], vals[4]],
        })
    };
    let nearest = |cells: &Cells, q: [f64; 3]| -> Option<Shown> {
        cells
            .iter()
            .min_by(|x, y| {
                let dx = sub(centre(*x.0), q);
                let dy = sub(centre(*y.0), q);
                dot(dx, dx).total_cmp(&dot(dy, dy))
            })
            .map(|(_, cell)| *cell)
    };
    let to = Affine { m: report.frame };
    let rows: Vec<([f32; 3], [f32; 3], f32, f32)> = corners
        .par_iter()
        .map(|p| {
            let q = to_slice.point(*p);
            // Trusted cells first. A thin part of sparse infill may have none
            // near a face, and then the cells under it are what there is.
            let Shown {
                von_mises: vm,
                utilisation,
                u,
            } = fit(&trusted, q)
                .or_else(|| fit(&every, q))
                .or_else(|| nearest(&trusted, q))
                .or_else(|| nearest(&every, q))
                .unwrap_or(Shown {
                    von_mises: 0.0,
                    utilisation: 0.0,
                    u: [0.0; 3],
                });
            let shown_u = to.vector(u);
            let safety = if utilisation > 1.0e-6 {
                (1.0 / utilisation) as f32
            } else {
                1.0e6
            };
            (
                [p[0] as f32, p[1] as f32, p[2] as f32],
                [shown_u[0] as f32, shown_u[1] as f32, shown_u[2] as f32],
                vm as f32,
                safety,
            )
        })
        .collect();
    let mut out = DrawSurface {
        positions: Vec::with_capacity(rows.len()),
        displacement: Vec::with_capacity(rows.len()),
        von_mises: Vec::with_capacity(rows.len()),
        safety: Vec::with_capacity(rows.len()),
    };
    for (pos, disp, vm, safety) in rows {
        out.positions.push(pos);
        out.displacement.push(disp);
        out.von_mises.push(vm);
        out.safety.push(safety);
    }
    Some(out)
}

/// First component `x[0]` of `m x = b_k` for five right-hand sides at once,
/// factoring `m` once by elimination with partial pivoting.
fn solve4_multi(mut m: [[f64; 4]; 4], mut rhs: [[f64; 4]; 5]) -> Option<[f64; 5]> {
    for col in 0..4 {
        let pivot = (col..4).max_by(|&x, &y| m[x][col].abs().total_cmp(&m[y][col].abs()))?;
        if m[pivot][col].abs() < 1e-300 {
            return None;
        }
        m.swap(col, pivot);
        for b in &mut rhs {
            b.swap(col, pivot);
        }
        for r in col + 1..4 {
            let f = m[r][col] / m[col][col];
            for c in col..4 {
                m[r][c] -= f * m[col][c];
            }
            for b in &mut rhs {
                b[r] -= f * b[col];
            }
        }
    }
    let mut out = [0.0; 5];
    for (k, b) in rhs.iter().enumerate() {
        let mut x = [0.0; 4];
        for r in (0..4).rev() {
            let tail: f64 = (r + 1..4).map(|c| m[r][c] * x[c]).sum();
            x[r] = (b[r] - tail) / m[r][r];
        }
        if !x.iter().all(|v| v.is_finite()) {
            return None;
        }
        out[k] = x[0];
    }
    Some(out)
}

/// An affine map, row-major, the last row `[0, 0, 0, 1]`.
#[derive(Clone, Copy, Debug)]
struct Affine {
    m: [[f64; 4]; 4],
}

impl Affine {
    fn point(&self, p: [f64; 3]) -> [f64; 3] {
        let m = &self.m;
        [
            m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
            m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
            m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3],
        ]
    }

    fn vector(&self, v: [f64; 3]) -> [f64; 3] {
        let m = &self.m;
        [
            m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
            m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
            m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
        ]
    }

    fn inverse(&self) -> Option<Affine> {
        let a = &self.m;
        let det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
            - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
            + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
        if det.abs() < 1e-12 {
            return None;
        }
        let mut inv = [[0.0; 4]; 4];
        for r in 0..3 {
            for c in 0..3 {
                let (r1, r2) = ((c + 1) % 3, (c + 2) % 3);
                let (c1, c2) = ((r + 1) % 3, (r + 2) % 3);
                inv[r][c] = (a[r1][c1] * a[r2][c2] - a[r1][c2] * a[r2][c1]) / det;
            }
        }
        for r in 0..3 {
            inv[r][3] = -(inv[r][0] * a[0][3] + inv[r][1] * a[1][3] + inv[r][2] * a[2][3]);
        }
        inv[3][3] = 1.0;
        Some(Affine { m: inv })
    }
}

/// The geometry a region is tested against, in the part frame.
struct Surface<'a> {
    faces: &'a [BoundaryFace],
    to_part: Affine,
    h: f64,
}

impl Surface<'_> {
    fn centroid(&self, face: &BoundaryFace) -> [f64; 3] {
        self.to_part.point(face.centroid)
    }

    fn normal(&self, face: &BoundaryFace) -> [f64; 3] {
        let n = self.to_part.vector(face.normal);
        let len = norm(n);
        if len > 0.0 {
            [n[0] / len, n[1] / len, n[2] / len]
        } else {
            n
        }
    }

    /// The boundary faces of the grid in `region`.
    fn select(&self, region: &Region) -> Vec<&BoundaryFace> {
        self.faces
            .iter()
            .filter(|face| {
                let c = self.centroid(face);
                match region {
                    Region::Box { min, max } => (0..3).all(|k| c[k] >= min[k] && c[k] <= max[k]),
                    Region::Near { point, radius } => norm(sub(c, *point)) <= *radius,
                    Region::Faces { triangles } => {
                        let n = self.normal(face);
                        triangles.iter().any(|tri| {
                            let tn = triangle_normal(tri);
                            // A staircase face is axis-aligned; a sloped model
                            // face still owns the steps that face its way.
                            dot(n, tn) > 0.3 && point_triangle_distance(c, tri) <= self.h * 0.75
                        })
                    }
                }
            })
            .collect()
    }
}

fn triangle_normal(tri: &[[f64; 3]; 3]) -> [f64; 3] {
    let n = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
    let len = norm(n);
    if len > 0.0 {
        [n[0] / len, n[1] / len, n[2] / len]
    } else {
        [0.0; 3]
    }
}

/// The distance from `p` to the triangle, by projection then the edges.
fn point_triangle_distance(p: [f64; 3], tri: &[[f64; 3]; 3]) -> f64 {
    let n = triangle_normal(tri);
    let d = dot(sub(p, tri[0]), n);
    let q = [p[0] - d * n[0], p[1] - d * n[1], p[2] - d * n[2]];
    let inside = (0..3).all(|i| {
        let a = tri[i];
        let b = tri[(i + 1) % 3];
        dot(cross(sub(b, a), sub(q, a)), n) >= -1e-12
    });
    if inside {
        return d.abs();
    }
    (0..3)
        .map(|i| {
            let a = tri[i];
            let b = tri[(i + 1) % 3];
            let ab = sub(b, a);
            let t = (dot(sub(p, a), ab) / dot(ab, ab).max(1e-30)).clamp(0.0, 1.0);
            norm(sub(
                p,
                [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]],
            ))
        })
        .fold(f64::INFINITY, f64::min)
}

/// One grid cell's stress: its tets' Gauss stresses averaged by volume.
#[derive(Clone, Copy, Debug)]
pub struct CellStress {
    /// The first of the cell's six elements; they share its material.
    pub element: usize,
    /// The centroid, in the slice frame.
    pub at: [f64; 3],
    pub stress: [f64; 6],
    /// A boundary cell under half full: the staircase, not the part.
    pub staircase: bool,
}

/// Every solid cell's averaged stress.
pub fn cell_stresses(solution: &Solution, mesh: &SlicedMesh) -> Vec<CellStress> {
    let mut index: std::collections::HashMap<(u32, u32, u32), usize> = Default::default();
    let mut sums: Vec<([f64; 6], [f64; 3], f64, usize)> = Vec::new();
    for g in &solution.gauss {
        let key = mesh.cell_of[g.element];
        let slot = *index.entry(key).or_insert_with(|| {
            sums.push(([0.0; 6], [0.0; 3], 0.0, g.element));
            sums.len() - 1
        });
        let entry = &mut sums[slot];
        for k in 0..6 {
            entry.0[k] += g.stress[k] * g.weight_det;
        }
        for k in 0..3 {
            entry.1[k] += g.xyz[k] * g.weight_det;
        }
        entry.2 += g.weight_det;
    }
    sums.into_iter()
        .filter(|s| s.2 > 0.0)
        .map(|(stress, at, w, element)| CellStress {
            element,
            at: [at[0] / w, at[1] / w, at[2] / w],
            stress: stress.map(|v| v / w),
            staircase: mesh.boundary[element]
                && mesh.cells[element].volume_fraction < BOUNDARY_PHI_TRUSTED,
        })
        .collect()
}

/// Run a sliced study on a field.
pub fn run(field: &SliceField, study: &SlicedStudy) -> Result<SlicedReport, SimError> {
    if study.holds.is_empty() {
        return Err(crate::error::not_held());
    }
    let cases = study.cases()?;
    let to_part = Affine {
        m: field.header.frame,
    };
    let to_slice = to_part
        .inverse()
        .ok_or_else(|| SimError::new("The slice field's frame can't be inverted."))?;
    let given_mb = study.memory_mb.filter(|m| m.is_finite() && *m > 0.0);
    let memory_mb = given_mb.unwrap_or(DEFAULT_MEMORY_MB);
    let node_budget = nodes_for_memory(memory_mb);
    let first_mesh = match study.h_xy {
        Some(h) => mesh_at(field, h)?,
        None => fitted_grid(field, node_budget)?.mesh(PHI_MIN)?,
    };
    let h = first_mesh.h_xy;
    // Open the GPU while the first grid assembles, if a solve may want it:
    // the finer grid has about 2.2 times the first's nodes.
    let may_iterate = study.solver != SolverChoice::Direct
        || (study.check_resolution && study.check_solver != SolverChoice::Direct);
    let first_nodes = first_mesh.mesh.nodes.len();
    let largest = if study.check_resolution { first_nodes * 2 } else { first_nodes };
    if study.use_gpu && may_iterate && largest >= gpu_from_nodes(study) {
        crate::multigrid::warm_gpu();
    }
    let (first, said) = solve_grid(
        field,
        study,
        &cases,
        first_mesh,
        (to_part, to_slice),
        study.solver,
        &|| true,
    )?;
    let governing = first.governing(study)?;
    let governed_by = match governing {
        Governing::Target(i) => serde_json::to_value(study.constraints[i].kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string)),
        Governing::Deflection => Some("maxDisplacementMm".to_string()),
        Governing::Nothing => None,
    };
    let mut resolutions = vec![first.resolution(governing, study)?];
    let mut notes = first.cases[0].solution.notes.clone();
    notes.extend(said);
    let mut finer = None;
    let mut moved = None;
    let mut compare = |second: &Solved, resolutions: &mut Vec<Resolution>| -> Result<(), SimError> {
        let resolution = second.resolution(governing, study)?;
        if let (Some(a), Some(b)) = (resolutions[0].governing_value, resolution.governing_value) {
            moved = Some((a - b).abs() / a.abs().max(b.abs()).max(1e-30));
        } else {
            // Nothing governs: no target and no stress.
            moved = Some(0.0);
        }
        resolutions.push(resolution);
        Ok(())
    };
    let one_size_why = if !study.check_resolution {
        "The sliced result was solved at one cell size only.".to_string()
    } else {
        // A study that names its memory keeps it for both sizes. One that
        // doesn't fitted its first size to the default, and may spend what
        // the machine has free on the check.
        let check_mb = given_mb
            .or_else(crate::memory::spare_mb)
            .unwrap_or(DEFAULT_MEMORY_MB);
        let fine = h / std::f64::consts::SQRT_2;
        // Why the finer size wasn't solved, when it wasn't.
        let why = match mesh_at(field, fine) {
            Err(err) => Some(format!(
                "A second cell size of {} mm was refused ({})",
                format_mm(fine),
                err.message.trim_end_matches('.')
            )),
            Ok(mesh) => {
                let iterative = match study.check_solver {
                    SolverChoice::Direct => false,
                    SolverChoice::Iterative => true,
                    SolverChoice::Auto => mesh.mesh.nodes.len() >= ITERATIVE_FROM_NODES,
                };
                let iterative_mb = iterative_peak_mb(mesh.mesh.elements.len());
                // Sized only when a direct solve is in question: it takes a
                // symbolic analysis of the grid.
                let direct_mb = || direct_peak_mb(&mesh.mesh).unwrap_or(f64::INFINITY);
                let too_big = |mb: f64| {
                    format!(
                        "A second cell size of {} mm needs about {} MB, past the {} MB this solve may use",
                        format_mm(fine),
                        mb.round(),
                        check_mb.round()
                    )
                };
                let fits = match study.check_solver {
                    SolverChoice::Auto if iterative => (iterative_mb <= check_mb)
                        .then_some(())
                        .ok_or_else(|| too_big(iterative_mb)),
                    SolverChoice::Auto => {
                        let mb = direct_mb();
                        (mb <= check_mb).then_some(()).ok_or_else(|| too_big(mb))
                    }
                    _ => Ok(()),
                };
                match fits {
                    Err(why) => Some(why),
                    Ok(()) => {
                        let direct_ok = || direct_mb() <= check_mb;
                        match solve_grid(
                            field,
                            study,
                            &cases,
                            mesh.clone(),
                            (to_part, to_slice),
                            study.check_solver,
                            &direct_ok,
                        ) {
                            Ok((second, said)) => {
                                compare(&second, &mut resolutions)?;
                                notes.extend(said);
                                let mut solutions = second.cases.into_iter().map(|c| c.solution);
                                finer = solutions.next().map(|s| (s, second.mesh));
                                None
                            }
                            // The finer grid fitted and failed directly: that is
                            // an answer to give.
                            Err(err) if !iterative => return Err(err),
                            Err(err) => Some(format!(
                                "An iterative solve of a second cell size of {} mm failed ({})",
                                format_mm(fine),
                                err.message.trim_end_matches('.')
                            )),
                        }
                    }
                }
            }
        };
        match why {
            None => String::new(),
            // Check at a coarser size instead. Its move overstates the first
            // size's error, so the trust it gives errs low.
            Some(why) => {
                let coarser = h * std::f64::consts::SQRT_2;
                let solved = mesh_at(field, coarser).and_then(|mesh| {
                    solve_grid(
                        field,
                        study,
                        &cases,
                        mesh,
                        (to_part, to_slice),
                        SolverChoice::Auto,
                        &|| true,
                    )
                });
                match solved {
                    Ok((second, _)) => {
                        compare(&second, &mut resolutions)?;
                        notes.push(format!(
                            "{why}, so the sliced result was checked at a coarser {} mm instead.",
                            format_mm(coarser)
                        ));
                        String::new()
                    }
                    Err(err) => format!(
                        "{why}, and a coarser {} mm could not be solved ({}), so the sliced result was not checked.",
                        format_mm(coarser),
                        err.message.trim_end_matches('.'),
                    ),
                }
            }
        }
    };
    let provisional =
        study.card.provisional || study.card.beads.as_ref().is_some_and(|b| b.provisional);
    let (level, why) = sliced_trust(provisional, moved, &one_size_why);
    notes.extend(why);
    let margins = study
        .constraints
        .iter()
        .map(|c| first.margin(c))
        .collect::<Result<Vec<_>, _>>()?;
    let worst_sf = |pick: fn(&CaseResult) -> Option<f64>| {
        first
            .cases
            .iter()
            .filter_map(pick)
            .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.min(v))))
    };
    let raw_min_safety_factor = worst_sf(|c| c.raw_min_sf.map(|s| s.0));
    let min_safety_factor = worst_sf(|c| c.min_sf.map(|s| s.0));
    let max_displacement_mm = first.cases.iter().map(|c| c.max_disp.0).fold(0.0, f64::max);
    let mass_g = first.cases[0].solution.mass_g;
    let case_summaries = if cases.len() > 1 {
        cases
            .iter()
            .zip(&first.cases)
            .map(|(given, solved)| CaseSummary {
                name: given.name.clone(),
                max_displacement_mm: solved.max_disp.0,
                min_safety_factor: solved.min_sf.map(|v| v.0),
                raw_min_safety_factor: solved.raw_min_sf.map(|v| v.0),
                mass_g: solved.solution.mass_g,
            })
            .collect()
    } else {
        Vec::new()
    };
    let mut case_solutions: Vec<Solution> = first.cases.into_iter().map(|c| c.solution).collect();
    Ok(SlicedReport {
        representation: "sliced",
        h_xy_mm: h,
        trust: level,
        notes,
        margins,
        load_cases: cases.iter().map(|c| c.name.clone()).collect(),
        case_summaries,
        raw_min_safety_factor,
        min_safety_factor,
        max_displacement_mm,
        mass_g,
        resolutions,
        governed_by,
        solution: Some(case_solutions[0].clone()),
        case_solutions: std::mem::take(&mut case_solutions),
        mesh: Some(first.mesh),
        finer,
        frame: field.header.frame,
    })
}

/// One load case solved on one grid.
struct CaseResult {
    solution: Solution,
    /// The case's force loads summed, in the part frame.
    force: Option<[f64; 3]>,
    /// Every trusted cell's safety factor, the element it starts at, its
    /// slice-frame centroid, and what governs it.
    cell_safety: Vec<(f64, usize, [f64; 3], Option<Governs>)>,
    min_sf: Option<(f64, usize, [f64; 3], Option<Governs>)>,
    raw_min_sf: Option<(f64, usize, [f64; 3])>,
    /// Largest displacement and its node.
    max_disp: (f64, usize),
}

struct Solved {
    mesh: SlicedMesh,
    faces: Vec<BoundaryFace>,
    h: f64,
    to_part: Affine,
    layers: Vec<(u32, f64, f64)>,
    names: Vec<String>,
    cases: Vec<CaseResult>,
    factorisations: usize,
}

/// What decides trust: the target nearest its limit, or the largest
/// deflection when the study has none. Not the lowest safety factor: that is
/// one stress peak, which at a hold's edge or a staircase corner keeps
/// climbing as the cells shrink and never settles.
#[derive(Clone, Copy)]
enum Governing {
    Target(usize),
    Deflection,
    Nothing,
}

/// Peak memory of a direct solve of a grid, MB: its node graph's symbolic
/// factor, times the values a node's 3 × 3 block holds against one, as
/// `study_peak_mb` reads a factor.
fn direct_peak_mb(mesh: &Mesh) -> Result<f64, SimError> {
    let per_node = node_graph_factor_len(mesh)?;
    Ok(study_peak_mb(per_node * DOF_FILL_PER_NODE_FILL))
}

/// A three-dof-a-node factor holds about nine values for each of its node
/// graph's: a 3 × 3 block for each.
const DOF_FILL_PER_NODE_FILL: usize = 9;

/// The grid, in nodes, from which a study's iterative solves smooth on a GPU.
fn gpu_from_nodes(study: &SlicedStudy) -> usize {
    study
        .gpu_from_nodes
        .unwrap_or(crate::multigrid::GPU_FROM_NODES)
}

/// Solve one grid: by p-multigrid when `choice` says so or `auto` finds it
/// large, directly otherwise. An `auto` iterative solve that fails is solved
/// directly when `direct_ok` says the memory allows. Also returns what to say
/// about how it was solved.
fn solve_grid(
    field: &SliceField,
    study: &SlicedStudy,
    cases: &[LoadCase],
    sliced: SlicedMesh,
    frames: (Affine, Affine),
    choice: SolverChoice,
    direct_ok: &dyn Fn() -> bool,
) -> Result<(Solved, Vec<String>), SimError> {
    let (to_part, to_slice) = frames;
    let size = format_mm(sliced.h_xy);
    let iterative = match choice {
        SolverChoice::Direct => false,
        SolverChoice::Iterative => true,
        SolverChoice::Auto => sliced.mesh.nodes.len() >= ITERATIVE_FROM_NODES,
    };
    if !iterative {
        let solved = solve_at(
            field,
            study,
            cases,
            sliced,
            to_part,
            to_slice,
            &mut FaerLdlt::default(),
        )?;
        return Ok((solved, Vec::new()));
    }
    let fallback = (choice == SolverChoice::Auto).then(|| sliced.clone());
    let tried = PMultigridPcg::new(&sliced.mesh).and_then(|mg| {
        let mut mg = mg.with_gpu(study.use_gpu.then(|| gpu_from_nodes(study)));
        solve_at(field, study, cases, sliced, to_part, to_slice, &mut mg).map(|s| (s, mg.notes()))
    });
    match (tried, fallback) {
        (Ok((solved, said)), _) => Ok((
            solved,
            said.into_iter()
                .map(|n| format!("The {size} mm cell size was {n}."))
                .collect(),
        )),
        (Err(err), Some(sliced)) if direct_ok() => {
            let solved = solve_at(
                field,
                study,
                cases,
                sliced,
                to_part,
                to_slice,
                &mut FaerLdlt::default(),
            )?;
            Ok((
                solved,
                vec![format!(
                    "The iterative solve of the {size} mm cell size failed ({}), so it was solved directly.",
                    err.message.trim_end_matches('.')
                )],
            ))
        }
        (Err(err), _) => Err(err),
    }
}

/// The grid of one cell size, meshed.
fn mesh_at(field: &SliceField, h: f64) -> Result<SlicedMesh, SimError> {
    SlicedGrid::rasterize(field, h)?.mesh(PHI_MIN)
}

/// The solver's request for one grid, with the study's holds placed on it,
/// and each case's loads.
fn request_at(
    study: &SlicedStudy,
    cases: &[LoadCase],
    sliced: &SlicedMesh,
    to_part: Affine,
    to_slice: Affine,
) -> Result<(Request, Vec<Vec<Load>>), SimError> {
    let h = sliced.h_xy;
    let mesh = &sliced.mesh;
    let faces = boundary_faces(mesh);
    let surface = Surface {
        faces: &faces,
        to_part,
        h,
    };
    let mut holds = Vec::new();
    for hold in &study.holds {
        let picked: Vec<&BoundaryFace> = match hold {
            SlicedHold::Bed => {
                let lowest = faces
                    .iter()
                    .map(|f| surface.centroid(f)[2])
                    .fold(f64::INFINITY, f64::min);
                let slab = sliced.slabs.first().map_or(h, |s| s[1] - s[0]);
                faces
                    .iter()
                    .filter(|f| {
                        surface.centroid(f)[2] <= lowest + 0.5 * slab && surface.normal(f)[2] < -0.5
                    })
                    .collect()
            }
            SlicedHold::Region { region } => surface.select(region),
        };
        if picked.is_empty() {
            return Err(SimError::new(
                "A hold's region touches no surface of the sliced part.",
            ));
        }
        for face in picked {
            for &node in &face.nodes {
                holds.push(NodeHold {
                    node,
                    hold: Hold::Fixed,
                });
            }
        }
    }
    let mut case_loads = Vec::with_capacity(cases.len());
    for case in cases {
        case_loads.push(loads_of(&case.loads, &surface, to_slice)?);
    }
    let card = &study.card;
    let req = Request {
        mesh: mesh.clone(),
        material: card.material(),
        recipe: crate::recipe::Recipe::solid(),
        // The grid is in the slice frame, where the layers stack along +Z.
        build_axis: [0.0, 0.0, 1.0],
        holds,
        loads: Vec::new(),
        steps: vec![Step {
            factor: 1.0,
            max_iter: 1,
            tol: 1e-10,
        }],
        linear: true,
        gravity: None,
        h_mm: h,
        allow_linear_tets: false,
        analysis: "static".into(),
        temperature_c: None,
        fibre_axis: None,
        solver: "faer-ldlt".into(),
        representation: "sliced".into(),
        cells: sliced.cells.clone(),
        beads: card.beads.clone(),
        post_steps: Vec::new(),
        provisional: card.provisional,
        cancel: None,
        on_progress: None,
    };
    Ok((req, case_loads))
}

fn solve_at(
    field: &SliceField,
    study: &SlicedStudy,
    cases: &[LoadCase],
    sliced: SlicedMesh,
    to_part: Affine,
    to_slice: Affine,
    solver: &mut dyn LinearSolver,
) -> Result<Solved, SimError> {
    let h = sliced.h_xy;
    let (req, case_loads) = request_at(study, cases, &sliced, to_part, to_slice)?;
    let mesh = &sliced.mesh;
    let faces = boundary_faces(mesh);
    let card = &study.card;
    let solved = solve_cases_with(&req, &case_loads, solver)?;
    let allow = card.material().allowables();
    let axis = [0.0, 0.0, 1.0];
    let safety = |stress: [f64; 6], element: usize| {
        let ctx = sliced.cells[element].context(axis);
        match &card.beads {
            Some(b) => BeadMaxStress { beads: b }.safety_governed(&Stress { v: stress }, &ctx),
            None => (MaxStress.safety(&Stress { v: stress }, &allow, &ctx), None),
        }
    };
    let mut results = Vec::with_capacity(cases.len());
    for (case, solution) in cases.iter().zip(solved.solutions) {
        let mut raw_min_sf: Option<(f64, usize, [f64; 3])> = None;
        for sample in &solution.gauss {
            let (sf, _) = safety(sample.stress, sample.element);
            if sf.is_finite() && raw_min_sf.is_none_or(|(best, _, _)| sf < best) {
                raw_min_sf = Some((sf, sample.element, sample.xyz));
            }
        }
        let cell_safety: Vec<(f64, usize, [f64; 3], Option<Governs>)> =
            cell_stresses(&solution, &sliced)
                .into_iter()
                .filter(|cell| !cell.staircase)
                .filter_map(|cell| {
                    let (sf, governs) = safety(cell.stress, cell.element);
                    sf.is_finite()
                        .then_some((sf, cell.element, cell.at, governs))
                })
                .collect();
        let min_sf = cell_safety
            .iter()
            .copied()
            .min_by(|a, b| a.0.total_cmp(&b.0));
        let max_disp = solution
            .displacement
            .iter()
            .enumerate()
            .map(|(i, u)| (norm(*u), i))
            .fold((0.0, 0), |a, b| if b.0 > a.0 { b } else { a });
        let forces: Vec<[f64; 3]> = case
            .loads
            .iter()
            .filter_map(|l| match l {
                SlicedLoad::Force { force, .. } => Some(*force),
                _ => None,
            })
            .collect();
        let force = (!forces.is_empty()).then(|| {
            forces
                .iter()
                .fold([0.0; 3], |a, f| [a[0] + f[0], a[1] + f[1], a[2] + f[2]])
        });
        results.push(CaseResult {
            solution,
            force,
            cell_safety,
            min_sf,
            raw_min_sf,
            max_disp,
        });
    }
    let mut layers: Vec<(u32, f64, f64)> = field
        .header
        .layers
        .iter()
        .map(|l| (l.index, l.z_mm - l.height_mm, l.z_mm))
        .collect();
    layers.sort_by(|a, b| a.1.total_cmp(&b.1));
    Ok(Solved {
        mesh: sliced,
        faces,
        h,
        to_part,
        layers,
        names: cases.iter().map(|c| c.name.clone()).collect(),
        cases: results,
        factorisations: solved.factorisations,
    })
}

/// A case's loads as tractions on the grid's surface, in the slice frame.
fn loads_of(
    loads: &[SlicedLoad],
    surface: &Surface<'_>,
    to_slice: Affine,
) -> Result<Vec<Load>, SimError> {
    let mut out = Vec::new();
    for load in loads {
        let region = match load {
            SlicedLoad::Force { region, .. }
            | SlicedLoad::Pressure { region, .. }
            | SlicedLoad::Torque { region, .. } => region,
        };
        let picked = surface.select(region);
        if picked.is_empty() {
            return Err(SimError::new(
                "A load's region touches no surface of the sliced part.",
            ));
        }
        match load {
            SlicedLoad::Force { force, .. } => {
                let area: f64 = picked.iter().map(|f| f.area).sum();
                let t = to_slice.vector(*force);
                for face in picked {
                    out.push(Load::Traction {
                        nodes: face.nodes.clone(),
                        traction: [t[0] / area, t[1] / area, t[2] / area],
                    });
                }
            }
            SlicedLoad::Pressure { mpa, .. } => {
                for face in picked {
                    let n = face.normal;
                    out.push(Load::Traction {
                        nodes: face.nodes.clone(),
                        traction: [-mpa * n[0], -mpa * n[1], -mpa * n[2]],
                    });
                }
            }
            SlicedLoad::Torque {
                origin,
                axis,
                torque,
                ..
            } => {
                let a = norm(*axis);
                if a <= 0.0 {
                    return Err(SimError::new("A torque's axis has zero length."));
                }
                let axis_part = [axis[0] / a, axis[1] / a, axis[2] / a];
                // The polar moment of the picked area about the axis.
                let arm = |c: [f64; 3]| {
                    let d = sub(c, *origin);
                    let along = dot(d, axis_part);
                    [
                        d[0] - along * axis_part[0],
                        d[1] - along * axis_part[1],
                        d[2] - along * axis_part[2],
                    ]
                };
                let polar: f64 = picked
                    .iter()
                    .map(|f| {
                        let r = arm(surface.centroid(f));
                        f.area * dot(r, r)
                    })
                    .sum();
                if polar <= 0.0 {
                    return Err(SimError::new("A torque's region sits on its axis."));
                }
                for face in picked {
                    let r = arm(surface.centroid(face));
                    let t_part = cross(axis_part, r);
                    let s = torque / polar;
                    let t = to_slice.vector([t_part[0] * s, t_part[1] * s, t_part[2] * s]);
                    out.push(Load::Traction {
                        nodes: face.nodes.clone(),
                        traction: t,
                    });
                }
            }
        }
    }
    Ok(out)
}

/// A target read on one grid: its value and where it is tightest.
struct Reading {
    value: f64,
    hot_spot: Option<HotSpot>,
}

impl Solved {
    fn case_of(&self, c: &Constraint) -> usize {
        c.load_case
            .as_ref()
            .and_then(|name| self.names.iter().position(|n| n == name))
            .unwrap_or(0)
    }

    fn surface(&self) -> Surface<'_> {
        Surface {
            faces: &self.faces,
            to_part: self.to_part,
            h: self.h,
        }
    }

    fn in_region(&self, part_point: [f64; 3], region: &Region) -> bool {
        match region {
            Region::Box { min, max } => {
                (0..3).all(|k| part_point[k] >= min[k] && part_point[k] <= max[k])
            }
            Region::Near { point, radius } => norm(sub(part_point, *point)) <= *radius,
            Region::Faces { triangles } => triangles
                .iter()
                .any(|tri| point_triangle_distance(part_point, tri) <= self.h * 0.75),
        }
    }

    /// The grid nodes a region reads: inside a box or a ball, or on the
    /// surface it picks for model faces.
    fn region_nodes(&self, region: &Region) -> Result<Vec<usize>, SimError> {
        let nodes: Vec<usize> = match region {
            Region::Faces { .. } => {
                let mut picked: Vec<usize> = self
                    .surface()
                    .select(region)
                    .into_iter()
                    .flat_map(|f| f.nodes.iter().copied())
                    .collect();
                picked.sort_unstable();
                picked.dedup();
                picked
            }
            _ => (0..self.mesh.mesh.nodes.len())
                .filter(|&i| self.in_region(self.to_part.point(self.mesh.mesh.nodes[i]), region))
                .collect(),
        };
        if nodes.is_empty() {
            return Err(SimError::new(
                "A target's region holds no node of the sliced part.",
            ));
        }
        Ok(nodes)
    }

    fn displacement_part(&self, case: usize, node: usize) -> [f64; 3] {
        self.to_part
            .vector(self.cases[case].solution.displacement[node])
    }

    fn node_spot(&self, node: usize) -> HotSpot {
        let at = self.mesh.mesh.nodes[node];
        let element = nearest_element(&self.mesh.mesh, node);
        self.hot_spot(element, at, None)
    }

    fn read(&self, c: &Constraint) -> Result<Option<Reading>, SimError> {
        let k = self.case_of(c);
        let case = &self.cases[k];
        Ok(Some(match c.kind {
            ConstraintKind::MinSafetyFactor => {
                let best = match &c.region {
                    None => case.min_sf,
                    Some(region) => case
                        .cell_safety
                        .iter()
                        .copied()
                        .filter(|cell| self.in_region(self.to_part.point(cell.2), region))
                        .min_by(|a, b| a.0.total_cmp(&b.0)),
                };
                let Some((sf, element, at, governs)) = best else {
                    return Ok(None);
                };
                Reading {
                    value: sf,
                    hot_spot: Some(self.hot_spot(element, at, governs)),
                }
            }
            ConstraintKind::MaxDeflectionMm | ConstraintKind::DeflectionBandMm => {
                let (value, node) = match &c.region {
                    None => case.max_disp,
                    Some(region) => self
                        .region_nodes(region)?
                        .into_iter()
                        .map(|n| (norm(case.solution.displacement[n]), n))
                        .fold((0.0, 0), |a, b| if b.0 > a.0 { b } else { a }),
                };
                Reading {
                    value,
                    hot_spot: Some(self.node_spot(node)),
                }
            }
            ConstraintKind::MinStiffnessNPerMm | ConstraintKind::StiffnessBandNPerMm => {
                let region = c
                    .region
                    .as_ref()
                    .expect("checked: a stiffness target has a region");
                let force = case.force.expect("checked: its case has a force");
                let magnitude = norm(force);
                let along = [
                    force[0] / magnitude,
                    force[1] / magnitude,
                    force[2] / magnitude,
                ];
                let nodes = self.region_nodes(region)?;
                let moved = nodes
                    .iter()
                    .map(|&n| dot(self.displacement_part(k, n), along))
                    .sum::<f64>()
                    / nodes.len() as f64;
                Reading {
                    value: if moved > 1e-15 {
                        magnitude / moved
                    } else {
                        f64::INFINITY
                    },
                    hot_spot: None,
                }
            }
            ConstraintKind::RelativeDeflectionMm => {
                let centre = |region: &Region| -> Result<([f64; 3], [f64; 3]), SimError> {
                    let nodes = self.region_nodes(region)?;
                    let n = nodes.len() as f64;
                    let mut at = [0.0; 3];
                    let mut u = [0.0; 3];
                    for &i in &nodes {
                        let p = self.to_part.point(self.mesh.mesh.nodes[i]);
                        let d = self.displacement_part(k, i);
                        for j in 0..3 {
                            at[j] += p[j] / n;
                            u[j] += d[j] / n;
                        }
                    }
                    Ok((at, u))
                };
                let (a, ua) = centre(c.region.as_ref().expect("checked"))?;
                let (b, ub) = centre(c.other.as_ref().expect("checked"))?;
                let before = norm(sub(b, a));
                let after = norm(sub(
                    [b[0] + ub[0], b[1] + ub[1], b[2] + ub[2]],
                    [a[0] + ua[0], a[1] + ua[1], a[2] + ua[2]],
                ));
                Reading {
                    value: (after - before).abs(),
                    hot_spot: None,
                }
            }
            ConstraintKind::MaxMassG | ConstraintKind::MinMassG => Reading {
                value: case.solution.mass_g,
                hot_spot: None,
            },
        }))
    }

    fn governing(&self, study: &SlicedStudy) -> Result<Governing, SimError> {
        if study.constraints.is_empty() {
            return Ok(Governing::Deflection);
        }
        let mut best: Option<(usize, f64)> = None;
        for (i, c) in study.constraints.iter().enumerate() {
            if let Some(reading) = self.read(c)? {
                let m = signed_margin(c, reading.value);
                if best.is_none_or(|(_, b)| m < b) {
                    best = Some((i, m));
                }
            }
        }
        Ok(best.map_or(Governing::Nothing, |(i, _)| Governing::Target(i)))
    }

    fn governing_value(
        &self,
        governing: Governing,
        study: &SlicedStudy,
    ) -> Result<Option<f64>, SimError> {
        Ok(match governing {
            Governing::Target(i) => self.read(&study.constraints[i])?.map(|r| r.value),
            Governing::Deflection => {
                Some(self.cases.iter().map(|c| c.max_disp.0).fold(0.0, f64::max))
            }
            Governing::Nothing => None,
        })
    }

    fn resolution(
        &self,
        governing: Governing,
        study: &SlicedStudy,
    ) -> Result<Resolution, SimError> {
        Ok(Resolution {
            h_xy_mm: self.mesh.h_xy,
            nodes: self.mesh.mesh.nodes.len(),
            factorisations: self.factorisations,
            governing_value: self.governing_value(governing, study)?,
        })
    }

    fn hot_spot(&self, element: usize, slice_point: [f64; 3], governs: Option<Governs>) -> HotSpot {
        let cell = self.mesh.cells[element];
        let z = slice_point[2];
        let layer = self
            .layers
            .iter()
            .find(|(_, bottom, top)| z >= *bottom - 1e-9 && z <= *top + 1e-9)
            .or_else(|| {
                self.layers.iter().min_by(|a, b| {
                    let da = (0.5 * (a.1 + a.2) - z).abs();
                    let db = (0.5 * (b.1 + b.2) - z).abs();
                    da.total_cmp(&db)
                })
            });
        HotSpot {
            at: self.to_part.point(slice_point),
            layer: layer.map(|l| l.0),
            layer_z_mm: layer.map(|l| l.2),
            role: ROLES.get(cell.role as usize).unwrap_or(&"wall").to_string(),
            governs,
        }
    }

    fn margin(&self, c: &Constraint) -> Result<Margin, SimError> {
        let reading = self.read(c)?;
        let value = reading.as_ref().map_or(f64::INFINITY, |r| r.value);
        let margin = reading
            .as_ref()
            .map_or(f64::INFINITY, |r| signed_margin(c, r.value));
        Ok(Margin {
            kind: c.kind,
            limit: if c.kind.is_band() { 0.0 } else { c.value },
            band: c.band,
            load_case: self.names[self.case_of(c)].clone(),
            value,
            margin,
            // The value against its limit. How far to trust the value is
            // the report's trust level, not a reason to call it unmet.
            met: margin >= 0.0,
            note: band_note(c, value),
            hot_spot: reading.and_then(|r| r.hot_spot),
        })
    }
}

/// Signed and relative. A floor: `(value − S) / S`. A ceiling:
/// `(L − value) / L`. A band: the distance to the nearer edge over the
/// half-width, 1 at the centre, 0 at each edge, negative outside.
pub fn signed_margin(c: &Constraint, value: f64) -> f64 {
    if let Some([lo, hi]) = c.band.filter(|_| c.kind.is_band()) {
        return (value - lo).min(hi - value) / (0.5 * (hi - lo));
    }
    if c.kind.is_floor() {
        (value - c.value) / c.value
    } else {
        (c.value - value) / c.value
    }
}

/// The side a band missed, as a sentence. Inside it, nothing.
fn band_note(c: &Constraint, value: f64) -> Option<String> {
    let [lo, hi] = c.band.filter(|_| c.kind.is_band())?;
    let v = format_num(value);
    match c.kind {
        ConstraintKind::DeflectionBandMm if value < lo => Some(format!(
            "Too stiff: it moves {v} mm, and the band starts at {} mm.",
            format_num(lo)
        )),
        ConstraintKind::DeflectionBandMm if value > hi => Some(format!(
            "Too flexible: it moves {v} mm, and the band ends at {} mm.",
            format_num(hi)
        )),
        ConstraintKind::StiffnessBandNPerMm if value < lo => Some(format!(
            "Too flexible: it takes {v} N/mm, and the band starts at {} N/mm.",
            format_num(lo)
        )),
        ConstraintKind::StiffnessBandNPerMm if value > hi => Some(format!(
            "Too stiff: it takes {v} N/mm, and the band ends at {} N/mm.",
            format_num(hi)
        )),
        _ => None,
    }
}

fn nearest_element(mesh: &Mesh, node: usize) -> usize {
    mesh.elements
        .iter()
        .position(|e| e.nodes.contains(&node))
        .unwrap_or(0)
}

fn format_mm(mm: f64) -> String {
    let text = format!("{mm:.2}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Three significant figures, no trailing zeros.
fn format_num(value: f64) -> String {
    if !value.is_finite() || value == 0.0 {
        return format!("{value}");
    }
    let digits = (2 - value.abs().log10().floor() as i32).max(0) as usize;
    let text = format!("{value:.digits$}");
    if text.contains('.') {
        text.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        text
    }
}
