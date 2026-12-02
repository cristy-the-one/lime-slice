//! ---
//! plugin: corpus-spring-seat-api-1-21
//! title: Corpus spring seat (API 1.21)
//! version: 1
//! description: Make a spring with ops::spring (fractional coils), seat it between two parts with Session::spring_seat, size it with mech.
//! author: Lime Slice corpus
//! api: 1.21
//! source-sha256: a9007474b25fcb8301b3514ebddfa13a630217c1b137967c83e52f5c5373a277
//! created: 2026-12-02
//! target: new
//! params: []
//! ---
use lime_recipe::mech::{spring_min_installed, spring_rate};
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let base = s.solid_new(ops::cuboid(40.0, 40.0, 10.0).set("centre", [0.0, 0.0, 5.0])).unwrap();
    let cap = s.solid_new(ops::cylinder(10.0, 4.0).set("centre", [0.0, 0.0, 33.0])).unwrap();
    let spring = s.solid_new(ops::spring(1.8, 15.0, 5.5, "closed-ground", 24.0).set("name", "Corpus spring")).unwrap();
    s.attach(&cap, &base, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]).unwrap();
    s.slide(&cap, [0.0, 0.0, 0.0], [0.0, 0.0, -1.0]).unwrap();
    // The cap's underside stands 21 mm over the base's top: the spring is seated 3 mm short of its free length.
    let seated = s.spring_seat(&spring, &base, [0.0, 0.0, 10.0], &cap, [0.0, 0.0, 31.0]).unwrap();
    let length = seated.at("spring.length").and_then(Json::as_f64).unwrap_or(0.0);
    s.done_with(
        &base,
        Json::obj()
            .set("lengthMm", length)
            .set("minInstalledMm", spring_min_installed(1.8, 5.5, "closed-ground", 7.0))
            .set("rateNPerMm", spring_rate(1.8, 15.0, 5.5, "closed-ground", None)),
    );
}
