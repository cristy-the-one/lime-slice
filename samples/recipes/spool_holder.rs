// Spool holder: a filament spool on a printed shaft that turns in two 608 bearings (recipe API 1.22,
// docs/plan-bearings.md milestone 7).
//
// A base plate, two uprights standing on it, a 608 seated in each upright, a printed shaft through both bearings, and
// a hub on the shaft that the spool sits on. Each upright's pocket is cut with the bearing's own seat tool
// (`ops::bearing("608").set("seat", "press")`), the shaft is sized with `horology::shaft` for the 608's bore, and each
// bearing is seated on the shaft with `Session::bearing_seat`. The first seat's reply offers the shaft's hinge
// (`makeHinge`), which the recipe sends; the second seat then reads that hinge. Turn the shaft in Pose and the cages
// follow at their ratio.
//
//   recipe_run {path: "samples/recipes/spool_holder.rs", params: {span: 90, hub: 50, allowance: 0.15}}
//
// Every part is built in its own frame the way it prints: the base flat, each upright lying on its back with its
// pocket facing up, the shaft and the hub standing on their ends. The assembly turns them into place: the base is the
// root, Z up, and the shaft's axis runs along X at `AXIS_HEIGHT` over the base's top.
use lime_recipe::horology::{self, Fit};
use lime_recipe::{ops, Json, Refusal, Session};

/// The bearing, from the shared table.
const BEARING: &str = "608";
/// The base plate: its thickness, and its margin past the uprights along the shaft and across it.
const BASE_T: f64 = 5.0;
const BASE_MARGIN: f64 = 5.0;
const BASE_DEPTH: f64 = 80.0;
/// The shaft's axis over the base's top: room for a 200 mm spool to turn clear of the base.
const AXIS_HEIGHT: f64 = 105.0;
/// An upright: its thickness along the shaft, its width across it, and how far it stands past the axis.
const UPRIGHT_T: f64 = 10.0;
const UPRIGHT_W: f64 = 30.0;
const UPRIGHT_ABOVE: f64 = 20.0;
/// The shaft stops this far inside each bearing's outer face, so its end is clear of the pocket's floor.
const SHAFT_SHORT: f64 = 0.5;
/// The hub's clearance a side on the shaft, and its gap to each upright.
const HUB_CLEARANCE: f64 = 0.15;
const HUB_GAP: f64 = 7.0;
/// Cuts run this far past the faces they open.
const CUT_PAST: f64 = 1.0;
const ZERO: [f64; 3] = [0.0, 0.0, 0.0];
/// An upright's own frame to the base's: its thickness (local Z) along the shaft, pointing in, its length (local Y)
/// up. The left one's pocket faces +X, the right one's -X.
const LEFT_TURN: [f64; 3] = [90.0, 0.0, 90.0];
const RIGHT_TURN: [f64; 3] = [90.0, 0.0, -90.0];
/// The shaft's own Z along the base's X, and so the left bearing's (its pocket faces +X). The right bearing faces -X.
const SHAFT_TURN: [f64; 3] = [0.0, 90.0, 0.0];
const RIGHT_BEARING_TURN: [f64; 3] = [0.0, -90.0, 0.0];

/// The tool's answer, or its sentence as this recipe's refusal (no panic).
#[track_caller]
fn or_refuse<T>(r: Result<T, Refusal>, s: &Session) -> T {
    match r {
        Ok(v) => v,
        Err(e) => s.refuse(&e.reason),
    }
}

fn main() {
    let mut s = Session::start();
    let span = s.number("span", 90.0).range(60.0, 140.0).step(1.0).unit("mm").label("Between the uprights").get();
    let hub_d = s.number("hub", 50.0).range(30.0, 80.0).step(1.0).unit("mm").label("Hub diameter").get();
    let allowance = s.number("allowance", 0.15).range(0.0, 0.5).step(0.05).unit("mm").label("Printer allowance").get();

    let bearing = match horology::bearing(BEARING) {
        Some(row) => row,
        None => s.refuse("The shared bearing table has no 608."),
    };
    let width = bearing.width;
    // The pocket the seat tool cuts (the kernel's own sum), and a shaft that slides into the bore.
    let pocket_d = bearing.seat(Fit::Press, allowance);
    let shaft_d = match horology::shaft(bearing.bore, Fit::Sliding, allowance) {
        Some(d) => d,
        None => s.refuse("The 608's bore is outside the ISO 286 fit table."),
    };

    // Where everything stands, in the base's frame: Z up from its underside, the shaft along X.
    let axis_z = BASE_T + AXIS_HEIGHT;
    let upright_h = AXIS_HEIGHT + UPRIGHT_ABOVE;
    let shaft_l = span + 2.0 * (width - SHAFT_SHORT);
    let hub_l = span - 2.0 * HUB_GAP;
    let base_l = span + 2.0 * (UPRIGHT_T + BASE_MARGIN);
    if 0.5 * hub_d + BASE_T >= axis_z {
        s.refuse(&format!("A {hub_d:.0} mm hub does not clear the base under a {AXIS_HEIGHT:.0} mm axis."));
    }

    // The base plate, flat.
    let base = s.solid_new(ops::cuboid(base_l, BASE_DEPTH, BASE_T).set("name", "Base"));
    let base = or_refuse(base, &s);

    // The uprights, each lying on its back: Y is its length, the axis `AXIS_HEIGHT` from its foot, and the pocket cut
    // from its top face (the inner face once it stands) as deep as the bearing is wide, with the seat tool's through
    // bore clearing the inner ring.
    let pocket_y = -0.5 * upright_h + AXIS_HEIGHT;
    let seat_tool = ops::bearing(BEARING).set("seat", "press").set("allowance", allowance);
    let mut uprights = Vec::new();
    for name in ["Left upright", "Right upright"] {
        let upright = s.solid_new(ops::cuboid(UPRIGHT_W, upright_h, UPRIGHT_T).set("name", name));
        let upright = or_refuse(upright, &s);
        // Placed by its centre (API 1.23), halfway up its width: the pocket starts `width` below the top face.
        let seat = s.apply(&upright, ops::boolean_centre("cut", seat_tool.clone(), [0.0, pocket_y, UPRIGHT_T - 0.5 * width]));
        or_refuse(seat, &s);
        uprights.push(upright);
    }

    // The bearings, axis +Z on Z = 0, as the table sizes them.
    let left_bearing = or_refuse(s.solid_new(ops::bearing(BEARING).set("name", "Left 608")), &s);
    let right_bearing = or_refuse(s.solid_new(ops::bearing(BEARING).set("name", "Right 608")), &s);

    // The shaft, standing on its end, and the hub with its bore.
    let shaft = or_refuse(s.solid_new(ops::cylinder(0.5 * shaft_d, shaft_l).set("name", "Shaft")), &s);
    let hub = or_refuse(s.solid_new(ops::cylinder(0.5 * hub_d, hub_l).set("name", "Hub")), &s);
    let bore = s.apply(&hub, ops::boolean_centre("cut", ops::cylinder(0.5 * shaft_d + HUB_CLEARANCE, hub_l + 2.0 * CUT_PAST), [0.0, 0.0, 0.5 * hub_l]));
    or_refuse(bore, &s);

    // The assembly. Each upright stands on the base's top, its inner face `span / 2` from the middle; each bearing
    // sits in its pocket, flush with the inner face; the shaft runs through both bearings; the hub rides the shaft.
    // The bearings hang from the base, as the shaft does (the uprights are fixed to it, so it is their housing's
    // frame too): a seat whose bearing and shaft share a parent reads the shaft's hinge angle itself.
    let foot = BASE_T + 0.5 * upright_h;
    let outer = 0.5 * span + UPRIGHT_T;
    let placed = s.attach(&uprights[0], &base, [-outer, 0.0, foot], LEFT_TURN);
    or_refuse(placed, &s);
    let placed = s.attach(&uprights[1], &base, [outer, 0.0, foot], RIGHT_TURN);
    or_refuse(placed, &s);
    let inner_face = 0.5 * span;
    let placed = s.attach(&left_bearing, &base, [-inner_face - width, 0.0, axis_z], SHAFT_TURN);
    or_refuse(placed, &s);
    let placed = s.attach(&right_bearing, &base, [inner_face + width, 0.0, axis_z], RIGHT_BEARING_TURN);
    or_refuse(placed, &s);
    let placed = s.attach(&shaft, &base, [-0.5 * shaft_l, 0.0, axis_z], SHAFT_TURN);
    or_refuse(placed, &s);
    let placed = s.attach(&hub, &shaft, [0.0, 0.0, 0.5 * (shaft_l - hub_l)], ZERO);
    or_refuse(placed, &s);

    // Seat both bearings on the shaft. The shaft has no joint yet, so the first reply offers the coaxial hinge, ready
    // to send; with it in place the second seat reads the shaft's hinge, and would name any tilt or offset in its
    // axis line.
    let first = or_refuse(s.bearing_seat(&left_bearing, &shaft), &s);
    let hinged = match first.get("makeHinge").and_then(|offer| offer.get("input")) {
        Some(input) => s.call("model_place", input.clone()),
        None => s.hinge(&shaft, [0.0, 0.0, 0.5 * shaft_l], [0.0, 0.0, 1.0]),
    };
    or_refuse(hinged, &s);
    let second = or_refuse(s.bearing_seat(&right_bearing, &shaft), &s);

    // The seat replies read back: the cage turns at this share of the shaft, and an axis line would say the shaft's
    // hinge is off the bearing's axis (none here: they are coaxial by construction).
    let cage_ratio = match second.at("bearing.cageRatio").and_then(Json::as_f64) {
        Some(ratio) => Json::from(ratio),
        None => Json::Null,
    };
    let mut axis_lines = 0.0;
    for reply in [&first, &second] {
        if reply.get("axisLine").is_some() {
            axis_lines += 1.0;
        }
    }

    s.done_with(
        &base,
        Json::obj()
            .set("pocketMm", pocket_d)
            .set("shaftMm", shaft_d)
            .set("pitchMm", bearing.pitch_diameter)
            .set("balls", bearing.element_count as f64)
            .set("cageRatio", cage_ratio)
            .set("axisLines", axis_lines)
            .set("hinged", first.get("makeHinge").is_some()),
    );
}
