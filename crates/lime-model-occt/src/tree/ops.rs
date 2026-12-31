//! The edit vocabulary: the `Op` enum and the small types its fields are made of (primitives, edge and face picks, profile loops, affine placements).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::ffi::CStr;

use super::{transition, NodeId};
use super::partition::{PartitionCut, PartitionNumbers, PartitionTarget};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BooleanOp {
    Fuse,
    Cut,
    Common,
}

impl BooleanOp {
    pub(super) fn name(self) -> &'static CStr {
        match self {
            BooleanOp::Fuse => c"fuse",
            BooleanOp::Cut => c"cut",
            BooleanOp::Common => c"common",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Primitive {
    #[default]
    Box,
    Cylinder,
    Sphere,
    Cone,
    Torus,
    Wedge,
    Polygon,
    Tube,
    Ellipsoid,
    /// A spur gear with true involute flanks (`gear.rs`), built in Rust from loops: never handed to `spec_of`.
    Gear,
    /// A part (`part.rs`): a fastener or a fitting. Built in Rust, never handed to `spec_of`.
    Part,
}

/// A gear's bore: a round hole, a hexagon (`bore` across its flats), or a D (`bore` across, `boreFlat` from the flat).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BoreShape {
    Round,
    Hex,
    D,
}

impl Primitive {
    pub(super) fn name(self) -> &'static CStr {
        match self {
            Primitive::Box => c"box",
            Primitive::Cylinder => c"cylinder",
            Primitive::Sphere => c"sphere",
            Primitive::Cone => c"cone",
            Primitive::Torus => c"torus",
            Primitive::Wedge => c"wedge",
            Primitive::Polygon => c"polygon",
            Primitive::Tube => c"tube",
            Primitive::Ellipsoid => c"ellipsoid",
            Primitive::Gear => c"gear",
            Primitive::Part => c"part",
        }
    }
}

/// A primitive solid: a boolean's tool, or a tree's root. Lengths are millimetres, turns degrees
/// about the primitive's centre by X, then Y, then Z. Each kind reads its own fields
/// (`docs/step-modeler.md`); the newer ones are written only when sent, so a box, cylinder, or
/// sphere stores exactly as it did before they existed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Solid {
    pub primitive: Primitive,
    pub origin: [f64; 3],
    #[serde(default)]
    pub size: [f64; 3],
    #[serde(default)]
    pub radius: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default)]
    pub turn: [f64; 3],
    /// A cone's top. 0 is a point.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_radius: Option<f64>,
    /// A torus's tube, about its ring at `radius`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tube_radius: Option<f64>,
    /// A tube's hole. `radius` is its outside.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inner_radius: Option<f64>,
    /// A wedge's top face, along X from `origin`. `size` is its base.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_x: Option<f64>,
    /// A polygon prism's side count, 3 to 64.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sides: Option<f64>,
    /// A polygon prism's width, across corners, or across flats with `flats`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub across: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flats: Option<bool>,
    /// A box's four edges along its own Z, rounded to this radius in the one solid, as a rounded pocket or boss cuts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corner_radius: Option<f64>,
    // --- A gear (docs/plan-native-recipes.md milestone 8). `height` is its thickness; `origin` its base centre. Each is
    // written only on a gear, so every other primitive stores as it did.
    /// 6 to 200, a whole number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub teeth: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub module: Option<f64>,
    /// 20 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure_deg: Option<f64>,
    /// mm off each tooth's thickness at the pitch circle; 0.1 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backlash: Option<f64>,
    /// Times the module; 0 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_shift: Option<f64>,
    /// Tooth 0's centre, degrees from the gear's own +X about its axis; 0 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase_deg: Option<f64>,
    /// The bore's size, mm: a gear's round or D bore diameter, or a hexagon's width across its flats (none or 0 for no bore).
    /// On a part, a spacer's hole, a collar's bore, or a plate or L-bracket's free hole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bore: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bore_shape: Option<BoreShape>,
    /// A D bore's width from its flat to the far side, mm; 0.9 of the bore when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bore_flat: Option<f64>,
    /// A hub on the gear's top face (its own +Z): both, or neither.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_diameter: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_height: Option<f64>,
    /// An internal gear, a ring with its teeth pointing in (docs/plan-gear-kinds.md, stage 2). Written only when true.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub internal: Option<bool>,
    /// A ring's outside diameter, mm; at least two modules outside its root circle. Only on a ring.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rim: Option<f64>,
    /// A straight rack (docs/plan-gear-kinds.md, stage 3): its teeth along its own +X, pointing +Y, the pitch line on
    /// Y = 0 through the origin, tooth 0 centred on it. Written only when true.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rack: Option<bool>,
    /// A rack's bar under its roots, mm; 1.5 modules when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub back: Option<f64>,
    // --- A part (docs/plan-mech-parts.md). `height` 0 is a fastener's table row, or a fitting's default length.
    /// nut, socket, hex, washer, spacer, shaft, collar, heat-set, plate, bracket, gt2, or v. Not `kind`: a boolean op is already tagged `kind`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part_kind: Option<String>,
    /// M3, M4, M5, M6, M8, M10, M12, M16, M20, M24. M6 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nominal: Option<String>,
    /// Millimetres added to a nut's tap drill or a washer's hole. 0 to 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowance: Option<f64>,
    /// Length under the head, mm. 0 is a head with no shank. A socket defaults to 25, a hex screw to 20.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub length: Option<f64>,
    /// Socket head diameter, mm. 0 or absent is the ISO 4762 row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_diameter: Option<f64>,
    /// Socket head height, mm. 0 or absent is the row. `height` is the same override.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_height: Option<f64>,
    /// Socket depth, mm. 0 or absent is the row's t min.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub socket_depth: Option<f64>,
    /// "tap" or "thread". A modelled thread is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bore_kind: Option<String>,
    /// Spacer or collar outside diameter, shaft nominal diameter, or heat-set boss diameter, mm.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diameter: Option<f64>,
    /// Spacer: hollow when absent or true. False is a solid cylinder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hollow: Option<bool>,
    /// Shaft fit: running, sliding, or press. Sliding when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<String>,
    /// Heat-set article. `RX-M3x5,7` when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub article: Option<String>,
    /// Heat-set taper: how much the top diameter is under the base, mm. 0 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taper: Option<f64>,
    /// Collar set-screw diameter, mm. 3 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_screw: Option<f64>,
    /// Plate or L-bracket: M3–M24, or "free". M4 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hole_for: Option<String>,
    /// Plate hole count, or holes per leg of an L-bracket.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holes: Option<f64>,
    /// Plate pitch-circle diameter, mm. 0 or absent lays the holes on the inset rectangle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pitch_circle: Option<f64>,
    /// V-belt pulley section: SPZ, SPA, SPB, or SPC. SPZ when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    /// V-belt pulley groove count, 1 to 6. 1 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grooves: Option<f64>,
    // --- A compression spring (docs/plan-spring.md). `diameter` is the mean coil diameter.
    /// Wire diameter, mm. 1 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wire: Option<f64>,
    /// Total coil count. 6 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coils: Option<f64>,
    /// End type: open, closed, or closed-ground. closed-ground when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends: Option<String>,
    /// Winding hand: right or left. right when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hand: Option<String>,
    /// Unloaded length, mm. Derived from pitch D/3 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free_length: Option<f64>,
    /// Solid's length, mm. Absent or "free" uses freeLength.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "de_print_length")]
    pub print_length: Option<f64>,
    /// Optional typed spring rate, N/mm. Absent reports the spring-steel rate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    // --- A rolling bearing (docs/plan-bearings.md §13 B10). `nominal` is the size name (e.g. "608") or "custom";
    // `bore`, `diameter` (outer), and `height` (width override) reuse existing fields.
    /// Rolling element kind: "ball" (default), "roller", or "needle".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rolling: Option<String>,
    /// Roller bearing form: "nu" (default), "nj", "nup", or "n" (§13 B11). Refused for a ball bearing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub form: Option<String>,
    /// Roller length, mm. Table default when absent. Refused for a ball bearing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_length: Option<f64>,
    /// Bearing variant: "reference" (default) or "print".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    /// Bearing shields: "none" (default) or "both".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shields: Option<String>,
    /// Whether the bearing includes a retainer cage. True when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cage: Option<bool>,
    /// Number of rolling elements. Table default when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_count: Option<f64>,
    /// Rolling element diameter, mm. Table default when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_diameter: Option<f64>,
    /// Print-in-place radial clearance per side, mm (print variant only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clearance: Option<f64>,
    /// Rolling element / cage orbit phase in degrees (default 0; used by frame exports).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<f64>,
    /// Bearing seat housing cut fit: "running", "sliding", or "press" (docs/plan-bearings.md §5 B8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seat: Option<String>,
    /// Rejected legacy field name (R0): never serialized; fails deserialization with the R0 sentence.
    #[serde(default, skip_serializing, rename = "balls", deserialize_with = "reject_old_balls")]
    pub _old_element_count: (),
    /// Rejected legacy field name (R0): never serialized; fails deserialization with the R0 sentence.
    #[serde(default, skip_serializing, rename = "ballDiameter", deserialize_with = "reject_old_ball_diameter")]
    pub _old_element_diameter: (),
}

fn reject_old_balls<'de, D>(deserializer: D) -> Result<(), D::Error>
where
    D: serde::Deserializer<'de>,
{
    let _ = Value::deserialize(deserializer)?;
    Err(serde::de::Error::custom("balls is now elementCount."))
}

fn reject_old_ball_diameter<'de, D>(deserializer: D) -> Result<(), D::Error>
where
    D: serde::Deserializer<'de>,
{
    let _ = Value::deserialize(deserializer)?;
    Err(serde::de::Error::custom("ballDiameter is now elementDiameter."))
}

/// Accepts null, "free" (meaning use freeLength -> None), or a number in mm.
fn de_print_length<'de, D>(deserializer: D) -> Result<Option<f64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val: Option<Value> = Option::deserialize(deserializer)?;
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.trim() == "free" || s.trim().is_empty() => Ok(None),
        Some(Value::Number(n)) => n
            .as_f64()
            .map(Some)
            .ok_or_else(|| serde::de::Error::custom("printLength must be 'free' or a number in mm")),
        Some(_) => Err(serde::de::Error::custom("printLength must be 'free' or a number in mm")),
    }
}

impl Solid {
    /// The numbers `spec_of` in tree.cpp reads, in its order.
    pub(super) fn numbers(&self) -> [f64; 19] {
        let [x, y, z] = self.origin;
        let [dx, dy, dz] = self.size;
        let [rx, ry, rz] = self.turn;
        let or_zero = |value: Option<f64>| value.unwrap_or(0.0);
        [
            x,
            y,
            z,
            dx,
            dy,
            dz,
            self.radius,
            self.height,
            rx,
            ry,
            rz,
            or_zero(self.top_radius),
            or_zero(self.tube_radius),
            or_zero(self.inner_radius),
            or_zero(self.top_x),
            or_zero(self.sides),
            or_zero(self.across),
            if self.flats == Some(true) { 1.0 } else { 0.0 },
            or_zero(self.corner_radius),
        ]
    }
}

/// An edge as the kernel numbered it, with where it is and how long it is.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeRef {
    pub index: i32,
    pub mid: [f64; 3],
    pub length_mm: f64,
    /// What the edge is, apart from where: written for a fresh pick, so a rebuild that moved or resized the part still
    /// finds the same edge when its midpoint and length no longer agree. An edge stored before it has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sig: Option<EdgeSig>,
}

/// An edge's curve and direction, and the faces either side of it: each one's surface and outward normal at the
/// edge's middle, in a fixed order. Edges with the same one on a part are told apart by where they are.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeSig {
    /// 0 a line, 1 a circle, 2 another curve.
    pub curve: u8,
    /// A line's direction or a circle's axis, its first non-zero part positive.
    pub dir: [f64; 3],
    /// Each face's surface: 0 plane, 1 cylinder, 2 cone, 3 sphere, 4 torus, 5 other, 9 no face.
    pub kinds: [u8; 2],
    pub normals: [[f64; 3]; 2],
}

/// Directions agree within half a degree.
const SIG_COS: f64 = 0.999_961_923;

/// A curve or a surface within this many millimetres of a line or a plane is one, to a print transition and its finder.
pub(super) const FLAT_MM: f64 = 1e-4;

/// Edges that turn this many degrees or less at a vertex run on as one tangent chain (plan section 4).
pub(super) const CHAIN_DEG: f64 = 5.0;

impl EdgeSig {
    pub(super) fn matches(&self, other: &EdgeSig) -> bool {
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let same = |a: [f64; 3], b: [f64; 3]| {
            let zero = |v: [f64; 3]| dot(v, v) < 1e-12;
            (zero(a) && zero(b)) || dot(a, b) >= SIG_COS
        };
        self.curve == other.curve
            && self.kinds == other.kinds
            && dot(self.dir, other.dir).abs() >= SIG_COS
            && same(self.normals[0], other.normals[0])
            && same(self.normals[1], other.normals[1])
    }
}

/// Which of a step's edges a pick takes. Every one is sharp: an edge already smooth, or a seam, cannot be blended.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeFilter {
    #[default]
    All,
    Convex,
    Concave,
}

/// The edges an earlier step made or changed, still on the solid blended, worked out at every build from that step's
/// solid and the one it was built from, so a replay after an edit above finds them again.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeStep {
    pub from_node: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<EdgeFilter>,
}

/// A fresh pick is an index into the parent's reply. A stored op carries the full reference, or the step it takes
/// edges from as it was sent.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum EdgePick {
    Ref(EdgeRef),
    Step(EdgeStep),
    Index(i32),
}

/// A face as the kernel numbered it, with its centre of area and its area, so a rebuild can find it again.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceRef {
    pub index: i32,
    pub mid: [f64; 3],
    pub area_mm2: f64,
}

/// A fresh pick is an index into the parent's reply. A stored op carries the full reference.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum FacePick {
    Ref(FaceRef),
    Index(i32),
}

/// One face of a `moveFaces`, moved `distance` along the solid's outward normal.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceMove {
    pub face: FacePick,
    pub distance: f64,
}

/// The plane a draft leaves fixed: a face of the solid, or an origin and a normal.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Neutral {
    Face(FacePick),
    Plane { origin: [f64; 3], normal: [f64; 3] },
}

fn pull_z() -> [f64; 3] {
    [0.0, 0.0, 1.0]
}

fn pull_is_z(pull: &[f64; 3]) -> bool {
    pull[0].abs() < 1e-12 && pull[1].abs() < 1e-12 && (pull[2] - 1.0).abs() < 1e-12
}

fn draft_unset(value: &f64) -> bool {
    *value == 0.0
}

/// `q = m·p + t`, `m` row by row: the client's `Affine`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Affine {
    pub m: [f64; 9],
    pub t: [f64; 3],
}

/// A turn is rigid within this much: columns of length 1 and square to each other.
const RIGID_TOLERANCE: f64 = 1e-6;

impl Affine {
    /// The twelve numbers `lime_tree_join` reads, when this is a turn and a move with no scale, shear, or mirror.
    pub(super) fn rigid(&self) -> Result<[f64; 12], String> {
        let m = self.m;
        let col = |c: usize| [m[c], m[c + 3], m[c + 6]];
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let [x, y, z] = [col(0), col(1), col(2)];
        let unit = [x, y, z]
            .iter()
            .all(|c| (dot(*c, *c) - 1.0).abs() <= RIGID_TOLERANCE);
        let square = [(x, y), (y, z), (x, z)]
            .iter()
            .all(|(a, b)| dot(*a, *b).abs() <= RIGID_TOLERANCE);
        let det = dot(
            x,
            [
                y[1] * z[2] - y[2] * z[1],
                y[2] * z[0] - y[0] * z[2],
                y[0] * z[1] - y[1] * z[0],
            ],
        );
        let finite = m.iter().chain(&self.t).all(|value| value.is_finite());
        if !(finite && unit && square && det > 0.0) {
            return Err(
                "The tool's placement must be a turn and a move only, with no scale, shear, or mirror"
                    .into(),
            );
        }
        let t = self.t;
        Ok([
            m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], t[0], t[1], t[2],
        ])
    }

    /// --- Assemblies M9. The twelve numbers `lime_tree_write_step_many` reads: a turn and a move, times at most one
    /// uniform scale (a plate object's pose in model space), with no shear or mirror.
    pub(super) fn placement(&self) -> Result<[f64; 12], String> {
        let scale = (self.m[0] * self.m[0] + self.m[3] * self.m[3] + self.m[6] * self.m[6]).sqrt();
        if !(scale.is_finite() && scale > 1e-9) {
            return Err("A part's pose must be a turn and a move, with no shear or mirror".into());
        }
        let turn = Affine {
            m: self.m.map(|value| value / scale),
            t: self.t,
        };
        turn.rigid().map_err(|_| {
            "A part's pose must be a turn and a move, with no shear or mirror".to_string()
        })?;
        let m = self.m;
        let t = self.t;
        Ok([
            m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], t[0], t[1], t[2],
        ])
    }
}

/// The solid a join takes from another tree: that tree's key and the step it held at Apply. `object` and
/// `name` are the client's (the plate object and its name then), stored and echoed as they came.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRef {
    pub key: String,
    pub node: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

// --- K1 profile v2 (loops, arcs, holes). Other packages add their own ops beside these types. ---

/// One edge of a loop, from the previous end (the loop's `start`, for the first) to `to`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ProfileSegment {
    Line { to: [f64; 2] },
    Arc { through: [f64; 2], to: [f64; 2] },
    Spline { through: Vec<[f64; 2]>, to: [f64; 2] },
    /// --- Organic surfaces S2: exact rational B-spline segment (interior `poles` between previous end and `to`).
    Nurbs {
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        poles: Vec<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        weights: Vec<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        degree: Option<u8>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        knots: Vec<f64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mults: Vec<u32>,
        to: [f64; 2],
    },
}

/// --- Organic surfaces S2: one segment of a 3D mixed curve (`Curve3D::Segments`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Curve3DSegment {
    Line { to: [f64; 3] },
    Arc { through: [f64; 3], to: [f64; 3] },
    Spline { through: Vec<[f64; 3]>, to: [f64; 3] },
    Nurbs {
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        poles: Vec<[f64; 3]>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        weights: Vec<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        degree: Option<u8>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        knots: Vec<f64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mults: Vec<u32>,
        to: [f64; 3],
    },
}

/// --- Organic surfaces S2: exact 3D curve (used for `Sweep` spines & auxiliary spines, and later rails/patches).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Curve3D {
    Polyline {
        points: Vec<[f64; 3]>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        closed: bool,
    },
    /// Written `through`, as the app, the MCP schema and saved projects write it, so the op the kernel echoes back is the
    /// one the app reads. `points` is the older Rust spelling and still reads.
    Spline {
        #[serde(rename = "through", alias = "points")]
        points: Vec<[f64; 3]>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        closed: bool,
    },
    Nurbs {
        poles: Vec<[f64; 3]>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        weights: Vec<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        degree: Option<u8>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        knots: Vec<f64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mults: Vec<u32>,
        /// Written `closed`, as every caller writes it; `periodic` is the older Rust spelling and still reads.
        #[serde(default, rename = "closed", alias = "periodic", skip_serializing_if = "std::ops::Not::not")]
        periodic: bool,
    },
    Segments {
        start: [f64; 3],
        segments: Vec<Curve3DSegment>,
    },
    Edges {
        edges: Vec<EdgePick>,
    },
}

/// How a pipe-shell sweep closes one end. Absent on the op is flat.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SweepCap {
    Flat,
    Round,
    Point,
}

/// Corner handling when a sweep spine has a C0 sharp bend.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SweepTransition {
    #[default]
    Round,
    Right,
    Transformed,
}

/// Cross-section orientation along a sweep spine.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SweepMode {
    #[default]
    CorrectedFrenet,
    Frenet,
    FixedBinormal { dir: [f64; 3] },
    /// The app, the MCP schema and saved projects send an auxiliary spine this way. The sweep's own `auxSpine` field is
    /// the older Rust spelling of the same thing; a sweep takes one or the other.
    AuxSpine {
        spine: Box<Curve3D>,
        /// Match the two spines by arc length (default), not by parameter.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        curvilinear: Option<bool>,
        /// Keep the section touching the auxiliary spine (default false). Kept as sent, so the echo is what came in.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        keep_contact: Option<bool>,
    },
    /// The wall goes through the sections as a loft's does, and round or point ends are built on it. A tube along points
    /// is one: its sections stand close together on its path, so nothing is left to the frame along the spine.
    Through,
}

/// --- Organic surfaces S3 (U5): Fillet cross-section profile continuity.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FilletContinuity {
    G1,
    G2,
    Conic,
}

/// --- Organic surfaces S3: Start/end boundary condition for controlled Lofts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LoftBoundary {
    Free,
    Normal {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tension: Option<f64>,
    },
    Tangent {
        dir: [f64; 3],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tension: Option<f64>,
    },
    Curvature {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dir: Option<[f64; 3]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tension: Option<f64>,
    },
}

/// A closed loop on a profile's plane. A loop inside no other is an outline, and one inside an outline is its hole.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileLoop {
    pub start: [f64; 2],
    pub segments: Vec<ProfileSegment>,
}

/// One edit. Lengths are millimetres, turns degrees about X, then Y, then Z.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Op {
    Boolean {
        op: BooleanOp,
        /// What this adds may stand apart from the part, a body of its own in the same solid, as a second leg does.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        separate: bool,
        #[serde(flatten)]
        tool: Solid,
        /// Faces and edges that now lie on one surface or curve are merged after the boolean, so a pad flush with a rim
        /// leaves one top face. Absent on a step saved before it, which rebuilds with its faces as they were.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        merge: bool,
    },
    Hole {
        origin: [f64; 3],
        /// Into the material. Zero drills toward −Z.
        #[serde(default)]
        axis: [f64; 3],
        radius: f64,
        /// With `through`, kept for the panel but not cut.
        depth: f64,
        /// Cut to wherever the part ends along the axis, worked out from the solid it is cut from, so a
        /// replay after an earlier edit still goes all the way through.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        through: bool,
        /// A wider, shallow bore at the entry. Both are sent, or neither; one alone is refused as a size of 0.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        counterbore_radius: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        counterbore_depth: Option<f64>,
    },
    /// The node keeps the negative side. The positive side is answered once, in the apply reply,
    /// and with `otherKey` it becomes the root of its own tree. Replaying the split never touches that tree.
    Split {
        origin: [f64; 3],
        normal: [f64; 3],
    },
    Fillet {
        edges: Vec<EdgePick>,
        size: f64,
        /// S3 (U5): "g1" (Circular, default), "g2" (Smooth curvature-continuous), or "conic".
        #[serde(default, skip_serializing_if = "Option::is_none")]
        continuity: Option<FilletContinuity>,
        /// S3 (U5): Conic rho in (0.05, 0.95); default 0.5.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rho: Option<f64>,
        /// S3 (U5): Optional variable-radius `[u, radiusMm]` stations along edge parameter `u` in `[0, 1]`.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        variable: Vec<[f64; 2]>,
    },
    /// Equal distances by default. With `size2`, `size` runs along each edge's upper face (the one whose outward
    /// normal points more up; on a level tie, more along +X, then +Y) and `size2` along the other. With `angleDeg`,
    /// `size` runs along that face and the bevel leaves it at that angle. `flip` swaps the faces.
    Chamfer {
        edges: Vec<EdgePick>,
        size: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size2: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        angle_deg: Option<f64>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        flip: bool,
    },
    Scale {
        factor: f64,
    },
    /// Set origin (docs/plan-kicad-parts.md D7): the solid moves and turns inside its own frame. `point` becomes the new
    /// 0, 0, 0, then the solid turns by `turn` (degrees about X, then Y, then Z, about that new origin). The shape does
    /// not change, so its volume, its faces and their numbers stay.
    SetOrigin {
        point: [f64; 3],
        #[serde(default)]
        turn: [f64; 3],
    },
    /// Faces and edges on one surface or curve, left apart by earlier steps, become one, so a fillet or chamfer can
    /// cross the old seam. Nothing is added or removed.
    Unify,
    /// Another tree's solid at `tool.node`, moved into this solid's frame by `relative`, which was
    /// worked out once at Apply, so moving either part later never moves a cut already made.
    Join {
        op: BooleanOp,
        /// What this adds may stand apart from the part, a body of its own in the same solid, as a second leg does.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        separate: bool,
        tool: ToolRef,
        relative: Affine,
        #[serde(default)]
        keep_tool: bool,
    },
    /// A new solid's primitive built again from other numbers, in place of the solid above it. An edited
    /// primitive root forks this way, right under the root, so node 0, which other steps and trees name, never changes.
    Root {
        #[serde(flatten)]
        solid: Solid,
    },
    /// A closed outline of `[u, v]` points on the plane at `origin`, turned by `turn` as a workplane is, pushed
    /// `depth` along W (−W when negative), or centred on the plane with `symmetric`, and combined by `op`.
    Extrude {
        op: BooleanOp,
        /// What this adds may stand apart from the part, a body of its own in the same solid, as a second leg does.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        separate: bool,
        origin: [f64; 3],
        #[serde(default)]
        turn: [f64; 3],
        /// Absent when `loops` is set, so a loops-only op does not store an empty profile.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        profile: Vec<[f64; 2]>,
        depth: f64,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        symmetric: bool,
        /// Splines through the points, sharp at `corners`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        smooth: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        corners: Vec<u32>,
        // --- K3. Each one is absent on a plain extrude, so an older request stores and compares as it did. ---
        /// The other side of the plane, above 0. The prism runs from −`depth2` to `depth` when `depth` is positive.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        depth2: Option<f64>,
        /// Draft angle in degrees. Positive makes the section smaller as W increases.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        draft_deg: Option<f64>,
        /// Stop at this face of the solid the extrude is built on, instead of at `depth`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        up_to: Option<FacePick>,
        /// K1: closed loops in place of `profile`. Empty, and omitted, for a point profile.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        loops: Vec<ProfileLoop>,
        // --- I20 cells (docs/plan-recipe-ingredients.md). Each is absent on any other extrude. With any of them, each
        // outline of `loops` is one cell: clipped to `clip` (loops on the same plane), left out under `minArea` mm²,
        // its corners rounded to `cornerRadius`, and every cell meets the part in one boolean. ---
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        clip: Vec<ProfileLoop>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        corner_radius: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min_area: Option<f64>,
    },
    /// The same outline turned `angleDeg` (360 when absent) about the in-plane axis through `axisOrigin` ([0, 0]
    /// when absent) along `axisDir` (V, [0, 1], when absent), and combined by `op`.
    Revolve {
        op: BooleanOp,
        /// What this adds may stand apart from the part, a body of its own in the same solid, as a second leg does.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        separate: bool,
        origin: [f64; 3],
        #[serde(default)]
        turn: [f64; 3],
        /// Absent when `loops` is set, so a loops-only op does not store an empty profile.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        profile: Vec<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        axis_origin: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        axis_dir: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        angle_deg: Option<f64>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        smooth: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        corners: Vec<u32>,
        /// K1: closed loops in place of `profile`. Empty, and omitted, for a point profile.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        loops: Vec<ProfileLoop>,
    },
    /// A solid through `sections` in order, smooth or `ruled`, combined by `op`.
    Loft {
        op: BooleanOp,
        /// What this adds may stand apart from the part, a body of its own in the same solid, as a second leg does.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        separate: bool,
        sections: Vec<LoftSection>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        ruled: bool,
        /// S3: Optional 3D guide rails shaping the loft between sections.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        guides: Vec<Curve3D>,
        /// S3: Start boundary continuity.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start_condition: Option<LoftBoundary>,
        /// S3: End boundary continuity.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end_condition: Option<LoftBoundary>,
        /// S3: Close the loft periodically back to the first section (>= 3 sections).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        closed: bool,
        /// S3: Enable OCCT smoothing + C2 optimization.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        smoothing: bool,
        /// S3: Optional max U degree cap (2..10) for knot hygiene.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_degree: Option<u8>,
    },
    /// --- Organic surfaces S2: real kernel sweep (`BRepOffsetAPI_MakePipeShell`) of `sections` along exact 3D `spine`.
    Sweep {
        op: BooleanOp,
        /// What this adds may stand apart from the part, a body of its own in the same solid, as a second leg does.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        separate: bool,
        sections: Vec<LoftSection>,
        spine: Curve3D,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<SweepMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        transition: Option<SweepTransition>,
        /// Optional `[t, scale]` stations along the spine (0..1), interpolated smoothly via `Law_Interpol`.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        scale: Vec<[f64; 2]>,
        /// Optional smooth twist along the spine, in degrees.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        twist_deg: Option<f64>,
        /// Optional auxiliary guide spine overriding section orientation.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        aux_spine: Option<Box<Curve3D>>,
        /// Round dome or point tip on the spine's start. Absent is a flat end.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cap_start: Option<SweepCap>,
        /// Round dome or point tip on the spine's end. Absent is a flat end.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cap_end: Option<SweepCap>,
        /// How far the dome or tip reaches, in millimetres. Absent uses the round cap's depth.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cap_length: Option<f64>,
    },
    /// The solid hollowed inward to walls `thickness` thick, with `openFaces` removed. None open leaves a closed void.
    Shell {
        thickness: f64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        open_faces: Vec<FacePick>,
    },
    // --- A1 group (docs/plan-gui-mcp-parity.md D2). Keep this variant, and the match arms marked
    // the same way, in one block so other kernel ops can rebase beside it. ---
    /// One history node for a composite edit. Each step is built on the shape the one before left.
    /// `source` is the composite as typed, kept so an edit can reopen it, and never built.
    Group {
        /// The history row's name, e.g. "Pocket 10 × 10, 2 bars".
        label: String,
        /// The composite as typed, read back for an edit. Rib networks also carry their replay topology version.
        #[serde(default, skip_serializing_if = "Value::is_null")]
        source: Value,
        steps: Vec<Op>,
        /// I19: every step is a tool of this one boolean, built alone, and all of them meet the solid at once. A step
        /// whose tool does not build is left out. Absent on a group built step by step.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        combine: Option<BooleanOp>,
    },
    // --- K4: faceExtrude, moveFaces. Keep this block together. ---
    /// The face pushed along its outward normal: fused when `distance` is positive, cut when negative.
    /// `draftDeg` of 0 and no `upTo` build a prism. A draft or a stop-face uses a feature prism.
    FaceExtrude {
        face: FacePick,
        distance: f64,
        #[serde(default, skip_serializing_if = "draft_unset")]
        draft_deg: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        up_to: Option<FacePick>,
    },
    /// Faces offset along their outward normals. Neighbours extend or trim; the other faces stay put. With `settle` they go
    /// as far as works where they cannot go all the way, each the same share of its distance; stored where they went.
    MoveFaces {
        faces: Vec<FaceMove>,
        #[serde(default, skip_serializing_if = "is_false")]
        settle: bool,
    },
    /// DE4 (docs/plan-direct-edit.md). Faces taken off, the ones around them closing the gap. Where that cannot be with
    /// these alone, the rounds they were made with go too, else the whole hole, pocket or boss they are part of; the op is
    /// then stored with every face that went.
    DeleteFaces { faces: Vec<FacePick> },
    /// DE3 (docs/plan-direct-edit.md). The flat face turned by `deg` about the line through `point` along `axis`, which
    /// lies in it; the neighbours follow. The side a quarter turn on from `axis`, seen from outside, comes out for a
    /// positive angle. `settle` as for `MoveEdges`.
    TurnFace {
        face: FacePick,
        point: [f64; 3],
        axis: [f64; 3],
        deg: f64,
        #[serde(default, skip_serializing_if = "is_false")]
        settle: bool,
    },
    /// DE3. The hole, pocket or boss `face` is part of, moved by `offset` over the faces it stands on. Only the part of the
    /// offset along those counts. `what` is its name, filled in by the kernel. `settle` as for `MoveEdges`.
    MoveFeature {
        face: FacePick,
        offset: [f64; 3],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        what: Option<String>,
        #[serde(default, skip_serializing_if = "is_false")]
        settle: bool,
    },
    /// DE2a (docs/plan-direct-edit.md). Edges moved by `offset`, each parallel to itself: the flat faces beside one turn
    /// about their far sides, and a round rim's wall becomes a cone. Only the part of `offset` across the edge counts; for
    /// a rim it is read at the edge's middle. With `stay` (DE2d) the end of the one edge nearest to that point stays and only
    /// the other goes by `offset`, so the edge tilts and each face turns about its side at the end that stays. `settle` takes the nearest place that works, and the op is then stored with
    /// that offset and without `settle`, so a rebuild gives the same solid.
    MoveEdges {
        edges: Vec<EdgePick>,
        offset: [f64; 3],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stay: Option<[f64; 3]>,
        #[serde(default, skip_serializing_if = "is_false")]
        settle: bool,
    },
    /// The faces tilted by `angle_deg`. Positive opens them toward `pull`, so a box drafted about its bottom
    /// shrinks at the top. `pull` defaults to +Z. Absent `neutral` is the plane through the lowest point of the
    /// picked faces along `pull`, with that pull as its normal.
    Draft {
        faces: Vec<FacePick>,
        angle_deg: f64,
        #[serde(default = "pull_z", skip_serializing_if = "pull_is_z")]
        pull: [f64; 3],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        neutral: Option<Neutral>,
    },
    // --- Split to print (docs/plan-split-connectors.md, D1). Keep this variant, and the arms marked the same way, in
    // one block. ---
    /// The solid cut along every plane at once. The node keeps the first piece in partition order; the others are
    /// answered once, in the apply reply, and with `pieceKeys` each becomes the root of its own tree. `target`,
    /// `orient`, `arrange`, `labels`, `bedMarginMm` and `maxPieces` are stored as sent; only `maxPieces` is read here.
    /// `numbers` is the part numbers' strokes the client builds from `labels` for every request, and is never echoed.
    /// `up` is the print's up in the solid's frame at Apply, which a teardrop's roof and the pins follow.
    Partition {
        cuts: Vec<PartitionCut>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        up: Option<[f64; 3]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<PartitionTarget>,
        #[serde(default, skip_serializing_if = "Value::is_null")]
        orient: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        arrange: Option<bool>,
        #[serde(default, skip_serializing_if = "Value::is_null")]
        labels: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bed_margin_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_pieces: Option<f64>,
        #[serde(default, skip_serializing)]
        numbers: Option<PartitionNumbers>,
    },
    // --- Print transitions (docs/plan-belt-transitions.md, step 2). Keep this variant, and the arms marked the same
    // way, in one block. ---
    /// A flat wedge in the concave corner of each straight edge between two flat faces, whose new face makes `angleDeg`
    /// with the layers. `build` is the side each new layer is laid on, in the solid's frame, worked out once at Apply
    /// from the part's pose and its printer, so a later turn on the plate never changes the solid. `size` is how far the
    /// wedge reaches along the flatter face, 2 mm when absent. `beltDeg`, `orient` and `printer` are that pose, stored as
    /// sent. Step 4: a lip, the lowest edge of a ledge, gets a gusset back into the part, or with `mode: "cut"` its
    /// underside becomes a ramp that leaves at least `floorMm` on top. `case` overrides the case found per edge.
    Transition {
        edges: Vec<EdgePick>,
        build: [f64; 3],
        #[serde(default = "transition::default_angle")]
        angle_deg: f64,
        #[serde(default)]
        size: transition::TransitionSize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<transition::TransitionMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        case: Option<transition::TransitionCase>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floor_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        belt_deg: Option<f64>,
        #[serde(default, skip_serializing_if = "Value::is_null")]
        orient: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        printer: Option<String>,
    },
    // --- Text with real fonts (docs/plan-text-on-curves-and-fonts.md, milestone 1). Keep this variant, and the arms marked
    // the same way, in one block. ---
    /// The letters of `text` in a bundled font, raised from the flat face at the plane `origin` and `turn` (fuse) or cut into it
    /// (cut), `depth` deep along the plane's normal. `height` is the capitals'; the layout is centred on `origin` and turned
    /// `angleDeg` about it. The font is stored with its version (`sans@4.0`), so a rebuild reads the bytes it was made with.
    #[serde(rename = "lettering")]
    Lettering {
        op: BooleanOp,
        origin: [f64; 3],
        #[serde(default)]
        turn: [f64; 3],
        text: String,
        font: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        style: Option<String>,
        height: f64,
        depth: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        spacing: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        line_spacing: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        align: Option<crate::text::Align>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        angle_deg: Option<f64>,
        /// A variable font's weight, 100 to 900 (milestone 4).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        weight: Option<f64>,
        /// A pen font's line width, mm (milestone 5). Absent: 0.15 of the height.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[serde(rename = "strokeWidth")]
        stroke_mm: Option<f64>,
        /// --- Milestone 2, a cylinder or a cone. Which way the baseline runs: `around` (the default) or `axis`; `u` and `v`
        /// are the same two. Not read on a flat face.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        along: Option<String>,
        /// The text turned half a turn about its anchor: reads the other way round, upside down.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        flip: Option<bool>,
        /// --- Milestone 3, a sphere, a torus or a freeform face. `wrap` (the default) walks the baseline along the surface and
        /// keeps the letters' size; `project` pushes the layout onto the surface along the anchor's normal. `along` is then `u`
        /// (the default) or `v`: the surface's own direction the baseline starts in.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        wrap: Option<String>,
    },
    // --- Organic surfaces S4: Open Sheets & Surface-to-Solid Workflow ---
    /// Build an open B-rep surface ("Sheet") from 3D curves (extrude, revolve, loft, or planar cap).
    /// Can be a feature root or compounded onto an existing sheet for subsequent `Sew`.
    Sheet {
        #[serde(flatten)]
        spec: SheetSpec,
    },
    /// Sew touching open faces/shells within `tolerance`. When `capPlanar` is true, planar naked boundary loops are capped.
    /// When `makeSolid` is true (default) and zero naked edges remain, auto-promotes to a watertight solid.
    Sew {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tolerance: Option<f64>,
        #[serde(default = "default_true", skip_serializing_if = "is_true")]
        make_solid: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        cap_planar: bool,
    },
    /// Thicken an open sheet/shell into a watertight solid along its surface normal.
    Thicken {
        thickness: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        direction: Option<ThickenDirection>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tolerance: Option<f64>,
    },
    /// Split a solid or sheet cleanly using an open sculpted NURBS surface.
    TrimSplit {
        sheet: SheetSpec,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        keep: Option<TrimKeep>,
    },
    /// Replace a face of a solid with a sculpted surface, extending or trimming adjacent walls cleanly.
    ReplaceFace {
        face: FacePick,
        sheet: SheetSpec,
    },
    /// Project and imprint a 3D curve onto selected face(s), splitting them into distinct sub-faces.
    SplitFace {
        faces: Vec<FacePick>,
        curve: Curve3D,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        direction: Option<[f64; 3]>,
    },
    /// Fill an opening. A clean boundary of 2 to 4 curves at G0 uses GeomFill. An N-sided opening,
    /// a guide point, or any side that asks for G1 or G2, is N Hermite–Coons pieces. No GeomPlate.
    Patch {
        boundaries: Vec<SurfaceBoundary>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        guides: Vec<Curve3D>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        points: Vec<[f64; 3]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tolerance: Option<f64>,
    },
    /// Bridge two open edges or chains at G1 or G2, with a tension on each side.
    BlendSurface {
        a: SurfaceBoundary,
        b: SurfaceBoundary,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        continuity: Option<SurfaceContinuity>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tension_a: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tension_b: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tolerance: Option<f64>,
    },
    /// An M by N pole grid. A sheet, so Sew, Thicken and TrimSplit run on it.
    /// Degree 0 (or absent) means 3. Knot insertion and degree elevation, when set, run in Open CASCADE
    /// after the stored poles are built. The sculptor bakes those into the poles so the preview matches.
    NurbsSurface {
        poles: Vec<Vec<[f64; 3]>>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        weights: Vec<Vec<f64>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        degree_u: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        degree_v: Option<u32>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        knots_u: Vec<f64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mults_u: Vec<u32>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        knots_v: Vec<f64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mults_v: Vec<u32>,
        #[serde(default, skip_serializing_if = "is_false")]
        periodic_u: bool,
        #[serde(default, skip_serializing_if = "is_false")]
        periodic_v: bool,
        /// Each pair is `[parameter, times]`.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        insert_u: Vec<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        insert_v: Vec<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        elevate_u: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        elevate_v: Option<u32>,
    },
}

fn default_true() -> bool {
    true
}

fn is_true(v: &bool) -> bool {
    *v
}

fn is_false(v: &bool) -> bool {
    !*v
}

impl Op {
    /// Whether what this adds may stand apart from the part.
    pub(super) fn separate(&self) -> bool {
        match self {
            Op::Boolean { separate, .. } | Op::Join { separate, .. } | Op::Extrude { separate, .. } | Op::Revolve { separate, .. } | Op::Loft { separate, .. } | Op::Sweep { separate, .. } => *separate,
            // One boolean of many tools can only be asked once, for all of them.
            Op::Group { steps, combine: Some(_), .. } => !steps.is_empty() && steps.iter().all(Op::separate),
            _ => false,
        }
    }

    /// S4: Whether this operation can run directly on an open surface ("Sheet") with no closed solid.
    pub(super) fn allows_sheet(&self) -> bool {
        matches!(
            self,
            Op::Sheet { .. }
                | Op::Sew { .. }
                | Op::Thicken { .. }
                | Op::TrimSplit { .. }
                | Op::SplitFace { .. }
                | Op::Patch { .. }
                | Op::BlendSurface { .. }
                | Op::NurbsSurface { .. }
        )
    }
}

/// How a patch or blend side meets the face beside it. Absent on an edge that touches a face means G1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceContinuity {
    G0,
    G1,
    G2,
}

/// One side of a patch, or one side of a blend. A side is a curve, a chain of edges, or both.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceBoundary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curve: Option<Curve3D>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub edges: Vec<EdgePick>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face: Option<FacePick>,
    /// Absent: G1 when the side touches a face, otherwise G0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continuity: Option<SurfaceContinuity>,
}

/// S4: How an open sheet is built from 3D curves.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SheetMode {
    Extrude,
    Revolve,
    Loft,
    Planar,
}

/// S4: Specification of an open B-rep surface ("Sheet").
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetSpec {
    pub mode: SheetMode,
    pub curves: Vec<Curve3D>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distance: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub axis_origin: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angle_deg: Option<f64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ruled: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub symmetric: bool,
}

/// S4: Which side of the open sheet `Op::Thicken` adds wall thickness on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThickenDirection {
    Normal,
    Reverse,
    Both,
}

/// S4: Which half `Op::TrimSplit` keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrimKeep {
    Above,
    Below,
    Both,
}

/// One text a project sets in a font, for the pack of the letters it needs.
#[derive(Debug, Deserialize)]
pub(super) struct TextUse {
    pub(super) text: String,
    #[serde(default)]
    pub(super) style: Option<String>,
    #[serde(default)]
    pub(super) weight: Option<f64>,
}

/// One cross-section of a loft, on the plane at `origin` turned by `turn`: a profile of `[u, v]` points, or a circle of
/// `radius` about the origin (an ellipse with `radiusV`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoftSection {
    pub origin: [f64; 3],
    #[serde(default)]
    pub turn: [f64; 3],
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile: Vec<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius_v: Option<f64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub smooth: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub corners: Vec<u32>,
    /// K1: closed loops in place of `profile` or `radius`. Empty, and omitted, otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub loops: Vec<ProfileLoop>,
    /// S3: punctual point-apex section (first or last section only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apex: Option<[f64; 3]>,
}

#[cfg(test)]
mod tests {
    //! The curve spellings the TypeScript side writes (src/model-tree.ts `Curve3D`, src/modeling/bake.ts
    //! `readCurve3DField`, mcp/schema.ts `curve3dField`): a spline's points are `through`, a closed NURBS is `closed`.
    use super::{Curve3D, Op, SurfaceBoundary};
    use serde_json::{json, Value};

    fn spline() -> Value {
        json!({ "kind": "spline", "through": [[0.0, 0.0, 0.0], [10.0, 5.0, 2.0], [20.0, 0.0, 4.0]], "closed": true })
    }

    fn nurbs() -> Value {
        json!({
            "kind": "nurbs",
            "poles": [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 10.0, 0.0], [0.0, 10.0, 0.0]],
            "weights": [1.0, 0.7, 0.7, 1.0],
            "degree": 3,
            "closed": true
        })
    }

    fn section() -> Value {
        json!({ "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0], "radius": 2.0 })
    }

    fn check(curve: &Curve3D) {
        match curve {
            Curve3D::Spline { points, closed } => {
                assert_eq!(points.len(), 3);
                assert!(*closed);
            }
            Curve3D::Nurbs { poles, periodic, .. } => {
                assert_eq!(poles.len(), 4);
                assert!(*periodic, "a NURBS sent closed is built periodic");
            }
            other => panic!("unexpected curve {other:?}"),
        }
    }

    fn op(value: Value) -> Op {
        serde_json::from_value(value.clone()).unwrap_or_else(|err| panic!("{value}: {err}"))
    }

    #[test]
    fn every_curve3d_field_reads_the_spellings_the_app_writes() {
        for curve in [spline(), nurbs()] {
            // Sweep spine and auxiliary spine.
            match op(json!({ "kind": "sweep", "op": "fuse", "sections": [section()], "spine": curve, "auxSpine": curve })) {
                Op::Sweep { spine, aux_spine, .. } => {
                    check(&spine);
                    check(aux_spine.as_deref().expect("auxSpine"));
                }
                other => panic!("{other:?}"),
            }
            // Loft guides.
            match op(json!({ "kind": "loft", "op": "fuse", "sections": [section(), section()], "guides": [curve] })) {
                Op::Loft { guides, .. } => check(&guides[0]),
                other => panic!("{other:?}"),
            }
            // Split face curve.
            match op(json!({ "kind": "splitFace", "faces": [0], "curve": curve, "direction": [0.0, 0.0, 1.0] })) {
                Op::SplitFace { curve, .. } => check(&curve),
                other => panic!("{other:?}"),
            }
            // Patch guides and a boundary's curve.
            match op(json!({ "kind": "patch", "boundaries": [{ "curve": curve, "continuity": "g0" }], "guides": [curve] })) {
                Op::Patch { boundaries, guides, .. } => {
                    check(&guides[0]);
                    check(boundaries[0].curve.as_ref().expect("curve"));
                }
                other => panic!("{other:?}"),
            }
            // Blend sides.
            match op(json!({ "kind": "blendSurface", "a": { "curve": curve }, "b": { "curve": curve }, "continuity": "g1" })) {
                Op::BlendSurface { a, b, .. } => {
                    check(a.curve.as_ref().expect("a"));
                    check(b.curve.as_ref().expect("b"));
                }
                other => panic!("{other:?}"),
            }
            // Sheet curves (flattened spec) and replaceFace's sheet.
            match op(json!({ "kind": "sheet", "mode": "extrude", "curves": [curve], "dir": [0.0, 0.0, 1.0], "distance": 5.0 })) {
                Op::Sheet { spec } => check(&spec.curves[0]),
                other => panic!("{other:?}"),
            }
            match op(json!({ "kind": "replaceFace", "face": 0, "sheet": { "mode": "loft", "curves": [curve, curve] } })) {
                Op::ReplaceFace { sheet, .. } => check(&sheet.curves[1]),
                other => panic!("{other:?}"),
            }
            let side: SurfaceBoundary = serde_json::from_value(json!({ "curve": curve })).expect("boundary");
            check(side.curve.as_ref().expect("curve"));
            // The sweep mode the app and the MCP send for an auxiliary spine.
            match op(json!({ "kind": "sweep", "op": "fuse", "sections": [section()], "spine": spline(),
                "mode": { "kind": "auxSpine", "spine": curve, "curvilinear": false, "keepContact": true } })) {
                Op::Sweep { mode: Some(super::SweepMode::AuxSpine { spine, curvilinear, keep_contact }), .. } => {
                    check(&spine);
                    assert_eq!(curvilinear, Some(false));
                    assert_eq!(keep_contact, Some(true));
                }
                other => panic!("{other:?}"),
            }
        }
    }

    #[test]
    fn the_old_rust_spellings_still_read_and_are_written_as_the_app_writes() {
        let old: Curve3D = serde_json::from_value(json!({ "kind": "spline", "points": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]] }))
            .expect("points");
        assert_eq!(serde_json::to_value(&old).expect("json"), json!({ "kind": "spline", "through": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]] }));
        let old: Curve3D = serde_json::from_value(json!({ "kind": "nurbs", "poles": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]], "periodic": true }))
            .expect("periodic");
        assert_eq!(
            serde_json::to_value(&old).expect("json"),
            json!({ "kind": "nurbs", "poles": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]], "closed": true })
        );
    }

    /// The kernel echoes the stored op in every apply reply, and the app keeps that echo in its tree
    /// (src/app/model/apply.ts): it must be the JSON the app sent, byte for byte. Each op and each Curve3D kind as
    /// src/model-tree.ts types it and src/modeling/bake.ts writes it.
    #[test]
    fn every_new_op_echoes_the_json_the_app_sent() {
        let curves = [
            json!({ "kind": "polyline", "points": [[0.0, 0.0, 0.0], [5.0, 0.0, 0.0], [5.0, 5.0, 0.0]], "closed": true }),
            json!({ "kind": "spline", "through": [[0.0, 0.0, 0.0], [10.0, 5.0, 2.0], [20.0, 0.0, 4.0]] }),
            json!({ "kind": "spline", "through": [[0.0, 0.0, 0.0], [10.0, 5.0, 2.0], [20.0, 0.0, 4.0]], "closed": true }),
            json!({ "kind": "nurbs", "poles": [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 10.0, 0.0], [0.0, 10.0, 0.0]] }),
            json!({ "kind": "nurbs", "poles": [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 10.0, 0.0], [0.0, 10.0, 0.0]],
                "weights": [1.0, 0.7, 0.7, 1.0], "degree": 3, "knots": [0.0, 1.0], "mults": [4, 4], "closed": true }),
            json!({ "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [
                { "kind": "line", "to": [10.0, 0.0, 0.0] },
                { "kind": "arc", "through": [12.0, 2.0, 0.0], "to": [10.0, 4.0, 0.0] },
                { "kind": "spline", "through": [[8.0, 5.0, 0.0]], "to": [6.0, 4.0, 0.0] },
                { "kind": "nurbs", "poles": [[4.0, 6.0, 0.0]], "weights": [1.0, 0.7, 1.0], "degree": 2, "to": [2.0, 4.0, 0.0] }
            ] }),
            json!({ "kind": "edges", "edges": [3, { "index": 4, "mid": [1.0, 2.0, 3.0], "lengthMm": 10.0 }] }),
        ];
        let section = json!({ "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0], "radius": 2.0 });
        let echoes = |value: Value| {
            let op: Op = serde_json::from_value(value.clone()).unwrap_or_else(|err| panic!("{value}: {err}"));
            let back = serde_json::to_value(&op).expect("serializes");
            assert_eq!(back, value, "the echo differs from what the app sent");
        };
        for curve in &curves {
            echoes(json!({ "kind": "sweep", "op": "fuse", "sections": [section], "spine": curve }));
            echoes(json!({ "kind": "sweep", "op": "cut", "sections": [section], "spine": curve, "transition": "right",
                "mode": { "kind": "auxSpine", "spine": curve, "curvilinear": true, "keepContact": false },
                "scale": [[0.0, 1.0], [1.0, 2.0]], "twistDeg": 45.0 }));
            echoes(json!({ "kind": "loft", "op": "fuse", "sections": [section, section], "guides": [curve],
                "startCondition": { "kind": "tangent", "dir": [0.0, 0.0, 1.0], "tension": 1.5 },
                "endCondition": { "kind": "normal" }, "closed": true, "smoothing": true, "maxDegree": 6 }));
            echoes(json!({ "kind": "sheet", "mode": "extrude", "curves": [curve], "dir": [0.0, 0.0, 1.0], "distance": 5.0, "symmetric": true }));
            echoes(json!({ "kind": "splitFace", "faces": [0, { "index": 1, "mid": [0.0, 0.0, 1.0], "areaMm2": 4.0 }], "curve": curve, "direction": [0.0, 0.0, -1.0] }));
            echoes(json!({ "kind": "patch", "boundaries": [{ "curve": curve, "continuity": "g1" }, { "edges": [1, 2], "face": 3 }],
                "guides": [curve], "points": [[0.0, 0.0, 1.0]], "tolerance": 0.01 }));
            echoes(json!({ "kind": "blendSurface", "a": { "curve": curve }, "b": { "edges": [5], "continuity": "g2" },
                "continuity": "g2", "tensionA": 1.0, "tensionB": 2.0, "tolerance": 0.001 }));
            echoes(json!({ "kind": "replaceFace", "face": 2, "sheet": { "mode": "loft", "curves": [curve, curve], "ruled": true } }));
            echoes(json!({ "kind": "trimSplit", "sheet": { "mode": "revolve", "curves": [curve], "axisOrigin": [0.0, 0.0, 0.0], "dir": [0.0, 0.0, 1.0], "angleDeg": 180.0 }, "keep": "both" }));
        }
        echoes(json!({ "kind": "sheet", "mode": "planar", "curves": [curves[0]] }));
        echoes(json!({ "kind": "sew", "tolerance": 0.05, "makeSolid": false, "capPlanar": true }));
        echoes(json!({ "kind": "sew" }));
        echoes(json!({ "kind": "thicken", "thickness": 2.0, "direction": "both", "tolerance": 0.001 }));
        echoes(json!({ "kind": "trimSplit", "sheet": { "mode": "planar", "curves": [curves[0]] } }));
        echoes(json!({ "kind": "fillet", "edges": [0, 1], "size": 2.0, "continuity": "conic", "rho": 0.6 }));
        echoes(json!({ "kind": "fillet", "edges": [0], "size": 2.0, "continuity": "g2", "variable": [[0.0, 1.0], [1.0, 3.0]] }));
        echoes(json!({ "kind": "loft", "op": "common", "sections": [section, { "origin": [0.0, 0.0, 10.0], "turn": [0.0, 0.0, 0.0], "apex": [0.0, 0.0, 10.0] }],
            "endCondition": { "kind": "curvature", "dir": [0.0, 0.0, 1.0], "tension": 1.0 } }));
        echoes(json!({ "kind": "sweep", "op": "fuse", "sections": [section], "spine": curves[0],
            "mode": { "kind": "fixedBinormal", "dir": [1.0, 0.0, 0.0] }, "transition": "transformed" }));
        echoes(json!({ "kind": "sweep", "op": "fuse", "sections": [section], "spine": curves[0], "mode": { "kind": "frenet" } }));
    }
}
