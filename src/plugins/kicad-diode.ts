import { FOOTPRINT_NONE } from "../recipe/footprint.ts";

export const DIODE_SMD = "kicad-diode-smd";

// Package drawing limits in mm. Keep the two limits together so generation, the editor
// and the tolerance reported for each dimension cannot drift apart.
export const DIODE_SPECS = [
  { size: "SOD-523", form: "flat", source: "Nexperia SOD523 2026-09-01 p.2",
    D: [1.15, 1.25], W: [0.75, 0.85], A: [0.58, 0.65], span: [1.55, 1.7], b: [0.26, 0.34], c: [0.11, 0.17], foot: [0.1, 0.3] },
  { size: "SOD-323", form: "bent", source: "Nexperia SOD323 2022-05-27 p.2",
    D: [1.6, 1.8], W: [1.15, 1.35], A: [0.8, 1.1], span: [2.3, 2.7], b: [0.25, 0.4], c: [0.1, 0.25], foot: [0.15, 0.45] },
  { size: "SOD-123", form: "bent", source: "Nexperia SOD123 2022-05-27 p.2",
    D: [2.55, 2.8], W: [1.5, 1.7], A: [1.0, 1.3], span: [3.45, 3.75], b: [0.55, 0.7], c: [0.1, 0.25], foot: [0.15, 0.45] },
  { size: "SOD-123F", form: "flat", source: "Nexperia SOD123F 2022-05-27 p.2",
    D: [2.5, 2.7], W: [1.5, 1.7], A: [1.0, 1.2], span: [3.4, 3.6], b: [0.55, 0.7], c: [0.1, 0.25], foot: [0.35, 0.55] },
  { size: "SMA", form: "fold", source: "Vishay 95400 DO-214AC 2010-07-09 PDF p.5",
    D: [3.99, 4.5], W: [2.54, 2.79], A: [1.98, 2.29], span: [4.93, 5.28], b: [1.25, 1.65], c: [0.152, 0.305], foot: [0.76, 1.52] },
  { size: "SMB", form: "fold", source: "Vishay 88385 DO-214AA 2024-01-09 p.4",
    D: [4.06, 4.57], W: [3.3, 3.94], A: [2.13, 2.44], span: [5.21, 5.59], b: [1.95, 2.2], c: [0.152, 0.305], foot: [0.76, 1.52] },
  { size: "SMC", form: "fold", source: "Vishay 88303 DO-214AB 2026-03-09 p.5",
    D: [6.6, 7.11], W: [5.59, 6.22], A: [2.06, 2.62], span: [7.75, 8.13], b: [2.9, 3.2], c: [0.152, 0.305], foot: [0.76, 1.52] },
] as const;

const dimensions = { D: "Body length", W: "Body width", A: "Overall height", span: "Tip-to-tip span", b: "Terminal width", c: "Metal thickness", foot: "Foot length" };
const keys = Object.keys(dimensions) as (keyof typeof dimensions)[];
const rows = DIODE_SPECS.map(row => {
  const limits = keys.map(key => {
    const [lo, hi] = row[key];
    // A flat terminal meets the mould at its edge. Its projected length must agree with the span.
    const value = row.form === "flat" && key === "foot" ? (row.span[0] + row.span[1] - row.D[0] - row.D[1]) / 4 : (lo + hi) / 2;
    return `[${value.toFixed(5)}, ${(lo - value).toFixed(5)}, ${(hi - value).toFixed(5)}]`;
  });
  return `    if size == "${row.size}" { return ("${row.form}", "${row.source}", [${limits.join(", ")}]); }`;
}).join("\n");
const declarations = keys.map((key, index) =>
  `    let ${key.toLowerCase()} = dimension(&s, "${key}", "${dimensions[key]}", limits[${index}], citation, custom, ${key === "foot" ? 'form == "flat"' : 'false'});`).join("\n");

export const DIODE_BODY = String.raw`//! kicad: smd
use lime_recipe::{Json, Session, ops};
use lime_recipe::kicad::{self, Role};

fn outline(size: &str) -> (&'static str, &'static str, [[f64; 3]; 7]) {
${rows}
    ("", "", [[0.0; 3]; 7])
}

// The API makes source and estimated mutually exclusive. Preserve the drawing limits
// and say explicitly in the source when the chosen point is an estimate.
fn dimension(s: &Session, name: &str, label: &str, limits: [f64; 3], citation: &str, custom: bool, derived: bool) -> f64 {
    let n = s.number(name, limits[0]).unit("mm").label(label);
    if custom { return n.estimated().get(); }
    let method = if derived { "estimated (span-D)/2" } else { "estimated midpoint" };
    n.source(&format!("{} {}, {}", method, name, citation)).tolerance(limits[1], limits[2]).get()
}

fn main() {
    let mut s = Session::start();
    let _file = s.text("footprint", "").label("Footprint").help("Optional .kicad_mod, with 1, K or C on the left and 2 or A on the right.").get();
    let size = s.choice("size", &[${DIODE_SPECS.map(row => JSON.stringify(row.size)).join(", ")}, "custom"], "SOD-123").label("Package").help("SMA, SMB and SMC are DO-214AC, AA and AB respectively. Dimensions use estimated drawing midpoints.").get();
    let bidirectional = s.toggle("bidirectional", false).label("Bidirectional TVS").help("Unpolarised device: omit the cathode band.").get();
    let custom = size == "custom";
    let profile = s.choice("form", &["bent", "flat", "fold"], "bent").label("Terminal form").help("Custom only. Bent points out, flat meets the body edge, fold returns under the body.").get();
    let (named, citation, limits) = outline(if custom { "SOD-123" } else { size.as_str() });
    let form = if custom { profile.as_str() } else { named };
    ${declarations}
    let stand = s.number("stand", if form == "fold" { c } else { 0.025 }).unit("mm").label("Body standoff").estimated().get();
    let z = s.number("shoulder", a * 0.5).unit("mm").label("Shoulder height").estimated().get();
    let stripe = s.number("band_width", d * 0.12).unit("mm").label("Band width").estimated().get();
    let inset = s.number("band_inset", d * 0.12).unit("mm").label("Band inset from edge").estimated().get();
    let depth = s.number("band_depth", 0.02).unit("mm").label("Band depth").estimated().get();
    if form == "" { s.refuse("Unknown diode package, choose a listed Moulded diode size."); }
    if d <= 0.0 || w <= 0.0 || a <= 0.0 || c <= 0.0 || b <= 0.0 || b > w || c >= a || stand < 0.0 || stand >= a {
        s.refuse("Invalid diode dimensions, use positive sizes with terminals no wider than the body and standoff and metal thickness below A.");
    }
    if span <= d { s.refuse("Diode span must exceed the body length D, increase span or reduce D."); }
    if foot <= 0.0 || foot >= span / 2.0 { s.refuse("Diode foot must be positive and shorter than half the span, reduce foot or increase span."); }
    let reach = (span - d) / 2.0;
    if form == "flat" {
        if (reach - foot).abs() > 0.000001 || stand >= c { s.refuse("Flat terminals must meet the body, set foot to (span - D)/2 and stand below c."); }
    } else {
        if z <= c || z < stand || z + c >= a { s.refuse("Diode shoulder does not fit, place it above the foot and below the body top by at least c."); }
        if form == "bent" && (foot <= c || foot >= reach) { s.refuse("Bent diode leads need room for the turn, set c < foot < (span - D)/2."); }
        if form == "fold" && (reach <= c || foot <= reach || stand < c) { s.refuse("Folded leads need clearance, set c < (span - D)/2 < foot and stand at least c."); }
    }
    if !bidirectional && (stripe <= 0.0 || inset < 0.0 || stripe + inset >= d/2.0 || depth <= 0.0 || depth >= a - stand) {
        s.refuse("Cathode band does not fit, keep it inside the left half and shallower than the body.");
    }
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
            let left = fp.pad(ids[0]).unwrap().at;
            let right = fp.pad(ids[1]).unwrap().at;
            if (left[1] - right[1]).abs() > (left[0] - right[0]).abs() {
                if bidirectional { s.refuse("The pads run along Y, turn the footprint so the pads run along X."); }
                s.refuse("The pads run along Y, turn the footprint so the cathode is on the left.");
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

    let body = s.solid_new(ops::cuboid(d, w, a - stand).set("centre", [0.0, 0.0, (a + stand)/2.0])
        .set("name", "Body").set("colour", Role::EpoxyBlack.hex())).unwrap();
    if !bidirectional {
        // Inlay the band so A is unchanged and the two solids share only their boundary.
        let x = -edge + inset + stripe/2.0;
        s.apply_now(&body, ops::boolean_centre("cut", ops::cuboid(stripe, w + 0.1, depth * 2.0), [x, 0.0, a])).unwrap();
        let band = s.solid_new(ops::cuboid(stripe, w, depth).set("name", "Cathode band").set("colour", Role::MarkingWhite.hex())).unwrap();
        s.attach(&band, &body, [x, 0.0, a - depth], [0.0, 0.0, 0.0]).unwrap();
    }

    // Make each terminal from one continuous XZ profile. Its local tip points east.
    for i in 0..2 {
        let start = if form == "bent" { edge } else { heel };
        let height = if form == "flat" { c } else { z + c };
        let role = if bidirectional { "" } else if i == 0 { "cathode" } else { "anode" };
        let pin = s.solid_new(ops::cuboid(tip - start, b, height).set("centre", [(tip+start)/2.0, 0.0, height/2.0])
            .set("name", names[i]).set("description", role).set("colour", Role::LeadTin.hex())).unwrap();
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
    s.done_with(&body, metrics.set("pins",2.0).set("span",span).set("A",a));
}
`;
