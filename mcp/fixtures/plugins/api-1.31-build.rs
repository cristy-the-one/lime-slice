//! ---
//! plugin: corpus-build-api-1-31
//! title: Corpus parts that come in (API 1.31)
//! version: 1
//! description: Encode an animation whose parts are hidden, shown and moved apart alongside a recipe.
//! author: Lime Slice corpus
//! api: 1.31
//! source-sha256: b04ba64062e8684917f6544387eafa87a2a4dbb80a369e0d6f59ca7d99672fd9
//! created: 2026-12-25
//! target: new
//! params: []
//! ---
use lime_recipe::{anim::{Animation, Ease, Pose}, ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let mut a = Animation::new(12);
    a.key(0.0, Pose::new().hide("*").show("Base"));
    a.key(1.0, Pose::new().show("Lid").apart("Lid", [0.0, 0.0, 40.0]));
    a.key(2.0, Pose::new().apart("Lid", [0.0, 0.0, 0.0])).ease(Ease::InOut);
    let box_ = s.solid_new(ops::cuboid(10.0, 8.0, 4.0)).unwrap();
    s.done_with(&box_, Json::obj().set("animation", a.to_json()));
}
