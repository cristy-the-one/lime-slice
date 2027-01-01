/** Run an animation script against a fixed rig and sample it without changing the plate. */
import { animationRig, sampleAnimationSteps, type AnimationPart, type AnimationResult, type PoseAnimation, issuesText } from "../src/pose-anim.ts";
import { RIG_READ_TOOLS, rigRead } from "../src/rig-reads.ts";
import type { Assembly, PoseOf } from "../src/assembly.ts";
import { resolveIngredients } from "./ingredients.ts";
import { splitPluginData } from "../src/recipe/plugin-data.ts";
import { nameTracker, skipMissingOptional } from "../src/anim-members.ts";
import { CrossingPool } from "./crossing-pool.ts";
import { ANIMATION_LIMITS, recipeDataFile, recipeDataMissing, type RecipeHost } from "./recipe.ts";

/** A turn of the event loop: timers, other requests and a cancel run before the work goes on. */
export const eventLoopTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** `used`: the member names and patterns the script sent (docs/plan-animation-plugins.md A2), for a keep. */
export type AnimationRun = { ok: true; result: AnimationResult; camera?: unknown; background?: string; notes: string[]; used: string[]; colourOnly: string[]; skipped: string[] } | { ok: false; reason: string; issues?: { line?: number; reason: string }[]; diagnostics?: unknown[] };

export async function runAnimation(host: RecipeHost, source: string, params: Record<string, unknown>, assembly: Assembly, poseOf: PoseOf, parts: readonly AnimationPart[], options: { fps?: number; optional?: readonly string[]; ignore?: [string, string][]; signal?: AbortSignal; progress?: (fraction: number, message: string) => void } = {}): Promise<AnimationRun> {
  const ready = host.available();
  if (!ready.ok) return { ok: false, reason: ready.reason };
  const split = splitPluginData(source);
  if (split.problem) return { ok: false, reason: split.problem };
  const ingredients = resolveIngredients(split.code);
  if ("reason" in ingredients) return { ok: false, reason: ingredients.reason };
  const built = await host.build("pose_animation", split.code, false, ingredients.suffix);
  if (!built.ok || !built.exe) return { ok: false, reason: built.reason ?? "The animation did not build.", diagnostics: built.diagnostics };
  if (options.signal?.aborted) return { ok: false, reason: "The animation was cancelled." };
  const rig = animationRig(assembly, parts);
  const notes: string[] = [];
  let sampled: AnimationResult | undefined;
  let issues: { line?: number; reason: string }[] | undefined;
  let camera: unknown;
  let background: string | undefined;
  const names = nameTracker();
  let skipped: string[] = [];
  const run = await host.run(built.exe, { kind: "animation", params }, async (site) => {
    names.add(site.tool, site.args);
    if (site.tool === "rig") return { ok: true, result: { members: rig } };
    // Recipe API 1.13: reads of the rig at a pose the script states (docs/plan-contact-poses.md section 3).
    if (RIG_READ_TOOLS.has(site.tool)) return rigRead(site.tool, site.args, assembly, poseOf, parts);
    if (site.tool === "log") { notes.push(String(site.args.message ?? site.args.text ?? "").slice(0, 400)); return { ok: true, result: {} }; }
    if (site.tool === "data") {
      const name = typeof site.args.name === "string" ? site.args.name : "";
      const carried = split.data[name];
      if (carried) return { ok: true, result: carried.value };
      const data = recipeDataFile(name);
      if (!data || "reason" in data) return { ok: false, error: data?.reason ?? recipeDataMissing(name) };
      return { ok: true, result: data.value };
    }
    if (site.tool === "animate") {
      if (sampled || issues) return { ok: false, error: "An animation script may animate only once." };
      const trimmed = skipMissingOptional(site.args, options.optional, rig);
      skipped = trimmed.skipped;
      camera = site.args.camera;
      if (typeof site.args.background === "string") background = site.args.background;
      const input = { ...trimmed.args, ...(options.fps !== undefined ? { fps: options.fps } : {}) } as unknown as PoseAnimation;
      // The window's steps (sampleAnimationSteps: each frame posed and checked for crossings), with a turn of the event
      // loop between frames: the server must go on answering (and hear a cancel) meanwhile. A long check goes on on several
      // threads, and a step waits for them where it says so.
      const pool = new CrossingPool(options.signal);
      const steps = sampleAnimationSteps(input, assembly, poseOf, parts, { crossings: pool.run, ...(options.ignore ? { ignore: options.ignore } : {}) });
      let step = steps.next();
      try {
        while (!step.done) {
          options.progress?.(step.value.count ? step.value.frame / step.value.count : 0, `Posing and checking frame ${step.value.frame}/${step.value.count}`);
          await step.value.wait;
          await eventLoopTurn();
          if (options.signal?.aborted) return { ok: false, error: "The animation was cancelled." };
          step = steps.next();
        }
      } finally {
        await pool.close();
      }
      const result = step.value;
      if ("issues" in result) { issues = result.issues; return { ok: false, error: issuesText(issues) }; }
      sampled = result;
      return { ok: true, result: { frames: result.frames.length, durationS: result.durationS, fps: result.fps, keys: result.keys } };
    }
    return { ok: false, error: "That animation call is not available." };
  }, ANIMATION_LIMITS, options.signal, options.progress);
  // What is wrong with the animation is the reason, not how the script ended on it: a panic, or no word at all.
  if (!run.ok || issues) return { ok: false, reason: issues ? issuesText(issues) : run.reason ?? "The animation failed.", ...(issues ? { issues } : {}) };
  if (!sampled) return { ok: false, reason: "The script ended without an animation." };
  return { ok: true, result: sampled, ...(camera ? { camera } : {}), ...(background ? { background } : {}), notes: [...notes, ...(run.notes ?? [])], used: names.used(), colourOnly: names.colourOnly(), skipped };
}
