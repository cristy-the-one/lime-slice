/** The built-in materials with a pattern (docs/plan-materials.md, M4): each is a graph the designer can open and change. */
import type { Look } from "./looks.ts";
import type { Graph, Input, MaterialNode } from "./material-nodes.ts";

const node = (id: string, kind: MaterialNode["kind"], inputs: Record<string, Input> = {}, more: Partial<MaterialNode> = {}): MaterialNode => ({ id, kind, in: inputs, ...more });
const from = (id: string): Input => ({ node: id });

/** Year rings along Z, bent a little, with fine grain drawn out along them. */
function wood(light: string, dark: string, spacing: number, bend: number, rough = 0.6): Graph {
  return {
    nodes: [
      node("bent", "bend", { size: spacing * 9, by: bend }, { at: [40, 40] }),
      node("rings", "rings", { place: from("bent"), size: spacing }, { axis: "z", at: [280, 40] }),
      node("long", "stretch", { x: 1, y: 1, z: 18 }, { at: [40, 220] }),
      node("grain", "noise", { place: from("long"), size: 0.7, detail: 2 }, { at: [280, 220] }),
      node("less", "math", { a: from("grain"), b: 0.45 }, { op: "multiply", at: [520, 220] }),
      node("both", "math", { a: from("rings"), b: from("less") }, { op: "add", at: [520, 60] }),
      node("half", "math", { a: from("both"), b: 0.7 }, { op: "multiply", at: [760, 60] }),
      node("colours", "ramp", { value: from("half") }, { stops: [[0, light], [0.55, light], [0.95, dark]], at: [1000, 40] }),
      node("sheen", "range", { value: from("grain"), from: rough - 0.12, to: rough + 0.12 }, { at: [760, 240] }),
    ],
    surface: { colour: from("colours"), roughness: from("sheen") },
  };
}

function veined(ground: string, vein: string, size: number): Graph {
  return {
    nodes: [
      node("bent", "bend", { size, by: size * 0.7 }, { at: [40, 40] }),
      node("cloud", "noise", { place: from("bent"), size: size * 0.8, detail: 5 }, { at: [280, 40] }),
      node("off", "math", { a: from("cloud"), b: 0.5 }, { op: "subtract", at: [520, 40] }),
      node("fold", "math", { a: from("off"), b: from("off") }, { op: "multiply", at: [760, 40] }),
      node("sharp", "math", { a: from("fold"), b: 90 }, { op: "multiply", at: [1000, 40] }),
      node("colours", "ramp", { value: from("sharp") }, { stops: [[0, vein], [0.35, ground], [1, ground]], at: [1240, 40] }),
    ],
    surface: { colour: from("colours"), roughness: 0.16, coat: 0.3 },
  };
}

function speckled(size: number, colours: [number, string][], roughness: number, coat: number): Graph {
  return {
    nodes: [node("grains", "cells", { size }, { at: [40, 40] }), node("colours", "ramp", { value: from("grains") }, { stops: colours, at: [280, 40] })],
    surface: { colour: from("colours"), roughness, coat },
  };
}

const look = (group: string, density: number | undefined, colour: string, graph: Graph, more: Partial<Look> = {}): Look =>
  ({ group, ...(density === undefined ? {} : { density }), colour, roughness: 0.6, metal: 0, coat: 0, coatRoughness: 0.2, clear: 0, ior: 1.5, ...more, graph });

export const WOODS_AND_STONES: [string, Look][] = [
  ["oak", look("Wood", 0.72, "#b98d5b", wood("#cda672", "#8a5f36", 3.2, 2.4), { coat: 0.08 })],
  ["walnut", look("Wood", 0.64, "#6a4630", wood("#7f573b", "#3a2417", 2.6, 3), { coat: 0.12 })],
  ["beech", look("Wood", 0.72, "#d6ae85", wood("#dfba93", "#bd8f66", 1.8, 1.2), { coat: 0.08 })],
  ["plywood", look("Wood", 0.6, "#d2b083", {
    nodes: [
      node("layers", "stripes", { size: 3 }, { axis: "z", at: [40, 40] }),
      node("fibres", "noise", { size: 0.8, detail: 2 }, { at: [40, 220] }),
      node("less", "math", { a: from("fibres"), b: 0.35 }, { op: "multiply", at: [280, 220] }),
      node("both", "math", { a: from("layers"), b: from("less") }, { op: "add", at: [520, 60] }),
      node("colours", "ramp", { value: from("both") }, { stops: [[0.3, "#9c7347"], [0.55, "#dcbd92"], [1, "#e6cba4"]], at: [760, 40] }),
    ],
    surface: { colour: from("colours"), roughness: 0.7 },
  })],
  ["marble", look("Glass and stone", 2.7, "#e9e8e4", veined("#efeeea", "#77797d", 28), { coat: 0.3, coatRoughness: 0.05 })],
  ["granite", look("Glass and stone", 2.7, "#8c8886", speckled(1.6, [[0, "#2a2a2c"], [0.3, "#6f6b69"], [0.62, "#a69e99"], [1, "#d9d3cd"]], 0.24, 0.4), { coat: 0.4, coatRoughness: 0.06 })],
  ["terracotta", look("Glass and stone", 1.9, "#b9623f", {
    nodes: [node("cloud", "noise", { size: 6, detail: 5 }, { at: [40, 40] }), node("colours", "ramp", { value: from("cloud") }, { stops: [[0.2, "#a5502f"], [0.8, "#cb7650"]], at: [280, 40] }), node("pits", "noise", { size: 0.5, detail: 2 }, { at: [40, 220] }), node("low", "math", { a: from("pits"), b: 0.05 }, { op: "multiply", at: [280, 220] })],
    surface: { colour: from("colours"), roughness: 0.92, bump: from("low") },
  })],
  ["brushed steel", look("Metal", 7.85, "#c4c7cb", {
    nodes: [node("long", "stretch", { x: 60, y: 1, z: 1 }, { at: [40, 40] }), node("lines", "noise", { place: from("long"), size: 0.25, detail: 3 }, { at: [280, 40] }), node("sheen", "range", { value: from("lines"), from: 0.18, to: 0.48 }, { at: [520, 40] }), node("colours", "ramp", { value: from("lines") }, { stops: [[0, "#b3b6bb"], [1, "#d3d6da"]], at: [520, 200] })],
    surface: { colour: from("colours"), roughness: from("sheen") },
  }, { metal: 0.94, roughness: 0.3 })],
  ["print lines", look("Printed", undefined, "", {
    nodes: [node("colour", "partColour", {}, { at: [280, 40] }), node("layers", "stripes", { size: 0.2 }, { axis: "z", at: [40, 180] }), node("round", "math", { a: from("layers"), b: 0.04 }, { op: "multiply", at: [280, 180] })],
    surface: { colour: from("colour"), bump: from("round") },
  }, { roughness: 0.38, coat: 0.2, ior: 1.46 })],
];
