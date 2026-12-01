// Valve train with a seated compression spring (recipe API 1.21, docs/plan-spring.md).
//
// Builds a generic valve-train assembly: a fixed block with a guide boss, a sliding valve,
// a spring retainer seated on the valve, a sliding tappet coupled 1:1 to the valve, and a
// compression spring seated between the block's guide boss and the retainer.
//
//   recipe_run {path: "samples/recipes/valve_spring.rs", params: {lift: 7, wire: 1.8, diameter: 15, coils: 5}}
//
// A printed spring is a model of the spring, not a working valve spring.
use lime_recipe::mech::{spring_min_installed, spring_min_length, spring_rate, spring_solid_height};
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let lift = s.number("lift", 7.0).range(1.0, 20.0).step(0.5).unit("mm").label("Valve lift").get();
    let wire = s.number("wire", 1.8).range(0.6, 5.0).step(0.1).unit("mm").label("Wire diameter").get();
    let diameter = s.number("diameter", 15.0).range(6.0, 40.0).step(0.5).unit("mm").label("Mean coil diameter").get();
    let coils = s.number("coils", 5.0).range(3.0, 20.0).step(1.0).label("Total coils").get().round() as u32;
    let preload = s.number("preload", 3.0).range(0.0, 10.0).step(0.5).unit("mm").label("Installed preload").get();

    let ends = "closed-ground";
    let solid_h = spring_solid_height(wire, coils as f64, ends);
    let min_work = spring_min_length(wire, coils as f64, ends);
    let min_installed = spring_min_installed(wire, coils as f64, ends, lift);
    let installed = (min_installed + 4.46).max(solid_h + lift + 1.0);
    let free_length = installed + preload;
    let rate = spring_rate(wire, diameter, coils as f64, ends, None);

    let block_h = 10.0;
    let boss_h = 2.0;
    let seat_z = block_h + boss_h;
    let retainer_z = seat_z + installed;

    let block = s
        .solid_new(ops::cuboid(40.0, 40.0, block_h).set("name", "Block"))
        .unwrap();
    let valve = s
        .solid_new(ops::cylinder(3.0, retainer_z + 4.0).set("name", "Valve").set("at", [0.0, 0.0, 0.0]))
        .unwrap();
    let retainer = s
        .solid_new(ops::cylinder(diameter * 0.65, 4.0).set("name", "Retainer").set("at", [0.0, 0.0, retainer_z]))
        .unwrap();
    let tappet = s
        .solid_new(ops::cylinder(5.0, 12.0).set("name", "Tappet").set("at", [0.0, 0.0, -14.0]))
        .unwrap();
    let spring = s
        .solid_new(
            ops::spring(wire, diameter, coils, ends, free_length)
                .set("name", "Valve spring"),
        )
        .unwrap();

    // Assemble the valve train: Block is fixed root, Valve and Tappet slide along -Z, Retainer rides Valve.
    s.call(
        "model_place",
        Json::obj()
            .set("object", valve.object.as_str())
            .set("to", block.object.as_str())
            .set("assembly", "Valve train")
            .set("joint", Json::obj().set("kind", "slide").set("pivot", [0.0, 0.0, 0.0]).set("axis", [0.0, 0.0, -1.0]).set("min", 0.0).set("max", lift + 5.0)),
    )
    .unwrap();
    s.call(
        "model_place",
        Json::obj().set("object", retainer.object.as_str()).set("to", valve.object.as_str()),
    )
    .unwrap();
    s.call(
        "model_place",
        Json::obj()
            .set("object", tappet.object.as_str())
            .set("to", block.object.as_str())
            .set("joint", Json::obj().set("kind", "slide").set("pivot", [0.0, 0.0, 0.0]).set("axis", [0.0, 0.0, -1.0]).set("min", 0.0).set("max", lift + 5.0)),
    )
    .unwrap();
    s.call(
        "model_place",
        Json::obj()
            .set("object", tappet.object.as_str())
            .set("couple", Json::obj().set("to", valve.object.as_str()).set("kind", "ratio").set("ratio", 1.0)),
    )
    .unwrap();

    // Seat the compression spring between the block's guide seat and the retainer's underside.
    s.spring_seat(&spring, &block, [0.0, 0.0, seat_z], &retainer, [0.0, 0.0, 0.0])
        .unwrap();

    s.done_with(
        &block,
        Json::obj()
            .set("installedMm", installed)
            .set("freeLengthMm", free_length)
            .set("solidHeightMm", solid_h)
            .set("minWorkingMm", min_work)
            .set("minInstalledMm", min_installed)
            .set("rateNPerMm", rate),
    );
}
