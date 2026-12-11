/**
 * --- KiCad families that ship with the app (docs/plan-kicad-parts.md, phase 1). Each plugin is one recipe over
 * `lime_recipe::kicad`, built on the footprint the run names. The recipe text is the copy the window, the MCP server
 * and the tests share.
 *
 * `kicad-chip-rc` is a two-terminal chip, EIA 0201 to 2512. `kicad-qfn-dfn` is a no-lead package: QFN (quad), DFN
 * (dual), and the same geometry under the names TQFN, WSON and SOT-583. An exposed pad is optional. The body is
 * built first, its terminal pockets cut in one batch, and the leads, the exposed pad and the pin-1 mark are attached
 * to it.
 *
 * `source-sha256` is the body's hash (`mcp/kicad-parts.test.ts` checks it, the declared parameters, and the size
 * table against a describe run under lust and rustc). Change the body and its hash, and raise the version: a
 * project keeps the code its parts were made with.
 *
 * Defaults are the cited drawings in CHIP_RC_SPECS and QFN_SPECS. A `.source()` value is a printed nominal, or the
 * middle of a printed min–max when the drawing gives no nominal. A modelling choice is `.estimated()`, including
 * when it sits inside a cited range. A named size uses the table and ignores the editable numbers; those numbers
 * are the default size (the 0603 capacitor, and QFN-16).
 */
import KICAD_RECORD from "./kicad-parts.json" with { type: "json" };

export const CHIP_RC = "kicad-chip-rc";
export const QFN_DFN = "kicad-qfn-dfn";

/** The recipe API the family needs: `s.footprint` is 1.27 and the KiCad block builders are 1.28. */
export const KICAD_API = "1.28";

/** Body inset and resistor top coat: modelling choices, not a drawing. */
export const CHIP_INSET = 0.025;
export const CHIP_TOP_COAT = 0.02;

export type ChipKind = "resistor" | "capacitor" | "inductor";

/**
 * One cited or estimated size. `flag` is `cited` when every number is a printed nominal or a midpoint, `mixed` when
 * at least one number is a modelling choice, and `estimated` when the row is not taken from a drawing of that kind.
 */
export interface ChipSpec {
  size: string;
  kind: ChipKind;
  l: number;
  w: number;
  t: number;
  band: number;
  flag: "cited" | "mixed" | "estimated";
  note: string;
}

/**
 * The Chip R/C table. Numbers are the drawings named in `note`, or the spec's value where the coordinator's review
 * (2026-12-11) kept it: EIA L×W citing Vishay CRCW where Yageo differs, resistor T and bands kept, MLCC 1210/1812 at
 * the thickest Murata class, inductors and the 1812 resistor estimated.
 */
export const CHIP_RC_SPECS: readonly ChipSpec[] = [
  { size: "0201", kind: "resistor", l: 0.6, w: 0.3, t: 0.23, band: 0.15, flag: "cited", note: "Yageo RC_L V.14 p.4; band is printed I2 0.15±0.05 (I1 is 0.10)" },
  { size: "0402", kind: "resistor", l: 1, w: 0.5, t: 0.35, band: 0.25, flag: "cited", note: "Yageo RC_L V.14 p.4; band is printed I2 0.25±0.10 (I1 is 0.20)" },
  { size: "0603", kind: "resistor", l: 1.6, w: 0.8, t: 0.45, band: 0.3, flag: "cited", note: "L W T Yageo RC_L V.14 p.4; band Vishay CRCW e3 doc 20035 p.11 T1/T2 0.3±0.20 (Yageo prints 0.25)" },
  { size: "0805", kind: "resistor", l: 2, w: 1.25, t: 0.5, band: 0.4, flag: "mixed", note: "L W T Yageo RC_L V.14 p.4; band estimated, inside Yageo 0.35±0.20 and not the printed 0.35" },
  { size: "1206", kind: "resistor", l: 3.2, w: 1.6, t: 0.55, band: 0.5, flag: "mixed", note: "L W Vishay CRCW e3 doc 20035 p.11 (EIA; Yageo prints L 3.10); T Yageo RC_L V.14 p.4; band estimated (Yageo prints 0.45)" },
  { size: "1210", kind: "resistor", l: 3.2, w: 2.5, t: 0.55, band: 0.5, flag: "cited", note: "L W Vishay CRCW e3 doc 20035 p.11 (EIA; Yageo prints 3.10×2.60); T Yageo RC_L V.14 p.4; band printed I2 0.50" },
  { size: "1812", kind: "resistor", l: 4.5, w: 3.2, t: 0.55, band: 0.5, flag: "estimated", note: "estimated: no public 1812 resistor drawing; L W from the 1812 capacitor, T and band from 1210" },
  { size: "2010", kind: "resistor", l: 5, w: 2.5, t: 0.55, band: 0.6, flag: "cited", note: "Yageo RC_L V.14 p.4; band is printed I1 0.60±0.20 (I2 is 0.55)" },
  { size: "2512", kind: "resistor", l: 6.3, w: 3.2, t: 0.55, band: 0.6, flag: "mixed", note: "L Vishay CRCW e3 doc 20035 p.11 6.3±0.20; W estimated EIA 3.20, inside Vishay's printed 3.15±0.15; T and band Yageo RC_L V.14 p.4" },
  { size: "0201", kind: "capacitor", l: 0.6, w: 0.3, t: 0.3, band: 0.15, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T Yageo CC mid-voltage V.25 p.3; band mid of 0.10–0.20" },
  { size: "0402", kind: "capacitor", l: 1, w: 0.5, t: 0.5, band: 0.25, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T Yageo CC mid-voltage V.25 p.3; band mid of 0.15–0.35" },
  { size: "0603", kind: "capacitor", l: 1.6, w: 0.8, t: 0.8, band: 0.4, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T Yageo CC mid-voltage V.25 p.3; band mid of 0.20–0.60" },
  { size: "0805", kind: "capacitor", l: 2, w: 1.25, t: 1.25, band: 0.5, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T 1.25±0.20 thickest class, Yageo CC mid-voltage V.25 p.3; band mid of 0.25–0.75" },
  { size: "1206", kind: "capacitor", l: 3.2, w: 1.6, t: 1.6, band: 0.5, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T 1.60±0.20 thickest class, Yageo CC mid-voltage V.25 p.3; band mid of 0.25–0.75" },
  { size: "1210", kind: "capacitor", l: 3.2, w: 2.5, t: 2.5, band: 0.5, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T 2.50±0.20 Murata catalogue C02E GRM32E (mirror 100y.com.tw p.7); band mid of 0.25–0.75" },
  { size: "1812", kind: "capacitor", l: 4.5, w: 3.2, t: 2, band: 0.5, flag: "cited", note: "L W Yageo CC NP0 V.18 p.3; T 2.00±0.20 Murata catalogue C02E GRM43D (mirror 100y.com.tw p.7); band mid of 0.25–0.75" },
  { size: "0201", kind: "inductor", l: 0.6, w: 0.3, t: 0.23, band: 0.15, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "0402", kind: "inductor", l: 1, w: 0.5, t: 0.35, band: 0.25, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "0603", kind: "inductor", l: 1.6, w: 0.8, t: 0.45, band: 0.4, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "0805", kind: "inductor", l: 2, w: 1.25, t: 0.5, band: 0.5, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "1206", kind: "inductor", l: 3.2, w: 1.6, t: 0.55, band: 0.5, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "1210", kind: "inductor", l: 3.2, w: 2.5, t: 0.55, band: 0.5, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "1812", kind: "inductor", l: 4.5, w: 3.2, t: 0.55, band: 0.5, flag: "estimated", note: "estimated: no inductor drawing; L W and band from the capacitor, T from the resistor" },
  { size: "2010", kind: "inductor", l: 5, w: 2.5, t: 0.55, band: 0.6, flag: "estimated", note: "estimated: no inductor drawing and no MLCC at 2010; L W T and band from the resistor" },
  { size: "2512", kind: "inductor", l: 6.3, w: 3.2, t: 0.55, band: 0.6, flag: "estimated", note: "estimated: no inductor drawing and no MLCC at 2512; L W T and band from the resistor" },
];

/** Capacitor sizes the family refuses: neither Yageo CC nor Murata GRM lists an MLCC there. */
export const CHIP_RC_REFUSED: readonly { size: string; kind: ChipKind }[] = [
  { size: "2010", kind: "capacitor" },
  { size: "2512", kind: "capacitor" },
];

const CHIP_COMMENT = CHIP_RC_SPECS.map((row) => `// chip ${row.size} ${row.kind} ${row.l} ${row.w} ${row.t} ${row.band} ${row.flag} ${row.note}`).join("\n");

/** Rust string literal. The notes are plain text; quotes and backslashes are escaped. */
const rustQuote = (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
/** The same rows, as the recipe's lookup: a named size reports this flag and note. */
const CHIP_SOURCE = CHIP_RC_SPECS.map((row) => `    if size == "${row.size}" && kind == "${row.kind}" {\n        return Some((${rustQuote(row.flag)}, ${rustQuote(row.note)}));\n    }`).join("\n");

const CHIP_BODY = String.raw`//! kicad: smd
use lime_recipe::kicad::{self, BodyBox, ChipBody, EndCap, Lead, Package, Role};
use lime_recipe::{Json, Session};

// Size table (mm). Each line is one CHIP_RC_SPECS row: a cited value is a printed nominal or the middle of a
// printed range; estimated is a modelling choice. 2010 and 2512 capacitors are refused below, not listed.
${CHIP_COMMENT}
// chip inset ${CHIP_INSET} estimated cosmetic: the body steps in from the caps; no drawing states it
// chip top_coat ${CHIP_TOP_COAT} estimated resistor overcoat: Yageo describes a coat and gives no thickness
// chip 2010 capacitor refused no MLCC thickness
// chip 2512 capacitor refused no MLCC thickness

/// L, W, resistor T, capacitor T, resistor band, capacitor band. An inductor takes the resistor thickness and the
/// capacitor band, or the resistor band where no MLCC exists. None for an unknown code or a capacitor with no thickness.
fn chip_dims(size: &str, kind: &str) -> Option<(f64, f64, f64, f64)> {
    let (l, w, tr, tc, br, bc) = if size == "0201" {
        (0.60, 0.30, 0.23, 0.30, 0.15, 0.15)
    } else if size == "0402" {
        (1.00, 0.50, 0.35, 0.50, 0.25, 0.25)
    } else if size == "0603" {
        (1.60, 0.80, 0.45, 0.80, 0.30, 0.40)
    } else if size == "0805" {
        (2.00, 1.25, 0.50, 1.25, 0.40, 0.50)
    } else if size == "1206" {
        (3.20, 1.60, 0.55, 1.60, 0.50, 0.50)
    } else if size == "1210" {
        (3.20, 2.50, 0.55, 2.50, 0.50, 0.50)
    } else if size == "1812" {
        (4.50, 3.20, 0.55, 2.00, 0.50, 0.50)
    } else if size == "2010" {
        (5.00, 2.50, 0.55, 0.00, 0.60, 0.00)
    } else if size == "2512" {
        (6.30, 3.20, 0.55, 0.00, 0.60, 0.00)
    } else {
        return None;
    };
    if kind == "capacitor" {
        if tc <= 0.0 {
            return None;
        }
        return Some((l, w, tc, bc));
    }
    if kind == "resistor" {
        return Some((l, w, tr, br));
    }
    if kind == "inductor" {
        let band = if bc > 0.0 { bc } else { br };
        return Some((l, w, tr, band));
    }
    None
}

/// The row's provenance: cited, mixed or estimated, and the note that says why. None when this size and kind is not a row.
fn chip_source(size: &str, kind: &str) -> Option<(&'static str, &'static str)> {
${CHIP_SOURCE}
    None
}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the left terminal.").get();
    let kind = s.choice("kind", &["resistor", "capacitor", "inductor"], "capacitor").label("Kind").help("Resistor: white alumina and a black top coat. Capacitor: tan ceramic. Inductor: grey ferrite.").get();
    let size = s.choice("size", &["0201", "0402", "0603", "0805", "1206", "1210", "1812", "2010", "2512", "custom"], "0603").label("Size (EIA)").help("EIA inch code. custom reads L, W, T and the terminal band. 2010 and 2512 have no standard MLCC thickness.").get();
    let l_in = s.number("L", 1.6).range(0.3, 7.0).step(0.01).unit("mm").label("Length L").help("Ignored unless size is custom. The default is the 0603 capacitor nominal.").source("nominal, Yageo CC NP0 V.18 p.3 (Table 1)").tolerance(-0.10, 0.10).get();
    let w_in = s.number("W", 0.8).range(0.15, 6.5).step(0.01).unit("mm").label("Width W").help("Ignored unless size is custom. The default is the 0603 capacitor nominal.").source("nominal, Yageo CC NP0 V.18 p.3 (Table 1)").tolerance(-0.10, 0.10).get();
    let t_in = s.number("T", 0.8).range(0.1, 3.0).step(0.01).unit("mm").label("Thickness T").help("Ignored unless size is custom. Thickness depends on the value. Named sizes use a cited typical; 1210 and 1812 capacitors use the thickest class (2.50 mm and 2.00 mm, Murata catalogue C02E). size custom with the datasheet's T models one exact part.").source("nominal, Yageo CC mid-voltage V.25 p.3 (Table 1)").tolerance(-0.10, 0.10).get();
    let band_in = s.number("band", 0.4).range(0.05, 1.5).step(0.01).unit("mm").label("Terminal band").help("Ignored unless size is custom. The default is the middle of the 0603 capacitor's printed terminal range.").source("mid of 0.20–0.60, Yageo CC NP0 V.18 p.3 (Table 1)").tolerance(-0.20, 0.20).get();
    let inset = s.number("inset", 0.025).range(0.0, 0.1).step(0.005).unit("mm").label("Body inset").help("The body steps in from the caps on each side, the top and the bottom, so the caps are what touch the board. A modelling choice: no drawing states it.").estimated().get();
    let top_coat = s.number("top_coat", 0.02).range(0.0, 0.1).step(0.005).unit("mm").label("Top coat").help("Resistor overcoat. Capacitors and inductors use 0. A modelling choice: Yageo describes a coat and gives no thickness.").estimated().get();

    let mut l = l_in;
    let mut w = w_in;
    let mut t = t_in;
    let mut band = band_in;
    // A named size's numbers are the table's, so the run says whether that row is cited. Custom keeps "custom":
    // the L, W, T and band params already carry their own source.
    let mut dims_flag = "custom";
    let mut dims_note = "custom";
    if size != "custom" {
        match chip_dims(&size, &kind) {
            Some((dl, dw, dt, db)) => {
                l = dl;
                w = dw;
                t = dt;
                band = db;
            }
            None => {
                if kind == "capacitor" {
                    s.refuse(&format!("No standard MLCC thickness for {}; use size custom with T from the datasheet.", size));
                }
                s.refuse(&format!("No chip size {}.", size));
            }
        }
        match chip_source(&size, &kind) {
            Some((flag, note)) => {
                dims_flag = flag;
                dims_note = note;
            }
            None => s.refuse(&format!("No source for a {} {}.", size, kind)),
        }
    }
    if let Err(why) = kicad::check_chip(l, w, t, band) {
        s.refuse(&why);
    }
    let role = if kind == "resistor" {
        Role::AluminaWhite
    } else if kind == "inductor" {
        Role::FerriteGrey
    } else {
        Role::MlccTan
    };
    let coat_mm = if kind == "resistor" { top_coat } else { 0.0 };

    // Declarations end here. Describe mode stops at the first call.
    s.mesh_at_end();
    let fp = s.footprint().unwrap();
    let (body, coat) = kicad::chip_body(&mut s, &ChipBody {
        l, w, t, band, inset, top_coat: coat_mm, role,
    }).unwrap();
    let cap = EndCap { band, w, t, role: Role::LeadTin };
    let sites = kicad::dual(1, 0.0, l / 2.0);
    let package = Package {
        body: BodyBox { dx: l, dy: w },
        span: [l, w],
        a1: 0.0,
        a2: 0.0,
        pitch: 0.0,
    };
    let leads = kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &Lead::EndCap(cap), None).unwrap();
    let mut parts = 1.0 + leads.len() as f64;
    if coat.is_some() {
        parts += 1.0;
    }
    s.done_with(&body.part, Json::obj().set("family", "chip_rc").set("kind", kind.as_str()).set("size", size.as_str()).set("pins", 2.0).set("parts", parts).set("L", l).set("W", w).set("T", t).set("band", band).set("inset", inset).set("topCoat", coat_mm).set("dims", dims_flag).set("source", dims_note));
}
`;

export type QfnPattern = "quad" | "dual";

/**
 * One cited or estimated no-lead outline. `flag` is `cited` when every number is a printed nominal or a midpoint,
 * and `mixed` when at least one number is a modelling choice. D is the body along Y and E along X. D2 and E2 are 0
 * when the outline has no exposed pad.
 */
export interface QfnSpec {
  size: string;
  pattern: QfnPattern;
  pins: number;
  npx: number;
  npy: number;
  d: number;
  e: number;
  pitch: number;
  b: number;
  l: number;
  a: number;
  a1: number;
  a3: number;
  d2: number;
  e2: number;
  pullback: number;
  overhang: number;
  flag: "cited" | "mixed" | "estimated";
  note: string;
}

/**
 * The no-lead outlines the family names. The editable numbers below are the qfn-16 row; a named size uses its row
 * and ignores them. K, the 0.15 mm refusal floor, is not a row: it is the same limit on every outline.
 */
export const QFN_SPECS: readonly QfnSpec[] = [
  {
    size: "qfn-16",
    pattern: "quad",
    pins: 16,
    npx: 4,
    npy: 4,
    d: 3,
    e: 3,
    pitch: 0.5,
    b: 0.25,
    l: 0.4,
    a: 0.85,
    a1: 0.02,
    a3: 0.2,
    d2: 1.68,
    e2: 1.68,
    pullback: 0,
    overhang: 0,
    flag: "cited",
    note: "D E 3.00, e 0.50, b 0.25, A 0.85, A1 0.02 and A3 0.20 REF are Microchip C04-142A p.2 nominals; L 0.40 is the mid of TI RGT0016C 0.30–0.50 (Microchip prints 0.35); D2 and E2 1.68 are TI RGT0016C nominals and are set per part",
  },
  {
    size: "tqfn-56",
    pattern: "quad",
    pins: 56,
    npx: 14,
    npy: 14,
    d: 8,
    e: 8,
    pitch: 0.5,
    b: 0.23,
    l: 0.4,
    a: 0.85,
    a1: 0.02,
    a3: 0.2,
    d2: 5.1,
    e2: 5.1,
    pullback: 0,
    overhang: 0,
    flag: "cited",
    note: "Microchip C04-224A p.2 nominals: D and E 8.00, e 0.50, A 0.85, A3 0.20 REF, b 0.23, L 0.40, D2 and E2 5.10; A1 0.02 is ADI CP-56-5's nominal, since Microchip's 0.01 sits on the 0.01 mm check section; TI RTQ0056C agrees on the outline and its 6.6 mm pad is a different pad; the mold-cap A2 0.65, the draft and the corner chamfer stay unmodelled, and the body is a box of height A",
  },
  {
    size: "dfn-8",
    pattern: "dual",
    pins: 8,
    npx: 0,
    npy: 4,
    d: 2,
    e: 3,
    pitch: 0.5,
    b: 0.25,
    l: 0.4,
    a: 0.9,
    a1: 0.02,
    a3: 0.2,
    d2: 1.425,
    e2: 1.625,
    pullback: 0,
    overhang: 0,
    flag: "cited",
    note: "Microchip C04-123 Rev E p.2: D 2.00 is the pin-row length and E 3.00 is across the rows, A 0.90, A1 0.02, A3 0.20 REF, b 0.25, L 0.40, e 0.50 BSC; D2 is the mid of 1.30–1.55 and E2 the mid of 1.50–1.75 (the drawing prints no nominal)",
  },
  {
    size: "sot-583",
    pattern: "dual",
    pins: 8,
    npx: 0,
    npy: 4,
    d: 2.1,
    e: 1.2,
    pitch: 0.5,
    b: 0.22,
    l: 0.3,
    a: 0.6,
    a1: 0.025,
    a3: 0.13,
    d2: 0,
    e2: 0,
    pullback: 0,
    overhang: 0.2,
    flag: "mixed",
    note: "mixed: D 2.10, E 1.20, overhang 0.20, b 0.22, A3 0.13 and A1 0.025 are midpoints of TI DRL0008A p.35, and the overhang is (1.60 − 1.20) / 2; A 0.60 is the printed maximum and L 0.30 is estimated, because the drawing prints no length under the body; no exposed pad",
  },
];

/** A length as the recipe writes it: 3 is 3.0, 1.68 stays 1.68. */
const qfnNum = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(value));

/** The comment the recipe quotes for one outline, so a test can see the row was copied whole. */
export function qfnSpecLine(row: QfnSpec): string {
  return `// qfn ${row.size} ${row.pattern} ${row.pins} ${row.npx} ${row.npy} ${qfnNum(row.d)} ${qfnNum(row.e)} ${qfnNum(row.pitch)} ${qfnNum(row.b)} ${qfnNum(row.l)} ${qfnNum(row.a)} ${qfnNum(row.a1)} ${qfnNum(row.a3)} ${qfnNum(row.d2)} ${qfnNum(row.e2)} ${qfnNum(row.pullback)} ${qfnNum(row.overhang)} ${row.flag} ${row.note}`;
}

const QFN_COMMENT = QFN_SPECS.map((row) => qfnSpecLine(row)).join("\n");
const QFN_DIMS = QFN_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some(Outline { quad: ${row.pattern === "quad"}, pins: ${row.pins}, npx: ${row.npx}, npy: ${row.npy}, d: ${qfnNum(row.d)}, e: ${qfnNum(row.e)}, pitch: ${qfnNum(row.pitch)}, b: ${qfnNum(row.b)}, l: ${qfnNum(row.l)}, a: ${qfnNum(row.a)}, a1: ${qfnNum(row.a1)}, a3: ${qfnNum(row.a3)}, d2: ${qfnNum(row.d2)}, e2: ${qfnNum(row.e2)}, pullback: ${qfnNum(row.pullback)}, overhang: ${qfnNum(row.overhang)} });\n    }`).join("\n");
const QFN_SOURCE = QFN_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some((${rustQuote(row.flag)}, ${rustQuote(row.note)}));\n    }`).join("\n");

const QFN_BODY = String.raw`//! kicad: smd
use lime_recipe::kicad::{self, BodyBox, ExposedPad, Lead, MouldedBody, NoLeadPad, Package, Pin1Mark, Role};
use lime_recipe::{Json, Session};

// Outlines (mm). Each line is one QFN_SPECS row. A cited value is a printed nominal or the middle of a printed
// range. The body is a box of height A: the mold draft and the corner chamfer are not modelled. K is not a row.
${QFN_COMMENT}
// qfn K 0.15 estimated geometry floor, not a datasheet value; the drawings print K 0.20 minimum, which passes it
// qfn pullback 0 estimated: the QFN drawings show terminals at the body edge and print no pullback
// qfn mould draft and corner chamfer unmodelled in phase 1

/// One named outline. quad is a QFN; a dual-row part (DFN, WSON, SOT-583) has npx 0. D is along Y, E along X.
struct Outline {
    quad: bool,
    pins: u32,
    npx: u32,
    npy: u32,
    d: f64,
    e: f64,
    pitch: f64,
    b: f64,
    l: f64,
    a: f64,
    a1: f64,
    a3: f64,
    d2: f64,
    e2: f64,
    pullback: f64,
    overhang: f64,
}

/// The outline for a named size, or none when the size is custom or unknown.
fn qfn_dims(size: &str) -> Option<Outline> {
${QFN_DIMS}
    None
}

/// The row's provenance: cited, mixed or estimated, and the note that says why.
fn qfn_source(size: &str) -> Option<(&'static str, &'static str)> {
${QFN_SOURCE}
    None
}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the top left.").get();
    let size = s.choice("size", &["qfn-16", "tqfn-56", "dfn-8", "sot-583", "custom"], "qfn-16").label("Size").help("qfn-16 is 3 by 3 mm with a 1.68 mm exposed pad. tqfn-56 is 8 by 8 mm with a 5.10 mm exposed pad. dfn-8 is 2 by 3 mm. sot-583 is an 8-lead flat package with a 0.20 mm overhang and no exposed pad. custom reads the numbers below.").get();
    let pattern_in = s.choice("pattern", &["quad", "dual"], "quad").label("Pattern").help("Ignored unless size is custom. quad is a QFN, pads on four sides. dual is a DFN, WSON or SOT-583, pads on the left and right only.").get();
    let pins_in = s.count("pins", 16).range(2, 120).label("Pins").help("Signal pins. The exposed pad is not counted. Ignored unless size is custom.").get();
    let npx_in = s.count("npx", 4).range(0, 40).label("Pins on top and bottom").help("Pins on each of the top and bottom sides. A dual-row package needs 0. Ignored unless size is custom.").get();
    let npy_in = s.count("npy", 4).range(0, 40).label("Pins on left and right").help("Pins on each of the left and right sides. Ignored unless size is custom.").get();
    let d_in = s.number("D", 3.0).range(0.8, 15.0).step(0.01).unit("mm").label("Body length D").help("Ignored unless size is custom. Body length along Y, the pin rows of a dual package. The default is the QFN-16 nominal.").source("nominal BSC, Microchip C04-142A p.2").tolerance(-0.10, 0.10).get();
    let e_in = s.number("E", 3.0).range(0.8, 15.0).step(0.01).unit("mm").label("Body width E").help("Ignored unless size is custom. Body width along X, across the rows of a dual package. The default is the QFN-16 nominal.").source("nominal BSC, Microchip C04-142A p.2").tolerance(-0.10, 0.10).get();
    let pitch_in = s.number("e", 0.5).range(0.3, 1.27).step(0.01).unit("mm").label("Pitch e").help("Ignored unless size is custom. The QFN-16 pitch is basic.").source("BSC, Microchip C04-142A p.2").tolerance(0.0, 0.0).get();
    let b_in = s.number("b", 0.25).range(0.1, 1.5).step(0.01).unit("mm").label("Terminal width b").help("Ignored unless size is custom. The QFN-16 nominal.").source("nominal, Microchip C04-142A p.2").tolerance(-0.07, 0.05).get();
    let l_in = s.number("L", 0.4).range(0.1, 2.0).step(0.01).unit("mm").label("Terminal length L").help("Ignored unless size is custom. How far the terminal runs in from the body edge. The default is the middle of TI RGT0016C's 0.30–0.50 mm. Microchip's QFN-16 nominal is 0.35 mm.").source("mid of 0.30–0.50, TI RGT0016C p.1").tolerance(-0.10, 0.10).get();
    let a_in = s.number("A", 0.85).range(0.3, 1.2).step(0.01).unit("mm").label("Height A").help("Ignored unless size is custom. Overall height. The body is one box this tall; the mold draft and a corner chamfer are not modelled. The default is the QFN-16 nominal, 0.85 mm.").source("nominal, Microchip C04-142A p.2").tolerance(-0.05, 0.05).get();
    // The minimum stays 0, not 0.02. A minimum of 0.02 would hold a lower request up to 0.02 with a note, and the
    // run would build that standoff instead of refusing it. The refusal below is what stops a flush body.
    let a1_in = s.number("A1", 0.02).range(0.0, 0.05).step(0.005).unit("mm").label("Standoff A1").help("Ignored unless size is custom. The body bottom above the board. Below 0.02 mm the body sits on the board plane and the KiCad check reads it as one lead over every pad, so the run is refused. The default is the QFN-16 nominal, 0.02 mm.").source("nominal, Microchip C04-142A p.2").tolerance(-0.02, 0.03).get();
    let a3_in = s.number("A3", 0.2).range(0.1, 0.25).step(0.01).unit("mm").label("Lead frame A3").help("Ignored unless size is custom. Lead-frame thickness, a reference dimension. A terminal's height is A1 + A3.").source("REF, Microchip C04-142A p.2").tolerance(0.0, 0.0).get();
    let d2_in = s.number("D2", 1.68).range(0.0, 13.0).step(0.01).unit("mm").label("Exposed pad D2").help("Ignored unless size is custom. Exposed pad along Y. 0, with E2, is no exposed pad. Set per part, not a MO-220 constant: this default is TI RGT0016C's 1.68 mm.").source("nominal, TI RGT0016C p.1").tolerance(-0.07, 0.07).get();
    let e2_in = s.number("E2", 1.68).range(0.0, 13.0).step(0.01).unit("mm").label("Exposed pad E2").help("Ignored unless size is custom. Exposed pad along X. 0, with D2, is no exposed pad.").source("nominal, TI RGT0016C p.1").tolerance(-0.07, 0.07).get();
    let k = s.number("K", 0.15).range(0.05, 0.5).step(0.01).unit("mm").label("Gap floor K").help("The smallest gap kept between the exposed pad and a terminal. A geometry floor of 0.15 mm, not a datasheet value. Drawings that print K 0.20 minimum pass it. A lower value is still held at 0.15.").estimated().get();
    let pullback_in = s.number("pullback", 0.0).range(0.0, 0.2).step(0.01).unit("mm").label("Pullback").help("Ignored unless size is custom. How far the terminal's outer face sits in from the body edge. 0 is flush. The QFN drawings show the terminals at the edge and print no pullback.").estimated().get();
    let overhang_in = s.number("overhang", 0.0).range(0.0, 0.5).step(0.01).unit("mm").label("Overhang").help("Ignored unless size is custom. How far a flat lead extends past the body. 0 on a QFN or DFN. SOT-583 is 0.20 mm, half of TI DRL0008A's 1.60 mm span minus its 1.20 mm body.").estimated().get();
    let plating = s.choice("plating", &["tin", "gold"], "tin").label("Plating").help("Tin or gold terminals and exposed pad. A finish colour, not a dimension on the drawings.").get();

    let mut use_quad = pattern_in == "quad";
    let mut pins = pins_in;
    let mut npx = npx_in;
    let mut npy = npy_in;
    let mut d = d_in;
    let mut e = e_in;
    let mut pitch = pitch_in;
    let mut b = b_in;
    let mut l = l_in;
    let mut a = a_in;
    let mut a1 = a1_in;
    let mut a3 = a3_in;
    let mut d2 = d2_in;
    let mut e2 = e2_in;
    let mut pullback = pullback_in;
    let mut overhang = overhang_in;
    // A named size's numbers are the table's, so the run says whether that row is cited. Custom keeps "custom":
    // the number params already carry their own source.
    let mut dims_flag = "custom";
    let mut dims_note = "custom";
    if size != "custom" {
        match qfn_dims(&size) {
            Some(o) => {
                use_quad = o.quad;
                pins = o.pins;
                npx = o.npx;
                npy = o.npy;
                d = o.d;
                e = o.e;
                pitch = o.pitch;
                b = o.b;
                l = o.l;
                a = o.a;
                a1 = o.a1;
                a3 = o.a3;
                d2 = o.d2;
                e2 = o.e2;
                pullback = o.pullback;
                overhang = o.overhang;
            }
            None => s.refuse(&format!("No QFN or DFN size {}.", size)),
        }
        match qfn_source(&size) {
            Some((flag, note)) => {
                dims_flag = flag;
                dims_note = note;
            }
            None => s.refuse(&format!("No source for a {}.", size)),
        }
    }
    let pattern = if use_quad { "quad" } else { "dual" };
    if pattern == "dual" && npx != 0 {
        s.refuse(&format!("{npx} pins on the ends: a dual-row package (DFN, WSON, SOT-583) has pads on the left and right only. Set npx to 0."));
    }
    if let Err(why) = kicad::check_quad_counts(pins, if use_quad { npx } else { 0 }, npy) {
        s.refuse(&why);
    }
    if npy > 0 {
        if let Err(why) = kicad::check_row(npy, pitch, b, d, 0.1, "terminals") {
            s.refuse(&why);
        }
    }
    if npx > 0 {
        if let Err(why) = kicad::check_row(npx, pitch, b, e, 0.1, "terminals") {
            s.refuse(&why);
        }
    }
    // A body bottom at or under 0.01 mm lies inside the KiCad check's seating section, so the body is read as one
    // foot over every pad. 0.02 mm is the lowest standoff that stays clear of that section. A named size is checked too.
    if a1 < 0.02 - 1e-9 {
        s.refuse(&format!("A1 {} mm puts the body on the board plane, and the KiCad check would read it as one lead over every pad; Lime's check cannot judge a flush leadless body yet, so use A1 0.02 mm or more.", kicad::mm(a1)));
    }
    let a2 = a - a1;
    if let Err(why) = kicad::check_heights(a, a1, a2) {
        s.refuse(&why);
    }
    if a2 <= a3 {
        s.refuse(&format!("A2 {} mm (A {} minus A1 {}) is not above the lead frame (A3 {} mm).", kicad::mm(a2), kicad::mm(a), kicad::mm(a1), kicad::mm(a3)));
    }
    if (d2 > 0.0) != (e2 > 0.0) {
        s.refuse(&format!("The exposed pad is {} by {} mm. Set both D2 and E2, or set both to 0 for no exposed pad.", kicad::mm(e2), kicad::mm(d2)));
    }
    if pullback > 0.0 && overhang > 0.0 {
        s.refuse(&format!("A terminal cannot both pull back ({} mm) and overhang ({} mm) the body edge; set one to 0.", kicad::mm(pullback), kicad::mm(overhang)));
    }
    if d2 > 0.0 {
        let inner_x = 0.5 * e - l - pullback;
        let inner_y = if use_quad { 0.5 * d - l - pullback } else { 0.5 * d };
        if let Err(why) = kicad::check_exposed_pad(d2, e2, d, e, inner_x, inner_y, k) {
            s.refuse(&why);
        }
    }

    // Declarations and the outline checks end here. The body is the root: its pockets are known before it exists,
    // it is created first, and every lead is attached to it.
    s.mesh_at_end();
    let fp = s.footprint().unwrap();
    let body_box = BodyBox { dx: e, dy: d };
    let sites = if use_quad {
        kicad::quad(npx, npy, pitch, pitch, 0.5 * e, 0.5 * d)
    } else {
        kicad::dual(npy, pitch, 0.5 * e)
    };
    let fit = match kicad::match_pads(&fp, &body_box, &sites, pitch) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    let role = if plating == "gold" { Role::LeadGold } else { Role::LeadTin };
    let h = a1 + a3;
    let ep_params = if d2 <= 0.0 {
        None
    } else {
        match fit.ep.as_ref() {
            Some(pad) => Some(ExposedPad { d2, e2, h, at: pad.at, number: pad.number.clone(), role }),
            None => s.refuse("This package has an exposed pad but the footprint has none."),
        }
    };
    let lead = Lead::NoLead(NoLeadPad { b, l, h, pullback, overhang, role });
    let pockets = match kicad::terminal_pockets(&fp, &sites, pitch, &lead, &body_box, a1, ep_params.as_ref()) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    let body = kicad::moulded_body(&mut s, &MouldedBody {
        d, e1: e, a1, a2, a, pockets, role: Role::EpoxyBlack,
    }).unwrap();
    let package = Package { body: body_box, span: [e, d], a1, a2, pitch };
    let leads = kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &lead, ep_params.as_ref()).unwrap();
    let mut parts = 1.0 + leads.len() as f64;
    match kicad::pin1_mark(&mut s, &Pin1Mark::new(), d, e, a1 + a2).unwrap() {
        Some((mark, at)) => {
            kicad::attach(&mut s, &mark, "centre", &body.part, &at).unwrap();
            parts += 1.0;
        }
        None => {}
    }
    s.done_with(&body.part, Json::obj().set("family", "qfn_dfn").set("pattern", pattern).set("size", size.as_str()).set("pins", pins as f64).set("parts", parts).set("D", d).set("E", e).set("e", pitch).set("b", b).set("L", l).set("A", a).set("A1", a1).set("A2", a2).set("A3", a3).set("D2", d2).set("E2", e2).set("K", k).set("pullback", pullback).set("overhang", overhang).set("plating", plating.as_str()).set("dims", dims_flag).set("source", dims_note));
}
`;

export interface ShippedSource {
  id: string;
  title: string;
  description: string;
  version: number;
  body: string;
}

/** What `kicad-parts.json` records: the body's hash and the parameters its describe run declares. */
export type ShippedRecord = Record<string, { sha256: string; params: Record<string, unknown>[] }>;

export const KICAD_SOURCES: readonly ShippedSource[] = [
  {
    id: CHIP_RC,
    title: "Chip resistor, capacitor or inductor",
    version: 1,
    body: CHIP_BODY,
    description: "A two-terminal chip, EIA 0201 to 2512: resistor, capacitor or inductor, on its footprint with pin 1 on the left.",
  },
  {
    id: QFN_DFN,
    title: "No-lead IC (QFN, DFN)",
    version: 1,
    body: QFN_BODY,
    description: "A QFN, DFN, TQFN, WSON or SOT-583 on its footprint: quad or dual terminals, an optional exposed pad, and a pin-1 dot.",
  },
];

const RECORD = KICAD_RECORD as ShippedRecord;

/** A shipped plugin's whole file: the front matter the library writes, then the recipe. */
export function shippedText(src: ShippedSource, record: ShippedRecord = RECORD): string {
  const row = record[src.id];
  return [
    "//! ---",
    `//! plugin: ${src.id}`,
    `//! title: ${src.title}`,
    `//! version: ${src.version}`,
    `//! description: ${src.description}`,
    "//! author: Lime Slice",
    `//! api: ${KICAD_API}`,
    `//! source-sha256: ${row?.sha256 ?? ""}`,
    "//! created: 2026-12-11",
    "//! target: new",
    `//! params: ${JSON.stringify(row?.params ?? [])}`,
    "//! ---",
    src.body,
  ].join("\n");
}

/** The KiCad families that ship with the app, as whole files. */
export const SHIPPED_PLUGINS: readonly string[] = KICAD_SOURCES.map((src) => shippedText(src));

/** The shipped plugin of this id, as text, or null. */
export function shippedPlugin(id: string): string | null {
  const src = KICAD_SOURCES.find((row) => row.id === id);
  return src ? shippedText(src) : null;
}
