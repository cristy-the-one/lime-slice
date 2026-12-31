/**
 * What the material designer can suggest (src/app/material-designer-hints.ts shows it): what a plug takes, which ends are
 * still loose, and effects that are laid over what is there. Every offer is a whole board, wired up to the surface, so it
 * can be tried on and taken in one click.
 */
import { NODES, SURFACE, type Graph, type Input, type MaterialNode, type NodeKind, type Plug, type SurfaceInput } from "./material-nodes.ts";

export interface Board { graph: Graph; surfaceAt: [number, number] }
/** `via`: the nodes it puts in, by name. `fresh`: which nodes of the board are new. */
export interface Offer { name: string; via: string[]; board: Board; fresh: string[] }
export interface Hint { title: string; says: string; offers: Offer[]; example?: { chain: string[]; makes: string } }

type Slot = { plug: Plug; label: string; value?: number | string; min?: number; max?: number; typed?: boolean };
type Link = { node: string };
const COLUMN = 230;
const isLink = (input: Input | undefined): input is Link => typeof input === "object" && input !== null;
const slotsOf = (graph: Graph, id: string): Record<string, Slot> => (id === "surface" ? SURFACE : NODES[graph.nodes.find((node) => node.id === id)!.kind].in);
const heightOf = (node: MaterialNode): number => 40 + 26 * (Object.keys(NODES[node.kind].in).length + ["axis", "op", "shape", "form", "edge"].filter((one) => one in NODES[node.kind]).length + (node.stops ? node.stops.length + 2 : 0));

/** The nearest free place for a node at or below `near`. */
export function roomFor({ graph, surfaceAt }: Board, node: MaterialNode, near: readonly [number, number]): [number, number] {
  const high = heightOf(node) + 14, spot: [number, number] = [Math.round(near[0]), Math.round(near[1])], boxes = [...graph.nodes.map((one) => [one.at ?? [0, 0], heightOf(one) + 14] as const), [surfaceAt, 210] as const];
  while (boxes.some(([[left, top], tall]) => Math.abs(left! - spot[0]) < 200 && top! < spot[1] + high && spot[1] < top! + tall)) spot[1] += 20;
  return spot;
}

/** A board being changed: nodes are put where there is room, and noted as new. */
function work({ graph: was, surfaceAt }: Board) {
  const graph = structuredClone(was), fresh: string[] = [], surface = graph.surface as Record<string, Input>;
  const nodeOf = (id: string) => graph.nodes.find((node) => node.id === id)!;
  const at = (id: string): [number, number] => (id === "surface" ? surfaceAt : (nodeOf(id).at ?? [0, 0]));
  const inputs = (id: string): Record<string, Input> => (id === "surface" ? surface : (nodeOf(id).in ??= {}));
  const add = (kind: NodeKind, takes: Record<string, Input>, near: readonly [number, number], more: Partial<MaterialNode> = {}): Link => {
    let n = 1;
    while (graph.nodes.some((node) => node.id === `${kind}${n}`)) n++;
    const node: MaterialNode = { id: `${kind}${n}`, kind, in: takes, ...more };
    graph.nodes.push({ ...node, at: roomFor({ graph, surfaceAt }, node, near) });
    fresh.push(node.id);
    return { node: node.id };
  };
  const offer = (name: string): Offer => ({ name, via: fresh.map((id) => NODES[nodeOf(id).kind].label), board: { graph, surfaceAt }, fresh });
  return { graph, fresh, surface, at, inputs, add, offer };
}
type Work = ReturnType<typeof work>;

// --- Colours to go with the one that is there.
const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const shade = (hex: string, by: number): string => `#${rgb(hex).map((v) => Math.round(Math.min(255, v * by)).toString(16).padStart(2, "0")).join("")}`;
/** One that shows on it: cream on a dark one, near black on a light one or on a pattern. */
const contrast = (input: Input | undefined): string => (typeof input === "string" && rgb(input).reduce((sum, v) => sum + v, 0) < 330 ? "#efe9dc" : "#25282c");

/** The patterns, in sizes that show on a part of a few centimetres. */
const PATTERNS = {
  noise: { size: 8, detail: 4 }, rings: { size: 4 }, stripes: { size: 4 }, cells: { size: 3 }, checks: { size: 7 }, bricks: { long: 14, high: 6, gap: 0.8 }, distance: { x: 14, z: 6, size: 24 }, angle: { times: 1 },
} as const satisfies Partial<Record<NodeKind, Record<string, number>>>;
const PATTERN_KINDS = Object.keys(PATTERNS) as (keyof typeof PATTERNS)[];
const isPattern = (kind: NodeKind): boolean => kind in PATTERNS;

/** Brings a pattern to an input of the surface or of a node, through what it needs to get there. */
function lead(w: Work, value: Link, to: string, key: string): void {
  const takes = w.inputs(to), was = takes[key], [x, y] = w.at(to), before: [number, number] = [x - COLUMN, y];
  if (slotsOf(w.graph, to)[key]!.plug === "colour") {
    const plain = typeof was === "string" ? was : "#c8ccd0";
    // A colour that comes from somewhere stays: the pattern lays another one over it.
    takes[key] = isLink(was) ? w.add("mix", { a: was, b: contrast(was), share: value }, before) : w.add("ramp", { value }, before, { stops: [[0.2, shade(plain, 0.45)], [0.8, plain]] });
  } else if (to === "surface" && key === "bump") {
    const raised = w.add("math", { a: value, b: 0.3 }, before, { op: "multiply" });
    takes[key] = isLink(was) ? w.add("math", { a: was, b: raised }, before, { op: "add" }) : raised;
  } else if (to === "surface") {
    const v = typeof was === "number" ? was : 0.5, limits = key === "roughness" ? [Math.max(0.05, v - 0.3), Math.min(1, v + 0.3)] : key === "coat" ? [0, 0.8] : [0, 1];
    takes[key] = w.add("range", { value, from: limits[0]!, to: limits[1]! }, before);
  } else takes[key] = value;
  // A source that stood beside or behind what it now feeds moves to its left, so that the wires run one way.
  const source = w.graph.nodes.find((node) => node.id === value.node)!, first = w.fresh.at(-1), fed = first && first !== source.id ? w.at(first) : null;
  if (fed && source.at && source.at[0] > fed[0] - 200 && !Object.values(source.in ?? {}).some(isLink)) {
    const others = { graph: { ...w.graph, nodes: w.graph.nodes.filter((node) => node !== source) }, surfaceAt: w.at("surface") };
    source.at = roomFor(others, source, [fed[0] - COLUMN, fed[1]]);
  }
}

const NUMBERS: SurfaceInput[] = ["colour", "roughness", "metal", "bump"];

/** Every node that the surface uses, straight or through others. */
function used(graph: Graph): Set<string> {
  const seen = new Set<string>(), visit = (inputs: object | undefined) => { for (const input of Object.values(inputs ?? {}) as Input[]) if (isLink(input) && !seen.has(input.node)) { seen.add(input.node); visit(graph.nodes.find((node) => node.id === input.node)?.in); } };
  visit(graph.surface);
  return seen;
}

/** Plugs that wait for something, as "node:plug": a result that goes nowhere, a node that has no pattern to work on. */
export function gapsOf(graph: Graph): Set<string> {
  const gaps = new Set<string>(), reached = used(graph);
  if (!graph.nodes.some((node) => isPattern(node.kind))) gaps.add("surface:in-colour");
  for (const node of graph.nodes) {
    if (!reached.has(node.id)) gaps.add(`${node.id}:out`);
    const has = (key: string) => isLink(node.in?.[key]);
    if ((node.kind === "ramp" || node.kind === "range" || node.kind === "repeat") && !has("value")) gaps.add(`${node.id}:in-value`);
    if (node.kind === "mix" && !has("share") && !has("a") && !has("b")) gaps.add(`${node.id}:in-share`);
    if (node.kind === "math" && !has("a") && !has("b")) gaps.add(`${node.id}:in-a`);
  }
  return gaps;
}

const SURFACE_SAYS: Record<SurfaceInput, string> = {
  colour: "A pattern gets here through a Colour ramp.",
  roughness: "0 mirrors, 1 is chalk. A pattern makes it change over the part.",
  metal: "0 is not metal, 1 is. A pattern makes some of it metal.",
  coat: "A layer of varnish, 0 to 1.",
  clear: "0 is solid, 1 is glass.",
  bump: "Raises the surface, in mm. A pattern makes a relief.",
};
const SLOT_SAYS: Partial<Record<string, string>> = {
  place: "Where the pattern is read. A Bend makes it wander, a Stretch draws it out.",
  size: "How large, in mm. Larger is calmer.",
  value: "Wants a pattern: this node says what its 0 to 1 becomes.",
  share: "A pattern here says where the second colour goes.",
  a: "The first of the two.", b: "The second of the two.",
  times: "How often it counts to 1 on the way round.",
  detail: "How many finer rounds are added.", by: "How far it wanders, in mm.",
  from: "What 0 becomes.", to: "What 1 becomes.",
};
const GIVES_SAYS: Record<Plug, string> = {
  number: "A number, 0 to 1. A Colour ramp turns it into a colour.",
  colour: "A colour, for Colour or for Mix colours.",
  place: "A place, for the Place of a pattern.",
};
const NODE_HINTS: Record<NodeKind, { says: string; chain: string[]; makes: string }> = {
  place: { says: "Where a point lies in the part. Patterns take it by themselves.", chain: ["Place in the part", "Bend", "Rings"], makes: "wandering rings" },
  partColour: { says: "The part's own colour, from Pose.", chain: ["Part colour", "Mix colours", "Colour"], makes: "rust on any colour" },
  stretch: { says: "Draws a pattern out along an axis.", chain: ["Stretch", "Noise", "Roughness"], makes: "brushed metal" },
  move: { says: "Shifts a pattern, in mm.", chain: ["Move", "Rings", "Colour ramp"], makes: "wood off its middle" },
  bend: { says: "Makes a straight pattern wander.", chain: ["Bend", "Rings", "Colour ramp"], makes: "wood" },
  noise: { says: "Soft clouds. Small and stretched, it is grain.", chain: ["Noise", "Colour ramp", "Colour"], makes: "terracotta" },
  rings: { says: "Rings round an axis, as in a tree.", chain: ["Bend", "Rings", "Colour ramp"], makes: "wood" },
  stripes: { says: "Layers along an axis.", chain: ["Stripes", "Math", "Bump"], makes: "print lines" },
  checks: { says: "A chessboard: 0 or 1.", chain: ["Checks", "Mix colours", "Colour"], makes: "tiles" },
  bricks: { says: "1 on a brick, 0 in the gap.", chain: ["Bricks", "Mix colours", "Colour"], makes: "a wall" },
  distance: { says: "How far from a point, a line or a plane. From a plane it has a sign.", chain: ["Distance", "Mix colours", "Colour"], makes: "a fade" },
  angle: { says: "Goes from 0 to 1 once round an axis.", chain: ["Angle", "Colour ramp", "Colour"], makes: "a beach ball" },
  repeat: { says: "Starts a number over again, every so far.", chain: ["Distance", "Repeat", "Mix colours"], makes: "ripples" },
  cells: { says: "Grains, each with a number, or how far to its edge.", chain: ["Cells", "Colour ramp", "Colour"], makes: "granite" },
  ramp: { says: "Turns a number into a colour, stop by stop.", chain: ["Cells", "Colour ramp", "Colour"], makes: "granite" },
  mix: { says: "Lays one colour over another. Share says where.", chain: ["Noise", "Mix colours", "Colour"], makes: "patches" },
  math: { says: "Makes a pattern stronger or weaker, or joins two.", chain: ["Rings", "Math", "Colour ramp"], makes: "rings with grain" },
  range: { says: "Keeps a pattern between two limits.", chain: ["Noise", "Range", "Roughness"], makes: "worn spots" },
};

/** What an open plug or a node says, and what can be put there. `plug` is "out", "in-<key>" or "head". */
export function hintFor(board: Board, id: string, plug: string): Hint {
  const { graph } = board, node = graph.nodes.find((one) => one.id === id), label = node ? NODES[node.kind].label : "Surface";
  if (plug === "head") {
    if (!node) return { title: label, says: "What the part shows. Wires bring patterns to it.", offers: [], example: { chain: ["Noise", "Colour ramp", "Colour"], makes: "clouds of colour" } };
    const { says, chain, makes } = NODE_HINTS[node.kind];
    return { title: label, says, offers: [], example: { chain, makes } };
  }
  if (plug === "out") return { title: label, says: used(graph).has(id) ? GIVES_SAYS[NODES[node!.kind].gives] : `Goes nowhere yet. ${GIVES_SAYS[NODES[node!.kind].gives]}`, offers: onwards(board, id) };
  const key = plug.slice(3), slot = slotsOf(graph, id)[key]!;
  return { title: slot.label, says: (id === "surface" ? SURFACE_SAYS[key as SurfaceInput] : SLOT_SAYS[key]) ?? "", offers: into(board, id, key) };
}

/** What can come into a plug. */
function into(board: Board, id: string, key: string): Offer[] {
  const slot = slotsOf(board.graph, id)[key]!, was = (id === "surface" ? (board.graph.surface as Record<string, Input>) : (board.graph.nodes.find((node) => node.id === id)!.in ?? {}))[key];
  if (slot.typed || ["size", "detail", "by", "from", "to", "times"].includes(key)) return [];
  const before = (w: Work): [number, number] => { const [x, y] = w.at(id); return [x - COLUMN, y]; };
  if (slot.plug === "place") {
    const place: Record<string, Input> = isLink(was) ? { place: was } : {}, bend = work(board), long = work(board);
    bend.inputs(id)[key] = bend.add("bend", { ...place, size: 16, by: 4 }, before(bend));
    long.inputs(id)[key] = long.add("stretch", { ...place, x: 1, y: 1, z: 8 }, before(long));
    return [bend.offer("Bend"), long.offer("Stretch")];
  }
  if (isLink(was) && slot.plug === "number") {
    const math = work(board), range = work(board);
    math.inputs(id)[key] = math.add("math", { a: was, b: 1.6 }, before(math), { op: "multiply" });
    range.inputs(id)[key] = range.add("range", { value: was, from: 0.2, to: 0.6 }, before(range));
    return [math.offer("Math"), range.offer("Range")];
  }
  return PATTERN_KINDS.map((kind) => {
    const w = work(board), [x, y] = w.at(id), through = id === "surface" || slot.plug === "colour" ? 2 : 1;
    lead(w, w.add(kind, { ...PATTERNS[kind] }, [x - COLUMN * through, y]), id, key);
    return w.offer(NODES[kind].label);
  });
}

/** Where a result can go. Nodes that wait for one come first. */
function onwards(board: Board, id: string): Offer[] {
  const { graph } = board, gives = NODES[graph.nodes.find((node) => node.id === id)!.kind].gives, offers: Offer[] = [], taken = new Set<string>();
  const upstream = new Set<string>([id]), climb = (of: string) => { for (const input of Object.values(graph.nodes.find((node) => node.id === of)?.in ?? {})) if (isLink(input) && !upstream.has(input.node)) { upstream.add(input.node); climb(input.node); } };
  climb(id);
  for (const node of graph.nodes) for (const [key, slot] of Object.entries(slotsOf(graph, node.id))) {
    if (upstream.has(node.id) || slot.plug !== gives || slot.typed || isLink(node.in?.[key]) || !(gives === "place" || gapsOf(graph).has(`${node.id}:in-${key}`))) continue;
    const w = work(board);
    w.inputs(node.id)[key] = { node: id };
    const name = NODES[node.kind].label;
    if (taken.has(name)) continue;
    taken.add(name);
    offers.push(w.offer(name));
  }
  if (gives === "place") for (const kind of PATTERN_KINDS) {
    if (taken.has(NODES[kind].label)) continue;
    const w = work(board), [x, y] = w.at(id);
    lead(w, w.add(kind, { ...PATTERNS[kind], place: { node: id } }, [x + COLUMN, y]), "surface", "colour");
    offers.push(w.offer(NODES[kind].label));
  }
  else if (gives === "colour") {
    const w = work(board), was = w.surface.colour, [x, y] = board.surfaceAt;
    if (used(graph).has(id)) return offers;
    // Over a colour that comes from somewhere else, some clouds decide where this one goes.
    w.surface.colour = isLink(was) ? w.add("mix", { a: was, b: { node: id }, share: w.add("noise", { ...PATTERNS.noise }, [x - COLUMN * 2, y]) }, [x - COLUMN, y]) : { node: id };
    offers.push(w.offer("Colour"));
  } else for (const key of NUMBERS) {
    if (isLink(graph.surface[key]) && upstream.has((graph.surface[key] as Link).node)) continue;
    const w = work(board);
    lead(w, { node: id }, "surface", key);
    offers.push(w.offer(SURFACE[key].label));
  }
  return offers.slice(0, 6);
}

/** A wire dropped where its kind does not fit, when one node between them makes it fit: a number becomes a colour in a ramp. */
export function bridge(board: Board, from: string, to: string, key: string): Offer | null {
  const gives = NODES[board.graph.nodes.find((node) => node.id === from)!.kind].gives;
  if (gives !== "number" || slotsOf(board.graph, to)[key]?.plug !== "colour") return null;
  const w = work(board);
  lead(w, { node: from }, to, key);
  return w.offer(slotsOf(board.graph, to)[key]!.label);
}

/** An effect laid over the material as it is. `chain` is the way through the nodes, `how` what each does. */
export interface Effect { name: string; chain: string[]; how: string; lay(board: Board): Offer }

const effect = (name: string, chain: string[], how: string, columns: number, make: (e: Laying) => void): Effect => ({
  name, chain, how,
  lay(board) {
    const w = work(board), [x] = board.surfaceAt, base = Math.max(board.surfaceAt[1] + 230, ...board.graph.nodes.map((node) => (node.at?.[1] ?? 0) + heightOf(node) + 40));
    const add: Laying["add"] = (kind, takes, column, row = 0, more = {}) => w.add(kind, takes, [x - COLUMN * (columns - column), base + row * 150], more);
    const s = w.surface;
    make({
      add, colour: () => s.colour ?? "#ffffff", number: (key) => s[key] ?? SURFACE[key].value, set: (key, input) => { s[key] = input; },
      over: (colour, share, column) => { s.colour = add("mix", { a: s.colour ?? "#ffffff", b: colour, share }, column); },
      towards: (key, share, to, column, row) => { s[key] = add("range", { value: share, from: s[key] ?? SURFACE[key].value, to }, column, row); },
      raise: (value, by, column, row) => { const raised = add("math", { a: value, b: by }, column, row, { op: "multiply" }), was = s.bump; s.bump = isLink(was) ? add("math", { a: was, b: raised }, column, (row ?? 0) + 1, { op: "add" }) : raised; },
      sharp: (value, from, by, column) => add("math", { a: add("math", { a: value, b: from }, column, 0, { op: "subtract" }), b: by }, column + 1, 0, { op: "multiply" }),
    });
    // What only fed something this effect replaced goes with it.
    const before = used(board.graph), after = used(w.graph);
    w.graph.nodes = w.graph.nodes.filter((node) => after.has(node.id) || !before.has(node.id));
    return w.offer(name);
  },
});
interface Laying {
  add(kind: NodeKind, takes: Record<string, Input>, column: number, row?: number, more?: Partial<MaterialNode>): Link;
  colour(): Input;
  number(key: Exclude<SurfaceInput, "colour">): Input;
  set(key: SurfaceInput, input: Input): void;
  /** Lays a colour over the one there, where `share` says. */
  over(colour: string, share: Link, column: number): void;
  /** Takes a number of the surface to another one, where `share` says. */
  towards(key: "roughness" | "metal" | "coat", share: Link, to: number, column: number, row: number): void;
  raise(value: Link, by: number, column: number, row?: number): void;
  /** A pattern with an edge: what lies above `from`, made steep. */
  sharp(value: Link, from: number, by: number, column: number): Link;
}

/** Thin lines where clouds are at their middle: 0 on a vein, rising beside it. */
const veins = (e: Laying, size: number, thin: number): Link => {
  const cloud = e.add("noise", { place: e.add("bend", { size, by: size * 0.7 }, 0), size: size * 0.8, detail: 5 }, 1), off = e.add("math", { a: cloud, b: 0.5 }, 2, 0, { op: "subtract" });
  return e.add("math", { a: e.add("math", { a: off, b: off }, 3, 0, { op: "multiply" }), b: thin }, 4, 0, { op: "multiply" });
};

export const EFFECTS: readonly Effect[] = [
  effect("Rust", ["Noise", "Math", "Mix colours", "Colour"], "Noise says where. Math gives the patches an edge, and Mix colours lays the rust there.", 4, (e) => {
    const where = e.sharp(e.add("noise", { size: 9, detail: 5 }, 0), 0.5, 5, 1);
    e.over("#8a4a22", where, 3);
    e.towards("roughness", where, 0.95, 3, 1);
    if (e.number("metal") !== 0) e.towards("metal", where, 0, 3, 2);
  }),
  effect("Dirt", ["Noise", "Range", "Mix colours", "Colour"], "Large Noise, held back by a Range, darkens the colour in Mix colours.", 3, (e) => {
    const where = e.add("range", { value: e.add("noise", { size: 12, detail: 5 }, 0), from: -0.5, to: 1.6 }, 1);
    e.over("#2a2018", where, 2);
    e.towards("roughness", where, 0.9, 2, 1);
  }),
  effect("Speckles", ["Cells", "Math", "Mix colours", "Colour"], "Each of the Cells has a number. Math keeps the highest, and Mix colours paints those.", 4, (e) => { const other = contrast(e.colour()); e.over(other, e.sharp(e.add("cells", { size: 1.8 }, 0), 0.72, 12, 1), 3); }),
  effect("Veins", ["Bend", "Noise", "Math", "Mix colours"], "Bent Noise is 0.5 along winding lines. Math folds it there into thin veins.", 6, (e) => { const was = e.colour(), vein = contrast(was); e.set("colour", e.add("mix", { a: vein, b: was, share: veins(e, 20, 260) }, 5)); }),
  effect("Gold veins", ["Bend", "Noise", "Math", "Metal"], "Bent Noise, folded by Math into thin veins. A Range makes only those metal.", 6, (e) => {
    const beside = veins(e, 22, 320), was = e.colour();
    e.set("colour", e.add("mix", { a: "#e2b04a", b: was, share: beside }, 5));
    e.set("metal", e.add("range", { value: beside, from: 1, to: e.number("metal") }, 5, 1));
    e.set("roughness", e.add("range", { value: beside, from: 0.18, to: e.number("roughness") }, 5, 2));
  }),
  effect("Year rings", ["Bend", "Rings", "Math", "Mix colours"], "A Bend makes the Rings wander, as in wood. Math keeps them soft.", 4, (e) => e.over("#3a2417", e.add("math", { a: e.add("rings", { place: e.add("bend", { size: 24, by: 3 }, 0), size: 3 }, 1, 0, { axis: "z" }), b: 0.6 }, 2, 0, { op: "multiply" }), 3)),
  effect("Grain", ["Stretch", "Noise", "Math", "Mix colours"], "A Stretch along Z draws fine Noise out into fibres.", 4, (e) => e.over("#33221a", e.add("math", { a: e.add("noise", { place: e.add("stretch", { x: 1, y: 1, z: 16 }, 0), size: 0.9, detail: 3 }, 1), b: 0.6 }, 2, 0, { op: "multiply" }), 3)),
  effect("Stripes", ["Stripes", "Math", "Mix colours", "Colour"], "Stripes rise and fall. Math makes their edge hard.", 4, (e) => { const other = contrast(e.colour()); e.over(other, e.sharp(e.add("stripes", { size: 7 }, 0, 0, { axis: "z" }), 0.5, 25, 1), 3); }),
  effect("Zebra", ["Bend", "Stripes", "Math", "Mix colours"], "A strong Bend makes the Stripes wander. Math makes their edge hard.", 5, (e) => { const other = contrast(e.colour()); e.over(other, e.sharp(e.add("stripes", { place: e.add("bend", { size: 14, by: 7 }, 0), size: 6 }, 1, 0, { axis: "z" }), 0.5, 20, 2), 4); }),
  effect("Checks", ["Checks", "Mix colours", "Colour"], "Checks are 0 or 1, and Mix colours takes one colour or the other.", 2, (e) => { const other = contrast(e.colour()); e.over(other, e.add("checks", { size: 7 }, 0), 1); }),
  effect("Bricks", ["Bricks", "Mix colours", "Colour"], "Bricks are 0 in the gap. Mix colours fills it, and Math lowers it.", 2, (e) => {
    const wall = e.add("bricks", { ...PATTERNS.bricks }, 0), was = e.colour();
    e.set("colour", e.add("mix", { a: "#cfc7b8", b: was, share: wall }, 1));
    if (e.number("metal") !== 0) e.set("metal", e.add("range", { value: wall, from: 0, to: e.number("metal") }, 1, 2));
    e.raise(wall, 0.4, 1, 1);
  }),
  effect("Cracks", ["Cells", "Math", "Mix colours", "Colour"], "Cells can say how far it is to their edge. Math widens that, and Mix colours darkens the line.", 4, (e) => {
    const was = e.colour(), plates = e.add("math", { a: e.add("cells", { place: e.add("bend", { size: 5, by: 1.2 }, 0), size: 7 }, 1, 0, { edge: true }), b: 9 }, 2, 0, { op: "multiply" });
    e.set("colour", e.add("mix", { a: "#1d1a17", b: was, share: plates }, 3));
    e.raise(e.add("range", { value: plates, from: 0, to: 1 }, 2, 1), 0.35, 3, 1);
  }),
  effect("Fade", ["Distance", "Mix colours", "Colour"], "Distance from a plane rises along an axis, so one colour turns into the other.", 2, (e) => { const other = contrast(e.colour()); e.over(other, e.add("distance", { z: -14, size: 28 }, 0, 0, { shape: "plane", axis: "z" }), 1); }),
  effect("Beach ball", ["Angle", "Colour ramp", "Colour"], "The Angle goes once from 0 to 1. A Colour ramp with hard edges cuts it into slices.", 2, (e) => e.set("colour", e.add("ramp", { value: e.add("angle", { times: 1 }, 0, 0, { axis: "z" }) }, 1, 0, { hard: true, stops: [[0, "#e8402c"], [0.166, "#f4f1e8"], [0.333, "#f2b134"], [0.5, "#f4f1e8"], [0.666, "#2f7fc4"], [0.833, "#f4f1e8"]] }))),
  effect("Ripples", ["Distance", "Repeat", "Math", "Bump"], "Distance from a point, started over every 4 mm by Repeat: rings in water.", 3, (e) => {
    const rings = e.add("repeat", { value: e.add("distance", { x: 9, y: -9, z: 6, size: 1 }, 0), size: 4 }, 1, 0, { form: "sine" });
    e.raise(rings, 0.6, 2);
  }),
  effect("Camouflage", ["Bend", "Cells", "Colour ramp", "Colour"], "Bent Cells make the shapes. A Colour ramp with hard steps gives each its colour.", 3, (e) => {
    const shapes = e.add("cells", { place: e.add("bend", { size: 6, by: 4 }, 0), size: 8 }, 1);
    e.set("colour", e.add("ramp", { value: shapes }, 2, 0, { stops: [[0, "#4b5338"], [0.35, "#4b5338"], [0.36, "#7d7a55"], [0.65, "#7d7a55"], [0.66, "#5e4632"], [0.86, "#5e4632"], [0.87, "#23261f"], [1, "#23261f"]] }));
  }),
  effect("Brushed", ["Stretch", "Noise", "Range", "Roughness"], "Noise drawn out by a Stretch, brought to Roughness by a Range. Best on metal.", 3, (e) => {
    const was = e.number("roughness"), v = typeof was === "number" ? was : 0.35;
    e.set("roughness", e.add("range", { value: e.add("noise", { place: e.add("stretch", { x: 60, y: 1, z: 1 }, 0), size: 0.35, detail: 3 }, 1), from: Math.max(0.05, v - 0.2), to: Math.min(1, v + 0.3) }, 2));
  }),
  effect("Hammered", ["Noise", "Math", "Bump"], "Smooth Noise, made low by Math, raises the surface through Bump.", 2, (e) => e.raise(e.add("noise", { size: 5, detail: 1 }, 0), 0.9, 1)),
  effect("Rough touch", ["Noise", "Math", "Bump"], "Very fine Noise, raised a little by Math, feels like sand or stone.", 2, (e) => { e.raise(e.add("noise", { size: 0.9, detail: 2 }, 0), 0.22, 1); if (typeof e.number("roughness") === "number") e.set("roughness", 0.9); }),
  effect("Print lines", ["Stripes", "Math", "Bump"], "Stripes along Z, raised a little, are the layers of a print.", 2, (e) => e.raise(e.add("stripes", { size: 0.6 }, 0, 0, { axis: "z" }), 0.12, 1)),
];
