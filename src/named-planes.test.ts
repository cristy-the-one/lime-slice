/**
 * Workplane axes (docs/plan-kicad-parts.md D9, milestone 5). Each named plane, flipped and not, gives the table's U, V
 * and W through the one turn convention every profile uses (about X, then Y, then Z), and stays right-handed: U × V = W.
 * Flip turns the plane half round V, so U and W reverse and V does not. The sketch's origin planes are the same planes,
 * the reply's echo gives the same axes, and the typed forms that cannot be read are refused with a sentence.
 *
 * Set origin (D7, milestone 3): the pose a step applies moves the point to 0, 0, 0 and then turns about X, Y and Z.
 */
import { applyPose } from "./model-space.ts";
import { setOriginBox, setOriginPose } from "./model-set-origin.ts";
import { planeAxes, planeAxesEcho } from "./modeling/model-calls.ts";
import { originFrame } from "./sketch/frame.ts";
import { axesOf, namedPlaneTurn, planeNameOf, PLANE_NAMES, readNamedPlane, type PlaneName, type Vec3 } from "./workplane.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name} ${JSON.stringify(detail)}`);
}
const near = (a: readonly number[], b: readonly number[], eps = 1e-12) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps);
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const neg = (a: readonly number[]): Vec3 => [-a[0]!, -a[1]!, -a[2]!];

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];

// The plan's table (section 6), written out here as the contract.
const TABLE: Record<PlaneName, { u: Vec3; v: Vec3; w: Vec3 }> = {
  XY: { u: X, v: Y, w: Z },
  XZ: { u: X, v: Z, w: neg(Y) },
  YZ: { u: Y, v: Z, w: X },
};

for (const plane of PLANE_NAMES) {
  for (const flip of [false, true]) {
    const name = `${plane}${flip ? " flipped" : ""}`;
    const turn = namedPlaneTurn(plane, flip);
    const [u, v, w] = axesOf({ source: "global", origin: [0, 0, 0], turn });
    const want = TABLE[plane];
    check(`${name}: U is the table's${flip ? ", reversed" : ""}`, near(u, flip ? neg(want.u) : want.u), { u, turn });
    check(`${name}: V is the table's, flip or not`, near(v, want.v), { v, turn });
    check(`${name}: W is the table's${flip ? ", reversed" : ""}`, near(w, flip ? neg(want.w) : want.w), { w, turn });
    check(`${name}: right-handed, U × V = W`, near(cross(u, v), w), { u, v, w });
    check(`${name}: the turn reads back as this plane`, JSON.stringify(planeNameOf(turn)) === JSON.stringify({ plane, flip }), planeNameOf(turn));
    // The reply's echo (what model_apply and workplane_set answer) gives the same three axes.
    const echoed = planeAxes([1, 2, 3], turn);
    check(`${name}: the echo's u, v and w are these axes`, !!echoed && near(echoed.u, u, 1e-6) && near(echoed.v, v, 1e-6) && near(echoed.w, w, 1e-6), echoed);
    // typed through bake: plane and flip are read as this turn.
    const read = readNamedPlane({ plane, ...(flip ? { flip: true } : {}) });
    check(`${name}: plane and flip read as its turn`, !!read && "turn" in read && near(read.turn, turn), read);
  }
  // The sketch's origin plane of the same name is this plane unflipped.
  const sketch = originFrame(plane);
  check(`${plane}: the sketch's origin plane has the same axes`, near(sketch.u, TABLE[plane].u) && near(sketch.v, TABLE[plane].v) && near(sketch.w, TABLE[plane].w), sketch);
}

// The table's turns, pinned: XZ is the turn the lesson names, and YZ is the one found here.
check("XZ is turn [90, 0, 0]", near(namedPlaneTurn("XZ"), [90, 0, 0]));
check("YZ is turn [90, 0, 90]", near(namedPlaneTurn("YZ"), [90, 0, 90]));
check("XY flipped is turn [0, 180, 0]", near(namedPlaneTurn("XY", true), [0, 180, 0]));
check("a turn that is no named plane reads as none", planeNameOf([30, 0, 0]) === null);

// What cannot be read is refused with one sentence.
const refusal = (spec: Record<string, unknown>) => {
  const read = readNamedPlane(spec);
  return read && "reason" in read ? read.reason : null;
};
check("plane with turn is refused", refusal({ plane: "XZ", turn: [90, 0, 0] }) === "Give plane or turn, not both.");
check("an unknown plane is refused", refusal({ plane: "xz" }) === "plane is XY, XZ or YZ.");
check("flip without a plane is refused", refusal({ flip: true })?.startsWith("flip turns a named plane over") === true);
check("flip that is not true or false is refused", refusal({ plane: "XY", flip: "yes" }) === "flip is true or false.");
check("no plane and no flip is nothing to read", readNamedPlane({ turn: [0, 0, 0] }) === undefined);

// A plane turn's echo: one plane is u, v and w; several sections are planes, each with its w.
const one = planeAxesEcho({ kind: "extrude", origin: [0, 0, 0], turn: [90, 0, 0] });
check("an extrude's echo has u, v and w", near(one.u as number[], X, 1e-6) && near(one.v as number[], Z, 1e-6) && near(one.w as number[], neg(Y), 1e-6), one);
const loft = planeAxesEcho({ kind: "loft", sections: [{ origin: [0, 0, 0], turn: [0, 0, 0] }, { origin: [0, 0, 10], turn: [90, 0, 90] }] });
const planes = loft.planes as { u: number[]; v: number[]; w: number[] }[];
check("a loft's echo lists each section's w", planes.length === 2 && near(planes[1]!.w, X, 1e-6), loft);

// --- Set origin. q = R · (p − point), R about X, then Y, then Z.
const pose = setOriginPose([10, 5, 0], [0, 0, 90]);
check("the new origin goes to 0, 0, 0", near(applyPose(pose, [10, 5, 0]), [0, 0, 0], 1e-12), applyPose(pose, [10, 5, 0]));
check("then the part turns about Z: +X goes to +Y", near(applyPose(pose, [11, 5, 0]), [0, 1, 0], 1e-12), applyPose(pose, [11, 5, 0]));
const both = setOriginPose([0, 0, 0], [90, 0, 90]);
check("[90, 0, 90] takes X to Y, Y to Z, Z to X, as the kernel does", near(applyPose(both, X), Y, 1e-12) && near(applyPose(both, Y), Z, 1e-12) && near(applyPose(both, Z), X, 1e-12));
const box = setOriginBox({ min: [0, 0, 0], max: [20, 10, 6] }, [10, 5, 0], [0, 0, 90]);
check("a box through a step: moved to its base centre and turned", near(box.min, [-5, -10, 0], 1e-9) && near(box.max, [5, 10, 6], 1e-9), box);

if (failed) {
  console.error(`named planes: ${failed} failed`);
  process.exit(1);
}
console.log("named planes: the table, flip, the echo, refusals and set origin's pose ok");
