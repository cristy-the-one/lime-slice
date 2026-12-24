//! ---
//! plugin: corpus-material-api-1-29
//! title: Corpus material (API 1.29)
//! version: 1
//! description: Make an arm, a rod and a bob, make the rod steel and the bob a typed density with Session::material, and the arm wood and then the filament again.
//! author: Lime Slice corpus
//! api: 1.29
//! source-sha256: c1d555fd3278d8ee2e79df478d9c2b45697ee1b3756fffaaf046ea5c7d16171f
//! created: 2026-12-25
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let arm = s.solid_new(ops::cuboid(60.0, 8.0, 4.0).set("name", "Arm")).unwrap();
    let rod = s.solid_new(ops::cylinder(1.5, 85.0).set("name", "Rod")).unwrap();
    let bob = s.solid_new(ops::cylinder(10.0, 12.0).set("name", "Bob")).unwrap();
    let steel = s.material(&rod, "steel").unwrap();
    s.material(&bob, 11.3).unwrap();
    s.material(&arm, "wood").unwrap();
    s.material(&arm, "filament").unwrap();
    let answered = steel.at("material").and_then(Json::as_str) == Some("steel");
    s.done_with(&arm, Json::obj().set("materialAnswered", if answered { 1.0 } else { 0.0 }));
}
