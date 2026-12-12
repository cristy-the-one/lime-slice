//! L1 of `lime_recipe::kicad` (Phase 1 spec section 5): the palette, datums, sites and IPC numbering, the checks and
//! their sentences, `match_pads` on synthetic pad lists built here from `kicad::` sites (never read from a file), and
//! each block plan's refusals and boxes. Goes in `crates/lime-recipe/tests/kicad.rs`.

use lime_recipe::Part;
use lime_recipe::kicad::*;

fn near(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

fn near3(a: [f64; 3], b: [f64; 3]) -> bool {
    near(a[0], b[0], 1e-12) && near(a[1], b[1], 1e-12) && near(a[2], b[2], 1e-12)
}

/// An SMD rect pad as the host gives it: centre and corners in the model frame, `fp` with y negated (R8).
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

/// A plated hole: the same centre as an SMD pad, with a drill. `match_pads` reads the type, not the drill.
fn hole(number: &str, x: f64, y: f64, d: f64) -> Pad {
    let mut p = pad(number, x, y, d, d);
    p.pad_type = PadType::ThruHole;
    p.shape = "circle".to_string();
    p.radius = Some(d / 2.0);
    p.drill = Some(d / 2.0);
    p.hole = Some([x, y]);
    p
}

fn footprint(file: &str, pads: Vec<Pad>) -> Footprint {
    Footprint {
        name: file.trim_end_matches(".kicad_mod").to_string(),
        file: file.to_string(),
        sha256: String::new(),
        bytes: 0,
        attr: Some(Kind::Smd),
        kind: Kind::Smd,
        pads,
        courtyard: None,
        models: Vec::new(),
        warnings: Vec::new(),
    }
}

/// Land pads on `sites`, pushed out to `row` along each side (the footprint's own row), `len` outward × `wide` across.
fn lands(sites: &[Site], row: f64, len: f64, wide: f64) -> Vec<Pad> {
    let mut out = Vec::new();
    for s in sites.iter() {
        let p = match s.side {
            Side::W => pad(&s.number, -row, s.at[1], len, wide),
            Side::E => pad(&s.number, row, s.at[1], len, wide),
            Side::S => pad(&s.number, s.at[0], -row, wide, len),
            Side::N => pad(&s.number, s.at[0], row, wide, len),
            Side::Under => pad(&s.number, s.at[0], s.at[1], len, wide),
        };
        out.push(p);
    }
    out
}

fn shifted(pads: Vec<Pad>, dx: f64, dy: f64) -> Vec<Pad> {
    let mut out = Vec::new();
    for p in pads.iter() {
        out.push(pad(
            &p.number,
            p.at[0] + dx,
            p.at[1] + dy,
            p.size[0],
            p.size[1],
        ));
    }
    out
}

fn qfn16() -> (Vec<Site>, Footprint) {
    let sites = quad(4, 4, 0.5, 0.5, 1.45, 1.45);
    let mut pads = lands(&sites, 1.45, 0.8, 0.25);
    pads.push(pad("17", 0.0, 0.0, 1.68, 1.68));
    (sites, footprint("QFN_Lime_16_3x3_EP.kicad_mod", pads))
}

fn soic8() -> (Vec<Site>, Footprint) {
    let sites = dual(4, 1.27, 2.7);
    let pads = lands(&sites, 2.7, 1.5, 0.6);
    (sites, footprint("SOIC_Lime_8.kicad_mod", pads))
}

// ---- palette and number text

#[test]
fn every_role_has_its_pinned_hex_and_a_unique_word_that_round_trips() {
    let hex = [
        "#1c1c1e", "#c0c0c0", "#d4af37", "#b87333", "#f0efe8", "#202020", "#b08a5a", "#4a4a4f",
        "#a8a9ad", "#e6e6e6",
    ];
    assert_eq!(ROLES.len(), 10);
    for (i, r) in ROLES.iter().enumerate() {
        assert_eq!(r.hex(), hex[i], "{r:?}");
        assert_eq!(Role::from_word(r.word()), Some(*r));
        for o in ROLES.iter().skip(i + 1) {
            assert_ne!(r.word(), o.word());
            assert_ne!(r.hex(), o.hex());
        }
    }
    assert_eq!(Role::from_word("purple"), None);
}

#[test]
fn lengths_in_sentences_are_written_the_same_everywhere() {
    assert_eq!(mm(0.635), "0.635");
    assert_eq!(mm(1.6), "1.6");
    assert_eq!(mm(2.0), "2");
    assert_eq!(mm(-0.1), "-0.1");
    assert_eq!(mm(0.1 + 0.2), "0.3");
    assert_eq!(mm2(0.3), "0.30");
    assert_eq!(mm2(-0.001), "0.00");
    assert_eq!(mm2(-0.3), "-0.30");
    assert_eq!(mm2(12.0), "12.00");
    // A recipe parameter can be non-finite or huge. Neither panics: `as i64` saturates and `i64::MIN.abs()` would.
    assert_eq!(mm(f64::NAN), "NaN");
    assert_eq!(mm(f64::INFINITY), "inf");
    assert_eq!(mm(f64::NEG_INFINITY), "-inf");
    assert_eq!(mm2(f64::NAN), "NaN");
    assert!(mm(-1.0e17).starts_with('-'));
    assert!(mm2(-1.0e17).starts_with('-'));
    assert!(!mm(1.0e20).is_empty());
}

// ---- datums: quarter, mount, place

#[test]
fn quarter_turns_are_exact_and_four_make_the_identity() {
    let p = [1.25, -2.5, 3.0];
    assert_eq!(quarter(p, 1), [2.5, 1.25, 3.0]);
    assert_eq!(quarter(p, 2), [-1.25, 2.5, 3.0]);
    assert_eq!(quarter(p, 3), [-2.5, -1.25, 3.0]);
    assert_eq!(quarter(p, -1), quarter(p, 3));
    assert_eq!(quarter(p, 4), p);
    let mut q = p;
    for _ in 0..4 {
        q = quarter(q, 1);
    }
    assert_eq!(q, p);
    // No negative zero leaks into a sent number.
    assert_eq!(
        format!("{:?}", quarter([0.0, 0.0, 0.0], 2)),
        "[0.0, 0.0, 0.0]"
    );
    assert_eq!(Datum::new("a", [0.0; 3], 5).q, 1);
    assert_eq!(Datum::new("a", [0.0; 3], -1).q, 3);
}

#[test]
fn mount_lands_the_child_datum_on_the_target_and_composes() {
    let child = Datum::new("foot", [0.7, 0.1, 0.0], 0);
    for q in 0..4 {
        let target = Datum::new("t", [3.0, -1.0, 0.2], q);
        let (at, turn) = mount(&child, &target);
        assert_eq!(turn, [0.0, 0.0, 90.0 * q as f64]);
        assert!(near3(place(child.at, at, turn), target.at), "q {q}");
    }
    // Inverse: the target mounted back onto the child's point gives the opposite turn.
    let a = Datum::new("a", [1.0, 2.0, 0.0], 1);
    let b = Datum::new("b", [-4.0, 0.5, 0.0], 3);
    let (at1, t1) = mount(&a, &b);
    let (at2, t2) = mount(&b, &a);
    assert_eq!(t1[2] + t2[2], 360.0);
    assert!(near3(place(place(a.at, at1, t1), at2, t2), a.at));
}

#[test]
fn a_block_names_its_datums_and_a_missing_one_lists_them() {
    let g = plan_gull_wing(
        &GullWing::new(),
        &check_gull_wing(&GullWing::new(), 6.0, 3.9, 0.175, 1.25, 1.27).unwrap(),
        6.0,
        3.9,
        "Pin 1",
    );
    let b = Block {
        part: Part {
            object: "obj-1".to_string(),
        },
        datums: g.datums.clone(),
    };
    assert_eq!(b.datum("tip").map(|d| d.at[0]), Some(1.05));
    assert_eq!(b.datum("heel"), None);
    assert_eq!(
        missing_datum("gull_wing", &b.datums, "heel"),
        "gull_wing has no datum \"heel\"; it has body_exit, foot, tip."
    );
}

// ---- sites and IPC numbering (model frame, counter-clockwise from the top left)

#[test]
fn dual_puts_pin_1_top_left_and_runs_counter_clockwise() {
    let s = dual(4, 1.27, 2.7);
    assert_eq!(s.len(), 8);
    let at = |n: &str| s.iter().find(|x| x.number == n).unwrap().at;
    assert!(near(at("1")[0], -2.7, 1e-12) && near(at("1")[1], 1.905, 1e-12));
    assert!(near(at("4")[1], -1.905, 1e-12));
    assert!(near(at("5")[0], 2.7, 1e-12) && near(at("5")[1], -1.905, 1e-12));
    assert!(near(at("8")[0], 2.7, 1e-12) && near(at("8")[1], 1.905, 1e-12));
    for x in s.iter() {
        assert_eq!(x.name, format!("Pin {}", x.number));
        assert_eq!(x.q, x.side.q());
    }
    assert_eq!(s[0].side, Side::W);
    assert_eq!(s[0].q, 2);
    assert_eq!(s[7].side, Side::E);
    assert_eq!(s[7].q, 0);
}

#[test]
fn quad_numbers_w_down_s_right_e_up_n_left() {
    let s = quad(4, 4, 0.5, 0.5, 1.45, 1.45);
    assert_eq!(s.len(), 16);
    let sides = [Side::W, Side::S, Side::E, Side::N];
    for (i, x) in s.iter().enumerate() {
        assert_eq!(x.number, format!("{}", i + 1));
        assert_eq!(x.side, sides[i / 4]);
    }
    // W top to bottom, S left to right, E bottom to top, N right to left.
    assert!(s[0].at[1] > s[3].at[1] && s[0].at[0] == -1.45);
    assert!(s[4].at[0] < s[7].at[0] && s[4].at[1] == -1.45);
    assert!(s[8].at[1] < s[11].at[1] && s[8].at[0] == 1.45);
    assert!(s[12].at[0] > s[15].at[0] && s[12].at[1] == 1.45);
    assert_eq!([s[0].q, s[4].q, s[8].q, s[12].q], [2, 3, 0, 1]);
    assert!(near(s[0].at[1], 0.75, 1e-12));
}

#[test]
fn line_grid_staggered_keep_and_renumber() {
    let l = line(3, 2.54);
    assert_eq!(
        l.iter().map(|s| s.at[0]).collect::<Vec<_>>(),
        vec![-2.54, 0.0, 2.54]
    );
    let g = grid(3, 2, 1.0, 2.0);
    assert_eq!(g[0].at, [-1.0, 1.0]);
    assert_eq!(g[2].at, [1.0, 1.0]);
    assert_eq!(g[3].at, [-1.0, -1.0]);
    assert!(g.iter().all(|s| s.side == Side::Under));
    let st = staggered(4, 2.0, 1.5);
    assert_eq!((st[0].at, st[0].side), ([-1.5, 0.75], Side::N));
    assert_eq!((st[1].at, st[1].side), ([-0.5, -0.75], Side::S));
    let k = keep(dual(3, 0.95, 1.1), &[1, 3, 5, 99]);
    assert_eq!(
        k.iter().map(|s| s.number.as_str()).collect::<Vec<_>>(),
        vec!["1", "3", "5"]
    );
    let r = renumber(k, &["1", "2"]);
    assert_eq!(
        r.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
        vec!["Pin 1", "Pin 2", "Pin 5"]
    );
}

#[test]
fn sot23_sites_follow_their_own_order() {
    let three = sot23_sites(3, 0.95, 1.1).unwrap();
    assert_eq!(
        three.iter().map(|s| s.at).collect::<Vec<_>>(),
        vec![[-1.1, 0.95], [-1.1, -0.95], [1.1, 0.0]]
    );
    let five = sot23_sites(5, 0.95, 1.1).unwrap();
    assert_eq!(five[3].number, "4");
    assert_eq!(five[3].at, [1.1, -0.95]);
    assert_eq!(five[4].at, [1.1, 0.95]);
    let six = sot23_sites(6, 0.95, 1.1).unwrap();
    assert_eq!(six[5].at, [1.1, 0.95]);
    assert_eq!(sot23_sites(4, 0.95, 1.1), None);
}

/// Epson FA-128 (2016 crystal, public datasheet): pin 1 at the bottom left, counter-clockwise seen from the top. The
/// datasheet's order wins over the grid's top-left default, so the recipe renumbers.
#[test]
fn the_crystal_grid_renumbers_to_the_datasheet_order() {
    let s = renumber(grid(2, 2, 1.45, 1.15), &["4", "3", "1", "2"]);
    let at = |n: &str| s.iter().find(|x| x.number == n).unwrap().at;
    assert_eq!(at("1"), [-0.725, -0.575]);
    assert_eq!(at("2"), [0.725, -0.575]);
    assert_eq!(at("3"), [0.725, 0.575]);
    assert_eq!(at("4"), [-0.725, 0.575]);
}

#[test]
fn chip_sizes_are_the_eia_table() {
    assert_eq!(
        chip_size("0603", "resistor"),
        Some(ChipSize {
            l: 1.6,
            w: 0.8,
            t: 0.45,
            band: 0.3
        })
    );
    assert_eq!(chip_size("0603", "capacitor").map(|c| c.t), Some(0.8));
    assert_eq!(
        chip_size("1206", "inductor"),
        chip_size("1206", "capacitor")
    );
    assert_eq!(
        chip_size("2512", "resistor").map(|c| (c.l, c.w)),
        Some((6.3, 3.2))
    );
    assert_eq!(chip_size("2010", "capacitor"), None);
    assert_eq!(chip_size("0612", "resistor"), None);
}

// ---- checks and their sentences

#[test]
fn quad_counts_and_rows() {
    assert_eq!(check_quad_counts(16, 4, 4), Ok(()));
    assert_eq!(
        check_quad_counts(16, 5, 4),
        Err("16 pins do not match npx 5 and npy 4: four sides hold 2 × (5 + 4) = 18. Give npx and npy so that 2·(npx + npy) = pins.".to_string())
    );
    // 2·(u32::MAX + u32::MAX) overflows a u32 in debug. The refusal is the sentence, not a panic.
    assert_eq!(
        check_quad_counts(1, u32::MAX, u32::MAX),
        Err("1 pins do not match npx 4294967295 and npy 4294967295: four sides hold 2 × (4294967295 + 4294967295) = 17179869180. Give npx and npy so that 2·(npx + npy) = pins.".to_string())
    );
    assert_eq!(check_row(4, 0.5, 0.25, 3.0, 0.1, "terminals"), Ok(()));
    assert_eq!(check_row(14, 0.5, 0.25, 8.0, 0.1, "terminals"), Ok(()));
    assert_eq!(
        check_row(4, 0.8, 0.4, 2.8, 0.1, "terminals"),
        Err("4 terminals at 0.8 mm pitch need 2.8 mm; the 2.8 mm side leaves 0.00 mm at each corner, at least 0.1 mm is needed.".to_string())
    );
    assert_eq!(
        check_row(4, 0.65, 0.62, 5.0, 0.1, "leads"),
        Err(
            "4 leads 0.62 mm wide on a 0.65 mm pitch leave under 0.05 mm between them.".to_string()
        )
    );
}

#[test]
fn the_exposed_pad_keeps_k_from_the_terminals_with_a_015_floor() {
    // QFN-16 3 × 3, L 0.40: terminals' inner ends 1.10 from the centre.
    assert_eq!(
        check_exposed_pad(1.68, 1.68, 3.0, 3.0, 1.1, 1.1, K_MIN),
        Ok(())
    );
    assert_eq!(
        check_exposed_pad(2.0, 2.0, 3.0, 3.0, 1.1, 1.1, K_MIN),
        Err("The exposed pad (2 mm) comes within 0.10 mm of the terminals; at least 0.15 mm is needed (K).".to_string())
    );
    // A K param below the floor does not lower it; above, it raises it.
    assert!(check_exposed_pad(1.96, 1.96, 3.0, 3.0, 1.1, 1.1, 0.05).is_err());
    assert!(check_exposed_pad(1.68, 1.68, 3.0, 3.0, 1.1, 1.1, 0.3).is_err());
    // TQFN-56 8 × 8 with Microchip C04-224A's 5.10 pad: about 1 mm of gap.
    assert_eq!(
        check_exposed_pad(5.1, 5.1, 8.0, 8.0, 3.6, 3.6, K_MIN),
        Ok(())
    );
    assert!(check_exposed_pad(0.0, 1.0, 3.0, 3.0, 1.1, 1.1, K_MIN).is_err());
    assert!(check_exposed_pad(3.5, 1.0, 3.0, 3.0, 1.1, 1.1, K_MIN).is_err());
    assert_eq!(check_exposed_pad_gull(3.0, 1.7, 5.0, 4.4), Ok(()));
    assert!(check_exposed_pad_gull(4.95, 1.7, 5.0, 4.4).is_err());
}

#[test]
fn heights_and_chips() {
    assert_eq!(check_heights(0.0, 0.175, 1.25), Ok(()));
    assert_eq!(check_heights(1.45, 0.175, 1.25), Ok(()));
    assert_eq!(
        check_heights(1.75, 0.175, 1.25),
        Err("A 1.75 mm is not A1 + A2 (0.175 + 1.25 = 1.425 mm) within 0.05 mm; one of the three is wrong.".to_string())
    );
    assert!(check_heights(0.0, 0.0, 0.0).is_err());
    assert_eq!(check_chip(1.6, 0.8, 0.45, 0.3), Ok(()));
    assert_eq!(
        check_chip(1.6, 0.8, 0.45, 0.8),
        Err(
            "The two terminal bands (2 × 0.8 mm) leave less than 0.1 mm of body in a 1.6 mm chip."
                .to_string()
        )
    );
    assert_eq!(
        check_chip(1.6, 3.2, 0.45, 0.3),
        Err(
            "W 3.2 is above L 1.6: wide-terminal chips (0612 and the like) are not this family."
                .to_string()
        )
    );
}

#[test]
fn the_gull_wing_relation_on_soic_8_and_lqfp_64() {
    // MS-012 SOIC-8: S = 1.05 − 0.539 − 0.40 = 0.111.
    let soic = GullWing::new();
    let f = check_gull_wing(&soic, 6.0, 3.9, 0.175, 1.25, 1.27).unwrap();
    assert!(near(f.foot_flat, 0.835 - 0.0875f64.sqrt(), 1e-12));
    assert!(near(f.shoulder, 0.111, 5e-4), "{f:?}");
    assert!(near(f.z_exit, 0.8, 1e-12));
    assert!(near(f.tip_x, 3.0, 1e-12));
    // MS-026 LQFP-64: ro 0.207 < gauge 0.25, so foot_flat 0.393 and S 0.320.
    let lqfp = GullWing {
        b: 0.22,
        c: 0.127,
        l: 0.6,
        r: 0.08,
        r1: 0.08,
        ..GullWing::new()
    };
    let f = check_gull_wing(&lqfp, 12.0, 10.0, 0.1, 1.4, 0.5).unwrap();
    assert!(near(f.foot_flat, 0.393, 1e-12));
    assert!(near(f.shoulder, 0.320, 1e-12), "{f:?}");
    let flat = GullWing {
        l_ref: LRef::Flat,
        ..GullWing::new()
    };
    assert_eq!(foot_flat(&flat), 0.835);
}

#[test]
fn each_gull_wing_refusal_trips_on_one_number() {
    let ok = GullWing::new();
    let run = |p: &GullWing, e: f64, a1: f64, a2: f64, pitch: f64| {
        check_gull_wing(p, e, 3.9, a1, a2, pitch)
    };
    assert!(run(&ok, 6.0, 0.175, 1.25, 1.27).is_ok());
    let theta = run(
        &GullWing {
            theta: 4.0,
            ..ok.clone()
        },
        6.0,
        0.175,
        1.25,
        1.27,
    )
    .unwrap_err();
    assert!(
        theta.starts_with(
            "Lime builds a flat foot only (θ = 0); a 4° foot lifts its tip by L·sin θ = 0.06 mm, over"
        ),
        "{theta}"
    );
    assert!(
        run(
            &GullWing {
                c: 0.7,
                ..ok.clone()
            },
            6.0,
            0.175,
            1.25,
            1.27
        )
        .unwrap_err()
        .contains("half the body's thickness")
    );
    assert!(
        run(
            &GullWing {
                z_exit: 1.4,
                ..ok.clone()
            },
            6.0,
            0.175,
            1.25,
            1.27
        )
        .unwrap_err()
        .starts_with("The lead leaves the body outside its thickness")
    );
    assert_eq!(
        run(
            &GullWing {
                l: 0.3,
                ..ok.clone()
            },
            6.0,
            0.175,
            1.25,
            1.27
        )
        .unwrap_err(),
        "L 0.30 mm measured at the 0.25 mm gauge plane leaves no flat foot (0.30 − 0.30 = 0.00 mm); check L, R1 and c, or set l_ref flat."
    );
    assert!(
        run(&ok, 5.8, 0.175, 1.25, 1.27)
            .unwrap_err()
            .starts_with("The lead has no shoulder: (E − E1)/2 = 0.95 mm")
    );
    let drop = run(
        &GullWing {
            c: 0.15,
            ..ok.clone()
        },
        6.0,
        0.1,
        0.4,
        1.27,
    )
    .unwrap_err();
    assert!(
        drop.starts_with("The bends (0.35 mm) do not fit in the 0.23 mm drop"),
        "{drop}"
    );
    assert_eq!(
        run(
            &GullWing {
                b: 0.61,
                ..ok.clone()
            },
            6.0,
            0.175,
            1.25,
            0.65
        )
        .unwrap_err(),
        "Leads 0.61 mm wide on a 0.65 mm pitch leave under 0.05 mm between them."
    );
}

// ---- match_pads (rules M1–M7) and feet (M8)

#[test]
fn a_qfn_finds_its_exposed_pad_by_where_it_sits_numbered_pins_plus_one() {
    let (sites, fp) = qfn16();
    let fit = match_pads(&fp, &BodyBox { dx: 3.0, dy: 3.0 }, &sites, 0.5).unwrap();
    assert_eq!(fit.sites.len(), 16);
    assert_eq!(fit.ep.as_ref().map(|p| p.number.as_str()), Some("17"));
    assert_eq!(fit.ep_name(), Some("Pin 17".to_string()));
    assert_eq!(fit.sites[0].name, "Pin 1");
    assert_eq!(fit.sites[0].at, [-1.45, 0.75]);
    // The pad's number decides nothing: an exposed pad named "EP" or "57" is found the same way.
    let sites56 = quad(14, 14, 0.5, 0.5, 3.9, 3.9);
    let mut pads = lands(&sites56, 3.9, 0.8, 0.25);
    pads.push(pad("57", 0.0, 0.0, 5.2, 5.2));
    let fit = match_pads(
        &footprint("TQFN_Lime_56_8x8_EP.kicad_mod", pads),
        &BodyBox { dx: 8.0, dy: 8.0 },
        &sites56,
        0.5,
    )
    .unwrap();
    assert_eq!(fit.ep_name(), Some("Pin 57".to_string()));
    assert_eq!(fit.pads.len(), 56);
}

#[test]
fn an_htssop_exposed_pad_and_its_thermal_vias() {
    let sites = dual(8, 0.65, 2.9);
    let mut pads = lands(&sites, 2.9, 1.4, 0.4);
    pads.push(pad("17", 0.0, 0.0, 3.0, 3.4));
    let mut via = pad("17", 0.5, 0.5, 0.6, 0.6);
    via.pad_type = PadType::ThruHole;
    via.drill = Some(0.3);
    pads.push(via);
    let mut npth = pad("", 0.0, 2.0, 1.0, 1.0);
    npth.pad_type = PadType::NpThruHole;
    pads.push(npth);
    let fit = match_pads(
        &footprint("HTSSOP_Lime_16_EP.kicad_mod", pads.clone()),
        &BodyBox { dx: 4.4, dy: 5.0 },
        &sites,
        0.65,
    )
    .unwrap();
    assert_eq!(fit.ep_name(), Some("Pin 17".to_string()));
    // A plated hole that is not a thermal via is refused (M1).
    let mut bad = pads.clone();
    bad[3].pad_type = PadType::ThruHole;
    assert_eq!(
        match_pads(
            &footprint("HTSSOP_Lime_16_EP.kicad_mod", bad),
            &BodyBox { dx: 4.4, dy: 5.0 },
            &sites,
            0.65
        )
        .unwrap_err(),
        "HTSSOP_Lime_16_EP.kicad_mod pad 4 is a plated hole; this family is surface-mount."
    );
}

#[test]
fn thermal_vias_that_share_an_smd_number_are_left_out() {
    // QFN-16. Five plated vias numbered 17, the exposed pad's number, listed before it. Four sit outside the
    // 1.68 mm pad: the centre is the rule, not the outline. A hole numbered 18, which no SMD pad carries, is refused.
    let (sites, fp) = qfn16();
    let body = BodyBox { dx: 3.0, dy: 3.0 };
    let ep = fp.pads.last().unwrap().clone();
    assert_eq!(ep.number, "17");
    let mut vias = Vec::new();
    for (x, y) in [(0.0, 0.0), (0.95, 0.0), (-0.95, 0.0), (0.0, 0.95), (0.0, -0.95)] {
        vias.push(hole("17", x, y, 0.2));
    }
    let mut pads = fp.pads[..fp.pads.len() - 1].to_vec();
    pads.append(&mut vias);
    pads.push(ep);
    let fit = match_pads(
        &footprint("QFN_Lime_16_3x3_EP.kicad_mod", pads.clone()),
        &body,
        &sites,
        0.5,
    )
    .unwrap();
    assert_eq!(fit.ep_name(), Some("Pin 17".to_string()));
    assert_eq!(fit.pads.len(), 16);
    // A plated hole that reuses a signal pad's number is the same kind of via.
    let mut shared = pads.clone();
    shared.push(hole("1", 0.2, 0.2, 0.2));
    assert!(match_pads(
        &footprint("QFN_Lime_16_3x3_EP.kicad_mod", shared),
        &body,
        &sites,
        0.5
    )
    .is_ok());
    let mut stray = pads;
    stray.push(hole("18", 0.3, 0.3, 0.2));
    assert_eq!(
        match_pads(
            &footprint("QFN_Lime_16_3x3_EP.kicad_mod", stray),
            &body,
            &sites,
            0.5
        )
        .unwrap_err(),
        "QFN_Lime_16_3x3_EP.kicad_mod pad 18 is a plated hole; this family is surface-mount."
    );

    // HTSSOP-16. The four vias at y = ±2.4 are outside the 3 mm exposed pad and still numbered 17.
    let soic = dual(8, 0.65, 2.9);
    let mut soic_pads = lands(&soic, 2.9, 1.4, 0.4);
    for (x, y) in [(0.0, 0.0), (-1.12, -2.4), (1.12, -2.4), (-1.12, 2.4), (1.12, 2.4)] {
        soic_pads.push(hole("17", x, y, 0.5));
    }
    soic_pads.push(pad("17", 0.0, 0.0, 3.0, 3.0));
    let fit = match_pads(
        &footprint("HTSSOP_Lime_16_EP.kicad_mod", soic_pads),
        &BodyBox { dx: 4.4, dy: 5.0 },
        &soic,
        0.65,
    )
    .unwrap();
    assert_eq!(fit.ep_name(), Some("Pin 17".to_string()));
    assert_eq!(fit.pads.len(), 16);

    // LQFP-64. Vias numbered 65 sit outside the 4 mm exposed pad.
    let qfp = quad(16, 16, 0.5, 0.5, 5.0, 5.0);
    let mut qfp_pads = lands(&qfp, 5.0, 1.2, 0.3);
    for (x, y) in [(0.0, 0.0), (2.4, 0.0), (-2.4, 0.0), (0.0, 2.4), (0.0, -2.4)] {
        qfp_pads.push(hole("65", x, y, 0.5));
    }
    qfp_pads.push(pad("65", 0.0, 0.0, 4.0, 4.0));
    let fit = match_pads(
        &footprint("LQFP_Lime_64_EP.kicad_mod", qfp_pads),
        &BodyBox { dx: 10.0, dy: 10.0 },
        &qfp,
        0.5,
    )
    .unwrap();
    assert_eq!(fit.ep_name(), Some("Pin 65".to_string()));
    assert_eq!(fit.pads.len(), 64);
}

#[test]
fn exposed_pad_refusals_split_and_unnumbered() {
    let sites = quad(4, 4, 0.5, 0.5, 1.45, 1.45);
    let body = BodyBox { dx: 3.0, dy: 3.0 };
    let mut split = lands(&sites, 1.45, 0.8, 0.25);
    split.push(pad("17", -0.45, 0.0, 0.8, 1.6));
    split.push(pad("18", 0.45, 0.0, 0.8, 1.6));
    let why = match_pads(&footprint("QFN.kicad_mod", split), &body, &sites, 0.5).unwrap_err();
    assert_eq!(
        why,
        "QFN.kicad_mod has 2 pads under the body that are not pins (pads 17, 18): a split exposed pad. Lime builds one exposed pad per footprint."
    );
    let mut nameless = lands(&sites, 1.45, 0.8, 0.25);
    nameless.push(pad("", 0.0, 0.0, 1.68, 1.68));
    assert!(
        match_pads(&footprint("QFN.kicad_mod", nameless), &body, &sites, 0.5)
            .unwrap_err()
            .contains("exposed pad with no number")
    );
    // An exposed pad sharing a pin's number (some footprints number it as the ground pin) is still the exposed pad.
    let mut shared = lands(&sites, 1.45, 0.8, 0.25);
    shared.push(pad("4", 0.0, 0.0, 1.68, 1.68));
    let fit = match_pads(&footprint("QFN.kicad_mod", shared), &body, &sites, 0.5).unwrap();
    assert_eq!(fit.ep_name(), Some("Pin 4".to_string()));
}

#[test]
fn a_shift_of_03_mm_trips_m2() {
    let (sites, fp) = soic8();
    let body = BodyBox { dx: 3.9, dy: 4.9 };
    assert!(match_pads(&fp, &body, &sites, 1.27).is_ok());
    let moved = footprint("SOIC_Lime_8.kicad_mod", shifted(fp.pads.clone(), 0.3, 0.0));
    assert_eq!(
        match_pads(&moved, &body, &sites, 1.27).unwrap_err(),
        "The pads are centred at (0.30, 0.00) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre."
    );
    // Up in the model frame is down in the footprint (R8).
    let up = footprint("SOIC_Lime_8.kicad_mod", shifted(fp.pads.clone(), 0.0, 0.3));
    assert!(
        match_pads(&up, &body, &sites, 1.27)
            .unwrap_err()
            .starts_with("The pads are centred at (0.00, -0.30)")
    );
}

#[test]
fn an_asymmetric_dual_is_centred_on_its_sites() {
    // The family's east site sits 0.6 mm further out than the west. The pads sit on those sites. Averaging the
    // pads' own x (the old outward check) reports centred at (0.30, 0.00) and refuses a footprint that matches.
    let mut sites = dual(1, 1.0, 2.0);
    sites[1].at[0] = 2.6;
    let pads = vec![pad("1", -2.0, 0.0, 0.8, 0.6), pad("2", 2.6, 0.0, 0.8, 0.6)];
    assert!(
        match_pads(
            &footprint("asym.kicad_mod", pads),
            &BodyBox { dx: 3.0, dy: 3.5 },
            &sites,
            1.0
        )
        .is_ok()
    );
}

#[test]
fn a_centre_land_with_a_site_number_stays_a_signal_pad() {
    // grid(3, 3) pin 5 is the centre cell. Covering the body centre used to take it as the exposed pad, then
    // refuse "has no pad 5".
    let sites = grid(3, 3, 1.0, 1.0);
    assert_eq!(sites[4].at, [0.0, 0.0]);
    let pads = lands(&sites, 0.0, 0.6, 0.6);
    let fit = match_pads(
        &footprint("grid.kicad_mod", pads),
        &BodyBox { dx: 4.0, dy: 4.0 },
        &sites,
        0.0,
    )
    .unwrap();
    assert_eq!(fit.ep, None);
    assert_eq!(fit.pads.len(), 9);
    // A SOT-89 tab numbered "2", sitting on its own site over the centre, is that pin and not an exposed pad.
    let mut tab = dual(1, 1.0, 1.5);
    tab[1].at = [0.0, 0.0];
    let pads = vec![pad("1", -1.5, 0.0, 0.8, 0.6), pad("2", 0.0, 0.0, 2.0, 2.0)];
    let fit = match_pads(
        &footprint("SOT89.kicad_mod", pads),
        &BodyBox { dx: 3.0, dy: 3.5 },
        &tab,
        0.0,
    )
    .unwrap();
    assert_eq!(fit.ep, None);
    assert_eq!(fit.pads[1].number, "2");
}

#[test]
fn a_pad_turned_45_degrees_trips_m6() {
    let (sites, mut fp) = soic8();
    fp.pads[2].angle = 45.0;
    assert_eq!(
        match_pads(&fp, &BodyBox { dx: 3.9, dy: 4.9 }, &sites, 1.27).unwrap_err(),
        "SOIC_Lime_8.kicad_mod pad 3 is turned 45°; this family puts leads on pads turned by a quarter turn (0, 90, 180 or 270°)."
    );
    fp.pads[2].angle = 90.0;
    assert!(match_pads(&fp, &BodyBox { dx: 3.9, dy: 4.9 }, &sites, 1.27).is_ok());
}

#[test]
fn a_0635_pitch_against_065_trips_m7() {
    let pads = lands(&dual(4, 0.635, 2.9), 2.9, 1.4, 0.4);
    let sites = dual(4, 0.65, 2.9);
    assert_eq!(
        match_pads(
            &footprint("TSSOP.kicad_mod", pads),
            &BodyBox { dx: 4.4, dy: 3.0 },
            &sites,
            0.65
        )
        .unwrap_err(),
        "Pads 3 and 4 are 0.635 mm apart; the pitch is 0.65 mm."
    );
}

#[test]
fn sides_numbers_and_counts() {
    let (sites, fp) = soic8();
    let body = BodyBox { dx: 3.9, dy: 4.9 };
    // M4: a pad below a dual-row body.
    let mut below = fp.pads.clone();
    below[3] = pad("4", -0.635, -3.2, 0.6, 1.5);
    assert_eq!(
        match_pads(
            &footprint("SOIC_Lime_8.kicad_mod", below),
            &body,
            &sites,
            1.27
        )
        .unwrap_err(),
        "Pad 4 is below the body; a dual-row package has pads left and right only."
    );
    // A two-terminal chip with pad 1 on the right.
    let chip = dual(1, 0.0, 0.8);
    let swapped = vec![
        pad("1", 0.8, 0.0, 0.9, 0.95),
        pad("2", -0.8, 0.0, 0.9, 0.95),
    ];
    assert_eq!(
        match_pads(
            &footprint("R_Lime_0603.kicad_mod", swapped),
            &BodyBox { dx: 1.6, dy: 0.8 },
            &chip,
            0.0
        )
        .unwrap_err(),
        "Pad 1 is right of the body; pin 1 of this package is left of it. Check the footprint's numbering."
    );
    // M5: a duplicate, a stranger and a gap.
    let mut dup = fp.pads.clone();
    dup[1].number = "1".to_string();
    assert!(
        match_pads(&footprint("S.kicad_mod", dup), &body, &sites, 1.27)
            .unwrap_err()
            .contains("two pads numbered 1")
    );
    let mut stranger = fp.pads.clone();
    stranger[7].number = "9".to_string();
    assert_eq!(
        match_pads(&footprint("S.kicad_mod", stranger), &body, &sites, 1.27).unwrap_err(),
        "S.kicad_mod pad 9 is not a pin of this package (pins 1–8)."
    );
    let short = footprint("S.kicad_mod", fp.pads[..7].to_vec());
    assert_eq!(
        match_pads(&short, &body, &sites, 1.27).unwrap_err(),
        "S.kicad_mod has no pad 8; this package has 8 pins (1–8)."
    );
}

#[test]
fn sot23_5_with_pins_4_and_5_swapped_is_refused() {
    let sites = sot23_sites(5, 0.95, 1.1).unwrap();
    let mut pads = lands(&sites, 1.1, 1.0, 0.6);
    pads[3].number = "5".to_string();
    pads[4].number = "4".to_string();
    let why = match_pads(
        &footprint("SOT23_Lime_5.kicad_mod", pads),
        &BodyBox { dx: 1.6, dy: 2.9 },
        &sites,
        0.95,
    )
    .unwrap_err();
    assert_eq!(
        why,
        "Pad 4 is at y 0.95 (model frame); pin 4 of this package is at y -0.95. Check the footprint's numbering or the pitch."
    );
    // SOT-23-3: two pads on the left, one on the right, still centred.
    let three = sot23_sites(3, 0.95, 1.1).unwrap();
    assert!(
        match_pads(
            &footprint("SOT23.kicad_mod", lands(&three, 1.1, 1.0, 0.6)),
            &BodyBox { dx: 1.3, dy: 2.9 },
            &three,
            0.95
        )
        .is_ok()
    );
}

/// Lands centred 0.3 mm in from ±E/2, and the R4 sentence when that footprint is moved 0.05 mm.
fn inward_sot23(variant: u32, body: BodyBox) -> (Vec<Site>, Vec<Pad>, BodyBox) {
    let row = 1.1;
    let sites = sot23_sites(variant, 0.95, row).unwrap();
    let pads = lands(&sites, row - 0.3, 1.0, 0.6);
    (sites, pads, body)
}

#[test]
fn sot23_lands_inward_of_the_tips_stay_on_the_anchor() {
    // Real lands sit 0.3 mm in from the lead tips. SOT-23-5 is 3+2 and SOT-23-3 is 2+1, so the mean of
    // (pad − site) used to put the centre past PAD_TOL and refuse a footprint whose anchor is the body centre.
    let r4 = "The pads are centred at (0.05, 0.00) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre.";
    let cases = [
        (5u32, BodyBox { dx: 1.6, dy: 2.9 }),
        (3, BodyBox { dx: 1.3, dy: 2.9 }),
    ];
    for (variant, body) in cases {
        let (sites, pads, body) = inward_sot23(variant, body);
        let fit = match_pads(
            &footprint(&format!("SOT23_{variant}.kicad_mod"), pads.clone()),
            &body,
            &sites,
            0.95,
        )
        .unwrap_or_else(|why| panic!("SOT-23-{variant} should centre at (0, 0): {why}"));
        assert_eq!(fit.pads.len(), variant as usize);
        assert!(
            near(fit.sites[0].at[0], -0.8, 1e-12),
            "SOT-23-{variant} pin 1 stays on the inward land"
        );
        assert_eq!(
            match_pads(
                &footprint(
                    &format!("SOT23_{variant}.kicad_mod"),
                    shifted(pads.clone(), 0.05, 0.0),
                ),
                &body,
                &sites,
                0.95,
            )
            .unwrap_err(),
            r4,
            "SOT-23-{variant} moved 0.05 mm in x"
        );
        assert_eq!(
            match_pads(
                &footprint(&format!("SOT23_{variant}.kicad_mod"), shifted(pads, 0.0, 0.05)),
                &body,
                &sites,
                0.95,
            )
            .unwrap_err(),
            "The pads are centred at (0.00, -0.05) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre.",
            "SOT-23-{variant} moved 0.05 mm in y"
        );
    }
    // SOT-23-6 has three pins on each row, so an inward land still cancels, and a rigid 0.30 mm shift
    // of lands on the tips reports the same centre as a symmetric family does today.
    let six = sot23_sites(6, 0.95, 1.1).unwrap();
    let body = BodyBox { dx: 1.6, dy: 2.9 };
    assert!(
        match_pads(
            &footprint("SOT23_6.kicad_mod", lands(&six, 0.8, 1.0, 0.6)),
            &body,
            &six,
            0.95
        )
        .is_ok()
    );
    assert_eq!(
        match_pads(
            &footprint("SOT23_6.kicad_mod", shifted(lands(&six, 1.1, 1.0, 0.6), 0.3, 0.0)),
            &body,
            &six,
            0.95,
        )
        .unwrap_err(),
        "The pads are centred at (0.30, 0.00) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre."
    );
}

#[test]
fn an_uneven_sot23_row_centres_on_its_extreme_pads() {
    // Pin 2 is the middle of the three-pad row. Moving it toward the top pulls the mean of y off the anchor.
    // The row's centre is the midpoint of its extreme pads, so the refusal names that pad and is not R4.
    let sites = sot23_sites(5, 0.95, 1.1).unwrap();
    let mut pads = lands(&sites, 1.1, 1.0, 0.6);
    pads[1] = pad("2", pads[1].at[0], 0.4, 1.0, 0.6);
    let why = match_pads(
        &footprint("SOT23_Lime_5.kicad_mod", pads),
        &BodyBox { dx: 1.6, dy: 2.9 },
        &sites,
        0.0,
    )
    .unwrap_err();
    assert_eq!(
        why,
        "Pad 2 is at y 0.40 (model frame); pin 2 of this package is at y 0.00. Check the footprint's numbering or the pitch."
    );
    // SOT-23-3: both pads of the long row sit 0.04 mm high and the single pad does not. The centre is halfway
    // between the two rows (0.02), not the pad-weighted mean (0.03).
    let three = sot23_sites(3, 0.95, 1.1).unwrap();
    let mut pads = lands(&three, 1.1, 1.0, 0.6);
    pads[0] = pad("1", pads[0].at[0], pads[0].at[1] + 0.04, 1.0, 0.6);
    pads[1] = pad("2", pads[1].at[0], pads[1].at[1] + 0.04, 1.0, 0.6);
    assert_eq!(
        match_pads(
            &footprint("SOT23.kicad_mod", pads),
            &BodyBox { dx: 1.3, dy: 2.9 },
            &three,
            0.0,
        )
        .unwrap_err(),
        "The pads are centred at (0.00, -0.02) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre."
    );
}

#[test]
fn an_e_05_mm_too_small_trips_m8_with_the_pad_named() {
    let sites = dual(4, 1.27, 3.1);
    let pads = lands(&sites, 3.1, 0.6, 0.6);
    let fp = footprint("SOIC.kicad_mod", pads);
    let body = BodyBox { dx: 3.9, dy: 4.9 };
    let fit = match_pads(&fp, &body, &sites, 1.27).unwrap();
    let lead = Lead::GullWing(GullWing::new());
    let feet = check_feet(&fit, &lead, &body, [6.0, 0.0]).unwrap();
    assert_eq!(feet.len(), 8);
    assert!(near(feet[7].1[0], 3.0, 1e-12));
    assert_eq!(
        check_feet(&fit, &lead, &body, [5.0, 0.0]).unwrap_err(),
        "Pin 1's foot (x -2.50 … -1.96) misses pad 1 (x -3.40 … -2.80 in the model frame); check E or L against the footprint."
    );
}

#[test]
fn no_lead_and_end_cap_feet_land_on_their_pads() {
    let (sites, fp) = qfn16();
    let body = BodyBox { dx: 3.0, dy: 3.0 };
    let fit = match_pads(&fp, &body, &sites, 0.5).unwrap();
    let feet = check_feet(&fit, &Lead::NoLead(NoLeadPad::new()), &body, [3.0, 3.0]).unwrap();
    // Pin 1 on the left: x from −1.5 to −1.1, y round the pad's 0.75.
    assert!(near(feet[0].0[0], -1.5, 1e-12) && near(feet[0].1[0], -1.1, 1e-12));
    assert!(near(feet[0].0[1], 0.625, 1e-12));
    let chip = dual(1, 0.0, 0.8);
    let fit = match_pads(
        &footprint("R.kicad_mod", lands(&chip, 0.8, 0.9, 0.95)),
        &BodyBox { dx: 1.6, dy: 0.8 },
        &chip,
        0.0,
    )
    .unwrap();
    let cap = Lead::EndCap(EndCap {
        band: 0.3,
        w: 0.8,
        t: 0.45,
        role: Role::LeadTin,
    });
    let feet = check_feet(&fit, &cap, &BodyBox { dx: 1.6, dy: 0.8 }, [1.6, 0.8]).unwrap();
    assert_eq!(feet[1], ([0.5, -0.4], [0.8, 0.4]));
}

/// The no-family test part (Epson FA-128): typed pads under the body, matched to the renumbered grid; the terminals
/// sit 0.1 mm inboard of the land centres, from the datasheet, and still overlap the lands.
#[test]
fn the_crystal_matches_with_no_exposed_pad_and_its_terminals_overlap_the_lands() {
    let lands_at = renumber(grid(2, 2, 1.45, 1.15), &["4", "3", "1", "2"]);
    let pads = lands(&lands_at, 0.0, 0.95, 0.85);
    let fp = footprint("", pads);
    let body = BodyBox { dx: 2.0, dy: 1.6 };
    let fit = match_pads(&fp, &body, &lands_at, 0.0).unwrap();
    assert_eq!(fit.ep, None);
    assert!(fit.sites.iter().all(|s| s.side == Side::Under));
    // The grid's own numbering (pin 1 top left) is refused against these pads.
    let default = grid(2, 2, 1.45, 1.15);
    assert!(
        match_pads(&fp, &body, &default, 0.0)
            .unwrap_err()
            .starts_with("Pad 1 is at y")
    );
    // Terminals: 0.6 × 0.5, outer face 0.075 in from the body edge, at the datasheet's (±0.625, ±0.475).
    let term = Lead::NoLead(NoLeadPad {
        b: 0.5,
        l: 0.6,
        h: 0.1,
        pullback: 0.075,
        overhang: 0.0,
        role: Role::LeadTin,
    });
    let foot = foot_of(&term, 1.0, 0.0);
    assert!(near(foot.out, 0.625, 1e-12));
    let terms = renumber(grid(2, 2, 1.25, 0.95), &["4", "3", "1", "2"]);
    for (t, p) in terms.iter().zip(fp.pads.iter()) {
        assert_eq!(t.number, p.number);
        let side = if t.at[0] < 0.0 { Side::W } else { Side::E };
        let b = foot_box(&foot, side, t.at[1]);
        assert!(near(0.5 * (b.0[0] + b.1[0]), t.at[0], 1e-12));
        assert_eq!(foot_on_pad(&t.number, b, p), Ok(()));
    }
    assert!(
        check_feet(&fit, &term, &body, [2.0, 1.6])
            .unwrap_err()
            .contains("sits under the body")
    );
    // Typed pads have no file name, so sentences say so.
    let mut turned = fp.clone();
    turned.pads[0].angle = 30.0;
    assert!(
        match_pads(&turned, &body, &lands_at, 0.0)
            .unwrap_err()
            .starts_with("The typed pads pad 4 is turned 30°")
    );
}

#[test]
fn a_terminal_pocket_follows_the_pad_not_the_raw_site() {
    let body = BodyBox { dx: 3.0, dy: 3.0 };
    let sites = quad(4, 4, 0.5, 0.5, 1.425, 1.425);
    let mut pads = Vec::new();
    for s in sites.iter() {
        let y = if s.number == "1" {
            s.at[1] + 0.005
        } else {
            s.at[1]
        };
        pads.push(pad(&s.number, s.at[0], y, 0.25, 0.25));
    }
    let fp = footprint("Q.kicad_mod", pads);
    let lead = Lead::NoLead(NoLeadPad::new());
    let pockets = terminal_pockets(&fp, &sites, 0.5, &lead, &body, 0.02, None).unwrap();
    let pin1 = &pockets[0];
    let mid = 0.5 * (pin1.lo[1] + pin1.hi[1]);
    assert!(near(mid, 0.755, 1e-9), "{pin1:?}");
}

// ---- block plans: refusals, boxes and facings

#[test]
fn a_chip_body_and_its_caps_fill_l_w_t() {
    let p = ChipBody {
        l: 1.6,
        w: 0.8,
        t: 0.45,
        band: 0.3,
        inset: 0.025,
        top_coat: 0.02,
        role: Role::AluminaWhite,
    };
    let (body, coat) = plan_chip_body(&p).unwrap();
    match &body.solid {
        Solid::Cuboid(c) => {
            assert!(
                near3(c.lo, [-0.5, -0.375, 0.025]) && near3(c.hi, [0.5, 0.375, 0.405]),
                "{c:?}"
            );
            // The KiCad check's seating tolerance is 0.01 mm: a body on z 0 is read as a lead.
            assert!(
                c.lo[2] > 0.01,
                "the body stands above the seating plane: {c:?}"
            );
        }
        _ => panic!("the body is a box"),
    }
    assert!(near(body.datums[2].at[2], 0.425, 1e-12));
    let coat = coat.unwrap();
    assert_eq!(coat.name, "Overcoat");
    assert_eq!(coat.role, Role::OvercoatBlack);
    match coat.solid {
        Solid::Cuboid(c) => assert!(near(c.hi[2], 0.425, 1e-12) && near(c.lo[2], 0.405, 1e-12)),
        _ => panic!("the overcoat is a box"),
    }
    let cap = plan_end_cap(
        &EndCap {
            band: 0.3,
            w: 0.8,
            t: 0.45,
            role: Role::LeadTin,
        },
        "Pin 2",
    )
    .unwrap();
    let inner = cap.datums.iter().find(|d| d.name == "inner").unwrap();
    let shape = match &cap.solid {
        Solid::Cuboid(c) => c.clone(),
        _ => panic!("a cap is a box"),
    };
    for (end, x0, x1) in [("end_e", 0.5, 0.8), ("end_w", -0.8, -0.5)].iter() {
        let target = body.datums.iter().find(|d| d.name == *end).unwrap();
        let (at, turn) = mount(inner, target);
        let placed = shape.placed(at, turn);
        assert!(
            near(placed.lo[0], *x0, 1e-12) && near(placed.hi[0], *x1, 1e-12),
            "{end} {placed:?}"
        );
        assert!(near(placed.size()[1], 0.8, 1e-12) && near(placed.hi[2], 0.45, 1e-12));
    }
    assert!(
        plan_chip_body(&ChipBody {
            inset: 0.2,
            ..p.clone()
        })
        .unwrap_err()
        .starts_with("The inset (0.2 mm) leaves almost no body")
    );
    assert!(
        plan_chip_body(&ChipBody {
            top_coat: 0.5,
            ..p.clone()
        })
        .unwrap_err()
        .starts_with("The top coat")
    );
    assert!(
        plan_chip_body(&ChipBody {
            band: 0.8,
            ..p.clone()
        })
        .is_err()
    );
    assert_eq!(
        plan_chip_body(&ChipBody { top_coat: 0.0, ..p }).unwrap().1,
        None
    );
}

#[test]
fn a_moulded_body_stands_on_its_standoff_and_names_its_edges() {
    let p = MouldedBody {
        d: 4.9,
        e1: 3.9,
        a1: 0.175,
        a2: 1.25,
        a: 0.0,
        pockets: Vec::new(),
        role: Role::EpoxyBlack,
    };
    let b = plan_moulded_body(&p).unwrap();
    assert_eq!(
        b.solid,
        Solid::Cuboid(Cuboid::new([-1.95, -2.45, 0.175], [1.95, 2.45, 1.425]))
    );
    let d = |n: &str| b.datums.iter().find(|x| x.name == n).unwrap().clone();
    assert_eq!((d("edge_w").at, d("edge_w").q), ([-1.95, 0.0, 0.175], 2));
    assert_eq!((d("edge_e").q, d("edge_s").q, d("edge_n").q), (0, 3, 1));
    assert_eq!(d("pin1_corner").at, [-1.95, 2.45, 1.425]);
    assert!(
        plan_moulded_body(&MouldedBody {
            a: 1.75,
            ..p.clone()
        })
        .is_err()
    );
    let out = MouldedBody {
        pockets: vec![Cuboid::new([1.8, 0.0, 0.0], [2.1, 0.3, 0.2])],
        ..p.clone()
    };
    assert!(
        plan_moulded_body(&out)
            .unwrap_err()
            .starts_with("Pocket 1 (x 1.80 … 2.10")
    );
}

#[test]
fn no_lead_terminals_point_out_on_every_side_and_hand_back_their_pockets() {
    let p = NoLeadPad::new();
    let t = plan_no_lead_pad(&p, "Pin 1", 0.02, 1.5).unwrap();
    assert_eq!(
        t.pocket,
        Some(Cuboid::new([-0.4, -0.125, 0.0], [0.0, 0.125, 0.22]))
    );
    let outer = t.datums[0].clone();
    let foot = t.datums[1].clone();
    let sites = quad(4, 4, 0.5, 0.5, 1.45, 1.45);
    for s in sites.iter() {
        let (at, turn) = mount(&outer, &lead_target(s, 1.5, 0.0));
        let landed = place(foot.at, at, turn);
        let want = foot_box(
            &foot_of(&Lead::NoLead(p.clone()), 1.5, 0.0),
            s.side,
            if s.side == Side::W || s.side == Side::E {
                s.at[1]
            } else {
                s.at[0]
            },
        );
        assert!(
            near(landed[0], 0.5 * (want.0[0] + want.1[0]), 1e-12)
                && near(landed[1], 0.5 * (want.0[1] + want.1[1]), 1e-12),
            "{s:?}"
        );
        // The pocket, placed, stays inside the body box.
        let pk = t.pocket.as_ref().unwrap().placed(at, turn);
        assert!(
            Cuboid::new([-1.5, -1.5, 0.0], [1.5, 1.5, 0.9]).holds(&pk, 1e-12),
            "{pk:?}"
        );
    }
    let sot583 = plan_no_lead_pad(
        &NoLeadPad {
            overhang: 0.2,
            ..p.clone()
        },
        "Pin 1",
        0.02,
        0.6,
    )
    .unwrap();
    assert_eq!(
        sot583.solid,
        Solid::Cuboid(Cuboid::new([-0.4, -0.125, 0.0], [0.2, 0.125, 0.22]))
    );
    assert!(
        plan_no_lead_pad(
            &NoLeadPad {
                pullback: 0.1,
                overhang: 0.1,
                ..p.clone()
            },
            "Pin 1",
            0.02,
            1.5
        )
        .unwrap_err()
        .contains("both pull back")
    );
    assert!(
        plan_no_lead_pad(&p, "Pin 1", 0.3, 1.5)
            .unwrap_err()
            .contains("does not reach the body")
    );
    assert!(
        plan_no_lead_pad(&p, "Pin 1", 0.02, 0.4)
            .unwrap_err()
            .contains("centre line")
    );
}

#[test]
fn a_gull_wing_profile_is_closed_counter_clockwise_and_lands_its_foot_on_all_four_sides() {
    let g = GullWing {
        b: 0.22,
        c: 0.127,
        l: 0.6,
        r: 0.08,
        r1: 0.08,
        ..GullWing::new()
    };
    let fit = check_gull_wing(&g, 12.0, 10.0, 0.1, 1.4, 0.5).unwrap();
    let plan = plan_gull_wing(&g, &fit, 12.0, 10.0, "Pin 1");
    let (pts, width) = match &plan.solid {
        Solid::Profile(p, w) => (p.clone(), *w),
        _ => panic!("a gull wing is a profile"),
    };
    assert_eq!(pts.len(), 8);
    assert_eq!(width, 0.22);
    let mut area = 0.0;
    for i in 0..pts.len() {
        let (a, b) = (pts[i], pts[(i + 1) % pts.len()]);
        area += a[0] * b[1] - b[0] * a[1];
        assert!(
            a[0] >= 0.0
                && a[0] <= 1.0 + 1e-12
                && a[1] >= 0.0
                && a[1] <= fit.z_exit + 0.0635 + 1e-12
        );
    }
    assert!(area > 0.0);
    let exit = plan
        .datums
        .iter()
        .find(|d| d.name == "body_exit")
        .unwrap()
        .clone();
    let foot = plan
        .datums
        .iter()
        .find(|d| d.name == "foot")
        .unwrap()
        .clone();
    for s in quad(16, 16, 0.5, 0.5, 5.0, 5.0).iter().step_by(4) {
        let (at, turn) = mount(&exit, &lead_target(s, 5.0, fit.z_exit));
        let landed = place(foot.at, at, turn);
        let out = 6.0 - 0.5 * fit.foot_flat;
        let want = match s.side {
            Side::W => [-out, s.at[1]],
            Side::E => [out, s.at[1]],
            Side::S => [s.at[0], -out],
            _ => [s.at[0], out],
        };
        assert!(
            near(landed[0], want[0], 1e-12) && near(landed[1], want[1], 1e-12) && landed[2] == 0.0,
            "{s:?} {landed:?}"
        );
    }
}

#[test]
fn the_exposed_pad_slab_and_the_pin_1_dot() {
    let ep = ExposedPad {
        d2: 5.1,
        e2: 5.1,
        h: 0.22,
        at: [0.0, 0.0],
        number: "57".to_string(),
        role: Role::LeadTin,
    };
    let slab = plan_exposed_pad(&ep).unwrap();
    assert_eq!(slab.name, "Pin 57");
    assert_eq!(
        slab.pocket,
        Some(Cuboid::new([-2.55, -2.55, 0.0], [2.55, 2.55, 0.22]))
    );
    assert!(
        plan_exposed_pad(&ExposedPad {
            number: String::new(),
            ..ep.clone()
        })
        .is_err()
    );
    assert!(plan_exposed_pad(&ExposedPad { h: 0.0, ..ep }).is_err());
    // Default dot on a 3 × 3 body: 0.75 mm, 0.75 in from the top-left corner. The disc's top is the body's top:
    // its seat is 0.01 mm under that face, and the pocket the body cuts is that square.
    let (dot, target) = plan_pin1_mark(&Pin1Mark::new(), 3.0, 3.0, 0.9)
        .unwrap()
        .unwrap();
    assert_eq!(dot.name, "Pin 1 mark");
    assert_eq!(dot.solid, Solid::Disc(0.375, 0.01));
    assert_eq!(target.at, [-0.75, 0.75, 0.9 - 0.01]);
    assert_eq!(
        dot.pocket,
        Some(Cuboid::new([-0.375, -0.375, 0.0], [0.375, 0.375, 0.01]))
    );
    let seated = pin1_pocket(&Pin1Mark::new(), 3.0, 3.0, 0.9)
        .unwrap()
        .unwrap();
    assert!(
        near(seated.lo[2], 0.9 - 0.01, 1e-12) && seated.hi[2] > 0.9,
        "{seated:?}"
    );
    assert!(
        near(seated.hi[2] - 0.9, PIN1_CUT_PAST_MM, 1e-12),
        "{seated:?}"
    );
    assert!(
        near(seated.lo[0], -1.125, 1e-12)
            && near(seated.hi[0], -0.375, 1e-12)
            && near(seated.lo[1], 0.375, 1e-12)
            && near(seated.hi[1], 1.125, 1e-12),
        "{seated:?}"
    );
    let with_dot = plan_moulded_body(&MouldedBody {
        d: 3.0,
        e1: 3.0,
        a1: 0.0,
        a2: 0.9,
        a: 0.9,
        pockets: vec![seated.clone()],
        role: Role::EpoxyBlack,
    })
    .unwrap();
    assert_eq!(with_dot.cuts.len(), 1);
    assert_eq!(
        plan_pin1_mark(
            &Pin1Mark {
                inset: 0.1,
                dia: 0.4,
                ..Pin1Mark::new()
            },
            3.0,
            3.0,
            0.9
        )
        .unwrap_err(),
        "The pin-1 dot (0.4 mm) hangs off the body's top edge when its centre is 0.1 mm in."
    );
    assert_eq!(
        plan_pin1_mark(
            &Pin1Mark {
                dia: 0.8,
                ..Pin1Mark::new()
            },
            1.0,
            1.6,
            0.5
        )
        .unwrap_err(),
        "The pin-1 dot (0.8 mm) does not fit in the top-left quadrant of a 1 mm body."
    );
    assert_eq!(
        plan_pin1_mark(
            &Pin1Mark {
                kind: MarkKind::Off,
                ..Pin1Mark::new()
            },
            1.0,
            1.6,
            0.5
        ),
        Ok(None)
    );
    assert_eq!(MarkKind::from_word("none"), Some(MarkKind::Off));
}

#[test]
fn a_lead_is_an_enum_with_data() {
    let a = Lead::NoLead(NoLeadPad::new());
    let b = a.clone();
    assert_eq!(a, b);
    assert_ne!(a, Lead::GullWing(GullWing::new()));
}
