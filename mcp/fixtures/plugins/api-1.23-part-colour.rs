//! ---
//! plugin: corpus-part-colour-api-1-23
//! title: Corpus part colour (API 1.23)
//! version: 1
//! description: Make a body and two leads, colour the body black and one lead tin with Session::colour, give the other lead its colour at birth with solid_new {colour}, then colour the second lead again.
//! author: Lime Slice corpus
//! api: 1.23
//! source-sha256: d93cc942508fb8187174c5bab8356236506de140aca64777bc44a1ec6554cec9
//! created: 2026-12-10
//! target: new
//! params: []
//! ---
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let body = s.solid_new(ops::cuboid(6.0, 6.0, 3.5).set("name", "Body")).unwrap();
    let lead_1 = s.solid_new(ops::cuboid(1.0, 0.7, 0.2).set("name", "Lead 1")).unwrap();
    let lead_2 = s.solid_new(ops::cuboid(1.0, 0.7, 0.2).set("name", "Lead 2").set("colour", "#c0c0c0")).unwrap();
    s.colour(&body, "#1c1c1e").unwrap();
    let tin = s.colour(&lead_1, "#c0c0c0").unwrap();
    s.colour(&lead_2, "#b87333").unwrap();
    let answered = tin.at("colour").and_then(Json::as_str) == Some("#c0c0c0");
    s.done_with(&body, Json::obj().set("colourAnswered", if answered { 1.0 } else { 0.0 }));
}
