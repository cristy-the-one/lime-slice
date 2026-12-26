/** Shared, side-effect-free sampling of named assembly poses. Times and angles are seconds and degrees. */
import { jointAt, memberPose, readJoint, rotationQuaternion, solveAssembly, type Assembly, type Member, type PoseOf } from "./assembly.ts";
import { boundsOf, type Bounds } from "./mesh-place.ts";
import { applyPose, boxUnder, inversePose, thenPose, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";
import { alignedHinge, poseChain, pullChain, solvePose, turnBall, turnHinge } from "./pose.ts";
import { interference, MESH_TOLERANCE_MM } from "./interference.ts";
import { fitPairs } from "./fits.ts";
import { trainOf, trainTurn } from "./gear-train.ts";
import { loopFollowerIds, loopKeyRefusals, loopSentence, solveLoops, walkLoops } from "./pose-loops.ts";
import { clampSpringMove, passThroughSteps, solveSprings, springKeySentence, springMeshForLength, springSolidWords, SpringMeshCache, type SolvedSpring } from "./pose-springs.ts";
import { solveBearings, type BearingUnwrapState } from "./pose-bearings.ts";
import type { BearingParams } from "./model-bearing.ts";
import type { SpringParams } from "./model-spring.ts";
import { frameGoals, solvePlanted, type FrameReach, type Plant } from "./pose-plant.ts";
import { memberNamesOf, membersMatching } from "./anim-members.ts";
import { mixColours, partColourOf } from "./part-colour.ts";

export type Quaternion = [number, number, number, number];
export type Aim = number | "rest" | "aligned" | "min" | "max" | { fraction: number } | { rotation: Quaternion } | { reach: { at: Vec3; to: Vec3; from?: string } };
/**
 * `apart` and `hide`/`show` move no joint and need none (docs/plan-build-wins.md, W5: parts that come in one by one).
 * `apart` is how far a member stands from where its joints put it, mm along model space's axes: that member only, not
 * what sits on it. It runs from key to key as an angle does. `hide` takes members out of the picture at the key's time,
 * and out of the crossing check, until `show` brings them back. In one key `show` has the last word, so `hide: ["*"]` with
 * a `show` leaves only what it names.
 *
 * A key's `colors` and its `background` change at its time, a cut. With `fade` they run there from the last key that set
 * each, over the time between and with the key's `ease`, as an angle does: a member no earlier key or palette colours from
 * its own colour, else its palette colour; a background from the script's.
 */
export interface PoseKey { t: number; line?: number; ease?: "linear" | "inOut"; hold?: number; set?: Record<string, Aim>; rest?: boolean; colors?: Record<string, string>; background?: string; fade?: boolean; apart?: Record<string, Vec3>; hide?: string[]; show?: string[] }
export interface PoseAnimation { fps: number; keys: PoseKey[]; colors?: Record<string, string>; background?: string }
/** A background as a script, a tool call or the save dialog gives it. */
export const BACKGROUND_REFUSAL = "A background is a colour written #rrggbb, such as #e07040.";
export const isBackground = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
/** `positions` and `centre` are in the part frame, before its model pose. */
/** `chordMm`: a solid's kernel mesh carries the chord it was made at, for contact reads (src/contact.ts `ContactPart`). */
export interface AnimationPart { object: string; name: string; positions?: Float32Array; centre?: Vec3; chordMm?: number; spring?: SpringParams | null; bearing?: BearingParams | null; /** The part's own display colour, `#rrggbb` (`PlateObject.color`): frames draw it where the script and the call colour nothing. */ colour?: string; /** A part of glass (`PlateObject.glass`): the server's frames draw it see-through, as Pose does. */ glass?: true; /** A part for show (`forShow`): drawn, and in nobody's way. */ show?: true }
export interface RigMember { object: string; name: string; parent: string | null; joint: Member["joint"]; aligned?: number }
export interface AnimationIssue { line?: number; reason: string }
/**
 * A warning. One about two parts that cross names them (`pair`), says on how many frames (`frames`), the first of them
 * (1-based) and its time, or that they already overlap at rest and the animation keeps them so (`atRest`).
 */
export interface AnimationWarning extends AnimationIssue { pair?: [string, string]; frames?: number; firstFrame?: number; timeS?: number; atRest?: boolean }
/**
 * A seated spring on one frame: its solved length and what the panel line says of it. No mesh is held per frame: a
 * viewer meshes the length when it draws it (`springMeshForLength`, through its own byte-capped cache).
 */
export interface FrameSpring { length: number; force: number; solidHeight: number; minLength: number; freeGap: number; belowMin: boolean }
/** A seated bearing on one frame: its unwrapped inner angle, cage orbit angle, and ball spin angle (degrees). */
export interface FrameBearing { seatId: string; innerAngleDeg: number; cageAngleDeg: number; ballSpinDeg: number }
/** Bytes of spring triangles the sampler's crossing check keeps while it runs (docs/plan-spring.md §4). */
export const SAMPLER_SPRING_BYTES = 16 * 1024 * 1024;
export interface AnimationFrame { time: number; assembly: Assembly; poses: Map<string, Affine>; colors: Map<string, string>; /** The background on this frame, `#rrggbb`: only where a key sets one, else the script's own (`PoseAnimation.background`) is every frame's. */ background?: string; springs?: Map<string, FrameSpring>; bearings?: Map<string, FrameBearing>; /** Members that are not there on this frame (`PoseKey.hide`). */ hidden?: ReadonlySet<string> }
export interface AnimationSpringSummary { object: string; name: string; shortestMm: number; shortestFrame: number; minLength: number; solidHeight: number; stopMm: number; freeLength: number }
/**
 * `ignored`: the pairs the caller left out of the crossing check (`SampleOptions.ignore`), by member name, and a sentence
 * that says so. Present only when the check ran and a pair was named. `fitsLeftOut`: how many pairs meant to be tight
 * (`src/fits.ts`) it left out without being told.
 * `apartLeftOut`: how many parts stood away from their place on some frame (`PoseKey.apart`), where nothing was checked.
 */
export interface AnimationResult { frames: AnimationFrame[]; fps: number; durationS: number; bounds: Bounds | null; keys: { t: number; line?: number; reached?: boolean; distanceMm?: number; clamped?: string[]; frame?: true; goals?: { member: string; kind: "reach" | "plant" | "loop"; leftover: number; name?: string }[] }[]; warnings: AnimationWarning[]; interferenceChecked: boolean; ignored?: { pairs: [string, string][]; reason: string }; fitsLeftOut?: number; apartLeftOut?: number; springs?: AnimationSpringSummary[] }
type Value = { kind: "apart"; by: Vec3 } | { kind: "colour"; hex: string } | { kind: "angle"; value: number } | { kind: "travel"; value: number } | { kind: "rotation"; value: Quaternion } | { kind: "reach"; at: Vec3; to: Vec3; from?: string; blend?: number; segment?: number };
/** `cut`: the value before it stands until its time, with nothing in between. */
type Point = { time: number; until: number; ease: "linear" | "inOut"; value: Value; key: number; cut?: true };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const finiteVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const pointLerp = (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const normalize = (q: Quaternion): Quaternion => { const n = Math.hypot(...q); return q.map((v) => v / n) as Quaternion; };
const multiply = (a: Quaternion, b: Quaternion): Quaternion => [a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1], a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0], a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3], a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];

/** Spherical interpolation chooses the short arc and accepts either sign of a quaternion. */
export function slerp(a: Quaternion, b: Quaternion, t: number): Quaternion {
  const q = normalize(a); let r = normalize(b);
  let cosine = q.reduce((sum, v, i) => sum + v * r[i]!, 0);
  if (cosine < 0) { r = r.map((v) => -v) as Quaternion; cosine = -cosine; }
  if (cosine > 0.9995) return normalize(q.map((v, i) => lerp(v, r[i]!, t)) as Quaternion);
  const angle = Math.acos(Math.max(-1, Math.min(1, cosine))), sin = Math.sin(angle);
  return q.map((v, i) => (v * Math.sin((1 - t) * angle) + r[i]! * Math.sin(t * angle)) / sin) as Quaternion;
}

/** Names are stable, unique and matched as displayed; a duplicate receives -2, -3, … . */
export function animationRig(assembly: Assembly, parts: readonly AnimationPart[]): RigMember[] {
  const partById = new Map(parts.map((part) => [part.object, part]));
  const names = memberNamesOf(assembly.members, (object) => partById.get(object)?.name);
  return assembly.members.map((member) => {
    const aligned = alignedHinge(member);
    return { object: member.object, name: names.get(member.object)!, parent: member.parent ? names.get(member.parent) ?? null : null, joint: member.joint ? structuredClone(member.joint) : undefined, ...(aligned === null ? {} : { aligned }) };
  });
}

/** A glob union; names with no matching member are not silently ignored. */
export function rigGroup(rig: readonly RigMember[], pattern: string): RigMember[] {
  return membersMatching(rig, pattern);
}

/**
 * Why `object`'s slide cannot be keyed, or null when it can: a coupling drives it. A rack moves with its pinion
 * (docs/plan-gear-kinds.md, stage 3), whichever end of the mesh it is; any other coupling's driven slide (a winch's
 * load, a ratio's or a ratchet's driven end) moves with that coupling's driver. A clutch's driven side slips, so it
 * may be keyed. A slide that only drives (a tappet that lifts its valve) is keyed in mm and carries its train.
 */
export function slideDriven(assembly: Assembly, object: string, nameOf: (id: string) => string): string | null {
  const member = assembly.members.find((row) => row.object === object);
  if (member?.joint?.kind !== "slide") return null;
  for (const row of assembly.couplings ?? []) {
    if (row.kind === "clutch") continue;
    if (row.rack && row[row.rack] === object) return "A slide moves with its pinion: key the pinion's angle.";
    if (row.driven === object) {
      // The part to key is the head of the chain: a driver that is driven in turn (a hinge drives a slide that drives
      // this one) would be refused too.
      let head = row.driver;
      for (const seen = new Set([object, head]); ;) {
        const up = (assembly.couplings ?? []).find((one) => one.kind !== "clutch" && one.driven === head);
        if (!up || seen.has(up.driver)) break;
        head = up.driver;
        seen.add(head);
      }
      return `A slide driven by a coupling moves with ${nameOf(row.driver)}${head === row.driver ? "" : `, which ${nameOf(head)} drives`}: key ${nameOf(head)}.`;
    }
  }
  return null;
}

function resolveAim(member: Member, aim: Aim, driven: string | null = null): Value | string {
  const joint = readJoint(member.joint);
  const reach = typeof aim === "object" && aim !== null && "reach" in aim;
  // A root moves only on a hinge of its own, on the plate (docs/plan-gear-kinds.md). A reach may grab a part with no
  // joint: the joint that carries it turns, as a crank's shaft does for its handle (`poseChain`).
  if (joint ? member.parent === null && joint.kind !== "hinge" : !reach || member.parent === null) return "This part has no movable joint.";
  // A slide a coupling drives moves with that coupling's driver (`slideDriven`). Any other slide is keyed in mm.
  if (joint?.kind === "slide" && driven) return driven;
  if (reach) {
    if (member.parent === null) return "A root turns on the plate; it has no chain to reach with.";
    const from = aim.reach && "from" in aim.reach ? aim.reach.from : undefined;
    if (from !== undefined && (typeof from !== "string" || from.length === 0)) return "Reach stops at a part of this chain.";
    return finiteVec(aim.reach?.at) && finiteVec(aim.reach?.to) ? { kind: "reach", at: aim.reach.at, to: aim.reach.to, ...(typeof from === "string" ? { from } : {}) } : "Reach needs two finite three-number points.";
  }
  if (!joint) return "This part has no movable joint.";
  if (joint.kind === "ball") {
    if (aim === "rest") return { kind: "rotation", value: joint.rest ?? rotationQuaternion(memberPose(member).m) };
    if (aim === "aligned") return { kind: "rotation", value: [0, 0, 0, 1] };
    if (typeof aim === "object" && aim !== null && "rotation" in aim && Array.isArray(aim.rotation) && aim.rotation.length === 4 && aim.rotation.every(Number.isFinite) && Math.hypot(...aim.rotation) > 1e-10) return { kind: "rotation", value: normalize(aim.rotation) };
    return "A ball needs a rotation, rest, aligned or reach.";
  }
  let value: number | null = null;
  if (typeof aim === "number") value = aim;
  // A slide rests at travel 0, or at the limit nearest it when its limits leave 0 out; a hinge rests at 0.
  else if (aim === "rest") value = joint.kind === "slide" ? Math.min(joint.max ?? Infinity, Math.max(joint.min ?? -Infinity, 0)) : 0;
  else if (aim === "aligned") value = alignedHinge(member);
  else if (aim === "min") value = joint.min ?? null;
  else if (aim === "max") value = joint.max ?? null;
  else if (typeof aim === "object" && aim !== null && "fraction" in aim && typeof aim.fraction === "number" && Number.isFinite(aim.fraction) && Math.abs(aim.fraction) <= 1) {
    const limit = aim.fraction < 0 ? joint.min : joint.max;
    if (limit !== undefined) value = Math.abs(aim.fraction) * limit;
  }
  const outside = value !== null && ((joint.min !== undefined && value < joint.min - 1e-9) || (joint.max !== undefined && value > joint.max + 1e-9));
  if (joint.kind === "slide") {
    if (value === null || !Number.isFinite(value)) return "This aim needs a finite travel in mm, or the named limit.";
    if (outside) return `Travel ${value} mm is outside this slide's limits (${joint.min ?? "free"} to ${joint.max ?? "free"}).`;
    return { kind: "travel", value };
  }
  if (value === null || !Number.isFinite(value)) return "This aim needs a finite angle, an unambiguous alignment, or the named limit.";
  if (outside) return `Angle ${value} is outside this hinge's limits (${joint.min ?? "free"} to ${joint.max ?? "free"}).`;
  return { kind: "angle", value };
}

function atTime(points: Point[], time: number, activeTime: (time: number) => number): Value {
  // Upper bound: an exact key belongs to the interval beginning at it.
  let lo = 1, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (time < points[mid]!.time) hi = mid;
    else lo = mid + 1;
  }
  const before = points[lo - 1]!, after = points[lo];
  if (!after || after.cut) return before.value;
  const from = activeTime(before.until), to = activeTime(after.time);
  if (time <= before.until || to <= from) return before.value;
  let f = Math.max(0, Math.min(1, (activeTime(time) - from) / (to - from)));
  if (after.ease === "inOut") f = f * f * (3 - 2 * f);
  if (after.value.kind === "reach" && before.value.kind !== "reach") return { ...after.value, blend: f, segment: after.key };
  if (before.value.kind === "apart" && after.value.kind === "apart") return { kind: "apart", by: pointLerp(before.value.by, after.value.by, f) };
  if (before.value.kind === "colour" && after.value.kind === "colour") return { kind: "colour", hex: mixColours(before.value.hex, after.value.hex, f) };
  if (before.value.kind === "angle" && after.value.kind === "angle") return { kind: "angle", value: lerp(before.value.value, after.value.value, f) };
  if (before.value.kind === "travel" && after.value.kind === "travel") return { kind: "travel", value: lerp(before.value.value, after.value.value, f) };
  if (before.value.kind === "rotation" && after.value.kind === "rotation") return { kind: "rotation", value: slerp(before.value.value, after.value.value, f) };
  if (before.value.kind === "reach" && after.value.kind === "reach") return { kind: "reach", at: pointLerp(before.value.at, after.value.at, f), to: pointLerp(before.value.to, after.value.to, f), ...(after.value.from ? { from: after.value.from } : {}) };
  return before.value;
}

/** Turn a ball toward a parent-frame quaternion through the same cone-limited operation as Pose. */
function rotateBall(member: Member, target: Quaternion, centre: Vec3): Member | { reason: string } {
  const q = rotationQuaternion(memberPose(member).m), inverse: Quaternion = [-q[0], -q[1], -q[2], q[3]];
  let delta = normalize(multiply(inverse, target));
  if (delta[3] < 0) delta = delta.map((v) => -v) as Quaternion;
  const sin = Math.hypot(delta[0], delta[1], delta[2]);
  if (sin < 1e-10) return member;
  return turnBall(member, [delta[0] / sin, delta[1] / sin, delta[2] / sin], 2 * Math.atan2(sin, delta[3]) * 180 / Math.PI, centre);
}

/** The most frames one animation may have. */
export const MAX_FRAMES = 18000;
/** How far past a grid time an end may fall, in frames, and still end on that frame: rounding, not a later pose. */
const GRID_SLACK = 1e-6;
/**
 * Where an animation's frames fall (6.8.0, docs/plan-pose-animation.md): frame `k` at exactly `k / fps`, for
 * `k = 0 … n`, where `n` is the first whole frame at or after `end` (`ceil(end × fps)`, an end within a millionth of a
 * frame past a grid time ending on it). An end on the grid is the last frame; an end between two grid times is shown by
 * the next one, which holds the final pose, since nothing moves after the last key. So every frame is `1/fps` apart, a
 * player that shows one every `1/fps` shows each at its own time, and the duration is `n / fps`. `end = 0` is one frame.
 * The recipe crate's `anim::frame_times` is the same rule, number for number.
 */
export function frameTimes(fps: number, end: number): number[] {
  return Array.from({ length: frameCount(fps, end) }, (_, k) => k / fps);
}
/** How many frames `frameTimes(fps, end)` gives: `ceil(end × fps) + 1`. */
export function frameCount(fps: number, end: number): number {
  return Math.max(0, Math.ceil(end * fps - GRID_SLACK)) + 1;
}

/**
 * A sentence when keys fall between frames, else null. Frames are at whole multiples of `1/fps`, so a key there is on a
 * frame; a key elsewhere has frames on either side interpolated toward it, and a pose checked at that key is not one a
 * frame shows. The keys at the last key time are never between: the frame at or after them shows the final pose.
 */
export function frameTiming(sampled: { frames: { time: number }[]; keys: { t: number }[]; fps: number }): string | null {
  const times = sampled.frames.map((frame) => frame.time);
  const last = Math.max(...sampled.keys.map((key) => key.t));
  const between = sampled.keys.filter((key) => key.t < last && !times.some((time) => Math.abs(time - key.t) <= 1e-9)).length;
  if (between === 0) return null;
  return `${between} of ${sampled.keys.length} keys fall between frames: frames are at whole multiples of 1/${sampled.fps} s, and a frame between two keys is interpolated between them, so a pose checked at such a key is not one a frame shows. Key at k/${sampled.fps} s (anim::frame_times) to put each key on a frame. A warning gives its frame and time.`;
}

/**
 * Whether the last frame shows what the first does: the same parts, every pose within 1e-9 (rotation) and 1e-6 mm, and
 * the same colours and background. A GIF loops, so such a last frame is left out of it: a gear train keyed through whole turns would
 * otherwise hold its start pose for two frames at every pass, a visible stutter. A one-frame animation never ends where
 * it starts in this sense.
 */
export function endsWhereItStarts(frames: readonly Pick<AnimationFrame, "poses" | "colors" | "hidden" | "background">[]): boolean {
  if (frames.length < 2) return false;
  const first = frames[0]!, last = frames[frames.length - 1]!;
  if (first.poses.size !== last.poses.size || first.colors.size !== last.colors.size || first.background !== last.background) return false;
  for (const [id, a] of first.poses) {
    const b = last.poses.get(id);
    if (!b || !a.m.every((v, k) => Math.abs(v - b.m[k]!) <= 1e-9) || !a.t.every((v, k) => Math.abs(v - b.t[k]!) <= 1e-6)) return false;
  }
  for (const [id, color] of first.colors) if (last.colors.get(id) !== color) return false;
  return (first.hidden?.size ?? 0) === (last.hidden?.size ?? 0) && [...(first.hidden ?? [])].every((id) => last.hidden?.has(id));
}

/** How far sampling has come: `frame` frames of `count` are ready. */
export interface SampleStep { frame: number; count: number }
export type SampleOutcome = AnimationResult | { issues: AnimationIssue[] };
/**
 * `interference: false` leaves the parts' crossing check out: a second sampling of a script that was already checked
 * (an export at another frame rate) only needs the poses. `onProgress` hears each frame as it is ready (frame of count),
 * the parts' crossing check of that frame included. `toleranceMm` is the crossing check's (default `MESH_TOLERANCE_MM`).
 * `ignore` names pairs of members (by name, as the rig gives it, or by handle) the crossing check leaves out: a friction
 * fit whose parts move against each other (a collet slipping on its pin) overlaps on every frame by design. A name that
 * is not a member refuses the animation (`readIgnore`).
 */
export interface SampleOptions { interference?: boolean; toleranceMm?: number; ignore?: [string, string][]; onProgress?: (frame: number, count: number) => void; plants?: readonly Plant[] }

/**
 * A caller's `ignore` read against the rig: each pair as two member handles, and as the two names the rig gives them; or
 * why it is refused (the field named). Both hosts read it the same way: the MCP server before it builds a script, and
 * `sampleAnimationSteps` itself, so the window's worker refuses what the server refuses.
 */
export function readIgnore(rig: readonly RigMember[], raw: unknown): { pairs: [string, string][]; names: [string, string][] } | { reason: string } {
  if (raw === undefined) return { pairs: [], names: [] };
  const shape = 'ignore is a list of pairs of member names, such as [["Collet", "Pin"]].';
  if (!Array.isArray(raw)) return { reason: shape };
  const pairs: [string, string][] = [], names: [string, string][] = [], seen = new Set<string>();
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2 || !entry.every((name) => typeof name === "string")) return { reason: shape };
    const rows = (entry as string[]).map((name) => rig.find((row) => row.name === name) ?? rig.find((row) => row.object === name));
    const missing = (entry as string[]).find((_, at) => !rows[at]);
    if (missing !== undefined) return { reason: `ignore: "${missing}" is not a member of this assembly. Its members: ${rig.slice(0, 20).map((row) => row.name).join(", ")}${rig.length > 20 ? ", …" : ""}.` };
    const [a, b] = rows as [RigMember, RigMember];
    if (a.object === b.object) return { reason: `ignore: ["${entry[0]}", "${entry[1]}"] names ${a.name} twice; a pair is two members.` };
    const key = [a.object, b.object].sort().join("\u0000");
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([a.object, b.object]);
    names.push([a.name, b.name]);
  }
  return { pairs, names };
}

/** The sentence a reply gives for the pairs a caller left out of the crossing check. */
export function ignoredSentence(names: readonly [string, string][]): string {
  const list = names.map(([a, b]) => `${a} and ${b}`).join("; ");
  return `Left out of the crossing check because the call named ${names.length === 1 ? "this pair" : "these pairs"} in ignore: ${list}. Their overlap on any frame is not reported.`;
}

/** The sampler's options as the window passes them (src/pose-anim-sample.ts) and its worker reads them: the crossing check off, or the pairs it leaves out. */
export const sampleOptions = (options: { interference?: boolean; ignore?: [string, string][] }): SampleOptions => ({ ...(options.interference === false ? { interference: false } : {}), ...(options.ignore ? { ignore: options.ignore } : {}) });

/** Validate all keys before returning any frame; never mutate the given assembly or poses. */
export function sampleAnimation(animation: PoseAnimation, original: Assembly, poseOf: PoseOf, parts: readonly AnimationPart[], options: SampleOptions = {}): SampleOutcome {
  const steps = sampleAnimationSteps(animation, original, poseOf, parts, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    options.onProgress?.(step.value.frame, step.value.count);
  }
}

/**
 * `sampleAnimation` one frame at a time: it yields how many frames are ready of how many (0 of N first, once the keys
 * are read), and returns what `sampleAnimation` returns. A caller that must not hold the thread (the window, when no
 * worker can be made) runs it in slices; `sampleAnimation` runs it to the end. One body, so both answer the same.
 */
export function* sampleAnimationSteps(animation: PoseAnimation, original: Assembly, poseOf: PoseOf, parts: readonly AnimationPart[], options: SampleOptions = {}): Generator<SampleStep, SampleOutcome, void> {
  if (!record(animation)) return { issues: [{ reason: "An animation must be an object." }] };
  const issues: AnimationIssue[] = [], warnings: AnimationWarning[] = [];
  const rig = animationRig(original, parts), partById = new Map(parts.map((part) => [part.object, part]));
  const members = new Map(original.members.map((member) => [member.object, member]));
  const keyed = new Map<string, Map<number, Point>>();
  const colourKeys = new Map<string, Map<number, Point>>(), backgroundKeys = new Map<number, Point>();
  const apartKeys = new Map<string, Map<number, Point>>();
  const hideEvents: { time: number; id: string; hidden: boolean }[] = [];
  /** A colour at a key; at time -1, one the script gives for the whole animation, which a fade leaves from the start. */
  const colourPoint = (hex: string, time: number, index: number, key?: PoseKey): Point => ({ time, until: time < 0 ? 0 : time + (key?.hold ?? 0), ease: key?.ease ?? "linear", value: { kind: "colour", hex: hex.toLowerCase() }, key: index, ...(key?.fade === true ? {} : { cut: true as const }) });
  const addColors = (raw: Record<string, string>, time: number, index: number, key?: PoseKey) => {
    const line = key?.line;
    for (const [pattern, color] of Object.entries(raw)) {
      const match = rigGroup(rig, pattern);
      if (!match.length) { issues.push({ ...(line !== undefined ? { line } : {}), reason: `No member matches ${pattern}.` }); continue; }
      if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) { issues.push({ ...(line !== undefined ? { line } : {}), reason: `${pattern}: a colour needs six hex digits, such as #e07040.` }); continue; }
      for (const row of match) {
        const track = colourKeys.get(row.object) ?? new Map<number, Point>();
        if (track.has(time)) warnings.push({ ...(line !== undefined ? { line } : {}), reason: `${row.name} has two colours at ${time}; the later key wins.` });
        track.set(time, colourPoint(color, time, index, key));
        colourKeys.set(row.object, track);
      }
    }
  };
  if (animation.colors !== undefined) {
    if (record(animation.colors)) addColors(animation.colors as Record<string, string>, -1, -1);
    else issues.push({ reason: "The palette must map member names to colours." });
  }
  if (animation.background !== undefined && !isBackground(animation.background)) issues.push({ reason: BACKGROUND_REFUSAL });
  else if (animation.background !== undefined) backgroundKeys.set(-1, colourPoint(animation.background, -1, -1));
  const ignore = readIgnore(rig, options.ignore);
  if ("reason" in ignore) issues.push({ reason: ignore.reason });
  if (!Number.isInteger(animation.fps) || animation.fps < 4 || animation.fps > 30) issues.push({ reason: "Frames per second must be a whole number from 4 to 30." });
  if (!Array.isArray(animation.keys) || animation.keys.length === 0) return { issues: [...issues, { reason: "Add at least one key." }] };
  const root = original.members.filter((member) => member.parent === null);
  if (root.length !== 1 || !poseOf(root[0]!.object)) issues.push({ reason: "The assembly needs one fixed root with a model pose." });
  if (original.members.some((member) => !partById.get(member.object)?.name.trim())) issues.push({ reason: "Every assembly member needs a part name." });
  // Part coordinates are fixed while sampling. The centre, frame envelope
  // and interference check can all use one scan of each source mesh.
  const boxes = new Map<Float32Array, Bounds>();
  const partBox = (positions: Float32Array) => {
    let box = boxes.get(positions);
    if (!box) { box = boundsOf(positions); boxes.set(positions, box); }
    return box;
  };
  const partCentre = (id: string): Vec3 | undefined => {
    const part = partById.get(id);
    if (part?.centre && finiteVec(part.centre)) return part.centre;
    if (!part?.positions?.length) return undefined;
    const box = partBox(part.positions);
    return box.min.map((v, i) => (v + box.max[i]!) / 2) as Vec3;
  };
  let end = 0;
  const holds: { start: number; end: number; line?: number }[] = [];
  // Each gear train has one lead, the body a key names, else the first in rig order; the rest of the train follows it.
  const named = new Set(animation.keys.flatMap((key) => record(key) && record(key.set) ? Object.keys(key.set).flatMap((pattern) => rigGroup(rig, pattern).map((row) => row.object)) : []));
  const followers = new Set<string>();
  for (const row of rig) {
    const train = trainOf(original, row.object);
    if (!train.has(row.object) || followers.has(row.object)) continue;
    const lead = rig.find((other) => train.has(other.object) && named.has(other.object)) ?? row;
    for (const id of train) if (id !== lead.object) followers.add(id);
  }
  const rigName = (id: string) => rig.find((row) => row.object === id)?.name ?? id;
  if (original.closures?.length) for (const id of loopFollowerIds(original, poseOf)) followers.add(id);
  const keys = animation.keys.map((key) => ({ t: record(key) && typeof key.t === "number" ? key.t : 0, ...(record(key) && typeof key.line === "number" ? { line: key.line } : {}) } as AnimationResult["keys"][number]));
  animation.keys.forEach((key, index) => {
    if (!record(key)) { issues.push({ reason: "Each key must be an object." }); return; }
    const issue = (reason: string) => issues.push({ ...(key.line !== undefined ? { line: key.line } : {}), reason });
    if (!Number.isFinite(key.t) || key.t < 0 || !Number.isFinite(key.hold ?? 0) || (key.hold ?? 0) < 0 || (key.ease !== undefined && key.ease !== "linear" && key.ease !== "inOut")) { issue("A key needs a finite nonnegative time and hold, and a supported easing."); return; }
    end = Math.max(end, key.t + (key.hold ?? 0));
    if (key.hold) holds.push({ start: key.t, end: key.t + key.hold, ...(key.line !== undefined ? { line: key.line } : {}) });
    if (key.fade !== undefined && typeof key.fade !== "boolean") issue("fade is true or false.");
    if (key.colors !== undefined) {
      if (record(key.colors)) addColors(key.colors as Record<string, string>, key.t, index, key);
      else issue("Key colours must map member names to colours.");
    }
    if (key.background !== undefined) {
      if (isBackground(key.background)) backgroundKeys.set(key.t, colourPoint(key.background, key.t, index, key));
      else issue(BACKGROUND_REFUSAL);
    }
    if (key.apart !== undefined && !record(key.apart)) issue("apart maps member names to three numbers, in mm.");
    else for (const [pattern, by] of Object.entries(key.apart ?? {})) {
      const matched = rigGroup(rig, pattern);
      if (!matched.length) { issue(`No member matches ${pattern}.`); continue; }
      if (!finiteVec(by)) { issue(`${pattern}: apart takes three finite numbers, in mm.`); continue; }
      for (const row of matched) {
        const track = apartKeys.get(row.object) ?? new Map<number, Point>();
        track.set(key.t, { time: key.t, until: key.t + (key.hold ?? 0), ease: key.ease ?? "linear", value: { kind: "apart", by: [...by] as Vec3 }, key: index });
        apartKeys.set(row.object, track);
      }
    }
    for (const [list, hidden] of [[key.hide, true], [key.show, false]] as const) {
      if (list === undefined) continue;
      if (!Array.isArray(list) || !list.every((name) => typeof name === "string")) { issue("hide and show are lists of member names."); continue; }
      for (const pattern of list) {
        const matched = rigGroup(rig, pattern);
        if (!matched.length) issue(`No member matches ${pattern}.`);
        for (const row of matched) hideEvents.push({ time: key.t, id: row.object, hidden });
      }
    }
    if (key.set !== undefined && !record(key.set)) { issue("A key's poses must map member names to aims."); return; }
    const explicit = Object.entries(key.set ?? {});
    const assigned = new Set(explicit.flatMap(([pattern]) => rigGroup(rig, pattern).map((row) => row.object)));
    const items: [string, Aim][] = [];
    // A gear train rests through its lead alone: the others follow it (docs/plan-gear-coupling.md). A slide at rest is travel 0, unless a coupling drives it.
    // A slide in a coupling rests only when the script keys it: one the script never names holds its train where it
    // stands at a rest key, as it did before such a slide could be keyed (7.9.0).
    if (key.rest) for (const row of rig) if (row.joint && !assigned.has(row.object) && !followers.has(row.object) && !(row.joint.kind === "slide" && trainOf(original, row.object).has(row.object) && (slideDriven(original, row.object, rigName) !== null || !named.has(row.object)))) items.push([row.name, "rest"]);
    items.push(...explicit);
    for (const [pattern, aim] of items) {
      const matched = rigGroup(rig, pattern);
      if (!matched.length) { issue(`No member matches ${pattern}.`); continue; }
      for (const row of matched) {
        const member = members.get(row.object)!;
        // A ratchet's click is set by its wheel (docs/plan-coupling-kinds.md, stage 3): key the wheel.
        const clicked = (original.couplings ?? []).find((one) => one.click?.object === row.object);
        if (clicked) { issue(`${row.name}: a click moves with its ratchet: key the ratchet.`); continue; }
        // A seated spring follows its seats (docs/plan-spring.md §3): key what moves its seats.
        const seatedSpring = (original.springs ?? []).find((one) => one.spring === row.object);
        if (seatedSpring) { issue(springKeySentence(original, seatedSpring, rigName, poseOf)); continue; }
        const value = resolveAim(member, aim, slideDriven(original, row.object, rigName));
        if (typeof value === "string") { issue(`${row.name}: ${value}`); continue; }
        if (value.kind === "reach" && !poseChain([original], row.object).size) { issue(`${row.name}: no jointed chain can reach.`); continue; }
        if (value.kind === "reach" && value.from && !poseChain([original], row.object).has(rig.find((other) => other.name === value.from)?.object ?? "")) { issue(`${row.name}: Reach stops at a part of this chain.`); continue; }
        if (member.joint?.kind === "ball" && member.joint.cone !== undefined) {
          const centre = partCentre(row.object);
          if (!centre) { issue(`${row.name}: a cone-limited ball needs its part centre.`); continue; }
          if (value.kind === "rotation") {
            const turned = rotateBall(member, value.value, centre);
            if ("reason" in turned) { issue(`${row.name}: ${turned.reason}`); continue; }
            const actual = rotationQuaternion(memberPose(turned).m);
            const agreement = Math.abs(actual.reduce((sum, component, i) => sum + component * value.value[i]!, 0));
            if (agreement < 1 - 1e-8) { issue(`${row.name}: the requested rotation exceeds the ball's cone limit.`); continue; }
          }
        }
        const track = keyed.get(row.object) ?? new Map<number, Point>();
        if (track.has(key.t)) warnings.push({ ...(key.line !== undefined ? { line: key.line } : {}), reason: `${row.name} is set twice at ${key.t}; the later key wins.` });
        track.set(key.t, { time: key.t, until: key.t + (key.hold ?? 0), ease: key.ease ?? "linear", value, key: index });
        keyed.set(row.object, track);
      }
    }
  });
  if (frameCount(animation.fps, end) > MAX_FRAMES) issues.push({ reason: `An animation may have at most ${MAX_FRAMES} frames.` });
  holds.sort((a, b) => a.start - b.start);
  for (const hold of holds) {
    if (animation.keys.some((key) => record(key) && typeof key.t === "number" && key.t > hold.start && key.t < hold.end)) issues.push({ ...(hold.line !== undefined ? { line: hold.line } : {}), reason: "A key falls inside a hold." });
  }
  const mergedHolds: { start: number; end: number }[] = [];
  for (const hold of holds) {
    const last = mergedHolds.at(-1);
    if (last && hold.start <= last.end) last.end = Math.max(last.end, hold.end);
    else mergedHolds.push({ start: hold.start, end: hold.end });
  }
  const activeTime = (time: number) => time - mergedHolds.reduce((sum, hold) => sum + Math.max(0, Math.min(time, hold.end) - hold.start), 0);
  const initialPoses = solveAssembly(original, poseOf).poses;
  const tracks = new Map<string, Point[]>();
  const reachKeys = new Map<number, { id: string; key: number; reach: Extract<Value, { kind: "reach" }> }[]>();
  for (const [id, byTime] of keyed) {
    const points = [...byTime.values()].sort((a, b) => a.time - b.time);
    tracks.set(id, points);
    for (const point of points) if (point.value.kind === "reach") {
      const row = reachKeys.get(point.time) ?? [];
      row.push({ id, key: point.key, reach: point.value });
      reachKeys.set(point.time, row);
    }
    const member = members.get(id)!;
    for (let i = 1; i < points.length; i++) if (points[i - 1]!.until > points[i]!.time) issues.push({ ...(keys[points[i - 1]!.key]?.line !== undefined ? { line: keys[points[i - 1]!.key]!.line } : {}), reason: `${rig.find((row) => row.object === id)!.name}: a hold extends past the next key.` });
    if (points[0]!.time > 0) {
      const first = points[0]!.value;
      const initial: Value = first.kind === "reach" ? { kind: "reach", at: first.at, to: applyPose(initialPoses.get(id) ?? memberPose(member), first.at), ...(first.from ? { from: first.from } : {}) } : member.joint?.kind === "hinge" ? { kind: "angle", value: member.joint.angle ?? 0 } : member.joint?.kind === "slide" ? { kind: "travel", value: member.joint.travel ?? 0 } : { kind: "rotation", value: rotationQuaternion(memberPose(member).m) };
      points.unshift({ time: 0, until: 0, ease: "linear", value: initial, key: -1 });
    }
  }
  keyed.clear();
  const tracked = [...tracks.keys()];
  for (let i = 0; i < tracked.length; i++) {
    const train = trainOf(original, tracked[i]!);
    const other = tracked.slice(i + 1).find((id) => train.has(id));
    if (other) {
      const name = (id: string) => rig.find((row) => row.object === id)!.name;
      issues.push({ reason: `${name(tracked[i]!)} and ${name(other)} are one gear train; key only one of them.` });
    }
  }
  if (original.closures?.length) for (const reason of loopKeyRefusals(original, named, rigName, poseOf)) issues.push({ reason });
  // The colours in order. A member that fades to its first one starts from what it is drawn in without a script.
  const inOrder = (byTime: Map<number, Point>) => [...byTime.values()].sort((a, b) => a.time - b.time);
  const colourTracks = new Map<string, Point[]>();
  for (const [id, byTime] of colourKeys) {
    const points = inOrder(byTime);
    if (!points[0]!.cut && points[0]!.time > 0) points.unshift(colourPoint(partColourOf({ part: partById.get(id)?.colour, index: rig.findIndex((row) => row.object === id) }).colour, -1, -1));
    colourTracks.set(id, points);
  }
  // Without a key that sets one, the background is the script's alone, and no frame carries it.
  const backgroundTrack = [...backgroundKeys.keys()].some((time) => time >= 0) ? inOrder(backgroundKeys) : [];
  if (backgroundTrack[0] && !backgroundTrack[0].cut && backgroundTrack[0].time > 0) {
    const line = keys[backgroundTrack[0].key]?.line;
    issues.push({ ...(line !== undefined ? { line } : {}), reason: "This background has none to fade from: give the animation one, or an earlier key." });
  }
  const colourAt = (points: Point[], time: number): string | undefined => {
    const value = points[0] && points[0].time <= time ? atTime(points, time, activeTime) : undefined;
    return value?.kind === "colour" ? value.hex : undefined;
  };
  const plants = options.plants ?? [];
  if (plants.some((plant) => !members.has(plant.member) || ![...plant.at, ...plant.world].every((value) => typeof value === "number" && Number.isFinite(value)))) issues.push({ reason: "A plant is in the same assembly as the drag." });
  if (issues.length) return { issues };
  // Rest is each joint as the assembly was built: the pose the animation starts from. A frame solve biases toward it.
  const rest = new Map<string, number | readonly [number, number, number, number]>();
  for (const member of original.members) {
    const joint = member.joint;
    if (joint?.kind === "hinge") rest.set(member.object, joint.angle ?? 0);
    else if (joint?.kind === "slide") rest.set(member.object, joint.travel ?? 0);
    else if (joint?.kind === "ball") rest.set(member.object, joint.rest ?? rotationQuaternion(memberPose(member).m));
  }
  // Frame k at k / fps, through the first grid time at or after the end (`frameTimes`).
  const frameTimesNow = frameTimes(animation.fps, end), count = frameTimesNow.length;
  // Every keyed body is driven on its own: a clutch whose driven side holds one slips (docs/plan-coupling-kinds.md).
  const separate = new Set(tracked);
  let assembly = structuredClone(original), bounds: Bounds | null = null;
  let lastPoses: Map<string, Affine> | undefined;
  const reachStarts = new Map<string, Vec3>();
  const frames: AnimationFrame[] = [];
  hideEvents.sort((a, b) => a.time - b.time);
  const apartTracks = new Map<string, Point[]>();
  for (const [id, byTime] of apartKeys) {
    const points = [...byTime.values()].sort((a, b) => a.time - b.time);
    if (points[0]!.time > 0) points.unshift({ time: 0, until: 0, ease: "linear", value: { kind: "apart", by: [0, 0, 0] }, key: -1 });
    apartTracks.set(id, points);
  }
  const everAway = new Set<string>();
  let hidden: ReadonlySet<string> = new Set<string>();
  let hideIndex = 0;
  const usable = original.members.flatMap((member) => { const part = partById.get(member.object); return part?.positions && part.positions.length >= 9 ? [{ id: member.object, positions: part.positions, box: partBox(part.positions) }] : []; });
  const centre = partCentre;
  const checkPairs = options.interference !== false;
  const skipped = "pairs" in ignore ? ignore : { pairs: [], names: [] };
  // Pairs meant to be tight are left out on every frame, without being named by the call.
  const meant = fitPairs(original, new Set(usable.map((part) => part.id)));
  const springOf = (id: string): SpringParams | null => partById.get(id)?.spring ?? null;
  const bearingOf = (id: string): BearingParams | null => partById.get(id)?.bearing ?? null;
  const bearingUnwrap: BearingUnwrapState = new Map();
  const springShortest = new Map<string, { solved: SolvedSpring; frame: number; time: number }>();
  // The springs stopping the mechanism on the last frame: a stop is said once, when it starts, not on every held frame.
  const springStops = new Set<string>();
  // The seated springs where the last sample left them: a step that moves a seat farther than it stood from its stop is
  // scanned for a stop it would pass through, even when the step ends clear of it.
  let lastSprings: SolvedSpring[] = original.springs?.length ? solveSprings(original, poseOf, (id) => partById.get(id)?.spring ?? null).springs : [];
  // The 1-based frame a time falls on, or the first frame after it when it is a key's time between frames.
  const frameAt = (time: number) => { const at = frameTimesNow.findIndex((t) => t >= time - 1e-9); return (at < 0 ? frameTimesNow.length - 1 : at) + 1; };
  const crossings = checkPairs ? crossingCheck(original, poseOf, parts, partBox, options.toleranceMm ?? MESH_TOLERANCE_MM, [...skipped.pairs, ...meant]) : null;
  // Solve at key times too: a key between exported frames must report its own target, not a later sample.
  const frameNumbers = new Map(frameTimesNow.map((time, frame) => [time, frame]));
  const times = [...new Set([...frameTimesNow, ...keys.map((key) => key.t)])].sort((a, b) => a - b);
  yield { frame: 0, count };
  for (const time of times) {
    const settled = assembly;
    const reaches: { id: string; value: Extract<Value, { kind: "reach" }> }[] = [];
    // A joint this frame set to an angle, a travel or a rotation stays there: no reach turns it.
    const locked = new Set<string>();
    for (const [id, points] of tracks) {
      const value = atTime(points, time, activeTime), member = assembly.members.find((row) => row.object === id)!;
      if (value.kind === "reach") { reaches.push({ id, value }); continue; }
      if (value.kind === "apart" || value.kind === "colour") continue;
      locked.add(id);
      if (value.kind === "travel") {
        const current = member.joint?.kind === "slide" ? member.joint.travel ?? 0 : 0;
        const turned = trainTurn(assembly, id, value.value - current, { separate, ...(original.closures?.length ? { followLoops: false, poseOf, names: rigName } : {}) });
        if ("reason" in turned) return { issues: [{ reason: `${rig.find((row) => row.object === id)!.name}: ${turned.reason}` }] };
        assembly = turned.assembly;
        continue;
      }
      if (value.kind === "angle" && (trainOf(assembly, id).has(id) || member.parent === null)) {
        // A coupled hinge turns its whole gear train, and a hinged root keeps the parts hinged on it on their pins; a
        // locked train refuses the animation.
        const turned = trainTurn(assembly, id, value.value - (member.joint?.kind === "hinge" ? member.joint.angle ?? 0 : 0), { separate, ...(original.closures?.length ? { followLoops: false, poseOf, names: rigName } : {}) });
        if ("reason" in turned) return { issues: [{ reason: `${rig.find((row) => row.object === id)!.name}: ${turned.reason}` }] };
        // A ratchet that held the turn short once its click was seated: the frames show it held, and the warning says so.
        const held = turned.stopped ? `${rig.find((row) => row.object === id)!.name}: ${turned.stopped}` : null;
        if (held && !warnings.some((row) => row.reason === held)) warnings.push({ reason: held });
        assembly = turned.assembly;
        continue;
      }
      const result = value.kind === "angle" ? turnHinge(member, value.value - (member.joint?.kind === "hinge" ? member.joint.angle ?? 0 : 0)) : rotateBall(member, value.value, centre(id) ?? member.joint!.pivot);
      if ("reason" in result) return { issues: [{ reason: `${rig.find((row) => row.object === id)!.name}: ${result.reason}` }] };
      assembly = { ...assembly, members: assembly.members.map((row) => row.object === id ? result : row) };
    }
    // More than one goal (several reaches, or a reach with plants or real loops) is one solve. One reach and
    // nothing else stays on solvePose, which is the path a keyed joint and `from` already take.
    const multi = reaches.length > 1 || (reaches.length >= 1 && (plants.length > 0 || (original.closures?.length ?? 0) > 0));
    if (multi) {
      const frameReaches: FrameReach[] = [];
      for (const { id, value } of reaches) {
        let target = value.to;
        if (value.blend !== undefined) {
          const segment = `${id}:${value.segment}`;
          let start = reachStarts.get(segment);
          if (!start) {
            const pose = solveAssembly(assembly, poseOf).poses.get(id);
            if (!pose) return { issues: [{ reason: `The pose of ${id} is unavailable.` }] };
            start = applyPose(pose, value.at); reachStarts.set(segment, start);
          }
          target = pointLerp(start, value.to, value.blend);
        }
        const fromId = value.from ? rig.find((row) => row.name === value.from)?.object : undefined;
        if (value.from && (!fromId || !poseChain([assembly], id).has(fromId))) return { issues: [{ reason: `${rig.find((row) => row.object === id)!.name}: Reach stops at a part of this chain.` }] };
        frameReaches.push({ member: id, at: value.at, to: target, ...(fromId ? { from: fromId } : {}) });
      }
      const primary = frameReaches[0]!;
      const solved = solvePlanted(assembly, poseOf, primary.member, primary.at, primary.to, plants, centre, rigName, { reaches: frameReaches, locked, rest });
      if ("reason" in solved) return { issues: [{ reason: solved.reason }] };
      assembly = solved.assembly;
      if ("frame" in solved && solved.frame) for (const key of keys) if (key.t === time) key.frame = true;
    } else for (const { id, value } of reaches) {
      let target = value.to;
      if (value.blend !== undefined) {
        const segment = `${id}:${value.segment}`;
        let start = reachStarts.get(segment);
        if (!start) {
          const pose = solveAssembly(assembly, poseOf).poses.get(id);
          if (!pose) return { issues: [{ reason: `The pose of ${id} is unavailable.` }] };
          start = applyPose(pose, value.at); reachStarts.set(segment, start);
        }
        target = pointLerp(start, value.to, value.blend);
      }
      const fromId = value.from ? rig.find((row) => row.name === value.from)?.object : undefined;
      if (value.from && (!fromId || !poseChain([assembly], id).has(fromId))) return { issues: [{ reason: `${rig.find((row) => row.object === id)!.name}: Reach stops at a part of this chain.` }] };
      const chain = [...pullChain(assembly, id, value.at, poseOf)];
      const locks = locked.size > 0 && chain.some((joint) => locked.has(joint));
      const solved = fromId || locks
        ? solvePose(assembly, poseOf, id, value.at, target, centre, { ...(fromId ? { from: fromId } : {}), ...(locks ? { locked } : {}) }, rigName)
        : solvePose(assembly, poseOf, id, value.at, target, centre, undefined, rigName);
      if ("reason" in solved) return { issues: [{ reason: solved.reason }] };
      assembly = solved.assembly;
    }
    if (!multi && original.closures?.length) {
      const driven = new Set<string>();
      for (const id of tracks.keys()) {
        driven.add(id);
        for (const other of trainOf(assembly, id)) driven.add(other);
      }
      for (const reach of reaches) for (const id of pullChain(assembly, reach.id, reach.value.at, poseOf)) driven.add(id);
      const loopOptions = { poseOf, driven, names: rigName, centreOf: centre };
      let solved = solveLoops(assembly, loopOptions);
      // A step too long for one solve (a coarse frame rate, a key far from the last) is walked from the last closed pose
      // in shares of the step. Only keyed hinges and slides can be walked; a reach or a ball turn is solved as it stands.
      if (!solved.closed && reaches.length === 0) {
        const drivers: { id: string; delta: number }[] = [];
        let walkable = true;
        for (const id of tracks.keys()) {
          const was = settled.members.find((row) => row.object === id)?.joint, now = assembly.members.find((row) => row.object === id)?.joint;
          if ((now?.kind !== "hinge" && now?.kind !== "slide") || was?.kind !== now.kind) { walkable = false; break; }
          const delta = jointAt(now) - jointAt(was);
          if (Math.abs(delta) > 1e-9) drivers.push({ id, delta });
        }
        if (walkable && drivers.length) {
          solved = walkLoops(settled, drivers, (from, id, delta) => {
            const moved = trainTurn(from, id, delta, { separate, followLoops: false, poseOf, names: rigName });
            return "reason" in moved ? moved : moved.assembly;
          }, loopOptions);
        }
      }
      if (!solved.closed) {
        const frame = (frameNumbers.get(time) ?? 0) + 1;
        const driver = [...driven][0] ?? original.closures[0]!.a.member;
        return { issues: [{ reason: `frame ${frame}: ${loopSentence(solved.assembly, driver, rigName, solved.cause, solved.assembly)}` }] };
      }
      assembly = solved.assembly;
    }
    let frameSprings: Map<string, FrameSpring> | undefined;
    let frameLengths: Map<string, number> | undefined;
    if (original.springs?.length) {
      let sRes: { assembly: Assembly; springs: SolvedSpring[] } = solveSprings(assembly, poseOf, springOf);
      const blocked = (sRes as { blocked?: SolvedSpring }).blocked;
      // A step that ends clear of every stop can still have passed one (a fast key, a low frame rate): it is scanned when
      // a seat moved farther than it stood from its stop.
      if (blocked || passThroughSteps(lastSprings, sRes.springs) > 1) {
        // A stop, like a joint limit (docs/plan-spring.md §3): the frame is clamped back toward the last one the springs
        // allowed, by bisection on the share of the step of each keyed hinge or slide that moves the stopping spring's
        // seats. A keyed joint that does not (a fan keyed beside the valve) takes its whole step. A step another key
        // drives (a reach, a ball) holds at the last frame.
        const drivers: { id: string; delta: number }[] = [];
        let walkable = reaches.length === 0;
        for (const id of tracks.keys()) {
          const was = settled.members.find((row) => row.object === id)?.joint, now = assembly.members.find((row) => row.object === id)?.joint;
          if ((now?.kind !== "hinge" && now?.kind !== "slide") || was?.kind !== now.kind) { walkable = false; break; }
          const delta = jointAt(now) - jointAt(was);
          if (Math.abs(delta) > 1e-9) drivers.push({ id, delta });
        }
        const whole = assembly;
        const step = (from: Assembly, rows: readonly { id: string; delta: number }[], t: number): Assembly | null => {
          let at = from;
          for (const { id, delta } of rows) {
            const moved = trainTurn(at, id, delta * t, { separate, poseOf, names: rigName });
            if ("reason" in moved) return null;
            at = moved.assembly;
          }
          return at;
        };
        const moveWith = (free: readonly { id: string; delta: number }[], held: readonly { id: string; delta: number }[]) => (t: number): Assembly | null => {
          if (t >= 1) return whole;
          if (!walkable || drivers.length === 0) return t <= 0 ? settled : null;
          const freed = step(settled, free, 1);
          return freed ? (t <= 0 ? freed : step(freed, held, t)) : null;
        };
        let clamped = clampSpringMove(settled, moveWith([], drivers), poseOf, springOf);
        if ("reason" in clamped) return { issues: [{ reason: `frame ${frameAt(time)}: ${blocked ? springSolidWords(blocked, rigName) : "a seated spring passes its stop"}.` }] };
        if ("blockedAtStart" in clamped) return { issues: [{ reason: `${springSolidWords(clamped.blockedAtStart, rigName)}, and its seats stand ${clamped.blockedAtStart.seatDistance.toFixed(2)} mm apart where the animation starts.` }] };
        let stopper = clamped.stoppedBy;
        let held = drivers;
        if (stopper && walkable && drivers.length > 1) {
          // Only the drivers whose own step moves the stopping spring's seats are held back.
          const before = lastSprings.find((row) => row.spring === stopper!.spring);
          const moves = (row: { id: string; delta: number }) => {
            const alone = step(settled, [row], 1);
            const now = alone ? solveSprings(alone, poseOf, springOf).springs.find((one) => one.spring === stopper!.spring) : undefined;
            return !before || !now || Math.hypot(now.seatVector[0] - before.seatVector[0], now.seatVector[1] - before.seatVector[1], now.seatVector[2] - before.seatVector[2]) > 1e-9;
          };
          const closing = drivers.filter(moves);
          if (closing.length > 0 && closing.length < drivers.length) {
            const again = clampSpringMove(settled, moveWith(drivers.filter((row) => !closing.includes(row)), closing), poseOf, springOf);
            if (!("reason" in again) && !("blockedAtStart" in again)) { clamped = again; held = closing; stopper = again.stoppedBy ?? stopper; }
          }
        }
        sRes = clamped;
        if (stopper) {
          // Recorded on the key each held driver was moving toward, as a joint held at its limit is, and said once a stop.
          const keyed = held.length ? held.map((row) => row.id) : [...tracks.keys()];
          let line: number | undefined;
          for (const id of keyed) {
            const next = tracks.get(id)?.find((point) => point.time >= time - 1e-9 && point.key >= 0);
            const key = next ? keys[next.key] : undefined;
            if (!key) continue;
            key.clamped = [...new Set([...(key.clamped ?? []), rigName(stopper.spring)])];
            line ??= key.line;
          }
          if (!springStops.has(stopper.spring)) {
            springStops.add(stopper.spring);
            const where = keyed.map((id) => {
              const joint = sRes.assembly.members.find((row) => row.object === id)?.joint;
              return joint?.kind === "slide" ? `${rigName(id)} stops at ${jointAt(joint).toFixed(2)} mm` : joint?.kind === "hinge" ? `${rigName(id)} stops at ${jointAt(joint).toFixed(1)}°` : `${rigName(id)} stops`;
            }).join(", ");
            warnings.push({ ...(line !== undefined ? { line } : {}), reason: `${springSolidWords(stopper, rigName)} from frame ${frameAt(time)}: ${where || "the frame holds"}.`, firstFrame: frameAt(time), timeS: Math.round(time * 1000) / 1000 });
          }
        } else springStops.clear();
      } else springStops.clear();
      lastSprings = sRes.springs;
      assembly = sRes.assembly;
      if (sRes.springs.length) {
        frameSprings = new Map();
        frameLengths = new Map();
        for (const s of sRes.springs) {
          frameSprings.set(s.spring, { length: s.length, force: s.force, solidHeight: s.solidHeight, minLength: s.minLength, freeGap: s.freeGap, belowMin: s.belowMin });
          frameLengths.set(s.spring, s.length);
          const fNum = frameNumbers.get(time);
          if (fNum !== undefined) {
            const prev = springShortest.get(s.spring);
            if (!prev || s.length < prev.solved.length) springShortest.set(s.spring, { solved: s, frame: fNum + 1, time });
          }
        }
      }
    }
    // Nothing turned since the last frame: its poses are this one's, and one long build does not hold each part's place anew.
    const poses = assembly === settled && lastPoses ? lastPoses : solveAssembly(assembly, poseOf).poses;
    lastPoses = poses;
    if (hideEvents[hideIndex] && hideEvents[hideIndex]!.time <= time) {
      const now = new Set(hidden);
      for (; hideEvents[hideIndex] && hideEvents[hideIndex]!.time <= time; hideIndex++) {
        const event = hideEvents[hideIndex]!;
        if (event.hidden) now.add(event.id);
        else now.delete(event.id);
      }
      hidden = now;
    }
    const goalsNow = reachKeys.get(time) ?? [];
    for (const { id, key: index, reach } of goalsNow) {
      const pose = poses.get(id); if (!pose) continue;
      const actual = applyPose(pose, reach.at), target = reach.to;
      const distance = Math.hypot(...actual.map((value, i) => value - target[i]!));
      const key = keys[index]!;
      key.reached = (key.reached ?? true) && distance <= 0.05;
      key.distanceMm = Math.max(key.distanceMm ?? 0, distance);
      if (distance > 0.05) {
        const fromId = reach.from ? rig.find((row) => row.name === reach.from)?.object : undefined;
        const clamped = [...(reach.from ? poseChain([assembly], id) : pullChain(assembly, id, reach.at, poseOf))].flatMap((jointId, index, chain) => {
          if (locked.has(jointId)) return [];
          if (fromId) { const stopAt = chain.indexOf(fromId); if (stopAt >= 0 && index >= stopAt) return []; }
          const joint = assembly.members.find((row) => row.object === jointId)?.joint;
          if (joint?.kind !== "hinge" && joint?.kind !== "slide") return [];
          const at = joint.kind === "hinge" ? joint.angle ?? 0 : joint.travel ?? 0;
          return ((joint.min !== undefined && Math.abs(at - joint.min) < 1e-7) || (joint.max !== undefined && Math.abs(at - joint.max) < 1e-7)) ? [rig.find((row) => row.object === jointId)!.name] : [];
        });
        if (clamped.length) key.clamped = [...new Set([...(key.clamped ?? []), ...clamped])];
      }
    }
    if (reaches.length > 0 || plants.length > 0 || (original.closures?.length ?? 0) > 0) {
      const goalReaches: { member: string; at: Vec3; to: Vec3 }[] = [];
      const goalKeys = new Set<number>();
      for (const { id, key, reach } of goalsNow) {
        goalReaches.push({ member: id, at: reach.at, to: reach.to });
        goalKeys.add(key);
      }
      if (goalReaches.length || plants.length || original.closures?.length) {
        const goals = frameGoals(assembly, poses, goalReaches, plants, rigName);
        const listed = goalKeys.size ? [...goalKeys] : keys.flatMap((key, index) => key.t === time ? [index] : []);
        for (const index of listed) keys[index]!.goals = goals;
      }
    }
    const frame = frameNumbers.get(time);
    if (frame === undefined) continue;
    let shown = poses;
    /** What is away from its place on this frame. */
    const away = new Set<string>();
    for (const [id, points] of apartTracks) {
      const value = atTime(points, time, activeTime), pose = poses.get(id);
      if (value.kind !== "apart" || !pose || value.by.every((mm) => mm === 0)) continue;
      if (shown === poses) shown = new Map(poses);
      away.add(id);
      everAway.add(id);
      shown.set(id, { m: pose.m, t: [pose.t[0] + value.by[0], pose.t[1] + value.by[1], pose.t[2] + value.by[2]] });
    }
    const there = hidden.size ? new Map([...shown].filter(([id]) => !hidden.has(id))) : shown;
    for (const part of usable) {
      const pose = there.get(part.id); if (!pose) continue;
      const one = boxUnder(part.box, pose);
      bounds = bounds ? { min: bounds.min.map((v, i) => Math.min(v, one.min[i]!)) as Vec3, max: bounds.max.map((v, i) => Math.max(v, one.max[i]!)) as Vec3 } : one;
    }
    // Parts on their way in or taken apart fly past each other and through: that says nothing about how they work. They
    // are checked where they stand (found 2026-12-26: the film of a build listed over a hundred such pairs).
    crossings?.frame(frame, time, away.size ? new Map([...there].filter(([id]) => !away.has(id))) : there, frameLengths);
    let frameBearings: Map<string, FrameBearing> | undefined;
    if (assembly.bearings?.length) {
      const solvedB = solveBearings(assembly, (id) => poses.get(id) ?? poseOf(id), bearingOf, rigName, bearingUnwrap);
      if (solvedB.length) {
        frameBearings = new Map();
        for (const sb of solvedB) {
          frameBearings.set(sb.bearing, { seatId: sb.id, innerAngleDeg: sb.innerAngleDeg, cageAngleDeg: sb.cageAngleDeg, ballSpinDeg: sb.ballSpinDeg });
        }
      }
    }
    const colors = new Map<string, string>();
    for (const [id, points] of colourTracks) { const hex = colourAt(points, time); if (hex) colors.set(id, hex); }
    const background = colourAt(backgroundTrack, time);
    // The assembly is replaced, never written to, from one time to the next, so a frame can hold it as it is.
    frames.push({ time, assembly, poses: shown, ...(hidden.size ? { hidden } : {}), colors, ...(background ? { background } : {}), ...(frameSprings ? { springs: frameSprings } : {}), ...(frameBearings ? { bearings: frameBearings } : {}) });
    yield { frame: frames.length, count };
  }
  const springSummaries: AnimationSpringSummary[] = [];
  for (const [id, best] of springShortest) {
    const s = best.solved;
    const sName = rigName(id);
    springSummaries.push({
      object: id,
      name: sName,
      shortestMm: Math.round(s.length * 100) / 100,
      shortestFrame: best.frame,
      minLength: Math.round(s.minLength * 100) / 100,
      solidHeight: Math.round(s.solidHeight * 100) / 100,
      stopMm: Math.round(s.stopLength * 100) / 100,
      freeLength: Math.round(s.freeLength * 100) / 100,
    });
    if (s.length < s.minLength - 1e-4) {
      warnings.push({
        reason: `${sName} closes to ${s.length.toFixed(2)} mm at frame ${best.frame}, under its minimum working length ${s.minLength.toFixed(2)} mm.`,
        firstFrame: best.frame,
        timeS: Math.round(best.time * 1000) / 1000,
      });
    }
  }
  if (crossings) warnings.push(...crossings.warnings(frames.length));
  // The time of the last frame: what a player that shows a frame every 1/fps reaches, the end rounded up to the grid.
  return { frames, fps: animation.fps, durationS: frameTimesNow[count - 1]!, bounds, keys, warnings, interferenceChecked: checkPairs && usable.length === original.members.length, ...(checkPairs && skipped.names.length ? { ignored: { pairs: skipped.names, reason: ignoredSentence(skipped.names) } } : {}), ...(checkPairs && meant.length ? { fitsLeftOut: meant.length } : {}), ...(checkPairs && everAway.size ? { apartLeftOut: everAway.size } : {}), ...(springSummaries.length ? { springs: springSummaries } : {}) };
}

/**
 * The parts' crossing check, fed one frame at a time by `sampleAnimationSteps` (so the window's worker, its sliced
 * fallback and the MCP server, which gives the event loop a turn between steps, all run the same check), and read once
 * at the end: one warning a pair.
 *
 * It is the mesh pass (`interference`) at `toleranceMm`, by default `MESH_TOLERANCE_MM`: the kernel meshes each face to
 * within that of its surface, so two meshes that overlap less than that deep may be faces that only touch (an arbor
 * turning in a hole of its own size). Overlap deeper than that is a crossing; `model_check {interference, exact}`
 * measures a pose's common volume. Two parts that already overlap at rest (as the plate holds them, before any key),
 * and stand on a frame as they stood at rest to each other, are one warning with `atRest`: the same overlap, not one a
 * frame. Frames where they have moved and still cross are counted as crossings. The pairs in `ignore` (member handles)
 * are never tested: the caller named them as fits that overlap by design, or the assembly says they are.
 */
function crossingCheck(original: Assembly, poseOf: PoseOf, parts: readonly AnimationPart[], partBox: (positions: Float32Array) => Bounds, tolerance: number, ignore: readonly [string, string][] = []) {
  const skip = new Set(ignore.map((pair) => [...pair].sort().join("\u0000")));
  const rig = animationRig(original, parts), partById = new Map(parts.map((part) => [part.object, part]));
  // A seated spring and the parts its seats are on touch by construction: its ground end rests on the seat face, and a
  // seat that tilts a little digs that end in, which the lean line says. Such a pair counts as a crossing only deeper
  // than half the wire plus the mesh tolerance: a seat part pushed through the coils, or a bore wall the spring is driven
  // into, still shows (docs/plan-spring.md §4).
  const seatDepth = new Map<string, number>();
  for (const row of original.springs ?? []) {
    const wire = partById.get(row.spring)?.spring?.wire;
    if (wire === undefined) continue;
    for (const seat of [row.from.member, row.to.member]) seatDepth.set([row.spring, seat].sort().join("\u0000"), Math.max(tolerance, wire / 2 + MESH_TOLERANCE_MM));
  }
  const depthOf = (a: string, b: string) => seatDepth.get([a, b].sort().join("\u0000")) ?? tolerance;
  // Which end of which spring a seat part holds: the from seat at z = 0 of the spring's frame, the to seat at its length.
  const seatEnd = new Map<string, "from" | "to">();
  for (const row of original.springs ?? []) {
    seatEnd.set(`${row.spring}\u0000${row.from.member}`, "from");
    seatEnd.set(`${row.spring}\u0000${row.to.member}`, "to");
  }
  const usable = original.members.flatMap((member) => { const part = partById.get(member.object); return part?.positions && part.positions.length >= 9 && !part.show ? [{ id: member.object, positions: part.positions, box: partBox(part.positions), spring: part.spring ?? null }] : []; });
  const nameOf = (id: string) => rig.find((row) => row.object === id)!.name;
  // A seated spring is checked at each frame's length (docs/plan-spring.md §4). Its box is worked out from its numbers
  // (a cylinder of its outside diameter and that length), and its mesh, the cheaper drag mesh, is made only when that box
  // meets another part's, kept in a byte-capped cache while the check runs and dropped with it.
  const springMeshes = new SpringMeshCache(SAMPLER_SPRING_BYTES);
  const springRest = new Map(solveSprings(original, poseOf, (id) => partById.get(id)?.spring ?? null).springs.map((row) => [row.spring, row.length] as const));
  // A spring whose mesh at a length does not build is left out of that frame's pairs and said once, never read at its
  // print length.
  const unbuilt = new Map<string, number>();
  const meshAt = (part: (typeof usable)[number], length: number | undefined): Float32Array | null => {
    if (!part.spring || length === undefined) return part.positions;
    const mesh = springMeshForLength(part.spring, length, springMeshes, true);
    if (!mesh && !unbuilt.has(part.id)) unbuilt.set(part.id, length);
    return mesh;
  };
  const boxAt = (part: (typeof usable)[number], length: number | undefined): Bounds => {
    if (!part.spring || length === undefined) return part.box;
    const r = (part.spring.diameter + part.spring.wire) / 2;
    return { min: [-r, -r, 0], max: [r, r, length] };
  };
  const pairSeen = new Map<number, { pa: Affine; pb: Affine; ma: Float32Array; mb: Float32Array; hit: boolean }>();
  const samePose = (p: Affine, q: Affine) => p === q || (p.m.every((v, k) => v === q.m[k]) && p.t.every((v, k) => v === q.t[k]));
  // Two relative poses within these are the same: a pair that turns together keeps its rest pose to rounding.
  const sameRelative = (p: Affine, q: Affine) => p.m.every((v, k) => Math.abs(v - q.m[k]!) <= 1e-9) && p.t.every((v, k) => Math.abs(v - q.t[k]!) <= 1e-6);
  const crosses = (ma: Float32Array, mb: Float32Array, pa: Affine, pb: Affine, depth = tolerance) => {
    const result = interference({ positions: ma, pose: pa }, { positions: mb, pose: pb }, { toleranceMm: depth });
    return result.verdict === "crossing" || !!result.nested;
  };
  let rest: Map<string, Affine> | undefined;
  // Per pair: whether it overlaps at rest (tested the first time the pair crosses on a frame), and its relative pose then.
  const atRest = new Map<number, { hit: boolean; relative?: Affine }>();
  const counts = new Map<number, { a: string; b: string; rest: number; moving: number; first?: number; time?: number }>();
  return {
    /** Frame `frame` (0-based) at `time`, its parts at `poses`, each seated spring at its length in `springLengths`. */
    frame(frame: number, time: number, poses: ReadonlyMap<string, Affine>, springLengths?: ReadonlyMap<string, number>): void {
      const frameMeshes: (Float32Array | null | undefined)[] = usable.map((part) => (part.spring ? undefined : part.positions));
      const meshOf = (idx: number) => (frameMeshes[idx] === undefined ? (frameMeshes[idx] = meshAt(usable[idx]!, springLengths?.get(usable[idx]!.id))) : frameMeshes[idx]);
      const frameBoxes = usable.map((part) => {
        const pose = poses.get(part.id);
        return pose ? boxUnder(boxAt(part, springLengths?.get(part.id)), pose) : null;
      });
      for (let i = 0; i < usable.length; i++) for (let j = i + 1; j < usable.length; j++) {
        const ba = frameBoxes[i], bb = frameBoxes[j];
        if (!ba || !bb || ba.min[0] > bb.max[0] || bb.min[0] > ba.max[0]
          || ba.min[1] > bb.max[1] || bb.min[1] > ba.max[1]
          || ba.min[2] > bb.max[2] || bb.min[2] > ba.max[2]) continue;
        const a = usable[i]!, b = usable[j]!, pa = poses.get(a.id)!, pb = poses.get(b.id)!;
        if (skip.size && skip.has([a.id, b.id].sort().join("\u0000"))) continue;
        // A seat part that stays within its end slab of the spring (its box, in the spring's frame, at or beyond that end
        // less the seat depth) can only touch the ground end: the pair is clear without meshing the spring.
        const springSide = a.spring ? a : b.spring ? b : null, seatSide = springSide === a ? b : a;
        const end = springSide ? seatEnd.get(`${springSide.id}\u0000${seatSide.id}`) : undefined;
        const length = springSide ? springLengths?.get(springSide.id) : undefined;
        if (springSide?.spring && length !== undefined) {
          const local = boxUnder(seatSide.box, thenPose(springSide === a ? pb : pa, inversePose(springSide === a ? pa : pb)));
          const depth = depthOf(a.id, b.id);
          if (end && (end === "from" ? local.max[2] <= depth : local.min[2] >= length - depth)) continue;
          // A part whose box, in the spring's frame, stays inside the coils' bore (a valve stem) or wholly outside their
          // outside diameter cannot meet the wire: clear without meshing the spring.
          const { diameter, wire } = springSide.spring;
          const corners = [local.min[0], local.max[0]].flatMap((x) => [local.min[1], local.max[1]].map((y) => Math.hypot(x, y)));
          const nearX = Math.max(local.min[0], 0, -local.max[0]), nearY = Math.max(local.min[1], 0, -local.max[1]);
          if (Math.max(...corners) < (diameter - wire) / 2 - depth || Math.hypot(nearX, nearY) > (diameter + wire) / 2 + depth) continue;
        }
        const ma = meshOf(i), mb = meshOf(j);
        if (!ma || !mb) continue;
        const slot = i * usable.length + j, last = pairSeen.get(slot);
        let hit: boolean;
        if (last && last.ma === ma && last.mb === mb && samePose(last.pa, pa) && samePose(last.pb, pb)) hit = last.hit;
        else {
          hit = crosses(ma, mb, pa, pb, depthOf(a.id, b.id));
          pairSeen.set(slot, { pa, pb, ma, mb, hit });
        }
        if (!hit) continue;
        const row = counts.get(slot) ?? { a: nameOf(a.id), b: nameOf(b.id), rest: 0, moving: 0 };
        let start = atRest.get(slot);
        if (!start) {
          // At rest a spring stands at its rest length: an overlap there is the plate's own, said once like any other.
          rest ??= solveAssembly(original, poseOf).poses;
          const ra = rest.get(a.id), rb = rest.get(b.id);
          const restA = meshAt(a, springRest.get(a.id)), restB = meshAt(b, springRest.get(b.id));
          start = ra && rb && restA && restB && crosses(restA, restB, ra, rb, depthOf(a.id, b.id)) ? { hit: true, relative: thenPose(rb, inversePose(ra)) } : { hit: false };
          atRest.set(slot, start);
        }
        // A pair with a spring keeps its rest overlap only while the spring keeps its rest length too.
        const sameLength = (part: (typeof usable)[number]) => !part.spring || Math.abs((springLengths?.get(part.id) ?? 0) - (springRest.get(part.id) ?? 0)) < 0.005;
        if (start.hit && sameLength(a) && sameLength(b) && sameRelative(thenPose(pb, inversePose(pa)), start.relative!)) row.rest += 1;
        else {
          row.moving += 1;
          if (row.first === undefined) { row.first = frame; row.time = time; }
        }
        counts.set(slot, row);
      }
    },
    /** One warning a pair, over `total` frames: overlaps at rest first, then crossings by their first frame. */
    warnings(total: number): AnimationWarning[] {
      const check = `mesh pass: the meshes overlap deeper than ${tolerance} mm`;
      springMeshes.clear();
      pairSeen.clear();
      const out: AnimationWarning[] = [...unbuilt].map(([id, length]) => ({ reason: `${nameOf(id)} is drawn at its print length: its mesh at ${length.toFixed(2)} mm did not build, so its crossings were not checked there.` }));
      for (const row of counts.values()) if (row.rest > 0) {
        const kept = row.rest === total ? "every frame keeps them so" : `${row.rest} of ${total} frames keep them so`;
        out.push({ reason: `${row.a} overlaps ${row.b} at rest, and ${kept} (${check}). Said once: the overlap is the plate's own, not the animation's.`, pair: [row.a, row.b], frames: row.rest, atRest: true });
      }
      const moving = [...counts.values()].filter((row) => row.moving > 0).sort((x, y) => x.first! - y.first!);
      for (const row of moving) {
        const time = Math.round(row.time! * 1000) / 1000;
        out.push({ reason: `${row.a} intersects ${row.b} on ${row.moving} of ${total} frame${total === 1 ? "" : "s"}, first frame ${row.first! + 1} at ${time} s (${check}).`, pair: [row.a, row.b], frames: row.moving, firstFrame: row.first! + 1, timeS: time });
      }
      return out;
    },
  };
}

/** One member as an animation saw it, or as it stands now: its name, its model pose (absent is where it was made) and its points. */
export interface StalePart { name: string; pose: Affine | undefined; points: ArrayLike<number> }

/**
 * What an animation was built from, against what stands now: null when nothing it used has changed, else a clause that
 * names what did ("Wheel moved", "The assembly's joints changed"). The frames hold poses and meshes from the start of
 * the build, so they are stale only when a member's pose, its shape, or the assembly itself is different.
 *
 * A part that was only stored again is the same part: a mirror from an MCP session, or a mesh the view finished
 * preparing, makes a new record with the same pose and the same points. The window used to ask for the same record,
 * and for the selection to still be on the assembly, so in such a session every Play answered "The assembly changed
 * while the animation was building." however often it was pressed.
 */
export function animationStale(snapshot: Assembly, current: Assembly | undefined, was: ReadonlyMap<string, StalePart | undefined>, now: ReadonlyMap<string, StalePart | undefined>): string | null {
  if (!current) return "The assembly was removed";
  if (current.members.length !== snapshot.members.length || current.members.some((row, at) => row.object !== snapshot.members[at]!.object)) return "The assembly's parts changed";
  const close = (a: Affine | undefined, b: Affine | undefined) => {
    const flat = (pose: Affine | undefined) => (pose ? [...pose.m, ...pose.t] : [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    const left = flat(a), right = flat(b);
    return left.every((value, at) => Math.abs(value - right[at]!) <= 1e-9);
  };
  for (const [id, before] of was) {
    const after = now.get(id);
    if (!before && !after) continue;
    if (!before || !after) return `${(after ?? before)!.name} was ${after ? "added" : "removed"}`;
    if (!close(before.pose, after.pose)) return `${after.name} moved`;
    const a = before.points, b = after.points;
    if (a !== b) {
      if (a.length !== b.length) return `${after.name}'s shape changed`;
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return `${after.name}'s shape changed`;
    }
  }
  if (JSON.stringify(current) !== JSON.stringify(snapshot)) return "The assembly's joints changed";
  return null;
}
