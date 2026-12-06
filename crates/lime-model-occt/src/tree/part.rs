//! Parts (docs/plan-mech-parts.md): one primitive, a `partKind`.
//!
//! Fasteners: hex nut (ISO 4032), socket-head cap screw (ISO 4762), hex-head screw (ISO 4017) and
//! washer (ISO 7089). Every standard size is a row in the table below. The kernel does not compute a
//! wrench size, a head, or a tap drill from the nominal. The shank of a screw is the major
//! diameter, which the row stores, and it is plain: this milestone has no thread.
//!
//! Fittings: spacer, shaft, collar, and heat-set boss. A shaft's diameter is
//! `lime_recipe::horology::shaft`; the clearance table is not copied here.
//!
//! Pulleys: a GT2 pulley (section 5.1) and a V-belt pulley (section 5.2, ISO 4183 narrow sections SPZ, SPA, SPB, SPC).

use std::sync::OnceLock;
use serde::Deserialize;

use super::ffi::{lime_tree_boolean, lime_tree_join, lime_tree_spring};
use super::ops::{BooleanOp, Op, Primitive, ProfileLoop, ProfileSegment, Solid};
use super::shape::Shape;

/// A cut that must break a face extends this far past it. Boolean clearance, not a standard size.
const OVERSHOOT_MM: f64 = 0.2;

/// ISO 4183 (DIN 2211) narrow V-belt groove rows (docs/plan-mech-parts.md §5.2).
struct VRow {
    section: &'static str,
    bw: f64,
    c: f64,
    h: f64,
    e: f64,
    f: f64,
    dd_break: f64,
    dd_default: f64,
}

const V_ROWS: &[VRow] = &[
    VRow { section: "SPZ", bw: 8.5, c: 2.0, h: 9.0, e: 12.0, f: 8.0, dd_break: 80.0, dd_default: 63.0 },
    VRow { section: "SPA", bw: 11.0, c: 2.8, h: 11.0, e: 15.0, f: 10.0, dd_break: 118.0, dd_default: 90.0 },
    VRow { section: "SPB", bw: 14.0, c: 3.5, h: 14.0, e: 19.0, f: 12.5, dd_break: 190.0, dd_default: 140.0 },
    VRow { section: "SPC", bw: 19.0, c: 4.8, h: 19.0, e: 25.5, f: 17.0, dd_break: 315.0, dd_default: 224.0 },
];

/// GT2 groove rectangle (docs/plan-mech-parts.md §5.1). Depth is radial, width is tangential.
const GT2_DEPTH_MM: f64 = 0.75;
const GT2_TANGENT_MM: f64 = 1.41;

const MAX_HEIGHT_MM: f64 = 1000.0;

/// ISO 4032 style 1. `pitch` is the published coarse pitch; `drill` is the stored tap drill, not `nominal - pitch`.
struct NutRow {
    nominal: &'static str,
    #[allow(dead_code)]
    pitch: f64,
    s: f64,
    m: f64,
    drill: f64,
}

/// ISO 4762. `major` is the shank diameter (the nominal's major diameter), stored beside the head.
struct SocketRow {
    nominal: &'static str,
    major: f64,
    dk: f64,
    k: f64,
    s: f64,
    t: f64,
}

/// ISO 4017 head. `major` is the plain shank's diameter.
struct HexRow {
    nominal: &'static str,
    major: f64,
    s: f64,
    k: f64,
}

/// ISO 7089 normal series, grade A.
struct WasherRow {
    nominal: &'static str,
    d1: f64,
    d2: f64,
    h: f64,
}

const NUTS: &[NutRow] = &[
    NutRow {
        nominal: "M3",
        pitch: 0.5,
        s: 5.5,
        m: 2.4,
        drill: 2.5,
    },
    NutRow {
        nominal: "M4",
        pitch: 0.7,
        s: 7.0,
        m: 3.2,
        drill: 3.3,
    },
    NutRow {
        nominal: "M5",
        pitch: 0.8,
        s: 8.0,
        m: 4.7,
        drill: 4.2,
    },
    NutRow {
        nominal: "M6",
        pitch: 1.0,
        s: 10.0,
        m: 5.2,
        drill: 5.0,
    },
    NutRow {
        nominal: "M8",
        pitch: 1.25,
        s: 13.0,
        m: 6.8,
        drill: 6.8,
    },
    NutRow {
        nominal: "M10",
        pitch: 1.5,
        s: 16.0,
        m: 8.4,
        drill: 8.5,
    },
    NutRow {
        nominal: "M12",
        pitch: 1.75,
        s: 18.0,
        m: 10.8,
        drill: 10.2,
    },
    NutRow {
        nominal: "M16",
        pitch: 2.0,
        s: 24.0,
        m: 14.8,
        drill: 14.0,
    },
    NutRow {
        nominal: "M20",
        pitch: 2.5,
        s: 30.0,
        m: 18.0,
        drill: 17.5,
    },
    NutRow {
        nominal: "M24",
        pitch: 3.0,
        s: 36.0,
        m: 21.5,
        drill: 21.0,
    },
];

const SOCKETS: &[SocketRow] = &[
    SocketRow {
        nominal: "M3",
        major: 3.0,
        dk: 5.5,
        k: 3.0,
        s: 2.5,
        t: 1.3,
    },
    SocketRow {
        nominal: "M4",
        major: 4.0,
        dk: 7.0,
        k: 4.0,
        s: 3.0,
        t: 2.0,
    },
    SocketRow {
        nominal: "M5",
        major: 5.0,
        dk: 8.5,
        k: 5.0,
        s: 4.0,
        t: 2.5,
    },
    SocketRow {
        nominal: "M6",
        major: 6.0,
        dk: 10.0,
        k: 6.0,
        s: 5.0,
        t: 3.0,
    },
    SocketRow {
        nominal: "M8",
        major: 8.0,
        dk: 13.0,
        k: 8.0,
        s: 6.0,
        t: 4.0,
    },
    SocketRow {
        nominal: "M10",
        major: 10.0,
        dk: 16.0,
        k: 10.0,
        s: 8.0,
        t: 5.0,
    },
    SocketRow {
        nominal: "M12",
        major: 12.0,
        dk: 18.0,
        k: 12.0,
        s: 10.0,
        t: 6.0,
    },
    SocketRow {
        nominal: "M16",
        major: 16.0,
        dk: 24.0,
        k: 16.0,
        s: 14.0,
        t: 8.0,
    },
    SocketRow {
        nominal: "M20",
        major: 20.0,
        dk: 30.0,
        k: 20.0,
        s: 17.0,
        t: 10.0,
    },
    SocketRow {
        nominal: "M24",
        major: 24.0,
        dk: 36.0,
        k: 24.0,
        s: 19.0,
        t: 12.0,
    },
];

const HEXES: &[HexRow] = &[
    HexRow {
        nominal: "M3",
        major: 3.0,
        s: 5.5,
        k: 2.0,
    },
    HexRow {
        nominal: "M4",
        major: 4.0,
        s: 7.0,
        k: 2.8,
    },
    HexRow {
        nominal: "M5",
        major: 5.0,
        s: 8.0,
        k: 3.5,
    },
    HexRow {
        nominal: "M6",
        major: 6.0,
        s: 10.0,
        k: 4.0,
    },
    HexRow {
        nominal: "M8",
        major: 8.0,
        s: 13.0,
        k: 5.3,
    },
    HexRow {
        nominal: "M10",
        major: 10.0,
        s: 16.0,
        k: 6.4,
    },
    HexRow {
        nominal: "M12",
        major: 12.0,
        s: 18.0,
        k: 7.5,
    },
    HexRow {
        nominal: "M16",
        major: 16.0,
        s: 24.0,
        k: 10.0,
    },
    HexRow {
        nominal: "M20",
        major: 20.0,
        s: 30.0,
        k: 12.5,
    },
    HexRow {
        nominal: "M24",
        major: 24.0,
        s: 36.0,
        k: 15.0,
    },
];

const WASHERS: &[WasherRow] = &[
    WasherRow {
        nominal: "M3",
        d1: 3.2,
        d2: 7.0,
        h: 0.5,
    },
    WasherRow {
        nominal: "M4",
        d1: 4.3,
        d2: 9.0,
        h: 0.8,
    },
    WasherRow {
        nominal: "M5",
        d1: 5.3,
        d2: 10.0,
        h: 1.0,
    },
    WasherRow {
        nominal: "M6",
        d1: 6.4,
        d2: 12.0,
        h: 1.6,
    },
    WasherRow {
        nominal: "M8",
        d1: 8.4,
        d2: 16.0,
        h: 1.6,
    },
    WasherRow {
        nominal: "M10",
        d1: 10.5,
        d2: 20.0,
        h: 2.0,
    },
    WasherRow {
        nominal: "M12",
        d1: 13.0,
        d2: 24.0,
        h: 2.5,
    },
    WasherRow {
        nominal: "M16",
        d1: 17.0,
        d2: 30.0,
        h: 3.0,
    },
    WasherRow {
        nominal: "M20",
        d1: 21.0,
        d2: 37.0,
        h: 3.0,
    },
    WasherRow {
        nominal: "M24",
        d1: 25.0,
        d2: 44.0,
        h: 4.0,
    },
];

/// ISO 273 medium clearance (section 4.8). The drilled hole is this plus the allowance.
struct Clearance {
    nominal: &'static str,
    hole: f64,
}

const CLEARANCE: [Clearance; 10] = [
    Clearance { nominal: "M3", hole: 3.4 },
    Clearance { nominal: "M4", hole: 4.5 },
    Clearance { nominal: "M5", hole: 5.5 },
    Clearance { nominal: "M6", hole: 6.6 },
    Clearance { nominal: "M8", hole: 9.0 },
    Clearance { nominal: "M10", hole: 11.0 },
    Clearance { nominal: "M12", hole: 13.5 },
    Clearance { nominal: "M16", hole: 17.5 },
    Clearance { nominal: "M20", hole: 22.0 },
    Clearance { nominal: "M24", hole: 26.0 },
];

#[derive(Clone, Copy)]
enum Kind {
    Nut,
    Socket,
    Hex,
    Washer,
    Spacer,
    Shaft,
    Collar,
    Heat,
    Gt2,
    V,
    Plate,
    Bracket,
    Spring,
    Bearing,
}

impl Kind {
    fn table(self) -> &'static str {
        match self {
            Kind::Nut => "ISO 4032 style 1 hex nut table",
            Kind::Socket => "ISO 4762 socket head cap screw table",
            Kind::Hex => "ISO 4017 hex head screw table",
            Kind::Washer => "ISO 7089 washer table",
            Kind::Bearing => "bearing table",
            Kind::Spacer | Kind::Shaft | Kind::Collar | Kind::Heat | Kind::Plate | Kind::Bracket | Kind::Gt2 | Kind::V | Kind::Spring => "part",
        }
    }
}

/// `v` turned by `turn` degrees about X, then Y, then Z, as a primitive turns.
fn turned(v: [f64; 3], turn: [f64; 3]) -> [f64; 3] {
    let (sx, cx) = turn[0].to_radians().sin_cos();
    let (sy, cy) = turn[1].to_radians().sin_cos();
    let (sz, cz) = turn[2].to_radians().sin_cos();
    let v = [v[0], v[1] * cx - v[2] * sx, v[1] * sx + v[2] * cx];
    let v = [v[0] * cy + v[2] * sy, v[1], -v[0] * sy + v[2] * cy];
    [v[0] * cz - v[1] * sz, v[0] * sz + v[1] * cz, v[2]]
}

/// Where a piece stands so that Open CASCADE's turn about that piece's own midpoint is the part's turn about its centre.
fn place(part: &Solid, centre_z: f64, base_z: f64, height: f64) -> ([f64; 3], [f64; 3]) {
    let mid_z = base_z + height * 0.5;
    let delta = turned([0.0, 0.0, mid_z - centre_z], part.turn);
    let centre = [part.origin[0], part.origin[1], part.origin[2] + centre_z];
    let mid = [
        centre[0] + delta[0],
        centre[1] + delta[1],
        centre[2] + delta[2],
    ];
    ([mid[0], mid[1], mid[2] - height * 0.5], part.turn)
}

fn kind_of(solid: &Solid) -> Result<Kind, String> {
    match solid.part_kind.as_deref().map(str::trim) {
        Some("nut") => Ok(Kind::Nut),
        Some("socket") => Ok(Kind::Socket),
        Some("hex") => Ok(Kind::Hex),
        Some("washer") => Ok(Kind::Washer),
        Some("spacer") => Ok(Kind::Spacer),
        Some("shaft") => Ok(Kind::Shaft),
        Some("collar") => Ok(Kind::Collar),
        Some("heat-set") => Ok(Kind::Heat),
        Some("plate") => Ok(Kind::Plate),
        Some("bracket") => Ok(Kind::Bracket),
        Some("gt2") => Ok(Kind::Gt2),
        Some("v") => Ok(Kind::V),
        Some("spring") => Ok(Kind::Spring),
        Some("bearing") => Ok(Kind::Bearing),
        _ => Err("A part needs a kind: nut, socket, hex, washer, spacer, shaft, collar, heat-set, plate, bracket, gt2, v, spring, or bearing.".into()),
    }
}

fn nominal_of(solid: &Solid) -> String {
    let text = solid.nominal.as_deref().unwrap_or("").trim();
    if text.is_empty() {
        "M6".to_string()
    } else {
        text.to_string()
    }
}

fn missing(nominal: &str, kind: Kind) -> String {
    format!("{nominal} is not in the {}.", kind.table())
}

/// A positive override, or none when the field is absent or 0 (the table row).
fn override_mm(value: Option<f64>, name: &str) -> Result<Option<f64>, String> {
    match value {
        None => Ok(None),
        Some(0.0) => Ok(None),
        Some(v) if v.is_finite() && v > 0.0 && v <= MAX_HEIGHT_MM => Ok(Some(v)),
        Some(_) => Err(format!("The {name} must be above 0 mm.")),
    }
}

/// `height` 0 is the table row. A positive height replaces that row's height.
fn table_height(height: f64) -> Result<Option<f64>, String> {
    if height == 0.0 {
        return Ok(None);
    }
    if height.is_finite() && height > 0.0 && height <= MAX_HEIGHT_MM {
        return Ok(Some(height));
    }
    Err("The height is 0 for the table row, or above 0 and at most 1000 mm.".into())
}

fn length_of(solid: &Solid, default: f64) -> Result<f64, String> {
    let length = solid.length.unwrap_or(default);
    if length.is_finite() && (0.0..=200.0).contains(&length) {
        Ok(length)
    } else {
        Err("The length under the head is from 0 to 200 mm.".into())
    }
}

fn allowance_of(solid: &Solid) -> Result<f64, String> {
    let allowance = solid.allowance.unwrap_or(0.0);
    if allowance.is_finite() && allowance >= 0.0 {
        Ok(allowance)
    } else {
        Err("The allowance is from 0 to 1 mm.".into())
    }
}

fn set_positive(value: Option<f64>) -> bool {
    value.is_some_and(|v| v != 0.0)
}

fn refuse_bore(solid: &Solid, kind: Kind) -> Result<(), String> {
    match solid.bore_kind.as_deref().map(str::trim) {
        None | Some("") => Ok(()),
        Some("thread") => Err("A modelled thread is not available yet. Use tap drill.".into()),
        Some("tap") if matches!(kind, Kind::Nut) => Ok(()),
        Some("tap") => Err("Only a nut takes a bore.".into()),
        Some(_) => Err("The bore is tap, or thread when a modelled thread exists.".into()),
    }
}

fn text_set(value: &Option<String>) -> bool {
    value.as_deref().is_some_and(|text| !text.trim().is_empty())
}

/// Fields a GT2 pulley does not read. Teeth, height (belt width) and bore are its own.
fn refuse_gt2(solid: &Solid) -> Result<(), String> {
    if solid.length.is_some() {
        return Err("A GT2 pulley's belt width is its height.".into());
    }
    if text_set(&solid.nominal) {
        return Err("A GT2 pulley has no nominal size.".into());
    }
    if solid.allowance.is_some() {
        return Err("A GT2 pulley has no allowance.".into());
    }
    if set_positive(solid.head_diameter) {
        return Err("Only a socket screw takes a head diameter.".into());
    }
    if set_positive(solid.head_height) {
        return Err("Only a socket screw takes a head height.".into());
    }
    if set_positive(solid.socket_depth) {
        return Err("Only a socket screw takes a socket depth.".into());
    }
    if solid.diameter.is_some() {
        return Err("A GT2 pulley has no diameter.".into());
    }
    if solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    Ok(())
}

/// Fields a V-belt pulley does not read. Section, diameter (datum diameter), grooves and bore are its own.
fn refuse_v(solid: &Solid) -> Result<(), String> {
    if solid.length.is_some() {
        return Err("A V pulley has no length.".into());
    }
    if solid.height != 0.0 {
        return Err("A V pulley's width comes from its section and grooves.".into());
    }
    if text_set(&solid.nominal) {
        return Err("A V pulley has no nominal size.".into());
    }
    if solid.allowance.is_some() {
        return Err("A V pulley has no allowance.".into());
    }
    if set_positive(solid.head_diameter) {
        return Err("Only a socket screw takes a head diameter.".into());
    }
    if set_positive(solid.head_height) {
        return Err("Only a socket screw takes a head height.".into());
    }
    if set_positive(solid.socket_depth) {
        return Err("Only a socket screw takes a socket depth.".into());
    }
    if solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    Ok(())
}

fn refuse_spring(solid: &Solid) -> Result<(), String> {
    if solid.length.is_some() {
        return Err("A spring's length is its freeLength or printLength.".into());
    }
    if solid.height != 0.0 {
        return Err("A spring's length is its freeLength or printLength.".into());
    }
    if text_set(&solid.nominal) {
        return Err("A spring has no nominal size.".into());
    }
    if solid.allowance.is_some() {
        return Err("A spring has no allowance.".into());
    }
    if set_positive(solid.head_diameter) {
        return Err("Only a socket screw takes a head diameter.".into());
    }
    if set_positive(solid.head_height) {
        return Err("Only a socket screw takes a head height.".into());
    }
    if set_positive(solid.socket_depth) {
        return Err("Only a socket screw takes a socket depth.".into());
    }
    if solid.bore.is_some() {
        return Err("A spring has no bore.".into());
    }
    if solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    Ok(())
}

fn refuse_bearing(solid: &Solid) -> Result<(), String> {
    if solid.length.is_some() {
        return Err("A ball bearing's width is its height.".into());
    }
    if solid.allowance.is_some() && !text_set(&solid.seat) {
        return Err("A ball bearing has no allowance.".into());
    }
    if set_positive(solid.head_diameter) {
        return Err("Only a socket screw takes a head diameter.".into());
    }
    if set_positive(solid.head_height) {
        return Err("Only a socket screw takes a head height.".into());
    }
    if set_positive(solid.socket_depth) {
        return Err("Only a socket screw takes a socket depth.".into());
    }
    if solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    Ok(())
}

fn refuse_stray(solid: &Solid, kind: Kind) -> Result<(), String> {
    if !matches!(kind, Kind::Bearing) {
        if text_set(&solid.rolling) {
            return Err("Only a ball bearing takes a rolling element kind.".into());
        }
        if text_set(&solid.form) {
            return Err("Only a roller bearing takes a form.".into());
        }
        if solid.element_length.is_some() {
            return Err("Only a roller bearing takes an element length.".into());
        }
        if text_set(&solid.variant) {
            return Err("Only a ball bearing takes a variant.".into());
        }
        if text_set(&solid.shields) {
            return Err("Only a ball bearing takes shields.".into());
        }
        if solid.cage.is_some() {
            return Err("Only a ball bearing takes a cage.".into());
        }
        if solid.element_count.is_some() {
            return Err("Only a ball bearing takes an element count.".into());
        }
        if solid.element_diameter.is_some() {
            return Err("Only a ball bearing takes an element diameter.".into());
        }
        if solid.clearance.is_some() {
            return Err("Only a ball bearing takes a clearance.".into());
        }
        if solid.phase.is_some() {
            return Err("Only a ball bearing takes a phase.".into());
        }
        if text_set(&solid.seat) {
            return Err("Only a ball bearing takes a seat fit.".into());
        }
    }
    if !matches!(kind, Kind::Spring) {
        if solid.wire.is_some() {
            return Err("Only a spring takes a wire diameter.".into());
        }
        if solid.coils.is_some() {
            return Err("Only a spring takes coils.".into());
        }
        if text_set(&solid.ends) {
            return Err("Only a spring takes ends.".into());
        }
        if text_set(&solid.hand) {
            return Err("Only a spring takes a hand.".into());
        }
        if solid.free_length.is_some() {
            return Err("Only a spring takes a free length.".into());
        }
        if solid.print_length.is_some() {
            return Err("Only a spring takes a print length.".into());
        }
        if solid.rate.is_some() {
            return Err("Only a spring takes a rate.".into());
        }
    }
    if !matches!(kind, Kind::V) && text_set(&solid.section) {
        return Err("Only a V pulley takes a section.".into());
    }
    if !matches!(kind, Kind::V) && solid.grooves.is_some() {
        return Err("Only a V pulley takes grooves.".into());
    }
    if solid.teeth.is_some() && !matches!(kind, Kind::Gt2) {
        return Err("Only a GT2 pulley takes teeth.".into());
    }
    if matches!(kind, Kind::Plate | Kind::Bracket) {
        return refuse_bracket_stray(solid, kind);
    }
    if text_set(&solid.hole_for) {
        return Err("Only a plate or an L-bracket takes a hole for.".into());
    }
    if solid.holes.is_some() {
        return Err("Only a plate or an L-bracket takes a hole count.".into());
    }
    if solid.pitch_circle.is_some() {
        return Err("Only a plate takes a pitch circle.".into());
    }
    if matches!(kind, Kind::Gt2) {
        return refuse_gt2(solid);
    }
    if matches!(kind, Kind::V) {
        return refuse_v(solid);
    }
    if matches!(kind, Kind::Spring) {
        return refuse_spring(solid);
    }
    if matches!(kind, Kind::Bearing) {
        return refuse_bearing(solid);
    }
    let fastener = matches!(kind, Kind::Nut | Kind::Socket | Kind::Hex | Kind::Washer);
    if matches!(kind, Kind::Nut | Kind::Washer) && solid.length.is_some() {
        return Err(match kind {
            Kind::Nut => "A nut has no length under a head.".into(),
            _ => "A washer has no length under a head.".into(),
        });
    }
    if matches!(kind, Kind::Socket | Kind::Hex | Kind::Spacer | Kind::Collar) && solid.allowance.is_some() {
        return Err(match kind {
            Kind::Socket => "A socket screw has no allowance.".into(),
            Kind::Hex => "A hex screw has no allowance.".into(),
            Kind::Spacer => "A spacer has no allowance.".into(),
            _ => "A collar has no allowance.".into(),
        });
    }
    if !matches!(kind, Kind::Socket) && set_positive(solid.head_diameter) {
        return Err("Only a socket screw takes a head diameter.".into());
    }
    if !matches!(kind, Kind::Socket) && set_positive(solid.head_height) {
        return Err("Only a socket screw takes a head height.".into());
    }
    if !matches!(kind, Kind::Socket) && set_positive(solid.socket_depth) {
        return Err("Only a socket screw takes a socket depth.".into());
    }
    if fastener && solid.diameter.is_some() {
        return Err(match kind {
            Kind::Nut => "A nut has no diameter.".into(),
            Kind::Socket => "A socket screw has no diameter.".into(),
            Kind::Hex => "A hex screw has no diameter.".into(),
            _ => "A washer has no diameter.".into(),
        });
    }
    if fastener && solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if fastener && text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if fastener && text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if fastener && set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if fastener && solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    if !fastener && solid.length.is_some() {
        return Err(match kind {
            Kind::Spacer => "A spacer's length is its height.".into(),
            Kind::Shaft => "A shaft's length is its height.".into(),
            Kind::Collar => "A collar's width is its height.".into(),
            _ => "A heat-set boss's height is its height.".into(),
        });
    }
    if !fastener && text_set(&solid.nominal) {
        return Err(match kind {
            Kind::Spacer => "A spacer has no nominal size.".into(),
            Kind::Shaft => "A shaft's nominal size is its diameter, not a screw size.".into(),
            Kind::Collar => "A collar has no nominal size.".into(),
            _ => "A heat-set boss is chosen by its article, not a screw size.".into(),
        });
    }
    if !matches!(kind, Kind::Spacer | Kind::Collar) && solid.bore.is_some() {
        return Err(match kind {
            Kind::Nut => "A nut has no bore.".into(),
            Kind::Socket => "A socket screw has no bore.".into(),
            Kind::Hex => "A hex screw has no bore.".into(),
            Kind::Washer => "A washer has no bore.".into(),
            Kind::Shaft => "A shaft has no bore.".into(),
            _ => "A heat-set boss's hole comes from its article.".into(),
        });
    }
    if !matches!(kind, Kind::Spacer) && solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if !matches!(kind, Kind::Shaft) && text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if !matches!(kind, Kind::Heat) && text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if !matches!(kind, Kind::Heat) && set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if !matches!(kind, Kind::Collar) && solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    Ok(())
}

fn refuse_bracket_stray(solid: &Solid, kind: Kind) -> Result<(), String> {
    let plate = matches!(kind, Kind::Plate);
    let named = if plate { "A plate" } else { "An L-bracket" };
    if solid.length.is_some() {
        return Err(format!("{named} has no length."));
    }
    if solid.height != 0.0 {
        return Err(format!("{named} has no height."));
    }
    if text_set(&solid.nominal) {
        return Err(format!("{named} has no nominal size."));
    }
    if set_positive(solid.head_diameter) {
        return Err("Only a socket screw takes a head diameter.".into());
    }
    if set_positive(solid.head_height) {
        return Err("Only a socket screw takes a head height.".into());
    }
    if set_positive(solid.socket_depth) {
        return Err("Only a socket screw takes a socket depth.".into());
    }
    if solid.diameter.is_some() {
        return Err(format!("{named} has no diameter."));
    }
    if solid.hollow.is_some() {
        return Err("Only a spacer is hollow or solid.".into());
    }
    if text_set(&solid.fit) {
        return Err("Only a shaft takes a fit.".into());
    }
    if text_set(&solid.article) {
        return Err("Only a heat-set boss takes an article.".into());
    }
    if set_positive(solid.taper) {
        return Err("Only a heat-set boss takes a taper.".into());
    }
    if solid.set_screw.is_some() {
        return Err("Only a collar takes a set screw.".into());
    }
    if !plate && solid.pitch_circle.is_some() {
        return Err("Only a plate takes a pitch circle.".into());
    }
    Ok(())
}

fn in_range(value: f64, lo: f64, hi: f64) -> bool {
    value.is_finite() && value >= lo && value <= hi
}

/// A maximum named in a sentence, rounded down to a tenth. A value already on a tenth stays.
fn tenth_down(value: f64) -> f64 {
    (value * 10.0 + 1e-6).floor() / 10.0
}

/// A tenth of a millimetre when the value needs it, else a whole number.
fn mm(value: f64) -> String {
    let tenths = (value * 10.0).round() / 10.0;
    format_tenth(tenths)
}

/// A minimum, rounded up to the tenth, so the size the sentence names is one the kernel will build.
fn mm_up(value: f64) -> String {
    format_tenth((value * 10.0 - 1e-9).ceil() / 10.0)
}

/// A maximum, rounded down to the tenth.
fn mm_down(value: f64) -> String {
    format_tenth((value * 10.0 + 1e-9).floor() / 10.0)
}

fn format_tenth(tenths: f64) -> String {
    if (tenths - tenths.round()).abs() < 1e-9 {
        format!("{}", tenths.round() as i64)
    } else {
        format!("{tenths:.1}")
    }
}

/// `R = Rz Ry Rx`, row-major, applied to a column.
fn turn_matrix(turn: [f64; 3]) -> [f64; 9] {
    let (sx, cx) = turn[0].to_radians().sin_cos();
    let (sy, cy) = turn[1].to_radians().sin_cos();
    let (sz, cz) = turn[2].to_radians().sin_cos();
    [
        cz * cy,
        cz * sy * sx - sz * cx,
        cz * sy * cx + sz * sx,
        sz * cy,
        sz * sy * sx + cz * cx,
        sz * sy * cx - cz * sx,
        -sy,
        cy * sx,
        cy * cx,
    ]
}

fn mat_mul(a: [f64; 9], b: [f64; 9]) -> [f64; 9] {
    let mut out = [0.0; 9];
    for row in 0..3 {
        for col in 0..3 {
            out[row * 3 + col] =
                a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col];
        }
    }
    out
}

fn mat_apply(m: [f64; 9], v: [f64; 3]) -> [f64; 3] {
    [
        m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
        m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
    ]
}

fn euler_of(m: [f64; 9]) -> [f64; 3] {
    let sy = -m[6];
    let cy = (m[0] * m[0] + m[3] * m[3]).sqrt();
    let (rx, ry, rz) = if cy > 1e-8 {
        (m[7].atan2(m[8]), sy.atan2(cy), m[3].atan2(m[0]))
    } else {
        ((-m[5]).atan2(m[4]), sy.atan2(cy), 0.0)
    };
    [rx.to_degrees(), ry.to_degrees(), rz.to_degrees()]
}

/// A cylinder whose midpoint is `local_mid` in the part's frame, its own +Z turned by `local_turn` before the part turns.
fn pose_cylinder(
    part: &Solid,
    centre_z: f64,
    local_mid: [f64; 3],
    local_turn: [f64; 3],
    height: f64,
) -> ([f64; 3], [f64; 3]) {
    let part_r = turn_matrix(part.turn);
    let delta = mat_apply(
        part_r,
        [local_mid[0], local_mid[1], local_mid[2] - centre_z],
    );
    let mid = [
        part.origin[0] + delta[0],
        part.origin[1] + delta[1],
        part.origin[2] + centre_z + delta[2],
    ];
    (
        [mid[0], mid[1], mid[2] - height * 0.5],
        euler_of(mat_mul(part_r, turn_matrix(local_turn))),
    )
}

/// A box whose midpoint is `local_mid`, turned by `local_turn` before the part turns.
/// Open CASCADE builds the box axis-aligned, then turns it about its own midpoint.
fn pose_box_turned(
    part: &Solid,
    centre_z: f64,
    local_mid: [f64; 3],
    local_turn: [f64; 3],
    size: [f64; 3],
) -> ([f64; 3], [f64; 3]) {
    let (at, turn) = pose_cylinder(part, centre_z, local_mid, local_turn, size[2]);
    let mid = [at[0], at[1], at[2] + size[2] * 0.5];
    (
        [
            mid[0] - size[0] * 0.5,
            mid[1] - size[1] * 0.5,
            mid[2] - size[2] * 0.5,
        ],
        turn,
    )
}

/// A box whose midpoint is `local_mid`. Its origin is the minimum corner, and the turn is the part's.
fn pose_box(part: &Solid, centre_z: f64, local_mid: [f64; 3], size: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    pose_box_turned(part, centre_z, local_mid, [0.0, 0.0, 0.0], size)
}

fn block(origin: [f64; 3], turn: [f64; 3], size: [f64; 3]) -> Solid {
    Solid {
        primitive: Primitive::Box,
        origin,
        size,
        turn,
        ..Solid::default()
    }
}

fn cone(origin: [f64; 3], turn: [f64; 3], radius: f64, top: f64, height: f64) -> Solid {
    Solid {
        primitive: Primitive::Cone,
        origin,
        radius,
        top_radius: Some(top),
        height,
        turn,
        ..Solid::default()
    }
}

/// Ruthex RX, the 14.12.2023 Produktdatenblatt (docs/plan-mech-parts.md §4.10). `d2` is the lead-in; the boss is a cone.
struct HeatRow {
    article: &'static str,
    d1: f64,
    #[allow(dead_code)]
    d2: f64,
    l: f64,
    w: f64,
    d3: f64,
}

const HEAT: &[HeatRow] = &[
    HeatRow { article: "RX-M2x4", d1: 3.6, d2: 3.1, l: 4.0, w: 1.3, d3: 3.2 },
    HeatRow { article: "RX-M2,5x5,7", d1: 4.6, d2: 3.9, l: 5.7, w: 1.6, d3: 4.0 },
    HeatRow { article: "RX-M3Sx4,0", d1: 4.6, d2: 3.9, l: 4.0, w: 1.6, d3: 4.0 },
    HeatRow { article: "RX-M3x5x4", d1: 5.0, d2: 4.25, l: 4.0, w: 1.3, d3: 4.4 },
    HeatRow { article: "RX-M3x5,7", d1: 4.6, d2: 3.9, l: 5.7, w: 1.6, d3: 4.0 },
    HeatRow { article: "RX-M4Sx4,0", d1: 6.3, d2: 5.5, l: 4.0, w: 2.1, d3: 5.6 },
    HeatRow { article: "RX-M4x8,1", d1: 6.3, d2: 5.5, l: 8.1, w: 2.1, d3: 5.6 },
    HeatRow { article: "RX-M5Sx5,8", d1: 7.1, d2: 6.3, l: 5.8, w: 2.6, d3: 6.4 },
    HeatRow { article: "RX-M5x9,5", d1: 7.1, d2: 6.3, l: 9.5, w: 2.6, d3: 6.4 },
    HeatRow { article: "RX-M6x12,7", d1: 8.7, d2: 7.9, l: 12.7, w: 3.3, d3: 8.0 },
    HeatRow { article: "RX-M8x12,7", d1: 10.1, d2: 9.5, l: 12.7, w: 4.5, d3: 9.6 },
];

fn build_spacer(solid: &Solid) -> Result<Shape, String> {
    let od = solid.diameter.unwrap_or(10.0);
    let length = if solid.height == 0.0 { 12.0 } else { solid.height };
    let hole = solid.bore.unwrap_or(4.2);
    let hollow = solid.hollow.unwrap_or(true);
    if !in_range(od, 3.0, 80.0) {
        return Err("The outside diameter is from 3 to 80 mm.".into());
    }
    if !in_range(length, 1.0, 200.0) {
        return Err("The length is from 1 to 200 mm.".into());
    }
    if !in_range(hole, 0.0, 79.0) {
        return Err("The hole is from 0 to 79 mm.".into());
    }
    if hollow && hole >= od {
        return Err("The hole is at least as wide as the outside diameter. Turn hollow off, or use a smaller hole.".into());
    }
    let (origin, turn) = place(solid, length * 0.5, 0.0, length);
    if hollow && hole > 0.0 && hole <= od - 0.4 {
        return Shape::primitive(&tube(origin, turn, od * 0.5, hole * 0.5, length));
    }
    Shape::primitive(&cylinder(origin, turn, od * 0.5, length))
}

fn shaft_fit(solid: &Solid) -> Result<lime_recipe::horology::Fit, String> {
    match solid.fit.as_deref().map(str::trim).map(|text| text.to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("sliding") => Ok(lime_recipe::horology::Fit::Sliding),
        Some("running") => Ok(lime_recipe::horology::Fit::Running),
        Some("press") => Ok(lime_recipe::horology::Fit::Press),
        Some(_) => Err("The fit is running, sliding, or press.".into()),
    }
}

fn build_shaft(solid: &Solid) -> Result<Shape, String> {
    let nominal = solid.diameter.unwrap_or(8.0);
    let length = if solid.height == 0.0 { 40.0 } else { solid.height };
    let allowance = solid.allowance.unwrap_or(0.1);
    if !in_range(length, 5.0, 300.0) {
        return Err("The length is from 5 to 300 mm.".into());
    }
    if !(allowance.is_finite() && (0.0..=0.5).contains(&allowance)) {
        return Err("The allowance is from 0 to 0.5 mm.".into());
    }
    let fit = shaft_fit(solid)?;
    // Shaft card covers over 0 to 30 mm (horology::shaft now extends to 50 mm for bearing seats).
    if !(nominal > 0.0 && nominal <= 30.0) {
        return Err("A printed shaft is only defined over 0 to 30 mm.".into());
    }
    let Some(diameter) = lime_recipe::horology::shaft(nominal, fit, allowance) else {
        return Err("A printed shaft is only defined over 0 to 30 mm.".into());
    };
    if !(2.0..=30.0).contains(&nominal) {
        return Err("A shaft's nominal diameter is from 2 to 30 mm.".into());
    }
    if diameter <= 0.0 {
        return Err("The allowance leaves no shaft.".into());
    }
    let (origin, turn) = place(solid, length * 0.5, 0.0, length);
    Shape::primitive(&cylinder(origin, turn, diameter * 0.5, length))
}

fn build_collar(solid: &Solid) -> Result<Shape, String> {
    let bore = solid.bore.unwrap_or(8.0);
    let od = solid.diameter.unwrap_or(14.0);
    let width = if solid.height == 0.0 { 6.0 } else { solid.height };
    let screw = solid.set_screw.unwrap_or(3.0);
    if !in_range(bore, 3.0, 25.0) {
        return Err("The bore is from 3 to 25 mm.".into());
    }
    if !in_range(od, 6.0, 40.0) {
        return Err("The outside diameter is from 6 to 40 mm.".into());
    }
    if od < bore + 2.0 {
        return Err(format!(
            "The outside diameter must be at least {} mm, 2 mm above the bore.",
            mm_up(bore + 2.0)
        ));
    }
    if !in_range(width, 3.0, 15.0) {
        return Err("The width is from 3 to 15 mm.".into());
    }
    if !in_range(screw, 2.0, 6.0) {
        return Err("The set screw is from 2 to 6 mm.".into());
    }
    // 0.5 mm of the width stays on each side of the screw: diameter ≤ width − 1.
    if screw > width - 1.0 {
        return Err(format!(
            "The set screw must be at most {} mm so 0.5 mm of the collar stays on each side.",
            mm_down(width - 1.0)
        ));
    }
    let centre_z = width * 0.5;
    let (origin, turn) = place(solid, centre_z, 0.0, width);
    let body = Shape::primitive(&tube(origin, turn, od * 0.5, bore * 0.5, width))?;
    // From the outer surface along −Y, through the wall and 0.2 mm into the bore.
    let depth = (od - bore) * 0.5 + OVERSHOOT_MM;
    let (screw_at, screw_turn) = pose_cylinder(
        solid,
        centre_z,
        [0.0, od * 0.5 - depth * 0.5, width * 0.5],
        [90.0, 0.0, 0.0],
        depth,
    );
    let opened = combine(
        body,
        c"cut",
        &cylinder(screw_at, screw_turn, screw * 0.5, depth),
    )?;
    // The slit is centred on −Y, opposite the set screw. It breaks the bore, the outside, and both side faces.
    let slit_y = (od - bore) * 0.5 + 2.0 * OVERSHOOT_MM;
    let slit_z = width + 2.0 * OVERSHOOT_MM;
    let slit = [0.6, slit_y, slit_z];
    let (slit_at, slit_turn) = pose_box(
        solid,
        centre_z,
        [0.0, -((od + bore) * 0.25), width * 0.5],
        slit,
    );
    combine(opened, c"cut", &block(slit_at, slit_turn, slit))
}

fn build_heat(solid: &Solid) -> Result<Shape, String> {
    let name = solid
        .article
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("RX-M3x5,7");
    let Some(row) = HEAT.iter().find(|row| row.article == name) else {
        return Err(format!("{name} is not in the Ruthex RX table."));
    };
    let min_od = row.d1 + 2.0 * row.w;
    let boss = solid.diameter.unwrap_or(min_od);
    let height = if solid.height == 0.0 { row.l } else { solid.height };
    let taper = solid.taper.unwrap_or(0.0);
    let allowance = solid.allowance.unwrap_or(0.0);
    if !(allowance.is_finite() && (0.0..=1.0).contains(&allowance)) {
        return Err("The allowance is from 0 to 1 mm.".into());
    }
    if !(taper.is_finite() && (0.0..=2.0).contains(&taper)) {
        return Err("The taper is from 0 to 2 mm.".into());
    }
    if !boss.is_finite() || boss > 1000.0 {
        return Err("The boss diameter is at most 1000 mm.".into());
    }
    // A boss under the sheet's minimum wall is named before the taper, which asks for a wider one.
    if boss < min_od - 1e-9 {
        return Err(format!(
            "The boss must be at least {} mm across, the insert's outside plus twice the minimum wall.",
            mm_up(min_od)
        ));
    }
    if !(height.is_finite() && height + 1e-9 >= row.l && height <= 40.0) {
        return Err(format!("The height is from {} to 40 mm.", mm_up(row.l)));
    }
    // Ruthex's minimum wall applies at the top too: the top diameter is the boss less the taper.
    let top = boss - taper;
    if top < min_od - 1e-9 {
        return Err(format!(
            "A taper of {} mm needs a boss at least {} mm across.",
            mm(taper),
            mm_up(min_od + taper)
        ));
    }
    let hole = row.d3 + allowance;
    if hole >= top - 1e-9 {
        return Err(format!(
            "A taper of {} mm needs a boss at least {} mm across.",
            mm(taper),
            mm_up(hole + taper)
        ));
    }
    let (origin, turn) = place(solid, height * 0.5, 0.0, height);
    let body = Shape::primitive(&cone(origin, turn, boss * 0.5, top * 0.5, height))?;
    let hole_h = height + 2.0 * OVERSHOOT_MM;
    let (hole_at, hole_turn) = place(solid, height * 0.5, -OVERSHOOT_MM, hole_h);
    combine(
        body,
        c"cut",
        &cylinder(hole_at, hole_turn, hole * 0.5, hole_h),
    )
}

fn cylinder(origin: [f64; 3], turn: [f64; 3], radius: f64, height: f64) -> Solid {
    Solid {
        primitive: Primitive::Cylinder,
        origin,
        radius,
        height,
        turn,
        ..Solid::default()
    }
}

fn hex_prism(origin: [f64; 3], turn: [f64; 3], across: f64, height: f64) -> Solid {
    Solid {
        primitive: Primitive::Polygon,
        origin,
        height,
        turn,
        sides: Some(6.0),
        across: Some(across),
        flats: Some(true),
        ..Solid::default()
    }
}

fn tube(origin: [f64; 3], turn: [f64; 3], outer: f64, inner: f64, height: f64) -> Solid {
    Solid {
        primitive: Primitive::Tube,
        origin,
        radius: outer,
        inner_radius: Some(inner),
        height,
        turn,
        ..Solid::default()
    }
}

fn combine(from: Shape, op: &std::ffi::CStr, tool: &Solid) -> Result<Shape, String> {
    let p = tool.numbers();
    Shape::made(|error| unsafe {
        lime_tree_boolean(
            from.raw(),
            op.as_ptr(),
            tool.primitive.name().as_ptr(),
            p.as_ptr(),
            0,
            error,
        )
    })
}

fn build_nut(solid: &Solid) -> Result<Shape, String> {
    let nominal = nominal_of(solid);
    let Some(row) = NUTS.iter().find(|row| row.nominal == nominal) else {
        return Err(missing(&nominal, Kind::Nut));
    };
    let allowance = allowance_of(solid)?;
    let m = table_height(solid.height)?.unwrap_or(row.m);
    let hole = row.drill + allowance;
    // The wall check comes before the 0-to-1 range, so an allowance that opens the hex says so.
    if hole >= row.s {
        return Err("The allowance leaves no wall on this nut.".into());
    }
    if allowance > 1.0 {
        return Err("The allowance is from 0 to 1 mm.".into());
    }
    let centre_z = m * 0.5;
    let (origin, turn) = place(solid, centre_z, 0.0, m);
    let body = Shape::primitive(&hex_prism(origin, turn, row.s, m))?;
    let hole_h = m + 2.0 * OVERSHOOT_MM;
    let (hole_at, hole_turn) = place(solid, centre_z, -OVERSHOOT_MM, hole_h);
    combine(
        body,
        c"cut",
        &cylinder(hole_at, hole_turn, hole * 0.5, hole_h),
    )
}

fn build_socket(solid: &Solid) -> Result<Shape, String> {
    let nominal = nominal_of(solid);
    let Some(row) = SOCKETS.iter().find(|row| row.nominal == nominal) else {
        return Err(missing(&nominal, Kind::Socket));
    };
    let length = length_of(solid, 25.0)?;
    let from_height = table_height(solid.height)?;
    let from_field = override_mm(solid.head_height, "head height")?;
    let k = match (from_height, from_field) {
        (Some(a), Some(b)) if (a - b).abs() > 1e-9 => {
            return Err("Give the socket's head height once.".into());
        }
        (Some(a), _) => a,
        (None, Some(a)) => a,
        (None, None) => row.k,
    };
    let dk = override_mm(solid.head_diameter, "head diameter")?.unwrap_or(row.dk);
    let t = override_mm(solid.socket_depth, "socket depth")?.unwrap_or(row.t);
    if t >= k {
        return Err("The socket depth must be less than the head height.".into());
    }
    let centre_z = (k - length) * 0.5;
    let (head_at, head_turn) = place(solid, centre_z, 0.0, k);
    let head = Shape::primitive(&cylinder(head_at, head_turn, dk * 0.5, k))?;
    // The pocket starts at z = k − t and runs up through the top face. It does not start at z = k.
    let pocket_h = t + OVERSHOOT_MM;
    let (pocket_at, pocket_turn) = place(solid, centre_z, k - t, pocket_h);
    let opened = combine(
        head,
        c"cut",
        &hex_prism(pocket_at, pocket_turn, row.s, pocket_h),
    )?;
    if length == 0.0 {
        return Ok(opened);
    }
    let (shank_at, shank_turn) = place(solid, centre_z, -length, length);
    combine(
        opened,
        c"fuse",
        &cylinder(shank_at, shank_turn, row.major * 0.5, length),
    )
}

fn build_hex(solid: &Solid) -> Result<Shape, String> {
    let nominal = nominal_of(solid);
    let Some(row) = HEXES.iter().find(|row| row.nominal == nominal) else {
        return Err(missing(&nominal, Kind::Hex));
    };
    let length = length_of(solid, 20.0)?;
    let k = table_height(solid.height)?.unwrap_or(row.k);
    let centre_z = (k - length) * 0.5;
    let (head_at, head_turn) = place(solid, centre_z, 0.0, k);
    let head = Shape::primitive(&hex_prism(head_at, head_turn, row.s, k))?;
    if length == 0.0 {
        return Ok(head);
    }
    let (shank_at, shank_turn) = place(solid, centre_z, -length, length);
    combine(
        head,
        c"fuse",
        &cylinder(shank_at, shank_turn, row.major * 0.5, length),
    )
}

fn build_washer(solid: &Solid) -> Result<Shape, String> {
    let nominal = nominal_of(solid);
    let Some(row) = WASHERS.iter().find(|row| row.nominal == nominal) else {
        return Err(missing(&nominal, Kind::Washer));
    };
    let allowance = allowance_of(solid)?;
    let h = table_height(solid.height)?.unwrap_or(row.h);
    let inner = (row.d1 + allowance) * 0.5;
    let outer = row.d2 * 0.5;
    if inner >= outer {
        return Err("The allowance leaves no wall on this washer.".into());
    }
    if allowance > 1.0 {
        return Err("The allowance is from 0 to 1 mm.".into());
    }
    let (origin, turn) = place(solid, h * 0.5, 0.0, h);
    Shape::primitive(&tube(origin, turn, outer, inner, h))
}

/// Outside radius of a GT2 pulley: `(teeth · 2 / π − 0.508) / 2`.
fn gt2_radius(teeth: f64) -> f64 {
    (teeth * 2.0 / std::f64::consts::PI - 0.508) * 0.5
}

fn gt2_teeth(solid: &Solid) -> Result<i32, String> {
    let teeth = solid.teeth.unwrap_or(20.0);
    if !teeth.is_finite() || (teeth - teeth.round()).abs() > 1e-9 {
        return Err("The teeth are a whole number from 12 to 60.".into());
    }
    let count = teeth.round() as i32;
    if !(12..=60).contains(&count) {
        return Err("A GT2 pulley takes 12 to 60 teeth.".into());
    }
    Ok(count)
}

/// A cylinder of radius `R` with one rectangular groove per tooth and a round bore.
/// The groove box spans `R − 0.75` to `R + 0.2`, so the overshoot leaves the part and the cut stays 0.75 deep.
fn build_gt2(solid: &Solid) -> Result<Shape, String> {
    let teeth = gt2_teeth(solid)?;
    let width = if solid.height == 0.0 { 6.0 } else { solid.height };
    if !in_range(width, 4.0, 15.0) {
        return Err("The belt width is from 4 to 15 mm.".into());
    }
    let bore = solid.bore.unwrap_or(5.0);
    if !in_range(bore, 3.0, 20.0) {
        return Err("The bore is from 3 to 20 mm.".into());
    }
    let radius = gt2_radius(f64::from(teeth));
    let limit = 2.0 * (radius - GT2_DEPTH_MM - 1.0);
    if bore > limit + 1e-9 {
        return Err(format!(
            "The bore is at most {} mm on {teeth} teeth, so 1 mm stays inside the grooves.",
            mm(tenth_down(limit))
        ));
    }
    let centre_z = width * 0.5;
    let (origin, turn) = place(solid, centre_z, 0.0, width);
    let mut body = Shape::primitive(&tube(origin, turn, radius, bore * 0.5, width))?;
    let radial = GT2_DEPTH_MM + OVERSHOOT_MM;
    let axial = width + 2.0 * OVERSHOOT_MM;
    let size = [radial, GT2_TANGENT_MM, axial];
    let centre_r = radius - GT2_DEPTH_MM * 0.5 + OVERSHOOT_MM * 0.5;
    for i in 0..teeth {
        let angle = 360.0 * f64::from(i) / f64::from(teeth);
        let rad = angle.to_radians();
        let local_mid = [centre_r * rad.cos(), centre_r * rad.sin(), width * 0.5];
        let (at, groove_turn) = pose_box_turned(solid, centre_z, local_mid, [0.0, 0.0, angle], size);
        body = combine(body, c"cut", &block(at, groove_turn, size))?;
    }
    Ok(body)
}

/// 0 is the default. Any other entry is the size the caller asked for.
fn axis_or(value: f64, default: f64) -> f64 {
    if value == 0.0 { default } else { value }
}

fn whole_count(value: f64) -> Option<i32> {
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= i32::MAX as f64 {
        Some(value as i32)
    } else {
        None
    }
}

enum HoleChoice {
    Screw(f64),
    Free,
}

fn hole_choice(solid: &Solid) -> Result<HoleChoice, String> {
    let text = solid
        .hole_for
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("M4");
    if text == "free" {
        return Ok(HoleChoice::Free);
    }
    if let Some(row) = CLEARANCE.iter().find(|row| row.nominal == text) {
        return Ok(HoleChoice::Screw(row.hole));
    }
    Err("Hole for is M3, M4, M5, M6, M8, M10, M12, M16, M20, M24, or free.".into())
}

fn drilled(solid: &Solid, choice: HoleChoice) -> Result<f64, String> {
    match choice {
        HoleChoice::Free => {
            if solid.allowance.is_some() {
                return Err("A free diameter has no allowance; it is the hole's size.".into());
            }
            let diameter = solid.bore.unwrap_or(4.7);
            if !in_range(diameter, 2.0, 30.0) {
                return Err("The free diameter is from 2 to 30 mm.".into());
            }
            Ok(diameter)
        }
        HoleChoice::Screw(clearance) => {
            if solid.bore.is_some() {
                return Err("A screw's hole comes from the clearance table.".into());
            }
            let allowance = solid.allowance.unwrap_or(0.2);
            if !(allowance.is_finite() && (0.0..=1.0).contains(&allowance)) {
                return Err("The allowance is from 0 to 1 mm.".into());
            }
            Ok(clearance + allowance)
        }
    }
}

fn count_of(value: Option<f64>, default: i32, max: i32, sentence: &str) -> Result<i32, String> {
    let n = match value {
        None => default,
        Some(raw) => match whole_count(raw) {
            Some(n) => n,
            None => return Err(sentence.into()),
        },
    };
    if (0..=max).contains(&n) { Ok(n) } else { Err(sentence.into()) }
}

fn plate_walls(n: i32, d: f64, width: f64, depth: f64, pitch: f64) -> Result<(), String> {
    if n <= 0 {
        return Ok(());
    }
    if pitch > 0.0 {
        let max_p = width.min(depth) - d - 2.0;
        if pitch > max_p + 1e-9 {
            return Err(format!(
                "The pitch circle is at most {} mm on this plate.",
                mm_down(max_p)
            ));
        }
        if n >= 2 {
            let min_p = (d + 1.0) / (std::f64::consts::PI / n as f64).sin();
            if pitch + 1e-9 < min_p {
                return Err(format!(
                    "{} holes of {} mm need a pitch circle of at least {} mm.",
                    n,
                    mm(d),
                    mm_up(min_p)
                ));
            }
        }
        return Ok(());
    }
    let inset = 8.0_f64.max(d);
    if n == 1 {
        if width + 1e-9 < d + 2.0 {
            return Err(format!(
                "A {} mm hole needs a plate at least {} mm wide.",
                mm(d),
                mm_up(d + 2.0)
            ));
        }
        if depth + 1e-9 < d + 2.0 {
            return Err(format!(
                "A {} mm hole needs a plate at least {} mm deep.",
                mm(d),
                mm_up(d + 2.0)
            ));
        }
        return Ok(());
    }
    let k = (n + 1) / 2;
    if k >= 2 {
        let need = 2.0 * inset + (k as f64 - 1.0) * (d + 1.0);
        if width + 1e-9 < need {
            return Err(format!(
                "{} holes of {} mm in a row need a plate at least {} mm wide.",
                k,
                mm(d),
                mm_up(need)
            ));
        }
    } else if width + 1e-9 < d + 2.0 {
        return Err(format!(
            "A {} mm hole needs a plate at least {} mm wide.",
            mm(d),
            mm_up(d + 2.0)
        ));
    }
    let need = 2.0 * inset + d + 1.0;
    if depth + 1e-9 < need {
        return Err(format!(
            "Two rows of {} mm holes need a plate at least {} mm deep.",
            mm(d),
            mm_up(need)
        ));
    }
    Ok(())
}

fn bracket_walls(n: i32, d: f64, leg: f64, width: f64, thickness: f64) -> Result<(), String> {
    if n <= 0 {
        return Ok(());
    }
    let need = n as f64 * (d + 2.0) + thickness;
    if leg + 1e-9 < need {
        return Err(format!(
            "{} holes of {} mm need legs of at least {} mm.",
            n,
            mm(d),
            mm_up(need)
        ));
    }
    if width + 1e-9 < d + 2.0 {
        return Err(format!(
            "A {} mm hole needs the bracket at least {} mm wide.",
            mm(d),
            mm_up(d + 2.0)
        ));
    }
    Ok(())
}

fn row_at(k: i32, y: f64, x0: f64, x1: f64, out: &mut Vec<[f64; 2]>) {
    if k <= 0 {
        return;
    }
    if k == 1 {
        out.push([0.0, y]);
        return;
    }
    for i in 0..k {
        let t = i as f64 / (k as f64 - 1.0);
        out.push([x0 + (x1 - x0) * t, y]);
    }
}

fn plate_centres(n: i32, width: f64, depth: f64, d: f64, pitch: f64) -> Vec<[f64; 2]> {
    if n <= 0 {
        return Vec::new();
    }
    if pitch > 0.0 {
        let radius = pitch * 0.5;
        return (0..n)
            .map(|i| {
                let angle = 2.0 * std::f64::consts::PI * i as f64 / n as f64;
                [radius * angle.cos(), radius * angle.sin()]
            })
            .collect();
    }
    if n == 1 {
        return vec![[0.0, 0.0]];
    }
    let inset = 8.0_f64.max(d);
    let y = depth * 0.5 - inset;
    let x0 = -(width * 0.5 - inset);
    let x1 = width * 0.5 - inset;
    let mut out = Vec::new();
    row_at((n + 1) / 2, y, x0, x1, &mut out);
    row_at(n / 2, -y, x0, x1, &mut out);
    out
}

fn cells(n: i32, start: f64, end: f64) -> Vec<f64> {
    let span = end - start;
    (0..n)
        .map(|i| start + span * (i as f64 + 0.5) / n as f64)
        .collect()
}

fn cut_hole(
    body: Shape,
    solid: &Solid,
    centre_z: f64,
    local_mid: [f64; 3],
    local_turn: [f64; 3],
    height: f64,
    diameter: f64,
) -> Result<Shape, String> {
    let (at, turn) = pose_cylinder(solid, centre_z, local_mid, local_turn, height);
    combine(body, c"cut", &cylinder(at, turn, diameter * 0.5, height))
}

fn build_plate(solid: &Solid) -> Result<Shape, String> {
    let width = axis_or(solid.size[0], 80.0);
    let depth = axis_or(solid.size[1], 60.0);
    let thickness = axis_or(solid.size[2], 4.0);
    if !in_range(width, 30.0, 250.0) {
        return Err("The width is from 30 to 250 mm.".into());
    }
    if !in_range(depth, 20.0, 200.0) {
        return Err("The depth is from 20 to 200 mm.".into());
    }
    if !in_range(thickness, 2.0, 15.0) {
        return Err("The thickness is from 2 to 15 mm.".into());
    }
    let choice = hole_choice(solid)?;
    let n = count_of(solid.holes, 4, 12, "The hole count is from 0 to 12.")?;
    let pitch = solid.pitch_circle.unwrap_or(0.0);
    if !in_range(pitch, 0.0, 200.0) {
        return Err("The pitch circle is from 0 to 200 mm.".into());
    }
    let diameter = drilled(solid, choice)?;
    plate_walls(n, diameter, width, depth, pitch)?;
    let centre_z = thickness * 0.5;
    let (origin, turn) = pose_box(solid, centre_z, [0.0, 0.0, centre_z], [width, depth, thickness]);
    let mut body = Shape::primitive(&block(origin, turn, [width, depth, thickness]))?;
    let hole_h = thickness + 2.0 * OVERSHOOT_MM;
    for [x, y] in plate_centres(n, width, depth, diameter, pitch) {
        body = cut_hole(body, solid, centre_z, [x, y, centre_z], [0.0, 0.0, 0.0], hole_h, diameter)?;
    }
    Ok(body)
}

fn build_bracket(solid: &Solid) -> Result<Shape, String> {
    let leg = axis_or(solid.size[0], 40.0);
    let width = axis_or(solid.size[1], 30.0);
    let thickness = axis_or(solid.size[2], 3.0);
    if !in_range(thickness, 1.5, 10.0) {
        return Err("The thickness is from 1.5 to 10 mm.".into());
    }
    // A thickness inside its range that is still at least the leg names that limit, even when the leg is short.
    if thickness >= leg {
        return Err("The thickness must be less than the leg.".into());
    }
    if !in_range(leg, 15.0, 120.0) {
        return Err("The leg is from 15 to 120 mm.".into());
    }
    if !in_range(width, 10.0, 80.0) {
        return Err("The width is from 10 to 80 mm.".into());
    }
    let choice = hole_choice(solid)?;
    let n = count_of(solid.holes, 2, 4, "The holes per leg are from 0 to 4.")?;
    let diameter = drilled(solid, choice)?;
    bracket_walls(n, diameter, leg, width, thickness)?;
    let centre_z = leg * 0.5;
    let (base_at, base_turn) = pose_box(solid, centre_z, [0.0, 0.0, thickness * 0.5], [leg, width, thickness]);
    let base = Shape::primitive(&block(base_at, base_turn, [leg, width, thickness]))?;
    let upright = [thickness, width, leg];
    let (up_at, up_turn) = pose_box(
        solid,
        centre_z,
        [leg * 0.5 - thickness * 0.5, 0.0, leg * 0.5],
        upright,
    );
    let mut body = combine(base, c"fuse", &block(up_at, up_turn, upright))?;
    if n == 0 {
        return Ok(body);
    }
    let hole_h = thickness + 2.0 * OVERSHOOT_MM;
    for x in cells(n, -leg * 0.5, leg * 0.5 - thickness) {
        body = cut_hole(body, solid, centre_z, [x, 0.0, thickness * 0.5], [0.0, 0.0, 0.0], hole_h, diameter)?;
    }
    for z in cells(n, thickness, leg) {
        body = cut_hole(
            body,
            solid,
            centre_z,
            [leg * 0.5 - thickness * 0.5, 0.0, z],
            [0.0, -90.0, 0.0],
            hole_h,
            diameter,
        )?;
    }
    Ok(body)
}

/// One revolve about Z: the bore, the flat ends of the rim, and `n` trapezoidal ISO 4183 grooves.
fn build_v(solid: &Solid) -> Result<Shape, String> {
    let name = solid
        .section
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("SPZ");
    let Some(row) = V_ROWS.iter().find(|row| row.section == name) else {
        return Err("The V pulley takes SPZ, SPA, SPB or SPC.".into());
    };
    let raw_grooves = solid.grooves.unwrap_or(1.0);
    if !raw_grooves.is_finite() || (raw_grooves - raw_grooves.round()).abs() > 1e-9 {
        return Err("The grooves are a whole number from 1 to 6.".into());
    }
    let grooves = raw_grooves.round() as i32;
    if !(1..=6).contains(&grooves) {
        return Err("A V pulley takes 1 to 6 grooves.".into());
    }
    let dd = solid.diameter.unwrap_or(row.dd_default);
    if !dd.is_finite() || dd > 400.0 {
        return Err("The datum diameter is at most 400 mm.".into());
    }
    let min_dd = 2.0 * (row.h + 2.0 + 1.5);
    if dd + 1e-9 < min_dd {
        return Err(format!(
            "An {} pulley needs a datum diameter of at least {} mm.",
            row.section,
            mm_up(min_dd)
        ));
    }
    let bore = solid.bore.unwrap_or(8.0);
    if !bore.is_finite() || bore < 3.0 - 1e-9 {
        return Err("The bore is at least 3 mm.".into());
    }
    let max_bore = 2.0 * (dd * 0.5 - row.h - 2.0);
    if bore > max_bore + 1e-9 {
        return Err(format!(
            "The bore is at most {} mm on this pulley, so 2 mm stays under the grooves.",
            mm_down(max_bore)
        ));
    }
    let alpha_deg: f64 = if dd <= row.dd_break { 34.0 } else { 38.0 };
    let tan_half = (alpha_deg * 0.5).to_radians().tan();
    let r_out = dd * 0.5 + row.c;
    let r_bot = dd * 0.5 - row.h;
    let r_bore = bore * 0.5;
    let width = 2.0 * row.f + f64::from(grooves - 1) * row.e;
    let half_top = row.bw * 0.5 + row.c * tan_half;
    let half_bot = row.bw * 0.5 - row.h * tan_half;
    let centre_z = width * 0.5;
    let mut profile: Vec<[f64; 2]> = Vec::with_capacity(4 + 4 * grooves as usize);
    profile.push([r_bore, -centre_z]);
    profile.push([r_out, -centre_z]);
    for k in 0..grooves {
        let zk = row.f + f64::from(k) * row.e - centre_z;
        profile.push([r_out, zk - half_top]);
        profile.push([r_bot, zk - half_bot]);
        profile.push([r_bot, zk + half_bot]);
        profile.push([r_out, zk + half_top]);
    }
    profile.push([r_out, centre_z]);
    profile.push([r_bore, centre_z]);
    let plane_origin = [solid.origin[0], solid.origin[1], solid.origin[2] + centre_z];
    let plane_turn = euler_of(mat_mul(turn_matrix(solid.turn), turn_matrix([90.0, 0.0, 0.0])));
    Shape::feature(&Op::Revolve {
        op: BooleanOp::Fuse,
        origin: plane_origin,
        turn: plane_turn,
        profile,
        axis_origin: Some([0.0, 0.0]),
        axis_dir: Some([0.0, 1.0]),
        angle_deg: Some(360.0),
        smooth: false,
        corners: Vec::new(),
        loops: Vec::new(),
    })
}

fn trim_num(v: f64) -> String {
    let clean = (v * 1e6).round() / 1e6;
    format!("{clean}")
}

/// Compression spring (docs/plan-spring.md §2, option B): centreline on a cylinder swept with CorrectedFrenet.
fn build_spring(solid: &Solid) -> Result<Shape, String> {
    let wire = solid.wire.unwrap_or(1.0);
    if !wire.is_finite() || wire <= 0.0 {
        return Err("The wire diameter must be above 0 mm.".into());
    }
    let diameter = solid.diameter.unwrap_or(10.0);
    if !diameter.is_finite() || diameter <= 0.0 {
        return Err("The mean coil diameter must be above 0 mm.".into());
    }
    if diameter + 1e-9 < 1.5 * wire {
        return Err(
            "The mean coil diameter must be at least 1.5 times the wire diameter, or the coil closes on its own axis."
                .into(),
        );
    }
    let ends_str = solid
        .ends
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("closed-ground");
    let (ends_code, ends_label) = match ends_str {
        "open" => (0, "open ends"),
        "closed" => (1, "closed ends"),
        "closed-ground" => (2, "closed, ground ends"),
        _ => return Err("Spring ends are open, closed, or closed-ground.".into()),
    };
    let hand_str = solid
        .hand
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("right");
    let left_hand = match hand_str {
        "right" => 0,
        "left" => 1,
        _ => return Err("Spring hand is right or left.".into()),
    };
    let coils = solid.coils.unwrap_or(6.0);
    if !coils.is_finite() || coils <= 0.0 {
        return Err("The coil count must be above 0.".into());
    }
    if coils > 100.0 + 1e-9 {
        return Err("A spring takes at most 100 coils.".into());
    }
    let active = if ends_code == 0 { coils } else { coils - 2.0 };
    if active + 1e-9 < 1.0 {
        return Err("A spring needs at least 1 active coil.".into());
    }
    let solid_height = if ends_code == 2 {
        coils * wire
    } else {
        (coils + 1.0) * wire
    };
    let default_pitch = (diameter / 3.0).max(wire * 1.25);
    let default_free = match ends_code {
        0 => active * default_pitch + wire,
        1 => active * default_pitch + 3.0 * wire,
        _ => active * default_pitch + 2.0 * wire,
    };
    let free_length = solid.free_length.unwrap_or(default_free);
    if !free_length.is_finite() || free_length <= solid_height + 1e-9 {
        return Err(format!(
            "{} coils of {} mm wire with {} are solid at {:.2} mm: give a free length above that.",
            trim_num(coils),
            trim_num(wire),
            ends_label,
            solid_height
        ));
    }
    let free_pitch = match ends_code {
        0 => (free_length - wire) / active,
        1 => (free_length - 3.0 * wire) / active,
        _ => (free_length - 2.0 * wire) / active,
    };
    let alpha = (free_pitch / (std::f64::consts::PI * diameter)).atan();
    let free_gap = free_pitch - wire / alpha.cos();
    let ratio = wire / (std::f64::consts::PI * diameter);
    let min_clear_pitch = wire / (1.0 - ratio * ratio).sqrt();
    let min_clear_length = match ends_code {
        0 => active * min_clear_pitch + wire,
        1 => active * min_clear_pitch + 3.0 * wire,
        _ => active * min_clear_pitch + 2.0 * wire,
    };
    if free_gap <= 1e-9 {
        return Err(format!(
            "At {free_length:.2} mm the tilted coils overlap: give a free length above {:.2} mm.",
            (min_clear_length * 100.0).ceil() / 100.0
        ));
    }
    let helix_deg = alpha.to_degrees();
    if helix_deg > 30.0 + 1e-9 {
        return Err(format!(
            "The helix angle at the free length is {helix_deg:.1}°, above 30°: give a shorter free length, more coils, or a larger diameter."
        ));
    }
    if let Some(rate) = solid.rate {
        if !rate.is_finite() || rate <= 0.0 {
            return Err("The spring rate must be above 0 N/mm.".into());
        }
    }
    let length = match solid.print_length {
        None => free_length,
        Some(len) => {
            if !len.is_finite() || len <= solid_height + 1e-9 {
                return Err(format!(
                    "The print length must be above the solid height ({solid_height:.2} mm)."
                ));
            }
            if len > free_length + 1e-9 {
                return Err(format!(
                    "The print length cannot be longer than the free length ({free_length:.2} mm)."
                ));
            }
            let print_pitch = match ends_code {
                0 => (len - wire) / active,
                1 => (len - 3.0 * wire) / active,
                _ => (len - 2.0 * wire) / active,
            };
            let print_alpha = (print_pitch / (std::f64::consts::PI * diameter)).atan();
            if print_pitch - wire / print_alpha.cos() <= 1e-9 {
                return Err(format!(
                    "At {len:.2} mm the tilted coils overlap: give a print length above {:.2} mm.",
                    (min_clear_length * 100.0).ceil() / 100.0
                ));
            }
            len
        }
    };
    Shape::made(|error| unsafe {
        lime_tree_spring(
            wire,
            diameter,
            coils,
            ends_code,
            left_hand,
            length,
            solid.origin.as_ptr(),
            solid.turn.as_ptr(),
            error,
        )
    })
}

/// One row of the shared bearing table (`crates/lime-model-occt/data/bearings.json`, docs/plan-bearings.md §2 B2).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BearingRow {
    name: String,
    /// "ball" or "roller" (§13 B12).
    rolling: String,
    /// The roller forms this size is made in (nu, nj, nup, n). Empty for a ball row.
    #[serde(default)]
    #[allow(dead_code)]
    forms: Vec<String>,
    bore: f64,
    outer: f64,
    width: f64,
    #[serde(default)]
    open_width: Option<f64>,
    element_count: i32,
    element_diameter: f64,
    /// Roller length Lw, mm. Roller rows only.
    #[serde(default)]
    element_length: Option<f64>,
    #[serde(default)]
    cup_wall: Option<f64>,
    /// Which raceway diameter the catalogue prints: "F" (inner) or "E" (outer). Roller rows only.
    #[serde(default)]
    raceway: Option<String>,
    /// That raceway diameter as printed, mm: it sets the pitch circle, Dm = E − Dw or F + Dw.
    #[serde(default)]
    raceway_diameter: Option<f64>,
    /// Columns the catalogue does not publish, derived as §13 B12 says.
    #[serde(default)]
    #[allow(dead_code)]
    derived: Vec<String>,
    #[allow(dead_code)]
    source: String,
}

fn bearing_table() -> &'static [BearingRow] {
    static TABLE: OnceLock<Vec<BearingRow>> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("../../data/bearings.json"))
            .expect("valid crates/lime-model-occt/data/bearings.json")
    })
}

/// Exact ring profile layout shared between `build_bearing` and kernel↔TS verification tests.
#[derive(Clone, Copy, Debug)]
struct BearingRingLayout {
    r_bore: f64,
    r_out: f64,
    r_in_bot: f64,
    r_out_bot: f64,
    r_in_sh: f64,
    r_out_sh: f64,
    dz_in: f64,
    dz_out: f64,
    chamfer: f64,
    half_w: f64,
}

struct BearingCageLayout {
    r_in: f64,
    r_out: f64,
    z_lo: f64,
    z_hi: f64,
    pocket_r: f64,
}

fn bearing_cage_layout(lay: &BearingRingLayout, width: f64, ball_d: f64, has_shields: bool) -> Option<BearingCageLayout> {
    if lay.r_out_sh - lay.r_in_sh <= 0.3 {
        return None;
    }
    let shield_t = (0.06 * width).clamp(0.2, 0.5);
    let cage_t = (0.16 * ball_d).clamp(0.18, 0.7).min((lay.r_out_sh - lay.r_in_sh) * 0.45);
    let ball_r = ball_d * 0.5;
    let pocket_r = ball_r + 0.05;
    let max_z = lay.half_w - if has_shields { shield_t + 0.08 } else { 0.08 };
    let crown_extra = (0.08 * ball_d).clamp(0.20, 0.45);
    let z_hi = (pocket_r + crown_extra).min(max_z);
    let z_lo = (-0.30 * ball_d).max(-max_z);
    if z_hi > pocket_r + 0.08 && cage_t > 0.15 {
        let pitch_r = (lay.r_bore + lay.r_out) * 0.5;
        Some(BearingCageLayout {
            r_in: pitch_r - cage_t * 0.5,
            r_out: pitch_r + cage_t * 0.5,
            z_lo,
            z_hi,
            pocket_r,
        })
    } else {
        None
    }
}

/// Minimum surface-to-surface gap between neighbouring elements in a print-in-place bearing (two beads), mm.
const PRINT_ELEMENT_GAP_MM: f64 = 0.8;
/// Minimum rolling-element diameter for print-in-place balls and rollers, mm (§4 B9, §13 B14).
const PRINT_MIN_ELEMENT_D_MM: f64 = 3.0;

/// Largest number of elements of diameter `elem_d` on pitch diameter `pitch_d` keeping at least 0.8 mm between neighbours.
fn max_print_elements(pitch_d: f64, elem_d: f64) -> i32 {
    let ratio = (elem_d + PRINT_ELEMENT_GAP_MM) / pitch_d;
    if !ratio.is_finite() || ratio >= 1.0 {
        return 0;
    }
    (std::f64::consts::PI / ratio.asin()).floor() as i32
}

/// Validate `clearance` against `variant`: refused on "reference", required in 0.05..=0.5 mm on "print".
fn validate_bearing_clearance(variant: &str, clearance: Option<f64>) -> Result<f64, String> {
    if variant == "reference" {
        if clearance.is_some() {
            return Err("Reference bearings have zero radial clearance; clearance is for the print variant.".into());
        }
        return Ok(0.0);
    }
    let Some(c) = clearance else {
        return Err("Give a clearance: the fit coupon sets the print default (milestone 6).".into());
    };
    if !c.is_finite() || !(0.05..=0.5).contains(&c) {
        return Err("Bearing clearance must be between 0.05 and 0.5 mm.".into());
    }
    Ok(c)
}

/// Print-in-place ball ring profile (§4 B9): concentric raceway arcs of radius `Dw/2 + clearance`
/// with capturing lips whose edges sit `0.15·Dw` inside the pitch circle on each ring's side.
fn print_ball_ring_layout(
    bore: f64,
    outer: f64,
    width: f64,
    ball_d: f64,
    clearance: f64,
) -> Result<BearingRingLayout, String> {
    let r_bore = bore * 0.5;
    let r_out = outer * 0.5;
    let pitch_r = (bore + outer) * 0.25;
    let ball_r = ball_d * 0.5;
    let rg = ball_r + clearance;
    let r_in_bot = pitch_r - rg;
    let r_out_bot = pitch_r + rg;
    let lip_inset = 0.15 * ball_d;
    let r_in_sh = pitch_r - lip_inset;
    let r_out_sh = pitch_r + lip_inset;
    let half_w = width * 0.5;
    let chamfer = (0.04 * width)
        .clamp(0.1, 0.3)
        .min((r_in_sh - r_bore) * 0.2)
        .min((r_out - r_out_sh) * 0.2)
        .min(width * 0.12);
    let dz = (rg * rg - lip_inset * lip_inset).max(0.01).sqrt();
    let max_dz = half_w - chamfer - 0.08;
    if dz > max_dz {
        return Err(format!(
            "Printed balls of {ball_d:.3} mm with {clearance:.2} mm clearance leave no capturing lip in {width:.1} mm width."
        ));
    }
    Ok(BearingRingLayout {
        r_bore,
        r_out,
        r_in_bot,
        r_out_bot,
        r_in_sh,
        r_out_sh,
        dz_in: dz,
        dz_out: dz,
        chamfer,
        half_w,
    })
}

fn bearing_ring_layout(bore: f64, outer: f64, width: f64, ball_d: f64) -> BearingRingLayout {
    let r_bore = bore * 0.5;
    let r_out = outer * 0.5;
    let pitch_r = (bore + outer) * 0.25;
    let ball_r = ball_d * 0.5;
    let rg = 0.52 * ball_d;
    let r_in_bot = pitch_r - ball_r;
    let r_out_bot = pitch_r + ball_r;
    let r_g_in = r_in_bot + rg;
    let r_g_out = r_out_bot - rg;

    // Shoulder height ~0.2 * db above groove bottom on each ring (rings never touch each other).
    let mut r_in_sh = (r_in_bot + 0.20 * ball_d).min(pitch_r - 0.15 * ball_d);
    let mut r_out_sh = (r_out_bot - 0.20 * ball_d).max(pitch_r + 0.15 * ball_d);
    let half_w = width * 0.5;
    let chamfer = (0.04 * width)
        .clamp(0.1, 0.3)
        .min((r_in_sh - r_bore) * 0.2)
        .min((r_out - r_out_sh) * 0.2)
        .min(width * 0.12);

    let max_dz = (half_w - chamfer - 0.08).max(0.15);
    let dr_in = (r_g_in - r_in_sh).max(0.0);
    let dz_in = (rg * rg - dr_in * dr_in).max(0.01).sqrt().min(max_dz);
    r_in_sh = r_g_in - (rg * rg - dz_in * dz_in).max(0.0).sqrt();

    let dr_out = (r_out_sh - r_g_out).max(0.0);
    let dz_out = (rg * rg - dr_out * dr_out).max(0.01).sqrt().min(max_dz);
    r_out_sh = r_g_out + (rg * rg - dz_out * dz_out).max(0.0).sqrt();

    BearingRingLayout {
        r_bore,
        r_out,
        r_in_bot,
        r_out_bot,
        r_in_sh,
        r_out_sh,
        dz_in,
        dz_out,
        chamfer,
        half_w,
    }
}

/// The seat housing cut tool (docs/plan-bearings.md §5 B8) when `solid` asks for one: a pocket Ø(D + ISO 286 fit
/// clearance + allowance) × W deep, fused with a coaxial through bore of Ø = min(inner land Ø + 1 mm, D − 1 mm) that
/// clears the inner ring. None when no seat is asked for.
fn bearing_seat_tool(solid: &Solid, outer: f64, width: f64, inner_land_d: f64) -> Result<Option<Shape>, String> {
    let Some(seat_raw) = solid.seat.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let fit = match seat_raw {
        "running" => lime_recipe::horology::Fit::Running,
        "sliding" => lime_recipe::horology::Fit::Sliding,
        "press" => lime_recipe::horology::Fit::Press,
        _ => return Err("Bearing seat fit is running, sliding, or press.".into()),
    };
    let allowance = solid.allowance.unwrap_or(0.0);
    if !allowance.is_finite() || !(0.0..=1.0).contains(&allowance) {
        return Err("Bearing seat allowance must be between 0 and 1 mm.".into());
    }
    let Some(pocket_d) = lime_recipe::horology::hole(outer, fit, allowance) else {
        return Err("Bearing seat fit covers outer diameters up to 50 mm.".into());
    };
    let through_d = (inner_land_d + 1.0).min(outer - 1.0);
    let ext = (width * 6.0).max(60.0);
    // A cylinder turns about its own middle. Reaching `ext` past the pocket both ways along the unturned Z keeps the two
    // middles together, so the same turn leaves them on one axis.
    let through_origin = [solid.origin[0], solid.origin[1], solid.origin[2] - ext];
    let pocket = Shape::primitive(&cylinder(solid.origin, solid.turn, pocket_d * 0.5, width))?;
    combine(
        pocket,
        c"fuse",
        &cylinder(through_origin, solid.turn, through_d * 0.5, width + 2.0 * ext),
    )
    .map(Some)
}

/// Reference deep-groove ball bearing (docs/plan-bearings.md §2 B3):
/// separate solids (inner ring, outer ring, N balls, optional shields and one-piece crown cage)
/// combined into one multi-solid `TopoDS_Compound` without fusing balls to rings.
fn build_bearing(solid: &Solid) -> Result<Shape, String> {
    let rolling = solid
        .rolling
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("ball");
    match rolling {
        "ball" => {}
        "roller" => return build_roller_bearing(solid),
        "needle" => return build_needle_bearing(solid),
        _ => return Err("Bearing rolling element is ball, roller, or needle.".into()),
    }
    if text_set(&solid.form) {
        return Err("form is for roller and needle bearings.".into());
    }
    if solid.element_length.is_some() {
        return Err("elementLength is for roller and needle bearings.".into());
    }
    let variant = solid
        .variant
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("reference");
    let is_print = match variant {
        "reference" => false,
        "print" => true,
        _ => return Err("Bearing variant is reference or print.".into()),
    };
    let clearance = validate_bearing_clearance(variant, solid.clearance)?;
    let shields_str = solid
        .shields
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("none");
    let has_shields = match shields_str {
        "none" => false,
        "both" => true,
        _ => return Err("Bearing shields are none or both.".into()),
    };
    if is_print && has_shields {
        return Err("Shields are not printed on print-in-place bearings.".into());
    }
    if is_print && solid.cage == Some(true) {
        return Err("Cages are not printed on print-in-place bearings.".into());
    }
    let has_cage = if is_print { false } else { solid.cage.unwrap_or(true) };
    let phase_deg = solid.phase.unwrap_or(0.0);
    if !phase_deg.is_finite() {
        return Err("Bearing phase must be a finite angle in degrees.".into());
    }

    let raw_nom = solid
        .nominal
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("608");
    let is_custom = raw_nom.eq_ignore_ascii_case("custom");
    let table = bearing_table();
    let row = if is_custom {
        &table[0]
    } else {
        match table.iter().find(|r| r.rolling == "ball" && r.name.eq_ignore_ascii_case(raw_nom)) {
            Some(r) => r,
            None if roller_designation(raw_nom).is_some() => {
                return Err(format!("{raw_nom} is a cylindrical roller bearing: use rolling: roller."));
            }
            None => {
                return Err(format!(
                    "Unknown bearing size \"{raw_nom}\". Pick a standard size (such as 608, 625, MR85, 6202) or custom."
                ));
            }
        }
    };

    let bore = solid.bore.filter(|&v| v > 0.0).unwrap_or(row.bore);
    let outer = solid.diameter.filter(|&v| v > 0.0).unwrap_or(row.outer);
    let default_width = if !has_shields {
        row.open_width.unwrap_or(row.width)
    } else {
        row.width
    };
    let width = if solid.height > 0.0 {
        solid.height
    } else {
        default_width
    };

    if !bore.is_finite() || !(1.0..=300.0).contains(&bore) {
        return Err("Bearing bore must be between 1 and 300 mm.".into());
    }
    if !outer.is_finite() || outer < bore + 2.0 - 1e-9 || outer > 500.0 {
        return Err(format!(
            "Bearing outer diameter must be at least {:.1} mm and at most 500 mm.",
            bore + 2.0
        ));
    }
    if !width.is_finite() || !(1.5..=200.0).contains(&width) {
        return Err("Bearing width must be between 1.5 and 200 mm.".into());
    }

    let radial_span = (outer - bore) * 0.5;
    let elem_d = solid.element_diameter.filter(|&v| v > 0.0).unwrap_or_else(|| {
        if !is_custom && solid.bore.is_none() && solid.diameter.is_none() {
            row.element_diameter
        } else {
            ((0.3 * (outer - bore)) * 1000.0).round() / 1000.0
        }
    });
    if !elem_d.is_finite() || elem_d < 0.5 {
        return Err("Ball diameter must be at least 0.5 mm.".into());
    }
    if is_print && elem_d < PRINT_MIN_ELEMENT_D_MM - 1e-9 {
        return Err("Printed balls need a 3 mm element at least.".into());
    }
    let min_wall = if is_print { 0.35 } else { 0.2 };
    if (radial_span - elem_d) * 0.5 - clearance < min_wall - 1e-6 {
        let max_ball = ((radial_span - 2.0 * (min_wall + clearance)) * 1000.0).floor() / 1000.0;
        return Err(format!(
            "Balls of {elem_d:.3} mm leave less than {min_wall} mm of ring wall: use at most {max_ball:.3} mm."
        ));
    }
    if elem_d > width - 0.3 + 1e-6 {
        let max_ball_w = ((width - 0.3) * 1000.0).floor() / 1000.0;
        return Err(format!(
            "Balls of {elem_d:.3} mm exceed the {width:.1} mm width: use at most {max_ball_w:.3} mm."
        ));
    }

    let pitch_d = (bore + outer) * 0.5;
    let pitch_r = pitch_d * 0.5;
    let ball_r = elem_d * 0.5;
    let max_elements = if is_print {
        max_print_elements(pitch_d, elem_d)
    } else {
        ((std::f64::consts::PI * pitch_d * 0.9) / elem_d)
            .floor()
            .max(3.0) as i32
    };
    if is_print && max_elements < 3 {
        return Err(format!(
            "Fewer than 3 printed balls of {elem_d:.3} mm fit on a {pitch_d:.1} mm pitch circle with {PRINT_ELEMENT_GAP_MM} mm spacing."
        ));
    }
    let elem_count_f = solid.element_count.filter(|&v| v > 0.0).unwrap_or_else(|| {
        if !is_custom && solid.bore.is_none() && solid.diameter.is_none() && solid.element_diameter.is_none() {
            f64::from(if is_print { row.element_count.min(max_elements) } else { row.element_count })
        } else if is_print {
            f64::from(max_elements)
        } else {
            f64::from((max_elements * 2 / 3).clamp(6, max_elements))
        }
    });
    if !elem_count_f.is_finite() || (elem_count_f - elem_count_f.round()).abs() > 1e-9 {
        return Err("Bearing ball count must be a whole number.".into());
    }
    let element_count = elem_count_f.round() as i32;
    if element_count < 3 {
        return Err("A ball bearing needs at least 3 balls.".into());
    }
    if element_count > max_elements {
        if is_print {
            return Err(format!(
                "At most {max_elements} printed balls of {elem_d:.3} mm fit on a {pitch_d:.1} mm pitch circle with {PRINT_ELEMENT_GAP_MM} mm spacing."
            ));
        }
        return Err(format!(
            "At most {max_elements} balls of {elem_d:.3} mm fit on a {pitch_d:.1} mm pitch circle."
        ));
    }

    let lay = if is_print {
        print_ball_ring_layout(bore, outer, width, elem_d, clearance)?
    } else {
        bearing_ring_layout(bore, outer, width, elem_d)
    };

    // Seat housing cut tool (docs/plan-bearings.md §5 B8):
    // pocket Ø(D + ISO 286 fit clearance + allowance) × W deep, fused with a coaxial through bore
    // of Ø = min(inner ring land Ø + 1 mm, D − 1 mm) that clears the inner ring.
    if let Some(tool) = bearing_seat_tool(solid, outer, width, 2.0 * lay.r_in_sh)? {
        return Ok(tool);
    }
    let r_bore = lay.r_bore;
    let r_out = lay.r_out;
    let r_in_bot = lay.r_in_bot;
    let r_out_bot = lay.r_out_bot;
    let r_in_sh = lay.r_in_sh;
    let r_out_sh = lay.r_out_sh;
    let dz_in = lay.dz_in;
    let dz_out = lay.dz_out;
    let c = lay.chamfer;
    let half_w = lay.half_w;

    let plane_origin = [solid.origin[0], solid.origin[1], solid.origin[2] + half_w];
    let plane_turn = euler_of(mat_mul(turn_matrix(solid.turn), turn_matrix([90.0, 0.0, 0.0])));

    let inner_loop = ProfileLoop {
        start: [r_bore + c, -half_w],
        segments: vec![
            ProfileSegment::Line { to: [r_in_sh - c, -half_w] },
            ProfileSegment::Line { to: [r_in_sh, -half_w + c] },
            ProfileSegment::Line { to: [r_in_sh, -dz_in] },
            ProfileSegment::Arc { through: [r_in_bot, 0.0], to: [r_in_sh, dz_in] },
            ProfileSegment::Line { to: [r_in_sh, half_w - c] },
            ProfileSegment::Line { to: [r_in_sh - c, half_w] },
            ProfileSegment::Line { to: [r_bore + c, half_w] },
            ProfileSegment::Line { to: [r_bore, half_w - c] },
            ProfileSegment::Line { to: [r_bore, -half_w + c] },
            ProfileSegment::Line { to: [r_bore + c, -half_w] },
        ],
    };
    let inner_ring = Shape::feature(&Op::Revolve {
        op: BooleanOp::Fuse,
        origin: plane_origin,
        turn: plane_turn,
        profile: Vec::new(),
        axis_origin: Some([0.0, 0.0]),
        axis_dir: Some([0.0, 1.0]),
        angle_deg: Some(360.0),
        smooth: false,
        corners: Vec::new(),
        loops: vec![inner_loop],
    })?;

    let outer_loop = ProfileLoop {
        start: [r_out_sh + c, -half_w],
        segments: vec![
            ProfileSegment::Line { to: [r_out - c, -half_w] },
            ProfileSegment::Line { to: [r_out, -half_w + c] },
            ProfileSegment::Line { to: [r_out, half_w - c] },
            ProfileSegment::Line { to: [r_out - c, half_w] },
            ProfileSegment::Line { to: [r_out_sh + c, half_w] },
            ProfileSegment::Line { to: [r_out_sh, half_w - c] },
            ProfileSegment::Line { to: [r_out_sh, dz_out] },
            ProfileSegment::Arc { through: [r_out_bot, 0.0], to: [r_out_sh, -dz_out] },
            ProfileSegment::Line { to: [r_out_sh, -half_w + c] },
            ProfileSegment::Line { to: [r_out_sh + c, -half_w] },
        ],
    };
    let outer_ring = Shape::feature(&Op::Revolve {
        op: BooleanOp::Fuse,
        origin: plane_origin,
        turn: plane_turn,
        profile: Vec::new(),
        axis_origin: Some([0.0, 0.0]),
        axis_dir: Some([0.0, 1.0]),
        angle_deg: Some(360.0),
        smooth: false,
        corners: Vec::new(),
        loops: vec![outer_loop],
    })?;

    let mut pieces: Vec<Shape> = Vec::with_capacity(element_count as usize + 5);
    pieces.push(inner_ring);
    pieces.push(outer_ring);

    // Place N exact spheres on the pitch circle at k*360/N + phase.
    let phase_rad = phase_deg.to_radians();
    let pitch_rad = std::f64::consts::TAU / f64::from(element_count);
    let mut ball_centers: Vec<[f64; 3]> = Vec::with_capacity(element_count as usize);
    for k in 0..element_count {
        let phi = phase_rad + f64::from(k) * pitch_rad;
        let local = [pitch_r * phi.cos(), pitch_r * phi.sin(), 0.0];
        let delta = turned(local, solid.turn);
        let center = [
            plane_origin[0] + delta[0],
            plane_origin[1] + delta[1],
            plane_origin[2] + delta[2],
        ];
        ball_centers.push(center);
        let ball = Shape::primitive(&Solid {
            primitive: Primitive::Sphere,
            origin: center,
            radius: ball_r,
            ..Solid::default()
        })?;
        pieces.push(ball);
    }

    // Optional shields: two thin annular discs flush with each face, between the two shoulders.
    let shield_t = (0.06 * width).clamp(0.2, 0.5);
    if has_shields && r_out_sh - r_in_sh > 0.25 {
        let r_s_in = r_in_sh + 0.05;
        let r_s_out = r_out_sh - 0.05;
        for (z0, z1) in [(-half_w, -half_w + shield_t), (half_w - shield_t, half_w)] {
            let shield = Shape::feature(&Op::Revolve {
                op: BooleanOp::Fuse,
                origin: plane_origin,
                turn: plane_turn,
                profile: vec![[r_s_in, z0], [r_s_out, z0], [r_s_out, z1], [r_s_in, z1]],
                axis_origin: Some([0.0, 0.0]),
                axis_dir: Some([0.0, 1.0]),
                angle_deg: Some(360.0),
                smooth: false,
                corners: Vec::new(),
                loops: Vec::new(),
            })?;
            pieces.push(shield);
        }
    }

    // Optional one-piece crown cage: spans from ~0.3·db below ball centre to ~0.25+ mm above the
    // ball pockets so the unbroken crown ring above the pockets holds all prongs into one solid,
    // staying inside the bearing width and clear of any shields.
    if has_cage {
        if let Some(cl) = bearing_cage_layout(&lay, width, elem_d, has_shields) {
            let cage_band = Shape::feature(&Op::Revolve {
                op: BooleanOp::Fuse,
                origin: plane_origin,
                turn: plane_turn,
                profile: vec![
                    [cl.r_in, cl.z_lo],
                    [cl.r_out, cl.z_lo],
                    [cl.r_out, cl.z_hi],
                    [cl.r_in, cl.z_hi],
                ],
                axis_origin: Some([0.0, 0.0]),
                axis_dir: Some([0.0, 1.0]),
                angle_deg: Some(360.0),
                smooth: false,
                corners: Vec::new(),
                loops: Vec::new(),
            })?;
            let mut pockets: Vec<Shape> = Vec::with_capacity(ball_centers.len());
            for &center in &ball_centers {
                pockets.push(Shape::primitive(&Solid {
                    primitive: Primitive::Sphere,
                    origin: center,
                    radius: cl.pocket_r,
                    ..Solid::default()
                })?);
            }
            let pocket_refs: Vec<&Shape> = pockets.iter().collect();
            let all_pockets = Shape::compound(&pocket_refs)?;
            let identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
            let cage = Shape::made(|error| unsafe {
                lime_tree_join(
                    cage_band.raw(),
                    all_pockets.raw(),
                    c"cut".as_ptr(),
                    identity.as_ptr(),
                    error,
                )
            })?;
            pieces.push(cage);
        }
    }

    let refs: Vec<&Shape> = pieces.iter().collect();
    Shape::compound(&refs)
}

/// A cylindrical roller bearing's form (docs/plan-bearings.md §13 B11): which ring carries the ribs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RollerForm {
    /// Two outer ribs, a plain inner ring: floats both ways.
    Nu,
    /// Two outer ribs and one inner rib: locates one way.
    Nj,
    /// As NJ plus a loose rib washer: locates both ways.
    Nup,
    /// Two inner ribs, a plain outer ring: floats both ways.
    N,
}

impl RollerForm {
    fn parse(text: &str) -> Option<RollerForm> {
        match text.trim().to_ascii_lowercase().as_str() {
            "nu" => Some(RollerForm::Nu),
            "nj" => Some(RollerForm::Nj),
            "nup" => Some(RollerForm::Nup),
            "n" => Some(RollerForm::N),
            _ => None,
        }
    }

    fn word(self) -> &'static str {
        match self {
            RollerForm::Nu => "nu",
            RollerForm::Nj => "nj",
            RollerForm::Nup => "nup",
            RollerForm::N => "n",
        }
    }

    fn outer_ribs(self) -> u8 {
        if self == RollerForm::N {
            0
        } else {
            2
        }
    }

    fn inner_ribs(self) -> u8 {
        match self {
            RollerForm::Nu => 0,
            RollerForm::Nj | RollerForm::Nup => 1,
            RollerForm::N => 2,
        }
    }
}

/// "NU204" read as (nu, "204"), "N204" as (n, "204"); None for a name with no roller prefix.
fn roller_designation(name: &str) -> Option<(RollerForm, &str)> {
    let name = name.trim();
    for (prefix, form) in [
        ("NUP", RollerForm::Nup),
        ("NU", RollerForm::Nu),
        ("NJ", RollerForm::Nj),
        ("N", RollerForm::N),
    ] {
        let Some(head) = name.get(..prefix.len()) else { continue };
        let rest = &name[prefix.len()..];
        if head.eq_ignore_ascii_case(prefix) && !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            return Some((form, rest));
        }
    }
    None
}

/// End play between a roller's end and each rib, mm (§13 B11).
const ROLLER_END_PLAY: f64 = 0.05;
/// The window cage's clearance around each roller, mm.
const ROLLER_CAGE_CLEARANCE: f64 = 0.05;

/// The thinnest rib a ring keeps beside the rollers, along the axis, mm.
fn roller_rib_min(roller_d: f64) -> f64 {
    (0.1 * roller_d).max(0.3)
}

/// Exact ring, rib and roller layout shared between `build_roller_bearing`, the tests and the TypeScript ghost
/// (`rollerLayout` in `src/model-bearing.ts`). Radii from the axis, z from the mid-plane.
#[derive(Clone, Copy, Debug)]
struct RollerLayout {
    r_bore: f64,
    r_out: f64,
    pitch_r: f64,
    roller_r: f64,
    half_l: f64,
    corner: f64,
    /// Inner raceway radius F/2 = (Dm − Dw)/2.
    race_in: f64,
    /// Outer raceway radius E/2 = (Dm + Dw)/2.
    race_out: f64,
    rib_h: f64,
    /// Where the ribs start: Lw/2 plus the end play.
    z_race: f64,
    chamfer: f64,
    half_w: f64,
    outer_ribs: u8,
    inner_ribs: u8,
    washer: bool,
}

impl RollerLayout {
    /// The inner ring's (or washer's) largest radius: the land a seat's through bore clears.
    fn inner_land_r(&self) -> f64 {
        if self.inner_ribs > 0 || self.washer {
            self.race_in + self.rib_h
        } else {
            self.race_in
        }
    }
}

/// The pitch diameter Dm. A row sized from the table (`from_row`: no bore, outer or roller diameter typed over) puts
/// it where the catalogue's printed raceway says, since the rollers touch it: E − Dw or F + Dw. Anything else, or a
/// row with no printed raceway, takes (bore + outer) / 2.
fn roller_pitch_d(row: &BearingRow, from_row: bool, bore: f64, outer: f64, roller_d: f64) -> f64 {
    let printed = match (from_row, row.raceway.as_deref(), row.raceway_diameter) {
        (true, Some("E"), Some(e)) => Some(e - roller_d),
        (true, Some("F"), Some(f)) => Some(f + roller_d),
        _ => None,
    };
    printed.unwrap_or((bore + outer) * 0.5)
}

/// `pitch_d` is Dm, from `roller_pitch_d`.
fn roller_layout(
    (bore, outer, width): (f64, f64, f64),
    pitch_d: f64,
    roller_d: f64,
    roller_l: f64,
    form: RollerForm,
) -> RollerLayout {
    let r_bore = bore * 0.5;
    let r_out = outer * 0.5;
    let pitch_r = pitch_d * 0.5;
    let roller_r = roller_d * 0.5;
    let race_in = pitch_r - roller_r;
    let race_out = pitch_r + roller_r;
    let half_w = width * 0.5;
    let half_l = roller_l * 0.5;
    let z_race = half_l + ROLLER_END_PLAY;
    let chamfer = (0.04 * width)
        .clamp(0.1, 0.3)
        .min((race_in - r_bore) * 0.2)
        .min((r_out - race_out) * 0.2)
        .min((half_w - z_race) * 0.5);
    RollerLayout {
        r_bore,
        r_out,
        pitch_r,
        roller_r,
        half_l,
        corner: 0.1 * roller_d,
        race_in,
        race_out,
        rib_h: 0.25 * roller_d,
        z_race,
        chamfer,
        half_w,
        outer_ribs: form.outer_ribs(),
        inner_ribs: form.inner_ribs(),
        washer: form == RollerForm::Nup,
    }
}

/// The window cage: a tube on the pitch circle, 0.3·Dw thick, longer than the rollers so its side rings pass under
/// the outer ribs and over the inner ribs (rib 0.25·Dw + half tube 0.15·Dw < Dw/2), with one window per roller.
struct RollerCageLayout {
    r_in: f64,
    r_out: f64,
    z_half: f64,
    window_r: f64,
    window_half_l: f64,
}

fn roller_cage_layout(lay: &RollerLayout) -> RollerCageLayout {
    let t = 0.3 * 2.0 * lay.roller_r;
    let window_half_l = lay.half_l + ROLLER_CAGE_CLEARANCE;
    let side_room = lay.half_w - window_half_l;
    RollerCageLayout {
        r_in: lay.pitch_r - t * 0.5,
        r_out: lay.pitch_r + t * 0.5,
        z_half: lay.half_w - (0.1_f64).min(side_room / 3.0),
        window_r: lay.roller_r + ROLLER_CAGE_CLEARANCE,
        window_half_l,
    }
}

/// The outer ring's (r, z) profile, z from the mid-plane: ribs on both sides, or none.
fn roller_outer_profile(lay: &RollerLayout) -> Vec<[f64; 2]> {
    let (hw, c) = (lay.half_w, lay.chamfer);
    if lay.outer_ribs == 2 {
        let rib = lay.race_out - lay.rib_h;
        vec![
            [rib, -hw],
            [lay.r_out - c, -hw],
            [lay.r_out, -hw + c],
            [lay.r_out, hw - c],
            [lay.r_out - c, hw],
            [rib, hw],
            [rib, lay.z_race],
            [lay.race_out, lay.z_race],
            [lay.race_out, -lay.z_race],
            [rib, -lay.z_race],
        ]
    } else {
        vec![
            [lay.race_out, -hw],
            [lay.r_out - c, -hw],
            [lay.r_out, -hw + c],
            [lay.r_out, hw - c],
            [lay.r_out - c, hw],
            [lay.race_out, hw],
        ]
    }
}

/// The inner ring's (r, z) profile: a rib on the base side (nj, nup, n), on the top side (n), or none (nu). The nup
/// ring stops at the top rib's place, where its loose washer sits.
fn roller_inner_profile(lay: &RollerLayout) -> Vec<[f64; 2]> {
    let (hw, c) = (lay.half_w, lay.chamfer);
    let rib = lay.race_in + lay.rib_h;
    let top = if lay.washer { lay.z_race } else { hw };
    let mut pts = vec![[lay.r_bore + c, -hw]];
    if lay.inner_ribs >= 1 {
        pts.extend_from_slice(&[[rib, -hw], [rib, -lay.z_race], [lay.race_in, -lay.z_race]]);
    } else {
        pts.push([lay.race_in, -hw]);
    }
    if lay.inner_ribs == 2 {
        pts.extend_from_slice(&[[lay.race_in, lay.z_race], [rib, lay.z_race], [rib, hw]]);
    } else {
        pts.push([lay.race_in, top]);
    }
    pts.extend_from_slice(&[[lay.r_bore + c, top], [lay.r_bore, top - c], [lay.r_bore, -hw + c]]);
    pts
}

/// The nup loose rib washer's (r, z) profile, from the rib's place to the top face.
fn roller_washer_profile(lay: &RollerLayout) -> Vec<[f64; 2]> {
    let c = lay.chamfer;
    let rib = lay.race_in + lay.rib_h;
    vec![
        [lay.r_bore, lay.z_race],
        [rib, lay.z_race],
        [rib, lay.half_w],
        [lay.r_bore + c, lay.half_w],
        [lay.r_bore, lay.half_w - c],
    ]
}

/// Cylindrical roller bearing (reference §13 B11, or print-in-place NU V-groove §13 B14):
/// inner ring, outer ring, optional nup washer, N rollers and optional window cage, each its own solid in one compound.
fn build_roller_bearing(solid: &Solid) -> Result<Shape, String> {
    let variant = solid.variant.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("reference");
    let is_print = match variant {
        "reference" => false,
        "print" => true,
        _ => return Err("Bearing variant is reference or print.".into()),
    };
    let clearance = validate_bearing_clearance(variant, solid.clearance)?;
    match solid.shields.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("none") => {}
        Some(_) if is_print => return Err("Shields are not printed on print-in-place bearings.".into()),
        Some(_) => return Err("Roller bearings have no shields here.".into()),
    }
    if is_print && solid.cage == Some(true) {
        return Err("Cages are not printed on print-in-place bearings.".into());
    }
    let has_cage = if is_print { false } else { solid.cage.unwrap_or(true) };
    let phase_deg = solid.phase.unwrap_or(0.0);
    if !phase_deg.is_finite() {
        return Err("Bearing phase must be a finite angle in degrees.".into());
    }
    let typed_form = match solid.form.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(text) => Some(RollerForm::parse(text).ok_or("A roller bearing's form is nu, nj, nup, or n.")?),
    };

    let raw_nom = solid.nominal.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("NU204");
    let is_custom = raw_nom.eq_ignore_ascii_case("custom");
    let table = bearing_table();
    let rollers = || table.iter().filter(|r| r.rolling == "roller");
    let (named_form, row) = if is_custom {
        (None, rollers().next_back().ok_or("The bearing table has no roller rows.")?)
    } else {
        let (form, size) = match roller_designation(raw_nom) {
            Some((form, size)) => (Some(form), size),
            None => (None, raw_nom),
        };
        match rollers().find(|r| r.name.eq_ignore_ascii_case(size)) {
            Some(row) => (form, row),
            None => {
                return Err(format!(
                    "Unknown roller bearing size \"{raw_nom}\". Pick NU202, NU203 or NU204 (or their NJ, NUP and N forms) or custom."
                ));
            }
        }
    };
    let form = match (named_form, typed_form) {
        (Some(a), Some(b)) if a != b => {
            return Err(format!("{raw_nom} is form {}; form says {}.", a.word(), b.word()));
        }
        (Some(a), _) => a,
        (None, Some(b)) => b,
        (None, None) => RollerForm::Nu,
    };
    if is_print && form != RollerForm::Nu {
        return Err("Only form nu prints: its V-grooves hold the rollers.".into());
    }

    let bore = solid.bore.filter(|&v| v > 0.0).unwrap_or(row.bore);
    let outer = solid.diameter.filter(|&v| v > 0.0).unwrap_or(row.outer);
    let width = if solid.height > 0.0 { solid.height } else { row.width };
    if !bore.is_finite() || !(1.0..=300.0).contains(&bore) {
        return Err("Bearing bore must be between 1 and 300 mm.".into());
    }
    if !outer.is_finite() || outer < bore + 2.0 - 1e-9 || outer > 500.0 {
        return Err(format!(
            "Bearing outer diameter must be at least {:.1} mm and at most 500 mm.",
            bore + 2.0
        ));
    }
    if !width.is_finite() || !(1.5..=200.0).contains(&width) {
        return Err("Bearing width must be between 1.5 and 200 mm.".into());
    }

    let sized_by_row = !is_custom && solid.bore.is_none() && solid.diameter.is_none();
    let roller_d = solid.element_diameter.filter(|&v| v > 0.0).unwrap_or_else(|| {
        if sized_by_row {
            row.element_diameter
        } else {
            ((0.25 * (outer - bore)) * 1000.0).round() / 1000.0
        }
    });
    if !roller_d.is_finite() || roller_d < 0.5 {
        return Err("Roller diameter must be at least 0.5 mm.".into());
    }
    if is_print && roller_d < PRINT_MIN_ELEMENT_D_MM - 1e-9 {
        return Err("Printed rollers need a 3 mm element at least.".into());
    }
    // The pitch circle: where the catalogue's printed raceway puts it for a row sized from the table (the rollers touch
    // that raceway), else midway between bore and outer diameter.
    let pitch_d = roller_pitch_d(row, sized_by_row && solid.element_diameter.is_none(), bore, outer, roller_d);
    let min_wall = if is_print { 0.35 } else { 0.2 };
    let wall = ((pitch_d - roller_d - bore) * 0.5 - clearance).min((outer - pitch_d - roller_d) * 0.5 - clearance);
    if wall < min_wall - 1e-6 {
        let max_d = (((pitch_d - bore).min(outer - pitch_d) - 2.0 * (min_wall + clearance)) * 1000.0).floor() / 1000.0;
        return Err(format!(
            "Rollers of {roller_d:.3} mm leave less than {min_wall} mm of ring wall: use at most {max_d:.3} mm."
        ));
    }
    let roller_l = solid.element_length.unwrap_or_else(|| {
        if is_print {
            width
        } else if sized_by_row && solid.element_diameter.is_none() {
            row.element_length.unwrap_or(row.element_diameter)
        } else {
            roller_d
        }
    });
    if !roller_l.is_finite() || roller_l < 0.5 {
        return Err("Roller length must be at least 0.5 mm.".into());
    }
    if roller_l > 2.5 * roller_d + 1e-9 {
        return Err("A roller longer than 2.5 × its diameter is a needle: use rolling: needle.".into());
    }
    if is_print {
        if roller_l > width + 1e-9 {
            return Err(format!(
                "Printed rollers of {roller_l:.3} mm exceed the {width:.1} mm bearing width."
            ));
        }
    } else {
        let max_l = width - 2.0 * (roller_rib_min(roller_d) + ROLLER_END_PLAY);
        if roller_l > max_l + 1e-9 {
            let max_l = (max_l * 1000.0).floor() / 1000.0;
            return Err(format!(
                "Rollers of {roller_l:.3} mm do not fit the {width:.1} mm width less its ribs and end play: use at most {max_l:.3} mm."
            ));
        }
    }

    let max_count = if is_print {
        max_print_elements(pitch_d, roller_d)
    } else {
        let max_caged = ((std::f64::consts::PI * pitch_d * 0.9) / roller_d).floor() as i32;
        let max_full = ((std::f64::consts::PI * pitch_d) / (roller_d + 0.02)).floor() as i32;
        if has_cage { max_caged } else { max_full }
    };
    if is_print && max_count < 3 {
        return Err(format!(
            "Fewer than 3 printed rollers of {roller_d:.3} mm fit on a {pitch_d:.1} mm pitch circle with {PRINT_ELEMENT_GAP_MM} mm spacing."
        ));
    }
    let count_f = solid.element_count.filter(|&v| v > 0.0).unwrap_or_else(|| {
        if is_print {
            if sized_by_row && solid.element_diameter.is_none() {
                f64::from(row.element_count.min(max_count))
            } else {
                f64::from(max_count)
            }
        } else if sized_by_row && solid.element_diameter.is_none() {
            f64::from(row.element_count)
        } else {
            let derived = ((std::f64::consts::PI * pitch_d * 0.8) / roller_d).floor() as i32;
            f64::from(derived.clamp(3, max_count.max(3)))
        }
    });
    if !count_f.is_finite() || (count_f - count_f.round()).abs() > 1e-9 {
        return Err("Bearing roller count must be a whole number.".into());
    }
    let count = count_f.round() as i32;
    if count < 3 {
        return Err("A roller bearing needs at least 3 rollers.".into());
    }
    if count > max_count {
        if is_print {
            return Err(format!(
                "At most {max_count} printed rollers of {roller_d:.3} mm fit on a {pitch_d:.1} mm pitch circle with {PRINT_ELEMENT_GAP_MM} mm spacing."
            ));
        }
        let with = if has_cage { "with a cage" } else { "without a cage" };
        return Err(format!(
            "At most {max_count} rollers of {roller_d:.3} mm fit on a {pitch_d:.1} mm pitch circle {with}."
        ));
    }

    if is_print {
        let lay = print_roller_layout((bore, outer, width), pitch_d, roller_d, roller_l, clearance)?;
        if let Some(tool) = bearing_seat_tool(solid, outer, width, 2.0 * lay.r_in_lip)? {
            return Ok(tool);
        }
        return build_print_roller_components(solid, lay, count, phase_deg);
    }

    let lay = roller_layout((bore, outer, width), pitch_d, roller_d, roller_l, form);
    if let Some(tool) = bearing_seat_tool(solid, outer, width, 2.0 * lay.inner_land_r())? {
        return Ok(tool);
    }

    build_cylindrical_components(solid, lay, count, has_cage, phase_deg, true)
}

/// Print-in-place NU V-groove roller layout (§13 B14): each roller is a cylinder with 45° cones at both ends,
/// sitting flat on z = 0 (`-half_w`) and captured by matching 45° V-grooves in both rings with exact perpendicular
/// clearance `c` on both cylindrical and conical surfaces.
#[derive(Clone, Copy, Debug)]
struct PrintRollerLayout {
    r_bore: f64,
    r_out: f64,
    pitch_r: f64,
    roller_r: f64,
    half_w: f64,
    half_l: f64,
    half_cyl: f64,
    r_end: f64,
    r_in_race: f64,
    r_out_race: f64,
    z_groove: f64,
    r_in_lip: f64,
    r_out_lip: f64,
    chamfer_bore: f64,
    chamfer_out: f64,
}

fn print_roller_layout(
    (bore, outer, width): (f64, f64, f64),
    pitch_d: f64,
    roller_d: f64,
    roller_l: f64,
    clearance: f64,
) -> Result<PrintRollerLayout, String> {
    let r_bore = bore * 0.5;
    let r_out = outer * 0.5;
    let pitch_r = pitch_d * 0.5;
    let roller_r = roller_d * 0.5;
    let half_w = width * 0.5;
    let half_l = roller_l * 0.5;

    // 45° cone height at each end: deep enough to capture the roller past the clearance gap,
    // while leaving a flat end >= 0.35·roller_r for bed adhesion and a cylindrical waist >= 0.5 mm.
    let min_cone = std::f64::consts::SQRT_2 * clearance + 0.35;
    let max_cone = (0.65 * roller_r).min(half_l - 0.35);
    if min_cone > max_cone {
        return Err(format!(
            "Printed rollers of {roller_d:.3} × {roller_l:.3} mm cannot form a capturing 45° V-groove at {clearance:.2} mm clearance."
        ));
    }
    let cone_h = (0.30 * roller_d).clamp(min_cone, max_cone);
    let r_end = roller_r - cone_h;
    let half_cyl = half_l - cone_h;

    let r_in_race = pitch_r - roller_r - clearance;
    let r_out_race = pitch_r + roller_r + clearance;
    // Exact perpendicular distance `clearance` from the 45° cone puts the groove bend at:
    // z_groove = half_cyl + (sqrt(2) - 1) * clearance.
    let z_groove = half_cyl + (std::f64::consts::SQRT_2 - 1.0) * clearance;
    if z_groove >= half_w - 0.1 {
        return Err(format!(
            "Printed rollers of {roller_d:.3} × {roller_l:.3} mm leave no V-groove lip in {width:.1} mm width."
        ));
    }
    let lip_run = half_w - z_groove;
    let r_in_lip = r_in_race + lip_run;
    let r_out_lip = r_out_race - lip_run;
    if r_out_lip - r_in_lip < 0.4 {
        return Err("Print-in-place roller ring lips come too close together.".into());
    }
    let chamfer_bore = (0.04 * width).clamp(0.1, 0.25).min((r_in_race - r_bore) * 0.25);
    let chamfer_out = (0.04 * width).clamp(0.1, 0.25).min((r_out - r_out_race) * 0.25);

    Ok(PrintRollerLayout {
        r_bore,
        r_out,
        pitch_r,
        roller_r,
        half_w,
        half_l,
        half_cyl,
        r_end,
        r_in_race,
        r_out_race,
        z_groove,
        r_in_lip,
        r_out_lip,
        chamfer_bore,
        chamfer_out,
    })
}

fn build_print_roller_components(
    solid: &Solid,
    lay: PrintRollerLayout,
    count: i32,
    phase_deg: f64,
) -> Result<Shape, String> {
    let mid = turned([0.0, 0.0, lay.half_w], solid.turn);
    let plane_origin = [
        solid.origin[0] + mid[0],
        solid.origin[1] + mid[1],
        solid.origin[2] + mid[2],
    ];
    let plane_turn = euler_of(mat_mul(
        turn_matrix(solid.turn),
        turn_matrix([90.0, 0.0, 0.0]),
    ));
    let revolve = |origin: [f64; 3], profile: Vec<[f64; 2]>| {
        Shape::feature(&Op::Revolve {
            op: BooleanOp::Fuse,
            origin,
            turn: plane_turn,
            profile,
            axis_origin: Some([0.0, 0.0]),
            axis_dir: Some([0.0, 1.0]),
            angle_deg: Some(360.0),
            smooth: false,
            corners: Vec::new(),
            loops: Vec::new(),
        })
    };

    let hw = lay.half_w;
    let cb = lay.chamfer_bore;
    let co = lay.chamfer_out;
    let inner_profile = vec![
        [lay.r_bore + cb, -hw],
        [lay.r_in_lip, -hw],
        [lay.r_in_race, -lay.z_groove],
        [lay.r_in_race, lay.z_groove],
        [lay.r_in_lip, hw],
        [lay.r_bore + cb, hw],
        [lay.r_bore, hw - cb],
        [lay.r_bore, -hw + cb],
    ];
    let outer_profile = vec![
        [lay.r_out_lip, -hw],
        [lay.r_out - co, -hw],
        [lay.r_out, -hw + co],
        [lay.r_out, hw - co],
        [lay.r_out - co, hw],
        [lay.r_out_lip, hw],
        [lay.r_out_race, lay.z_groove],
        [lay.r_out_race, -lay.z_groove],
    ];
    let roller_profile = vec![
        [0.0, -lay.half_l],
        [lay.r_end, -lay.half_l],
        [lay.roller_r, -lay.half_cyl],
        [lay.roller_r, lay.half_cyl],
        [lay.r_end, lay.half_l],
        [0.0, lay.half_l],
    ];

    let mut pieces: Vec<Shape> = Vec::with_capacity(2 + count as usize);
    pieces.push(revolve(plane_origin, inner_profile)?);
    pieces.push(revolve(plane_origin, outer_profile)?);

    let phase_rad = phase_deg.to_radians();
    let pitch_rad = std::f64::consts::TAU / f64::from(count);
    for k in 0..count {
        let phi = phase_rad + f64::from(k) * pitch_rad;
        let delta = turned([lay.pitch_r * phi.cos(), lay.pitch_r * phi.sin(), 0.0], solid.turn);
        let center = [
            plane_origin[0] + delta[0],
            plane_origin[1] + delta[1],
            plane_origin[2] + delta[2],
        ];
        pieces.push(revolve(center, roller_profile.clone())?);
    }

    let refs: Vec<&Shape> = pieces.iter().collect();
    Shape::compound(&refs)
}

/// Shared one-boolean window cage and rounded cylinders for roller and needle bearings.
fn build_cylindrical_components(
    solid: &Solid,
    lay: RollerLayout,
    count: i32,
    has_cage: bool,
    phase_deg: f64,
    inner_ring: bool,
) -> Result<Shape, String> {
    let mid = turned([0.0, 0.0, lay.half_w], solid.turn);
    let plane_origin = [
        solid.origin[0] + mid[0],
        solid.origin[1] + mid[1],
        solid.origin[2] + mid[2],
    ];
    let plane_turn = euler_of(mat_mul(
        turn_matrix(solid.turn),
        turn_matrix([90.0, 0.0, 0.0]),
    ));
    let revolve = |origin: [f64; 3], profile: Vec<[f64; 2]>, loops: Vec<ProfileLoop>| {
        Shape::feature(&Op::Revolve {
            op: BooleanOp::Fuse,
            origin,
            turn: plane_turn,
            profile,
            axis_origin: Some([0.0, 0.0]),
            axis_dir: Some([0.0, 1.0]),
            angle_deg: Some(360.0),
            smooth: false,
            corners: Vec::new(),
            loops,
        })
    };

    let mut pieces: Vec<Shape> = Vec::with_capacity(count as usize + 4);
    if inner_ring {
        pieces.push(revolve(
            plane_origin,
            roller_inner_profile(&lay),
            Vec::new(),
        )?);
    }
    pieces.push(revolve(
        plane_origin,
        roller_outer_profile(&lay),
        Vec::new(),
    )?);
    if lay.washer {
        pieces.push(revolve(
            plane_origin,
            roller_washer_profile(&lay),
            Vec::new(),
        )?);
    }

    // Each roller: a revolve about its own axis (parallel to the bearing's), with a corner radius at both ends.
    let (rr, hl, rho) = (lay.roller_r, lay.half_l, lay.corner);
    let s45 = std::f64::consts::FRAC_1_SQRT_2;
    let roller_loop = || ProfileLoop {
        start: [0.0, -hl],
        segments: vec![
            ProfileSegment::Line {
                to: [rr - rho, -hl],
            },
            ProfileSegment::Arc {
                through: [rr - rho + rho * s45, -hl + rho - rho * s45],
                to: [rr, -hl + rho],
            },
            ProfileSegment::Line { to: [rr, hl - rho] },
            ProfileSegment::Arc {
                through: [rr - rho + rho * s45, hl - rho + rho * s45],
                to: [rr - rho, hl],
            },
            ProfileSegment::Line { to: [0.0, hl] },
            ProfileSegment::Line { to: [0.0, -hl] },
        ],
    };
    let phase_rad = phase_deg.to_radians();
    let step = std::f64::consts::TAU / f64::from(count);
    let mut centres: Vec<[f64; 3]> = Vec::with_capacity(count as usize);
    for k in 0..count {
        let phi = phase_rad + f64::from(k) * step;
        let delta = turned(
            [lay.pitch_r * phi.cos(), lay.pitch_r * phi.sin(), 0.0],
            solid.turn,
        );
        let centre = [
            plane_origin[0] + delta[0],
            plane_origin[1] + delta[1],
            plane_origin[2] + delta[2],
        ];
        centres.push(centre);
        pieces.push(revolve(centre, Vec::new(), vec![roller_loop()])?);
    }

    // The window cage: one tube, every window cut with one boolean against a compound of the rollers grown by the
    // cage clearance, as the crown cage does.
    if has_cage {
        let cl = roller_cage_layout(&lay);
        let tube = revolve(
            plane_origin,
            vec![
                [cl.r_in, -cl.z_half],
                [cl.r_out, -cl.z_half],
                [cl.r_out, cl.z_half],
                [cl.r_in, cl.z_half],
            ],
            Vec::new(),
        )?;
        let mut windows: Vec<Shape> = Vec::with_capacity(centres.len());
        let down = turned([0.0, 0.0, -cl.window_half_l], solid.turn);
        for centre in &centres {
            let base = [
                centre[0] + down[0],
                centre[1] + down[1],
                centre[2] + down[2],
            ];
            windows.push(Shape::primitive(&cylinder(
                base,
                solid.turn,
                cl.window_r,
                2.0 * cl.window_half_l,
            ))?);
        }
        let window_refs: Vec<&Shape> = windows.iter().collect();
        let all_windows = Shape::compound(&window_refs)?;
        let identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
        let cage = Shape::made(|error| unsafe {
            lime_tree_join(
                tube.raw(),
                all_windows.raw(),
                c"cut".as_ptr(),
                identity.as_ptr(),
                error,
            )
        })?;
        pieces.push(cage);
    }

    let refs: Vec<&Shape> = pieces.iter().collect();
    Shape::compound(&refs)
}

/// Needle designations: RNA and NA share a table row; HK has its own cup row.
fn needle_designation(name: &str) -> Option<(&'static str, String)> {
    let upper = name.to_ascii_uppercase();
    for (prefix, form, row_prefix) in [("RNA", "rna", "NA"), ("NA", "na", "NA"), ("HK", "hk", "HK")]
    {
        if let Some(size) = upper
            .strip_prefix(prefix)
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        {
            return Some((form, format!("{row_prefix}{size}")));
        }
    }
    None
}

fn derived_needle_diameter(available: f64) -> f64 {
    [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0]
        .into_iter()
        .filter(|d| *d <= available + 1e-9)
        .next_back()
        .unwrap_or(0.0)
}

fn needle_layout(
    dimensions: (f64, f64, f64),
    pitch_d: f64,
    dw: f64,
    lw: f64,
    inner: bool,
) -> RollerLayout {
    let mut lay = roller_layout(dimensions, pitch_d, dw, lw, RollerForm::Nu);
    let outer_wall = lay.r_out - lay.race_out;
    lay.chamfer = (0.04 * dimensions.2)
        .clamp(0.1, 0.3)
        .min(outer_wall * 0.2)
        .min(if inner {
            (lay.race_in - lay.r_bore) * 0.2
        } else {
            outer_wall * 0.2
        })
        .min((lay.half_w - lay.z_race) * 0.5);
    lay
}

/// B11: drawn cup HK or two-rib machined outer RNA, optionally a plain NA inner sleeve.
fn build_needle_bearing(solid: &Solid) -> Result<Shape, String> {
    match solid
        .variant
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("reference")
    {
        "reference" => {}
        "print" => {
            return Err(
                "A printed needle is too thin to turn: use rolling: roller with variant: print."
                    .into(),
            );
        }
        _ => return Err("Bearing variant is reference or print.".into()),
    }
    if solid.clearance.is_some() {
        return Err(
            "Reference bearings have zero radial clearance; clearance is for the print variant."
                .into(),
        );
    }
    if solid
        .shields
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some_and(|s| s != "none")
    {
        return Err("Needle bearings have no shields here.".into());
    }
    let typed = solid
        .form
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !typed.is_empty() && !["hk", "na", "rna"].contains(&typed.as_str()) {
        return Err("A needle bearing's form is hk, na, or rna.".into());
    }
    let nominal = solid
        .nominal
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if typed == "na" { "NA4900" } else if typed == "rna" { "RNA4900" } else { "HK0810" });
    let custom = nominal.eq_ignore_ascii_case("custom");
    let named = if custom {
        None
    } else {
        needle_designation(nominal)
    };
    let key = if custom {
        if typed == "na" || typed == "rna" {
            "NA4900"
        } else {
            "HK0810"
        }
    } else {
        named
            .as_ref()
            .map(|(_, key)| key.as_str())
            .unwrap_or(nominal)
    };
    let row = bearing_table()
        .iter()
        .find(|r| r.rolling == "needle" && r.name.eq_ignore_ascii_case(key))
        .ok_or_else(|| {
            format!(
                "Unknown needle bearing size \"{nominal}\". Pick HK0810, NA4900, RNA4900 or custom."
            )
        })?;
    if let Some((form, _)) = &named {
        if !typed.is_empty() && *form != typed {
            return Err(format!("{nominal} is form {form}; form says {typed}."));
        }
    }
    let form = named
        .as_ref()
        .map(|(f, _)| *f)
        .unwrap_or(if typed.is_empty() { "hk" } else { &typed });
    let bore = solid.bore.filter(|v| *v > 0.0).unwrap_or(if form == "rna" {
        row.raceway_diameter.unwrap()
    } else {
        row.bore
    });
    let outer = solid.diameter.filter(|v| *v > 0.0).unwrap_or(row.outer);
    let width = if solid.height > 0.0 {
        solid.height
    } else {
        row.width
    };
    let phase = solid.phase.unwrap_or(0.0);
    if !phase.is_finite() {
        return Err("Bearing phase must be a finite angle in degrees.".into());
    }
    if !bore.is_finite() || !(1.0..=300.0).contains(&bore) {
        return Err("Bearing bore must be between 1 and 300 mm.".into());
    }
    if !outer.is_finite() || outer < bore + 2.0 - 1e-9 || outer > 500.0 {
        return Err(format!(
            "Bearing outer diameter must be at least {:.1} mm and at most 500 mm.",
            bore + 2.0
        ));
    }
    if !width.is_finite() || !(1.5..=200.0).contains(&width) {
        return Err("Bearing width must be between 1.5 and 200 mm.".into());
    }
    let from_row = !custom && solid.bore.is_none() && solid.diameter.is_none();
    let fw = if form != "na" {
        bore
    } else if from_row {
        row.raceway_diameter.unwrap()
    } else {
        bore + row.raceway_diameter.unwrap() - row.bore
    };
    let t = if form == "hk" {
        row.cup_wall.unwrap()
    } else {
        1.0
    };
    let typed_d = solid.element_diameter.is_some_and(|v| v > 0.0);
    let dw = solid
        .element_diameter
        .filter(|v| *v > 0.0)
        .unwrap_or_else(|| {
            if from_row {
                row.element_diameter
            } else {
                derived_needle_diameter((outer - fw) * 0.5 - t)
            }
        });
    if !dw.is_finite() || dw < 0.5 {
        return Err("Needle diameter must be at least 0.5 mm.".into());
    }
    let pitch = if form == "na" && from_row && row.raceway.as_deref() == Some("E") {
        row.raceway_diameter.unwrap() - dw
    } else {
        fw + dw
    };
    let wall = (outer - pitch - dw) * 0.5;
    if form == "hk" && wall < 0.3 - 1e-6 {
        return Err("A drawn cup needs at least 0.3 mm of cup wall.".into());
    }
    if wall < 0.2 - 1e-6 || (form == "na" && (pitch - dw - bore) * 0.5 < 0.2 - 1e-6) {
        return Err("A needle bearing needs at least 0.2 mm of ring wall.".into());
    }
    let lw = solid.element_length.unwrap_or_else(|| {
        if from_row && !typed_d {
            row.element_length.unwrap()
        } else {
            ((width - 2.4 * t + 1e-9) * 5.0).floor() / 5.0
        }
    });
    if !lw.is_finite() || lw < 2.5 * dw - 1e-9 {
        return Err(
            "A needle shorter than 2.5 × its diameter is a roller: use rolling: roller.".into(),
        );
    }
    let max_l = width - 2.0 * (roller_rib_min(dw) + ROLLER_END_PLAY);
    if lw > max_l + 1e-9 {
        return Err(format!(
            "Needles of {lw:.3} mm do not fit the {width:.1} mm width less its ribs and end play: use at most {:.3} mm.",
            (max_l * 1000.0).floor() / 1000.0
        ));
    }
    let cage = solid.cage.unwrap_or(true);
    // B11's circumference bound, also limited by the actual chord between neighbours.
    let max_full = (std::f64::consts::PI * pitch / (dw + 0.02)).floor()
        .min((std::f64::consts::PI / ((dw + 0.02) / pitch).min(1.0).asin()).floor()) as i32;
    let max_count = if cage { (std::f64::consts::PI * pitch * 0.9 / dw).floor() as i32 } else { max_full };
    let count_f = solid.element_count.unwrap_or_else(|| {
        if !cage {
            f64::from(max_count)
        } else if from_row && !typed_d {
            f64::from(row.element_count)
        } else {
            (std::f64::consts::PI * pitch * 0.64 / dw).floor()
        }
    });
    if !count_f.is_finite() || (count_f - count_f.round()).abs() > 1e-9 {
        return Err("Bearing needle count must be a whole number.".into());
    }
    let count = count_f.round() as i32;
    if count < 3 {
        return Err("A needle bearing needs at least 3 needles.".into());
    }
    if count > max_count {
        return Err(format!(
            "At most {max_count} needles of {dw:.3} mm fit on a {pitch:.1} mm pitch circle {}.",
            if cage {
                "with a cage"
            } else {
                "without a cage"
            }
        ));
    }
    let lay = needle_layout((bore, outer, width), pitch, dw, lw, form == "na");
    if let Some(tool) = bearing_seat_tool(solid, outer, width, 2.0 * lay.inner_land_r())? {
        return Ok(tool);
    }
    build_cylindrical_components(solid, lay, count, cage, phase, form == "na")
}

/// The part `solid` describes, or the one sentence why it is not one.
pub(super) fn build_part(solid: &Solid) -> Result<Shape, String> {
    let kind = kind_of(solid)?;
    refuse_bore(solid, kind)?;
    refuse_stray(solid, kind)?;
    match kind {
        Kind::Nut => build_nut(solid),
        Kind::Socket => build_socket(solid),
        Kind::Hex => build_hex(solid),
        Kind::Washer => build_washer(solid),
        Kind::Spacer => build_spacer(solid),
        Kind::Shaft => build_shaft(solid),
        Kind::Collar => build_collar(solid),
        Kind::Heat => build_heat(solid),
        Kind::Plate => build_plate(solid),
        Kind::Bracket => build_bracket(solid),
        Kind::Gt2 => build_gt2(solid),
        Kind::V => build_v(solid),
        Kind::Spring => build_spring(solid),
        Kind::Bearing => build_bearing(solid),
    }
}

#[cfg(test)]
mod bearing_tests {
    use super::*;
    use super::super::ffi::{lime_tree_join, lime_tree_mesh, MeshView};
    use super::super::shape::Mesh;
    use std::ptr::NonNull;

    fn ring_vertices(shape: &mut Shape, chord: f64) -> Vec<[f64; 3]> {
        let mut view = MeshView {
            positions: std::ptr::null(),
            positions_bytes: 0,
            normals: std::ptr::null(),
            normals_bytes: 0,
            triangles: std::ptr::null(),
            triangles_bytes: 0,
            edge_points: std::ptr::null(),
            edge_points_bytes: 0,
            edge_offsets: std::ptr::null(),
            edge_offsets_bytes: 0,
            meta: std::ptr::null(),
        };
        let mut error: *mut std::os::raw::c_char = std::ptr::null_mut();
        let raw = unsafe { lime_tree_mesh(shape.0.as_ptr(), chord, 0, &mut view, &mut error) };
        let _ = super::super::shape::take_text(error);
        let mesh = NonNull::new(raw).map(Mesh).expect("ring mesh");
        let bytes = unsafe { mesh.bytes(view.positions, view.positions_bytes) };
        bytes
            .chunks_exact(12)
            .map(|c| {
                let w = |i: usize| f64::from(f32::from_le_bytes(c[i..i + 4].try_into().unwrap()));
                [w(0), w(4), w(8)]
            })
            .collect()
    }

    fn common_shape(a: &Shape, b: &Shape) -> Result<Shape, String> {
        let place = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
        Shape::made(|error| unsafe {
            lime_tree_join(a.raw(), b.raw(), c"common".as_ptr(), place.as_ptr(), error)
        })
    }

    #[test]
    fn bearing_rings_only_contact_and_zero_overlap() {
        for (name, bore, outer, width, ball_d) in [
            ("608", 8.0, 22.0, 7.0, 3.969),
            ("6202", 15.0, 35.0, 11.0, 5.953),
            ("MR63", 3.0, 6.0, 2.0, 0.800),
            ("MR74", 4.0, 7.0, 2.0, 1.000),
            ("MR85", 5.0, 8.0, 2.0, 1.000),
        ] {
            let solid = Solid {
                primitive: Primitive::Part,
                part_kind: Some("bearing".into()),
                nominal: Some(name.into()),
                cage: Some(false),
                shields: Some("none".into()),
                ..Solid::default()
            };
            let shape = match build_bearing(&solid) {
                Ok(s) => s,
                Err(err) if err.contains("Open CASCADE") => return,
                Err(err) => panic!("{name}: {err}"),
            };
            let mut solids = shape.solids().expect("solids");
            assert!(solids.len() >= 3, "{name} expected rings + balls");
            let mut inner = solids.remove(0);
            let mut outer_ring = solids.remove(0);
            let ball0 = solids.remove(0);

            let rm = (bore + outer) * 0.25;
            let rb = ball_d * 0.5;
            let want_in = rm - rb;
            let want_out = rm + rb;
            let z_mid = width * 0.5;

            // Measure inner ring ALONE (no balls present) at z ≈ W/2: outer surface of inner ring is the groove bottom.
            let in_pts = ring_vertices(&mut inner, 0.01);
            let in_groove_r = in_pts
                .iter()
                .filter(|p| (p[2] - z_mid).abs() < 0.05 && p[0].hypot(p[1]) > bore * 0.5 + 0.05)
                .map(|p| p[0].hypot(p[1]))
                .fold(f64::NEG_INFINITY, f64::max);
            assert!(
                (in_groove_r - want_in).abs() < 0.01,
                "{name} inner ring groove bottom {in_groove_r:.4} != Rm-rb {want_in:.4}"
            );

            // Measure outer ring ALONE (no balls present) at z ≈ W/2: inner surface of outer ring is the groove bottom.
            let out_pts = ring_vertices(&mut outer_ring, 0.01);
            let out_groove_r = out_pts
                .iter()
                .filter(|p| (p[2] - z_mid).abs() < 0.05 && p[0].hypot(p[1]) < outer * 0.5 - 0.05)
                .map(|p| p[0].hypot(p[1]))
                .fold(f64::INFINITY, f64::min);
            assert!(
                (out_groove_r - want_out).abs() < 0.01,
                "{name} outer ring groove bottom {out_groove_r:.4} != Rm+rb {want_out:.4}"
            );

            // Ball 0 must have 0 common volume with both inner and outer rings (tangent contact, zero penetration).
            assert!(
                common_shape(&ball0, &inner).is_err(),
                "{name}: ball 0 penetrates inner ring!"
            );
            assert!(
                common_shape(&ball0, &outer_ring).is_err(),
                "{name}: ball 0 penetrates outer ring!"
            );
        }
    }

    #[test]
    fn bearing_layout_matches_fixture() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct FixtureRow {
            name: String,
            bore: f64,
            outer: f64,
            width: f64,
            element_diameter: f64,
            r_in_bot: f64,
            r_out_bot: f64,
            r_in_sh: f64,
            r_out_sh: f64,
            dz_in: f64,
            dz_out: f64,
            chamfer: f64,
            cage_r_in: f64,
            cage_r_out: f64,
            cage_z_lo: f64,
            cage_z_hi: f64,
            cage_pocket_r: f64,
        }
        // The ball rows: the roller rows (R1) are checked by `roller_layout_matches_fixture`.
        let all: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../tests/fixtures/bearing-layouts.json"
        ))
        .expect("valid bearing-layouts.json");
        let rows: Vec<FixtureRow> = all
            .into_iter()
            .filter(|row| row["rolling"].as_str().unwrap_or("ball") == "ball")
            .map(|row| serde_json::from_value(row).expect("ball fixture row"))
            .collect();
        assert_eq!(rows.len(), 3);
        for row in &rows {
            let lay = bearing_ring_layout(row.bore, row.outer, row.width, row.element_diameter);
            let cage = bearing_cage_layout(&lay, row.width, row.element_diameter, false).expect("cage layout");
            let near = |a: f64, b: f64, label: &str| {
                assert!(
                    (a - b).abs() < 1e-12,
                    "{} {label}: kernel {a:.15} != fixture {b:.15}",
                    row.name
                );
            };
            near(lay.r_in_bot, row.r_in_bot, "r_in_bot");
            near(lay.r_out_bot, row.r_out_bot, "r_out_bot");
            near(lay.r_in_sh, row.r_in_sh, "r_in_sh");
            near(lay.r_out_sh, row.r_out_sh, "r_out_sh");
            near(lay.dz_in, row.dz_in, "dz_in");
            near(lay.dz_out, row.dz_out, "dz_out");
            near(lay.chamfer, row.chamfer, "chamfer");
            near(cage.r_in, row.cage_r_in, "cage_r_in");
            near(cage.r_out, row.cage_r_out, "cage_r_out");
            near(cage.z_lo, row.cage_z_lo, "cage_z_lo");
            near(cage.z_hi, row.cage_z_hi, "cage_z_hi");
            near(cage.pocket_r, row.cage_pocket_r, "cage_pocket_r");
        }
    }
}

/// R1 (docs/plan-bearings.md §13 B11): the cylindrical roller bearing, measured piece by piece.
#[cfg(test)]
mod roller_tests {
    use super::*;
    use super::super::ffi::{lime_tree_join, lime_tree_mesh, MeshView};
    use super::super::shape::Mesh;
    use std::ptr::NonNull;

    fn vertices(shape: &mut Shape, chord: f64) -> Vec<[f64; 3]> {
        let mut view = MeshView {
            positions: std::ptr::null(),
            positions_bytes: 0,
            normals: std::ptr::null(),
            normals_bytes: 0,
            triangles: std::ptr::null(),
            triangles_bytes: 0,
            edge_points: std::ptr::null(),
            edge_points_bytes: 0,
            edge_offsets: std::ptr::null(),
            edge_offsets_bytes: 0,
            meta: std::ptr::null(),
        };
        let mut error: *mut std::os::raw::c_char = std::ptr::null_mut();
        let raw = unsafe { lime_tree_mesh(shape.0.as_ptr(), chord, 0, &mut view, &mut error) };
        let _ = super::super::shape::take_text(error);
        let mesh = NonNull::new(raw).map(Mesh).expect("piece mesh");
        let bytes = unsafe { mesh.bytes(view.positions, view.positions_bytes) };
        bytes
            .chunks_exact(12)
            .map(|c| {
                let w = |i: usize| f64::from(f32::from_le_bytes(c[i..i + 4].try_into().unwrap()));
                [w(0), w(4), w(8)]
            })
            .collect()
    }

    /// The corners of every triangle (the mesh is a triangle soup) that crosses the plane z = `z`.
    fn crossing(pts: &[[f64; 3]], z: f64) -> Vec<[f64; 3]> {
        pts.chunks_exact(3)
            .filter(|t| t.iter().any(|p| p[2] < z - 1e-6) && t.iter().any(|p| p[2] > z + 1e-6))
            .flat_map(|t| t.iter().copied())
            .collect()
    }

    /// The volume two pieces share: 0 when the kernel finds no common solid at all.
    fn shared_volume(a: &Shape, b: &Shape) -> f64 {
        let place = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
        match Shape::made(|error| unsafe { lime_tree_join(a.raw(), b.raw(), c"common".as_ptr(), place.as_ptr(), error) }) {
            Ok(common) => common.check().volume_mm3.abs(),
            Err(_) => 0.0,
        }
    }

    fn roller(nominal: &str, cage: bool) -> Solid {
        Solid {
            primitive: Primitive::Part,
            part_kind: Some("bearing".into()),
            rolling: Some("roller".into()),
            nominal: Some(nominal.into()),
            cage: Some(cage),
            ..Solid::default()
        }
    }

    #[test]
    fn roller_204_rings_touch_rollers_and_cage_clears_every_piece() {
        let (width, dw, lw, count) = (14.0_f64, 7.5_f64, 7.5_f64, 12usize);
        // The raceways as printed: Schaeffler's E 41.5 for N204, NSK's F 26.5 for NUP204 (§12).
        let (want_in, want_out) = (26.5 * 0.5, 41.5 * 0.5);
        let z_mid = width * 0.5;
        for (name, inner_ribs, washer) in [("NU204", 0, false), ("NJ204", 1, false), ("NUP204", 1, true), ("N204", 2, false)] {
            let shape = match build_bearing(&roller(name, true)) {
                Ok(s) => s,
                Err(err) if err.contains("Open CASCADE") => return,
                Err(err) => panic!("{name}: {err}"),
            };
            let mut solids = shape.solids().expect("solids");
            let pieces = 2 + usize::from(washer) + count + 1;
            assert_eq!(solids.len(), pieces, "{name}: rings, washer, rollers and cage are each one solid");
            let mut cage = solids.pop().expect("cage");
            let mut inner = solids.remove(0);
            let mut outer_ring = solids.remove(0);
            let mut washer_piece = washer.then(|| solids.remove(0));
            let mut roller0 = solids.remove(0);

            // The inner ring alone: its raceway at the mid-plane is F/2 = (Dm − Dw)/2. A cylinder's mesh has vertices
            // only on its edges, so read the corners of the triangles that cross the mid-plane: they lie on the faces
            // the plane cuts (the bore and the raceway).
            let in_pts = vertices(&mut inner, 0.01);
            let in_race = crossing(&in_pts, z_mid).into_iter().map(|p| p[0].hypot(p[1])).fold(f64::NEG_INFINITY, f64::max);
            assert!((in_race - want_in).abs() < 0.01, "{name} inner raceway {in_race:.4} != {want_in:.4}");
            // The outer ring alone: its raceway at the mid-plane is E/2 = (Dm + Dw)/2.
            let out_pts = vertices(&mut outer_ring, 0.01);
            let out_race = crossing(&out_pts, z_mid).into_iter().map(|p| p[0].hypot(p[1])).fold(f64::INFINITY, f64::min);
            assert!((out_race - want_out).abs() < 0.01, "{name} outer raceway {out_race:.4} != {want_out:.4}");
            // Roller 0 alone spans exactly from F/2 to E/2 (it sits on +X at phase 0) and is Lw long.
            let r_pts = vertices(&mut roller0, 0.01);
            let r_min = r_pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
            let r_max = r_pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
            let z_lo = r_pts.iter().map(|p| p[2]).fold(f64::INFINITY, f64::min);
            let z_hi = r_pts.iter().map(|p| p[2]).fold(f64::NEG_INFINITY, f64::max);
            assert!((r_min - want_in).abs() < 0.01 && (r_max - want_out).abs() < 0.01, "{name} roller 0 spans {r_min:.4}..{r_max:.4}");
            assert!((z_hi - z_lo - lw).abs() < 0.01, "{name} roller length {}", z_hi - z_lo);
            // Touching is not crossing: no shared volume between roller 0 and either ring.
            assert!(shared_volume(&roller0, &inner) < 1e-6, "{name}: roller 0 inside the inner ring");
            assert!(shared_volume(&roller0, &outer_ring) < 1e-6, "{name}: roller 0 inside the outer ring");

            // nu's inner ring is a plain cylinder: nothing of it reaches past the raceway, so it slides out along Z.
            let in_max = in_pts.iter().map(|p| p[0].hypot(p[1])).fold(f64::NEG_INFINITY, f64::max);
            if inner_ribs == 0 && !washer {
                assert!((in_max - want_in).abs() < 1e-3, "{name}: the inner ring has a rib ({in_max:.4} > {want_in:.4})");
            } else {
                assert!(in_max > want_in + 0.25 * dw - 0.01, "{name}: the inner ring has no rib ({in_max:.4})");
            }

            // The cage is one connected solid, and shares no volume with the rings, the washer or a roller.
            assert_eq!(cage.check().solids, 1, "{name}: the cage is one solid");
            assert!(shared_volume(&cage, &inner) == 0.0, "{name}: cage crosses the inner ring");
            assert!(shared_volume(&cage, &outer_ring) == 0.0, "{name}: cage crosses the outer ring");
            assert!(shared_volume(&cage, &roller0) == 0.0, "{name}: cage crosses roller 0");
            let cage_pts = vertices(&mut cage, 0.01);
            let c_lo = cage_pts.iter().map(|p| p[2]).fold(f64::INFINITY, f64::min);
            let c_hi = cage_pts.iter().map(|p| p[2]).fold(f64::NEG_INFINITY, f64::max);
            assert!(c_hi - c_lo > lw + 0.5, "{name}: the cage's side rings run past the rollers ({c_lo:.3}..{c_hi:.3})");

            // nup's washer: its own solid from the rib's place to the top face, clear of the inner ring and the cage.
            if let Some(w) = washer_piece.as_mut() {
                let w_pts = vertices(w, 0.01);
                let w_lo = w_pts.iter().map(|p| p[2]).fold(f64::INFINITY, f64::min);
                let w_hi = w_pts.iter().map(|p| p[2]).fold(f64::NEG_INFINITY, f64::max);
                assert!((w_lo - (z_mid + lw * 0.5 + ROLLER_END_PLAY)).abs() < 1e-3 && (w_hi - width).abs() < 1e-3, "{name}: washer {w_lo:.3}..{w_hi:.3}");
                assert!(shared_volume(w, &inner) < 1e-6, "{name}: washer crosses the inner ring");
                assert!(shared_volume(&cage, w) == 0.0, "{name}: cage crosses the washer");
                assert_eq!(w.check().solids, 1, "{name}: the washer is one solid");
            }
        }
    }

    /// The catalogue's numbers, as read (§12): row, rollers, printed outer raceway E, and Schaeffler Bearinx's basic
    /// frequency factors FTFF_i (cage, inner ring turning), BPFFO and BPFFI.
    const PRINTED: [(&str, f64, f64, f64, f64, f64); 3] = [
        ("202", 11.0, 30.3, 0.3891, 4.2802, 6.7198),
        ("203", 11.0, 35.1, 0.3864, 4.25, 6.75),
        ("204", 12.0, 41.5, 0.3897, 4.6765, 7.3235),
    ];

    #[test]
    fn roller_rows_meet_the_printed_raceway_and_bearinx_factors() {
        for (size, count, e, ftf_i, bpfo, bpfi) in PRINTED {
            let name = format!("NU{size}");
            let shape = match build_bearing(&roller(&name, false)) {
                Ok(s) => s,
                Err(err) if err.contains("Open CASCADE") => return,
                Err(err) => panic!("{name}: {err}"),
            };
            let mut solids = shape.solids().expect("solids");
            assert_eq!(solids.len(), 2 + count as usize, "{name}: rings and rollers");
            let mut inner = solids.remove(0);
            let mut outer_ring = solids.remove(0);
            let mut roller0 = solids.remove(0);
            let width = bearing_table().iter().find(|r| r.rolling == "roller" && r.name == size).expect("row").width;
            let z_mid = width * 0.5;
            // Measured on the solids: the raceways where the mid-plane cuts each ring, and roller 0's span across.
            let out_race = crossing(&vertices(&mut outer_ring, 0.005), z_mid)
                .into_iter()
                .map(|p| p[0].hypot(p[1]))
                .fold(f64::INFINITY, f64::min);
            let in_race = crossing(&vertices(&mut inner, 0.005), z_mid)
                .into_iter()
                .map(|p| p[0].hypot(p[1]))
                .fold(f64::NEG_INFINITY, f64::max);
            let r_pts = vertices(&mut roller0, 0.005);
            let r_min = r_pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
            let r_max = r_pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
            assert!((2.0 * out_race - e).abs() < 0.01, "{name}: outer raceway {:.4} vs printed E {e}", 2.0 * out_race);
            // The rollers touch both raceways, so Dw is the gap between them (read off exact cylinders) and the
            // roller's own span agrees within the chord.
            let (dw, dm) = (out_race - in_race, in_race + out_race);
            assert!((r_max - r_min - dw).abs() < 0.01, "{name}: roller span {:.4} vs raceway gap {dw:.4}", r_max - r_min);
            let gamma = dw / dm;
            let (ftf, bo, bi) = ((1.0 - gamma) * 0.5, count * (1.0 - gamma) * 0.5, count * (1.0 + gamma) * 0.5);
            println!(
                "{name}: E {:.4} (printed {e}), Dm {dm:.4}, Dw {dw:.4}, FTF {ftf:.4} ({ftf_i}), BPFO {bo:.4} ({bpfo}), BPFI {bi:.4} ({bpfi})",
                2.0 * out_race
            );
            assert!((ftf - ftf_i).abs() < 0.002, "{name}: FTF {ftf:.5} vs Bearinx {ftf_i}");
            assert!((bo - bpfo).abs() < 0.002, "{name}: BPFO {bo:.5} vs Bearinx {bpfo}");
            assert!((bi - bpfi).abs() < 0.002, "{name}: BPFI {bi:.5} vs Bearinx {bpfi}");
        }
    }

    #[test]
    fn roller_layout_matches_fixture() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct FixtureRow {
            name: String,
            form: String,
            bore: f64,
            outer: f64,
            width: f64,
            element_diameter: f64,
            element_length: f64,
            pitch_diameter: f64,
            race_in: f64,
            race_out: f64,
            rib_h: f64,
            z_race: f64,
            chamfer: f64,
            corner: f64,
            outer_ribs: u8,
            inner_ribs: u8,
            washer: bool,
            inner_land_r: f64,
            cage_r_in: f64,
            cage_r_out: f64,
            cage_z_half: f64,
            cage_window_r: f64,
            cage_window_half_l: f64,
        }
        let all: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/bearing-layouts.json")).expect("fixture");
        let rows: Vec<FixtureRow> = all
            .into_iter()
            .filter(|row| row["rolling"] == "roller")
            .map(|row| serde_json::from_value(row).expect("roller fixture row"))
            .collect();
        assert_eq!(rows.len(), 12, "NU, NJ, NUP and N of 202, 203 and 204");
        for row in &rows {
            let form = RollerForm::parse(&row.form).expect("form");
            let (_, size) = roller_designation(&row.name).expect("designation");
            let table_row = bearing_table().iter().find(|r| r.rolling == "roller" && r.name == size).expect("table row");
            let pitch_d = roller_pitch_d(table_row, true, row.bore, row.outer, row.element_diameter);
            let near = |a: f64, b: f64, label: &str| {
                assert!((a - b).abs() < 1e-12, "{} {label}: kernel {a:.15} != fixture {b:.15}", row.name);
            };
            near(pitch_d, row.pitch_diameter, "pitch_diameter");
            let lay = roller_layout((row.bore, row.outer, row.width), pitch_d, row.element_diameter, row.element_length, form);
            let cage = roller_cage_layout(&lay);
            near(lay.race_in, row.race_in, "race_in");
            near(lay.race_out, row.race_out, "race_out");
            near(lay.rib_h, row.rib_h, "rib_h");
            near(lay.z_race, row.z_race, "z_race");
            near(lay.chamfer, row.chamfer, "chamfer");
            near(lay.corner, row.corner, "corner");
            near(lay.inner_land_r(), row.inner_land_r, "inner_land_r");
            near(cage.r_in, row.cage_r_in, "cage_r_in");
            near(cage.r_out, row.cage_r_out, "cage_r_out");
            near(cage.z_half, row.cage_z_half, "cage_z_half");
            near(cage.window_r, row.cage_window_r, "cage_window_r");
            near(cage.window_half_l, row.cage_window_half_l, "cage_window_half_l");
            assert_eq!(lay.outer_ribs, row.outer_ribs, "{} outer ribs", row.name);
            assert_eq!(lay.inner_ribs, row.inner_ribs, "{} inner ribs", row.name);
            assert_eq!(lay.washer, row.washer, "{} washer", row.name);
            // The cage passes under the outer ribs and over the inner ribs.
            assert!(cage.r_out < lay.race_out - lay.rib_h && cage.r_in > lay.race_in + lay.rib_h, "{} cage meets a rib", row.name);
        }
    }

    #[test]
    fn needle_raceways_cup_cage_and_fixture() {
        let all: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/bearing-layouts.json"))
                .unwrap();
        for fx in all.iter().filter(|v| v["rolling"] == "needle") {
            let name = fx["name"].as_str().unwrap();
            let f = |k: &str| fx[k].as_f64().unwrap();
            let form = fx["form"].as_str().unwrap();
            let lay = needle_layout(
                (f("bore"), f("outer"), f("width")),
                f("pitchDiameter"),
                f("elementDiameter"),
                f("elementLength"),
                form == "na",
            );
            let cl = roller_cage_layout(&lay);
            for (k, v) in [
                ("raceIn", lay.race_in),
                ("raceOut", lay.race_out),
                ("ribH", lay.rib_h),
                ("zRace", lay.z_race),
                ("chamfer", lay.chamfer),
                ("corner", lay.corner),
                ("innerLandR", lay.inner_land_r()),
                ("cageRIn", cl.r_in),
                ("cageROut", cl.r_out),
                ("cageZHalf", cl.z_half),
                ("cageWindowR", cl.window_r),
                ("cageWindowHalfL", cl.window_half_l),
            ] {
                assert!(
                    (v - f(k)).abs() < 1e-12,
                    "{name} fixture {k}: {v} vs {}",
                    f(k)
                );
            }
            let mut spec = roller(name, true);
            spec.rolling = Some("needle".into());
            let shape = match build_bearing(&spec) {
                Ok(s) => s,
                Err(e)
                    if e.contains("Open CASCADE")
                        && std::env::var_os("LIME_REQUIRE_OCCT").is_none() =>
                {
                    return;
                }
                Err(e) => panic!("{name}: {e}"),
            };
            let mut solids = shape.solids().unwrap();
            let mut cage = solids.pop().unwrap();
            assert_eq!(cage.check().solids, 1, "{name} cage connected");
            for piece in &solids {
                assert_eq!(shared_volume(&cage, piece), 0.0, "{name} cage overlap");
            }
            let mut inner = if form == "na" {
                Some(solids.remove(0))
            } else {
                None
            };
            let mut outer = solids.remove(0);
            let op = vertices(&mut outer, 0.002);
            let race = crossing(&op, f("width") / 2.0)
                .iter()
                .map(|p| p[0].hypot(p[1]))
                .fold(f64::INFINITY, f64::min);
            assert!((race - f("raceOut")).abs() < 0.01, "{name} outer raceway");
            let mut needle = solids.remove(0);
            let pts = vertices(&mut needle, 0.002);
            let min = pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
            let max = pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
            assert!(
                (min - f("raceIn")).abs() < 0.01 && (max - race).abs() < 0.01,
                "{name} needle contact"
            );
            assert!(
                shared_volume(&needle, &outer) < 1e-6,
                "{name} needle penetrates outer"
            );
            if let Some(inner) = inner.as_mut() {
                let pts = vertices(inner, 0.002);
                let race = crossing(&pts, f("width") / 2.0)
                    .iter()
                    .map(|p| p[0].hypot(p[1]))
                    .fold(f64::NEG_INFINITY, f64::max);
                assert!((race - min).abs() < 0.01, "{name} inner raceway");
                assert!(
                    shared_volume(&needle, inner) < 1e-6,
                    "{name} needle penetrates inner"
                );
            } else {
                assert!(
                    (2.0 * min - f("bore")).abs() < 0.01,
                    "{name} inner needle envelope"
                );
            }
            if form == "hk" {
                assert!(
                    (f("outer") / 2.0 - race - 0.5).abs() < 0.01,
                    "HK cup wall t=0.5"
                );
            }
            println!(
                "needle {name}: raceways {min:.6}..{race:.6}; needle max {max:.6}; cup wall {:.6}; cage one connected solid, zero overlap with every piece",
                f("outer") / 2.0 - race
            );
            // Measure the sourced rows' factors from the exact layout.
            println!("needle {name}: fixture geometry matched");
            let _ = vertices(&mut cage, 0.01);
        }
        for row in bearing_table().iter().filter(|r| r.rolling == "needle") {
            assert!(row.outer <= 50.0);
            let fw = row.raceway_diameter.unwrap();
            let t = (row.outer - fw) / 2.0 - row.element_diameter;
            let dw = derived_needle_diameter((row.outer - fw) / 2.0 - t);
            let lw = ((row.width - 2.4 * t + 1e-9) * 5.0).floor() / 5.0;
            let z = (std::f64::consts::PI * (fw + dw) * 0.64 / dw).floor();
            println!(
                "needle row {}: Dw table {} derived {dw} (error {:+.4}%); Lw table {} derived {lw} (error {:+.4}%); count table {} derived {z} (error {:+.0}); derived {:?}",
                row.name,
                row.element_diameter,
                100.0 * (dw - row.element_diameter) / row.element_diameter,
                row.element_length.unwrap(),
                100.0 * (lw - row.element_length.unwrap()) / row.element_length.unwrap(),
                row.element_count,
                z - f64::from(row.element_count),
                row.derived
            );
        }
    }

    #[test]
    fn needle_all_twelve_bearinx_factors_and_derivation_errors() {
        let readings: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/needle-frequencies.json")).unwrap();
        assert_eq!(readings.len(), 12);
        for reading in readings {
            let nominal = reading["nominal"].as_str().unwrap();
            let (form, key) = needle_designation(nominal).unwrap();
            let row = bearing_table().iter().find(|r| r.name == key).unwrap();
            assert!(
                !row.derived
                    .iter()
                    .any(|k| k == "elementCount" || k == "elementDiameter")
            );
            assert!(
                row.source
                    .contains("Dw from Bearinx factors (implied, not printed)")
            );
            let fw = reading["fw"].as_f64().unwrap();
            let f = |k: &str| reading[k].as_f64().unwrap();
            let dw = row.element_diameter;
            let gamma = dw / (fw + dw);
            let ftf = (1.0 - gamma) / 2.0;
            let bpfo = f64::from(row.element_count) * ftf;
            let bpfi = f64::from(row.element_count) * (1.0 - ftf);
            for (k, v) in [("ftf", ftf), ("bpfo", bpfo), ("bpfi", bpfi)] {
                assert!((v - f(k)).abs() < 0.002, "{nominal} {k}: {v} vs {}", f(k));
            }
            assert_eq!(f64::from(row.element_count), f("bpfo") + f("bpfi"));
            assert_eq!(dw, f("usedDiameter"));
            let t = (row.outer - fw) / 2.0 - dw;
            let derived_dw = derived_needle_diameter((row.outer - fw) / 2.0 - t);
            let derived_z = (std::f64::consts::PI * (fw + derived_dw) * 0.64 / derived_dw).floor();
            let derived_lw = ((row.width - 2.4 * t + 1e-9) * 5.0).floor() / 5.0;
            println!(
                "needle {}: Dw unrounded {:.9}, used {dw}, snapped {}; FTF {ftf:.6} vs {}; BPFO {bpfo:.6} vs {}; BPFI {bpfi:.6} vs {}; derived Dw {derived_dw} (error {:+.4}%), Lw {derived_lw} (error {:+.4}%), count {derived_z} vs {} (error {:+.0})",
                reading["designation"].as_str().unwrap(),
                f("unsnappedDiameter"),
                reading["snapped"],
                f("ftf"),
                f("bpfo"),
                f("bpfi"),
                100.0 * (derived_dw - dw) / dw,
                100.0 * (derived_lw - row.element_length.unwrap()) / row.element_length.unwrap(),
                row.element_count,
                derived_z - f64::from(row.element_count)
            );
            let mut spec = roller(nominal, false);
            spec.rolling = Some("needle".into());
            spec.element_count = Some(f64::from(row.element_count));
            let shape = match build_bearing(&spec) {
                Ok(s) => s,
                Err(e)
                    if e.contains("Open CASCADE")
                        && std::env::var_os("LIME_REQUIRE_OCCT").is_none() =>
                {
                    continue;
                }
                Err(e) => panic!("{nominal}: {e}"),
            };
            let mut pieces = shape.solids().unwrap();
            let offset = usize::from(form == "na");
            let out_race = crossing(&vertices(&mut pieces[offset], 0.002), row.width / 2.0)
                .iter()
                .map(|p| p[0].hypot(p[1]))
                .fold(f64::INFINITY, f64::min);
            assert!(
                (2.0 * out_race - fw - 2.0 * dw).abs() < 0.01,
                "{nominal} measured raceway"
            );
        }
    }

    #[test]
    fn custom_hk_count_uses_calibrated_derivation() {
        for (bore, outer, count) in [(8.0,12.0,12),(10.0,14.0,15),(12.0,16.0,18)] {
            let mut spec = roller("custom",true);
            spec.rolling=Some("needle".into());spec.bore=Some(bore);spec.diameter=Some(outer);spec.height=10.0;
            let shape = match build_bearing(&spec) {
                Ok(s)=>s,
                Err(e) if e.contains("Open CASCADE") && std::env::var_os("LIME_REQUIRE_OCCT").is_none()=>return,
                Err(e)=>panic!("custom HK {bore}: {e}"),
            };
            assert_eq!(shape.solids().unwrap().len(),count+2,"custom HK {bore}: cup, {count} needles and cage");
        }
    }

    #[test]
    fn roller_designations_and_table() {
        assert_eq!(roller_designation("NU204"), Some((RollerForm::Nu, "204")));
        assert_eq!(roller_designation("nup202"), Some((RollerForm::Nup, "202")));
        assert_eq!(roller_designation("NJ203"), Some((RollerForm::Nj, "203")));
        assert_eq!(roller_designation("N204"), Some((RollerForm::N, "204")));
        assert_eq!(roller_designation("608"), None);
        assert_eq!(roller_designation("NU"), None);
        let rollers: Vec<&BearingRow> = bearing_table().iter().filter(|r| r.rolling == "roller").collect();
        assert_eq!(rollers.len(), 3);
        assert_eq!(bearing_table().iter().filter(|r| r.rolling == "ball").count(), 25);
        for row in rollers {
            assert_eq!(row.forms, ["nu", "nj", "nup", "n"], "{} forms", row.name);
            assert!(row.element_length.is_some() && row.raceway.is_some() && row.raceway_diameter.is_some());
            assert_eq!(row.derived, ["elementLength"], "{} derived columns", row.name);
        }
    }

    /// Recipe API 1.22 (docs/plan-bearings.md M7): `lime_recipe::horology::bearing` reads every row as this kernel
    /// parses it, with the kernel's pitch rule and the kernel's reading of a roller or needle name.
    #[test]
    fn recipe_bearings_are_the_kernels_rows() {
        use lime_recipe::horology::{bearing, BEARINGS};
        let names: Vec<&str> = bearing_table().iter().map(|row| row.name.as_str()).collect();
        assert_eq!(names, BEARINGS.to_vec(), "horology::BEARINGS lists the table's rows in order");
        for row in bearing_table() {
            let b = bearing(&row.name).unwrap_or_else(|| panic!("horology::bearing({}) is None", row.name));
            assert_eq!(b.name, row.name);
            assert_eq!(b.rolling, row.rolling, "{} rolling", row.name);
            assert_eq!(b.forms, row.forms, "{} forms", row.name);
            assert_eq!((b.bore, b.outer, b.width), (row.bore, row.outer, row.width), "{} boundary", row.name);
            assert_eq!(b.open_width, row.open_width.unwrap_or(row.width), "{} open width", row.name);
            assert_eq!(b.element_count as i32, row.element_count, "{} element count", row.name);
            assert_eq!(b.element_diameter, row.element_diameter, "{} element diameter", row.name);
            assert_eq!(b.element_length, row.element_length, "{} element length", row.name);
            assert_eq!(b.cup_wall, row.cup_wall, "{} cup wall", row.name);
            assert_eq!(b.derived, row.derived, "{} derived", row.name);
            assert_eq!(b.source, row.source, "{} source", row.name);
            let pitch = if row.rolling == "ball" {
                // The groove bottoms sit a ball radius either side of the pitch circle.
                let lay = bearing_ring_layout(row.bore, row.outer, row.width, row.element_diameter);
                lay.r_in_bot + lay.r_out_bot
            } else {
                roller_pitch_d(row, true, row.bore, row.outer, row.element_diameter)
            };
            assert!((b.pitch_diameter - pitch).abs() < 1e-12, "{} pitch {} != kernel {pitch}", row.name, b.pitch_diameter);
        }
        for row in bearing_table().iter().filter(|r| r.rolling == "roller") {
            for form in ["NU", "NJ", "NUP", "N"] {
                let name = format!("{form}{}", row.name);
                let (kernel_form, size) = roller_designation(&name).unwrap();
                let b = bearing(&name).unwrap();
                assert_eq!((b.name.as_str(), b.form.as_deref()), (size, Some(kernel_form.word())), "{name}");
            }
        }
        for row in bearing_table().iter().filter(|r| r.rolling == "needle") {
            let mut asked = vec![row.name.clone()];
            if row.name.starts_with("NA") {
                asked.push(format!("R{}", row.name));
            }
            for name in asked {
                let (kernel_form, key) = needle_designation(&name).unwrap();
                let b = bearing(&name).unwrap();
                assert_eq!((b.name.as_str(), b.form.as_deref()), (key.as_str(), Some(kernel_form)), "{name}");
                let bore = if kernel_form == "rna" { row.raceway_diameter.unwrap() } else { row.bore };
                assert_eq!(b.bore, bore, "{name} bore");
            }
        }
    }
}

/// M6a (docs/plan-bearings.md §4 B9, §13 B14): print-in-place ball & NU V-groove roller solids and the fit coupon.
#[cfg(test)]
mod print_tests {
    use super::*;
    use super::super::ffi::{lime_tree_join, lime_tree_mesh, lime_tree_shape_distance, MeshView};
    use super::super::shape::Mesh;
    use std::path::PathBuf;
    use std::ptr::NonNull;
    use std::time::Instant;

    fn shape_distance(a: &Shape, b: &Shape) -> f64 {
        let mut dist = 0.0;
        let mut error: *mut std::os::raw::c_char = std::ptr::null_mut();
        let ok = unsafe { lime_tree_shape_distance(a.raw(), b.raw(), &mut dist, &mut error) };
        let msg = super::super::shape::take_text(error);
        assert_eq!(ok, 1, "BRepExtrema distance failed: {msg:?}");
        dist
    }

    fn triangles(shape: &mut Shape, chord: f64) -> Vec<[[f64; 3]; 3]> {
        let mut view = MeshView {
            positions: std::ptr::null(),
            positions_bytes: 0,
            normals: std::ptr::null(),
            normals_bytes: 0,
            triangles: std::ptr::null(),
            triangles_bytes: 0,
            edge_points: std::ptr::null(),
            edge_points_bytes: 0,
            edge_offsets: std::ptr::null(),
            edge_offsets_bytes: 0,
            meta: std::ptr::null(),
        };
        let mut error: *mut std::os::raw::c_char = std::ptr::null_mut();
        let raw = unsafe { lime_tree_mesh(shape.0.as_ptr(), chord, 0, &mut view, &mut error) };
        let _ = super::super::shape::take_text(error);
        let mesh = NonNull::new(raw).map(Mesh).expect("piece mesh");
        let bytes = unsafe { mesh.bytes(view.positions, view.positions_bytes) };
        let pts: Vec<[f64; 3]> = bytes
            .chunks_exact(12)
            .map(|c| {
                let w = |i: usize| f64::from(f32::from_le_bytes(c[i..i + 4].try_into().unwrap()));
                [w(0), w(4), w(8)]
            })
            .collect();
        pts.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect()
    }

    fn bbox_of(tris: &[[[f64; 3]; 3]]) -> ([f64; 3], [f64; 3]) {
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for t in tris {
            for p in t {
                for i in 0..3 {
                    lo[i] = lo[i].min(p[i]);
                    hi[i] = hi[i].max(p[i]);
                }
            }
        }
        (lo, hi)
    }

    fn print_ball_608(clearance: f64) -> Solid {
        Solid {
            primitive: Primitive::Part,
            part_kind: Some("bearing".into()),
            rolling: Some("ball".into()),
            nominal: Some("608".into()),
            variant: Some("print".into()),
            clearance: Some(clearance),
            ..Solid::default()
        }
    }

    fn print_roller_608(clearance: f64) -> Solid {
        Solid {
            primitive: Primitive::Part,
            part_kind: Some("bearing".into()),
            rolling: Some("roller".into()),
            form: Some("nu".into()),
            nominal: Some("custom".into()),
            bore: Some(8.0),
            diameter: Some(22.0),
            height: 7.0,
            element_diameter: Some(4.0),
            variant: Some("print".into()),
            clearance: Some(clearance),
            ..Solid::default()
        }
    }

    #[test]
    fn print_608_ball_and_roller_geometry_clearance_and_capture() {
        type PrintCase = (&'static str, f64, usize, bool, fn(f64) -> Solid);
        let cases: [PrintCase; 6] = [
            ("ball-0.15", 0.15, 7, false, print_ball_608),
            ("ball-0.20", 0.20, 7, false, print_ball_608),
            ("ball-0.25", 0.25, 7, false, print_ball_608),
            ("roller-0.15", 0.15, 9, true, print_roller_608),
            ("roller-0.20", 0.20, 9, true, print_roller_608),
            ("roller-0.25", 0.25, 9, true, print_roller_608),
        ];

        for (label, clearance, want_elements, is_roller, make_spec) in cases {
            let spec = make_spec(clearance);
            let t0 = Instant::now();
            let shape = match build_bearing(&spec) {
                Ok(s) => s,
                Err(err) if err.contains("Open CASCADE") => return,
                Err(err) => panic!("{label}: {err}"),
            };
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let elem_d = if is_roller { 4.0 } else { 3.969 };

            // 1. Envelope 22 x 22 x 7 within 0.01 mm.
            let mut shape = shape;
            let (lo, hi) = bbox_of(&triangles(&mut shape, 0.002));
            let dx = hi[0] - lo[0];
            let dy = hi[1] - lo[1];
            let dz = hi[2] - lo[2];
            assert!((dx - 22.0).abs() < 0.01, "{label}: dx={dx:.4}");
            assert!((dy - 22.0).abs() < 0.01, "{label}: dy={dy:.4}");
            assert!((dz - 7.0).abs() < 0.01, "{label}: dz={dz:.4}");
            assert!(lo[2].abs() < 0.01, "{label}: min_z={:.4}", lo[2]);

            // 2. Solid count = 2 + elements, pairwise disjoint (BRepExtrema distance > 0).
            let mut solids = shape.solids().expect("solids");
            assert_eq!(solids.len(), 2 + want_elements, "{label}: expected 2 + {want_elements} solids");
            let mut min_pair = f64::INFINITY;
            for i in 0..solids.len() {
                for j in (i + 1)..solids.len() {
                    let d = shape_distance(&solids[i], &solids[j]);
                    assert!(d > 1e-4, "{label}: solids {i} and {j} are not disjoint (dist={d:.6})");
                    min_pair = min_pair.min(d);
                }
            }

            // 3. Ring-to-element minimum distance = clearance within 0.01 mm.
            let mut min_in_d = f64::INFINITY;
            let mut max_in_d = 0.0_f64;
            let mut min_out_d = f64::INFINITY;
            let mut max_out_d = 0.0_f64;
            for k in 0..want_elements {
                let d_in = shape_distance(&solids[0], &solids[2 + k]);
                let d_out = shape_distance(&solids[1], &solids[2 + k]);
                assert!(
                    (d_in - clearance).abs() < 0.01,
                    "{label}: inner-to-elem[{k}] dist {d_in:.4} != {clearance:.4}"
                );
                assert!(
                    (d_out - clearance).abs() < 0.01,
                    "{label}: outer-to-elem[{k}] dist {d_out:.4} != {clearance:.4}"
                );
                min_in_d = min_in_d.min(d_in);
                max_in_d = max_in_d.max(d_in);
                min_out_d = min_out_d.min(d_out);
                max_out_d = max_out_d.max(d_out);
            }

            // 4. Element-to-element minimum distance >= 0.8 mm.
            let mut min_elem_gap = f64::INFINITY;
            for i in 0..want_elements {
                for j in (i + 1)..want_elements {
                    let d = shape_distance(&solids[2 + i], &solids[2 + j]);
                    min_elem_gap = min_elem_gap.min(d);
                }
            }
            assert!(
                min_elem_gap >= 0.8 - 1e-4,
                "{label}: element-to-element gap {min_elem_gap:.4} < 0.8 mm"
            );

            // 5. Captured: radial lip gap between inner and outer rings < Dw, and elements sit strictly between rings.
            let lip_gap = shape_distance(&solids[0], &solids[1]);
            assert!(
                lip_gap < elem_d - 0.5,
                "{label}: lip gap {lip_gap:.4} >= Dw {elem_d:.4} (element could escape axially)"
            );
            let (_, inner_hi) = bbox_of(&triangles(&mut solids[0], 0.05));
            let (_, outer_hi) = bbox_of(&triangles(&mut solids[1], 0.05));
            let (elem0_lo, elem0_hi) = bbox_of(&triangles(&mut solids[2], 0.05));
            let r_in_max = inner_hi[0];
            let elem_r_min = elem0_lo[0];
            let elem_r_max = elem0_hi[0];
            assert!(
                r_in_max > elem_r_min + 0.1,
                "{label}: inner lip {r_in_max:.4} does not overlap element inner edge {elem_r_min:.4}"
            );
            assert!(
                outer_hi[0] > elem_r_max + 0.5,
                "{label}: outer ring does not enclose element radially"
            );

            // 6. Roller only: every sampled face normal on the rings' grooves and the rollers is >= 45° from -Z.
            if is_roller {
                let check_overhang = |piece_label: &str, tris: &[[[f64; 3]; 3]], filter_groove: Option<(f64, f64)>| {
                    let mut min_angle_deg = 180.0_f64;
                    let mut checked = 0usize;
                    for &[a, b, c] in tris {
                        let z_max = a[2].max(b[2]).max(c[2]);
                        let z_min = a[2].min(b[2]).min(c[2]);
                        // Skip flat bottom face resting on the build plate (z = 0) and flat top face (z = 7).
                        if z_max < 0.02 || z_min > 6.98 {
                            continue;
                        }
                        if let Some((r_lo, r_hi)) = filter_groove {
                            let cx = (a[0] + b[0] + c[0]) / 3.0;
                            let cy = (a[1] + b[1] + c[1]) / 3.0;
                            let r = cx.hypot(cy);
                            if r < r_lo || r > r_hi {
                                continue;
                            }
                        }
                        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                        let n = [
                            ab[1] * ac[2] - ab[2] * ac[1],
                            ab[2] * ac[0] - ab[0] * ac[2],
                            ab[0] * ac[1] - ab[1] * ac[0],
                        ];
                        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                        if len < 1e-9 {
                            continue;
                        }
                        let nz = n[2] / len;
                        // Angle from straight down (-Z): cos(theta) = -nz.
                        let angle_deg = (-nz).clamp(-1.0, 1.0).acos().to_degrees();
                        min_angle_deg = min_angle_deg.min(angle_deg);
                        checked += 1;
                    }
                    assert!(checked > 20, "{label} {piece_label}: too few triangles sampled ({checked})");
                    assert!(
                        min_angle_deg >= 44.0,
                        "{label} {piece_label}: overhang angle {min_angle_deg:.2}° from -Z < 45°"
                    );
                    min_angle_deg
                };
                let inner_tris = triangles(&mut solids[0], 0.05);
                let outer_tris = triangles(&mut solids[1], 0.05);
                let roller_tris = triangles(&mut solids[2], 0.05);
                let a_in = check_overhang("inner groove", &inner_tris, Some((4.4, 7.5)));
                let a_out = check_overhang("outer groove", &outer_tris, Some((7.5, 10.6)));
                let a_rol = check_overhang("roller", &roller_tris, None);
                println!(
                    "{label}: built in {elapsed_ms:.1} ms | solids={} | d_in={min_in_d:.4}..{max_in_d:.4} | d_out={min_out_d:.4}..{max_out_d:.4} | elem_gap={min_elem_gap:.4} | lip_gap={lip_gap:.4} | min_angle_from_-Z=({a_in:.1}°, {a_out:.1}°, {a_rol:.1}°)",
                    solids.len()
                );
            } else {
                println!(
                    "{label}: built in {elapsed_ms:.1} ms | solids={} | d_in={min_in_d:.4}..{max_in_d:.4} | d_out={min_out_d:.4}..{max_out_d:.4} | elem_gap={min_elem_gap:.4} | lip_gap={lip_gap:.4}",
                    solids.len()
                );
            }
        }
    }

    #[test]
    fn print_bearing_refusals() {
        let base_ball = |f: fn(&mut Solid)| {
            let mut s = print_ball_608(0.2);
            f(&mut s);
            s
        };
        let base_roller = |f: fn(&mut Solid)| {
            let mut s = print_roller_608(0.2);
            f(&mut s);
            s
        };
        let cases: [(&str, Solid, &str); 12] = [
            (
                "ball missing clearance",
                base_ball(|s| s.clearance = None),
                "Give a clearance: the fit coupon sets the print default (milestone 6).",
            ),
            (
                "roller missing clearance",
                base_roller(|s| s.clearance = None),
                "Give a clearance: the fit coupon sets the print default (milestone 6).",
            ),
            (
                "clearance too low",
                base_ball(|s| s.clearance = Some(0.04)),
                "Bearing clearance must be between 0.05 and 0.5 mm.",
            ),
            (
                "clearance too high",
                base_ball(|s| s.clearance = Some(0.55)),
                "Bearing clearance must be between 0.05 and 0.5 mm.",
            ),
            (
                "needle print",
                Solid {
                    primitive: Primitive::Part,
                    part_kind: Some("bearing".into()),
                    rolling: Some("needle".into()),
                    nominal: Some("HK0810".into()),
                    variant: Some("print".into()),
                    clearance: Some(0.2),
                    ..Solid::default()
                },
                "A printed needle is too thin to turn: use rolling: roller with variant: print.",
            ),
            (
                "roller nj print",
                base_roller(|s| s.form = Some("nj".into())),
                "Only form nu prints: its V-grooves hold the rollers.",
            ),
            (
                "roller nup print",
                base_roller(|s| s.form = Some("nup".into())),
                "Only form nu prints: its V-grooves hold the rollers.",
            ),
            (
                "roller n print",
                base_roller(|s| s.form = Some("n".into())),
                "Only form nu prints: its V-grooves hold the rollers.",
            ),
            (
                "shields on print ball",
                base_ball(|s| s.shields = Some("both".into())),
                "Shields are not printed on print-in-place bearings.",
            ),
            (
                "cage on print ball",
                base_ball(|s| s.cage = Some(true)),
                "Cages are not printed on print-in-place bearings.",
            ),
            (
                "ball under 3 mm",
                base_ball(|s| s.nominal = Some("625".into())),
                "Printed balls need a 3 mm element at least.",
            ),
            (
                "roller under 3 mm",
                base_roller(|s| s.element_diameter = Some(2.5)),
                "Printed rollers need a 3 mm element at least.",
            ),
        ];
        for (label, spec, expect) in cases {
            let Err(err) = build_bearing(&spec) else {
                panic!("{label}: expected refusal `{expect}`");
            };
            assert!(err.contains(expect), "{label}: got `{err}`, expected `{expect}`");
        }
    }

    fn write_binary_stl(path: &std::path::Path, tris: &[[[f64; 3]; 3]]) {
        let mut buf = Vec::with_capacity(84 + tris.len() * 50);
        let mut header = [0u8; 80];
        let label = b"lime-slice bearing-coupon M6a";
        header[..label.len()].copy_from_slice(label);
        buf.extend_from_slice(&header);
        buf.extend_from_slice(&(tris.len() as u32).to_le_bytes());
        for &[a, b, c] in tris {
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let mut n = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            if len > 1e-12 {
                n = [n[0] / len, n[1] / len, n[2] / len];
            } else {
                n = [0.0, 0.0, 0.0];
            }
            for v in [n, a, b, c] {
                for x in v {
                    buf.extend_from_slice(&(x as f32).to_le_bytes());
                }
            }
            buf.extend_from_slice(&0u16.to_le_bytes());
        }
        std::fs::write(path, &buf).expect("write binary STL");
    }

    /// Cut `notch_count` (1, 2, or 3) rim notches into the outer ring's top face:
    /// 0.6 mm wide, 0.4 mm deep, 0.6 mm radial from outer rim (clear of the races).
    fn cut_rim_notches(outer_ring: Shape, outer_d: f64, width: f64, notch_count: usize) -> Shape {
        let r_out = outer_d * 0.5;
        let notch_w = 0.6;
        let notch_depth = 0.4;
        let notch_radial = 0.6;
        let pitch_deg = 10.0_f64;
        let start_deg = 90.0 - 0.5 * (notch_count as f64 - 1.0) * pitch_deg;
        let identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
        let mut current = outer_ring;
        for i in 0..notch_count {
            let deg = start_deg + (i as f64) * pitch_deg;
            let rad = deg.to_radians();
            // Place a box spanning from r_out - notch_radial to r_out + 0.5 radially,
            // width 0.6 mm tangentially, and z from width - 0.4 to width + 0.5.
            let box_len = notch_radial + 0.5;
            let mid_r = r_out - notch_radial + box_len * 0.5;
            let cx = mid_r * rad.cos();
            let cy = mid_r * rad.sin();
            let local_origin = [-box_len * 0.5, -notch_w * 0.5, 0.0];
            let delta = turned(local_origin, [0.0, 0.0, deg]);
            let cutter = Shape::primitive(&Solid {
                primitive: Primitive::Box,
                origin: [cx + delta[0], cy + delta[1], width - notch_depth],
                turn: [0.0, 0.0, deg],
                size: [box_len, notch_w, notch_depth + 0.5],
                ..Solid::default()
            })
            .expect("notch cutter");
            current = Shape::made(|error| unsafe {
                lime_tree_join(current.raw(), cutter.raw(), c"cut".as_ptr(), identity.as_ptr(), error)
            })
            .expect("cut rim notch");
        }
        current
    }

    /// Generate the 6 individual coupon STLs + the combined 2x3 `bearing-coupon.stl` in `samples/bearing-coupon/`.
    /// Run on request:
    ///   OCCT_ROOT=D:\occt-8.0.2 CARGO_BUILD_JOBS=4 cargo test -p lime-model-occt --lib print_tests::generate_bearing_coupon_stls -- --ignored --nocapture
    #[test]
    #[ignore]
    fn generate_bearing_coupon_stls() {
        let out_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("samples")
            .join("bearing-coupon");
        std::fs::create_dir_all(&out_dir).expect("create samples/bearing-coupon");

        let items: [(&str, f64, usize, [f64; 2], Solid); 6] = [
            ("ball-0.15", 0.15, 1, [0.0, 27.0], print_ball_608(0.15)),
            ("ball-0.20", 0.20, 2, [27.0, 27.0], print_ball_608(0.20)),
            ("ball-0.25", 0.25, 3, [54.0, 27.0], print_ball_608(0.25)),
            ("roller-0.15", 0.15, 1, [0.0, 0.0], print_roller_608(0.15)),
            ("roller-0.20", 0.20, 2, [27.0, 0.0], print_roller_608(0.20)),
            ("roller-0.25", 0.25, 3, [54.0, 0.0], print_roller_608(0.25)),
        ];

        let mut plate_tris: Vec<[[f64; 3]; 3]> = Vec::new();
        for (name, clearance, notches, [gx, gy], spec) in items {
            let shape = build_bearing(&spec).expect(name);
            let mut solids = shape.solids().expect("solids");
            let inner = solids.remove(0);
            let outer = cut_rim_notches(solids.remove(0), 22.0, 7.0, notches);
            let mut all = Vec::with_capacity(2 + solids.len());
            all.push(inner);
            all.push(outer);
            all.extend(solids);
            let refs: Vec<&Shape> = all.iter().collect();
            let mut compound = Shape::compound(&refs).expect("notched compound");
            let tris = triangles(&mut compound, 0.02);
            let stl_path = out_dir.join(format!("{name}.stl"));
            write_binary_stl(&stl_path, &tris);
            println!(
                "wrote {} ({} triangles, {} solids, clearance {clearance:.2}, {notches} notch(es))",
                stl_path.display(),
                tris.len(),
                all.len()
            );
            for &[a, b, c] in &tris {
                plate_tris.push([
                    [a[0] + gx, a[1] + gy, a[2]],
                    [b[0] + gx, b[1] + gy, b[2]],
                    [c[0] + gx, c[1] + gy, c[2]],
                ]);
            }
        }

        let plate_path = out_dir.join("bearing-coupon.stl");
        write_binary_stl(&plate_path, &plate_tris);
        println!("wrote {} ({} triangles total)", plate_path.display(), plate_tris.len());
    }
}
