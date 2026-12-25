//! ---
//! plugin: corpus-fade-api-1-32
//! title: Corpus colours that fade (API 1.32)
//! version: 1
//! description: Encode an animation whose colours and background fade and cut at keys alongside a recipe.
//! author: Lime Slice corpus
//! api: 1.32
//! source-sha256: 74ace869b1c39c6afb591b76edaa20035edb12855a0b7bd7fc5a304a44e6a02f
//! created: 2026-12-25
//! target: new
//! params: []
//! ---
use lime_recipe::{anim::{Animation, Ease, Pose}, ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let mut a = Animation::new(12);
    a.background("#a8d8ff").colour("Moon", "#404048");
    a.key(0.0, Pose::new().colour("Lamp", "#202020"));
    a.key(2.0, Pose::new().colour("Lamp", "#ffd890").colour("Moon", "#f0f0ff").background("#0b1030").fade()).ease(Ease::InOut).hold(1.0);
    a.key(4.0, Pose::new().background("#a8d8ff"));
    let box_ = s.solid_new(ops::cuboid(10.0, 8.0, 4.0)).unwrap();
    s.done_with(&box_, Json::obj().set("animation", a.to_json()));
}
