//! kicad: smd
//! api: 1.28
//! Seiko Epson FA-128, 2.0 × 1.6 mm, 4 pads. Spec No FA-128_E_Ver2.1, page 6 [7]
//! (the same drawing is on page 1). https://download.epsondevice.com/td/pdf/app/FA-128_en.pdf
//! sha256 1aef90b3d8a6ee46add33a0852a2a289125f2e53132da1a732a6d10ea3329472
//! Pin 1 is the bottom-left pad, then counter-clockwise, as that page's top view.
//! The #2 chamfer (C 0.2 Min. on the inner corner of terminal #2) is left out.
//! The sheet shows no lid-corner mark, so the pin-1 mark is none.
//! The base and cover heights, the cover's inset and the terminal thickness are not
//! on the sheet. They are estimated here. Epson's 3D CAD is not used.
use lime_recipe::kicad::{self, BodyBox, Lead, MarkKind, MouldedBody, NoLeadPad, Pin1Mark, Role, Side};
use lime_recipe::Session;

fn main() {
    let mut s = Session::start();
    let src = "FA-128_E_Ver2.1 p.6 [7], https://download.epsondevice.com/td/pdf/app/FA-128_en.pdf";
    // Cited on that page. Length and width are ±0.1. Height is 0.5 mm Max., with no lower limit printed.
    let dx = s.number("D", 2.0).unit("mm").label("Length").help("Package length along X.").source(src).tolerance(-0.1, 0.1).get();
    let dy = s.number("E", 1.6).unit("mm").label("Width").help("Package width along Y.").source(src).tolerance(-0.1, 0.1).get();
    let a = s.number("A", 0.5).unit("mm").label("Height").help("Total height, 0.5 mm Max. No lower limit is printed.").source(src).tolerance(-0.5, 0.0).get();
    let tl = s.number("L", 0.6).unit("mm").label("Terminal length").help("Terminal length along X. No tolerance is printed.").source(src).get();
    let tb = s.number("b", 0.5).unit("mm").label("Terminal width").help("Terminal width along Y. No tolerance is printed.").source(src).get();
    let gx = s.number("gapX", 0.65).unit("mm").label("Terminal gap X").help("Gap between the terminals along X. No tolerance is printed.").source(src).get();
    let gy = s.number("gapY", 0.45).unit("mm").label("Terminal gap Y").help("Gap between the terminals along Y. No tolerance is printed.").source(src).get();
    let land_x = s.number("landX", 1.45).unit("mm").label("Land pitch X").help("Recommended land, centre to centre along X. No tolerance is printed.").source(src).get();
    let land_y = s.number("landY", 1.15).unit("mm").label("Land pitch Y").help("Recommended land, centre to centre along Y. No tolerance is printed.").source(src).get();
    // Not on the sheet. A ceramic that sat on z = 0 would cover the lands, so the base stands 0.02 mm off
    // the board, inside the 0.05 mm standoff tolerance of a flush bottom.
    let a1 = s.number("A1", 0.02).unit("mm").label("Standoff").help("Not on the sheet. The base stands 0.02 mm off the board so only the terminals touch the lands.").estimated().get();
    let base_h = s.number("base", 0.28).unit("mm").label("Ceramic base").help("The sheet gives only the total height. The ceramic base and the metal cover are split here; Epson's 3D CAD is not used.").estimated().get();
    let lid_h = s.number("lid", 0.20).unit("mm").label("Cover thickness").help("The metal cover's thickness is not dimensioned. Estimated split of the 0.5 mm total; Epson's 3D CAD is not used.").estimated().get();
    let inset = s.number("lidInset", 0.1).unit("mm").label("Cover inset").help("The top view draws the cover inside the ceramic rim, about 0.1 mm. Not dimensioned.").estimated().get();
    let th = s.number("tTerm", 0.10).unit("mm").label("Terminal thickness").help("Not on the sheet. Thick enough to reach from the board into the ceramic.").estimated().get();

    // Declarations end here. mesh_at_end is the first call, then the body, then every lead on that body.
    s.mesh_at_end();
    let fp = match s.footprint() {
        Ok(fp) => fp,
        Err(e) => s.refuse(&e.reason),
    };
    if (a1 + base_h + lid_h - a).abs() > 0.0001 {
        s.refuse("The standoff, the ceramic base and the metal cover must add up to the total height.");
    }
    if let Err(why) = kicad::check_heights(0.0, a1, base_h) {
        s.refuse(&why);
    }
    // The ceramic rim the outline leaves: (2.0 − (0.6 + 0.65 + 0.6)) / 2 = 0.075 mm, and the same on Y.
    let pullback = (dx - (2.0 * tl + gx)) / 2.0;
    let rim_y = (dy - (2.0 * tb + gy)) / 2.0;
    if (pullback - rim_y).abs() > 0.0001 || pullback <= 0.0 {
        s.refuse("The ceramic rim is 0.075 mm on the nominal outline, and the same on both axes.");
    }

    // The grid's own pin 1 is the top-left cell. This sheet's order wins: bottom-left, then counter-clockwise.
    let lands = kicad::renumber(kicad::grid(2, 2, land_x, land_y), &["4", "3", "1", "2"]);
    let terms = kicad::renumber(kicad::grid(2, 2, tl + gx, tb + gy), &["4", "3", "1", "2"]);
    let body_box = BodyBox { dx, dy };
    let fit = match kicad::match_pads(&fp, &body_box, &lands, 0.0) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    if fit.ep.is_some() {
        s.refuse("FA-128 has no exposed pad.");
    }
    let terminal = NoLeadPad { b: tb, l: tl, h: th, pullback, overhang: 0.0, role: Role::LeadGold };
    let lead = Lead::NoLead(terminal.clone());
    let half = 0.5 * dx;
    let mut pockets = Vec::new();
    let mut targets = Vec::new();
    let n = terms.len();
    for i in 0..n {
        let name = terms[i].name.clone();
        let number = terms[i].number.clone();
        let at = terms[i].at;
        if fit.pads[i].number != number {
            s.refuse("The lands are not in the datasheet's order.");
        }
        let side = if at[0] < 0.0 { Side::W } else { Side::E };
        let site = kicad::Site { number: number.clone(), name: name.clone(), at, side, q: side.q() };
        let target = kicad::lead_target(&site, half - pullback, 0.0);
        let plan = match kicad::plan_no_lead_pad(&terminal, &name, a1, half) {
            Ok(p) => p,
            Err(why) => s.refuse(&why),
        };
        let pocket = match plan.pocket {
            Some(c) => c,
            None => s.refuse("A terminal has no pocket."),
        };
        let child = kicad::Datum::new("outer", [0.0, 0.0, 0.0], 0);
        let (place_at, turn) = kicad::mount(&child, &target);
        pockets.push(pocket.placed(place_at, turn));
        let foot = kicad::foot_box(&kicad::foot_of(&lead, half, 0.0), side, at[1]);
        if let Err(why) = kicad::foot_on_pad(&number, foot, &fit.pads[i]) {
            s.refuse(&why);
        }
        targets.push(target);
    }
    // The sheet draws no mark. The pocket is still asked for here, so a dot would be cut with the terminals.
    let mark = Pin1Mark { kind: MarkKind::Off, dia: 0.0, inset: 0.0, height: 0.01, role: Role::MarkingWhite };
    match kicad::pin1_pocket(&mark, dy, dx, a1 + base_h) {
        Ok(Some(pocket)) => pockets.push(pocket),
        Ok(None) => {}
        Err(why) => s.refuse(&why),
    }

    let body = match kicad::moulded_body(&mut s, &MouldedBody {
        d: dy, e1: dx, a1, a2: base_h, a: 0.0, pockets, role: Role::AluminaWhite,
    }) {
        Ok(b) => b,
        Err(e) => s.refuse(&e.reason),
    };
    for i in 0..n {
        let block = match kicad::no_lead_pad(&mut s, &terminal, &terms[i].name, a1, half) {
            Ok(b) => b,
            Err(e) => s.refuse(&e.reason),
        };
        if let Err(e) = kicad::attach(&mut s, &block, "outer", &body.part, &targets[i]) {
            s.refuse(&e.reason);
        }
    }
    let lid = match kicad::moulded_body(&mut s, &MouldedBody {
        d: dy - 2.0 * inset,
        e1: dx - 2.0 * inset,
        a1: 0.0,
        a2: lid_h,
        a: 0.0,
        pockets: Vec::new(),
        role: Role::LidNickel,
    }) {
        Ok(b) => b,
        Err(e) => s.refuse(&e.reason),
    };
    let top = match body.datum("top") {
        Some(d) => d.clone(),
        None => s.refuse("The ceramic base has no top."),
    };
    if let Err(e) = kicad::attach(&mut s, &lid, "seat", &body.part, &top) {
        s.refuse(&e.reason);
    }
    match kicad::pin1_mark(&mut s, &mark, dy, dx, a1 + base_h) {
        Ok(None) => {}
        Ok(Some(_)) => s.refuse("FA-128 has no pin-1 mark."),
        Err(e) => s.refuse(&e.reason),
    }
    s.done(&body.part);
}
