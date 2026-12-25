//! ---
//! plugin: corpus-fits-api-1-30
//! title: Corpus fits (API 1.30)
//! version: 1
//! description: Make a block, a pin and a cap, seat the pin and the cap on the block, and say with Session::fit that the pin is pressed in and the cap glued on.
//! author: Lime Slice corpus
//! api: 1.30
//! source-sha256: 7cc0dda2dc966732a2ad9973b76e123c5cc44fe52d6be40d0092f09c11d6d56f
//! created: 2026-12-25
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let block = s.solid_new(ops::cuboid(30.0, 30.0, 10.0).set("name", "Block")).unwrap();
    let pin = s.solid_new(ops::cylinder(3.0, 20.0).set("name", "Pin")).unwrap();
    let cap = s.solid_new(ops::cuboid(30.0, 30.0, 2.0).set("name", "Cap")).unwrap();
    s.attach(&pin, &block, [0.0, 0.0, 2.0], [0.0, 0.0, 0.0]).unwrap();
    s.attach(&cap, &block, [0.0, 0.0, 10.0], [0.0, 0.0, 0.0]).unwrap();
    let pressed = s.fit(&pin, &block, "pressed").unwrap();
    s.fit(&cap, &block, "glued").unwrap();
    let answered = pressed.at("fit").and_then(|fit| fit.at("kind")).and_then(Json::as_str) == Some("pressed");
    s.done_with(&block, Json::obj().set("fitAnswered", if answered { 1.0 } else { 0.0 }));
}
