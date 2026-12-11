/**
 * The eight synthetic KiCad footprints (mcp/fixtures/kicad, written by generate.mjs from generic JEDEC and EIA
 * nominals, not copied from KiCad's libraries). The reader takes each one with no warning: SMD, a closed courtyard,
 * a model entry at offset 0, scale 1 and rotate 0, the pad count, pin 1 at the top of the left column, and SOT-23-5
 * pin 4 at the bottom right. No kernel.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

import { readFootprint, type KicadFootprint } from "./kicad-footprint.ts";

const fixture = (name: string) => readFileSync(new URL(`../mcp/fixtures/kicad/${name}.kicad_mod`, import.meta.url), "utf8");
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;
const nearXY = (a: readonly number[], b: readonly number[], tol = 1e-9) => near(a[0]!, b[0]!, tol) && near(a[1]!, b[1]!, tol);

type Row = {
  pads: number;
  /** Exposed-pad number, one past the signal pins. */
  ep?: string;
  epSize?: readonly [number, number];
  court: readonly [number, number];
  pin1fp: readonly [number, number];
  chip?: boolean;
  sot?: boolean;
};

const rows: Record<string, Row> = {
  R_Lime_0603: { pads: 2, court: [1.4, 0.7], pin1fp: [-0.8, 0], chip: true },
  C_Lime_1206: { pads: 2, court: [2.2, 1.1], pin1fp: [-1.5, 0], chip: true },
  QFN_Lime_16_3x3_EP: { pads: 17, ep: "17", epSize: [1.7, 1.7], court: [2.05, 2.05], pin1fp: [-1.425, -0.75] },
  TQFN_Lime_56_8x8_EP: { pads: 57, ep: "57", epSize: [5.2, 5.2], court: [4.55, 4.55], pin1fp: [-3.925, -3.25] },
  SOIC_Lime_8: { pads: 8, court: [3.65, 2.7], pin1fp: [-2.83, -1.905] },
  HTSSOP_Lime_16_EP: { pads: 17, ep: "17", epSize: [3, 3], court: [3.85, 2.75], pin1fp: [-3.125, -2.275] },
  LQFP_Lime_64_10x10: { pads: 64, court: [6.66, 6.66], pin1fp: [-5.904, -3.75] },
  SOT23_Lime_5: { pads: 5, court: [2.05, 1.7], pin1fp: [-1.4, -0.95], sot: true },
};

for (const [name, want] of Object.entries(rows)) {
  const read = readFootprint(fixture(name));
  assert.ok(!("reason" in read), `${name}: ${JSON.stringify(read)}`);
  const fp = read as KicadFootprint;
  assert.equal(fp.name, name);
  assert.equal(fp.attr, "smd", `${name}: (attr smd)`);
  assert.equal(fp.kind, "smd", `${name}: kind`);
  assert.deepEqual(fp.warnings, [], `${name}: warnings`);
  assert.equal(fp.pads.length, want.pads, `${name}: pad count`);
  assert.ok(fp.pads.every((pad) => pad.type === "smd" && pad.angle === 0 && pad.drill === undefined), `${name}: a pad is not a plain SMD pad`);

  assert.ok(fp.courtyard && fp.courtyard.length === 4, `${name}: courtyard is not one closed rectangle`);
  const xs = fp.courtyard!.map((p) => p[0]);
  const ys = fp.courtyard!.map((p) => p[1]);
  assert.ok(near(Math.min(...xs), -want.court[0]) && near(Math.max(...xs), want.court[0]), `${name}: courtyard x`);
  assert.ok(near(Math.min(...ys), -want.court[1]) && near(Math.max(...ys), want.court[1]), `${name}: courtyard y`);

  assert.equal(fp.models.length, 1, `${name}: model entries`);
  const model = fp.models[0]!;
  assert.deepEqual(model.offset, [0, 0, 0], `${name}: model offset`);
  assert.deepEqual(model.scale, [1, 1, 1], `${name}: model scale`);
  assert.deepEqual(model.rotate, [0, 0, 0], `${name}: model rotate`);
  assert.ok(model.path.endsWith(`/${name}.step`), `${name}: model path ${model.path}`);

  const pin1 = fp.pads[0]!;
  assert.equal(pin1.number, "1");
  assert.ok(nearXY(pin1.fp, want.pin1fp), `${name}: pin 1 footprint position ${JSON.stringify(pin1.fp)}`);
  assert.ok(nearXY(pin1.at, [pin1.fp[0], -pin1.fp[1]]), `${name}: pin 1 model frame`);

  const signals = fp.pads.filter((pad) => pad.number !== want.ep);
  if (want.chip) {
    const pin2 = fp.pads[1]!;
    assert.equal(pin2.number, "2");
    assert.ok(pin1.fp[0] < 0 && pin1.fp[1] === 0 && pin2.fp[0] === -pin1.fp[0] && pin2.fp[1] === 0, `${name}: pin 1 is not the −X end`);
  } else {
    // Model frame: pin 1 is the top (greatest Y) of the left column (least X).
    const leftX = Math.min(...signals.map((pad) => pad.at[0]));
    const left = signals.filter((pad) => near(pad.at[0], leftX));
    const top = left.reduce((best, pad) => (pad.at[1] > best.at[1] ? pad : best));
    assert.equal(top.number, "1", `${name}: pin 1 is not the top of the left column`);
    assert.ok(pin1.at[0] < 0 && pin1.at[1] > 0, `${name}: pin 1 is not top-left`);
  }

  if (want.ep) {
    const ep = fp.pads.at(-1)!;
    assert.equal(ep.number, want.ep, `${name}: exposed pad number`);
    assert.equal(ep.shape, "rect");
    assert.ok(nearXY(ep.at, [0, 0]) && nearXY(ep.fp, [0, 0]), `${name}: exposed pad is not on the origin`);
    assert.ok(nearXY(ep.size, want.epSize!), `${name}: exposed pad size ${JSON.stringify(ep.size)}`);
    assert.ok(signals.every((pad) => pad.shape === "roundrect"), `${name}: signal pad shape`);
  } else {
    assert.ok(fp.pads.every((pad) => pad.shape === "roundrect"), `${name}: pad shape`);
  }

  if (want.sot) {
    const pin4 = fp.pads.find((pad) => pad.number === "4")!;
    const pin5 = fp.pads.find((pad) => pad.number === "5")!;
    assert.ok(pin4.fp[0] > 0 && pin4.fp[1] > 0, "SOT-23-5 pin 4 is not bottom-right on the footprint");
    assert.ok(pin4.at[0] > 0 && pin4.at[1] < 0, "SOT-23-5 pin 4 is not bottom-right in the model frame");
    assert.ok(pin5.fp[0] > 0 && pin5.fp[1] < 0, "SOT-23-5 pin 5 is not top-right on the footprint");
  }
}

console.log("kicad fixture tests passed");
