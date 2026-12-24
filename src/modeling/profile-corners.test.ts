/**
 * Corner radii on profile points (docs/plan-kicad-parts.md section 9, item 5.7): a point [u, v, r] rounds its corner
 * with an arc tangent to both sides, sent as a loop of lines and arcs; a radius that does not fit, or a point with no
 * corner, is refused with a sentence.
 */
import { opWithRoundedCorners, roundedCornersAsLoops, roundedProfileLoop } from "./profile-corners.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${JSON.stringify(detail)}`);
}
const near = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps);

// A 20 x 10 rectangle with its corner at [20, 0] rounded 2 mm.
const loop = roundedProfileLoop([[0, 0], [20, 0, 2], [20, 10], [0, 10]]);
check("a rounded corner makes a loop", !("reason" in loop), loop);
if (!("reason" in loop)) {
  check("it starts on the first point, a sharp corner", near(loop.start, [0, 0]), loop.start);
  const kinds = loop.segments.map((s) => s.kind).join(",");
  check("line, arc, line, line, line back to the start", kinds === "line,arc,line,line,line", kinds);
  const [first, arc] = loop.segments;
  check("the line stops 2 mm short of the corner", near(first!.to, [18, 0]), first);
  check("the arc ends 2 mm up the next side", arc!.kind === "arc" && near(arc!.to, [20, 2]), arc);
  // The arc's centre is [18, 2]; its middle lies at r from it toward the corner.
  const mid = arc!.kind === "arc" ? arc!.through : [0, 0];
  check("the arc passes 2 mm from its centre, toward the corner", near(mid, [18 + Math.SQRT1_2 * 2, 2 - Math.SQRT1_2 * 2]), mid);
  check("and the loop closes on its start", near(loop.segments.at(-1)!.to, loop.start));
}

// Every corner rounded: the loop starts where the first corner's arc begins.
const all = roundedProfileLoop([[0, 0, 1], [10, 0, 1], [10, 10, 1], [0, 10, 1]]);
check("four rounded corners are four arcs and four lines", !("reason" in all) && all.segments.filter((s) => s.kind === "arc").length === 4 && all.segments.filter((s) => s.kind === "line").length === 4, all);
// A closing point that repeats the first is the same corner.
const closed = roundedProfileLoop([[0, 0], [10, 0, 1], [10, 10], [0, 10], [0, 0]]);
check("a repeated first point is not a second corner", !("reason" in closed) && closed.segments.filter((s) => s.kind === "arc").length === 1, closed);
// Two corners that meet exactly leave no zero-length line between them.
const meet = roundedProfileLoop([[0, 0], [4, 0, 2], [4, 4, 2], [0, 4]]);
check("two cut-backs that meet leave no empty line", !("reason" in meet) && meet.segments.every((s, i, list) => {
  const from = i === 0 ? meet.start : list[i - 1]!.to;
  return Math.hypot(s.to[0] - from[0], s.to[1] - from[1]) > 1e-6;
}), meet);

// Refusals.
const big = roundedProfileLoop([[0, 0], [20, 0, 6], [20, 10, 6], [0, 10]]);
check("radii that do not fit their side are refused, saying how much fits", "reason" in big && big.reason === "profile[1]: the corner radius does not fit the side from point 1 to point 2 (10 mm). At most 4 mm fits there, with the corner at its other end as it is.", big);
const straight = roundedProfileLoop([[0, 0], [10, 0, 1], [20, 0], [20, 10], [0, 10]]);
check("a radius on a straight run is refused", "reason" in straight && straight.reason.startsWith("profile[1] has a corner radius but no corner to round"), straight);
const negative = roundedProfileLoop([[0, 0], [10, 0, -1], [10, 10], [0, 10]]);
check("a negative radius is refused", "reason" in negative && negative.reason === "profile[1]: a corner radius is a number of mm, 0 or more.", negative);

// Ops: an extrude's profile becomes loops; a sweep's own profile is left alone; smooth with a radius is refused.
const extrude = opWithRoundedCorners({ kind: "extrude", op: "fuse", depth: 2, profile: [[0, 0], [20, 0, 2], [20, 10], [0, 10]] });
check("an extrude with a radius is sent with loops and no profile", !("reason" in extrude) && Array.isArray((extrude.op as { loops?: unknown }).loops) && (extrude.op as { profile?: unknown }).profile === undefined && extrude.made[0]?.at === "profile", extrude);
const plain = { kind: "extrude", op: "fuse", depth: 2, profile: [[0, 0], [20, 0], [20, 10]] };
const untouched = opWithRoundedCorners(plain);
check("an extrude with no radius is the same object", !("reason" in untouched) && untouched.op === plain && untouched.made.length === 0);
const smooth = opWithRoundedCorners({ kind: "extrude", depth: 2, smooth: true, profile: [[0, 0], [20, 0, 2], [20, 10]] });
check("smooth with a radius is refused", "reason" in smooth && smooth.reason.startsWith("profile: smooth draws a spline"), smooth);
const loft = opWithRoundedCorners({ kind: "loft", sections: [{ origin: [0, 0, 0], radius: 3 }, { origin: [0, 0, 5], profile: [[-2, -2, 0.5], [2, -2, 0.5], [2, 2, 0.5], [-2, 2, 0.5]] }] });
check("a loft section's radii become its loops", !("reason" in loft) && loft.made[0]?.at === "sections.1.profile" && Array.isArray(((loft.op as { sections: { loops?: unknown }[] }).sections[1]!).loops), loft);
const sweep = { kind: "sweep", path: [[0, 0, 0], [0, 0, 10]], profile: [[0, 0], [1, 0], [1, 1]] };
check("a sweep's own profile is left to the schema", (opWithRoundedCorners(sweep) as { op: unknown }).op === sweep);

// A call: model_apply_batch names the op in its list.
const batch = roundedCornersAsLoops("model_apply_batch", { object: "obj_1", ops: [{ kind: "fillet", edges: [1], size: 1 }, { kind: "extrude", depth: 1, profile: [[0, 0], [4, 0, 1], [4, 4], [0, 4]] }] });
check("a batch's rounded op is found at its place", !("reason" in batch) && batch.made.length === 1 && batch.made[0]!.op === 1, batch);
const refused = roundedCornersAsLoops("model_apply_batch", { ops: [{ kind: "extrude", depth: 1, profile: [[0, 0], [4, 0, 3], [4, 4, 3], [0, 4]] }] });
check("a batch's refusal names its op", "reason" in refused && refused.reason.startsWith("ops[0]: profile[1]: the corner radius does not fit"), refused);
// A part started from a feature (2026-12-24: refused as fewer than three points, though the guide offers it).
const square = [[-10, -10, 2], [10, -10, 2], [10, 10, 2], [-10, 10, 2]];
const started = roundedCornersAsLoops("solid_new", { name: "Plate", feature: { kind: "extrude", op: "fuse", depth: 5, profile: square } });
check("a part started from an extrude is rounded", !("reason" in started) && started.made[0]?.at === "profile" && (started.args as { name: string; feature: { loops?: unknown[]; profile?: unknown } }).feature.loops?.length === 1 && (started.args as { name: string }).name === "Plate", started);
const lofted = roundedCornersAsLoops("solid_new", { feature: { kind: "loft", op: "fuse", sections: [{ origin: [0, 0, 0], profile: square }, { origin: [0, 0, 9], profile: square }] } });
check("a part started from a loft is rounded in each section", !("reason" in lofted) && lofted.made.map((row) => row.at).join() === "sections.0.profile,sections.1.profile", lofted);
check("a part started from a primitive is left alone", JSON.stringify(roundedCornersAsLoops("solid_new", { primitive: "box", dx: 1, dy: 1, dz: 1 })) === JSON.stringify({ args: { primitive: "box", dx: 1, dy: 1, dz: 1 }, made: [] }));
check("a tool without ops is left alone", JSON.stringify(roundedCornersAsLoops("plate_list", { x: 1 })) === JSON.stringify({ args: { x: 1 }, made: [] }));

if (failed) {
  console.error(`profile-corners: ${failed} failed`);
  process.exit(1);
}
console.log("profile-corners: all passed");
