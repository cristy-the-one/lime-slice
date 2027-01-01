//! ---
//! plugin: corpus-attach-with-api-1-34
//! title: Corpus attach with (API 1.34)
//! version: 1
//! description: Hang a door on a frame by its hinge, in one call.
//! author: Lime Slice corpus
//! api: 1.34
//! source-sha256: c8b7daa8d104fa1ba3ac490d578cdda13cf53ce7cb50ebea5b65e682ac198f96
//! created: 2026-12-31
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let frame = s.solid_new(ops::cuboid(4.0, 8.0, 60.0).set("name", "Frame")).unwrap();
    let door = s.solid_new(ops::cuboid(40.0, 3.0, 56.0).set("name", "Door")).unwrap();
    let hinge = Json::obj().set("kind", "hinge").set("pivot", [-20.0, 0.0, 28.0]).set("axis", [0.0, 0.0, 1.0]).set("min", 0.0).set("max", 110.0);
    let hung = s.attach_with(&door, &frame, [23.0, 0.0, 2.0], [0.0; 3], Json::obj().set("joint", hinge).set("colour", "#8a5a3c").set("material", "wood")).unwrap();
    let across = hung.at("offset.0").and_then(Json::as_f64).unwrap();
    s.done_with(&frame, Json::obj().set("across", across));
}
