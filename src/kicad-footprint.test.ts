/**
 * The `.kicad_mod` reader (docs/plan-kicad-parts.md, milestone 7, D14) on hand-made footprints (mcp/fixtures/kicad,
 * written for this test, not copied from KiCad's libraries): an SMD four-pad one and a THT two-pin one parse to the
 * right pads, holes, kind, courtyard and model entry, with every point in the model's frame (y negated, R8); a
 * back-only footprint and a file over 2 MiB are refused. No kernel.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

import { FOOTPRINT_MAX_BYTES, readFootprint, typedPads, type KicadFootprint } from "./kicad-footprint.ts";

const fixture = (name: string) => readFileSync(new URL(`../mcp/fixtures/kicad/${name}`, import.meta.url), "utf8");
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;
const nearXY = (a: readonly number[], b: readonly number[], tol = 1e-9) => near(a[0]!, b[0]!, tol) && near(a[1]!, b[1]!, tol);

// --- SMD: four pads, asymmetric in y; the paste-only pad is not a pad a lead lands on.
const smd = readFootprint(fixture("SW_Lime_4Lead.kicad_mod")) as KicadFootprint;
assert.ok(!("reason" in smd), JSON.stringify(smd));
assert.equal(smd.name, "SW_Lime_4Lead");
assert.equal(smd.attr, "smd", "(attr smd) is read");
assert.equal(smd.kind, "smd");
assert.deepEqual(smd.pads.map((pad) => pad.number), ["1", "2", "3", "4"], "four copper pads; the paste-only pad is left out");
assert.ok(smd.pads.every((pad) => pad.type === "smd" && pad.shape === "roundrect" && pad.drill === undefined));
// R8: footprint (x, y) is model (x, −y); the footprint's own numbers are kept for sentences.
assert.deepEqual(smd.pads.map((pad) => pad.fp), [[-3, -2], [3, -2], [3, 1.5], [-3, 1.5]], "the footprint's numbers");
assert.deepEqual(smd.pads.map((pad) => pad.at), [[-3, 2], [3, 2], [3, -1.5], [-3, -1.5]], "model frame: y negated, once");
const pad1 = smd.pads[0]!;
assert.deepEqual(pad1.size, [1.4, 1]);
const xs = pad1.corners.map((c) => c[0]);
const ys = pad1.corners.map((c) => c[1]);
assert.ok(near(Math.min(...xs), -3.7) && near(Math.max(...xs), -2.3) && near(Math.min(...ys), 1.5) && near(Math.max(...ys), 2.5), `pad 1's outline in the model's frame: ${JSON.stringify(pad1.corners)}`);
// The courtyard: four lines joined into one closed outline, in the model's frame.
assert.ok(smd.courtyard && smd.courtyard.length === 4, JSON.stringify(smd.courtyard));
const cx = smd.courtyard!.map((p) => p[0]);
const cy = smd.courtyard!.map((p) => p[1]);
assert.ok(near(Math.min(...cx), -4.2) && near(Math.max(...cx), 4.2) && near(Math.min(...cy), -3) && near(Math.max(...cy), 3), "the courtyard box");
assert.deepEqual(smd.models, [{ path: "${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/SW_Lime_4Lead.step", offset: [0, 0, 0], scale: [1, 1, 1], rotate: [0, 0, 0] }], "the model entry");
assert.deepEqual(smd.warnings, [], "nothing misread");

// --- THT: two plated holes and a mounting hole.
const tht = readFootprint(fixture("THT_Lime_2Pin.kicad_mod")) as KicadFootprint;
assert.ok(!("reason" in tht), JSON.stringify(tht));
assert.equal(tht.attr, "tht", "(attr through_hole) is read");
assert.equal(tht.kind, "tht");
assert.deepEqual(tht.pads.map((pad) => [pad.number, pad.type]), [["1", "thru_hole"], ["2", "thru_hole"], ["", "np_thru_hole"]]);
assert.equal(tht.pads[0]!.drill, 0.8, "pin 1's hole");
assert.equal(tht.pads[1]!.drill, 0.8, "an oval hole's smaller width");
assert.ok(nearXY(tht.pads[1]!.hole!, [2.54, 0]), "pin 2's hole centre");
assert.equal(tht.pads[1]!.radius, 0.8, "a circle pad has a radius, not corners");
assert.equal(tht.pads[1]!.angle, 90);
assert.ok(nearXY(tht.pads[2]!.at, [1.27, 1]), "the mounting hole, y negated");
assert.ok(tht.courtyard && tht.courtyard.length === 4, "an fp_rect courtyard");
assert.deepEqual(tht.models[0], { path: "${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/THT_Lime_2Pin.wrl", offset: [0, 0, 0.5], scale: [1, 1, 1], rotate: [0, 0, 90] });

// --- A pad's angle turns its outline in the footprint's numbers (counter-clockwise on KiCad's screen), then y is negated.
const turned = readFootprint(`(footprint "T" (attr smd) (pad "1" smd rect (at 1 2 90) (size 2 1) (layers "F.Cu")))`) as KicadFootprint;
const tx = turned.pads[0]!.corners.map((c) => c[0]);
const ty = turned.pads[0]!.corners.map((c) => c[1]);
assert.ok(near(Math.max(...tx) - Math.min(...tx), 1, 1e-9) && near(Math.max(...ty) - Math.min(...ty), 2, 1e-9), "a 2 × 1 pad at 90° is 1 wide and 2 tall");
assert.ok(near((Math.max(...ty) + Math.min(...ty)) / 2, -2, 1e-9), "its centre at model y −2");

// --- The sign of an angle that is not a quarter turn (plan section 12), pinned against KiCad 10 itself: `kicad-cli fp
// export svg` of a 4 × 1 pad at (0 0 30) plots these corners, in the footprint's numbers about the pad's centre.
const kicadPlot: [number, number][] = [[-1.482051, 1.433013], [-1.982051, 0.566987], [1.482051, -1.433013], [1.982051, -0.566987]];
const at30 = readFootprint(`(footprint "A30" (attr smd) (pad "1" smd rect (at 0 0 30) (size 4 1) (layers "F.Cu")))`) as KicadFootprint;
const ours = at30.pads[0]!.corners.map(([x, y]) => [x, -y] as [number, number]);
assert.ok(kicadPlot.every((p) => ours.some((q) => nearXY(p, q, 1e-5))), `a 30° pad's corners as KiCad plots them: ${JSON.stringify(ours)}`);

// --- Older files: (module …), and an fp_arc courtyard by centre and angle.
const old = readFootprint(`(module R_Old (layer F.Cu) (attr smd)
  (fp_arc (start 0 0) (end 2 0) (angle 180) (layer F.CrtYd))
  (fp_line (start -2 0) (end 2 0) (layer F.CrtYd))
  (pad 1 smd rect (at -1 0) (size 1 1) (layers F.Cu F.Paste F.Mask))
  (pad 2 smd rect (at 1 0) (size 1 1) (layers F.Cu F.Paste F.Mask))
  (model R_Old.wrl (at (xyz 0 0 0.1)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))`) as KicadFootprint;
assert.ok(!("reason" in old), JSON.stringify(old));
assert.equal(old.pads.length, 2);
assert.ok(old.courtyard && old.courtyard.length > 4, "the arc and its chord join into one outline");
assert.ok(near(old.models[0]!.offset[2], 2.54, 1e-9), "a KiCad 5 (at …) offset is in inches");

// --- Refused: a footprint on the back, one with back pads only, and a file over 2 MiB.
const back = readFootprint(`(footprint "B" (layer "B.Cu") (attr smd) (pad "1" smd rect (at 0 0) (size 1 1) (layers "B.Cu")))`);
assert.ok("reason" in back && /on the back \(B\.Cu\)/.test(back.reason), JSON.stringify(back));
const backPads = readFootprint(`(footprint "BP" (layer "F.Cu") (attr smd) (pad "1" smd rect (at 0 0) (size 1 1) (layers "B.Cu" "B.Mask")) (pad "2" smd rect (at 2 0) (size 1 1) (layers "B.Cu")))`);
assert.ok("reason" in backPads && /back copper \(B\.Cu\) only/.test(backPads.reason), JSON.stringify(backPads));
const big = `(footprint "Big" (attr smd) (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu")) (descr "${"x".repeat(FOOTPRINT_MAX_BYTES)}"))`;
const tooBig = readFootprint(big);
assert.ok("reason" in tooBig && /over 2 MiB/.test(tooBig.reason), JSON.stringify(tooBig).slice(0, 200));
assert.ok("reason" in readFootprint("(kicad_pcb)"), "not a footprint");
assert.ok("reason" in readFootprint(`(footprint "Open" (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu"))`), "an unclosed (");

// --- A typed pads list comes through the same negation.
const typed = typedPads([{ number: 1, x: -3, y: -2, w: 1.4, h: 1 }, { x: 0, y: 1, w: 1.6, h: 1.6, drill: 0.8, shape: "circle" }]);
assert.ok(Array.isArray(typed));
assert.deepEqual(typed.map((pad) => pad.at), [[-3, 2], [0, -1]], "typed pads in footprint numbers, negated once");
assert.deepEqual(typed.map((pad) => pad.number), ["1", "2"]);
assert.equal(typed[1]!.type, "thru_hole");
assert.ok("reason" in (typedPads([{ x: 1, y: 2 }]) as object), "a pad without its size is refused");

console.log("kicad-footprint tests passed");
