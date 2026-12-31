/** Every suggestion of the material designer builds, reaches the surface, and changes what one sees (src/material-hints.ts). */
import { strict as assert } from "node:assert";
import { bridge, EFFECTS, gapsOf, hintFor, type Board, type Offer } from "./material-hints.ts";
import { compileMaterial, graphRefusal, NODES, NODE_KINDS, runProgram, SURFACE_INPUTS, type Graph, type Program } from "./material-nodes.ts";
import { LOOKS } from "./looks.ts";

const own: [number, number, number] = [0.1, 0.4, 0.2];
const places = Array.from({ length: 400 }, (_, i): [number, number, number] => [((i * 7.31) % 28) - 14, ((i * 3.77) % 28) - 14, ((i * 11.13) % 28) - 14]);
const board = (graph: Graph): Board => ({ graph, surfaceAt: [600, 60] });
/** What it shows at each place, as text. */
const seen = (graph: Graph): string[] => {
  const program = compileMaterial(graph);
  assert.ok(!("reason" in program), "reason" in program ? program.reason : "");
  return places.map((at) => JSON.stringify(runProgram(program as Program, at, own)));
};
const plain = (): Graph => ({ nodes: [], surface: { colour: "#c0c4c8", roughness: 0.4, metal: 1, coat: 0, clear: 0 } });

function sound(offer: Offer, from: Graph, name: string): void {
  assert.equal(graphRefusal(offer.board.graph), null, name);
  assert.ok(offer.fresh.every((id) => !gapsOf(offer.board.graph).has(`${id}:out`)), `${name}: each new node is used`);
  const now = seen(offer.board.graph), was = seen(from), changed = now.filter((one, i) => one !== was[i]).length;
  assert.ok(changed > places.length * 0.02, `${name}: changes ${changed} of ${places.length} places`);
  assert.equal(offer.via.length, offer.fresh.length);
  // Nothing lies on top of another node.
  const at = offer.board.graph.nodes.map((node) => node.at!);
  at.forEach((a, i) => at.forEach((b, j) => { if (j > i && offer.fresh.includes(offer.board.graph.nodes[j]!.id)) assert.ok(Math.abs(a[0] - b[0]) >= 184 || Math.abs(a[1] - b[1]) > 40, `${name}: ${offer.board.graph.nodes[i]!.id} and ${offer.board.graph.nodes[j]!.id} overlap`); }));
}

// Every effect over a plain metal, over wood, and over each other effect.
const walnut = structuredClone(LOOKS.get("walnut")!.graph!);
walnut.surface = { roughness: 0.6, metal: 0, coat: 0, clear: 0, ...walnut.surface };
for (const [on, graph] of [["metal", plain()], ["walnut", walnut]] as const) for (const one of EFFECTS) {
  const offer = one.lay(board(graph));
  sound(offer, graph, `${one.name} on ${on}`);
  // What its hover line names is what it puts in.
  for (const label of one.chain) assert.ok(offer.via.includes(label) || ["Colour", "Roughness", "Metal", "Bump"].includes(label), `${one.name} names ${label}`);
  assert.deepEqual([...gapsOf(offer.board.graph)], [], `${one.name} on ${on} leaves no loose end`);
  // The same one twice may change nothing.
  for (const next of EFFECTS) if (next !== one) sound(next.lay(offer.board), offer.board.graph, `${next.name} on ${one.name} on ${on}`);
}

// Every plug of every node, alone on the board and in a finished material.
let offers = 0;
const everyPlug = (of: Board, name: string) => {
  for (const node of [...of.graph.nodes.map((one) => one.id), "surface"]) {
    const kind = of.graph.nodes.find((one) => one.id === node)?.kind, keys = kind ? Object.keys(NODES[kind].in) : SURFACE_INPUTS;
    const head = hintFor(of, node, "head");
    assert.ok(head.says.length > 5 && head.says.length < 80 && head.example!.chain.length === 3, `${name} ${node}`);
    for (const plug of [...(kind ? ["out"] : []), ...keys.map((key) => `in-${key}`)]) {
      const hint = hintFor(of, node, plug), typed = kind && "typed" in ((NODES[kind].in as Record<string, object>)[plug.slice(3)] ?? {});
      if (!typed) assert.ok(hint.says.length > 5 && hint.says.length < 100, `${name} ${node} ${plug}: "${hint.says}"`);
      assert.equal(new Set(hint.offers.map((one) => one.name)).size, hint.offers.length, `${name} ${node} ${plug}: each offer once`);
      if (plug === "out" && gapsOf(of.graph).has(`${node}:out`)) assert.ok(hint.offers.length, `${name}: ${node} has somewhere to go`);
      for (const offer of hint.offers) {
        offers++;
        assert.equal(graphRefusal(offer.board.graph), null, `${name} ${node} ${plug} ${offer.name}`);
        assert.ok(!("reason" in compileMaterial(offer.board.graph)));
        if (plug === "out" || node === "surface") sound(offer, of.graph, `${name} ${node} ${plug} ${offer.name}`);
      }
    }
  }
};
for (const kind of NODE_KINDS) everyPlug(board({ ...plain(), nodes: [{ id: "one", kind, at: [40, 40], ...(kind === "ramp" ? { stops: [[0, "#102030"], [1, "#f0e0d0"]] as [number, string][] } : {}) }] }), `a loose ${kind}`);
everyPlug(board(walnut), "walnut");
assert.ok(offers > 200, String(offers));

// What waits: a loose result, a ramp without a pattern, a surface without any.
assert.deepEqual([...gapsOf(plain())], ["surface:in-colour"]);
assert.deepEqual([...gapsOf({ ...plain(), nodes: [{ id: "n", kind: "noise" }] })], ["n:out"]);
assert.deepEqual([...gapsOf({ nodes: [{ id: "r", kind: "ramp", stops: [[0, "#000000"], [1, "#ffffff"]] }], surface: { colour: { node: "r" } } })], ["surface:in-colour", "r:in-value"]);
assert.deepEqual([...gapsOf(walnut)], [], "a finished one has none");
for (const [name, look] of LOOKS) if (look.graph) assert.deepEqual([...gapsOf(look.graph)], [], name);

// Wires run from left to right: a loose Noise under the surface moves over.
for (const offer of hintFor(board({ ...plain(), nodes: [{ id: "n", kind: "noise", at: [560, 300] }] }), "n", "out").offers) {
  const { nodes } = offer.board.graph, x = (id: string) => nodes.find((node) => node.id === id)!.at![0];
  for (const node of nodes) for (const input of Object.values(node.in ?? {})) if (typeof input === "object") assert.ok(x(input.node) < x(node.id), `${offer.name}: ${input.node} stands left of ${node.id}`);
}

// Noise dropped on Colour goes there through a Colour ramp; on a number it needs no help.
const loose = board({ ...plain(), nodes: [{ id: "n", kind: "noise", at: [40, 40] }] });
assert.deepEqual(bridge(loose, "n", "surface", "colour")!.via, ["Colour ramp"]);
assert.equal(bridge(loose, "n", "surface", "metal"), null);
console.log(`material-hints: ok, ${offers} offers and ${EFFECTS.length} effects`);
