//! ---
//! plugin: corpus-placement-api-1-23
//! title: Corpus placement (API 1.23)
//! version: 1
//! description: Place booleans by centre and by corner (ops::boolean_centre, ops::boolean_corner) on a box, a cylinder, a sphere and a turned cylinder.
//! author: Lime Slice corpus
//! api: 1.23
//! source-sha256: 7ec3090d5cb0846da8e78a2500c156616494f2d251a9c01adf98ac81ccd96268
//! created: 2026-12-10
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

// Recipe API 1.23: one placement rule. centre is the point a tool turns about, corner the min corner of its own box
// before the turn, the same for every kind; each apply's reply carries toolMm, the placed tool's world box.
fn main() {
    let mut s = Session::start();
    let block = s.solid_new(ops::cuboid(40.0, 30.0, 12.0)).unwrap();
    // A pocket by its corner: the box's corner is its own min corner, as origin was.
    s.apply(&block, ops::boolean_corner("cut", ops::cuboid(10.0, 8.0, 4.0), [-15.0, -10.0, 8.0])).unwrap();
    // A peg by its centre: halfway up its axis.
    s.apply(&block, ops::boolean_centre("fuse", ops::cylinder(3.0, 6.0), [10.0, 5.0, 15.0])).unwrap();
    // A dimple by its corner: a sphere's corner is the min corner of the box round it.
    let ball = Json::obj().set("primitive", "sphere").set("radius", 2.5);
    s.apply(&block, ops::boolean_corner("cut", ball, [-2.5, 5.0, 9.5])).unwrap();
    // A cross bore by its centre, turned to lie along X: it turns about that centre.
    let bore = ops::cylinder(1.5, 30.0).set("turn", [0.0, 90.0, 0.0]);
    s.apply(&block, ops::boolean_centre("cut", bore, [0.0, -8.0, 4.0])).unwrap();
    let v = s.volume(&block).unwrap();
    s.log("placed by centre and corner");
    s.done_with(&block, Json::obj().set("volume", v));
}
