/**
 * "Can it go together?" on small assemblies whose answer is known: a pin leaves along its hole, a slanted one along the
 * slant, a ring round a dumbbell is locked, a wheel leaves with its grub screw and then the screw leaves the wheel.
 */
import { takeApart, type ApartPart, type Dir } from "./take-apart.ts";
import { apartRows, apartSentence, overlapSentence, tightSentence } from "./take-apart-words.ts";
import { box, joined, LOCKED_RING, LOOSE_RING, rod, tube, turned, type P } from "./take-apart-shapes.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "./model-space.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
};

/** Turned `deg` about X, then moved. */
const tilted = (deg: number, t: P = [0, 0, 0]): Affine => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return { m: [1, 0, 0, 0, c, -s, 0, s, c], t };
};
const part = (id: string, positions: Float32Array, pose: Affine = IDENTITY_POSE): ApartPart => ({ id, positions, pose });
const along = (a: Dir, b: Dir) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// A pin through a plate: along the hole, either way, and no other.
{
  const got = takeApart([part("plate", tube(3, 12, 0, 6)), part("pin", rod(3, -4, 10))]);
  check("a pin comes out along its hole", got.steps.length === 1 && got.locked.length === 0 && Math.abs(got.steps[0]!.direction[2]) > 0.9999, got);
  check("and no pair is tight", got.tight.length === 0, got.tight);
  // The pin is 14 mm long in a plate of 6: past it after 10.
  check("it goes until it is past the plate", Math.abs(got.steps[0]!.travelMm - 10) < 0.01, got.steps[0]!.travelMm);
}
// The same, all of it on a slant that no axis of the first part has: a block first, then the plate and pin turned 25° in it.
{
  const pose = tilted(25);
  const got = takeApart([part("floor", box([-20, -20, -30], [20, 20, -20])), part("plate", tube(3, 12, 0, 6), pose), part("pin", rod(3, -4, 10), pose)]);
  const pin = got.steps.find((step) => step.parts.join() === "pin" || (step.parts.join() === "plate" && step.rest.includes("pin")));
  check("a slanted pin comes out along its own hole", got.locked.length === 0 && !!pin && Math.abs(along(pin.direction, [0, -Math.sin((25 * Math.PI) / 180), Math.cos((25 * Math.PI) / 180)])) > 0.9998, got);
}
// A ring closed round a dumbbell never leaves it, and is named; the stand under them does.
{
  const dumbbell = turned([[0, -20], [8, -20], [8, -12], [3, -12], [3, 12], [8, 12], [8, 20], [0, 20]]);
  const got = takeApart([part("stand", box([-15, -15, -40], [15, 15, -20])), part("ring", tube(4, 9, -3, 3)), part("dumbbell", dumbbell)]);
  check("a ring round a dumbbell is locked", got.locked.length === 1 && [...got.locked[0]!.parts].sort().join() === "dumbbell,ring", got);
  // The ring is 6 mm wide on a neck of 24: 9 mm of play each way.
  const hold = got.locked[0]?.holds[0];
  check("it says which two hold each other, and by how much play", got.locked[0]?.holds.length === 1 && !!hold && Math.abs(hold.direction[2]) > 0.9999 && hold.playMm.every((mm) => Math.abs(mm - 9) < 0.15), got.locked);
  check("and where they catch", !!hold && hold.at.every((at) => !!at && Math.abs(Math.abs(at[2]) - 12) < 0.2), hold?.at);
  check("and what is not locked still comes off", got.steps.some((step) => step.parts.length === 1 ? step.parts[0] === "stand" : step.rest.join() === "stand"), got.steps);
}
// Two plates on a shaft with a shoulder at each end inside them: one plate has to go first.
{
  const shaft = turned([[0, -20], [3, -20], [3, -10], [6, -10], [6, 10], [3, 10], [3, 20], [0, 20]]);
  const got = takeApart([part("left", tube(3, 15, -16, -10)), part("shaft", shaft), part("right", tube(3, 15, 10, 16))]);
  check("a shaft between two plates comes apart one plate at a time", got.locked.length === 0 && got.steps.length === 2 && got.steps.every((step) => step.parts.length === 1 && Math.abs(step.direction[2]) > 0.9999), got);
  check("the shoulder says which way", got.steps.every((step) => step.parts[0] === "shaft" || (step.parts[0] === "left" ? step.direction[2] < 0 : step.direction[2] > 0)), got.steps);
}
// A wheel with a grub screw, down in a cup on the cup's own shaft: the walls keep the screw in, the screw keeps the wheel
// on it, and the cup cannot go either, since a ring round its dumbbell holds it. So wheel and screw leave as one.
{
  const screwAt: Affine = { m: [0, 0, 1, 0, 1, 0, -1, 0, 0], t: [0, 0, 5] };
  const hub = joined(box([3, -8, 0], [9, -1.5, 10]), box([3, 1.5, 0], [9, 8, 10]), box([3, -1.5, 0], [9, 1.5, 3.5]), box([3, -1.5, 6.5], [9, 1.5, 10]), box([-9, -8, 0], [-3, 8, 10]), box([-3, 3, 0], [3, 8, 10]), box([-3, -8, 0], [3, -3, 10]));
  const dumbbell = turned([[0, -40], [8, -40], [8, -32], [3, -32], [3, -20], [8, -20], [8, -6], [0, -6]]);
  const cup = joined(box([-14, -14, -6], [14, 14, -2]), box([-14, -14, -2], [-10, 14, 14]), box([10, -14, -2], [14, 14, 14]), box([-10, 10, -2], [10, 14, 14]), box([-10, -14, -2], [10, -10, 14]), box([-3, -3, -2], [3, 3, 12]), dumbbell);
  const got = takeApart([part("cup", cup), part("ring", tube(4, 9, -29, -23)), part("hub", hub), part("screw", rod(1.5, 3, 9), screwAt)]);
  const both = got.steps.find((step) => step.parts.length === 2);
  check("a wheel leaves with its grub screw", !!both && [...both.parts].sort().join() === "hub,screw" && both.direction[2] > 0.9999, got);
  check("and then the screw leaves the wheel", got.steps.some((step) => step.parts.join() + step.rest.join() === "screwhub" || step.parts.join() + step.rest.join() === "hubscrew") && got.steps.filter((step) => step.parts.length === 1).every((step) => Math.abs(step.direction[0]) > 0.999), got.steps);
  check("the ring stays on the cup", got.locked.length === 1 && [...got.locked[0]!.parts].sort().join() === "cup,ring", got.locked);
}
// Parts that cross where they stand are said to be tight and still come apart.
{
  const got = takeApart([part("plate", tube(2.8, 12, 0, 6)), part("pin", rod(3, -4, 10))]);
  check("a pressed pin is tight, and comes out", got.tight.length === 1 && got.locked.length === 0 && got.steps.length === 1, got);
}
// Pairs meant to be tight. Said so, a crossing pair is not reported, and what has to bend or turn past does not lock it.
{
  const pressed = takeApart([part("plate", tube(2.8, 12, 0, 6)), part("pin", rod(3, -4, 10))], { fits: [["pin", "plate"]] });
  check("a pin said to be pressed is not reported as crossing", pressed.tight.length === 0 && pressed.locked.length === 0 && pressed.steps.length === 1 && Math.abs(pressed.steps[0]!.direction[2]) > 0.9999, pressed);
  const shapes = Object.entries(LOCKED_RING).map(([id, positions]) => part(id, positions));
  const snapped = takeApart(shapes, { fits: [["Ring", "Dumbbell"]] });
  check("a ring said to snap over the dumbbell's head comes off, along the neck", snapped.locked.length === 0 && snapped.steps.some((step) => step.parts.length === 1 && step.parts[0] === "Ring" && step.direction[2] > 0.9999), snapped);
  const other = takeApart(shapes, { fits: [["Ring", "Stand"]] });
  check("a fit between two others does not free it", other.locked.length === 1, other);
  // A pin in a blind hole, under a lid: out of the hole only upwards, so the lid has to go first.
  const cup = joined(tube(2.8, 12, 0, 10), rod(12, -4, 0));
  const blind = takeApart([part("cup", cup), part("pin", rod(3, 0, 9)), part("lid", rod(12, 10, 14))], { fits: [["cup", "pin"]] });
  check("a pressed pin is not pulled through the wall or the floor", blind.locked.length === 0 && blind.steps.length === 2 && blind.steps.some((step) => (step.parts[0] === "pin" && step.direction[2] > 0.9999) || (step.parts[0] === "cup" && step.direction[2] < -0.9999)), blind.steps);
  const slant = tilted(25);
  const along25: Dir = [0, -Math.sin((25 * Math.PI) / 180), Math.cos((25 * Math.PI) / 180)];
  const tiltedPin = takeApart([part("floor", box([-20, -20, -30], [20, 20, -20])), part("plate", tube(2.8, 12, 0, 6), slant), part("pin", rod(3, -4, 10), slant)], { fits: [["plate", "pin"]] });
  const out = tiltedPin.steps.find((step) => (step.parts.join() === "pin" && step.rest.includes("plate")) || (step.parts.join() === "plate" && step.rest.includes("pin")));
  check("a pressed pin on a slant comes out along the slant", tiltedPin.locked.length === 0 && !!out && Math.abs(along(out.direction, along25)) > 0.9998, tiltedPin.steps);
  check("a fit with a part that is not there says nothing", takeApart(shapes, { fits: [["Ring", "Gone"]] }).locked.length === 1);
}
// Nothing to do.
check("one part is no assembly", takeApart([part("a", rod(1, 0, 1))]).steps.length === 0);
{
  const got = takeApart([part("a", box([0, 0, 0], [5, 5, 5])), part("b", box([20, 0, 0], [25, 5, 5]))]);
  check("two parts that stand apart are one short step", got.steps.length === 1 && got.steps[0]!.travelMm === 0, got);
}

// The words. A set is said once for each pair that holds each other, and once for what is caught with it.
{
  const parts = (shapes: Record<string, Float32Array>) => Object.entries(shapes).map(([id, positions]) => part(id, positions));
  const says = (shapes: Record<string, Float32Array>) => { const got = takeApart(parts(shapes)); return [apartSentence(got, parts(shapes).length), ...apartRows(got, (id) => id).map((row) => row.text)].join(" "); };
  check("what is locked, in words", says(LOCKED_RING) === "2 of 3 parts are locked. Dumbbell and Ring hold each other: 9 mm of play each way.", says(LOCKED_RING));
  check("and what is not", says(LOOSE_RING) === "All 3 parts can be fitted.", says(LOOSE_RING));
  const lock = (names: string[], holds: [string, string, [number, number]][]) => ({ steps: [], touching: [], overlaps: [], tight: [["a", "b"]] as [string, string][], locked: [{ parts: names, holds: holds.map(([a, b, playMm]) => ({ a, b, playMm, direction: [0, 0, 1] as Dir, at: [null, null] as [null, null] })) }] });
  const rows = apartRows(lock(["Bridge", "Centre wheel", "Third wheel", "Escape wheel"], [["Bridge", "Centre wheel", [1.04, 10]]]), (id) => id).map((row) => row.text);
  check("what is caught with a pair has a line of its own", rows.join(" ") === "Bridge and Centre wheel hold each other: 1 mm of play one way, 10 mm the other. Third wheel and Escape wheel are caught with them.", rows);
  check("a set no two hold is locked together", apartRows(lock(["A", "B", "C", "D", "E"], []), (id) => id)[0]!.text === "A, B, C and 2 more are locked together.", apartRows(lock(["A", "B", "C", "D", "E"], []), (id) => id));
  check("a tight pair is said", tightSentence(lock(["A", "B"], [])) === "1 pair crosses already where it stands, which can hide a locked part.", tightSentence(lock(["A", "B"], [])));
}

// What carries others stays longer than they do (found 2026-12-26 on a theatre: "Glue Sky wheel to Moon"). The wheel is
// the easier one to lift off, but three stars and the moon are fixed to it.
{
  const wheel = part("wheel", box([-10, -10, 0], [10, 10, 20])), moon = part("moon", box([10, -3, 0], [14, 3, 2]));
  const stars = [part("star 1", box([-14, -3, 0], [-10, 3, 2])), part("star 2", box([-3, 10, 0], [3, 14, 2])), part("star 3", box([-3, -14, 0], [3, -10, 2]))];
  const floor = part("floor", box([-40, -40, -5], [40, 40, 0]));
  const fits: [string, string][] = [moon, ...stars].map((one) => ["wheel", one.id]);
  const got = takeApart([floor, moon, wheel, ...stars], { fits });
  check("what a wheel carries comes off before the wheel", got.locked.length === 0 && got.steps.at(-1)?.parts.join() === "wheel", got.steps.map((step) => step.parts));
}
// Like parts wait until all of them can leave: a bar lies over two of four pins, and it is the harder one to lift.
{
  const floor = part("floor", box([-60, -60, -5], [60, 60, 0]));
  const pins = [-30, -10, 10, 30].map((x, at) => part(`pin ${at + 1}`, box([x - 2, -2, 0], [x + 2, 2, 6])));
  const bar = part("bar", joined(box([4, -10, 6], [36, 10, 40]), box([4, -10, 0], [36, -6, 6]), box([4, 6, 0], [36, 10, 6])));
  const alike = new Map([["floor", "floor"], ["bar", "bar"], ...pins.map((pin): [string, string] => [pin.id, "pin 1"])]);
  const order = takeApart([floor, ...pins, bar], { alike }).steps.map((step) => step.parts.join());
  check("four pins go together once the bar over two of them is off", order[0] === "bar" && order.slice(1).every((id) => id.startsWith("pin")) && order.length === 5, order);
}
// A dragon of 336 parts ran out of memory here and took the window with it (2026-12-26): every part has ways of its own,
// and what was worked out along each of them was kept for good. Now the oldest is forgotten, and worked out again when
// it is asked for. Twelve pins, each in a plate at a slant of its own, with room for nothing at all: the same answer.
{
  const slants = Array.from({ length: 12 }, (_, k) => tilted(12 + 5 * k, [40 * (k % 4) - 60, 60 * Math.floor(k / 4) - 60, 20]));
  const parts = [part("floor", box([-90, -90, -20], [90, 90, -10])), ...slants.flatMap((pose, k) => [part(`plate ${k}`, tube(3, 12, 0, 6), pose), part(`pin ${k}`, rod(3, -4, 10), pose)])];
  const roomy = takeApart(parts), tight = takeApart(parts, { keepBytes: 0 });
  check("twelve pins come out of twelve slanted plates", roomy.locked.length === 0 && roomy.steps.length === 24, roomy.locked);
  check("each along its own hole", slants.every((pose, k) => {
    const out = roomy.steps.find((step) => (step.parts.join() === `pin ${k}` && step.rest.includes(`plate ${k}`)) || (step.parts.join() === `plate ${k}` && step.rest.includes(`pin ${k}`)));
    return !!out && Math.abs(along(out.direction, [pose.m[2], pose.m[5], pose.m[8]])) > 0.9998;
  }), roomy.steps.map((step) => [step.parts, step.direction]));
  check("what is forgotten is worked out again, and the answer is the same", JSON.stringify(tight) === JSON.stringify(roomy), tight.steps.map((step) => step.parts));
}

/** A mesh as it stands at `pose`, in a frame of its own again. */
const placed = (positions: Float32Array, { m, t }: Affine): Float32Array => positions.map((_, i) => applyPose({ m, t }, [positions[i - (i % 3)]!, positions[i - (i % 3) + 1]!, positions[i - (i % 3) + 2]!])[i % 3]!);
const floor = part("floor", box([-60, -60, -80], [60, 60, -70]));
// Two long pins, less than a degree apart (found 2026-12-26 on a dragon). The second was pulled along the first one's
// line, which is 0.6 mm off at its other end, in a hole with 0.1 mm of room: a free pin was called locked.
for (const apart of [0.3, 0.8, 3]) {
  const one = tilted(20, [8, 0, 0]), other = tilted(20 + apart, [-8, 0, 0]);
  const block = part("block", joined(placed(tube(2.1, 6, -20, 20), one), placed(tube(2.1, 6, -20, 20), other)));
  const got = takeApart([floor, block, part("pin 1", rod(2, -30, 30), one), part("pin 2", rod(2, -30, 30), other)]);
  check(`two pins ${apart} degrees apart both come out`, got.locked.length === 0 && got.steps.length === 3, got.locked);
}
// A pin with a head, on a slant, beside a wall that leans 3 degrees towards the way out. It is 0.2 mm off where they are
// nearest, so the pin passes; the wall alone used to say that this is no way out. Its own axis is. The holder cannot leave
// the pin instead: a ring closed round its neck stays with it.
{
  const lean = Math.tan((3 * Math.PI) / 180), pose = tilted(25);
  const wall = box([0, -3, -9], [3, 3, 9]).map((v, i, all) => (i % 3 ? v : v === 0 ? 1.2 + (9 - all[i + 2]!) * lean : 8));
  const neck = turned([[0, -70], [8, -70], [8, -62], [3, -62], [3, -40], [8, -40], [8, -32], [0, -32]]);
  const holder = part("holder", placed(joined(neck, tube(1.1, 5, -32, -10), wall, box([8, -3, -32], [9, 3, 9])), pose));
  const got = takeApart([holder, part("ring", tube(4, 9, -54, -48), pose), part("pin", joined(rod(1, -14, 28), rod(3, -16, -14)), tilted(205))]);
  check("a pin passes a wall that leans in but leaves it room", got.steps.length === 1 && got.steps[0]!.parts.join() === "pin" && got.locked.length === 1 && got.locked[0]!.parts.length === 2, got.locked);
}
// A small block in a cage that is open at one corner only: out at a slant that no face points to.
{
  const cage = joined(
    box([-10, -10, -10], [10, 10, -8]), box([-10, -10, -8], [-8, 10, 10]), box([-8, -10, -8], [10, -8, 10]),
    box([-8, -8, 8], [10, 0, 10]), box([-8, 0, 8], [0, 10, 10]), box([8, -8, -8], [10, 0, 8]), box([8, 0, -8], [10, 10, 0]), box([-8, 8, -8], [0, 10, 8]), box([0, 8, -8], [8, 10, 0]),
  );
  const got = takeApart([floor, part("cage", cage), part("block", box([-2, -2, -2], [2, 2, 2]))]);
  const out = got.steps.find((step) => step.parts.length === 1 && ["block", "cage"].includes(step.parts[0]!) && step.rest.length === 1)?.direction;
  check("a block leaves a cage by its open corner", got.locked.length === 0 && !!out && Math.abs(out[0] + out[1] + out[2]) > 1.5, got);
}
// Glued parts get there like any other: a ring glued round a dumbbell does not. What is glued on is still carried, and two
// that stand in each other are said, by how much; what two meshes differ by is not.
{
  const shapes = Object.entries(LOCKED_RING).map(([id, positions]) => part(id, positions));
  check("glue does not get a closed ring over the dumbbell's head", takeApart(shapes, { glued: [["Ring", "Dumbbell"]] }).locked.length === 1);
  const parts = (deep: number) => [part("skull", box([-10, -10, 0], [10, 10, 10])), part("horn", box([-2, -2, 10 - deep], [2, 2, 20])), part("ear", box([6, -2, 9], [9, 2, 14]))];
  const sunk = takeApart(parts(2.6), { glued: [["horn", "skull"], ["ear", "skull"]] });
  check("glued parts that stand in each other are named, the deepest first", sunk.overlaps.length === 2 && sunk.overlaps[0]!.slice(0, 2).sort().join() === "horn,skull" && sunk.overlaps[1]![2] > 0.9 && sunk.overlaps[1]![2] <= 1, sunk.overlaps);
  check("and are no crossing nobody meant", sunk.tight.length === 0 && sunk.locked.length === 0, sunk);
  const flush = takeApart(parts(0.05), { glued: [["horn", "skull"]] });
  check("a mesh's worth is no overlap", flush.overlaps.length === 0, flush.overlaps);
  const nameOf = (id: string) => id;
  check("one pair in words", overlapSentence({ ...sunk, overlaps: [["horn", "skull", 2.63]] }, nameOf) === "horn and skull are glued but overlap by 2.6 mm: let one cut a seat in the other.", overlapSentence({ ...sunk, overlaps: [["horn", "skull", 2.63]] }, nameOf));
  check("and many", overlapSentence({ ...sunk, overlaps: [["a", "b", 3], ["c", "d", 2], ["e", "f", 1], ["g", "h", 1]] }, nameOf) === "4 glued pairs overlap: a and b by 3 mm, c and d by 2 mm, e and f by 1 mm and 1 more. Let one of each pair cut a seat in the other.", overlapSentence({ ...sunk, overlaps: [["a", "b", 3], ["c", "d", 2], ["e", "f", 1], ["g", "h", 1]] }, nameOf));
  check("none says nothing", overlapSentence(flush, nameOf) === null);
}

if (failed) {
  console.error(`${failed} take-apart checks failed`);
  process.exit(1);
}
console.log("take-apart: ok");
