//! ---
//! plugin: corpus-footprint-api-1-27
//! title: Corpus footprint (API 1.27)
//! version: 1
//! description: A body over a footprint's pads, read from the host in the model's frame, and a second footprint by path.
//! author: Lime Slice corpus
//! api: 1.27
//! source-sha256: e06e14400890e1f31de4a20422e9a7a36ac3525ef19d23bb8bc20c2f0724a3b0
//! created: 2026-12-11
//! target: new
//! params: []
//! ---
//! footprint: SW_Lime_4Lead.kicad_mod
use lime_recipe::{kicad, ops, Json, Session};

// Recipe API 1.27: the footprint a recipe is for. The header names the switch footprint; s.footprint() reads it as
// model_check {kicad} does, pads in the model's frame (R8: footprint y down, model y up, negated once by the host). A
// body as large as the pads' box, and a post on pad 1. footprint_file reads a second footprint by its path.
fn main() {
    let mut s = Session::start();
    let fp = s.footprint().unwrap();
    let (lo, hi) = fp.box_of_pads();
    let one = fp.pad("1").unwrap().clone();
    let body = s.solid_new(ops::cuboid(hi[0] - lo[0], hi[1] - lo[1], 1.0)).unwrap();
    let post = ops::cuboid(one.size[0], one.size[1], 2.0);
    s.apply(&body, ops::boolean_centre("fuse", post, [one.at[0], one.at[1], 1.0])).unwrap();
    let tht = s.footprint_file("THT_Lime_2Pin.kicad_mod").unwrap();
    let holes = tht.pads.iter().filter(|p| p.pad_type != kicad::PadType::Smd).count();
    s.log(&format!("{}: {} pads, pad 1 at {}, {} (footprint {}, {}), {} SMD", fp.name, fp.pads.len(), one.at[0], one.at[1], one.fp[0], one.fp[1], fp.smd_pads().len()));
    let kind = if tht.kind == kicad::Kind::Tht { "THT" } else { "SMD" };
    s.log(&format!("{}: {}, {} holes, first model {}", tht.name, kind, holes, tht.models[0].path));
    let v = s.volume(&body).unwrap();
    s.done_with(&body, Json::obj().set("volume", v).set("pads", fp.pads.len()).set("holes", holes));
}
