//! ---
//! plugin: corpus-provenance-api-1-26
//! title: Corpus provenance (API 1.26)
//! version: 1
//! description: Number params with a source, a tolerance and an estimated value; the calls are the values alone.
//! author: Lime Slice corpus
//! api: 1.26
//! source-sha256: 82be041449c2309613504dacbd05356723163891be5eb61e1eaae2d77c30cf7c
//! created: 2026-12-10
//! target: new
//! params: [{"name":"width","kind":"number","default":6,"min":4,"max":12,"unit":"mm","source":"catalogue p2"},{"name":"baseH","kind":"number","default":3.5,"unit":"mm","source":"catalogue p2","tolerance":[-0.1,0.1]},{"name":"standoff","kind":"number","default":0.1,"unit":"mm","estimated":true}]
//! ---
use lime_recipe::{ops, Json, Session};

// Recipe API 1.26: provenance on number params. The body's width and height come from a catalogue page, the height with
// its tolerance; the standoff under it was guessed. Nothing is sent for them beyond the values: the host lists them.
fn main() {
    let mut s = Session::start();
    let width = s.number("width", 6.0).range(4.0, 12.0).unit("mm").source("catalogue p2").get();
    let base_h = s.number("baseH", 3.5).unit("mm").source("catalogue p2").tolerance(-0.1, 0.1).get();
    let standoff = s.number("standoff", 0.1).unit("mm").estimated().get();
    let body = s.solid_new(ops::cuboid(width, width, base_h)).unwrap();
    let foot = ops::cuboid(1.0, 1.0, standoff + 0.5);
    s.apply(&body, ops::boolean_corner("fuse", foot, [-0.5 * width, -0.5 * width, -standoff])).unwrap();
    let v = s.volume(&body).unwrap();
    s.log("a body on one foot, its standoff estimated");
    s.done_with(&body, Json::obj().set("volume", v));
}
