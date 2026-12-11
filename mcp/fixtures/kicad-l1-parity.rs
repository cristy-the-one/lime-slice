//! lust and rustc parity for kicad L1 (spec section 8.2): calls every L1 function and prints what it answers. Built
//! once by `lust build --sandbox` and once by rustc against the same lib.rs; the two outputs must be the same bytes.
//! Also tries what sign-off item 7 asked of lust 0.4.2: an enum with data, Option of a struct reference, a fn pointer
//! and an `unwrap_or_else` closure.

use lime_recipe::kicad::*;
use lime_recipe::{Json, Part};

fn pad(number: &str, x: f64, y: f64, w: f64, h: f64) -> Pad {
    Pad {
        number: number.to_string(),
        pad_type: PadType::Smd,
        shape: "rect".to_string(),
        at: [x, y],
        fp: [x, -y],
        size: [w, h],
        angle: 0.0,
        corners: vec![
            [x - w / 2.0, y + h / 2.0],
            [x + w / 2.0, y + h / 2.0],
            [x + w / 2.0, y - h / 2.0],
            [x - w / 2.0, y - h / 2.0],
        ],
        radius: None,
        drill: None,
        hole: None,
    }
}

fn fp_of(file: &str, pads: Vec<Pad>) -> Footprint {
    Footprint {
        name: String::new(),
        file: file.to_string(),
        sha256: String::new(),
        bytes: 0,
        attr: None,
        kind: Kind::Smd,
        pads,
        courtyard: None,
        models: Vec::new(),
        warnings: Vec::new(),
    }
}

fn lands(sites: &[Site], row: f64, len: f64, wide: f64) -> Vec<Pad> {
    let mut out = Vec::new();
    for s in sites.iter() {
        out.push(match s.side {
            Side::W => pad(&s.number, -row, s.at[1], len, wide),
            Side::E => pad(&s.number, row, s.at[1], len, wide),
            Side::S => pad(&s.number, s.at[0], -row, wide, len),
            Side::N => pad(&s.number, s.at[0], row, wide, len),
            Side::Under => pad(&s.number, s.at[0], s.at[1], len, wide),
        });
    }
    out
}

fn twice(x: f64) -> f64 {
    2.0 * x
}

fn show<T: std::fmt::Debug>(what: &str, v: T) {
    println!("{what}: {v:?}");
}

fn main() {
    for r in ROLES.iter() {
        show("role", (r.hex(), r.word(), Role::from_word(r.word())));
    }
    show(
        "mm",
        (
            mm(0.635),
            mm(1.6),
            mm(2.0),
            mm(0.1 + 0.2),
            mm2(-0.001),
            mm2(1.905),
        ),
    );
    let d = Datum::new("foot", [0.7, 0.1, 0.0], 5);
    for q in 0..4 {
        let t = Datum::new("t", [3.0, -1.0, 0.2], q);
        let (at, turn) = mount(&d, &t);
        show(
            "mount",
            (
                at,
                turn,
                place(d.at, at, turn),
                quarter([1.25, -2.5, 3.0], q),
            ),
        );
    }
    show("dual", dual(4, 1.27, 2.7));
    show("quad", quad(4, 4, 0.5, 0.5, 1.45, 1.45));
    show(
        "grid",
        renumber(grid(2, 2, 1.45, 1.15), &["4", "3", "1", "2"]),
    );
    show("line", line(3, 2.54));
    show("staggered", staggered(4, 2.0, 1.5));
    show("keep", keep(dual(3, 0.95, 1.1), &[1, 3, 5]));
    for v in [3u32, 5, 6, 4].iter() {
        show("sot23", sot23_sites(*v, 0.95, 1.1));
    }
    for code in ["0201", "0603", "1206", "2010", "2512", "x"].iter() {
        show(
            "chip_size",
            (chip_size(code, "resistor"), chip_size(code, "capacitor")),
        );
    }
    show(
        "quad_counts",
        (check_quad_counts(16, 4, 4), check_quad_counts(16, 5, 4)),
    );
    show(
        "row",
        (
            check_row(4, 0.5, 0.25, 3.0, 0.1, "terminals"),
            check_row(4, 0.8, 0.4, 2.8, 0.1, "terminals"),
            check_row(4, 0.65, 0.62, 5.0, 0.1, "leads"),
        ),
    );
    show(
        "ep",
        (
            check_exposed_pad(1.68, 1.68, 3.0, 3.0, 1.1, 1.1, K_MIN),
            check_exposed_pad(2.0, 2.0, 3.0, 3.0, 1.1, 1.1, 0.05),
        ),
    );
    show(
        "ep_gull",
        (
            check_exposed_pad_gull(3.0, 1.7, 5.0, 4.4),
            check_exposed_pad_gull(4.95, 1.7, 5.0, 4.4),
        ),
    );
    show(
        "heights",
        (
            check_heights(1.45, 0.175, 1.25),
            check_heights(1.75, 0.175, 1.25),
        ),
    );
    show(
        "chip",
        (
            check_chip(1.6, 0.8, 0.45, 0.3),
            check_chip(1.6, 0.8, 0.45, 0.8),
            check_chip(1.6, 3.2, 0.45, 0.3),
        ),
    );
    let soic = GullWing::new();
    let lqfp = GullWing {
        b: 0.22,
        c: 0.127,
        l: 0.6,
        r: 0.08,
        r1: 0.08,
        ..GullWing::new()
    };
    let fit_soic = check_gull_wing(&soic, 6.0, 3.9, 0.175, 1.25, 1.27);
    show("gull soic", &fit_soic);
    show(
        "gull lqfp",
        check_gull_wing(&lqfp, 12.0, 10.0, 0.1, 1.4, 0.5),
    );
    show(
        "gull theta",
        check_gull_wing(
            &GullWing {
                theta: 4.0,
                ..soic.clone()
            },
            6.0,
            3.9,
            0.175,
            1.25,
            1.27,
        ),
    );
    show(
        "gull flat",
        check_gull_wing(
            &GullWing {
                l: 0.3,
                ..soic.clone()
            },
            6.0,
            3.9,
            0.175,
            1.25,
            1.27,
        ),
    );
    show(
        "gull shoulder",
        check_gull_wing(&soic, 5.8, 3.9, 0.175, 1.25, 1.27),
    );
    show(
        "gull drop",
        check_gull_wing(
            &GullWing {
                c: 0.15,
                ..soic.clone()
            },
            6.0,
            3.9,
            0.1,
            0.4,
            1.27,
        ),
    );
    show(
        "foot_flat",
        (
            foot_flat(&soic),
            foot_flat(&GullWing {
                l_ref: LRef::Flat,
                ..soic.clone()
            }),
        ),
    );
    let gfit = fit_soic.unwrap();
    let wing = plan_gull_wing(&soic, &gfit, 6.0, 3.9, "Pin 1");
    show("plan gull", &wing);
    let block = Block {
        part: Part {
            object: "o1".to_string(),
        },
        datums: wing.datums.clone(),
    };
    // Option of a struct reference.
    let tip: Option<&Datum> = block.datum("tip");
    show(
        "datum",
        (
            tip,
            block.datum("heel"),
            missing_datum("gull_wing", &block.datums, "heel"),
        ),
    );
    // A QFN-16 with its exposed pad numbered 17, and the refusals of M2, M6, M7 and M8.
    let sites = quad(4, 4, 0.5, 0.5, 1.45, 1.45);
    let mut pads = lands(&sites, 1.45, 0.8, 0.25);
    pads.push(pad("17", 0.0, 0.0, 1.68, 1.68));
    let body = BodyBox { dx: 3.0, dy: 3.0 };
    let fit = match_pads(&fp_of("QFN.kicad_mod", pads.clone()), &body, &sites, 0.5).unwrap();
    show("fit", (&fit.ep_name(), fit.sites.len()));
    let lead = Lead::NoLead(NoLeadPad::new());
    show("feet", check_feet(&fit, &lead, &body, [3.0, 3.0]));
    let mut shifted = Vec::new();
    for p in pads.iter() {
        shifted.push(pad(&p.number, p.at[0] + 0.3, p.at[1], p.size[0], p.size[1]));
    }
    show(
        "m2",
        match_pads(&fp_of("QFN.kicad_mod", shifted), &body, &sites, 0.5),
    );
    let mut turned = pads.clone();
    turned[2].angle = 45.0;
    show(
        "m6",
        match_pads(&fp_of("QFN.kicad_mod", turned), &body, &sites, 0.5),
    );
    let tssop = dual(4, 0.65, 2.9);
    show(
        "m7",
        match_pads(
            &fp_of(
                "TSSOP.kicad_mod",
                lands(&dual(4, 0.635, 2.9), 2.9, 1.4, 0.4),
            ),
            &BodyBox { dx: 4.4, dy: 3.0 },
            &tssop,
            0.65,
        ),
    );
    let soic_sites = dual(4, 1.27, 3.1);
    let sfit = match_pads(
        &fp_of("SOIC.kicad_mod", lands(&soic_sites, 3.1, 0.6, 0.6)),
        &BodyBox { dx: 3.9, dy: 4.9 },
        &soic_sites,
        1.27,
    )
    .unwrap();
    show(
        "m8",
        check_feet(
            &sfit,
            &Lead::GullWing(soic.clone()),
            &BodyBox { dx: 3.9, dy: 4.9 },
            [5.0, 0.0],
        ),
    );
    let five = sot23_sites(5, 0.95, 1.1).unwrap();
    let mut swapped = lands(&five, 1.1, 1.0, 0.6);
    swapped[3].number = "5".to_string();
    swapped[4].number = "4".to_string();
    show(
        "sot23 swap",
        match_pads(
            &fp_of("SOT23.kicad_mod", swapped),
            &BodyBox { dx: 1.6, dy: 2.9 },
            &five,
            0.95,
        ),
    );
    // The crystal: under-body lands, terminals from the datasheet.
    let xs = renumber(grid(2, 2, 1.45, 1.15), &["4", "3", "1", "2"]);
    let xfit = match_pads(
        &fp_of("", lands(&xs, 0.0, 0.95, 0.85)),
        &BodyBox { dx: 2.0, dy: 1.6 },
        &xs,
        0.0,
    );
    show("crystal", &xfit);
    let term = Lead::NoLead(NoLeadPad {
        b: 0.5,
        l: 0.6,
        h: 0.1,
        pullback: 0.075,
        overhang: 0.0,
        role: Role::LeadTin,
    });
    let foot = foot_of(&term, 1.0, 0.0);
    let xfit = xfit.unwrap();
    show(
        "crystal foot",
        foot_on_pad("1", foot_box(&foot, Side::W, -0.475), &xfit.pads[2]),
    );
    show(
        "side_of",
        (
            side_of([-2.0, 0.1], &body),
            side_of([0.1, -2.0], &body),
            pad_box(&xfit.pads[0]),
        ),
    );
    show("target", lead_target(&sites[5], 1.5, 0.0));
    // Plans.
    let chip = ChipBody {
        l: 1.6,
        w: 0.8,
        t: 0.45,
        band: 0.3,
        inset: 0.025,
        top_coat: 0.02,
        role: Role::AluminaWhite,
    };
    show("plan chip", plan_chip_body(&chip));
    show(
        "plan chip inset",
        plan_chip_body(&ChipBody {
            inset: 0.2,
            ..chip.clone()
        }),
    );
    show(
        "plan cap",
        plan_end_cap(
            &EndCap {
                band: 0.3,
                w: 0.8,
                t: 0.45,
                role: Role::LeadTin,
            },
            "Pin 2",
        ),
    );
    let mb = MouldedBody {
        d: 4.9,
        e1: 3.9,
        a1: 0.175,
        a2: 1.25,
        a: 0.0,
        pockets: vec![Cuboid::new([1.8, 0.0, 0.0], [2.1, 0.3, 0.2])],
        role: Role::EpoxyBlack,
    };
    show(
        "plan body",
        plan_moulded_body(&MouldedBody {
            pockets: Vec::new(),
            ..mb.clone()
        }),
    );
    show("plan body pocket", plan_moulded_body(&mb));
    show(
        "plan ep",
        plan_exposed_pad(&ExposedPad {
            d2: 5.1,
            e2: 5.1,
            h: 0.22,
            at: [0.0, 0.0],
            number: "57".to_string(),
            role: Role::LeadTin,
        }),
    );
    let nl = plan_no_lead_pad(&NoLeadPad::new(), "Pin 1", 0.02, 1.5).unwrap();
    let (at, turn) = mount(&nl.datums[0], &lead_target(&sites[0], 1.5, 0.0));
    show(
        "plan no-lead",
        (&nl, nl.pocket.as_ref().map(|c| c.placed(at, turn))),
    );
    show(
        "plan no-lead both",
        plan_no_lead_pad(
            &NoLeadPad {
                pullback: 0.1,
                overhang: 0.1,
                ..NoLeadPad::new()
            },
            "Pin 1",
            0.02,
            1.5,
        ),
    );
    show("plan dot", plan_pin1_mark(&Pin1Mark::new(), 3.0, 3.0, 0.9));
    show(
        "plan dot big",
        plan_pin1_mark(
            &Pin1Mark {
                dia: 0.8,
                ..Pin1Mark::new()
            },
            1.0,
            1.6,
            0.5,
        ),
    );
    show(
        "plan dot off",
        plan_pin1_mark(
            &Pin1Mark {
                kind: MarkKind::from_word("none").unwrap(),
                ..Pin1Mark::new()
            },
            1.0,
            1.6,
            0.5,
        ),
    );
    // Sign-off item 7: an enum with data, a fn pointer, an unwrap_or_else closure.
    let leads = vec![
        Lead::GullWing(soic.clone()),
        Lead::NoLead(NoLeadPad::new()),
        Lead::EndCap(EndCap {
            band: 0.3,
            w: 0.8,
            t: 0.45,
            role: Role::LeadTin,
        }),
    ];
    for l in leads.iter() {
        show("lead foot", foot_of(l, 1.5, 3.0));
    }
    let f: fn(f64) -> f64 = twice;
    let size = chip_size("2010", "capacitor").unwrap_or_else(|| ChipSize {
        l: f(1.0),
        w: 1.0,
        t: 0.5,
        band: 0.3,
    });
    show("item 7", (f(0.635), size));
    // The reader's JSON, and the box helpers. These parse numbers, so lust and rustc must agree on them.
    let reply = Json::parse(
        r#"{"name":"THT_Lime_2Pin","attr":"tht","kind":"tht","pads":[{"number":"1","type":"thru_hole","shape":"rect","at":[0,0],"fp":[0,0],"size":[1.6,1.6],"angle":0,"corners":[[-0.8,0.8],[0.8,0.8],[0.8,-0.8],[-0.8,-0.8]],"drill":0.8,"hole":[0,0]},{"number":"2","type":"smd","shape":"rect","at":[-3,2],"fp":[-3,-2],"size":[1.4,1],"angle":0,"corners":[[-3.7,2.5],[-2.3,2.5],[-2.3,1.5],[-3.7,1.5]]}],"file":"THT_Lime_2Pin.kicad_mod","sha256":"ab12","bytes":1234}"#,
    )
    .unwrap();
    let read = Footprint::from_json(&reply);
    let rows = reply.get("pads").and_then(Json::as_array).unwrap();
    let one = Pad::from_json(&rows[0]);
    show(
        "from_json",
        (
            read.file.clone(),
            read.bytes,
            read.pad("1").map(|p| (p.drill, p.hole)),
            read.smd_pads().len(),
            read.box_of_pads(),
            (one.number, one.at, one.pad_type),
        ),
    );
    let cub = Cuboid::new([-1.0, -0.5, 0.0], [1.0, 0.5, 0.4]);
    let inside = Cuboid::new([-0.2, -0.1, 0.0], [0.2, 0.1, 0.2]);
    let outside = Cuboid::new([0.9, 0.0, 0.0], [1.5, 0.2, 0.2]);
    show(
        "cuboid",
        (
            cub.size(),
            cub.centre(),
            cub.holds(&inside, 1e-9),
            cub.holds(&outside, 1e-9),
        ),
    );
    show(
        "mark kind",
        (
            MarkKind::from_word("dot"),
            MarkKind::from_word("none"),
            MarkKind::from_word("square"),
        ),
    );
}
