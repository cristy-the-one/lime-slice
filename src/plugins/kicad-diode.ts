import { FOOTPRINT_NONE } from "../recipe/footprint.ts";

export const DIODE_SMD = "kicad-diode-smd";

// Drawing dimensions in mm, not land-pattern dimensions. Midpoints are estimates, not manufacturer
// nominals. The stand, shoulder height, sharp bends and flush stripe are modelling choices.
export const DIODE_SPECS = [
  { size: "SOD-523", form: "flat", d: 1.2, w: 0.8, a: 0.615, span: 1.625, b: 0.3, c: 0.14, foot: 0.2125, source: "Nexperia SOD523 2026-09-01 p.2, foot from (H-D)/2" },
  { size: "SOD-323", form: "bent", d: 1.7, w: 1.25, a: 0.95, span: 2.5, b: 0.325, c: 0.175, foot: 0.3, source: "Nexperia SOD323 2022-05-27 p.2" },
  { size: "SOD-123", form: "bent", d: 2.675, w: 1.6, a: 1.15, span: 3.6, b: 0.625, c: 0.175, foot: 0.3, source: "Nexperia SOD123 2022-05-27 p.2" },
  { size: "SOD-123F", form: "flat", d: 2.6, w: 1.6, a: 1.1, span: 3.5, b: 0.625, c: 0.175, foot: 0.45, source: "Nexperia SOD123F 2022-05-27 p.2" },
  { size: "SMA", form: "fold", d: 4.245, w: 2.665, a: 2.135, span: 5.105, b: 1.45, c: 0.2285, foot: 1.14, source: "Vishay 95400 DO-214AC 2010-07-09 p.1" },
  { size: "SMB", form: "fold", d: 4.315, w: 3.62, a: 2.285, span: 5.4, b: 2.075, c: 0.2285, foot: 1.14, source: "Vishay 88385 DO-214AA 2024-01-09 p.4" },
  { size: "SMC", form: "fold", d: 6.855, w: 5.905, a: 2.34, span: 7.94, b: 3.05, c: 0.2285, foot: 1.14, source: "Vishay 88303 DO-214AB 2026-03-09 p.5" },
] as const;

const rows = DIODE_SPECS.map(({ size, form, d, w, a, span, b, c, foot, source }) =>
  `    if size == "${size}" { return ("${form}", ${d}, ${w}, ${a}, ${span}, ${b}, ${c}, ${foot}, "${source}"); }`).join("\n");

export const DIODE_BODY = String.raw`//! kicad: smd
use lime_recipe::{Json, Session, ops};
use lime_recipe::kicad::{self, Role};

// Form, body D, W, overall A, span, lead width, thickness, foot length, drawing.
// Estimated midpoints, square folds, shoulder height, standoff and stripe geometry.
fn outline(size: &str) -> (&'static str, f64, f64, f64, f64, f64, f64, f64, &'static str) {
${rows}
    ("", 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, "")
}

fn main() {
    let mut s = Session::start();
    let _file = s.text("footprint", "").label("Footprint").help("Optional .kicad_mod, with 1, K or C on the left and 2 or A on the right.").get();
    let size = s.choice("size", &[${DIODE_SPECS.map(row => JSON.stringify(row.size)).join(", ")}], "SOD-123").label("Package").help("SMA, SMB and SMC are DO-214AC, AA and AB respectively. Dimensions use estimated drawing midpoints.").get();
    let bidirectional = s.toggle("bidirectional", false).label("Bidirectional TVS").help("Unpolarised device: omit the cathode band.").get();
    let (form, d, w, a, span, b, c, foot, source) = outline(&size);
    if form == "" { s.refuse("Unknown diode package, choose a listed Moulded diode size."); }
    s.mesh_at_end();
    let tip = span / 2.0;
    let heel = tip - foot;
    let edge = d / 2.0;
    let mut names = ["Pin 1", "Pin 2"];
    match s.footprint() {
        Ok(fp) => {
            if fp.pads.len() != 2 || fp.smd_pads().len() != 2 {
                s.refuse("Moulded diode needs exactly two surface-mount pads, use a two-pad SMD footprint.");
            }
            let mut ids = ["1", "2"];
            if fp.pad("A").is_some() && fp.pad("K").is_some() {
                ids = ["K", "A"];
                names = ["Pin K", "Pin A"];
            } else if fp.pad("A").is_some() && fp.pad("C").is_some() {
                ids = ["C", "A"];
                names = ["Pin C", "Pin A"];
            }
            if fp.pad(ids[0]).is_none() || fp.pad(ids[1]).is_none() {
                s.refuse("Unknown diode pad roles, label the two pads 1/2, K/A or C/A.");
            }
            if bidirectional && fp.pad(ids[0]).unwrap().at[0] > 0.0 {
                ids = [ids[1], ids[0]];
                names = [names[1], names[0]];
            }
            for i in 0..2 {
                let pad = fp.pad(ids[i]).unwrap();
                let sign = if i == 0 { -1.0 } else { 1.0 };
                if sign * pad.at[0] <= 0.0 {
                    s.refuse("Wrong diode polarity, put cathode 1, K or C on the left and anode 2 or A on the right.");
                }
                let x = if i == 0 { -tip } else { heel };
                if kicad::foot_on_pad(ids[i], ([x, -b/2.0], [x + foot, b/2.0]), pad).is_err() {
                    s.refuse("A diode terminal misses its pad, choose a matching Moulded diode size.");
                }
            }
        }
        Err(e) => {
            if e.reason != ${JSON.stringify(FOOTPRINT_NONE)} { s.refuse(&e.reason); }
        }
    }

    let stand = if form == "fold" { c } else { 0.025 };
    let body = s.solid_new(ops::cuboid(d, w, a - stand).set("centre", [0.0, 0.0, (a + stand)/2.0])
        .set("name", "Body").set("colour", Role::EpoxyBlack.hex())).unwrap();
    if !bidirectional {
        // Inlay the band so A is unchanged and the two solids share only their boundary.
        let stripe = d * 0.12;
        let x = -0.32 * d;
        s.apply_now(&body, ops::boolean_centre("cut", ops::cuboid(stripe, w + 0.1, 0.04), [x, 0.0, a])).unwrap();
        let band = s.solid_new(ops::cuboid(stripe, w, 0.02).set("name", "Cathode band").set("colour", Role::MarkingWhite.hex())).unwrap();
        s.attach(&band, &body, [x, 0.0, a - 0.02], [0.0, 0.0, 0.0]).unwrap();
    }

    // Make each terminal from one continuous XZ profile. Its local tip points east.
    let z = a * 0.5;
    for i in 0..2 {
        let start = if form == "bent" { edge } else { heel };
        let height = if form == "flat" { c } else { z + c };
        let pin = s.solid_new(ops::cuboid(tip - start, b, height).set("centre", [(tip+start)/2.0, 0.0, height/2.0])
            .set("name", names[i]).set("colour", Role::LeadTin.hex())).unwrap();
        if form != "flat" {
            let profile = if form == "fold" {
                Json::arr(vec![[heel,0.0,0.0], [tip,0.0,0.0], [tip,z+c,0.0], [edge,z+c,0.0],
                    [edge,z,0.0], [tip-c,z,0.0], [tip-c,c,0.0], [heel,c,0.0]])
            } else {
                Json::arr(vec![[heel,0.0,0.0], [tip,0.0,0.0], [tip,c,0.0], [heel+c,c,0.0],
                    [heel+c,z+c,0.0], [edge,z+c,0.0], [edge,z,0.0], [heel,z,0.0]])
            };
            s.apply_now(&pin, Json::obj().set("kind","extrude").set("op","common").set("plane","XZ")
                .set("origin",[0.0,b/2.0,0.0]).set("depth",b).set("profile",profile)).unwrap();
        }
        let turn = if i == 0 { 180.0 } else { 0.0 };
        s.attach(&pin, &body, [0.0,0.0,0.0], [0.0,0.0,turn]).unwrap();
    }
    let mut metrics = Json::obj().set("family","diode_smd").set("size",size.as_str()).set("bidirectional",bidirectional);
    if bidirectional {
        metrics = metrics.set("parts",3.0);
    } else {
        metrics = metrics.set("parts",4.0).set("cathode",names[0]);
    }
    s.done_with(&body, metrics.set("pins",2.0).set("span",span).set("A",a).set("dims","estimated").set("source",source));
}
`;
