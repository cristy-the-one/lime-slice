/**
 * --- Chip resistors, capacitors and inductors that ship with the app (docs/plan-kicad-parts.md, phase 1 family
 * `kicad-chip-rc`). One plugin over `lime_recipe::kicad`: a two-terminal chip, EIA 0201 to 2512, built on the
 * footprint the run names. The recipe text is the copy the window, the MCP server and the tests share.
 *
 * `source-sha256` is the body's hash (`mcp/kicad-parts.test.ts` checks it, the declared parameters, and the size
 * table against a describe run under lust and rustc). Change the body and its hash, and raise the version: a
 * project keeps the code its parts were made with.
 *
 * Defaults are the cited drawings in CHIP_RC_SPECS. A `.source()` value is a printed nominal, or the middle of a
 * printed min–max when the drawing gives no nominal. A modelling choice is `.estimated()`, including when it sits
 * inside a cited range. The editable L, W, T and band are the 0603 capacitor (the default kind and size); a named
 * size uses the table and ignores them.
 */
import KICAD_RECORD from "./kicad-parts.json" with { type: "json" };

export const CHIP_RC = "kicad-chip-rc";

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
