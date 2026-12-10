// Valve spring: a generic valve train with a seated compression spring (recipe API 1.21, docs/plan-spring.md).
//
// A block with a bore and a guide boss, a valve whose stem runs through the bore, a retainer on the stem, a tappet
// over the stem tip, and a spring between the block's top face and the retainer. The tappet slides down and drives the
// valve 1:1; the spring follows its seats, so keying the tappet compresses it. The spring is sized with
// `lime_recipe::mech`: it is installed at `installed` mm, which must leave the lift above its minimum working length.
//
//   recipe_run {path: "samples/recipes/valve_spring.rs", params: {lift: 7, wire: 1.8, diameter: 15, coils: 5}}
//
// Every part is built in one world frame (Z up, the valve's axis on Z) and attached with zero offsets, so the joint
// pivots and the spring's seats are world numbers. A printed spring is a model of the spring, not a working one: the
// force it reports is a steel spring's, never simulated.
use lime_recipe::mech::{spring_min_installed, spring_min_length, spring_rate, spring_solid_height};
use lime_recipe::{ops, Json, Refusal, Session};

/// Valve springs have closed, ground ends: a flat seat at each end.
const ENDS: &str = "closed-ground";
/// The valve stem's diameter, and the running clearance a side in the bore, the guide boss and the retainer.
const STEM_D: f64 = 5.0;
const RUNNING_CLEARANCE: f64 = 0.15;
/// The block: its height, and the margin of material around the spring's outside diameter.
const BLOCK_H: f64 = 12.0;
const BLOCK_MARGIN: f64 = 6.0;
/// The guide boss inside the coils: its wall around the bore, and its height as a share of the spring's solid height,
/// so the retainer never reaches it.
const BOSS_WALL: f64 = 1.5;
const BOSS_SHARE: f64 = 0.5;
/// A fused piece starts this far inside the body it joins, so the two overlap (a piece that only touches is refused).
const FUSE_OVERLAP: f64 = 0.5;
/// The valve head under the block: its diameter, thickness, and the gap it stands below the block when shut.
const HEAD_D: f64 = 14.0;
const HEAD_T: f64 = 2.0;
const HEAD_GAP: f64 = 0.5;
/// The retainer: its lip beyond the spring's outside radius, and its thickness.
const RETAINER_LIP: f64 = 1.5;
const RETAINER_T: f64 = 3.0;
/// How far the stem stands above the retainer, the valve lash between the stem tip and the tappet, and the tappet.
const STEM_ABOVE: f64 = 3.0;
const VALVE_LASH: f64 = 0.2;
const TAPPET_D: f64 = 12.0;
const TAPPET_H: f64 = 8.0;
/// Cuts run this far past the faces they open.
const CUT_PAST: f64 = 1.0;
const ZERO: [f64; 3] = [0.0, 0.0, 0.0];
const DOWN: [f64; 3] = [0.0, 0.0, -1.0];

/// The tool's answer, or its sentence as this recipe's refusal (no panic).
#[track_caller]
fn or_refuse<T>(r: Result<T, Refusal>, s: &Session) -> T {
    match r {
        Ok(v) => v,
        Err(e) => s.refuse(&e.reason),
    }
}

/// A cylinder on the Z axis from `z0` to `z1` (world frame).
fn rod(radius: f64, z0: f64, z1: f64) -> Json {
    ops::cylinder(radius, z1 - z0).set("centre", [0.0, 0.0, 0.5 * (z0 + z1)])
}

/// A cut or fuse of a cylinder on the Z axis from `z0` to `z1`.
fn rod_op(op: &str, radius: f64, z0: f64, z1: f64) -> Json {
    ops::boolean_centre(op, ops::cylinder(radius, z1 - z0), [0.0, 0.0, 0.5 * (z0 + z1)])
}

fn main() {
    let mut s = Session::start();
    let lift = s.number("lift", 7.0).range(1.0, 10.0).step(0.5).unit("mm").label("Valve lift").get();
    let wire = s.number("wire", 1.8).range(1.0, 2.5).step(0.1).unit("mm").label("Wire diameter").get();
    let diameter = s.number("diameter", 15.0).range(12.0, 24.0).step(0.5).unit("mm").label("Mean coil diameter").get();
    let coils = s.number("coils", 5.0).range(4.0, 8.0).step(0.5).label("Total coils").get();
    let installed = s.number("installed", 21.0).range(8.0, 36.0).step(0.5).unit("mm").label("Installed length").get();
    let preload = s.number("preload", 3.0).range(0.5, 8.0).step(0.5).unit("mm").label("Preload (free minus installed)").get();

    // Section 8 of the plan: the spring must stay at or above its minimum working length at full lift.
    let solid_h = spring_solid_height(wire, coils, ENDS);
    let min_working = spring_min_length(wire, coils, ENDS);
    let min_installed = spring_min_installed(wire, coils, ENDS, lift);
    if installed < min_installed {
        s.refuse(&format!(
            "A {lift:.1} mm lift needs the spring installed at {min_installed:.2} mm or more (its minimum working length {min_working:.2} mm plus the lift); {installed:.2} mm is shorter."
        ));
    }
    let free_length = installed + preload;
    let rate = spring_rate(wire, diameter, coils, ENDS, None);

    // Where everything stands, Z up from the block's underside.
    let bore_r = 0.5 * STEM_D + RUNNING_CLEARANCE;
    let boss_r = bore_r + BOSS_WALL;
    let boss_h = BOSS_SHARE * solid_h;
    let seat_z = BLOCK_H;
    let retainer_z = seat_z + installed;
    let retainer_r = 0.5 * (diameter + wire) + RETAINER_LIP;
    let tip_z = retainer_z + RETAINER_T + STEM_ABOVE;
    let head_top = -HEAD_GAP;
    let block_side = diameter + wire + 2.0 * BLOCK_MARGIN;
    if boss_r + RUNNING_CLEARANCE >= 0.5 * (diameter - wire) {
        s.refuse(&format!("A {diameter:.1} mm coil of {wire:.1} mm wire is too narrow for the {:.1} mm guide boss.", 2.0 * boss_r));
    }

    // The block: a bore for the stem through it and through the guide boss the spring sits around.
    let block = s.solid_new(ops::cuboid(block_side, block_side, BLOCK_H).set("centre", [0.0, 0.0, 0.5 * BLOCK_H]).set("name", "Block"));
    let block = or_refuse(block, &s);
    let boss = s.apply(&block, rod_op("fuse", boss_r, seat_z - FUSE_OVERLAP, seat_z + boss_h));
    or_refuse(boss, &s);
    let bore = s.apply(&block, rod_op("cut", bore_r, -CUT_PAST, seat_z + boss_h + CUT_PAST));
    or_refuse(bore, &s);

    // The valve: a stem from its head, under the block, up past the retainer.
    let valve = s.solid_new(rod(0.5 * STEM_D, head_top - HEAD_T, tip_z).set("name", "Valve"));
    let valve = or_refuse(valve, &s);
    let head = s.apply(&valve, rod_op("fuse", 0.5 * HEAD_D, head_top - HEAD_T, head_top));
    or_refuse(head, &s);

    // The retainer: a disc with a hole for the stem; the spring's top seat is its underside.
    let retainer = s.solid_new(rod(retainer_r, retainer_z, retainer_z + RETAINER_T).set("name", "Retainer"));
    let retainer = or_refuse(retainer, &s);
    let hole = s.apply(&retainer, rod_op("cut", bore_r, retainer_z - CUT_PAST, retainer_z + RETAINER_T + CUT_PAST));
    or_refuse(hole, &s);

    // The tappet over the stem tip, the valve lash below it.
    let tappet = s.solid_new(rod(0.5 * TAPPET_D, tip_z + VALVE_LASH, tip_z + VALVE_LASH + TAPPET_H).set("name", "Tappet"));
    let tappet = or_refuse(tappet, &s);

    // The spring, at its free length: the seats set its length from here on.
    let spring = s.solid_new(ops::spring(wire, diameter, coils, ENDS, free_length).set("name", "Valve spring"));
    let spring = or_refuse(spring, &s);

    // The assembly: the valve and the tappet slide down on the block, the retainer rides the valve, the tappet drives
    // the valve 1:1 and stops at the lift.
    let placed = s.attach(&valve, &block, ZERO, ZERO);
    or_refuse(placed, &s);
    let placed = s.attach(&retainer, &valve, ZERO, ZERO);
    or_refuse(placed, &s);
    let placed = s.attach(&tappet, &block, ZERO, ZERO);
    or_refuse(placed, &s);
    let slid = s.slide(&valve, ZERO, DOWN);
    or_refuse(slid, &s);
    let slid = s.joint(&tappet, Json::obj().set("kind", "slide").set("pivot", ZERO).set("axis", DOWN).set("min", 0.0).set("max", lift));
    or_refuse(slid, &s);
    // No crate helper couples two slides: the tool's own `couple` field, the tappet as the lead.
    let coupled = s.call("model_place", Json::obj().set("object", tappet.object.as_str()).set("couple", Json::obj().set("driven", valve.object.as_str()).set("kind", "ratio").set("ratio", 1.0)));
    or_refuse(coupled, &s);

    // The spring between the block's top face and the retainer's underside, both on the axis.
    let seated = s.spring_seat(&spring, &block, [0.0, 0.0, seat_z], &retainer, [0.0, 0.0, retainer_z]);
    let seated = or_refuse(seated, &s);
    // The stop as the seat's reply gives it (it can be a little above the solid height); null when the reply has none.
    let stop = match seated.at("spring.stopMm").and_then(Json::as_f64) {
        Some(mm) => Json::from(mm),
        None => Json::Null,
    };

    s.done_with(
        &block,
        Json::obj()
            .set("installedMm", installed)
            .set("freeLengthMm", free_length)
            .set("atLiftMm", installed - lift)
            .set("solidHeightMm", solid_h)
            .set("stopMm", stop)
            .set("minWorkingMm", min_working)
            .set("minInstalledMm", min_installed)
            .set("rateNPerMm", rate),
    );
}
