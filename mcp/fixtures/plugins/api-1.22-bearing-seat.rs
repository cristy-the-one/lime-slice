//! ---
//! plugin: corpus-bearing-seat-api-1-22
//! title: Corpus bearing seat (API 1.22)
//! version: 1
//! description: Cut a 608's seat with ops::bearing's seat tool, make the 608 and a shaft sized by horology, seat it with Session::bearing_seat, take the seat away with bearing_unseat and seat it again; read roller and needle rows from the shared table.
//! author: Lime Slice corpus
//! api: 1.22
//! source-sha256: 9500288b38b4cf46b110db2c59638ed11e0f34c9450150c436a347863252c45e
//! created: 2026-12-06
//! target: new
//! params: []
//! ---
use lime_recipe::horology::{self, Fit};
use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let b608 = horology::bearing("608").unwrap();
    let plate = s.solid_new(ops::cuboid(40.0, 40.0, 10.0)).unwrap();
    s.apply(&plate, ops::boolean("cut", ops::bearing("608").set("seat", "sliding").set("allowance", 0.1), [0.0, 0.0, 10.0 - b608.width])).unwrap();
    let bearing = s.solid_new(ops::bearing("608").set("name", "Corpus 608")).unwrap();
    let shaft_d = horology::shaft(b608.bore, Fit::Sliding, 0.1).unwrap();
    let shaft = s.solid_new(ops::cylinder(0.5 * shaft_d, 30.0)).unwrap();
    s.attach(&bearing, &plate, [0.0, 0.0, 10.0 - b608.width], [0.0, 0.0, 0.0]).unwrap();
    s.attach(&shaft, &plate, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]).unwrap();
    s.hinge(&shaft, [0.0, 0.0, 0.0], [0.0, 0.0, 1.0]).unwrap();
    s.bearing_seat(&bearing, &shaft).unwrap();
    s.bearing_unseat(&bearing).unwrap();
    let seated = s.bearing_seat(&bearing, &shaft).unwrap();
    let nu = horology::bearing("NU204").unwrap();
    let rna = horology::bearing("RNA4900").unwrap();
    s.done_with(
        &plate,
        Json::obj()
            .set("cageRatio", seated.at("bearing.cageRatio").and_then(Json::as_f64).unwrap_or(0.0))
            .set("seatMm", b608.seat(Fit::Sliding, 0.1))
            .set("nu204PitchMm", nu.pitch_diameter)
            .set("rna4900BoreMm", rna.bore)
            .set("rows", horology::BEARINGS.len() as f64),
    );
}
