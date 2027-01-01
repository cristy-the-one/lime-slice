import { PART_FIELDS, partNamed, placementOthers, placementRefusal, withPartsNamed } from "./place-scope.ts";
import { check, done } from "../test-kit.ts";

const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

check("to and align.to are named; the bed is not a part", same(placementOthers({ object: "a", to: "frame", align: { to: "bed" } }), ["frame"]));
check("a coupling names its driven part and its click", same(placementOthers({ object: "a", couple: { driven: "wheel", click: "pawl" } }), ["wheel", "pawl"]));
check("a loop names its other member", same(placementOthers({ object: "a", loop: { to: "crank", at: [0, 0, 0], toAt: [0, 0, 0] } }), ["crank"]));
const seats = placementOthers({ object: "spring", spring: { from: "block", fromAt: [0, 0, 0], to: "retainer", toAt: [0, 0, 2] } });
check("a spring names both its seats", same(seats, ["block", "retainer"]), seats);
check("spring {remove: true} names no other part", same(placementOthers({ object: "spring", spring: { remove: true } }), []));
const bearing = placementOthers({ object: "bearing", bearing: { bearing: "bearing", inner: "shaft" } });
check("a bearing seat names the bearing and the shaft it seats on", same(bearing, ["bearing", "shaft"]), bearing);
check("bearing {remove: true} names only the bearing", same(placementOthers({ object: "b", bearing: { bearing: "b", remove: true } }), ["b"]));
check("odd values are ignored", same(placementOthers({ object: "a", to: 3, couple: "x", loop: null, spring: [1, 2], bearing: "x" }), []));

// A part's name stands wherever its object can (the bloodwork findings, 4).
const made = [{ id: "obj_1", name: "Base" }, { id: "obj_2", name: "Arm" }, { id: "obj_3", name: "Claw" }, { id: "obj_4", name: "Claw" }, { id: "obj_5", name: "bed" }, { id: "obj_6", name: "obj_1" }];
const parts = { has: (id: string) => made.some((part) => part.id === id), all: () => made };
const named = (args: Record<string, unknown>) => withPartsNamed(args, parts);
const is = (got: unknown, want: unknown) => JSON.stringify(got) === JSON.stringify(want);
check("a part and what it is placed on, by name", is(named({ object: "Arm", to: "Base", z: 4 }), { args: { object: "obj_2", to: "obj_1", z: 4 } }));
check("in a list, in a list's rows, and inside an op", is(named({ objects: ["Arm", "obj_1"], reach: { plant: [{ object: "Base", at: [0, 0, 0] }] }, ops: [{ kind: "join", toolObject: "Arm" }] }), { args: { objects: ["obj_2", "obj_1"], reach: { plant: [{ object: "obj_1", at: [0, 0, 0] }] }, ops: [{ kind: "join", toolObject: "obj_2" }] } }));
const plain = { object: "obj_2", to: "bed", until: { contact: "any" }, name: "Arm", op: { kind: "label", text: "Base" } };
const kept = named(plain);
check("a call by objects is the same call, bed and any stay words, and other text is left", "args" in kept && kept.args === plain);
check("an id comes before a name", is(named({ object: "obj_1" }), { args: { object: "obj_1" } }));
const two = named({ object: "Claw" });
check("two parts of one name are refused with both", "reason" in two && two.reason === 'Part name "Claw" is ambiguous; it matches obj_3, obj_4.', two);
check("a name nobody has is left for the call", is(named({ object: "Hand" }), { args: { object: "Hand" } }));
check("a run may end on a name", partNamed("Arm", parts) === "obj_2" && partNamed("Hand", parts) === "Hand" && partNamed("Claw", parts) === "Claw");
check("every field a placement checks is one a name may stand in", placementOthers({ to: "a", align: { to: "b" }, couple: { driven: "c", click: "d" }, loop: { to: "e" }, spring: { from: "f", to: "g" }, bearing: { bearing: "h", inner: "i" }, fit: { to: "j" } }).length === 10 && PART_FIELDS.includes("fit.to"));
check("a placement names the part that is not the run's", placementRefusal("model_place", ["obj_1", "Hand"], parts.has) === "model_place in a recipe places only the objects this run made (solid_new), relative to each other or the bed. Hand is none of them.");
check("with none to name it says the rule, and its own parts pass", String(placementRefusal("model_place", [null], parts.has)).endsWith("the bed.") && String(placementRefusal("model_place", [undefined], parts.has)).endsWith("the bed.") && placementRefusal("model_place", ["obj_1"], parts.has) === null);

done("place-scope: ok");
