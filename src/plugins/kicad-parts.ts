/**
 * --- KiCad families that ship with the app (docs/plan-kicad-parts.md, phase 1). Each plugin is one recipe over
 * `lime_recipe::kicad`, built on the footprint the run names. The recipe text is the copy the window, the MCP server
 * and the tests share.
 *
 * `kicad-chip-rc` is a two-terminal chip, EIA 0201 to 2512. `kicad-qfn-dfn` is a no-lead package: QFN (quad), DFN
 * (dual), and the same geometry under the names TQFN, WSON and SOT-583. `kicad-soic-tsop` is a gull-wing dual-row
 * package: SOIC, TSSOP, HTSSOP, VSSOP and HVSSOP, with or without an exposed pad. `kicad-sot23` is a SOT-23
 * gull-wing, 3 pins (TO-236), 5 pins (MO-178, the default) or 6 pins (MO-178), with no exposed pad. `kicad-qfp` is a
 * gull-wing quad package: LQFP, with or without an exposed pad. An exposed pad is optional on the no-lead, SOIC and
 * LQFP families. The body is built first, its pockets and the pin-1 seat cut in one
 * batch, and the leads, the exposed pad and the pin-1 mark are attached to it. The dot's top is the body's top.
 * A1 of 0 sits a no-lead body on the board.
 *
 * `source-sha256` is the body's hash (`mcp/kicad-parts.test.ts` checks it, the declared parameters, and the size
 * table against a describe run under lust and rustc). Change the body and its hash, and raise the version: a
 * project keeps the code its parts were made with.
 *
 * Defaults are the cited drawings in CHIP_RC_SPECS, QFN_SPECS, SOIC_SPECS, SOT_SPECS and QFP_SPECS. A `.source()` value is a
 * printed nominal, or the middle of a printed min–max when the drawing gives no nominal. A modelling choice is
 * `.estimated()`, including when it sits inside a cited range. A named size uses the table and ignores the editable
 * numbers; those numbers are the default size (the 0603 capacitor, QFN-16, SOIC-8, SOT-23-5, and LQFP-64). The bend radii
 * and the lead exit apply to every outline: no drawing prints a nominal for them. The LQFP pin-1 dot's diameter and
 * inset do too.
 */
import { DIODE_BODY, DIODE_SMD } from "./kicad-diode.ts";
import KICAD_RECORD from "./kicad-parts.json" with { type: "json" };

export const CHIP_RC = "kicad-chip-rc";
export const QFN_DFN = "kicad-qfn-dfn";
export const SOIC_TSOP = "kicad-soic-tsop";
export const SOT23 = "kicad-sot23";
export const QFP = "kicad-qfp";

/**
 * Inside bend radius on every SOT-23 outline. 0.10 mm leaves under 0.05 mm of shoulder on the SOT-23-3 span (and the
 * SOT-23-5 span rounds under that floor), so 0.06 mm is the largest bend that still forms. No cited drawing prints a
 * minimum lead bend above that: onsemi CASE 318 issue AV has no R (the 0.25 in Detail A is the gauge plane), Nexperia
 * SOT23 has no R, and TI DBV0005A and DBV0006A print (R0.05) only as the land-pattern corner. The shoulder is not
 * shortened. A modelling choice.
 */
export const SOT_BEND = 0.06;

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

// Named outlines fix each dimension. A symmetric limit is a half-width, a pair
// is signed, "ref" has no printed tolerance, and null is a modelling estimate.
type Limit = number | [number, number] | "ref" | null;
type Drawing = { source: string; limits: Record<string, Limit>; sources?: Record<string, string> };

// Generate the number reads from the same rows as the geometry. Keep the
// editable declarations (including help and ranges) for describe and custom.
function namedDimensions<T extends { size: string; kind?: string; flag: string }>(
  rows: readonly T[], defaultKey: string, drawings: Record<string, Drawing>,
): string {
  const num = (v: number) => Number.isInteger(v) ? `${v}.0` : String(v);
  const chip = rows.some(row => row.kind !== undefined);
  const cases = rows.map((row) => {
    const key = row.kind ? `${row.kind}-${row.size}` : row.size;
    // Only the default row may reuse the form's own drawing. Missing
    // provenance on a newly added size must not silently select that row.
    if (key === defaultKey) return "";
    const drawing = drawings[key];
    if (!drawing && !(chip && row.flag === "estimated")) throw new Error(`Missing drawing for ${key}`);
    const condition = `size == "${row.size}"` + (chip ? ` && kind == "${row.kind}"` : "");
    const fields = drawing?.limits ?? { L: null, W: null, T: null, band: null };
    const reads = Object.entries(fields).map(([name, limit]) => {
      const field = name === "e" ? "pitch" : name.toLowerCase();
      const values = row as Record<string, unknown>;
      const value = name === "z_exit" ? Number(values.a1) + Number(values.a2) / 2 : Number(values[field]);
      if (!Number.isFinite(value)) throw new Error(`Invalid dimension ${key} ${name}`);
      const v = num(value);
      const citation = drawing?.sources?.[name] ?? drawing?.source;
      const source = limit === null ? ".estimated()" : `.source(${rustQuote(`${citation}, ${key} ${name}`)})`;
      const tolerance = limit === null || limit === "ref" ? "" : Array.isArray(limit)
        ? `.tolerance(${num(limit[0])}, ${num(limit[1])})` : `.tolerance(${num(-limit)}, ${num(limit)})`;
      return `        if name == "${name}" { return s.number(name, ${v}).unit("mm").range(${v}, ${v})${source}${tolerance}.get(); }`;
    });
    return `    if ${condition} {\n${reads.join("\n")}\n    }`;
  });
  return `fn dimension(s: &Session, size: &str, ${chip ? "kind: &str, " : ""}name: &str, default: f64, editable: lime_recipe::Number) -> f64 {
    if s.describing() || size == "custom" { return editable.get(); }
${cases.filter(Boolean).join("\n")}
    editable.range(default, default).get()
}`;
}

const rc = "Yageo RC_L V.14 p.4";
const crcw = "Vishay CRCW e3 doc 20035 p.11";
const cc = "Yageo CC NP0 V.18 p.3";
const thick = "Yageo CC mid-voltage V.25 p.3";
const CHIP_READS = namedDimensions(CHIP_RC_SPECS, "capacitor-0603", {
  "resistor-0201": { source: rc, limits: { L: 0.03, W: 0.03, T: 0.03, band: 0.05 } },
  "resistor-0402": { source: rc, limits: { L: 0.05, W: 0.05, T: 0.05, band: 0.10 } },
  "resistor-0603": { source: rc, sources: { band: crcw }, limits: { L: 0.10, W: 0.10, T: 0.10, band: 0.20 } },
  "resistor-0805": { source: rc, limits: { L: 0.10, W: 0.10, T: 0.10, band: null } },
  "resistor-1206": { source: rc, sources: { L: crcw, W: crcw }, limits: { L: 0.20, W: 0.15, T: 0.10, band: null } },
  "resistor-1210": { source: rc, sources: { L: crcw, W: crcw }, limits: { L: 0.20, W: 0.20, T: 0.10, band: 0.20 } },
  "resistor-2010": { source: rc, limits: { L: 0.10, W: 0.15, T: 0.10, band: 0.20 } },
  "resistor-2512": { source: rc, sources: { L: crcw }, limits: { L: 0.20, W: null, T: 0.10, band: 0.20 } },
  "capacitor-0201": { source: cc, sources: { T: thick }, limits: { L: 0.03, W: 0.03, T: 0.03, band: 0.05 } },
  "capacitor-0402": { source: cc, sources: { T: thick }, limits: { L: 0.05, W: 0.05, T: 0.05, band: 0.10 } },
  "capacitor-0805": { source: cc, sources: { T: thick }, limits: { L: 0.10, W: 0.10, T: 0.20, band: 0.25 } },
  "capacitor-1206": { source: cc, sources: { T: thick }, limits: { L: 0.20, W: 0.20, T: 0.20, band: 0.25 } },
  "capacitor-1210": { source: cc, sources: { T: "Murata C02E GRM32E p.7" }, limits: { L: 0.20, W: 0.20, T: 0.20, band: 0.25 } },
  "capacitor-1812": { source: cc, sources: { T: "Murata C02E GRM43D p.7" }, limits: { L: 0.20, W: 0.20, T: 0.20, band: 0.25 } },
});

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

${CHIP_READS}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the left terminal.").get();
    let kind = s.choice("kind", &["resistor", "capacitor", "inductor"], "capacitor").label("Kind").help("Resistor: white alumina and a black top coat. Capacitor: tan ceramic. Inductor: grey ferrite.").get();
    let size = s.choice("size", &["0201", "0402", "0603", "0805", "1206", "1210", "1812", "2010", "2512", "custom"], "0603").label("Size (EIA)").help("EIA inch code. custom reads L, W, T and the terminal band. 2010 and 2512 have no standard MLCC thickness.").get();
    let l_in = dimension(&s, &size, &kind, "L", 1.6, s.number("L", 1.6).range(0.3, 7.0).step(0.01).unit("mm").label("Length L").help("Ignored unless size is custom. The default is the 0603 capacitor nominal.").source("nominal, Yageo CC NP0 V.18 p.3 (Table 1)").tolerance(-0.10, 0.10));
    let w_in = dimension(&s, &size, &kind, "W", 0.8, s.number("W", 0.8).range(0.15, 6.5).step(0.01).unit("mm").label("Width W").help("Ignored unless size is custom. The default is the 0603 capacitor nominal.").source("nominal, Yageo CC NP0 V.18 p.3 (Table 1)").tolerance(-0.10, 0.10));
    let t_in = dimension(&s, &size, &kind, "T", 0.8, s.number("T", 0.8).range(0.1, 3.0).step(0.01).unit("mm").label("Thickness T").help("Ignored unless size is custom. Thickness depends on the value. Named sizes use a cited typical; 1210 and 1812 capacitors use the thickest class (2.50 mm and 2.00 mm, Murata catalogue C02E). size custom with the datasheet's T models one exact part.").source("nominal, Yageo CC mid-voltage V.25 p.3 (Table 1)").tolerance(-0.10, 0.10));
    let band_in = dimension(&s, &size, &kind, "band", 0.4, s.number("band", 0.4).range(0.05, 1.5).step(0.01).unit("mm").label("Terminal band").help("Ignored unless size is custom. The default is the middle of the 0603 capacitor's printed terminal range.").source("mid of 0.20–0.60, Yageo CC NP0 V.18 p.3 (Table 1)").tolerance(-0.20, 0.20));
    let inset = s.number("inset", 0.025).range(0.0, 0.1).step(0.005).unit("mm").label("Body inset").help("The body steps in from the caps on each side, the top and the bottom, so the caps are what touch the board. A modelling choice: no drawing states it.").estimated().get();
    let coat = s.number("top_coat", 0.02).range(0.0, 0.1).step(0.005).unit("mm").label("Top coat").help("Resistor overcoat. Capacitors and inductors use 0. A modelling choice: Yageo describes a coat and gives no thickness.").estimated();
    let top_coat = if s.describing() || kind == "resistor" { coat.get() } else { s.number("top_coat", 0.0).unit("mm").range(0.0, 0.0).estimated().get() };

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

const QFN_READS = namedDimensions(QFN_SPECS, "qfn-16", {
  "tqfn-56": { source: "Microchip C04-224A p.2", sources: { A1: "ADI CP-56-5" },
    limits: { D: 0, E: 0, e: 0, b: [-0.05, 0.07], L: 0.10, A: 0.05, A1: [-0.02, 0.03], A3: "ref", D2: 0.10, E2: 0.10, pullback: null, overhang: null } },
  "dfn-8": { source: "Microchip C04-123 Rev E p.2",
    limits: { D: 0, E: 0, e: 0, b: 0.05, L: 0.10, A: 0.10, A1: [-0.02, 0.03], A3: "ref", D2: 0.125, E2: 0.125, pullback: null, overhang: null } },
  "sot-583": { source: "TI DRL0008A p.35", sources: { A: "maximum, TI DRL0008A p.35" },
    limits: { D: 0.10, E: 0.10, e: 0, b: 0.05, L: null, A: "ref", A1: 0.025, A3: 0.05, D2: null, E2: null, pullback: null, overhang: 0.10 } },
});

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

${QFN_READS}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the top left.").get();
    let size = s.choice("size", &["qfn-16", "tqfn-56", "dfn-8", "sot-583", "custom"], "qfn-16").label("Size").help("qfn-16 is 3 by 3 mm with a 1.68 mm exposed pad. tqfn-56 is 8 by 8 mm with a 5.10 mm exposed pad. dfn-8 is 2 by 3 mm. sot-583 is an 8-lead flat package with a 0.20 mm overhang and no exposed pad. custom reads the numbers below.").get();
    let pattern_in = s.choice("pattern", &["quad", "dual"], "quad").label("Pattern").help("Ignored unless size is custom. quad is a QFN, pads on four sides. dual is a DFN, WSON or SOT-583, pads on the left and right only.").get();
    let pins_in = s.count("pins", 16).range(2, 120).label("Pins").help("Signal pins. The exposed pad is not counted. Ignored unless size is custom.").get();
    let npx_in = s.count("npx", 4).range(0, 40).label("Pins on top and bottom").help("Pins on each of the top and bottom sides. A dual-row package needs 0. Ignored unless size is custom.").get();
    let npy_in = s.count("npy", 4).range(0, 40).label("Pins on left and right").help("Pins on each of the left and right sides. Ignored unless size is custom.").get();
    let d_in = dimension(&s, &size, "D", 3.0, s.number("D", 3.0).range(0.8, 15.0).step(0.01).unit("mm").label("Body length D").help("Ignored unless size is custom. Body length along Y, the pin rows of a dual package. The default is the QFN-16 nominal.").source("nominal BSC, Microchip C04-142A p.2").tolerance(-0.10, 0.10));
    let e_in = dimension(&s, &size, "E", 3.0, s.number("E", 3.0).range(0.8, 15.0).step(0.01).unit("mm").label("Body width E").help("Ignored unless size is custom. Body width along X, across the rows of a dual package. The default is the QFN-16 nominal.").source("nominal BSC, Microchip C04-142A p.2").tolerance(-0.10, 0.10));
    let pitch_in = dimension(&s, &size, "e", 0.5, s.number("e", 0.5).range(0.3, 1.27).step(0.01).unit("mm").label("Pitch e").help("Ignored unless size is custom. The QFN-16 pitch is basic.").source("BSC, Microchip C04-142A p.2").tolerance(0.0, 0.0));
    let b_in = dimension(&s, &size, "b", 0.25, s.number("b", 0.25).range(0.1, 1.5).step(0.01).unit("mm").label("Terminal width b").help("Ignored unless size is custom. The QFN-16 nominal.").source("nominal, Microchip C04-142A p.2").tolerance(-0.07, 0.05));
    let l_in = dimension(&s, &size, "L", 0.4, s.number("L", 0.4).range(0.1, 2.0).step(0.01).unit("mm").label("Terminal length L").help("Ignored unless size is custom. How far the terminal runs in from the body edge. The default is the middle of TI RGT0016C's 0.30–0.50 mm. Microchip's QFN-16 nominal is 0.35 mm.").source("mid of 0.30–0.50, TI RGT0016C p.1").tolerance(-0.10, 0.10));
    let a_in = dimension(&s, &size, "A", 0.85, s.number("A", 0.85).range(0.3, 1.2).step(0.01).unit("mm").label("Height A").help("Ignored unless size is custom. Overall height. The body is one box this tall; the mold draft and a corner chamfer are not modelled. The pin-1 dot is cut into the top, so the model is this tall. The default is the QFN-16 nominal, 0.85 mm.").source("nominal, Microchip C04-142A p.2").tolerance(-0.05, 0.05));
    // The minimum stays 0. A minimum of 0.02 would hold a flush request up to 0.02 and build that standoff instead.
    let a1_in = dimension(&s, &size, "A1", 0.02, s.number("A1", 0.02).range(0.0, 0.05).step(0.005).unit("mm").label("Standoff A1").help("Ignored unless size is custom. The body bottom above the board. 0 is flush with the board. The default is the QFN-16 nominal, 0.02 mm.").source("nominal, Microchip C04-142A p.2").tolerance(-0.02, 0.03));
    let a3_in = dimension(&s, &size, "A3", 0.2, s.number("A3", 0.2).range(0.1, 0.25).step(0.01).unit("mm").label("Lead frame A3").help("Ignored unless size is custom. Lead-frame thickness, a reference dimension. A terminal's height is A1 + A3.").source("REF, Microchip C04-142A p.2").tolerance(0.0, 0.0));
    let d2_in = dimension(&s, &size, "D2", 1.68, s.number("D2", 1.68).range(0.0, 13.0).step(0.01).unit("mm").label("Exposed pad D2").help("Ignored unless size is custom. Exposed pad along Y. 0, with E2, is no exposed pad. Set per part, not a MO-220 constant: this default is TI RGT0016C's 1.68 mm.").source("nominal, TI RGT0016C p.1").tolerance(-0.07, 0.07));
    let e2_in = dimension(&s, &size, "E2", 1.68, s.number("E2", 1.68).range(0.0, 13.0).step(0.01).unit("mm").label("Exposed pad E2").help("Ignored unless size is custom. Exposed pad along X. 0, with D2, is no exposed pad.").source("nominal, TI RGT0016C p.1").tolerance(-0.07, 0.07));
    let k = s.number("K", 0.15).range(0.05, 0.5).step(0.01).unit("mm").label("Gap floor K").help("The smallest gap kept between the exposed pad and a terminal. A geometry floor of 0.15 mm, not a datasheet value. Drawings that print K 0.20 minimum pass it. A lower value is still held at 0.15.").estimated().get();
    let pullback_in = dimension(&s, &size, "pullback", 0.0, s.number("pullback", 0.0).range(0.0, 0.2).step(0.01).unit("mm").label("Pullback").help("Ignored unless size is custom. How far the terminal's outer face sits in from the body edge. 0 is flush. The QFN drawings show the terminals at the edge and print no pullback.").estimated());
    let overhang_in = dimension(&s, &size, "overhang", 0.0, s.number("overhang", 0.0).range(0.0, 0.5).step(0.01).unit("mm").label("Overhang").help("Ignored unless size is custom. How far a flat lead extends past the body. 0 on a QFN or DFN. SOT-583 is 0.20 mm, half of TI DRL0008A's 1.60 mm span minus its 1.20 mm body.").estimated());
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
    let mut pockets = match kicad::terminal_pockets(&fp, &sites, pitch, &lead, &body_box, a1, ep_params.as_ref()) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    match kicad::pin1_pocket(&Pin1Mark::new(), d, e, a1 + a2) {
        Ok(Some(pocket)) => pockets.push(pocket),
        Ok(None) => {}
        Err(why) => s.refuse(&why),
    }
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

/**
 * One cited or estimated gull-wing outline. D is the body along the rows (Y), E is the lead tip-to-tip span (X) and
 * E1 is the body width (X). D2 and E2 are 0 when the outline has no exposed pad. A is the modelled overall height,
 * A1 + A2, which the drawing's A maximum sits above. Every row is mixed: A2 is a modelling choice, because the
 * drawings print a minimum or only an overall maximum.
 */
export interface SoicSpec {
  size: string;
  pins: number;
  d: number;
  e: number;
  e1: number;
  pitch: number;
  b: number;
  c: number;
  l: number;
  a1: number;
  a2: number;
  a: number;
  d2: number;
  e2: number;
  flag: "cited" | "mixed" | "estimated";
  note: string;
}

/**
 * The gull-wing outlines the family names. The editable numbers below are the soic-8 row, except the bend radii and
 * the lead exit, which are estimated and apply to every outline. The body is a box: the mold draft is not modelled.
 */
export const SOIC_SPECS: readonly SoicSpec[] = [
  {
    size: "soic-8",
    pins: 8,
    d: 4.9,
    e: 6,
    e1: 3.9,
    pitch: 1.27,
    b: 0.41,
    c: 0.21,
    l: 0.835,
    a1: 0.175,
    a2: 1.4,
    a: 1.575,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: e 1.27 BSC, D 4.90 BSC, E 6.00 BSC and E1 3.90 BSC are Microchip C04-00057-SN Rev L p.2; TI D0008A (lm358.pdf p.54) and ADI R-8 (r_8.pdf p.1) give the same nominals with D 4.80–5.00, E 5.80–6.20 and E1 3.80–4.00; b 0.41, c 0.21, L 0.835 and A1 0.175 are midpoints; A2 1.40 is estimated (A2 minimum 1.25, A maximum 1.75, no nominal); gauge plane 0.25; no exposed pad",
  },
  {
    size: "tssop-8",
    pins: 8,
    d: 3,
    e: 6.4,
    e1: 4.4,
    pitch: 0.65,
    b: 0.245,
    c: 0.15,
    l: 0.625,
    a1: 0.1,
    a2: 1,
    a: 1.1,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: D 3.00, E 6.40, E1 4.40, b 0.245, L 0.625 and A1 0.10 are midpoints of TI PW0008A (lm358.pdf p.60); e 0.65; c 0.15 is the printed typical; A2 1.00 is estimated so A1 + A2 is 1.10, under A maximum 1.20; gauge plane 0.25; no exposed pad",
  },
  {
    size: "tssop-16",
    pins: 16,
    d: 5,
    e: 6.4,
    e1: 4.4,
    pitch: 0.65,
    b: 0.235,
    c: 0.15,
    l: 0.625,
    a1: 0.1,
    a2: 1,
    a: 1.1,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: D 5.00 is the midpoint of 4.9–5.1 and b 0.235 of 0.17–0.30 on TI PW0016A (mpds361b.pdf p.1); E, E1, e, c, L and A1 match the TSSOP-8; A2 1.00 is estimated, under A maximum 1.20; no exposed pad",
  },
  {
    size: "htssop-16",
    pins: 16,
    d: 5,
    e: 6.4,
    e1: 4.4,
    pitch: 0.65,
    b: 0.245,
    c: 0.15,
    l: 0.625,
    a1: 0.1,
    a2: 1,
    a: 1.1,
    d2: 3,
    e2: 3,
    flag: "mixed",
    note: "mixed: the body and the leads are TI PWP0016A (4214868.PDF p.2), and b 0.245 is the midpoint of 0.19–0.30; the exposed pad D2 and E2 3.0 are the midpoint of 2.7–3.3; A2 1.00 is estimated, under A maximum 1.20",
  },
  {
    size: "vssop-8",
    pins: 8,
    d: 3,
    e: 4.9,
    e1: 3,
    pitch: 0.65,
    b: 0.315,
    c: 0.18,
    l: 0.55,
    a1: 0.1,
    a2: 0.9,
    a: 1,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: D 3.00, E 4.90, E1 3.00, b 0.315, c 0.18, L 0.55 and A1 0.10 are midpoints of TI DGK0008A (mpds028e.pdf p.1); e 0.65; A2 0.90 is estimated so A1 + A2 is 1.00, under A maximum 1.10; no exposed pad",
  },
  {
    size: "hvssop-8",
    pins: 8,
    d: 3,
    e: 4.9,
    e1: 3,
    pitch: 0.65,
    b: 0.315,
    c: 0.18,
    l: 0.55,
    a1: 0.1,
    a2: 0.9,
    a: 1,
    d2: 1.76,
    e2: 1.425,
    flag: "mixed",
    note: "mixed: the body and the leads are the VSSOP-8, TI DGN0008D (pptd041i.pdf p.1); the exposed pad D2 1.76 is the midpoint of 1.63–1.89 and E2 1.425 of 1.28–1.57; A2 0.90 is estimated, under A maximum 1.10",
  },
];

/** A length as the recipe writes it: 6 is 6.0, 0.835 stays 0.835. */
const soicNum = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(value));

/** The comment the recipe quotes for one outline, so a test can see the row was copied whole. */
export function soicSpecLine(row: SoicSpec): string {
  return `// soic ${row.size} ${row.pins} ${soicNum(row.d)} ${soicNum(row.e)} ${soicNum(row.e1)} ${soicNum(row.pitch)} ${soicNum(row.b)} ${soicNum(row.c)} ${soicNum(row.l)} ${soicNum(row.a1)} ${soicNum(row.a2)} ${soicNum(row.a)} ${soicNum(row.d2)} ${soicNum(row.e2)} ${row.flag} ${row.note}`;
}

const SOIC_COMMENT = SOIC_SPECS.map((row) => soicSpecLine(row)).join("\n");
const SOIC_DIMS = SOIC_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some(Outline { pins: ${row.pins}, d: ${soicNum(row.d)}, e: ${soicNum(row.e)}, e1: ${soicNum(row.e1)}, pitch: ${soicNum(row.pitch)}, b: ${soicNum(row.b)}, c: ${soicNum(row.c)}, l: ${soicNum(row.l)}, a1: ${soicNum(row.a1)}, a2: ${soicNum(row.a2)}, a: ${soicNum(row.a)}, d2: ${soicNum(row.d2)}, e2: ${soicNum(row.e2)} });\n    }`).join("\n");
const SOIC_SOURCE = SOIC_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some((${rustQuote(row.flag)}, ${rustQuote(row.note)}));\n    }`).join("\n");

const tssop: Record<string, Limit> = { D: 0.10, E: 0.20, E1: 0.10, e: 0, b: 0.055, c: "ref", L: 0.125, A1: 0.05, A2: null, A: null, z_exit: null, D2: null, E2: null };
const vssop = { ...tssop, E: 0.15, b: 0.065, c: 0.05, L: 0.15 };
const SOIC_READS = namedDimensions(SOIC_SPECS, "soic-8", {
  "tssop-8": { source: "TI PW0008A (lm358.pdf p.60)", limits: tssop },
  "tssop-16": { source: "TI PW0016A (mpds361b.pdf p.1)", limits: { ...tssop, b: 0.065 } },
  "htssop-16": { source: "TI PWP0016A (4214868.PDF p.2)", limits: { ...tssop, D2: 0.30, E2: 0.30 } },
  "vssop-8": { source: "TI DGK0008A (mpds028e.pdf p.1)", limits: vssop },
  "hvssop-8": { source: "TI DGN0008D (pptd041i.pdf p.1)", limits: { ...vssop, D2: 0.13, E2: 0.145 } },
});

const SOIC_BODY = String.raw`//! kicad: smd
use lime_recipe::kicad::{self, BodyBox, ExposedPad, GullWing, LRef, Lead, MouldedBody, Package, Pin1Mark, Role};
use lime_recipe::{Json, Session};

// Outlines (mm). Each line is one SOIC_SPECS row. A cited value is a printed nominal or the middle of a printed
// range. A2 is estimated on every row: the drawings print a minimum or only an overall maximum. The body is a box.
${SOIC_COMMENT}
// soic gauge 0.25 the JEDEC gauge plane, printed on the SOIC, TSSOP and VSSOP side views
// soic R 0.10 estimated: Microchip prints R 0.07 minimum and no nominal; 0.10 is above that minimum
// soic R1 0.10 estimated: the lower bend, the same choice as R
// soic z_exit estimated: A1 + A2/2; no drawing prints where the lead leaves the body
// soic mould draft unmodelled; the body is a box of height A2 standing on the standoff A1
// soic theta 0: phase 1 builds a flat foot; the drawings allow a foot angle up to 8 degrees

/// One named outline. D is along Y, E is the tip-to-tip span along X, E1 is the body along X.
struct Outline {
    pins: u32,
    d: f64,
    e: f64,
    e1: f64,
    pitch: f64,
    b: f64,
    c: f64,
    l: f64,
    a1: f64,
    a2: f64,
    a: f64,
    d2: f64,
    e2: f64,
}

/// The outline for a named size, or none when the size is custom or unknown.
fn soic_dims(size: &str) -> Option<Outline> {
${SOIC_DIMS}
    None
}

/// The row's provenance: cited, mixed or estimated, and the note that says why.
fn soic_source(size: &str) -> Option<(&'static str, &'static str)> {
${SOIC_SOURCE}
    None
}

${SOIC_READS}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the top left.").get();
    let size = s.choice("size", &["soic-8", "tssop-8", "tssop-16", "htssop-16", "vssop-8", "hvssop-8", "custom"], "soic-8").label("Size").help("soic-8 is the narrow SOIC, a 3.90 mm body. tssop-8 and tssop-16 are 4.40 mm bodies on a 0.65 mm pitch. htssop-16 adds a 3 mm exposed pad. vssop-8 is the 3 mm body, and hvssop-8 adds its exposed pad. custom reads the numbers below.").get();
    let pins_in = s.count("pins", 8).range(4, 80).label("Pins").help("Signal pins, an even count from 4 to 80. The exposed pad is not counted. Ignored unless size is custom.").get();
    let d_in = dimension(&s, &size, "D", 4.9, s.number("D", 4.9).range(1.5, 52.0).step(0.01).unit("mm").label("Body length D").help("Ignored unless size is custom. Body length along the pin rows. The default is the SOIC-8 nominal, 4.90 mm. Microchip prints it BSC; TI D0008A's range is 4.80–5.00 mm.").source("nominal BSC, Microchip C04-00057-SN Rev L p.2; the ±0.10 is TI D0008A (lm358.pdf p.54)").tolerance(-0.10, 0.10));
    let e_in = dimension(&s, &size, "E", 6.0, s.number("E", 6.0).range(3.0, 16.0).step(0.01).unit("mm").label("Span E").help("Ignored unless size is custom. Lead tip to lead tip, across the body. The default is the SOIC-8 nominal, 6.00 mm. Microchip prints it BSC; TI D0008A's range is 5.80–6.20 mm.").source("nominal BSC, Microchip C04-00057-SN Rev L p.2; the ±0.20 is TI D0008A (lm358.pdf p.54)").tolerance(-0.20, 0.20));
    let e1_in = dimension(&s, &size, "E1", 3.9, s.number("E1", 3.9).range(1.5, 12.0).step(0.01).unit("mm").label("Body width E1").help("Ignored unless size is custom. Moulded body width, inside the lead span. The default is the SOIC-8 nominal, 3.90 mm. Microchip prints it BSC; TI D0008A's range is 3.80–4.00 mm.").source("nominal BSC, Microchip C04-00057-SN Rev L p.2; the ±0.10 is TI D0008A (lm358.pdf p.54)").tolerance(-0.10, 0.10));
    let pitch_in = dimension(&s, &size, "e", 1.27, s.number("e", 1.27).range(0.4, 1.27).step(0.01).unit("mm").label("Pitch e").help("Ignored unless size is custom. The SOIC-8 pitch is basic.").source("BSC, Microchip C04-00057-SN Rev L p.2").tolerance(0.0, 0.0));
    let b_in = dimension(&s, &size, "b", 0.41, s.number("b", 0.41).range(0.1, 0.8).step(0.005).unit("mm").label("Lead width b").help("Ignored unless size is custom. The default is the middle of the SOIC-8 range, 0.31–0.51 mm.").source("mid of 0.31–0.51, Microchip C04-00057-SN Rev L p.2").tolerance(-0.10, 0.10));
    let c_in = dimension(&s, &size, "c", 0.21, s.number("c", 0.21).range(0.08, 0.35).step(0.005).unit("mm").label("Lead thickness c").help("Ignored unless size is custom. The default is the middle of the SOIC-8 range, 0.17–0.25 mm.").source("mid of 0.17–0.25, Microchip C04-00057-SN Rev L p.2").tolerance(-0.04, 0.04));
    let l_in = dimension(&s, &size, "L", 0.835, s.number("L", 0.835).range(0.2, 1.5).step(0.005).unit("mm").label("Foot length L").help("Ignored unless size is custom. Measured as l_ref says. The default is the middle of the SOIC-8 range, 0.40–1.27 mm, at the gauge plane.").source("mid of 0.40–1.27, Microchip C04-00057-SN Rev L p.2").tolerance(-0.435, 0.435));
    let l_ref = s.choice("l_ref", &["gauge", "flat"], "gauge").label("Foot length L measured at").help("gauge measures L from the tip back to the 0.25 mm JEDEC gauge plane, which is how these drawings print L. flat is the length of the foot on the board.").get();
    let a1_in = dimension(&s, &size, "A1", 0.175, s.number("A1", 0.175).range(0.0, 0.3).step(0.005).unit("mm").label("Standoff A1").help("Ignored unless size is custom. The body bottom above the board. The default is the middle of the SOIC-8 range, 0.10–0.25 mm.").source("mid of 0.10–0.25, Microchip C04-00057-SN Rev L p.2").tolerance(-0.075, 0.075));
    let a2_in = dimension(&s, &size, "A2", 1.4, s.number("A2", 1.4).range(0.4, 2.0).step(0.01).unit("mm").label("Body height A2").help("Ignored unless size is custom. Moulded body thickness. The SOIC-8 drawing prints 1.25 mm minimum and no nominal. 1.40 mm keeps the body under the 1.75 mm overall maximum. A modelling choice.").estimated());
    let a_in = dimension(&s, &size, "A", 1.575, s.number("A", 1.575).range(0.5, 2.5).step(0.005).unit("mm").label("Overall height A").help("Ignored unless size is custom. It must be A1 + A2 within 0.05 mm. The SOIC-8 drawing's maximum is 1.75 mm; this default is A1 0.175 plus the estimated A2 of 1.40, which is 1.575 and under that maximum.").estimated());
    let r = s.number("R", 0.1).range(0.0, 0.5).step(0.01).unit("mm").label("Upper bend R").help("Inside radius of the bend where the lead leaves the body. Microchip prints 0.07 mm minimum and no nominal. 0.10 mm is above that minimum. A modelling choice, and it applies to every outline.").estimated().get();
    let r1 = s.number("R1", 0.1).range(0.0, 0.5).step(0.01).unit("mm").label("Lower bend R1").help("Inside radius of the bend into the foot. The same modelling choice as R, 0.10 mm, on every outline.").estimated().get();
    let z_in = dimension(&s, &size, "z_exit", 0.875, s.number("z_exit", 0.875).range(0.0, 2.0).step(0.005).unit("mm").label("Lead exit z_exit").help("Ignored unless size is custom. The lead's centreline height where it leaves the body. 0 uses A1 + A2/2. The default, 0.875 mm, is that height on the SOIC-8. No drawing prints it.").estimated());
    let d2_in = dimension(&s, &size, "D2", 0.0, s.number("D2", 0.0).range(0.0, 40.0).step(0.01).unit("mm").label("Exposed pad D2").help("Ignored unless size is custom. Exposed pad along the rows. 0, with E2, is no exposed pad. The SOIC-8 has none. HTSSOP-16 is 3.0 mm and HVSSOP-8 is 1.76 mm.").estimated());
    let e2_in = dimension(&s, &size, "E2", 0.0, s.number("E2", 0.0).range(0.0, 12.0).step(0.01).unit("mm").label("Exposed pad E2").help("Ignored unless size is custom. Exposed pad across the body. 0, with D2, is no exposed pad.").estimated());
    let plating = s.choice("plating", &["tin", "gold"], "tin").label("Plating").help("Tin or gold leads and exposed pad. A finish colour, not a dimension on the drawings.").get();

    let mut pins = pins_in;
    let mut d = d_in;
    let mut span = e_in;
    let mut e1 = e1_in;
    let mut pitch = pitch_in;
    let mut b = b_in;
    let mut c = c_in;
    let mut l = l_in;
    let mut a1 = a1_in;
    let mut a2 = a2_in;
    let mut a = a_in;
    let mut d2 = d2_in;
    let mut e2 = e2_in;
    let mut z_exit = z_in;
    // A named size's numbers are the table's, so the run says whether that row is cited. Custom keeps "custom":
    // the number params already carry their own source. R, R1 and l_ref stay the params on every outline.
    let mut dims_flag = "custom";
    let mut dims_note = "custom";
    if size != "custom" {
        match soic_dims(&size) {
            Some(o) => {
                pins = o.pins;
                d = o.d;
                span = o.e;
                e1 = o.e1;
                pitch = o.pitch;
                b = o.b;
                c = o.c;
                l = o.l;
                a1 = o.a1;
                a2 = o.a2;
                a = o.a;
                d2 = o.d2;
                e2 = o.e2;
                z_exit = o.a1 + 0.5 * o.a2;
            }
            None => s.refuse(&format!("No SOIC or TSSOP size {}.", size)),
        }
        match soic_source(&size) {
            Some((flag, note)) => {
                dims_flag = flag;
                dims_note = note;
            }
            None => s.refuse(&format!("No source for a {}.", size)),
        }
    }
    if z_exit <= 0.0 {
        z_exit = a1 + 0.5 * a2;
    }
    if pins % 2 != 0 {
        s.refuse(&format!("{pins} is an odd pin count: a gull-wing dual-row package has an even number of pins."));
    }
    let per_side = pins / 2;
    if let Err(why) = kicad::check_row(per_side, pitch, b, d, 0.1, "leads") {
        s.refuse(&why);
    }
    if let Err(why) = kicad::check_heights(a, a1, a2) {
        s.refuse(&why);
    }
    if (d2 > 0.0) != (e2 > 0.0) {
        s.refuse(&format!("The exposed pad is {} by {} mm. Set both D2 and E2, or set both to 0 for no exposed pad.", kicad::mm(e2), kicad::mm(d2)));
    }
    if d2 > 0.0 {
        if let Err(why) = kicad::check_exposed_pad_gull(d2, e2, d, e1) {
            s.refuse(&why);
        }
    }
    let role = if plating == "gold" { Role::LeadGold } else { Role::LeadTin };
    let measured = if l_ref == "flat" { LRef::Flat } else { LRef::Gauge };
    let wing = GullWing {
        b,
        c,
        l,
        l_ref: measured,
        gauge: 0.25,
        r,
        r1,
        z_exit,
        theta: 0.0,
        role,
    };
    if let Err(why) = kicad::check_gull_wing(&wing, span, e1, a1, a2, pitch) {
        s.refuse(&why);
    }

    // Declarations and the outline checks end here. The body is the root. A gull-wing lead does not pocket the
    // body. The exposed pad does, when there is one, and the pin-1 seat does: both are known before the body exists.
    s.mesh_at_end();
    let fp = s.footprint().unwrap();
    let body_box = BodyBox { dx: e1, dy: d };
    let sites = kicad::dual(per_side, pitch, 0.5 * e1);
    let fit = match kicad::match_pads(&fp, &body_box, &sites, pitch) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    if d2 <= 0.0 {
        if let Some(pad) = fit.ep.as_ref() {
            s.refuse(&format!("The footprint has an exposed pad (pad {}) but D2 is 0.", pad.number));
        }
    }
    // The pad stands on the board and enters the body by the lead thickness. The drawings do not print that depth.
    let ep_params = if d2 <= 0.0 {
        None
    } else {
        match fit.ep.as_ref() {
            Some(pad) => Some(ExposedPad { d2, e2, h: a1 + c, at: pad.at, number: pad.number.clone(), role }),
            None => s.refuse("This package has an exposed pad but the footprint has none."),
        }
    };
    let lead = Lead::GullWing(wing);
    let mut pockets = match kicad::terminal_pockets(&fp, &sites, pitch, &lead, &body_box, a1, ep_params.as_ref()) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    match kicad::pin1_pocket(&Pin1Mark::new(), d, e1, a1 + a2) {
        Ok(Some(pocket)) => pockets.push(pocket),
        Ok(None) => {}
        Err(why) => s.refuse(&why),
    }
    let body = kicad::moulded_body(&mut s, &MouldedBody {
        d, e1, a1, a2, a, pockets, role: Role::EpoxyBlack,
    }).unwrap();
    let package = Package { body: body_box, span: [span, d], a1, a2, pitch };
    let leads = kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &lead, ep_params.as_ref()).unwrap();
    let mut parts = 1.0 + leads.len() as f64;
    match kicad::pin1_mark(&mut s, &Pin1Mark::new(), d, e1, a1 + a2).unwrap() {
        Some((mark, at)) => {
            kicad::attach(&mut s, &mark, "centre", &body.part, &at).unwrap();
            parts += 1.0;
        }
        None => {}
    }
    s.done_with(&body.part, Json::obj().set("family", "soic_tsop").set("size", size.as_str()).set("pins", pins as f64).set("parts", parts).set("D", d).set("E", span).set("E1", e1).set("e", pitch).set("b", b).set("c", c).set("L", l).set("l_ref", l_ref.as_str()).set("A", a).set("A1", a1).set("A2", a2).set("R", r).set("R1", r1).set("z_exit", z_exit).set("D2", d2).set("E2", e2).set("plating", plating.as_str()).set("dims", dims_flag).set("source", dims_note));
}
`;

/**
 * One cited SOT-23 outline. D is the body along the rows (Y), E is the lead tip-to-tip span (X) and E1 is the body
 * width (X). Variant is 3 (TO-236), 5 or 6 (MO-178). Every row is mixed: A2 is a modelling choice, the split of a
 * printed overall height. The bends are not on the row; they are one estimated value for every outline.
 */
export interface SotSpec {
  size: string;
  variant: number;
  d: number;
  e: number;
  e1: number;
  pitch: number;
  b: number;
  c: number;
  l: number;
  a1: number;
  a2: number;
  a: number;
  flag: "cited" | "mixed" | "estimated";
  note: string;
}

/**
 * The SOT-23 outlines the family names. The editable numbers below are the sot-23-5 row. The bends are SOT_BEND on
 * every outline. The body is a box: the mold draft is not modelled. Pin 1 is the top left. SOT-23-5 puts pin 4 at
 * the bottom right and pin 5 at the top right (MO-178), not the other way round.
 */
export const SOT_SPECS: readonly SotSpec[] = [
  {
    size: "sot-23-3",
    variant: 3,
    d: 2.9,
    e: 2.4,
    e1: 1.3,
    pitch: 0.95,
    b: 0.44,
    c: 0.14,
    l: 0.43,
    a1: 0.06,
    a2: 0.94,
    a: 1,
    flag: "mixed",
    note: "mixed: D 2.90, E 2.40, E1 1.30, b 0.44, c 0.14, L 0.43, A1 0.06 and A 1.00 are nominals of onsemi CASE 318 issue AV (318.pdf p.1); Nexperia SOT23 TO-236AB (SOT23.pdf p.1–2) gives the same body; e 0.95 is basic and the end-to-end is 1.90; A2 0.94 is estimated so A1 + A2 is the nominal A; gauge plane 0.25",
  },
  {
    size: "sot-23-5",
    variant: 5,
    d: 2.9,
    e: 2.8,
    e1: 1.6,
    pitch: 0.95,
    b: 0.4,
    c: 0.15,
    l: 0.45,
    a1: 0.075,
    a2: 1.1,
    a: 1.175,
    flag: "mixed",
    note: "mixed: D 2.90, E 2.80, E1 1.60, b 0.40, c 0.15, L 0.45 and A1 0.075 are midpoints of TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178); e 0.95 is basic; A 1.175 is the midpoint of 0.90–1.45 and A2 1.10 is the estimated split so A1 + A2 is that midpoint; gauge plane 0.25",
  },
  {
    size: "sot-23-6",
    variant: 6,
    d: 2.9,
    e: 2.8,
    e1: 1.6,
    pitch: 0.95,
    b: 0.375,
    c: 0.15,
    l: 0.45,
    a1: 0.075,
    a2: 1.1,
    a: 1.175,
    flag: "mixed",
    note: "mixed: the body, the span, the pitch and the heights are the SOT-23-5, TI DBV0006A (mpds026q.pdf p.1, JEDEC MO-178); b 0.375 is the midpoint of 0.25–0.50; A2 1.10 is the estimated split; gauge plane 0.25",
  },
];

/** A length as the recipe writes it: 1 is 1.0, 0.375 stays 0.375. */
const sotNum = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(value));

/** The comment the recipe quotes for one outline, so a test can see the row was copied whole. */
export function sotSpecLine(row: SotSpec): string {
  return `// sot23 ${row.size} ${row.variant} ${sotNum(row.d)} ${sotNum(row.e)} ${sotNum(row.e1)} ${sotNum(row.pitch)} ${sotNum(row.b)} ${sotNum(row.c)} ${sotNum(row.l)} ${sotNum(row.a1)} ${sotNum(row.a2)} ${sotNum(row.a)} ${row.flag} ${row.note}`;
}

const SOT_COMMENT = SOT_SPECS.map((row) => sotSpecLine(row)).join("\n");
const SOT_DIMS = SOT_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some(Outline { variant: ${row.variant}, d: ${sotNum(row.d)}, e: ${sotNum(row.e)}, e1: ${sotNum(row.e1)}, pitch: ${sotNum(row.pitch)}, b: ${sotNum(row.b)}, c: ${sotNum(row.c)}, l: ${sotNum(row.l)}, a1: ${sotNum(row.a1)}, a2: ${sotNum(row.a2)}, a: ${sotNum(row.a)} });\n    }`).join("\n");
const SOT_SOURCE = SOT_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some((${rustQuote(row.flag)}, ${rustQuote(row.note)}));\n    }`).join("\n");

const SOT_READS = namedDimensions(SOT_SPECS, "sot-23-5", {
  "sot-23-3": { source: "onsemi CASE 318 issue AV (318.pdf p.1)",
    limits: { D: 0.10, E: 0.30, E1: 0.10, e: 0, b: [-0.07, 0.06], c: 0.06, L: [-0.13, 0.12], A1: [-0.05, 0.04], A2: null, A: 0.12 } },
  "sot-23-6": { source: "TI DBV0006A (mpds026q.pdf p.1)",
    limits: { D: 0.15, E: 0.20, E1: 0.15, e: 0, b: 0.125, c: 0.07, L: 0.15, A1: 0.075, A2: null, A: 0.275 } },
});

const SOT_BODY = String.raw`//! kicad: smd
use lime_recipe::kicad::{self, BodyBox, GullWing, LRef, Lead, MouldedBody, Package, PadType, Pin1Mark, Role};
use lime_recipe::{Json, Session};

// Outlines (mm). Each line is one SOT_SPECS row. A cited value is a printed nominal or the middle of a printed
// range. A2 is estimated on every row: it is the split of a printed overall height. The body is a box.
${SOT_COMMENT}
// sot23 gauge 0.25 the JEDEC gauge plane, printed on the SOT-23 side views
// sot23 R ${SOT_BEND} estimated: 0.10 mm leaves under 0.05 mm of shoulder on the SOT-23-3 span, so the bends are ${SOT_BEND} mm. No cited drawing prints a minimum lead bend above 0.06: CASE 318 issue AV has no R (0.25 in Detail A is the gauge plane), Nexperia SOT23 has no R, and TI DBV (R0.05) is the land corner. The shoulder is not shortened.
// sot23 R1 ${SOT_BEND} estimated: the lower bend, the same choice as R. The shoulder is not shortened.
// sot23 z_exit estimated: A1 + A2/2; no drawing prints where the lead leaves the body
// sot23 mould draft unmodelled; the body is a box of height A2 standing on the standoff A1
// sot23 theta 0: phase 1 builds a flat foot; the drawings allow a foot angle

/// One named outline. D is along Y, E is the tip-to-tip span along X, E1 is the body along X.
struct Outline {
    variant: u32,
    d: f64,
    e: f64,
    e1: f64,
    pitch: f64,
    b: f64,
    c: f64,
    l: f64,
    a1: f64,
    a2: f64,
    a: f64,
}

/// The outline for a named size, or none when the size is custom or unknown.
fn sot_dims(size: &str) -> Option<Outline> {
${SOT_DIMS}
    None
}

/// The row's provenance: cited, mixed or estimated, and the note that says why.
fn sot_source(size: &str) -> Option<(&'static str, &'static str)> {
${SOT_SOURCE}
    None
}

/// Where a pad or a site sits, for the variant sentence: top left, bottom right, or the middle of a side.
fn corner(x: f64, y: f64, pitch: f64) -> &'static str {
    let mid = y.abs() < pitch * 0.45;
    if x >= 0.0 {
        if mid {
            "right"
        } else if y > 0.0 {
            "top right"
        } else {
            "bottom right"
        }
    } else if mid {
        "left"
    } else if y > 0.0 {
        "top left"
    } else {
        "bottom left"
    }
}

${SOT_READS}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the top left. SOT-23-5 has pin 4 at the bottom right.").get();
    let size = s.choice("size", &["sot-23-3", "sot-23-5", "sot-23-6", "custom"], "sot-23-5").label("Size").help("sot-23-5 is the default, JEDEC MO-178, five leads. sot-23-3 is TO-236, three leads. sot-23-6 is MO-178 with six leads. custom reads the variant and the numbers below.").get();
    let variant_in = s.count("variant", 5).range(3, 6).label("Variant").help("3, 5 or 6 leads. Ignored unless size is custom. 4 is not a SOT-23.").get();
    let d_in = dimension(&s, &size, "D", 2.9, s.number("D", 2.9).range(1.5, 6.0).step(0.01).unit("mm").label("Body length D").help("Ignored unless size is custom. Body length along the pin rows. The default is the SOT-23-5 midpoint, 2.90 mm, of 2.75–3.05 mm.").source("mid of 2.75–3.05, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.15, 0.15));
    let e_in = dimension(&s, &size, "E", 2.8, s.number("E", 2.8).range(1.8, 6.0).step(0.01).unit("mm").label("Span E").help("Ignored unless size is custom. Lead tip to lead tip, across the body. The default is the SOT-23-5 midpoint, 2.80 mm, of 2.6–3.0 mm.").source("mid of 2.6–3.0, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.2, 0.2));
    let e1_in = dimension(&s, &size, "E1", 1.6, s.number("E1", 1.6).range(0.8, 4.0).step(0.01).unit("mm").label("Body width E1").help("Ignored unless size is custom. Moulded body width, inside the lead span. The default is the SOT-23-5 midpoint, 1.60 mm, of 1.45–1.75 mm.").source("mid of 1.45–1.75, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.15, 0.15));
    let pitch_in = dimension(&s, &size, "e", 0.95, s.number("e", 0.95).range(0.5, 1.5).step(0.01).unit("mm").label("Pitch e").help("Ignored unless size is custom. The SOT-23 pitch is basic. On the 3-pin part the end-to-end of the two outer pins is 1.90 mm.").source("BSC, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(0.0, 0.0));
    let b_in = dimension(&s, &size, "b", 0.4, s.number("b", 0.4).range(0.1, 0.8).step(0.005).unit("mm").label("Lead width b").help("Ignored unless size is custom. The default is the middle of the SOT-23-5 range, 0.3–0.5 mm. SOT-23-6 is 0.375 mm, the middle of 0.25–0.50 mm.").source("mid of 0.3–0.5, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.1, 0.1));
    let c_in = dimension(&s, &size, "c", 0.15, s.number("c", 0.15).range(0.05, 0.35).step(0.005).unit("mm").label("Lead thickness c").help("Ignored unless size is custom. The default is the middle of the SOT-23-5 range, 0.08–0.22 mm.").source("mid of 0.08–0.22, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.07, 0.07));
    let l_in = dimension(&s, &size, "L", 0.45, s.number("L", 0.45).range(0.1, 1.2).step(0.005).unit("mm").label("Foot length L").help("Ignored unless size is custom. Measured as l_ref says. The default is the middle of the SOT-23-5 range, 0.3–0.6 mm, at the gauge plane.").source("mid of 0.3–0.6, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.15, 0.15));
    let l_ref = s.choice("l_ref", &["gauge", "tip"], "gauge").label("Foot length L measured at").help("gauge measures L from the lead tip back to the 0.25 mm JEDEC gauge plane, which is how these drawings print L. tip is the length of the flat foot on the board; the lead check calls that flat.").get();
    let a1_in = dimension(&s, &size, "A1", 0.075, s.number("A1", 0.075).range(0.0, 0.4).step(0.005).unit("mm").label("Standoff A1").help("Ignored unless size is custom. The body bottom above the board. The default is the middle of the SOT-23-5 range, 0.00–0.15 mm.").source("mid of 0.00–0.15, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.075, 0.075));
    let a2_in = dimension(&s, &size, "A2", 1.1, s.number("A2", 1.1).range(0.4, 1.8).step(0.01).unit("mm").label("Body height A2").help("Ignored unless size is custom. Moulded body thickness. The SOT-23-5 drawing prints A from 0.90 to 1.45 and no split. 1.10 mm with the midpoint A1 of 0.075 makes A1 + A2 the midpoint of A, 1.175. A modelling choice.").estimated());
    let a_in = dimension(&s, &size, "A", 1.175, s.number("A", 1.175).range(0.5, 2.2).step(0.005).unit("mm").label("Overall height A").help("Ignored unless size is custom. It must be A1 + A2 within 0.05 mm. The default is the middle of the SOT-23-5 range, 0.90–1.45 mm.").source("mid of 0.90–1.45, TI DBV0005A (mpds018t.pdf p.1, JEDEC MO-178)").tolerance(-0.275, 0.275));
    let r = s.number("R", ${SOT_BEND}).range(0.0, 0.4).step(0.01).unit("mm").label("Upper bend R").help("Inside radius of the bend where the lead leaves the body. 0.10 mm leaves under 0.05 mm of shoulder on the SOT-23-3 span, so this is 0.06 mm, the largest bend that still forms. No cited drawing prints a minimum lead bend above 0.06 mm: CASE 318 issue AV has no R (the 0.25 in Detail A is the gauge plane), Nexperia SOT23 has no R, and TI DBV (R0.05) is the land-pattern corner. The shoulder is not shortened. A modelling choice.").estimated().get();
    let r1 = s.number("R1", ${SOT_BEND}).range(0.0, 0.4).step(0.01).unit("mm").label("Lower bend R1").help("Inside radius of the bend into the foot. The same modelling choice as R, 0.06 mm, on every outline. The shoulder is not shortened.").estimated().get();
    let plating = s.choice("plating", &["tin", "gold"], "tin").label("Plating").help("Tin or gold leads. A finish colour, not a dimension on the drawings.").get();

    let mut variant = variant_in;
    let mut d = d_in;
    let mut span = e_in;
    let mut e1 = e1_in;
    let mut pitch = pitch_in;
    let mut b = b_in;
    let mut c = c_in;
    let mut l = l_in;
    let mut a1 = a1_in;
    let mut a2 = a2_in;
    let mut a = a_in;
    // A named size's numbers are the table's, so the run says whether that row is cited. Custom keeps "custom":
    // the number params already carry their own source. R, R1 and l_ref stay the params on every outline.
    let mut dims_flag = "custom";
    let mut dims_note = "custom";
    if size != "custom" {
        match sot_dims(&size) {
            Some(o) => {
                variant = o.variant;
                d = o.d;
                span = o.e;
                e1 = o.e1;
                pitch = o.pitch;
                b = o.b;
                c = o.c;
                l = o.l;
                a1 = o.a1;
                a2 = o.a2;
                a = o.a;
            }
            None => s.refuse(&format!("No SOT-23 size {}.", size)),
        }
        match sot_source(&size) {
            Some((flag, note)) => {
                dims_flag = flag;
                dims_note = note;
            }
            None => s.refuse(&format!("No source for a {}.", size)),
        }
    }
    if variant != 3 && variant != 5 && variant != 6 {
        s.refuse(&format!("{variant} is not a SOT-23 variant; use 3, 5 or 6."));
    }
    // The pitch pattern is three positions even when a pin is missing (SOT-23-3, SOT-23-5), so the row is checked
    // as three leads along D.
    if let Err(why) = kicad::check_row(3, pitch, b, d, 0.1, "leads") {
        s.refuse(&why);
    }
    if let Err(why) = kicad::check_heights(a, a1, a2) {
        s.refuse(&why);
    }
    let z_exit = a1 + 0.5 * a2;
    let role = if plating == "gold" { Role::LeadGold } else { Role::LeadTin };
    let measured = if l_ref == "tip" { LRef::Flat } else { LRef::Gauge };
    let wing = GullWing {
        b,
        c,
        l,
        l_ref: measured,
        gauge: 0.25,
        r,
        r1,
        z_exit,
        theta: 0.0,
        role,
    };
    if let Err(why) = kicad::check_gull_wing(&wing, span, e1, a1, a2, pitch) {
        s.refuse(&why);
    }

    // Declarations and the outline checks end here. The body is the root. A gull-wing lead does not pocket it.
    // The pin-1 seat does, and it is known before the body exists.
    s.mesh_at_end();
    let fp = s.footprint().unwrap();
    let body_box = BodyBox { dx: e1, dy: d };
    // The site row is the lead tip, where these lands are centred. SOT-23-3 and SOT-23-5 have more pins on the
    // left than the right, so a row at the body edge would shift the mean of (pad − site) off the anchor.
    let sites = match kicad::sot23_sites(variant, pitch, 0.5 * span) {
        Some(v) => v,
        None => s.refuse(&format!("{variant} is not a SOT-23 variant; use 3, 5 or 6.")),
    };
    let label = format!("SOT-23-{variant}");
    let jedec = if variant == 3 { "TO-236" } else { "MO-178" };
    for site in sites.iter() {
        for pad in fp.pads.iter() {
            if pad.pad_type == PadType::Smd && pad.number == site.number {
                let got = corner(pad.at[0], pad.at[1], pitch);
                let want = corner(site.at[0], site.at[1], pitch);
                if got != want {
                    s.refuse(&format!("{label} pad {} is at the {got}; {label} has pin {} at the {want} ({jedec}). Check the variant.", pad.number, site.number));
                }
            }
        }
    }
    let fit = match kicad::match_pads(&fp, &body_box, &sites, pitch) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    if let Some(pad) = fit.ep.as_ref() {
        s.refuse(&format!("The footprint has an exposed pad (pad {}) but a SOT-23 has none.", pad.number));
    }
    let lead = Lead::GullWing(wing);
    let mut pockets = match kicad::terminal_pockets(&fp, &sites, pitch, &lead, &body_box, a1, None) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    match kicad::pin1_pocket(&Pin1Mark::new(), d, e1, a1 + a2) {
        Ok(Some(pocket)) => pockets.push(pocket),
        Ok(None) => {}
        Err(why) => s.refuse(&why),
    }
    let body = kicad::moulded_body(&mut s, &MouldedBody {
        d, e1, a1, a2, a, pockets, role: Role::EpoxyBlack,
    }).unwrap();
    let package = Package { body: body_box, span: [span, d], a1, a2, pitch };
    let leads = kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &lead, None).unwrap();
    let mut parts = 1.0 + leads.len() as f64;
    match kicad::pin1_mark(&mut s, &Pin1Mark::new(), d, e1, a1 + a2).unwrap() {
        Some((mark, at)) => {
            kicad::attach(&mut s, &mark, "centre", &body.part, &at).unwrap();
            parts += 1.0;
        }
        None => {}
    }
    s.done_with(&body.part, Json::obj().set("family", "sot23").set("size", size.as_str()).set("variant", variant as f64).set("pins", variant as f64).set("parts", parts).set("D", d).set("E", span).set("E1", e1).set("e", pitch).set("b", b).set("c", c).set("L", l).set("l_ref", l_ref.as_str()).set("A", a).set("A1", a1).set("A2", a2).set("R", r).set("R1", r1).set("z_exit", z_exit).set("plating", plating.as_str()).set("dims", dims_flag).set("source", dims_note));
}
`;

/**
 * One cited or estimated quad gull-wing outline. D and E are the lead tip-to-tip spans (Y and X). D1 and E1 are the
 * body. D2 and E2 are 0 when the outline has no exposed pad. A is the modelled overall height, A1 + A2, which the
 * drawing's A maximum sits above. Every row is mixed: that overall height is the sum, and the 64-pin lead thickness
 * is a modelling choice.
 */
export interface QfpSpec {
  size: string;
  pins: number;
  d: number;
  e: number;
  d1: number;
  e1: number;
  pitch: number;
  b: number;
  c: number;
  l: number;
  a1: number;
  a2: number;
  a: number;
  d2: number;
  e2: number;
  flag: "cited" | "mixed" | "estimated";
  note: string;
}

/**
 * The LQFP outlines the family names. The editable numbers below are the lqfp-64 row, except the bend radii, the
 * lead exit and the pin-1 dot, which are estimated and apply to every outline. The body is a box: the mold draft is
 * not modelled. JEDEC MS-026 square outlines have the same lead count on every side and no exposed pad.
 */
export const QFP_SPECS: readonly QfpSpec[] = [
  {
    size: "lqfp-48",
    pins: 48,
    d: 9,
    e: 9,
    d1: 7,
    e1: 7,
    pitch: 0.5,
    b: 0.22,
    c: 0.145,
    l: 0.6,
    a1: 0.1,
    a2: 1.4,
    a: 1.5,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: D and E 9.00 BSC, D1 and E1 7.00 BSC, e 0.50 BSC, b 0.22, L 0.60, A1 0.10 and A2 1.40 are Renesas Q48.7x7A (MS-026 BBC) nominals; c 0.145 is the printed nominal of Renesas PLQP0048KF-A (Q48.7x7A prints 0.09–0.20 with plating and no nominal); A 1.50 is A1 + A2, under the printed A maximum 1.60; gauge plane 0.25; no exposed pad",
  },
  {
    size: "lqfp-64",
    pins: 64,
    d: 12,
    e: 12,
    d1: 10,
    e1: 10,
    pitch: 0.5,
    b: 0.22,
    c: 0.127,
    l: 0.6,
    a1: 0.1,
    a2: 1.4,
    a: 1.5,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: D and E 12.00, D1 and E1 10.00, e 0.50 BSC, b 0.22, L 0.60 and A2 1.40 are Renesas Q64.10x10A (MS-026 ACD) nominals, and ADI ST-64-2 (MS-026 BCD) agrees on the 12.00 mm span and the 10.00 mm body; A1 0.10 is the midpoint of Renesas's 0.05–0.15; c 0.127 is estimated, the 5 mil leadframe, inside the printed base-metal range 0.09–0.16; A 1.50 is A1 + A2, under the printed A maximum 1.60; gauge plane 0.25; no exposed pad",
  },
  {
    size: "lqfp-100",
    pins: 100,
    d: 16,
    e: 16,
    d1: 14,
    e1: 14,
    pitch: 0.5,
    b: 0.22,
    c: 0.15,
    l: 0.6,
    a1: 0.1,
    a2: 1.4,
    a: 1.5,
    d2: 0,
    e2: 0,
    flag: "mixed",
    note: "mixed: D and E 16.00, D1 and E1 14.00, e 0.50 BSC, b 0.22, L 0.60 and A2 1.40 are ADI ST-100-1 (MS-026 BED) nominals, and NXP SOT407-1 and Microchip C04-21007 agree; A1 0.10 is the midpoint of 0.05–0.15; c 0.15 is Microchip C04-21007's printed nominal; A 1.50 is A1 + A2, under the printed A maximum 1.60; gauge plane 0.25; no exposed pad",
  },
];

/** A length as the recipe writes it: 12 is 12.0, 0.127 stays 0.127. */
const qfpNum = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(value));

/** The comment the recipe quotes for one outline, so a test can see the row was copied whole. */
export function qfpSpecLine(row: QfpSpec): string {
  return `// qfp ${row.size} ${row.pins} ${qfpNum(row.d)} ${qfpNum(row.e)} ${qfpNum(row.d1)} ${qfpNum(row.e1)} ${qfpNum(row.pitch)} ${qfpNum(row.b)} ${qfpNum(row.c)} ${qfpNum(row.l)} ${qfpNum(row.a1)} ${qfpNum(row.a2)} ${qfpNum(row.a)} ${qfpNum(row.d2)} ${qfpNum(row.e2)} ${row.flag} ${row.note}`;
}

const QFP_COMMENT = QFP_SPECS.map((row) => qfpSpecLine(row)).join("\n");
const QFP_DIMS = QFP_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some(Outline { pins: ${row.pins}, d: ${qfpNum(row.d)}, e: ${qfpNum(row.e)}, d1: ${qfpNum(row.d1)}, e1: ${qfpNum(row.e1)}, pitch: ${qfpNum(row.pitch)}, b: ${qfpNum(row.b)}, c: ${qfpNum(row.c)}, l: ${qfpNum(row.l)}, a1: ${qfpNum(row.a1)}, a2: ${qfpNum(row.a2)}, a: ${qfpNum(row.a)}, d2: ${qfpNum(row.d2)}, e2: ${qfpNum(row.e2)} });\n    }`).join("\n");
const QFP_SOURCE = QFP_SPECS.map((row) => `    if size == "${row.size}" {\n        return Some((${rustQuote(row.flag)}, ${rustQuote(row.note)}));\n    }`).join("\n");

const QFP_READS = namedDimensions(QFP_SPECS, "lqfp-64", {
  "lqfp-48": { source: "Renesas Q48.7x7A (MS-026 BBC)", sources: { c: "Renesas PLQP0048KF-A" },
    limits: { D: 0, E: 0, D1: 0, E1: 0, e: 0, b: 0.05, c: [-0.045, 0.055], L: 0.15, A1: 0.05, A2: 0.05, A: null, z_exit: null, D2: null, E2: null } },
  "lqfp-100": { source: "ADI ST-100-1 (MS-026 BED)", sources: { c: "Microchip C04-21007" },
    limits: { D: 0.20, E: 0.20, D1: 0.20, E1: 0.20, e: 0, b: 0.05, c: [-0.06, 0.05], L: 0.15, A1: 0.05, A2: 0.05, A: null, z_exit: null, D2: null, E2: null } },
});

const QFP_BODY = String.raw`//! kicad: smd
use lime_recipe::kicad::{self, BodyBox, ExposedPad, GullWing, LRef, Lead, MouldedBody, Package, Pin1Mark, Role};
use lime_recipe::{Json, Session};

// Outlines (mm). Each line is one QFP_SPECS row. A cited value is a printed nominal or the middle of a printed
// range. A is A1 + A2 on every row: the drawings print an overall maximum and no nominal for that sum. The body is a box.
${QFP_COMMENT}
// qfp gauge 0.25 the JEDEC gauge plane, printed on the LQFP side views
// qfp R 0.08 estimated: Renesas prints R 0.08 minimum and no nominal; 0.08 is that minimum
// qfp R1 0.08 estimated: the lower bend, the same choice as R; Microchip C04-21007 prints R1 0.08 minimum
// qfp z_exit estimated: A1 + A2/2; no drawing prints where the lead leaves the body
// qfp mark_dia 0 estimated: 0 uses a quarter of the smaller body side, held between 0.20 and 1.00 mm
// qfp mark_inset 0 estimated: 0 places the centre one diameter in from the top-left corner
// qfp mould draft unmodelled; the body is a box of height A2 standing on the standoff A1
// qfp theta 0: phase 1 builds a flat foot; the drawings allow a foot angle up to 7 degrees

/// One named outline. D and E are tip-to-tip along Y and X. D1 and E1 are the body.
struct Outline {
    pins: u32,
    d: f64,
    e: f64,
    d1: f64,
    e1: f64,
    pitch: f64,
    b: f64,
    c: f64,
    l: f64,
    a1: f64,
    a2: f64,
    a: f64,
    d2: f64,
    e2: f64,
}

/// The outline for a named size, or none when the size is custom or unknown.
fn qfp_dims(size: &str) -> Option<Outline> {
${QFP_DIMS}
    None
}

/// The row's provenance: cited, mixed or estimated, and the note that says why.
fn qfp_source(size: &str) -> Option<(&'static str, &'static str)> {
${QFP_SOURCE}
    None
}

${QFP_READS}

fn main() {
    let mut s = Session::start();
    let _footprint = s.text("footprint", "").label("Footprint").help("A .kicad_mod in the workspace, or give pads. Pin 1 is the top left.").get();
    let size = s.choice("size", &["lqfp-48", "lqfp-64", "lqfp-100", "custom"], "lqfp-64").label("Size").help("lqfp-64 is the 10 mm body on a 12 mm span, 64 leads at 0.50 mm. lqfp-48 is the 7 mm body, 48 leads. lqfp-100 is the 14 mm body, 100 leads. custom reads the numbers below. Each side has the same number of leads.").get();
    let pins_in = s.count("pins", 64).range(4, 256).label("Pins").help("Signal pins, a multiple of 4 from 4 to 256, the same count on every side. The exposed pad is not counted. Ignored unless size is custom.").get();
    let npx_in = s.count("npx", 16).range(1, 64).label("Pins on top and bottom").help("Ignored unless size is custom. Leads on each of the top and bottom sides. An LQFP uses the same count as the left and right.").get();
    let npy_in = s.count("npy", 16).range(1, 64).label("Pins on left and right").help("Ignored unless size is custom. Leads on each of the left and right sides.").get();
    let d_in = dimension(&s, &size, "D", 12.0, s.number("D", 12.0).range(4.0, 40.0).step(0.01).unit("mm").label("Span D").help("Ignored unless size is custom. Lead tip to lead tip along Y. The default is the LQFP-64 nominal, 12.00 mm. ADI ST-64-2's range is 11.80–12.20 mm.").source("nominal, Renesas Q64.10x10A (MS-026 ACD); the ±0.20 is ADI ST-64-2 (MS-026 BCD)").tolerance(-0.20, 0.20));
    let e_in = dimension(&s, &size, "E", 12.0, s.number("E", 12.0).range(4.0, 40.0).step(0.01).unit("mm").label("Span E").help("Ignored unless size is custom. Lead tip to lead tip along X. The default is the LQFP-64 nominal, 12.00 mm.").source("nominal, Renesas Q64.10x10A (MS-026 ACD); the ±0.20 is ADI ST-64-2 (MS-026 BCD)").tolerance(-0.20, 0.20));
    let d1_in = dimension(&s, &size, "D1", 10.0, s.number("D1", 10.0).range(2.0, 36.0).step(0.01).unit("mm").label("Body length D1").help("Ignored unless size is custom. Moulded body along Y, inside the lead span. The default is the LQFP-64 nominal, 10.00 mm.").source("nominal, Renesas Q64.10x10A (MS-026 ACD); the ±0.20 is ADI ST-64-2 (MS-026 BCD)").tolerance(-0.20, 0.20));
    let e1_in = dimension(&s, &size, "E1", 10.0, s.number("E1", 10.0).range(2.0, 36.0).step(0.01).unit("mm").label("Body width E1").help("Ignored unless size is custom. Moulded body along X, inside the lead span. The default is the LQFP-64 nominal, 10.00 mm.").source("nominal, Renesas Q64.10x10A (MS-026 ACD); the ±0.20 is ADI ST-64-2 (MS-026 BCD)").tolerance(-0.20, 0.20));
    let pitch_in = dimension(&s, &size, "e", 0.5, s.number("e", 0.5).range(0.3, 1.0).step(0.01).unit("mm").label("Pitch e").help("Ignored unless size is custom. The LQFP-64 pitch is basic.").source("BSC, Renesas Q64.10x10A (MS-026 ACD)").tolerance(0.0, 0.0));
    let b_in = dimension(&s, &size, "b", 0.22, s.number("b", 0.22).range(0.1, 0.8).step(0.005).unit("mm").label("Lead width b").help("Ignored unless size is custom. The LQFP-64 nominal.").source("nominal, Renesas Q64.10x10A (MS-026 ACD)").tolerance(-0.05, 0.05));
    let c_in = dimension(&s, &size, "c", 0.127, s.number("c", 0.127).range(0.08, 0.35).step(0.001).unit("mm").label("Lead thickness c").help("Ignored unless size is custom. The 5 mil leadframe, 0.127 mm, inside Renesas Q64.10x10A's base-metal range 0.09–0.16. The drawing prints no nominal. LQFP-100 uses Microchip's printed 0.15 mm.").estimated());
    let l_in = dimension(&s, &size, "L", 0.6, s.number("L", 0.6).range(0.2, 1.5).step(0.005).unit("mm").label("Foot length L").help("Ignored unless size is custom. Measured as l_ref says. The default is the LQFP-64 nominal, 0.60 mm, at the gauge plane.").source("nominal, Renesas Q64.10x10A (MS-026 ACD), at the 0.25 mm gauge plane").tolerance(-0.15, 0.15));
    let l_ref = s.choice("l_ref", &["gauge", "flat"], "gauge").label("Foot length L measured at").help("gauge measures L from the tip back to the 0.25 mm JEDEC gauge plane, which is how these drawings print L. flat is the length of the foot on the board.").get();
    let a1_in = dimension(&s, &size, "A1", 0.1, s.number("A1", 0.1).range(0.0, 0.25).step(0.005).unit("mm").label("Standoff A1").help("Ignored unless size is custom. The body bottom above the board. The default is the middle of the LQFP-64 range, 0.05–0.15 mm.").source("mid of 0.05–0.15, Renesas Q64.10x10A (MS-026 ACD)").tolerance(-0.05, 0.05));
    let a2_in = dimension(&s, &size, "A2", 1.4, s.number("A2", 1.4).range(0.4, 2.0).step(0.01).unit("mm").label("Body height A2").help("Ignored unless size is custom. Moulded body thickness. The LQFP-64 nominal is 1.40 mm.").source("nominal, Renesas Q64.10x10A (MS-026 ACD)").tolerance(-0.05, 0.05));
    let a_in = dimension(&s, &size, "A", 1.5, s.number("A", 1.5).range(0.5, 2.5).step(0.005).unit("mm").label("Overall height A").help("Ignored unless size is custom. It must be A1 + A2 within 0.05 mm. The LQFP-64 drawing's maximum is 1.60 mm; this default is A1 0.10 plus A2 1.40, which is 1.50 and under that maximum.").estimated());
    let r = s.number("R", 0.08).range(0.0, 0.5).step(0.01).unit("mm").label("Upper bend R").help("Inside radius of the bend where the lead leaves the body. Renesas prints 0.08 mm minimum and no nominal. 0.08 mm is that minimum. A modelling choice, and it applies to every outline.").estimated().get();
    let r1 = s.number("R1", 0.08).range(0.0, 0.5).step(0.01).unit("mm").label("Lower bend R1").help("Inside radius of the bend into the foot. The same modelling choice as R, 0.08 mm, on every outline. Microchip C04-21007 prints R1 0.08 mm minimum.").estimated().get();
    let z_in = dimension(&s, &size, "z_exit", 0.8, s.number("z_exit", 0.8).range(0.0, 2.0).step(0.005).unit("mm").label("Lead exit z_exit").help("Ignored unless size is custom. The lead's centreline height where it leaves the body. 0 uses A1 + A2/2. The default, 0.80 mm, is that height on the LQFP-64. No drawing prints it.").estimated());
    let d2_in = dimension(&s, &size, "D2", 0.0, s.number("D2", 0.0).range(0.0, 32.0).step(0.01).unit("mm").label("Exposed pad D2").help("Ignored unless size is custom. Exposed pad along Y. 0, with E2, is no exposed pad. The MS-026 outlines here have none.").estimated());
    let e2_in = dimension(&s, &size, "E2", 0.0, s.number("E2", 0.0).range(0.0, 32.0).step(0.01).unit("mm").label("Exposed pad E2").help("Ignored unless size is custom. Exposed pad along X. 0, with D2, is no exposed pad.").estimated());
    let mark_dia = s.number("mark_dia", 0.0).range(0.0, 1.5).step(0.01).unit("mm").label("Pin-1 dot").help("Diameter of the pin-1 dot. 0 uses a quarter of the smaller body side, held between 0.20 and 1.00 mm. The drawings show a dot and print no diameter. A modelling choice, on every outline.").estimated().get();
    let mark_inset = s.number("mark_inset", 0.0).range(0.0, 5.0).step(0.01).unit("mm").label("Pin-1 inset").help("How far the pin-1 dot's centre sits in from the top-left corner. 0 places it one diameter in. A smaller inset hangs the dot off the edge. A modelling choice, on every outline.").estimated().get();
    let plating = s.choice("plating", &["tin", "gold"], "tin").label("Plating").help("Tin or gold leads and exposed pad. A finish colour, not a dimension on the drawings.").get();

    let mut pins = pins_in;
    let mut npx = npx_in;
    let mut npy = npy_in;
    let mut span_d = d_in;
    let mut span_e = e_in;
    let mut d1 = d1_in;
    let mut e1 = e1_in;
    let mut pitch = pitch_in;
    let mut b = b_in;
    let mut c = c_in;
    let mut l = l_in;
    let mut a1 = a1_in;
    let mut a2 = a2_in;
    let mut a = a_in;
    let mut d2 = d2_in;
    let mut e2 = e2_in;
    let mut z_exit = z_in;
    // A named size's numbers are the table's, so the run says whether that row is cited. Custom keeps "custom":
    // the number params already carry their own source. R, R1, l_ref and the pin-1 dot stay the params on every outline.
    let mut dims_flag = "custom";
    let mut dims_note = "custom";
    if size != "custom" {
        match qfp_dims(&size) {
            Some(o) => {
                pins = o.pins;
                npx = o.pins / 4;
                npy = o.pins / 4;
                span_d = o.d;
                span_e = o.e;
                d1 = o.d1;
                e1 = o.e1;
                pitch = o.pitch;
                b = o.b;
                c = o.c;
                l = o.l;
                a1 = o.a1;
                a2 = o.a2;
                a = o.a;
                d2 = o.d2;
                e2 = o.e2;
                z_exit = o.a1 + 0.5 * o.a2;
            }
            None => s.refuse(&format!("No LQFP size {}.", size)),
        }
        match qfp_source(&size) {
            Some((flag, note)) => {
                dims_flag = flag;
                dims_note = note;
            }
            None => s.refuse(&format!("No source for a {}.", size)),
        }
    }
    if z_exit <= 0.0 {
        z_exit = a1 + 0.5 * a2;
    }
    if npx != npy {
        s.refuse(&format!("{npx} leads on the top and bottom and {npy} on the left and right: an LQFP has the same number of leads on every side."));
    }
    if let Err(why) = kicad::check_quad_counts(pins, npx, npy) {
        s.refuse(&why);
    }
    if let Err(why) = kicad::check_row(npy, pitch, b, d1, 0.1, "leads") {
        s.refuse(&why);
    }
    if let Err(why) = kicad::check_row(npx, pitch, b, e1, 0.1, "leads") {
        s.refuse(&why);
    }
    if let Err(why) = kicad::check_heights(a, a1, a2) {
        s.refuse(&why);
    }
    if (d2 > 0.0) != (e2 > 0.0) {
        s.refuse(&format!("The exposed pad is {} by {} mm. Set both D2 and E2, or set both to 0 for no exposed pad.", kicad::mm(e2), kicad::mm(d2)));
    }
    if d2 > 0.0 {
        if let Err(why) = kicad::check_exposed_pad_gull(d2, e2, d1, e1) {
            s.refuse(&why);
        }
    }
    let role = if plating == "gold" { Role::LeadGold } else { Role::LeadTin };
    let measured = if l_ref == "flat" { LRef::Flat } else { LRef::Gauge };
    let wing = GullWing {
        b,
        c,
        l,
        l_ref: measured,
        gauge: 0.25,
        r,
        r1,
        z_exit,
        theta: 0.0,
        role,
    };
    if let Err(why) = kicad::check_gull_wing(&wing, span_e, e1, a1, a2, pitch) {
        s.refuse(&why);
    }
    if let Err(why) = kicad::check_gull_wing(&wing, span_d, d1, a1, a2, pitch) {
        s.refuse(&why);
    }
    let mut mark = Pin1Mark::new();
    if mark_dia > 0.0 {
        mark.dia = mark_dia;
    }
    if mark_inset > 0.0 {
        mark.inset = mark_inset;
    }

    // Declarations and the outline checks end here. The body is the root. A gull-wing lead does not pocket the
    // body. The exposed pad does, when there is one, and the pin-1 seat does: both are known before the body exists,
    // and they are cut in one batch. With no exposed pad the batch is the pin-1 seat alone.
    s.mesh_at_end();
    let fp = s.footprint().unwrap();
    let body_box = BodyBox { dx: e1, dy: d1 };
    let sites = kicad::quad(npx, npy, pitch, pitch, 0.5 * e1, 0.5 * d1);
    let fit = match kicad::match_pads(&fp, &body_box, &sites, pitch) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    if d2 <= 0.0 {
        if let Some(pad) = fit.ep.as_ref() {
            s.refuse(&format!("The footprint has an exposed pad (pad {}) but D2 is 0.", pad.number));
        }
    }
    // The pad stands on the board and enters the body by the lead thickness. The drawings do not print that depth.
    let ep_params = if d2 <= 0.0 {
        None
    } else {
        match fit.ep.as_ref() {
            Some(pad) => Some(ExposedPad { d2, e2, h: a1 + c, at: pad.at, number: pad.number.clone(), role }),
            None => s.refuse("This package has an exposed pad but the footprint has none."),
        }
    };
    let lead = Lead::GullWing(wing);
    let mut pockets = match kicad::terminal_pockets(&fp, &sites, pitch, &lead, &body_box, a1, ep_params.as_ref()) {
        Ok(v) => v,
        Err(why) => s.refuse(&why),
    };
    match kicad::pin1_pocket(&mark, d1, e1, a1 + a2) {
        Ok(Some(pocket)) => pockets.push(pocket),
        Ok(None) => {}
        Err(why) => s.refuse(&why),
    }
    let body = kicad::moulded_body(&mut s, &MouldedBody {
        d: d1, e1, a1, a2, a, pockets, role: Role::EpoxyBlack,
    }).unwrap();
    let package = Package { body: body_box, span: [span_e, span_d], a1, a2, pitch };
    let leads = kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &lead, ep_params.as_ref()).unwrap();
    let mut parts = 1.0 + leads.len() as f64;
    match kicad::pin1_mark(&mut s, &mark, d1, e1, a1 + a2).unwrap() {
        Some((dot, at)) => {
            kicad::attach(&mut s, &dot, "centre", &body.part, &at).unwrap();
            parts += 1.0;
        }
        None => {}
    }
    s.done_with(&body.part, Json::obj().set("family", "qfp").set("size", size.as_str()).set("pins", pins as f64).set("parts", parts).set("D", span_d).set("E", span_e).set("D1", d1).set("E1", e1).set("e", pitch).set("b", b).set("c", c).set("L", l).set("l_ref", l_ref.as_str()).set("A", a).set("A1", a1).set("A2", a2).set("R", r).set("R1", r1).set("z_exit", z_exit).set("D2", d2).set("E2", e2).set("mark_dia", mark_dia).set("mark_inset", mark_inset).set("plating", plating.as_str()).set("dims", dims_flag).set("source", dims_note));
}
`;

export interface ShippedSource {
  id: string;
  /** The family can build without a file or typed pads. The host still checks any supplied footprint. */
  optionalFootprint?: boolean;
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
    version: 2,
    body: CHIP_BODY,
    description: "A two-terminal chip, EIA 0201 to 2512: resistor, capacitor or inductor, on its footprint with pin 1 on the left.",
  },
  {
    id: QFN_DFN,
    title: "No-lead IC (QFN, DFN)",
    version: 3,
    body: QFN_BODY,
    description: "A QFN, DFN, TQFN, WSON or SOT-583 on its footprint: quad or dual terminals, an optional exposed pad, and a pin-1 dot.",
  },
  {
    id: SOIC_TSOP,
    title: "Gull-wing IC (SOIC, TSSOP)",
    version: 3,
    body: SOIC_BODY,
    description: "A gull-wing dual-row IC on its footprint: SOIC, TSSOP, HTSSOP, VSSOP or HVSSOP, with or without an exposed pad, and a pin-1 dot.",
  },
  {
    id: SOT23,
    title: "SOT-23",
    version: 3,
    body: SOT_BODY,
    description: "A SOT-23 on its footprint: 3, 5 or 6 gull-wing leads, pin 1 at the top left, and a pin-1 dot.",
  },
  {
    id: QFP,
    title: "Gull-wing quad IC (LQFP)",
    version: 2,
    body: QFP_BODY,
    description: "A gull-wing quad IC on its footprint: LQFP, with or without an exposed pad, and a pin-1 dot.",
  },
  {
    id: DIODE_SMD,
    optionalFootprint: true,
    title: "Moulded diode",
    version: 1,
    body: DIODE_BODY,
    description: "SOD-523, SOD-323, SOD-123, SOD-123F or SMA/SMB/SMC with a flush band at cathode 1, K or C, or an unmarked bidirectional TVS.",
  },
];

const RECORD = KICAD_RECORD as ShippedRecord;

/** The panel lists built-ins. MCP can also run user code with the same id, so it checks the actual body hash. */
export function optionalFootprint(id: string, sha256?: string): boolean {
  return KICAD_SOURCES.some(row => row.id === id && row.optionalFootprint)
    && (sha256 === undefined || RECORD[id]?.sha256 === sha256);
}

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
