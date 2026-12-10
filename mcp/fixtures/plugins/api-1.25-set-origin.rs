//! ---
//! plugin: corpus-set-origin-api-1-25
//! title: Corpus set origin (API 1.25)
//! version: 1
//! description: Move and turn a part's own frame with ops::set_origin, then extrude a tab on the named plane XZ, flipped.
//! author: Lime Slice corpus
//! api: 1.25
//! source-sha256: f0e4ec2dd993e0f1f82d52330d62e0f1688f7f391d2319a7426d4197c2c2d57a
//! created: 2026-12-10
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

// Recipe API 1.25: set origin. A switch body built with X along its long side is turned so X runs along the short
// side, with the middle of its base's -Y edge as the new 0, 0, 0; the shape and its volume stay. A tab is then drawn on
// a named plane: XZ flipped is U = -X, V = +Z, W = +Y.
fn main() {
    let mut s = Session::start();
    let body = s.solid_new(ops::cuboid(20.0, 10.0, 6.0)).unwrap();
    s.apply(&body, ops::set_origin([0.0, -5.0, 0.0], [0.0, 0.0, 90.0])).unwrap();
    let tab = Json::obj()
        .set("kind", "extrude")
        .set("op", "fuse")
        .set("origin", [-2.0, 0.0, 0.0])
        .set("plane", "XZ")
        .set("flip", true)
        .set("profile", Json::arr(vec![[-2.0, 0.0], [2.0, 0.0], [2.0, 3.0], [-2.0, 3.0]]))
        .set("depth", 1.5);
    s.apply(&body, tab).unwrap();
    let v = s.volume(&body).unwrap();
    s.log("origin set, tab on XZ flipped");
    s.done_with(&body, Json::obj().set("volume", v));
}
