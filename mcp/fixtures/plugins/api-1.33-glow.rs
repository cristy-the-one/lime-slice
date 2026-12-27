//! ---
//! plugin: corpus-glow-api-1-33
//! title: Corpus glow (API 1.33)
//! version: 1
//! description: Make a lantern and give it a warm light.
//! author: Lime Slice corpus
//! api: 1.33
//! source-sha256: 10c03edeff1803f6ff3135d7d3de63410b75a2ec5d7a9a95329fadfebc638c19
//! created: 2026-12-27
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let lamp = s.solid_new(ops::cuboid(60.0, 8.0, 4.0).set("name", "Lamp")).unwrap();
    s.colour(&lamp, "#ffe9a6").unwrap();
    let reply = s.glow(&lamp, 3.5).unwrap();
    let strength = reply.at("glow").and_then(Json::as_f64).unwrap();
    s.done_with(&lamp, Json::obj().set("strength", strength));
}
