/** Renaming an object: the typed name's rules, and which saved animations stop finding the part. */
import assert from "node:assert/strict";
import { animationsNaming, animationsNamingLine, cleanObjectName, OBJECT_NAME_LIMIT } from "./object-name.ts";

assert.equal(cleanObjectName("  Front  hook "), "Front  hook");
assert.equal(cleanObjectName("   "), null);
assert.equal(cleanObjectName(""), null);
assert.equal(cleanObjectName("x".repeat(500))!.length, OBJECT_NAME_LIMIT);

const names: Record<string, string> = { a: "Frame", b: "Shaft", c: "Leg", d: "Leg", z: "Shaft" };
const nameOf = (id: string) => names[id];
const assemblies = [
  { id: "asm", members: [{ object: "a" }, { object: "b" }, { object: "c" }, { object: "d" }] },
  { id: "other", members: [{ object: "z" }] },
];
const set = (name: string) => `fn main() { a.key(1.0, Pose::new().set("${name}", 120.0)); }`;
const find = (source: string, object: string, next: string, more: Record<string, unknown> = {}) =>
  animationsNaming({ coast: { source, assembly: "asm", params: {}, ...more } }, assemblies, nameOf, object, next);

assert.deepEqual(find(set("Shaft"), "b", "Axle"), ["coast"], "a script that names the part");
assert.deepEqual(find(set("Shaft"), "a", "Base"), [], "a script that names another part");
assert.deepEqual(find(set("Shaft"), "z", "Axle"), [], "a part of the same name in another assembly");
assert.deepEqual(find(set("Sha*"), "b", "Shaft 2"), [], "a pattern that still finds it");
assert.deepEqual(find(set("Sha*"), "b", "Axle"), ["coast"], "a pattern that no longer finds it");
assert.deepEqual(find(set("*"), "b", "Axle"), [], "a pattern for every part");
assert.deepEqual(find(set("Leg-2"), "c", "Arm"), ["coast"], "the second Leg becomes the only one, so Leg-2 is gone");
assert.deepEqual(find(set("Frame"), "b", "Frame"), [], "a name that becomes shared keeps its first part");
assert.deepEqual(find('let w = s.text("wheel", "x").get();', "b", "Axle", { params: { wheel: "Shaft", fps: 4 } }), ["coast"], "a member parameter's value");
assert.deepEqual(find("// Shaft\nfn main() {}", "b", "Axle"), [], "a word in a comment is not a name");
for (const bad of [undefined, null, [], "x", { coast: null }, { coast: { source: 3 } }]) assert.deepEqual(animationsNaming(bad, assemblies, nameOf, "b", "Axle"), []);

assert.equal(animationsNamingLine([], "Shaft"), null);
assert.equal(animationsNamingLine(["coast"], "Shaft"), "The animation coast names Shaft: change it there too.");
assert.equal(animationsNamingLine(["a", "b", "c"], "Shaft"), "The animations a, b and c name Shaft: change it there too.");
console.log("object-name: names, patterns and the animation line passed");
