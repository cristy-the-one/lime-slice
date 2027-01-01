import assert from "node:assert/strict";
import { memberNamesOf } from "./anim-members.ts";
import { memberFields, type Assembly, type FitKind } from "./assembly.ts";
import { alikeOf, buildAnimation, buildParts, buildSteps, comesFrom, plainName, rowName, sharedName, thereAfter } from "./build-steps.ts";
import { IDENTITY_POSE, relativePose, type Affine } from "./model-space.ts";
import { sampleAnimation, type AnimationFrame } from "./pose-anim.ts";
import { takeApart } from "./take-apart.ts";
import { box, joined, rod, tube, LOOSE_RING } from "./take-apart-shapes.ts";

// docs/plan-build-wins.md, W5: the order "Can it go together?" takes an assembly apart in, turned round, said in words, and
// played with the crossing check on: a build that touches nothing on its way is one a person can do.

type Shape = Float32Array | [Float32Array, Affine];
const mesh = (shape: Shape) => (Array.isArray(shape) ? shape[0] : shape);
const placed = (shape: Shape) => (Array.isArray(shape) ? shape[1] : IDENTITY_POSE);
/** The same shape, turned a quarter about X. */
const quarter = (p: Float32Array) => p.map((_, i) => (i % 3 === 0 ? p[i]! : i % 3 === 1 ? -p[i + 1]! : p[i - 1]!));
const at = (x: number, y: number, z = 0): Affine => ({ m: IDENTITY_POSE.m, t: [x, y, z] });

function build(shapes: Record<string, Shape>, on: Record<string, string> = {}, fits: [string, string, FitKind][] = []) {
  const ids = Object.keys(shapes);
  const parts = ids.map((id) => ({ id, name: id, positions: mesh(shapes[id]!), pose: placed(shapes[id]!) }));
  const known = buildParts(parts);
  const assembly: Assembly = {
    id: "a", name: "A",
    members: ids.map((id, i) => ({ object: id, parent: i === 0 ? null : on[id] ?? ids[0]!, ...memberFields(i === 0 ? placed(shapes[id]!) : relativePose(placed(shapes[on[id] ?? ids[0]!]!), placed(shapes[id]!))) })),
    ...(fits.length ? { fits: fits.map(([a, b, kind]) => ({ a, b, kind })) } : {}),
  };
  const answer = takeApart(parts, { fits: fits.map(([a, b]) => [a, b]), alike: alikeOf(known) });
  return { parts, assembly, answer, steps: buildSteps(answer, assembly, known) };
}
const says = (built: ReturnType<typeof build>) => built.steps!.map((step) => step.text);

const base = box([-20, -20, 0], [20, 20, 5]);
const screwAt: Affine = { m: [0, 0, 1, 0, 1, 0, -1, 0, 0], t: [0, 0, 5] };
const hub = joined(box([3, -8, 0], [9, -1.5, 10]), box([3, 1.5, 0], [9, 8, 10]), box([3, -1.5, 0], [9, 1.5, 3.5]), box([3, -1.5, 6.5], [9, 1.5, 10]), box([-9, -8, 0], [-3, 8, 10]), box([-3, 3, 0], [3, 8, 10]), box([-3, -8, 0], [3, -3, 10]));
const cup = joined(box([-14, -14, -6], [14, 14, -2]), box([-14, -14, -2], [-10, 14, 14]), box([10, -14, -2], [14, 14, 14]), box([-10, 10, -2], [10, 14, 14]), box([-10, -14, -2], [10, -10, 14]), box([-3, -3, -2], [3, 3, 12]));

// The post stands before the ring goes on it, though the ring is as easily pulled off last.
const ring = build(LOOSE_RING);
assert.deepEqual(says(ring), ["Start with Stand.", "Put Dumbbell on Stand, from above.", "Slide Ring onto Stand, from above."]);

// Like parts, one after another, the same way: one step, in the order of their numbers. Another shape is another step.
const screws = build({ Base: base, "Screw 1": [rod(2, 5, 12), at(-10, -10)], "Screw 2": [rod(2, 5, 12), at(10, -10)], Knob: [rod(4, 5, 9), at(0, 0)], "Screw 3": [rod(2, 5, 12), at(10, 10)], "Screw 4": [rod(2, 5, 20), at(-10, 10)] });
const four = screws.steps!.find((step) => step.moves.length > 1)!;
assert.equal(four.text, "Put 3 × Screw on Base, from above.");
assert.deepEqual(four.moves.map((move) => move.parts), [["Screw 1"], ["Screw 2"], ["Screw 3"]]);
assert.equal(screws.steps!.length, 4);
// Each on one of a kind: still one step.
const caps = build({ Base: base, "Post 1": [rod(2, 5, 12), at(-10, 0)], "Post 2": [rod(2, 5, 12), at(10, 0)], "Cap 1": [rod(4, 12, 15), at(-10, 0)], "Cap 2": [rod(4, 12, 15), at(10, 0)] }, { "Cap 1": "Post 1", "Cap 2": "Post 2" });
assert.deepEqual(says(caps), ["Start with Base.", "Put 2 × Post on Base, from above.", "Put 2 × Cap, each on its Post, from above."]);

// A fit names the verb and the partner. A group that goes in as one is put together on the side first.
assert.deepEqual(says(build({ Plate: tube(3, 12, 0, 6), Pin: rod(3, -4, 10) }, {}, [["Pin", "Plate", "pressed"]])), ["Start with Plate.", "Press Pin into Plate, from above."]);
const grub = build({ Cup: cup, Hub: hub, "Grub screw": [rod(1.5, 3, 9), screwAt] }, { "Grub screw": "Hub" }, [["Grub screw", "Hub", "threaded"]]);
assert.deepEqual(says(grub), ["On the side, start with Hub.", "Screw Grub screw into Hub, from the right.", "Start with Cup.", "Slide Hub and Grub screw, already together, onto Cup, from above."]);

// Parts that do not come apart are one piece of the build; an assembly of nothing else has no steps.
const link = joined(box([-10, -3, -3], [10, 3, 3]), box([-10, -3, 17], [10, 3, 23]), box([-10, -3, 3], [-4, 3, 17]), box([4, -3, 3], [10, 3, 17]));
// The next link of a chain: a quarter turn about Z.
const linked = link.map((_, i) => (i % 3 === 0 ? -link[i + 1]! : i % 3 === 1 ? link[i - 1]! : link[i]!));
const chain = { "Link 1": link, "Link 2": [linked, at(0, 0, 14)] as Shape };
assert.equal(build(chain).answer.locked.length, 1);
assert.equal(build(chain).steps, null);
const locked = build({ Floor: box([-30, -30, -10], [30, 30, -3]), ...chain });
assert.deepEqual(says(locked), ["Start with Floor.", "Put Link 1 and Link 2, already together, on Floor, from above."]);

// The words.
assert.deepEqual([[0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0]].map((d) => comesFrom(d as [number, number, number])), ["from above", "from below", "from the right", "from the left", "from the front", "from the back"]);
assert.equal(comesFrom([0, 0.6, -0.8]), "at a slant, from above and the front");
assert.deepEqual(["Screw 3", "Screw (12)", "Screw-4", "Tree 2.1 planet", "608 2RS", "7", "Leg R", "Bolt M3 2.stl"].map(plainName), ["Screw", "Screw", "Screw", "Tree planet", "2RS", "7", "Leg R", "Bolt M3"]);
assert.equal(sharedName(["Tree 3.1 planet", "Tree 3.2 planet"]), "Tree planet");
assert.equal(sharedName(["Tree 3 branch 1", "Tree 3 branch 2"]), "Tree 3 branch");
assert.equal(sharedName(["Left cap", "Right"]), "Left cap");
// One shape made twice, each its own way, is one kind; a mirror or a longer one under another name is not.
const kinds = buildParts([{ id: "a", name: "Pin 1", positions: rod(3, 0, 10) }, { id: "b", name: "Pin 2", positions: quarter(rod(3, 5, 15)) }, { id: "c", name: "Pin 3", positions: rod(3, 0, 11) }, { id: "d", name: "Peg", positions: rod(3, 0, 10) }]);
assert.deepEqual(kinds.map((part) => part.alike), ["a", "a", "c", "d"]);
// The parts list counts one shape whatever it is called, turned or not, but not a left hand among right ones.
const hand = joined(box([0, 0, 0], [20, 4, 4]), box([16, 0, 4], [20, 4, 12]), box([0, 4, 0], [4, 10, 4]));
const mirror = Float32Array.from(hand, (_, i) => { const corner = Math.floor(i / 3) % 3, at = i + [0, 3, -3][corner]!; return i % 3 === 0 ? -hand[at]! : hand[at]!; });
const hands = buildParts([{ id: "a", name: "Trunnion L1a", positions: hand }, { id: "b", name: "Trunnion U6d", positions: quarter(hand) }, { id: "c", name: "Trunnion L2a", positions: mirror }, { id: "d", name: "Hook", positions: hand }]);
assert.deepEqual([hands.map((part) => part.shape), hands.map((part) => part.alike)], [["a", "a", "c", "a"], ["a", "b", "c", "d"]]);
assert.deepEqual([rowName(["Trunnion L1a", "Trunnion U6d"]), rowName(["Pin 1", "Pin 2"]), rowName(["Peg", "Dowel 1", "Dowel 2"]), rowName(["A x", "B y", "C z", "D w"])], ["Trunnion", "Pin", "Peg, Dowel", "A x, B y, C z …"]);
assert.deepEqual(buildParts([{ id: "a", name: "Lid.stl 2", positions: base }, { id: "b", name: "M3.5 nut.STL", positions: base }, { id: "c", name: 'Größe 3/8" 5:1', positions: base }]).map((part) => part.name), ["Lid 2", "M3.5 nut", 'Größe 3/8" 5:1']);

// Played: every part is there at the end, where it stands; nothing touches on the way; a group is alone while it is built.
for (const [label, built] of Object.entries({ ring, screws, caps, grub, locked })) {
  const names = memberNamesOf(built.assembly.members, (id) => id);
  const { animation, times } = buildAnimation(built.steps!, names, 60);
  const r = sampleAnimation(animation, built.assembly, (id) => built.parts.find((part) => part.id === id)!.pose, built.parts.map(({ id, name, positions }) => ({ object: id, name, positions })));
  assert.ok("frames" in r, JSON.stringify(r));
  assert.ok(r.interferenceChecked);
  assert.deepEqual(r.warnings.map((row) => row.reason), [], `${label}: the build touches something`);
  for (const [k, step] of built.steps!.entries()) {
    const begins: AnimationFrame = r.frames[Math.round(times[k]!.from * r.fps)]!, stands: AnimationFrame = r.frames[Math.round(times[k]!.to * r.fps)]!;
    for (const frame of [begins, stands]) assert.deepEqual(built.parts.map((part) => part.id).filter((id) => !frame.hidden?.has(id)).sort(), thereAfter(step).sort(), `${label}, step ${k + 1}`);
    for (const move of step.moves) for (const id of move.parts) {
      const home = built.parts.find((part) => part.id === id)!.pose.t, before = begins.poses.get(id)!.t, now = stands.poses.get(id)!.t;
      assert.ok(now.every((v, i) => Math.abs(v - home[i]!) < 1e-6), `${label}: ${id} is not home after step ${k + 1}`);
      if (step.kind === "add") assert.ok(before.some((v, i) => Math.abs(v - home[i]!) > 1), `${label}: ${id} does not move in`);
    }
  }
  assert.equal(r.frames.at(-1)!.hidden, undefined);
}
// The pictures: a part of glass shows what is behind it, in its place and on its way there; one that is not hides it.
{
  const { drawParts, drawStep } = await import("./build-pictures.ts");
  const orange = ({ rgba }: { rgba: Uint8Array }) => { let n = 0; for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! > rgba[i + 2]! + 24) n += 1; return n; };
  const pieces = (glass: boolean) => new Map([
    { id: "fish", positions: box([-8, -4, 3], [8, 4, 8]), pose: IDENTITY_POSE, rgb: [242, 142, 43] as [number, number, number] },
    { id: "pond", positions: box([-20, -20, 0], [20, 20, 12]), pose: IDENTITY_POSE, rgb: [78, 121, 167] as [number, number, number], ...(glass ? { glass: true as const } : {}) },
  ].map((part) => [part.id, part]));
  const whole = (glass: boolean) => orange(drawParts([...pieces(glass).values()], 240, 180));
  assert.equal(whole(false), 0, "a solid pond hides its fish");
  assert.ok(whole(true) > 400, `${whole(true)} pixels of fish through the glass`);
  // The fish going into a pond that stands: seen on its way, and not covered by the glass in front of it.
  const step = (id: string, there: string) => ({ kind: "add", there: [there], text: "", moves: [{ parts: [id], direction: [0, 0, -1], travelMm: 20 }] }) as unknown as Parameters<typeof drawStep>[1];
  assert.ok(orange(drawStep(pieces(true), step("fish", "pond"), 240, 180)) > 400);
  assert.ok(orange(drawStep(pieces(true), step("pond", "fish"), 240, 180)) > 100, "the fish that is there, pale, under the pond coming down");
}
console.log("build-steps: ok");
