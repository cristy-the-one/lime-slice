//! ---
//! plugin: corpus-kicad-geometry-api-1-28
//! title: Corpus KiCad geometry (API 1.28)
//! version: 1
//! description: A moulded body from the KiCad geometry layer: a quad's sites, the body's box and a pin-1 datum.
//! author: Lime Slice corpus
//! api: 1.28
//! source-sha256: 9325215c5b27391a1097111985292df45a0d1f106795d2d03a47e0a4dde46258
//! created: 2026-12-11
//! target: new
//! params: []
//! ---
use lime_recipe::kicad::{
    MouldedBody, Pin1Mark, Role, Solid, plan_moulded_body, plan_pin1_mark, quad,
};
use lime_recipe::{Json, Session, ops};

// Recipe API 1.28: the pure KiCad geometry layer. A quad's sites, a moulded body's plan (its box and datums) and the
// pin-1 mark's datum. The plan calls nothing; the solid is the body's box. Seeded from the L1 parity recipe.
fn main() {
    let mut s = Session::start();
    let sites = quad(4, 4, 0.5, 0.5, 1.45, 1.45);
    let spec = MouldedBody {
        d: 4.9,
        e1: 3.9,
        a1: 0.175,
        a2: 1.25,
        a: 0.0,
        pockets: Vec::new(),
        role: Role::EpoxyBlack,
    };
    let plan = plan_moulded_body(&spec).unwrap();
    let (dx, dy, dz) = match &plan.solid {
        Solid::Cuboid(cub) => {
            let size = cub.size();
            (size[0], size[1], size[2])
        }
        Solid::Profile(_, w) => (1.0, *w, 1.0),
        Solid::Disc(r, h) => (2.0 * r, 2.0 * r, *h),
    };
    let part = s
        .solid_new(
            ops::cuboid(dx, dy, dz)
                .set("name", "Body")
                .set("colour", plan.role.hex()),
        )
        .unwrap();
    let marked = plan_pin1_mark(&Pin1Mark::new(), spec.d, spec.e1, spec.a1 + spec.a2).unwrap();
    let datum = marked
        .as_ref()
        .map(|pair| pair.1.name.as_str())
        .unwrap_or("");
    s.done_with(
        &part,
        Json::obj()
            .set("sites", sites.len() as f64)
            .set("role", plan.role.word())
            .set("datum", datum),
    );
}
