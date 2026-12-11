#!/usr/bin/env node
/**
 * Hand-made KiCad 10 footprints for Lime Slice's phase 1 package tests.
 *
 * Writes eight `.kicad_mod` files beside this script. The text matches
 * `SW_Lime_4Lead.kicad_mod`: version 20241229, generator "hand", an F.CrtYd
 * rectangle, `(attr smd)`, and a `(model …)` entry at offset 0, scale 1,
 * rotate 0. Nothing here is copied from a footprint library.
 *
 *   node mcp/fixtures/kicad/generate.mjs
 *
 * Body nominals are the generic JEDEC / EIA figures named below (the same
 * figures the phase 1 families use). A land is that nominal plus the fillet
 * goals in this file, then rounded to 0.001 mm. The courtyard is 0.25 mm
 * outside the body and the pads, pushed out to the next 0.01 mm.
 *
 * Pin 1 is the top-left pad in footprint view (IPC-7351: top is −y). Numbering
 * runs counter-clockwise seen from above, the same picture in the footprint
 * because footprint +y points down the screen:
 *   chip     pin 1 at −X, pin 2 at +X
 *   dual     left side top to bottom, then the right side bottom to top
 *   quad     left side down, bottom side left to right, right side up, top side right to left
 *   SOT-23-5 left side 1, 2, 3 top to bottom; pin 4 bottom-right; pin 5 top-right
 *
 * `src/kicad-footprint.ts` does not classify an exposed pad. It stores the pad
 * number string as the file writes it. The thermal pad is numbered one past
 * the signal pins (17 on a 16-pin part, 57 on the 56-pin part), which is how
 * KiCad numbers it, and how the phase 1 picture names "Pin 17". The pad sits
 * on the origin, inside the body, so a check that finds the exposed pad by
 * where it sits still finds it.
 *
 * Exposed-pad lands, and where the size comes from:
 *   QFN-16:   1.70 × 1.70. The cited package pad is 1.68 mm. 1.70 is the phase 1
 *             nominal for this MO-220 class body, and it stays.
 *   TQFN-56:  Microchip drawing C04-224A. The package exposed pad is 5.10 mm
 *             nominal (5.00 to 5.20). That drawing's recommended land prints a
 *             centre pad of 5.20 × 5.20 (X2 and Y2), and the land here is 5.20.
 *   HTSSOP-16: 3.00 × 3.00. The phase 1 nominals do not fix D2 and E2 for
 *             MO-153, so this square is not taken from a vendor land. It sits
 *             inside the 4.40 × 5.00 mm body (0.70 mm clear on X, 1.00 mm on Y).
 *
 * Nominals (mm)
 *   0603 resistor, EIA 1608:           L 1.60, W 0.80, terminal band 0.30
 *   1206 capacitor, EIA 3216:          L 3.20, W 1.60, terminal band 0.50
 *   QFN-16, JEDEC MO-220 class, 3×3:   body 3.00 × 3.00, pitch 0.50, 4 per side,
 *                                      terminal b 0.25, L 0.40, exposed land 1.70 × 1.70
 *   TQFN-56, 8×8, pitch 0.50:          body 8.00 × 8.00, 14 per side, same terminal
 *                                      b 0.25 and L 0.40, exposed land 5.20 × 5.20
 *   SOIC-8, JEDEC MS-012 AA:           D 4.90, E 6.00, E1 3.90, pitch 1.27,
 *                                      b 0.41, c 0.20, L 0.835, R1 0.10, gauge 0.25
 *   HTSSOP-16, JEDEC MO-153:           D 5.00, E 6.40, E1 4.40, pitch 0.65,
 *                                      b 0.25, c 0.15, L 0.60, R1 0.10, gauge 0.25,
 *                                      exposed land 3.00 × 3.00
 *   LQFP-64, JEDEC MS-026, 10×10:      D 12.0, E 12.0, D1 10.0, E1 10.0, pitch 0.50,
 *                                      16 per side, b 0.22, c 0.127, L 0.60, R1 0.08, gauge 0.25
 *   SOT-23-5, JEDEC MO-178:            D 2.90, E 2.80, E1 1.60, pitch 0.95,
 *                                      b 0.40, c 0.15, L 0.45, R1 0.10, gauge 0.25
 *
 * Fillet goals (mm), nominal, applied on top of those figures:
 *   chip:    toe 0.35 past the body end, heel 0.05 past the inner end of the band, side 0.05
 *   no-lead: toe 0.30 past the body edge, heel 0.05 past the inner end of the terminal,
 *            pad width = b (the 0.50 mm pitch keeps a 0.25 mm gap)
 *   gull:    toe 0.40 past the tip (E/2), heel 0.20 past the inner end of the flat foot,
 *            side 0.05, except LQFP where side is 0.04 so the pad is 0.30 on a 0.50 mm pitch
 *   The flat foot is JEDEC L measured at the 0.25 mm gauge plane:
 *     ro = R1 + c,  Δg = sqrt(ro² − (ro − gauge)²) when gauge < ro, else ro,
 *     foot = L − Δg, tip at E/2.
 */

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = dirname(fileURLToPath(import.meta.url));

const CHIP_TOE = 0.35;
const CHIP_HEEL = 0.05;
const CHIP_SIDE = 0.05;
const NOLEAD_TOE = 0.30;
const NOLEAD_HEEL = 0.05;
const GULL_TOE = 0.40;
const GULL_HEEL = 0.20;
const GULL_SIDE = 0.05;
const GULL_SIDE_FINE = 0.04;
const GAUGE = 0.25;
const COURTYARD = 0.25;

/** Millimetres as written: 0.001 mm, with binary noise trimmed, never "-0". */
function fmt(value) {
  const trimmed = Math.round(value * 1e9) / 1e9;
  const rounded = Math.round(trimmed * 1000) / 1000;
  if (Object.is(rounded, -0) || rounded === 0) return "0";
  return String(rounded);
}

function mm(value) {
  return Number(fmt(value));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function assertNear(label, got, want, tol) {
  if (Math.abs(got - want) > tol) fail(`${label}: got ${got}, want ${want} ± ${tol}`);
}

/**
 * Flat foot of a gull-wing lead, JEDEC L at the gauge plane.
 * Returns the unrounded foot length and the pad length, centre and width.
 */
function gullLand({ E, b, c, L, r1, side }) {
  const ro = r1 + c;
  const dg = GAUGE < ro ? Math.sqrt(ro * ro - (ro - GAUGE) ** 2) : ro;
  const foot = L - dg;
  const tip = E / 2;
  const footInner = tip - foot;
  const padOuter = tip + GULL_TOE;
  const padInner = footInner - GULL_HEEL;
  return {
    foot,
    length: mm(padOuter - padInner),
    center: mm((padOuter + padInner) / 2),
    width: mm(b + 2 * side),
  };
}

/** Centres along a side, most negative first (top, in footprint view, for a vertical side). */
function offsets(n, pitch) {
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(mm((i - (n - 1) / 2) * pitch));
  return out;
}

function chipPads(center, length, width) {
  return [
    { number: "1", x: mm(-center), y: 0, w: length, h: width },
    { number: "2", x: mm(center), y: 0, w: length, h: width },
  ];
}

/** Left side top to bottom, then right side bottom to top. */
function dualPads(nSide, pitch, center, length, width) {
  const at = offsets(nSide, pitch);
  const pads = [];
  for (let i = 0; i < nSide; i += 1) {
    pads.push({ number: String(i + 1), x: mm(-center), y: at[i], w: length, h: width });
  }
  for (let i = 0; i < nSide; i += 1) {
    pads.push({ number: String(nSide + i + 1), x: mm(center), y: at[nSide - 1 - i], w: length, h: width });
  }
  return pads;
}

/** Left down, bottom left to right, right up, top right to left. */
function quadPads(n, pitch, center, length, width) {
  const at = offsets(n, pitch);
  const pads = [];
  for (let i = 0; i < n; i += 1) {
    pads.push({ number: String(i + 1), x: mm(-center), y: at[i], w: length, h: width });
  }
  for (let i = 0; i < n; i += 1) {
    pads.push({ number: String(n + i + 1), x: at[i], y: mm(center), w: width, h: length });
  }
  for (let i = 0; i < n; i += 1) {
    pads.push({ number: String(2 * n + i + 1), x: mm(center), y: at[n - 1 - i], w: length, h: width });
  }
  for (let i = 0; i < n; i += 1) {
    pads.push({ number: String(3 * n + i + 1), x: at[n - 1 - i], y: mm(-center), w: width, h: length });
  }
  return pads;
}

function exposedPad(number, e2, d2) {
  return { number: String(number), x: 0, y: 0, w: mm(e2), h: mm(d2), rect: true, ep: true };
}

function chipLand(L, W, band) {
  return {
    length: mm(band + CHIP_TOE + CHIP_HEEL),
    width: mm(W + 2 * CHIP_SIDE),
    center: mm((L - band + CHIP_TOE - CHIP_HEEL) / 2),
  };
}

function noLeadLand(body, terminalL, b) {
  const half = body / 2;
  const padOuter = half + NOLEAD_TOE;
  const padInner = half - terminalL - NOLEAD_HEEL;
  return {
    length: mm(padOuter - padInner),
    center: mm((padOuter + padInner) / 2),
    width: mm(b),
  };
}

function courtyardOf(pads, bodyX, bodyY) {
  let maxX = bodyX / 2;
  let maxY = bodyY / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + pad.w / 2);
    maxY = Math.max(maxY, Math.abs(pad.y) + pad.h / 2);
  }
  const ceil01 = (value) => Math.ceil(value * 100 - 1e-9) / 100;
  return { x: ceil01(maxX + COURTYARD), y: ceil01(maxY + COURTYARD) };
}

function intervalsOverlap(a0, a1, b0, b1) {
  return Math.min(a1, b1) - Math.max(a0, b0) > 1e-6;
}

function check(fp) {
  const numbers = fp.pads.map((pad) => pad.number);
  if (new Set(numbers).size !== numbers.length) fail(`${fp.name}: duplicate pad number`);
  const signals = fp.pads.filter((pad) => !pad.ep);
  if (fp.ep) {
    const ep = fp.pads.at(-1);
    const want = String(signals.length + 1);
    if (!ep?.ep || ep.number !== want) fail(`${fp.name}: exposed pad is not numbered ${want}`);
    if (ep.x !== 0 || ep.y !== 0) fail(`${fp.name}: exposed pad is not on the origin`);
    if (ep.w / 2 >= fp.bodyX / 2 - 0.05 || ep.h / 2 >= fp.bodyY / 2 - 0.05) {
      fail(`${fp.name}: exposed pad is not inside the body`);
    }
  } else if (fp.pads.some((pad) => pad.ep)) {
    fail(`${fp.name}: unexpected exposed pad`);
  }
  // The anchor is the body centre: the signal pads' box (the exposed pad left out) is centred on 0, 0.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pad of signals) {
    minX = Math.min(minX, pad.x - pad.w / 2);
    maxX = Math.max(maxX, pad.x + pad.w / 2);
    minY = Math.min(minY, pad.y - pad.h / 2);
    maxY = Math.max(maxY, pad.y + pad.h / 2);
  }
  assertNear(`${fp.name} pad-box centre x`, (minX + maxX) / 2, 0, 1e-6);
  assertNear(`${fp.name} pad-box centre y`, (minY + maxY) / 2, 0, 1e-6);

  const pin1 = fp.pads[0];
  if (pin1.number !== "1") fail(`${fp.name}: first pad is not pin 1`);
  if (!(pin1.x < 0)) fail(`${fp.name}: pin 1 is not on the left`);
  if (fp.chip) {
    if (pin1.y !== 0 || fp.pads[1].y !== 0 || fp.pads[1].x !== -pin1.x) fail(`${fp.name}: chip pads are not ±X`);
  }
  // Pin 1 is the top pad of the left column (the most negative y among the most negative x).
  const leftX = Math.min(...signals.map((pad) => pad.x));
  const leftCol = signals.filter((pad) => Math.abs(pad.x - leftX) < 1e-6);
  const topOfLeft = leftCol.reduce((best, pad) => (pad.y < best.y ? pad : best));
  if (topOfLeft.number !== "1") fail(`${fp.name}: pin 1 is not the top of the left column`);

  for (let i = 0; i < fp.pads.length; i += 1) {
    for (let j = i + 1; j < fp.pads.length; j += 1) {
      const a = fp.pads[i];
      const b = fp.pads[j];
      const overlap =
        intervalsOverlap(a.x - a.w / 2, a.x + a.w / 2, b.x - b.w / 2, b.x + b.w / 2) &&
        intervalsOverlap(a.y - a.h / 2, a.y + a.h / 2, b.y - b.h / 2, b.y + b.h / 2);
      if (overlap) fail(`${fp.name}: pad ${a.number} overlaps pad ${b.number}`);
    }
  }
  for (const pad of fp.pads) {
    const pastX = Math.abs(pad.x) + pad.w / 2 + COURTYARD - 1e-6 > fp.cyX;
    const pastY = Math.abs(pad.y) + pad.h / 2 + COURTYARD - 1e-6 > fp.cyY;
    if (pastX || pastY) fail(`${fp.name}: pad ${pad.number} is outside the courtyard`);
  }
  if (!fp.descr.startsWith("Hand-made test footprint") || !fp.descr.endsWith("Not from KiCad's libraries.")) {
    fail(`${fp.name}: description does not match the hand-made sentence`);
  }
}

function render(fp) {
  const lines = [];
  lines.push(`(footprint "${fp.name}"`);
  lines.push(`\t(version 20241229)`);
  lines.push(`\t(generator "hand")`);
  lines.push(`\t(layer "F.Cu")`);
  lines.push(`\t(descr "${fp.descr}")`);
  lines.push(`\t(attr smd)`);
  lines.push(`\t(fp_text reference "REF**" (at 0 ${fmt(-fp.cyY - 1)}) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))`);
  const x = fmt(fp.cyX);
  const y = fmt(fp.cyY);
  lines.push(`\t(fp_line (start -${x} -${y}) (end ${x} -${y}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`);
  lines.push(`\t(fp_line (start ${x} -${y}) (end ${x} ${y}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`);
  lines.push(`\t(fp_line (start ${x} ${y}) (end -${x} ${y}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`);
  lines.push(`\t(fp_line (start -${x} ${y}) (end -${x} -${y}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`);
  const bx = fmt(fp.bodyX / 2);
  const by = fmt(fp.bodyY / 2);
  lines.push(`\t(fp_rect (start -${bx} -${by}) (end ${bx} ${by}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`);
  // A short chamfer in the top-left corner of the body, so pin 1 is visible on the fab layer.
  const mark = mm(Math.min(0.6, fp.bodyX / 4, fp.bodyY / 4));
  lines.push(`\t(fp_line (start -${bx} ${fmt(-fp.bodyY / 2 + mark)}) (end ${fmt(-fp.bodyX / 2 + mark)} -${by}) (stroke (width 0.1) (type solid)) (layer "F.Fab"))`);
  for (const pad of fp.pads) {
    const shape = pad.rect ? "rect" : "roundrect";
    const ratio = pad.rect ? "" : " (roundrect_rratio 0.25)";
    lines.push(`\t(pad "${pad.number}" smd ${shape} (at ${fmt(pad.x)} ${fmt(pad.y)}) (size ${fmt(pad.w)} ${fmt(pad.h)}) (layers "F.Cu" "F.Paste" "F.Mask")${ratio})`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${fp.name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  return `${lines.join("\n")}\n`;
}

function finish(fp) {
  const court = courtyardOf(fp.pads, fp.bodyX, fp.bodyY);
  fp.cyX = court.x;
  fp.cyY = court.y;
  check(fp);
  return fp;
}

const descr = (what) => `Hand-made test footprint for Lime Slice's KiCad model check: ${what}. Not from KiCad's libraries.`;

const r0603 = chipLand(1.6, 0.8, 0.3);
const c1206 = chipLand(3.2, 1.6, 0.5);
const qfn16 = noLeadLand(3, 0.4, 0.25);
const tqfn56 = noLeadLand(8, 0.4, 0.25);
const soic = gullLand({ E: 6, b: 0.41, c: 0.2, L: 0.835, r1: 0.1, side: GULL_SIDE });
const htssop = gullLand({ E: 6.4, b: 0.25, c: 0.15, L: 0.6, r1: 0.1, side: GULL_SIDE });
const lqfp = gullLand({ E: 12, b: 0.22, c: 0.127, L: 0.6, r1: 0.08, side: GULL_SIDE_FINE });
const sot = gullLand({ E: 2.8, b: 0.4, c: 0.15, L: 0.45, r1: 0.1, side: GULL_SIDE });

// The phase 1 note gives SOIC foot 0.539 mm and LQFP foot 0.393 mm at this gauge.
assertNear("SOIC-8 flat foot", soic.foot, 0.539, 0.001);
assertNear("LQFP-64 flat foot", lqfp.foot, 0.393, 1e-9);

const footprints = [
  finish({
    name: "R_Lime_0603",
    descr: descr("0603 (1608 metric) chip resistor, two SMD pads"),
    chip: true,
    bodyX: 1.6,
    bodyY: 0.8,
    pads: chipPads(r0603.center, r0603.length, r0603.width),
  }),
  finish({
    name: "C_Lime_1206",
    descr: descr("1206 (3216 metric) chip capacitor, two SMD pads"),
    chip: true,
    bodyX: 3.2,
    bodyY: 1.6,
    pads: chipPads(c1206.center, c1206.length, c1206.width),
  }),
  finish({
    name: "QFN_Lime_16_3x3_EP",
    descr: descr("16-pin 3×3 mm QFN, 0.5 mm pitch, exposed pad 17"),
    ep: true,
    bodyX: 3,
    bodyY: 3,
    pads: [...quadPads(4, 0.5, qfn16.center, qfn16.length, qfn16.width), exposedPad(17, 1.7, 1.7)],
  }),
  finish({
    name: "TQFN_Lime_56_8x8_EP",
    descr: descr("56-pin 8×8 mm TQFN, 0.5 mm pitch, exposed pad 57"),
    ep: true,
    bodyX: 8,
    bodyY: 8,
    pads: [...quadPads(14, 0.5, tqfn56.center, tqfn56.length, tqfn56.width), exposedPad(57, 5.2, 5.2)],
  }),
  finish({
    name: "SOIC_Lime_8",
    descr: descr("8-pin narrow SOIC, MS-012 AA, 1.27 mm pitch"),
    bodyX: 3.9,
    bodyY: 4.9,
    pads: dualPads(4, 1.27, soic.center, soic.length, soic.width),
  }),
  finish({
    name: "HTSSOP_Lime_16_EP",
    descr: descr("16-pin HTSSOP, MO-153, 0.65 mm pitch, exposed pad 17"),
    ep: true,
    bodyX: 4.4,
    bodyY: 5,
    pads: [...dualPads(8, 0.65, htssop.center, htssop.length, htssop.width), exposedPad(17, 3, 3)],
  }),
  finish({
    name: "LQFP_Lime_64_10x10",
    descr: descr("64-pin LQFP, 10×10 mm body, 0.5 mm pitch"),
    bodyX: 10,
    bodyY: 10,
    pads: quadPads(16, 0.5, lqfp.center, lqfp.length, lqfp.width),
  }),
  finish({
    name: "SOT23_Lime_5",
    descr: descr("5-pin SOT-23-5, MO-178, 0.95 mm pitch"),
    bodyX: 1.6,
    bodyY: 2.9,
    // Pitch 0.95: pins 1, 2, 3 on the left at y −0.95, 0, +0.95; pin 4 bottom-right; pin 5 top-right.
    pads: [
      { number: "1", x: mm(-sot.center), y: mm(-0.95), w: sot.length, h: sot.width },
      { number: "2", x: mm(-sot.center), y: 0, w: sot.length, h: sot.width },
      { number: "3", x: mm(-sot.center), y: mm(0.95), w: sot.length, h: sot.width },
      { number: "4", x: mm(sot.center), y: mm(0.95), w: sot.length, h: sot.width },
      { number: "5", x: mm(sot.center), y: mm(-0.95), w: sot.length, h: sot.width },
    ],
  }),
];

const summary = [];
for (const fp of footprints) {
  const text = render(fp);
  writeFileSync(join(outDir, `${fp.name}.kicad_mod`), text);
  const signals = fp.pads.filter((pad) => !pad.ep);
  summary.push({
    file: `${fp.name}.kicad_mod`,
    pads: fp.pads.length,
    signals: signals.length,
    ep: fp.pads.find((pad) => pad.ep)?.number ?? null,
    courtyard: [fp.cyX, fp.cyY],
    pin1: [fp.pads[0].x, fp.pads[0].y],
    pad: [fp.pads[0].w, fp.pads[0].h],
  });
}

console.log(JSON.stringify(summary, null, 2));
