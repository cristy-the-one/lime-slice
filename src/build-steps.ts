/**
 * Build steps (docs/plan-build-wins.md, W5): the order "Can it go together?" takes an assembly apart in, turned round and
 * said in words, one step a part or a group already put together. Nobody writes it. The window plays it, the page prints
 * it and the server answers it, all from here.
 */
import { fitOf, type Assembly, type FitKind } from "./assembly.ts";
import { applyPose, posedBounds, type Affine } from "./model-space.ts";
import type { Vec3 } from "./pivot.ts";
import type { PoseAnimation, PoseKey } from "./pose-anim.ts";
import type { ApartAnswer, Dir } from "./take-apart.ts";
import { roundTo } from "./values.ts";

/** One part, or a group already put together, on its way in. */
export interface BuildMove {
  parts: string[];
  /** The way it goes in, a unit vector in model space, and how far it is past everything at the start of it. */
  direction: Dir;
  travelMm: number;
  /** The part it is put on, into or against. Null when there is none, and for what is put down first. */
  onto: string | null;
}

export interface BuildStep {
  /**
   * `start`: the part everything is put on, set down first. `side`: the same for a group that is put together on its own
   * first and goes in as one. `add`: what comes in; like parts that go in the same way one after another are one step.
   */
  kind: "start" | "side" | "add";
  moves: BuildMove[];
  fit: FitKind | null;
  /** What is there when the step begins. */
  there: string[];
  text: string;
}

export interface BuildPart {
  id: string;
  /** Its name as a sentence says it. */
  name: string;
  /** The first part of its shape and name: the same for like parts. */
  alike: string;
  /** The first part of its very shape, whatever it is called: the parts list counts by it. */
  shape: string;
  /** Its solid, in mm³: a group goes by the name of its largest part. */
  volume: number;
}

const same = (a: Dir, b: Dir) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.99999;
const flip = (d: Dir): Dir => [0 - d[0], 0 - d[1], 0 - d[2]];

/** A part's name without the ending of the file it came from: "Lid.stl 2" is "Lid 2". */
const spoken = (name: string) => name.replace(/\.(stl|step|stp|obj|3mf)(?=\s|$)/gi, "");

/** "Screw 3" and "Screw (12)" are screws; "Tree 2.1 planet" and "Tree 3.4 planet" are planets of trees. */
export function plainName(name: string): string {
  return spoken(name).split(/[\s_\-–]+/).filter((word) => !/^[(#]?\d+([.,]\d+)*[)]?$/.test(word)).join(" ") || name;
}

/** The name like parts go by together: the words they share, so the planets of tree 3 alone stay "Tree 3 planet". */
export function sharedName(names: readonly string[]): string {
  const words = names.map((name) => name.split(/\s+/));
  if (names.length < 2) return names[0] ?? "";
  const shared = words.every((row) => row.length === words[0]!.length) ? words[0]!.filter((word, k) => words.every((row) => row[k] === word)).join(" ") : "";
  return shared || plainName(names[0]!);
}

/** Parts of one shape under several names: the words they share, else the names themselves, three at most. */
export function rowName(names: readonly string[]): string {
  const kinds = [...new Set(names.map(plainName))], shared = sharedName(names);
  return kinds.length === 1 || !kinds.includes(shared) ? shared : kinds.slice(0, 3).join(", ") + (kinds.length > 3 ? " …" : "");
}

/** A mesh's area and volume, which no pose changes. */
export function meshMeasure(p: Float32Array): { area: number; volume: number } {
  let area = 0, volume = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3]! - p[i]!, uy = p[i + 4]! - p[i + 1]!, uz = p[i + 5]! - p[i + 2]!, vx = p[i + 6]! - p[i]!, vy = p[i + 7]! - p[i + 1]!, vz = p[i + 8]! - p[i + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += Math.hypot(nx, ny, nz) / 2;
    volume += ((p[i]! - p[0]!) * nx + (p[i + 1]! - p[1]!) * ny + (p[i + 2]! - p[2]!) * nz) / 6;
  }
  return { area, volume: Math.abs(volume) };
}

/** Two of one shape, each turned its own way when it was made, have meshes this close in area and volume. */
const ALIKE = 0.005;

/** The turn, move and scale that took `source` to `posed`, read from its widest corner. Null when the two are not one mesh. */
function poseBetween(source: ArrayLike<number>, posed: ArrayLike<number>): Affine | null {
  if (source.length !== posed.length || source.length < 9) return null;
  let best = 0, at = -1;
  const corner = (mesh: ArrayLike<number>, i: number): Vec3[] => [0, 3, 6].map((k) => [mesh[i + k]!, mesh[i + k + 1]!, mesh[i + k + 2]!] as Vec3);
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  for (let i = 0; i + 8 < source.length; i += 9) {
    const [a, b, c] = corner(source, i) as [Vec3, Vec3, Vec3], area = Math.hypot(...cross(minus(b, a), minus(c, a)));
    if (area > best) [best, at] = [area, i];
  }
  if (at < 0) return null;
  // Each side's own axes: along one edge, the normal, and across.
  const axes = (mesh: ArrayLike<number>) => {
    const [a, b, c] = corner(mesh, at) as [Vec3, Vec3, Vec3], along = minus(b, a), length = Math.hypot(...along), n = cross(along, minus(c, a)), l = Math.hypot(...n);
    const x = along.map((v) => v / length) as Vec3, z = n.map((v) => v / l) as Vec3;
    return { a, length, rows: [x, cross(z, x), z] };
  };
  const from = axes(source), to = axes(posed), scale = to.length / from.length;
  const m = [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => scale * [0, 1, 2].reduce((sum, k) => sum + to.rows[k]![row]! * from.rows[k]![col]!, 0))) as Affine["m"];
  const moved = applyPose({ m, t: [0, 0, 0] }, from.a);
  return { m, t: minus(to.a, moved) };
}

/** Two of one shape under two names have one mesh, moved: every corner of it, so a left hand is not a right one. */
function sameShape(a: Float32Array, b: Float32Array): boolean {
  const way = poseBetween(a, b);
  if (!way || Math.abs(Math.cbrt(determinant(way.m)) - 1) > 1e-3) return false;
  for (let i = 0; i < a.length; i += 3) {
    const [x, y, z] = applyPose(way, [a[i]!, a[i + 1]!, a[i + 2]!]);
    if (Math.abs(x - b[i]!) + Math.abs(y - b[i + 1]!) + Math.abs(z - b[i + 2]!) > 0.02) return false;
  }
  return true;
}
const determinant = (m: Affine["m"]): number => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

/**
 * What the steps and the parts list need of each part. Like parts have one name but for its number and one shape; they get
 * the same `alike`, the first one's id.
 */
export function buildParts(parts: readonly { id: string; name: string; positions: Float32Array }[]): BuildPart[] {
  const firsts = new Map<string, { id: string; area: number; volume: number; shape: string }[]>(), shapes: { id: string; area: number; volume: number; positions: Float32Array }[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) <= ALIKE * Math.max(a, b);
  return parts.map(({ id, name, positions }) => {
    const { area, volume } = meshMeasure(positions), plain = plainName(name).toLowerCase();
    const known = firsts.get(plain) ?? [];
    let first = known.find((one) => near(one.area, area) && near(one.volume, volume));
    if (!first) {
      const one = shapes.find((one) => near(one.area, area) && near(one.volume, volume) && sameShape(one.positions, positions));
      if (!one) shapes.push({ id, area, volume, positions });
      firsts.set(plain, [...known, (first = { id, area, volume, shape: one?.id ?? id })]);
    }
    return { id, name: spoken(name), alike: first.id, shape: first.shape, volume };
  });
}

/** The box of parts as they stand. */
export function assemblyBox(parts: readonly { positions: Float32Array; pose: Affine }[]): { min: Dir; max: Dir } {
  const min: Dir = [Infinity, Infinity, Infinity], max: Dir = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const box = posedBounds(part.positions, part.pose);
    if (box) for (const k of [0, 1, 2] as const) { min[k] = Math.min(min[k], box.min[k]!); max[k] = Math.max(max[k], box.max[k]!); }
  }
  return { min, max };
}
/** Its largest side, in mm. */
export function assemblySize(parts: readonly { positions: Float32Array; pose: Affine }[]): number {
  const { min, max } = assemblyBox(parts);
  return Math.max(0, max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

/** What the solver keeps together (`ApartOptions.alike`). */
export const alikeOf = (parts: readonly BuildPart[]) => new Map(parts.map((part) => [part.id, part.alike]));

/** Where something that goes along `d` comes from, seen from the front of model space (from −Y): "from above". */
export function comesFrom(d: Dir): string {
  const from = flip(d);
  const words: [number, string][] = [
    [from[2], "above"], [-from[2], "below"], [from[0], "the right"], [-from[0], "the left"], [-from[1], "the front"], [from[1], "the back"],
  ];
  words.sort((a, b) => b[0] - a[0]);
  // Within some 10° of an axis is along it. Anything else is at a slant, and says both ways it leans.
  if (words[0]![0] > 0.985) return `from ${words[0]![1]}`;
  return `at a slant, from ${words[0]![1]} and ${words[1]![1]}`;
}

const VERB: Record<FitKind | "plain", [string, string]> = {
  plain: ["Slide", "onto"],
  pressed: ["Press", "into"],
  glued: ["Glue", "to"],
  threaded: ["Screw", "into"],
  snapped: ["Snap", "onto"],
};

/** A part that goes less than this far past what is there is put on it or against it: nothing guides it in. */
const PUT_MM = 0.5;

/**
 * The steps that build `assembly`, from the answer that took it apart. Parts that no pull takes apart are one piece. Null
 * when nothing comes apart, or there are fewer than two parts.
 */
export function buildSteps(answer: ApartAnswer, assembly: Assembly, parts: readonly BuildPart[]): BuildStep[] | null {
  if (!answer.steps.length) return null;
  const by = new Map(parts.map((part) => [part.id, part]));
  const name = (id: string) => by.get(id)?.name ?? id;
  const alike = (id: string | null) => (id === null ? null : by.get(id)?.alike ?? id);
  const parentOf = new Map(assembly.members.map((member) => [member.object, member.parent]));

  const touching = new Set(answer.touching.flatMap(([a, b]) => [`${a} ${b}`, `${b} ${a}`]));

  /** The largest first. */
  const sized = (ids: readonly string[]) => [...ids].sort((a, b) => (by.get(b)?.volume ?? 0) - (by.get(a)?.volume ?? 0));
  /** Of what is there, the part these go on: one they have a fit with, one they sit on and touch, any they touch, or are linked to. */
  const ontoOf = (moving: readonly string[], there: readonly string[]): { id: string; fit: FitKind | null } | null => {
    for (const id of moving) for (const other of there) {
      const fit = fitOf(assembly, id, other);
      if (fit) return { id: other, fit: fit.kind };
    }
    const linked = [...moving.map((id) => parentOf.get(id)).filter((id): id is string => !!id && there.includes(id)), ...there.filter((id) => moving.includes(parentOf.get(id) ?? ""))];
    const met = (id: string) => moving.some((other) => touching.has(`${other} ${id}`));
    const on = linked.find(met) ?? sized(there).find(met) ?? linked[0] ?? (there.length === 1 ? there[0] : undefined);
    return on === undefined ? null : { id: on, fit: null };
  };

  const steps: BuildStep[] = [];
  /** Sets that do not come apart, by their parts. */
  const locked = new Set(answer.locked.map((lock) => [...lock.parts].sort().join(" ")));
  /** The parts that go in as a group: what is put down first of those is not what the whole is put on. */
  const grouped = new Set(answer.steps.flatMap((step) => (step.parts.length > 1 ? step.parts : [])));
  // Backwards: what came off last goes on first. A group's own steps come before the step that puts it in.
  for (const step of [...answer.steps].reverse()) {
    // What is left behind and comes apart no further is what the others of its set go on, so it is put down first.
    if (step.rest.length === 1 || locked.has([...step.rest].sort().join(" "))) {
      steps.push({ kind: grouped.has(step.rest[0]!) ? "side" : "start", moves: [{ parts: sized(step.rest), direction: [0, 0, -1], travelMm: 0, onto: null }], fit: null, there: [], text: "" });
    }
    const on = ontoOf(step.parts, step.rest);
    const move: BuildMove = { parts: sized(step.parts), direction: flip(step.direction), travelMm: step.travelMm, onto: on?.id ?? null };
    const last = steps.at(-1);
    // Screw after screw, the same way, into one part or each into one of a kind: one step.
    if (
      last?.kind === "add" && step.parts.length === 1 && last.moves.every((one) => one.parts.length === 1)
      && alike(last.moves[0]!.parts[0]!) === alike(step.parts[0]!) && same(last.moves[0]!.direction, move.direction)
      && alike(last.moves[0]!.onto) === alike(move.onto) && last.fit === (on?.fit ?? null)
      && step.rest.length === last.there.length + last.moves.length
    ) {
      last.moves.push(move);
      continue;
    }
    steps.push({ kind: "add", moves: [move], fit: on?.fit ?? null, there: [...step.rest], text: "" });
  }
  for (const step of steps) step.text = sentence(step, name);
  return steps;
}

function sentence(step: BuildStep, name: (id: string) => string): string {
  const { parts, direction } = step.moves[0]!, first = name(parts[0]!);
  const what = step.moves.length > 1 ? `${step.moves.length} × ${sharedName(step.moves.map((move) => name(move.parts[0]!)))}`
    : parts.length === 1 ? first
    : parts.length === 2 ? `${first} and ${name(parts[1]!)}`
    : `${first} and the ${parts.length - 1} parts on it`;
  // Parts that are put down as one do not come apart: they are printed, or put together, as one.
  if (step.kind !== "add") return `${step.kind === "start" ? "Start" : "On the side, start"} with ${what}${parts.length > 1 ? ", in one piece" : ""}.`;
  const from = comesFrom(direction), put = step.fit === null && step.moves.every((move) => move.travelMm < PUT_MM);
  const [verb, into] = put ? ["Put", from === "from above" ? "on" : "against"] : VERB[step.fit ?? "plain"];
  const ontos = [...new Set(step.moves.map((move) => move.onto))].filter((id) => id !== null);
  const where = !ontos.length ? "into place" : ontos.length === 1 ? `${into} ${name(ontos[0]!)}` : `each ${into} its ${sharedName(ontos.map(name))}`;
  return `${verb} ${what}${parts.length > 1 ? ", already together," : ontos.length > 1 ? "," : ""} ${where}, ${from}.`;
}

/** What is there once `step` is done. */
export const thereAfter = (step: BuildStep): string[] => [...step.there, ...step.moves.flatMap((move) => move.parts)];

export interface BuildShow {
  animation: PoseAnimation;
  /** For each step, when its parts appear and when they stand, in seconds. */
  times: { from: number; to: number }[];
}

/** The step a frame belongs to. */
export function stepAt(show: BuildShow, frame: number): number {
  let at = 0;
  while (show.times[at + 1] && Math.round(show.times[at + 1]!.from * show.animation.fps) <= frame) at += 1;
  return at;
}

/** The whole build in this many seconds, but no step shorter or longer than these. */
const BUILD_S = 90;
const STEP_S: [number, number] = [0.6, 1.6];
/** The part of a step in which its parts move; for the rest they stand. */
const MOVING = 0.75;
/** How far clear of the rest a part starts, as a part of the assembly's size. */
const CLEAR = 0.15;
const stepSeconds = (steps: number) => Math.min(STEP_S[1], Math.max(STEP_S[0], BUILD_S / steps));
/**
 * How far off a step's parts start. Like parts come together: the same way and as far, so they keep their distance to each
 * other. A little farther than what is in their way, so that a part with nothing in its way is seen to come in as well.
 */
const farOff = (step: BuildStep, sizeMm: number) => Math.min(sizeMm, Math.max(...step.moves.map((move) => move.travelMm)) + sizeMm * CLEAR);
/** How long the finished assembly stands at the end. */
const DONE_S = 1.5;

/**
 * The steps as an animation: each step's parts appear on their way in and slide home, and a group put together on the side
 * is alone in the picture. `names` are the members' names as an animation knows them (`memberNamesOf`), `sizeMm` the
 * assembly's largest side: a part that comes from farther off starts that far.
 */
export function buildAnimation(steps: readonly BuildStep[], names: ReadonlyMap<string, string>, sizeMm: number, fps = 24): BuildShow {
  const name = (id: string) => names.get(id)!;
  // Whole frames, so a step begins on the frame its parts appear on.
  const frames = Math.max(4, Math.round(stepSeconds(steps.length) * fps)), moving = Math.round(frames * MOVING);
  const keys: PoseKey[] = [], times: BuildShow["times"] = [];
  let shown = new Set<string>();
  for (const [index, step] of steps.entries()) {
    const from = (index * frames) / fps, to = (index * frames + moving) / fps;
    times.push({ from, to });
    const after = new Set(thereAfter(step));
    const hide = index === 0 ? [...names.keys()].filter((id) => !after.has(id)) : [...shown].filter((id) => !after.has(id));
    const show = index === 0 ? [] : [...after].filter((id) => !shown.has(id));
    const key: PoseKey = { t: from, ...(hide.length ? { hide: hide.map(name) } : {}), ...(show.length ? { show: show.map(name) } : {}) };
    if (step.kind === "add") {
      const far = farOff(step, sizeMm);
      const at = (mm: number) => Object.fromEntries(step.moves.flatMap((move) => move.parts.map((id) => [name(id), move.direction.map((v) => roundTo(-v * mm, 3)) as [number, number, number]])));
      key.apart = at(far);
      // A group stood where it was put together until now: it jumps out in one frame, it does not drift there.
      if (step.moves[0]!.parts.length > 1) keys.push({ t: from - 1 / fps, apart: at(0) });
      keys.push(key, { t: to, ease: "inOut", apart: at(0) });
    } else keys.push(key);
    shown = after;
  }
  keys.push({ t: (steps.length * frames) / fps + DONE_S });
  return { animation: { fps, keys }, times };
}

/** Text as a Rust string. */
const quoted = (text: string) => JSON.stringify(text).replace(/\\u([0-9a-f]{4})/gi, "\\u{$1}").replace(/\\[bf]/g, " ");

/**
 * The same build as an animation script: a table with a row a step, to correct by hand, and the few lines that play it.
 * `names` and `sizeMm` as for `buildAnimation`.
 */
export function buildScript(title: string, steps: readonly BuildStep[], names: ReadonlyMap<string, string>, sizeMm: number): string {
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const rows = steps.map((step, index) => {
    const parts = step.moves.flatMap((move) => move.parts).map((id) => quoted(names.get(id)!)).join(", ");
    const far = step.kind === "add" ? farOff(step, sizeMm) : 0;
    const off = step.moves[0]!.direction.map((v) => { const mm = Math.round(-v * far * 100) / 100 + 0; return Number.isInteger(mm) ? `${mm}.0` : String(mm); });
    return `        // ${index + 1}. ${line(step.text)}\n        (vec![${parts}], [${off.join(", ")}], ${step.kind !== "add"}),`;
  });
  return `//! title: ${line(title)}
//! description: Puts the assembly together one step at a time, each part sliding home along its own straight line.
//! kind: animation
//! api: 1.31
// Made by Lime Slice from the order "Can it go together?" found. A row is a step: what comes in, how far off it starts
// (mm along x, y and z), and whether it starts afresh: the picture is cleared first, for a group put together on the side.
use lime_recipe::anim::{Animation, Ease, Pose};
use lime_recipe::Session;

fn main() {
    let mut s = Session::start();
    let fps = s.count("fps", 24).range(4, 60).label("Frames a second").get();
    let seconds = s.number("seconds", ${stepSeconds(steps.length).toFixed(2)}).range(0.2, 20.0).label("Seconds a step").get();
    let steps: Vec<(Vec<&str>, [f64; 3], bool)> = vec![
${rows.join("\n")}
    ];
    // Whole frames, so a step begins on the frame its parts appear on.
    let frames = (seconds * fps as f64).round().max(4.0);
    let moving = (frames * ${MOVING}).round();
    let at = |frame: f64| frame / fps as f64;
    let mut a = Animation::new(fps);
    for (index, (parts, off, afresh)) in steps.iter().enumerate() {
        let from = index as f64 * frames;
        let mut begin = if *afresh { Pose::new().hide("*") } else { Pose::new() };
        let still = [0.0, 0.0, 0.0];
        let (mut before, mut home) = (Pose::new(), Pose::new());
        for name in parts.iter() {
            begin = begin.show(name).apart(name, *off);
            before = before.apart(name, still);
            home = home.apart(name, still);
        }
        // A group stood where it was put together until now: it jumps out in one frame, it does not drift there.
        if index > 0 && parts.len() > 1 { a.key(at(from - 1.0), before); }
        a.key(at(from), begin);
        a.key(at(from + moving), home).ease(Ease::InOut);
    }
    a.key(at(steps.len() as f64 * frames) + ${DONE_S.toFixed(1)}, Pose::new());
    s.animate(&a).unwrap_or_else(|r| s.refuse(&r.reason));
}
`;
}
