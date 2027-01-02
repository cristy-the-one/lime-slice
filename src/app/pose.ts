import { controlInUse, fieldTakes } from "../ui/key-focus.ts";
import * as THREE from "three";
/** Pose stage: select, link and edit joints without changing the print layout. */
import { assemblyOf, bodyOf, couplingNames, drives, freshAssemblyId, jointAt, memberFields, memberPose, movedBy, readJoint, rotationQuaternion, samePose, solveAssembly, turnsOnPlate, withCouplings, withFit, withFound, withMember, type Assembly, type Coupling, type DeclaredKind, type Joint, type Member, type FitKind } from "../assembly.ts";
import { FIT_LABEL, FIT_TITLES, fitSentence, fitsOfPart } from "../fits.ts";
import { gearsInTree, type WorldGear } from "../gear-pair.ts";
import { couplingLine, couplingShort, crossedNotes, declareCoupling, findCouplings, prepareTrain, preparedLines, trainCheck, trainScales, trainTurn, type DeclareSpec, type GearPart, type Turned } from "../gear-train.ts";
import { modelTrees } from "./model-trees.ts";
import { warmShadingLater } from "./files.ts";
import { boundsOf } from "../mesh-place.ts";
import { applyPose, inversePose, isIdentity, poseScale, seatLift, thenPose, turnDir, type Affine } from "../model-space.ts";
import { meshSeat, meshToModel, modelPoseOf, withColor, withGlow, type PlateObject } from "../plate.ts";
import { GLOW_REFUSAL, isGlow, MAX_GLOW, readPartColour } from "../part-colour.ts";
import { lookOf, plateColours, seeThrough } from "../looks.ts";
import { themeColors } from "../theme.ts";
import { aboutAxis, bodyOf as massBodyOf, movingBody, partIntegrals, swing, type BodyPart } from "../mass.ts";
import { densityOf, forShow, materialPhrase } from "../part-material.ts";
import { materialField, openMaterialMenu } from "./part-material-menu.ts";
import { ballRestArm, hingeArm, poseChain, solvePose, turnBall, turnHinge } from "../pose.ts";
import { solvePlanted, type Plant } from "../pose-plant.ts";
import { createPoseView, type MoveEvent, type PoseCamera, type PoseCameraState, type PoseScene, type PoseGizmo, type PoseHit, type PoseMover, type PoseView, type ReachEvent, type TurnEvent } from "../pose-view.ts";
import { cylinderJoint } from "../pose-cylinder.ts";
import { coaxialPinAt, loopPickStatus, pickLoopFace, pickSeatFace } from "../pose-loop-pick.ts";
import { closeLoop, closureGapMm, removeLoop } from "../pose-loops.ts";
import { removeSpringSeats, seatSpring, solveSprings, springKeySentence, springStopWords, springLeanLines, springNote, type SolvedSpring } from "../pose-springs.ts";
import { bearingParamsOfTree, makeBearingHingeOffer, removeBearingSeat, seatBearing, solveBearings, type BearingUnwrapState, type SolvedBearing } from "../pose-bearings.ts";
import { bearingFrequencies, defaultBearingFrictionMu, isValidBearingFrictionMu, type BearingParams } from "../model-bearing.ts";
import type { PoseBearingDraw } from "../bearing-rig.ts";
import { buildSpinAnimation, resolveSpinTarget, spinBearingAnglesAt, spinBearingPeriods, spinFollowers } from "../pose-spin.ts";
import { springEdit, springLink, springMove, springToSeat, springTurn } from "../pose-spring-moves.ts";
import type { SpringParams } from "../model-spring.ts";
import { loadModel } from "./workspaces.ts";
import { markProjectDirty } from "../project-dirty.ts";
import type { Vec3 } from "../model-tree.ts";
import { assembledParts, liveAssemblies, setSpringSolver, syncAssemblyView, takeSpringLine } from "./assemblies.ts";
import { heldField, putBack, watchTyping } from "./panel-hold.ts";
import { createCollisionReview } from "./pose-collision-review.ts";
import { createTogetherCheck } from "./pose-together.ts";
import { createBuildSteps, stepCaption, type Build } from "./pose-build.ts";
import type { BuildStep } from "../build-steps.ts";
import { posePartsList, showSelectedPart } from "./pose-parts.ts";
import * as springSolver from "./spring-solver.ts";
import { springCtx, springOf } from "./spring-solver.ts";
import { alignMove, appendMoveCard, highlightAlign, moveFieldChanged, moveHandles, moveTurnHandle, onPoseMove, poseSettleChanged, pushes, setMoveBy, setMoveFrame, type MoveBy } from "./pose-move.ts";
import { isAlignRelation } from "../place-snap.ts";
import { fx } from "./fx.ts";
import { cancelEdit, holdEdit, noteEdit, flushEdit, redoUserEdit, undoUserEdit } from "./history.ts";
import { refreshObjectList } from "./settings.ts";
import { clearPlateSelection, linkAssemblyParts, ungroupAssembly } from "./plate-actions.ts";
import { setFitReason, setAnimationFacts, setBearingSeatFacts, setFromContactFacts, setLoopFacts, setPlantFacts, setSpinFacts, setSpringSeatFacts, setTurnFacts } from "./command-reasons.ts";
import { FROM_CONTACT_JOINT, FROM_CONTACT_NO_LIMIT, fromContactBlock, limitsFromSides, slideSideBlock } from "../pose-from-contact.ts";
import { session, state } from "./state.ts";
import { transport } from "./pose-transport.ts";
import { PosePlayback } from "../pose-playback.ts";
import type { AnimationResult, AnimationPart, PoseAnimation } from "../pose-anim.ts";
import type { AnimationStage } from "../recipe/animation-run.ts";
import { declaredApi } from "../modeling/placement.ts";
import { bodySha256, pluginFileText, readPluginFile, type PluginFileInfo, type PluginParam } from "../plugin-file.ts";
import { apiVerdict } from "../recipe/api-level.ts";
import { RECIPE_API } from "../plugin-step.ts";
import type { ContactJob, ContactJobReply } from "../contact-worker.ts";
import type { MotionJobMessage, MotionJobReply } from "../motion-worker.ts";
import type { MotionReport, MotionSpec } from "../motion.ts";
import type { ContactAnswer, KernelVerdict } from "../contact.ts";
import { memberNamesOf, membersMatching, missingMember } from "../anim-members.ts";
import { clickFits, freeWayOf, ratchetFromStamps, ratchetStamp, readRatchet, RATCHET_CLICK, RATCHET_WHEEL, type CouplingPart } from "../plugins/clock-parts.ts";
import { Redo2, Trash2, Undo2 } from "lucide";
import { keyOf, tipWithShortcut } from "../ui/commands.ts";
import { icon, make } from "../ui/dom.ts";
import { setHtml } from "../ui/html.ts";
import { lfOnly } from "../values.ts";
import { partNames } from "../plugin-parts.ts";

/** One turn of a train's first gear, in steps that are no whole number of teeth for any likely gear (as the MCP checks). */
const CHECK_ANGLES = Array.from({ length: 24 }, (_, i) => (i * 360) / 23);

type Tool = "select" | "turn" | "joint" | "link" | "reach" | "move";
let view: PoseView | null = null;
let tool: Tool = "select";
let linkParent: string | null = null;
let message = "";
let sceneShift: Affine | undefined;
let chainSelected = false;
let dragging = false;
let dragStart: Member | null = null;
/** The assembly at the start of a hinge drag: a gear train turns from it, so a drag never drifts. */
let dragAssembly: Assembly | null = null;
/** A hinge angle just typed in the panel: the next Turn gizmo draws the change as a wedge for a moment. */
let angleFlash: { object: string; from: number } | null = null;
/** The last step of a ball drag was held back by its cone or a spring: the gizmo holds its wedge there. */
let turnStopped = false;
/** The Couplings form (docs/plan-coupling-kinds.md): what is typed, kept while the panel is drawn again. */
type CoupleKind = DeclaredKind;
/**
 * `manual` is "1" once the person chose to type a ratchet's numbers over those read from its parts; `freeSet` and
 * `clickSet` once they chose the free way or the click themselves, so what the stamps suggest no longer replaces it.
 */
interface CoupleDraft { driven: string; kind: CoupleKind; ratio: string; radius: string; wind: string; free: string; click: string; teeth: string; tip: string; root: string; manual: string; freeSet: string; clickSet: string }
const EMPTY_DRAFT: CoupleDraft = { driven: "", kind: "ratio", ratio: "", radius: "", wind: "in", free: "1", click: "", teeth: "", tip: "", root: "", manual: "", freeSet: "", clickSet: "" };
let coupleDraft: CoupleDraft = { ...EMPTY_DRAFT };
/** The part the form was filled for: another selection starts it again. */
let coupleDraftFor: string | null = null;
/** What the last Couple or Remove said, for the assembly it ran on. */
let coupleNote: { assembly: string; text: string } | null = null;
/** A clutch that slipped or a ratchet that held, said after a turn. */
function turnWords(turned: Turned): string {
  return [...(turned.slipped ?? []), ...(turned.stopped ? [`Stopped: ${turned.stopped}`] : [])].join(" ");
}
/** A turn's options: names so a loop's refusal says the part, and the root's pose so the closure is measured where it stands. */
function turnOptions(): { poseOf: (id: string) => Affine | undefined; names: (id: string) => string; centreOf: (id: string) => Vec3 | undefined } {
  return { poseOf, names: (id) => state.plate.objects.find((object) => object.id === id)?.name ?? id, centreOf: centre };
}
/**
 * Close a loop, kept while the Joint tool's section is filled in (docs/plan-pose-loops.md L3). `arm` is which point
 * the next click records. A line's direction is a picked cylinder's axis, or the typed X/Y/Z.
 */
interface LoopDraft {
  forId: string;
  arm: "a" | "b" | null;
  at: Vec3 | null;
  other: string | null;
  toAt: Vec3 | null;
  kind: "pin" | "line";
  axisA: Vec3 | null;
  axisB: Vec3 | null;
  typed: [string, string, string];
}
let loopDraft: LoopDraft | null = null;
const LOOP_EMPTY = "No assembly.";
const LOOP_ONE = "One member picked.";
function loopNames(id: string): string {
  return state.plate.objects.find((object) => object.id === id)?.name ?? id;
}
function chainHas(assembly: Assembly, id: string, of: string): boolean {
  const seen = new Set<string>();
  let cur = assembly.members.find((member) => member.object === of)?.parent ?? null;
  while (cur && !seen.has(cur)) {
    if (cur === id) return true;
    seen.add(cur);
    cur = assembly.members.find((member) => member.object === cur)?.parent ?? null;
  }
  return false;
}
/** The same sentence closeLoop returns when one member is the other's parent. */
function parentLoopSentence(assembly: Assembly, member: string, other: string): string | null {
  if (chainHas(assembly, member, other)) return `${loopNames(member)} is already ${loopNames(other)}'s parent: that is a joint, not a loop`;
  if (chainHas(assembly, other, member)) return `${loopNames(other)} is already ${loopNames(member)}'s parent: that is a joint, not a loop`;
  return null;
}
function loopDraftFor(id: string): LoopDraft {
  if (!loopDraft || loopDraft.forId !== id) loopDraft = { forId: id, arm: null, at: null, other: null, toAt: null, kind: "pin", axisA: null, axisB: null, typed: ["", "", ""] };
  return loopDraft;
}
/** A direction in `fromId`'s frame, written in `toId`'s frame. */
function axisInFrame(from: Vec3, fromId: string, toId: string): Vec3 | null {
  const fromPose = poseOf(fromId), toPose = poseOf(toId);
  if (!fromPose || !toPose) return null;
  const local = turnDir(inversePose(toPose), turnDir(fromPose, from));
  return Math.hypot(...local) < 1e-12 ? null : local;
}
function lineDirection(draft: LoopDraft): Vec3 | null {
  if (draft.typed.some((text) => text.trim() !== "")) {
    const nums = draft.typed.map(Number);
    if (!nums.every((n) => Number.isFinite(n)) || draft.typed.some((text) => text.trim() === "")) return null;
    return Math.hypot(...(nums as [number, number, number])) < 1e-12 ? null : nums as unknown as Vec3;
  }
  if (draft.axisB) return draft.axisB;
  if (draft.axisA && draft.other) return axisInFrame(draft.axisA, draft.forId, draft.other);
  return null;
}
/** Why Close loop cannot run. Null when the button can. */
function loopReason(memberId: string | null): string | null {
  if (state.stage !== "pose") return "Close loop is in Pose.";
  if (tool !== "joint") return "Close loop is in the Joint tool.";
  const row = memberId ? selected() : null;
  if (!row || row.member.object !== memberId) return LOOP_EMPTY;
  const draft = loopDraft?.forId === memberId ? loopDraft : null;
  if (!draft?.at || !draft.other || !draft.toAt) return LOOP_ONE;
  const parent = parentLoopSentence(row.assembly, memberId, draft.other);
  if (parent) return parent;
  if (draft.kind === "line" && !lineDirection(draft)) return "A line needs a direction.";
  return null;
}
function publishLoopFacts(): void {
  const row = state.stage === "pose" && tool === "joint" ? selected() : null;
  setLoopFacts({ jointTool: state.stage === "pose" && tool === "joint", reason: loopReason(row?.member.object ?? null) });
  setSpringSeatFacts({ reason: springSeatCommandReason(state.plate.selectedId) });
  setBearingSeatFacts({ reason: bearingSeatCommandReason(state.plate.selectedId) });
  setSpinFacts({ reason: spinCommandReason(state.plate.selectedId) });
  paintTurnTool();
}
/**
 * Why Turn cannot turn the selected part: it turns a joint, so a part with none has nothing to turn (R5). The sentences
 * are docs/plan-rotation-gizmo.md section 9's, and agree with when `syncPose` draws Turn's rings.
 */
function turnCommandReason(): string | null {
  if (!state.plate.selectedId) return "Select a part.";
  const row = selected();
  if (!row) return "Link it to a parent first: Link (L).";
  if (row.member.parent === null && !turnsOnPlate(row.member)) return "The root is fixed. Turn it with Move (M).";
  if (!row.member.joint) {
    // A seated spring takes no joint: it follows its seats, so what turns it is the part that drives them.
    const seated = springSeatOf(row.assembly, row.member.object);
    if (seated) return springKeySentence(row.assembly, seated, loopNames, poseOf, "drive");
    // One fixed on a part that moves is pushed, as a crank is: the joint under it makes that a turn.
    const mover = movedBy(row.assembly, row.member.object);
    return mover ? `${loopNames(row.member.object)} is fixed on ${loopNames(mover.object)}: push it with Move (M), or pick ${loopNames(mover.object)}.` : "Give it a joint: Joint (J).";
  }
  return null;
}
/** Turn's rail button, disabled with its reason in the tip while the selected part has no joint to turn. */
function paintTurnTool(): void {
  const reason = state.stage === "pose" ? turnCommandReason() : null;
  setTurnFacts({ reason });
  const button = document.querySelector<HTMLButtonElement>('#toolRail [data-pose-tool="turn"]');
  if (!button) return;
  button.classList.toggle("is-disabled", !!reason);
  button.setAttribute("aria-disabled", reason ? "true" : "false");
  button.dataset.tip = reason ? `Turn.\n${reason}` : "Turn";
}
const bearingUnwrap: BearingUnwrapState = new Map();
/** Session-local unwrap angles for seated bearings, read by frame/still exports. */
export function currentBearingUnwrap(): ReadonlyMap<string, number> { return bearingUnwrap; }

// The camera and meshes share Pose's display coordinates, including its initial move onto the bed.
// Only hold references to the meshes the viewport already draws, never a second copy of the plate.
type RenderScene = Pick<PoseScene, "parts" | "colors" | "partColors" | "glass" | "surfaces">;
let shownScene: RenderScene | undefined;
let shownFinishes: Pick<PlateObject, "id" | "material" | "look" | "glow">[] = [];

export function currentPoseScene(): RenderScene {
  if (state.stage === "pose" && shownScene) return shownScene;
  const { bedX, bedY } = state.profile;
  return { parts: assembledParts(bedX, bedY, undefined, currentSpringOverrides().overrides).parts };
}

export function currentPoseCamera(): PoseCameraState | null {
  return state.stage === "pose" ? view?.getCameraState() ?? null : null;
}

export function onPoseCameraChange(cb: ((cam: PoseCameraState) => void) | null): void {
  view?.onCameraChange(cb);
}

/** Live RT's picture stands in for Pose's own (`on`), under its handles, or no longer does. */
export const coverPose = (on: boolean): void => view?.setCovered(on);

function showScene(next: PoseScene) {
  const previous = shownScene;
  // The Three.js scene omits both fields. Keep a small snapshot across animation frames.
  const objects = state.plate.objects;
  const finishesChanged = shownFinishes.length !== objects.length || objects.some((part, at) => {
    const old = shownFinishes[at]!;
    return old.id !== part.id || old.material !== part.material || old.look !== part.look || old.glow !== part.glow;
  });
  if (finishesChanged) shownFinishes = objects.map(({ id, material, look, glow }) => ({ id, material, look, glow }));
  shownScene = next;
  view!.setScene(next);
  // A change of selection or tool redraws Pose but doesn't change the render.
  if (!fx.refreshLiveRaytraceScene || !previous) return;
  if (!finishesChanged && previous.parts.length === next.parts.length && next.parts.every((part, i) => {
    const old = previous.parts[i]!;
    return old.id === part.id && old.positions === part.positions && samePose(old.matrix, part.matrix)
      && previous.colors?.get(part.id) === next.colors?.get(part.id)
      && previous.partColors?.get(part.id) === next.partColors?.get(part.id)
      && previous.glass?.has(part.id) === next.glass?.has(part.id);
  })) return;
  fx.refreshLiveRaytraceScene();
}

function bearingOf(id: string): BearingParams | null {
  const obj = state.plate.objects.find((item) => item.id === id);
  if (!obj?.modelTree) return null;
  return bearingParamsOfTree(modelTrees.get(obj.modelTree));
}
function bearingSeatOf(assembly: Assembly, bearingId: string) {
  return (assembly.bearings ?? []).find((row) => row.bearing === bearingId);
}
/** Why Seat bearing cannot run (docs/plan-bearings.md §6 Q4). Null when it can. */
function bearingSeatCommandReason(id: string | null): string | null {
  if (!id) return "Select a bearing part.";
  const name = loopNames(id);
  if (!bearingOf(id)) return `${name} is not a bearing: make one with New solid → Part → Ball bearing.`;
  const assemblies = liveAssemblies();
  const assembly = assemblyOf(assemblies, id);
  if (!assembly) return "Link the bearing to its housing first.";
  const member = assembly.members.find((m) => m.object === id);
  if (member?.joint) {
    const verb = member.joint.kind === "hinge" ? "turns on a hinge" : "has a joint";
    return `${name} ${verb}: a seated bearing sits in its housing with no joint.`;
  }
  return null;
}
/** Why Spin cannot run (docs/plan-bearings.md §6 Q4). Null when it can. */
function spinCommandReason(id: string | null): string | null {
  const target = resolveSpinTarget(liveAssemblies(), id, loopNames);
  return "reason" in target ? target.reason : null;
}
interface BearingSeatDraft {
  forId: string;
  inner: string | null;
  frictionMu: string;
  picking: boolean;
}
let bearingDraft: BearingSeatDraft | null = null;
let spinRpm = 60;
function bearingDraftFor(id: string): BearingSeatDraft {
  if (!bearingDraft || bearingDraft.forId !== id) {
    const existing = liveAssemblies().map((a) => bearingSeatOf(a, id)).find(Boolean);
    const home = assemblyOf(liveAssemblies(), id);
    const fallbackInner = existing?.inner ?? home?.members.find((m) => m.object !== id && m.parent !== null)?.object ?? home?.members.find((m) => m.object !== id)?.object ?? null;
    bearingDraft = {
      forId: id,
      inner: fallbackInner,
      frictionMu: existing?.frictionMu !== undefined ? String(existing.frictionMu) : "",
      picking: false,
    };
  }
  return bearingDraft;
}
/** Palette command `pose-seat-bearing`: opens the Joint tool on the Seat a bearing section. */
export function runPoseSeatBearing(): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  const reason = bearingSeatCommandReason(state.plate.selectedId);
  if (reason) { message = reason; renderPanel(); return; }
  if (tool !== "joint") setTool("joint");
  const id = state.plate.selectedId!;
  bearingDraftFor(id);
  message = "";
  renderPanel();
}
/** An assembly's parts for a movement the window makes itself: their meshes where they stand on their own zero. */
function playedParts(assembly: Assembly): AnimationPart[] {
  return assembly.members.flatMap((member) => {
    const part = state.plate.objects.find((item) => item.id === member.object);
    if (!part) return [];
    const seat = meshSeat(part.bytes) ?? 0;
    const positions = part.sourcePos.slice();
    if (seat) for (let i = 2; i < positions.length; i += 3) positions[i] += seat;
    return [{ object: part.id, name: part.name, positions, spring: springOf(part.id), bearing: bearingOf(part.id) }];
  });
}
/** Plays an assembly's build steps, or says why it cannot. */
async function playBuild(live: Assembly, steps: BuildStep[], sizeMm: number): Promise<string | null> {
  const [{ sampleAnimation }, { buildAnimation, buildScript }] = await Promise.all([import("../pose-anim.ts"), import("../build-steps.ts")]);
  if (state.stage !== "pose") return null;
  stopAnimation();
  const original = structuredClone(live), poses = new Map(original.members.map((member) => [member.object, poseOf(member.object)]));
  const parts = playedParts(original), names = new Map(parts.map((part) => [part.object, part.name]));
  const members = memberNamesOf(original.members, (id) => names.get(id));
  const show = buildAnimation(steps, members, sizeMm), spec = show.animation;
  // The same as a script, for Keep in library: a table with a row a step, to correct by hand.
  const source = buildScript(`${original.name} build steps`, steps, members, sizeMm), sha = await bodySha256(source);
  if (state.stage !== "pose") return null;
  // The check has already pushed every part along its way with the crossing check on.
  const result = sampleAnimation(spec, original, (id) => poses.get(id), parts, { interference: false });
  if ("issues" in result) return `The build steps cannot be shown: ${result.issues.map((issue) => issue.reason).join("; ")}`;
  animation = {
    result, spec, original, poses, parts, clock: new PosePlayback(result.frames.length, result.fps, false), assembly: original.id,
    plugin: { sha, text: "", name: "build-steps", source, api: RECIPE_API.join("."), params: {} }, used: [...members.values()], build: { steps, show },
  };
  message = "";
  animation.clock.play(performance.now());
  animationDrawn = -1;
  animationTick();
  return null;
}
/** Palette command `pose-spin`: spins the selected hinge (or seated bearing's shaft) at `spinRpm` via PosePlayback. */
export async function runPoseSpin(rpmOverride?: number): Promise<void> {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  const id = state.plate.selectedId;
  const target = resolveSpinTarget(liveAssemblies(), id, loopNames);
  if ("reason" in target) { message = target.reason; renderPanel(); return; }
  const rpm = rpmOverride !== undefined ? rpmOverride : spinRpm;
  if (!Number.isFinite(rpm) || Math.abs(rpm) < 1e-6) { message = "Enter a non-zero RPM to spin."; renderPanel(); return; }
  spinRpm = rpm;
  stopAnimation();
  const snapshot = structuredClone(target.assembly);
  const poses = new Map(snapshot.members.map((member) => [member.object, poseOf(member.object)]));
  const parts = playedParts(snapshot);
  const spec = buildSpinAnimation(snapshot, target.member, rpm, parts);
  if ("reason" in spec) { message = spec.reason; renderPanel(); return; }
  const { sampleAnimation } = await import("../pose-anim.ts");
  if (state.stage !== "pose") return;
  const result = sampleAnimation(spec, snapshot, (oid) => poses.get(oid), parts, { interference: false });
  if ("issues" in result) {
    message = `Spin cannot run: ${result.issues.map((issue) => issue.reason).join("; ")}`;
    renderPanel();
    return;
  }
  const followers = spinFollowers(snapshot, target.member, loopNames);
  const periods = spinBearingPeriods(result);
  const clock = new PosePlayback(result.frames.length, result.fps);
  clock.loop = true;
  const played: PoseAnimationState = {
    result,
    spec,
    original: snapshot,
    poses,
    parts,
    clock,
    assembly: snapshot.id,
    plugin: { sha: "", text: "", name: "pose-spin", source: "", api: RECIPE_API.join("."), params: {} },
    spin: { member: target.member, rpm, turnsWith: followers.all, periods },
  };
  animation = played;
  // The transport's playing state and its Stop spin show a spin; the sentence is pose_spin's reply's (MCP).
  message = "";
  played.clock.play(performance.now());
  animationDrawn = -1;
  animationCycles = -1;
  animationTick();
  renderPanel();
}
function springSeatOf(assembly: Assembly, springId: string) {
  return (assembly.springs ?? []).find((row) => row.spring === springId);
}
// The seated springs' solver is Pose's as much as the clash list's: hand it over, so it is never loaded twice.
setSpringSolver(springSolver);
/** Each seated spring where it stands (the cheaper drag mesh while a drag is on). */
function currentSpringOverrides(assemblies: readonly Assembly[] = liveAssemblies()) {
  return springSolver.springOverrides(assemblies, dragging);
}
/** Turn a joint (and its coupled train), then stop it at any seated spring, through the solver MCP uses. */
function turnWithSprings(base: Assembly, object: string, delta: number): { assembly: Assembly; note: string } | { reason: string } {
  const gated = springTurn(base, object, delta, turnOptions(), springCtx());
  if ("reason" in gated) return gated;
  return { assembly: gated.assembly, note: [turnWords(gated.turned), ...gated.lines].filter(Boolean).join(" ") };
}
/** Draft state for the Joint tool's "Seat a spring" section. */
interface SpringSeatDraft {
  forId: string;
  end: "from" | "to" | null;
  from: string | null;
  fromAt: Vec3 | null;
  fromNormal: Vec3 | null;
  to: string | null;
  toAt: Vec3 | null;
  toNormal: Vec3 | null;
}
let springDraft: SpringSeatDraft | null = null;
function springDraftFor(id: string): SpringSeatDraft {
  if (!springDraft || springDraft.forId !== id) {
    const existing = liveAssemblies().map((a) => springSeatOf(a, id)).find(Boolean);
    springDraft = {
      forId: id,
      end: null,
      from: existing?.from.member ?? null,
      fromAt: existing ? [...existing.from.at] as Vec3 : null,
      // Edit seats keeps each seat's picked face, so re-picking one keeps the other's lean line.
      fromNormal: existing?.from.normal ? [...existing.from.normal] as Vec3 : null,
      to: existing?.to.member ?? null,
      toAt: existing ? [...existing.to.at] as Vec3 : null,
      toNormal: existing?.to.normal ? [...existing.to.normal] as Vec3 : null,
    };
  }
  return springDraft;
}
/**
 * The spring a part that is not a spring could mean (`springToSeat`): the one unseated spring of its own assembly, as a
 * list of one, or none. One names itself in the sentence (and the panel's line selects it).
 */
function springsNear(id: string): string[] {
  const one = springToSeat(liveAssemblies(), id, state.plate.objects.map((obj) => obj.id).filter((other) => springOf(other)));
  return one ? [one] : [];
}
/** "Retainer is not a spring: select Valve spring to seat it.", or a spring part, or how to make one when there is none. */
function notSpringSentence(id: string): string {
  const name = loopNames(id), near = springsNear(id);
  if (near.length === 1) return `${name} is not a spring: select ${loopNames(near[0]!)} to seat it.`;
  if (state.plate.objects.some((obj) => obj.id !== id && springOf(obj.id))) return `${name} is not a spring: select a spring part to seat it.`;
  return `${name} is not a spring: make one with New solid → Part → Spring.`;
}
/** Why Seat spring command cannot run (docs/plan-spring.md §7 Q4). Null when it can. */
function springSeatCommandReason(id: string | null): string | null {
  if (!id) return "Select a spring part.";
  const name = loopNames(id);
  if (!springOf(id)) return notSpringSentence(id);
  const assemblies = liveAssemblies();
  const assembly = assemblyOf(assemblies, id);
  const member = assembly?.members.find((m) => m.object === id);
  if (member?.joint) return `${name} turns on a ${member.joint.kind}: a seated spring has no joint.`;
  if (assembly?.members.some((m) => m.parent === id)) return `${name} has children: a seated spring has no children.`;
  if (!assembly && assemblies.length === 0) return "Link the parts first: the seats must be in one assembly.";
  return null;
}
/** Why the "Seat spring" commit button in the Joint tool cannot run. */
function springSeatCommitReason(id: string | null): string | null {
  const base = springSeatCommandReason(id);
  if (base) return base;
  const draft = id && springDraft?.forId === id ? springDraft : null;
  if (!draft?.from || !draft.fromAt || !draft.to || !draft.toAt) return "Pick both seat points.";
  if (draft.from === draft.to) return `Both seats are on ${loopNames(draft.from)}: a spring stands between two parts.`;
  return null;
}
/** Palette command `pose-seat-spring`: opens the Joint tool on the Seat a spring section. */
export function runPoseSeatSpring(): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  const reason = springSeatCommandReason(state.plate.selectedId);
  if (reason) { message = reason; renderPanel(); return; }
  if (tool !== "joint") setTool("joint");
  const id = state.plate.selectedId!;
  const draft = springDraftFor(id);
  if (!draft.from) springDraft = { ...draft, end: "from" };
  else if (!draft.to) springDraft = { ...draft, end: "to" };
  message = springDraft?.end === "from" ? "Click the first seat on a part." : springDraft?.end === "to" ? "Click the second seat on another part." : "";
  renderPanel();
}
/** What the last Couple gears said: pairs not coupled and why, for the assembly it ran on. */
let gearNotes: { assembly: string; lines: string[]; made?: string[] } | null = null;
let reachStart: { assembly: Assembly; object: string; at: Vec3; poses: Map<string, Affine>; centres: Map<string, Vec3>; shift: Affine; held?: { assembly: Assembly; poses: Map<string, Affine> }; last?: Assembly } | null = null;
let reachDistance: number | null = null;
let reachStopped: string | null = null;
/** Plants are view state on Reach: not saved, and not a history step. Leaving Reach drops them. */
let plants: Plant[] = [];
let plantArmed = false;
const collisions = createCollisionReview(syncPose, (parts) => view?.outlineParts(parts), setFit);
setFitReason(() => (animation ? "Stop the animation to check the assembled pose." : collisions.fitReason()));
const together = createTogetherCheck(() => { if (state.stage === "pose") renderPanel(); }, (parts) => view?.outlineParts(parts));
const buildRow = createBuildSteps({ together, redraw: () => { if (state.stage === "pose") renderPanel(); }, play: playBuild, stop: () => { stopAnimation(); message = ""; syncPose(); } });
let pickSerial = 0;
let animationFiles: PluginFileInfo[] = [];
let animationChoice = "";
const animationParameters = new Map<string, Record<string, string | number | boolean>>();
let animationParameterProject: unknown;
let animationParameterPlugins: unknown;
let animationRun = 0;
/**
 * The member each animation's member parameters name, per assembly (docs/plan-animation-plugins.md A5): keyed
 * `<plugin>\u0000<assembly id>`, so one animation keeps its own choice on each assembly it plays on.
 */
const animationMembers = new Map<string, Record<string, string>>();
/** The code the plugin library holds, by hash: an animation played from other code can be kept there. */
let libraryShas = new Set<string>();
export interface PoseAnimationState { result: AnimationResult; spec: PoseAnimation; camera?: unknown; original: Assembly; poses: Map<string, Affine | undefined>; parts: AnimationPart[]; clock: PosePlayback; assembly: string; plugin: { sha: string; text: string; name: string; source: string; api: string; params: Record<string, unknown> }; swatches?: Map<string, string>; /** One background for every frame: the script's, or the one picked in Save animation. Absent where keys set it: each frame then has its own. */ background?: string | undefined; used?: string[]; colourOnly?: string[]; motion?: true; spin?: { member: string; rpm: number; turnsWith: string[]; periods: ReadonlyMap<string, number> }; /** Build steps: what plays, and the frame a single step stops at. */ build?: Build & { until?: number } }
let animation: PoseAnimationState | null = null;
/** "Until contact" (docs/plan-contact-poses.md): the solve running, and what the last one said, for the part it ran on. */
let contactBusy = false;
let contactNote: { object: string; text: string } | null = null;
/** "From contact" (docs/plan-assist.md A5): the last offer, for the part the button ran on. The search sets `contactBusy`. */
let fromContactNote: { object: string; text: string } | null = null;
let fromContactRunning = false;
let contactWorker: Worker | null = null;
let contactJob = 0;
/**
 * The last answer that stopped short of curved faces by their chords, on two solids in the desktop app, so the kernel
 * can be asked for the exact one (docs/plan-contact-poses.md section 6): the assembly before the press and after it.
 */
let contactExact: { object: string; before: Assembly; after: string; answer: ContactAnswer } | null = null;
let animationRequest = 0;
/**
 * An animation being prepared: its script built and run, its frames made off the window's thread. One at a time: Play
 * does nothing while one is prepared, and Cancel (or Esc) stops it and leaves the panel as it was.
 */
let preparing: { ticket: number; controller: AbortController; stage: AnimationStage | { stage: "start" } } | null = null;
/**
 * Run (docs/plan-hinge-dynamics.md): what is typed, per assembly; the run going on (its worker, its progress); and what
 * the last run said, for the assembly it ran on.
 */
interface MotionDraft { assembly: string; drive: string; kind: "torque" | "weight"; amount: string; wheel: string; anchor: string; teeth: string; tip: string; root: string; lean: string; span: string; pendulum: string; friction: string; seconds: string }
let motionDraft: MotionDraft | null = null;
let motionRunning: { ticket: number; assembly: string; worker: Worker | null; stop: () => void; fraction: number; stage: string } | null = null;
let motionNote: { assembly: string; verdict?: string; lines: string[]; error?: boolean } | null = null;
let motionTicket = 0;
let progressRequest = 0;

let controls: ReturnType<typeof transport> | null = null;
function togglePlayback(): void {
  if (!animation) return;
  delete animation.build?.until;
  if (animation.clock.playing) {
    animation.clock.pause(performance.now());
    stopTicking();
    syncPose();
  } else {
    animation.clock.play(performance.now());
    animationDrawn = -1;
    animationTick();
  }
}
function seekPlayback(index: number): void {
  if (!animation) return;
  delete animation.build?.until;
  stopTicking();
  animationDrawn = animation.clock.seek(index);
  syncPose();
}
/** Plays one build step and stands still when its parts do. */
function playStep(index: number): void {
  const build = animation?.build, time = build?.show.times[index];
  if (!animation || !time) return;
  const at = (seconds: number) => Math.round(seconds * animation!.result.fps);
  stopTicking();
  animation.clock.seek(at(time.from));
  animation.clock.play(performance.now());
  build.until = at(time.to);
  animationDrawn = -1;
  animationTick();
}
function stopAnimation(): void {
  controls?.remove();
  controls = null;
  if (animationRequest) cancelAnimationFrame(animationRequest);
  animationRequest = 0;
  animation = null;
}
/**
 * A pause or a seek ends playback here: the tick already asked for would see it stopped and draw the panel again a
 * frame later, replacing the frame slider under a pointer that is dragging it (and a seek made in that frame went to a
 * slider no longer on the page). The caller draws what changed itself.
 */
function stopTicking(): void {
  if (animationRequest) cancelAnimationFrame(animationRequest);
  animationRequest = 0;
}
/** The frame the last tick drew, or -1 when the next tick must draw. */
let animationDrawn = -1;
let animationCycles = -1;
function animationTick(): void {
  if (!animation || state.stage !== "pose") { stopAnimation(); return; }
  let frame = animation.clock.frame(performance.now());
  const until = animation.build?.until;
  if (until !== undefined && frame >= until) {
    delete animation.build!.until;
    frame = animation.clock.seek(until);
  }
  const cycles = animation.clock.cycles;
  // The display refreshes more often than the animation steps: a tick inside the same frame has nothing to draw.
  if (frame !== animationDrawn || cycles !== animationCycles || !animation.clock.playing) {
    animationDrawn = frame;
    animationCycles = cycles;
    syncPose();
  }
  if (animation.clock.playing) animationRequest = requestAnimationFrame(animationTick);
  else { animationRequest = 0; renderPanel(); }
}
/** The project's animations and plugins the list was last filled from: a project that opens, or Tandem, brings others. */
let listedFrom: [unknown, unknown] = [undefined, undefined], listing = 0;
const animationsMoved = (): boolean => listedFrom[0] !== session.mcpModel?.animations || listedFrom[1] !== session.plugins;
async function refreshAnimations(): Promise<void> {
  const ticket = ++listing;
  listedFrom = [session.mcpModel?.animations, session.plugins];
  const { loadLibrary, pluginLibrary } = await import("../ui/plugins-panel.ts");
  await loadLibrary();
  if (ticket !== listing) return;
  if (animationParameterProject !== session.mcpModel || animationParameterPlugins !== session.plugins) {
    animationParameters.clear(); animationMembers.clear(); animationParameterProject = session.mcpModel; animationParameterPlugins = session.plugins;
  }
  libraryShas = new Set(pluginLibrary().bySha.keys());
  const files = [...pluginLibrary().plugins.values()].map((row) => row.file);
  for (const text of Object.values(session.plugins ?? {})) {
    const file = readPluginFile(text); if (file) files.push(file);
  }
  const saved = session.mcpModel?.animations;
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    for (const [name, value] of Object.entries(saved)) {
      const row = value as { source?: unknown; title?: unknown; api?: unknown; params?: unknown; assembly?: unknown } | null;
      if (!row || typeof row.source !== "string") continue;
      const existing = readPluginFile(row.source);
      const id = existing?.kind === "animation" ? existing.plugin : name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "animation";
      if (!animationParameters.has(id) && row.params && typeof row.params === "object" && !Array.isArray(row.params)) {
        const values = Object.entries(row.params).filter((entry): entry is [string, string | number | boolean] => ["string", "number", "boolean"].includes(typeof entry[1]));
        animationParameters.set(id, Object.fromEntries(values));
        // The names it was saved with are its members' on the assembly it played on, not on another.
        if (typeof row.assembly === "string") animationMembers.set(memberKey(id, row.assembly), Object.fromEntries(values.filter((entry): entry is [string, string] => typeof entry[1] === "string")));
      }
      if (existing?.kind === "animation") { files.push(existing); continue; }
      if (files.some((file) => file.kind === "animation" && file.plugin === id)) continue;
      const params: PluginParam[] = [];
      if (row.params && typeof row.params === "object" && !Array.isArray(row.params)) for (const [key, defaultValue] of Object.entries(row.params)) {
        if (typeof defaultValue === "boolean") params.push({ name: key, kind: "toggle", default: defaultValue });
        else if (typeof defaultValue === "number") params.push({ name: key, kind: "number", default: defaultValue });
        else if (typeof defaultValue === "string") params.push({ name: key, kind: "text", default: defaultValue });
      }
      const code = lfOnly(row.source).replace(/^\n+/, "");
      const sha256 = await bodySha256(code);
      const text = pluginFileText({ plugin: id, kind: "animation", title: typeof row.title === "string" && row.title ? row.title : name, version: 1, description: "Saved with this project.", author: "unknown", api: typeof row.api === "string" ? row.api : declaredApi(row.source) ?? "1.8", sha256, created: "", target: "object", params }, code);
      const file = readPluginFile(text); if (file) files.push(file);
    }
  }
  if (ticket !== listing) return;
  const unique = new Map<string, PluginFileInfo>();
  for (const file of files) if (file.kind === "animation") unique.set(file.plugin, file);
  animationFiles = [...unique.values()].sort((a, b) => a.title.localeCompare(b.title));
  if (!animationFiles.some((file) => file.plugin === animationChoice)) animationChoice = animationFiles[0]?.plugin ?? "";
  if (state.stage === "pose") renderPanel();
  else publishAnimationFacts();
}
/** Stop the animation being prepared: its build, its script and its frames' worker. `said` replaces the message. */
function cancelPreparation(said?: string): void {
  if (!preparing) return;
  preparing.controller.abort();
  preparing = null;
  animationRun++;
  if (said !== undefined) message = said;
  renderPanel();
}
/** The progress the panel shows, one stage at a time, in place: the panel is not rebuilt for a frame. */
function setPreparingStage(ticket: number, stage: AnimationStage): void {
  if (!preparing || preparing.ticket !== ticket) return;
  if (state.stage !== "pose") { cancelPreparation(""); return; }
  const before = preparing.stage.stage;
  preparing.stage = stage;
  if (before !== stage.stage) { renderPanel(); return; }
  if (!progressRequest) progressRequest = requestAnimationFrame(() => { progressRequest = 0; drawProgress(); });
}
async function playAnimation(): Promise<void> {
  if (preparing) return;
  const row = selected(), file = animationFiles.find((item) => item.plugin === animationChoice);
  if (!row || !file) { message = "Select an assembly and an animation."; renderPanel(); return; }
  const verdict = apiVerdict(file.api, [RECIPE_API]);
  if (!verdict.ok) { message = verdict.reason; renderPanel(); return; }
  // A member the animation needs that this assembly lacks: said before anything builds (docs/plan-animation-plugins.md A3).
  const missing = missingMember(rigNamesOf(row.assembly), file.memberParams, file.memberNames, file.params, animationValues(file, row.assembly));
  if (missing) { message = missing; renderPanel(); return; }
  if (animation && animation.assembly === row.assembly.id) {
    togglePlayback(); return;
  }
  // Another assembly's animation stops: the view shows the assembly as it stands while the new one is prepared.
  stopAnimation();
  const ticket = ++animationRun;
  const controller = new AbortController();
  preparing = { ticket, controller, stage: { stage: "start" } };
  message = ""; renderPanel();
  try {
    await prepareAnimation(ticket, controller.signal, row.assembly, file);
  } finally {
    if (preparing?.ticket === ticket) { preparing = null; renderPanel(); }
  }
}
async function prepareAnimation(ticket: number, signal: AbortSignal, live: Assembly, file: PluginFileInfo): Promise<void> {
  const current = () => ticket === animationRun && state.stage === "pose";
  const assemblySnapshot = structuredClone(live);
  const poses = new Map(live.members.map((member) => [member.object, poseOf(member.object)]));
  const objects = new Map(live.members.map((member) => [member.object, state.plate.objects.find((item) => item.id === member.object)]));
  const [{ recipeRuntime }, { runAppAnimation }, sha] = await Promise.all([import("../recipe/runtime.ts"), import("../recipe/animation-run.ts"), bodySha256(file.body)]);
  const recipes = await recipeRuntime();
  if (!current()) return;
  if (!recipes) { message = "Playing an animation needs the desktop app."; return; }
  const [{ needsFirstRun, approveFirstRun }, { pluginLibrary, loadLibrary }] = await Promise.all([import("../ui/plugin-import.ts"), import("../ui/plugins-panel.ts")]);
  if (needsFirstRun(file, sha, pluginLibrary())) {
    const approved = await approveFirstRun(file, sha, undefined, pluginLibrary());
    if (!current()) return;
    if (!approved) { message = "Animation cancelled."; return; }
    await loadLibrary();
  }
  // Copies made for this animation: their buffers are lent to the frames' worker and come back with the frames.
  const parts: AnimationPart[] = live.members.flatMap((member) => {
    const part = state.plate.objects.find((item) => item.id === member.object);
    if (!part) return [];
    const seat = meshSeat(part.bytes) ?? 0, positions = part.sourcePos.slice();
    if (seat) for (let i = 2; i < positions.length; i += 3) positions[i] += seat;
    const chordMm = contactChord(part);
    const spring = springOf(part.id);
    return [{ object: part.id, name: part.name, positions, ...(chordMm ? { chordMm } : {}), ...(spring ? { spring } : {}), ...(part.color ? { colour: part.color } : {}) }];
  });
  const params = animationValues(file, live);
  try {
    const result = await runAppAnimation(recipes, file.plugin, file.body, params, assemblySnapshot, (id) => poses.get(id), parts, { signal, transfer: true, ...(file.memberOptional ? { optional: file.memberOptional } : {}), onStage: (stage) => setPreparingStage(ticket, stage) });
    if (!current()) return;
    const { animationStale, endsWhereItStarts } = await import("../pose-anim.ts");
    const stale = staleSince(animationStale, assemblySnapshot, poses, objects);
    if (stale) { message = `${stale} while the animation was building. Play it again.`; return; }
    if (!result.ok) { message = result.reason; return; }
    preparing = null;
    animation = { result: result.result, spec: result.spec, camera: result.camera, original: assemblySnapshot, poses, parts, clock: new PosePlayback(result.result.frames.length, result.result.fps, endsWhereItStarts(result.result.frames)), assembly: live.id, plugin: { sha, text: file.text, name: file.plugin, source: file.body, api: file.api, params }, used: result.used, colourOnly: result.colourOnly, ...(result.spec.background && !result.result.frames.some((one) => one.background) ? { background: result.spec.background.toLowerCase() } : {}) };
    message = result.result.warnings[0]?.reason ?? "";
    animation.clock.play(performance.now()); animationDrawn = -1; animationTick(); renderPanel();
  } catch (error) {
    if (ticket === animationRun) message = error instanceof Error ? error.message : String(error);
  }
}


function memberKey(plugin: string, assembly: string): string {
  return `${plugin}\u0000${assembly}`;
}
/** The assembly's members as an animation names them (`animationRig`'s names, src/pose-anim.ts). */
function rigNamesOf(assembly: Assembly): { name: string }[] {
  const names = memberNamesOf(assembly.members, (id) => state.plate.objects.find((item) => item.id === id)?.name);
  return assembly.members.map((member) => ({ name: names.get(member.object)! }));
}
/**
 * The values an animation runs with on `assembly`: its defaults, then the values set in the panel, then, for a member
 * parameter, the member chosen on this assembly (another assembly's choice never carries over).
 */
function animationValues(file: PluginFileInfo, assembly: Assembly | null): Record<string, unknown> {
  const members = new Set(file.memberParams ?? []);
  const set = Object.entries(animationParameters.get(file.plugin) ?? {}).filter(([name]) => !members.has(name));
  const chosen = assembly ? animationMembers.get(memberKey(file.plugin, assembly.id)) ?? {} : {};
  const picked = Object.entries(chosen).filter(([name]) => members.has(name));
  return { ...Object.fromEntries(file.params.filter((param) => param.default !== null).map((param) => [param.name, param.default])), ...Object.fromEntries(set), ...Object.fromEntries(picked) };
}

/**
 * A member parameter's control: a select of the assembly's members. A pattern the value holds stays an option with how
 * many parts it matches; a value that matches none shows "Choose a member", and Play then says which to set.
 */
function memberSelect(name: string, label: string, value: string, rig: { name: string }[]): HTMLSelectElement {
  const input = make("select", { "data-pose-animation-member": name, "aria-label": label });
  const option = (text: string, optionValue: string) => { const item = make("option", { value: optionValue, textContent: text }); input.append(item); };
  const matched = value ? membersMatching(rig, value) : [];
  if (!matched.length) option("Choose a member", "");
  if (matched.length && !rig.some((row) => row.name === value)) option(`${value} (${matched.length} ${matched.length === 1 ? "part" : "parts"})`, value);
  for (const row of rig) option(row.name, row.name);
  input.value = matched.length ? value : "";
  return input;
}

function poseOf(id: string): Affine | undefined {
  const object = state.plate.objects.find((row) => row.id === id);
  return object ? modelPoseOf(object) : undefined;
}

/** What the animation was built from, against what stands now (`animationStale`, src/pose-anim.ts). */
function staleSince(animationStale: typeof import("../pose-anim.ts").animationStale, snapshot: Assembly, poses: ReadonlyMap<string, Affine | undefined>, objects: ReadonlyMap<string, (typeof state.plate.objects)[number] | undefined>): string | null {
  const parts = (of: (id: string) => (typeof state.plate.objects)[number] | undefined, pose: (id: string, part: (typeof state.plate.objects)[number]) => Affine | undefined) => new Map([...objects.keys()].map((id) => {
    const part = of(id);
    return [id, part ? { name: part.name, pose: pose(id, part), points: part.sourcePos } : undefined] as const;
  }));
  return animationStale(snapshot, liveAssemblies().find((row) => row.id === snapshot.id), parts((id) => objects.get(id), (id) => poses.get(id)), parts((id) => state.plate.objects.find((item) => item.id === id), (_id, part) => modelPoseOf(part)));
}
function selected(): { assembly: Assembly; member: Member } | null {
  const id = state.plate.selectedId;
  if (!id) return null;
  const assembly = assemblyOf(liveAssemblies(), id);
  const member = assembly?.members.find((row) => row.object === id);
  return assembly && member ? { assembly, member } : null;
}
function centre(id: string): Vec3 {
  const object = state.plate.objects.find((row) => row.id === id);
  if (!object || object.sourcePos.length < 3) return [0, 0, 0];
  const box = boundsOf(object.sourcePos);
  return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2 + (meshSeat(object.bytes) ?? 0)];
}

/**
 * Persist an assembly and its solved model poses; never touch the bed layout or slice state. Every Pose write goes
 * through the seated springs' gate (`springEdit`): a write that would close a spring below its stop is refused with
 * the spring's sentence (the move paths that can, clamp before they get here), and a spring that is no longer a spring
 * has its seats dropped with a line. False when refused.
 */
function writeAssembly(assembly: Assembly, poses?: Map<string, Affine>, springsChecked = false): boolean {
  let nextAssembly = assembly;
  // A move that came through the springs' stop already (a drag, Reach) is not solved and checked a second time.
  if (assembly.springs?.length && !springsChecked) {
    const gated = springEdit(liveAssemblies().find((row) => row.id === assembly.id), assembly, springCtx());
    if ("reason" in gated) { message = gated.reason; renderPanel(); return false; }
    nextAssembly = gated.assembly;
    const dropped = gated.lines.filter((line) => line.startsWith("Dropped spring seats") && !message.includes(line));
    if (dropped.length) message = [message, ...dropped].filter(Boolean).join(" ");
  }
  // The springs' members moved with their solve: their poses come from it, not from the caller's map.
  const given = poses;
  if (given && nextAssembly.springs?.length) poses = new Map([...given, ...solveAssembly(nextAssembly, (id) => given.get(id) ?? poseOf(id)).poses]);
  session.assemblies = session.assemblies.some((row) => row.id === nextAssembly.id) ? session.assemblies.map((row) => row.id === nextAssembly.id ? nextAssembly : row) : [...session.assemblies, nextAssembly];
  const solved = poses ?? solveAssembly(nextAssembly, poseOf).poses;
  state.plate = { ...state.plate, objects: state.plate.objects.map((part) => {
    const pose = solved.get(part.id);
    if (!pose || samePose(modelPoseOf(part), pose)) return part;
    const next = { ...part };
    if (isIdentity(pose)) delete next.modelPose;
    else next.modelPose = pose;
    return next;
  }) };
  markProjectDirty();
  if (dragging) syncPose();
  else refreshPoseConsumers();
  return true;
}
function refreshPoseConsumers(): void {
  syncAssemblyView();
  refreshObjectList();
  fx.refreshModelContext?.();
}
function editAssembly(assembly: Assembly): boolean {
  noteEdit();
  if (!writeAssembly(assembly)) { cancelEdit(); return false; }
  flushEdit();
  return true;
}
/** Two parts meant to be tight, or not any more (docs/plan-build-wins.md, W4): one Undo step. Nothing moves. */
function setFit(a: string, b: string, kind: FitKind | null): void {
  const assembly = liveAssemblies().find((row) => row.members.some((member) => member.object === a) && row.members.some((member) => member.object === b));
  if (!assembly) return;
  const next = withFit(assembly, a, b, kind);
  if (next === assembly) return;
  message = kind ? fitSentence(loopNames(a), loopNames(b), kind) : `The checks look at ${loopNames(a)} and ${loopNames(b)} again.`;
  editAssembly(next);
}
/** Palette command `pose-fit`: the collisions' card, at the pair picked in it. */
export const pickFit = (): void => collisions.pickFit();
/** Each fit of the selected part, with its Remove; nothing when it has none: a pair is marked in the collisions' list. */
function fitSection(panel: HTMLElement, assembly: Assembly, id: string): void {
  const rows = fitsOfPart(assembly, id);
  if (!rows.length) return;
  const box = make("div", { "data-pose-fits": "" });
  panel.append(box);
  addText(box, "h3", FIT_LABEL);
  for (const { fit, other } of rows) {
    const line = make("div", { className: "pose-coupling" });
    addText(line, "p", `${FIT_TITLES[fit.kind]} with ${loopNames(other)}`);
    const remove = button(line, "Remove", "remove-fit");
    remove.dataset.fitWith = other;
    remove.setAttribute("aria-label", `Remove: ${FIT_TITLES[fit.kind]} with ${loopNames(other)}`);
    box.append(line);
  }
}
function replaceMember(assembly: Assembly, member: Member): void {
  const next = withMember(assembly, member);
  if ("reason" in next) { message = next.reason; renderPanel(); return; }
  editAssembly(next);
}
/** The parts that sit on this one, straight or through others: they go where it goes. */
function ridesWith(id: string): Set<string> {
  const members = assemblyOf(liveAssemblies(), id)?.members ?? [], rides = new Set<string>();
  for (let grew = true; grew;) { grew = false; for (const { object, parent } of members) if (parent !== null && !rides.has(object) && (parent === id || rides.has(parent))) { rides.add(object); grew = true; } }
  return rides;
}
function poseMove(event: MoveEvent): void {
  if (tool !== "move") return;
  if (event.phase === "start" || event.phase === "change") dragging = true;
  onPoseMove(event);
  // A seated spring that stopped or refused this move says so on the status line.
  const line = takeSpringLine();
  if (line !== null) { message = line; if (!dragging) renderPanel(); }
  if (event.phase === "end" || event.phase === "cancel") {
    dragging = false;
    syncPose();
  }
}
/** The line a typed or aligned Move left (a spring that stopped or refused it), on the status line. */
function noteMoveSpringLine(): void {
  const line = takeSpringLine();
  if (line !== null) { message = line; renderPanel(); }
}
function setTool(next: Tool): void {
  stopAnimation();
  view?.cancelReach();
  if (next !== "move") view?.cancelMove();
  pickSerial++;
  if (next !== "reach") { plants = []; plantArmed = false; }
  tool = next;
  view?.setReach(next === "reach");
  view?.setMove(next === "move");
  chainSelected = false;
  linkParent = null;
  if (loopDraft?.arm) loopDraft = { ...loopDraft, arm: null };
  // Esc (Select) and any other tool leave a half-picked seat as it was, but stop waiting for its next click.
  if (springDraft?.end) springDraft = { ...springDraft, end: null };
  if (bearingDraft?.picking) bearingDraft = { ...bearingDraft, picking: false };
  message = next === "link" ? "Choose the parent, then its child." : next === "reach" ? (plantArmed ? "Click a point to plant." : "Drag a point on a jointed part.") : next === "joint" ? "Select a linked part, then click its cylindrical face. Shift-click a mesh to snap its pivot." : "";
  const nudge = document.querySelector<HTMLElement>("#gizmoNudge");
  if (nudge && state.stage === "pose") nudge.hidden = next !== "move" || !state.plate.selectedId;
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-pose-tool]")) button.setAttribute("aria-pressed", String(button.dataset.poseTool === tool));
  syncPose();
}
async function pickJoint(id: string, hit: PoseHit): Promise<void> {
  const row = selected();
  const object = state.plate.objects.find((part) => part.id === id);
  if (!row || !row.member.parent || !object || !sceneShift) { message = "Select a linked child to place its joint."; renderPanel(); return; }
  const serial = ++pickSerial;
  const memberBefore = JSON.stringify(row.member);
  const inverse = inversePose(modelPoseOf(object));
  const sceneInverse = inversePose(sceneShift);
  const localPoint = (point: readonly number[]) => applyPose(inverse, applyPose(sceneInverse, point));
  message = "Reading the selected face…"; renderPanel();
  try {
    const solid = object.modelTree || object.brep || /\.(step|stp)$/i.test(object.fileName) ? await (await loadModel()).poseSolid(object) : null;
    if (serial !== pickSerial || state.stage !== "pose" || tool !== "joint" || state.plate.selectedId !== id || state.plate.objects.find((part) => part.id === id) !== object || JSON.stringify(selected()?.member) !== memberBefore) return;
    let pivot: Vec3 | undefined;
    let axis: Vec3 | undefined;
    if (typeof solid === "string") { message = solid; renderPanel(); return; }
    if (solid) {
      const origin = localPoint(hit.ray.origin);
      const direction = turnDir(inverse, turnDir(sceneInverse, hit.ray.direction));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
      const material = new THREE.MeshBasicMaterial();
      const mesh = new THREE.Mesh(geometry, material);
      const ray = new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction));
      const faceIndex = ray.intersectObject(mesh, false)[0]?.faceIndex;
      geometry.dispose(); material.dispose();
      const pickedFace = faceIndex == null ? undefined : solid.triangles[faceIndex];
      const canvas = document.querySelector<HTMLCanvasElement>("#pose");
      if (canvas) canvas.dataset.jointFace = pickedFace === undefined ? "" : String(pickedFace);
      const picked = pickedFace === undefined ? null : cylinderJoint(solid, pickedFace);
      if (!picked) { message = "Click a cylindrical face to place the joint."; renderPanel(); return; }
      ({ pivot, axis } = picked);
    } else {
      if (!hit.shift) { message = "For a mesh, Shift-click a vertex, edge midpoint or box centre; type the axis."; renderPanel(); return; }
      const vertices = hit.triangle.map(localPoint);
      const candidates = [...vertices, ...vertices.map((v, i) => v.map((n, k) => (n + vertices[(i + 1) % vertices.length]![k]!) / 2) as Vec3), centre(id)];
      const at = localPoint(hit.point);
      candidates.sort((a, b) => Math.hypot(...a.map((v, i) => v - at[i]!)) - Math.hypot(...b.map((v, i) => v - at[i]!)));
      pivot = candidates[0];
    }
    if (!pivot) return;
    const current = selected();
    if (!current || current.member.object !== id) return;
    const old = current.member.joint;
    const joint: Joint = old?.kind === "ball" ? { ...old, pivot } : old?.kind === "slide" ? { ...old, pivot, axis: axis ?? old.axis } : { ...(old?.kind === "hinge" ? old : { kind: "hinge" as const, angle: 0 }), pivot, axis: axis ?? (old?.kind === "hinge" ? old.axis : [0, 0, 1]) };
    message = solid ? "Joint placed on the cylindrical face." : "Pivot snapped. Type the joint axis.";
    replaceMember(current.assembly, { ...current.member, joint });
  } catch (error) {
    if (serial === pickSerial) { message = `Could not read the selected face: ${error instanceof Error ? error.message : String(error)}`; renderPanel(); }
  }
}
/** The next click, while Close a loop is armed, records a point instead of placing a hinge or changing the selection. */
async function pickLoopPoint(id: string, hit: PoseHit): Promise<void> {
  const selectedId = state.plate.selectedId;
  const draft = loopDraft;
  if (!draft?.arm || !selectedId || draft.forId !== selectedId || !sceneShift) return;
  const arm = draft.arm;
  if (arm === "a" && id !== selectedId) { message = "Click the selected part."; renderPanel(); return; }
  if (arm === "b" && id === selectedId) { message = "Click the other part."; renderPanel(); return; }
  const object = state.plate.objects.find((part) => part.id === id);
  if (!object) return;
  const serial = ++pickSerial;
  const inverse = inversePose(modelPoseOf(object));
  const sceneInverse = inversePose(sceneShift);
  const localPoint = (point: readonly number[]): Vec3 => applyPose(inverse, applyPose(sceneInverse, point));
  message = "Reading the point…";
  renderPanel();
  try {
    const solid = object.modelTree || object.brep || /\.(step|stp)$/i.test(object.fileName) ? await (await loadModel()).poseSolid(object) : null;
    if (serial !== pickSerial || state.stage !== "pose" || tool !== "joint" || loopDraft?.forId !== selectedId || loopDraft.arm !== arm) return;
    let at: Vec3 | undefined;
    let axis: Vec3 | undefined;
    if (typeof solid === "string") { message = solid; renderPanel(); return; }
    if (solid) {
      const origin = localPoint(hit.ray.origin);
      const direction = turnDir(inverse, turnDir(sceneInverse, hit.ray.direction));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
      const material = new THREE.MeshBasicMaterial();
      const mesh = new THREE.Mesh(geometry, material);
      const ray = new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction));
      const hitOnSolid = ray.intersectObject(mesh, false)[0];
      const faceIndex = hitOnSolid?.faceIndex;
      geometry.dispose(); material.dispose();
      const pickedFace = faceIndex == null ? undefined : solid.triangles[faceIndex];
      const canvas = document.querySelector<HTMLCanvasElement>("#pose");
      if (canvas) canvas.dataset.jointFace = pickedFace === undefined ? "" : String(pickedFace);
      const hitAt: Vec3 | null = hitOnSolid ? [hitOnSolid.point.x, hitOnSolid.point.y, hitOnSolid.point.z] : null;
      const picked = pickedFace === undefined || !hitAt ? null : pickLoopFace(solid, pickedFace, hitAt);
      if (!picked) {
        if (canvas) delete canvas.dataset.loopStatus;
        message = "Click a cylindrical face, or a mesh.";
        renderPanel();
        return;
      }
      at = picked.at;
      axis = picked.axis;
      const label = loopPickStatus(picked.kind, picked.diameterMm, loopNames(id));
      if (canvas) canvas.dataset.loopStatus = label;
      message = label;
    } else if (hit.shift) {
      const vertices = hit.triangle.map(localPoint);
      const candidates = [...vertices, ...vertices.map((v, i) => v.map((n, k) => (n + vertices[(i + 1) % vertices.length]![k]!) / 2) as Vec3), centre(id)];
      const here = localPoint(hit.point);
      candidates.sort((a, b) => Math.hypot(...a.map((v, i) => v - here[i]!)) - Math.hypot(...b.map((v, i) => v - here[i]!)));
      at = candidates[0];
    } else at = localPoint(hit.point);
    if (!at || !loopDraft || loopDraft.forId !== selectedId) return;
    if (arm === "a") loopDraft = { ...loopDraft, at, axisA: axis ?? null, arm: null };
    else loopDraft = { ...loopDraft, other: id, toAt: at, axisB: axis ?? (loopDraft.other === id ? loopDraft.axisB : null), arm: null };
    const marked = document.querySelector<HTMLCanvasElement>("#pose");
    if (marked) marked.dataset.loopPoint = `${arm}:${id}`;
    if (!axis) {
      if (marked) delete marked.dataset.loopStatus;
      message = arm === "a" ? "Point on this part." : `Point on ${loopNames(id)}.`;
    }
    renderPanel();
  } catch (error) {
    if (serial === pickSerial) { message = `Could not read the point: ${error instanceof Error ? error.message : String(error)}`; renderPanel(); }
  }
}
async function pickSpringSeatPoint(id: string, hit: PoseHit): Promise<void> {
  const selectedId = state.plate.selectedId;
  if (!sceneShift || !selectedId || !springDraft || springDraft.forId !== selectedId || !springDraft.end) return;
  const end = springDraft.end;
  if (id === selectedId) { message = `A seat is on another part, not on ${loopNames(selectedId)}.`; renderPanel(); return; }
  const other = end === "from" ? springDraft.to : springDraft.from;
  if (other && other === id) { message = `Both seats are on ${loopNames(id)}: a spring stands between two parts.`; renderPanel(); return; }
  const object = state.plate.objects.find((part) => part.id === id);
  if (!object) return;
  const serial = ++pickSerial;
  const inverse = inversePose(modelPoseOf(object));
  const sceneInverse = inversePose(sceneShift);
  const localPoint = (point: readonly number[]): Vec3 => applyPose(inverse, applyPose(sceneInverse, point));
  const triLocal = hit.triangle.map(localPoint);
  let triNormal: Vec3 | null = null;
  if (triLocal.length === 3) {
    const u: Vec3 = [triLocal[1]![0] - triLocal[0]![0], triLocal[1]![1] - triLocal[0]![1], triLocal[1]![2] - triLocal[0]![2]];
    const v: Vec3 = [triLocal[2]![0] - triLocal[0]![0], triLocal[2]![1] - triLocal[0]![1], triLocal[2]![2] - triLocal[0]![2]];
    const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n);
    if (len > 1e-12) triNormal = [n[0] / len, n[1] / len, n[2] / len];
  }
  message = "Reading the seat point…";
  renderPanel();
  try {
    const solid = object.modelTree || object.brep || /\.(step|stp)$/i.test(object.fileName) ? await (await loadModel()).poseSolid(object) : null;
    if (serial !== pickSerial || state.stage !== "pose" || tool !== "joint" || springDraft?.forId !== selectedId || springDraft.end !== end) return;
    let at: Vec3 | undefined;
    let normal: Vec3 | null = triNormal;
    if (typeof solid === "string") { message = solid; renderPanel(); return; }
    if (solid) {
      const origin = localPoint(hit.ray.origin);
      const direction = turnDir(inverse, turnDir(sceneInverse, hit.ray.direction));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(solid.positions, 3));
      const material = new THREE.MeshBasicMaterial();
      const mesh = new THREE.Mesh(geometry, material);
      const ray = new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction));
      const hitOnSolid = ray.intersectObject(mesh, false)[0];
      const faceIndex = hitOnSolid?.faceIndex;
      geometry.dispose(); material.dispose();
      const pickedFace = faceIndex == null ? undefined : solid.triangles[faceIndex];
      const hitAt: Vec3 | null = hitOnSolid ? [hitOnSolid.point.x, hitOnSolid.point.y, hitOnSolid.point.z] : null;
      // The seat snaps as Close a loop snaps (a hole, a circular edge, a cylinder's axis) and lies on the face clicked.
      const picked = pickedFace === undefined || !hitAt ? null : pickSeatFace(solid, pickedFace, hitAt);
      if (picked) {
        at = picked.at;
        normal = picked.normal;
      } else {
        at = hitAt ?? localPoint(hit.point);
      }
    } else if (hit.shift) {
      const vertices = triLocal;
      const candidates = [...vertices, ...vertices.map((v, i) => v.map((n, k) => (n + vertices[(i + 1) % vertices.length]![k]!) / 2) as Vec3), centre(id)];
      const here = localPoint(hit.point);
      candidates.sort((a, b) => Math.hypot(...a.map((v, i) => v - here[i]!)) - Math.hypot(...b.map((v, i) => v - here[i]!)));
      at = candidates[0];
    } else {
      at = localPoint(hit.point);
    }
    if (!at || !springDraft || springDraft.forId !== selectedId) return;
    if (end === "from") springDraft = { ...springDraft, from: id, fromAt: at, fromNormal: normal, end: springDraft.to ? null : "to" };
    else springDraft = { ...springDraft, to: id, toAt: at, toNormal: normal, end: null };
    const marked = document.querySelector<HTMLCanvasElement>("#pose");
    if (marked) marked.dataset.springSeatPoint = `${end}:${id}`;
    message = end === "from"
      ? (springDraft.end === "to" ? `From seat on ${loopNames(id)}. Now click the second seat on another part.` : `From seat on ${loopNames(id)}.`)
      : `To seat on ${loopNames(id)}.`;
    // Redraw, not only the panel: the picked point is marked in the view.
    syncPose();
  } catch (error) {
    if (serial === pickSerial) { message = `Could not read the seat point: ${error instanceof Error ? error.message : String(error)}`; renderPanel(); }
  }
}
/** Find's Enter: the part is selected and nothing more, whatever tool is on. */
function selectFound(id: string): void {
  stopAnimation();
  pickSerial++;
  chainSelected = false;
  fx.selectPlateObject(id);
}
function pick(id: string | null, hit?: PoseHit): void {
  if (!id) return;
  stopAnimation();
  if (hit) showSelectedPart();
  if (tool === "joint" && hit && springDraft?.end && springDraft.forId === state.plate.selectedId) { void pickSpringSeatPoint(id, hit); return; }
  if (tool === "joint" && bearingDraft?.picking && bearingDraft.forId === state.plate.selectedId) {
    if (id === state.plate.selectedId) { message = "Pick the shaft or gear on the bearing's bore, not the bearing itself."; renderPanel(); return; }
    bearingDraft = { ...bearingDraft, inner: id, picking: false };
    message = `Inner member: ${loopNames(id)}.`;
    renderPanel();
    return;
  }
  if (tool === "joint" && hit && loopDraft?.arm && loopDraft.forId === state.plate.selectedId) { void pickLoopPoint(id, hit); return; }
  if (tool === "link") {
    if (!linkParent) { linkParent = id; message = "Now choose the child."; fx.selectPlateObject(id); syncPose(); return; }
    const parent = linkParent;
    linkParent = null;
    // A seated spring is not linked as a child, nor given one: both are refused, seats kept (docs/plan-spring.md §3).
    const springRule = springLink(liveAssemblies(), id, parent, springCtx());
    if ("refuse" in springRule) { message = springRule.refuse; renderPanel(); return; }
    message = "Linked. Both parts kept their positions.";
    const refused = linkAssemblyParts(id, parent);
    if (refused) { message = refused; renderPanel(); return; }
    syncPose();
    return;
  }
  if (id !== state.plate.selectedId) { pickSerial++; chainSelected = false; fx.selectPlateObject(id); }
  else if (tool === "joint" && hit) { void pickJoint(id, hit); }
  else if (tool === "select") { chainSelected = !chainSelected; syncPose(); }
}
function turn(event: TurnEvent): void {
  // Esc during a drag: the joint goes back to where the drag began, and no undo step is left.
  if (event.phase === "cancel") { if (dragging) cancelEdit(); dragging = false; dragStart = null; dragAssembly = null; turnStopped = false; message = ""; refreshPoseConsumers(); return; }
  if (event.phase === "start") { const row = selected(); if (!row?.member.joint) return; turnStopped = false; holdEdit(); dragging = true; dragStart = structuredClone(row.member); dragAssembly = structuredClone(row.assembly); return; }
  if (event.phase === "end") { if (dragging) flushEdit(); dragging = false; dragStart = null; dragAssembly = null; turnStopped = false; refreshPoseConsumers(); return; }
  // Only Turn's handles turn a joint: a drag the tool outlived does nothing more.
  if (tool !== "turn") return;
  const row = selected();
  if (!row?.member.joint || !dragStart?.joint || dragStart.object !== row.member.object) return;
  const joint = dragStart.joint;
  const axis: Vec3 = event.axis === 0 ? [1, 0, 0] : event.axis === 1 ? [0, 1, 0] : [0, 0, 1];
  // A slide's delta is millimetres along its axis. trainTurn clamps it and turns a pinion a rack drives.
  if ((joint.kind === "hinge" || joint.kind === "slide") && dragAssembly) {
    // A coupled hinge turns its gear train with it (docs/plan-gear-coupling.md); a locked one says why and stays.
    // With a seated spring, each event turns on from where the last one was let go (the stop scan then looks only at
    // this event's step); without one, from the drag's start, as before.
    const live = dragAssembly.springs?.length ? row.assembly : dragAssembly;
    const done = live === dragAssembly ? 0 : jointAt(row.member.joint) - jointAt(dragStart.joint);
    const train = turnWithSprings(live, dragStart.object, event.delta - done);
    if ("reason" in train) { message = train.reason; renderPanel(); return; }
    message = train.note;
    writeAssembly(train.assembly, undefined, true); return;
  }
  const turned = joint.kind === "hinge" ? turnHinge(dragStart, event.delta) : turnBall(dragStart, axis, event.delta, centre(row.member.object));
  if ("reason" in turned) { message = turned.reason; renderPanel(); return; }
  // A ball held at its cone: the same turn without the cone would have gone further.
  if (joint.kind === "ball" && joint.cone !== undefined) {
    const { cone: _cone, ...open } = joint;
    const free = turnBall({ ...dragStart, joint: open }, axis, event.delta, centre(row.member.object));
    turnStopped = !("reason" in free) && [...free.offset, ...free.turn].some((value, i) => Math.abs(value - [...turned.offset, ...turned.turn][i]!) > 1e-6);
  } else turnStopped = false;
  const next = withMember(row.assembly, turned);
  if ("reason" in next) { message = next.reason; return; }
  if (dragAssembly?.springs?.length) {
    // A ball drag is stopped by a seated spring as a turn is: the drag's angle is bisected back to the last one every
    // spring allows (docs/plan-spring.md §3).
    const start = dragAssembly, from = dragStart, at = centre(row.member.object);
    const gated = springMove(start, (t) => {
      const part = joint.kind === "hinge" ? turnHinge(from, event.delta * t) : turnBall(from, axis, event.delta * t, at);
      if ("reason" in part) return null;
      const there = withMember(start, part);
      return "reason" in there ? null : there;
    }, row.member.object, springCtx());
    if ("reason" in gated) { message = gated.reason; renderPanel(); return; }
    message = [gated.stopped, ...gated.lines].filter(Boolean).join(" ");
    if (gated.stopped) turnStopped = true;
    writeAssembly(gated.assembly, undefined, true);
    return;
  }
  writeAssembly(next);
}

/** Reach's distance sentence, then the planted solve's stopped sentence when this drag had to pull back. */
function reachStatus(distance: number | null, stopped: string | null): string {
  const far = distance !== null && distance > 0.05 ? `The grabbed point is ${distance.toFixed(2)} mm from the target.` : "";
  if (!stopped) return far;
  return far ? `${far} ${stopped}` : stopped;
}
/** Why the Plant control cannot run. Null when the next click may plant. */
function plantControlReason(): string | null {
  const id = state.plate.selectedId;
  if (!id) return null;
  const assemblies = liveAssemblies();
  const assembly = assemblyOf(assemblies, id);
  if (!assembly || !poseChain([assembly], id).size) return "This part has no jointed chain to reach with.";
  if (plants.length) {
    const home = assemblyOf(assemblies, plants[0]!.member);
    if (!home || home.id !== assembly.id) return "A plant is in the same assembly as the drag.";
  }
  return null;
}
/** Push or Place, from the palette: opens Move with that chosen. */
export function runPoseMoveBy(by: MoveBy): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  setMoveBy(by);
  if (tool === "move") syncPose();
  else setTool("move");
}
/** The palette's Plant, and the Reach panel's button. Opens Reach, then arms the next click. */
export function runPosePlant(): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  const entering = tool !== "reach";
  if (entering) setTool("reach");
  const reason = plantControlReason();
  if (reason) { plantArmed = false; message = reason; renderPanel(); return; }
  plantArmed = entering ? true : !plantArmed;
  message = plantArmed ? "Click a point to plant." : "Drag a point on a jointed part.";
  renderPanel();
}
function placePlant(event: { object: string; point: Vec3 }): void {
  plantArmed = false;
  if (!sceneShift) { message = "This part has no jointed chain to reach with."; syncPose(); return; }
  const assemblies = liveAssemblies();
  const assembly = assemblyOf(assemblies, event.object);
  if (!assembly || !poseChain([assembly], event.object).size) { message = "This part has no jointed chain to reach with."; syncPose(); return; }
  if (plants.length) {
    const home = assemblyOf(assemblies, plants[0]!.member);
    if (!home || home.id !== assembly.id) { message = "A plant is in the same assembly as the drag."; syncPose(); return; }
  }
  const objectPose = poseOf(event.object);
  if (!objectPose) { message = "This part has no jointed chain to reach with."; syncPose(); return; }
  const inModel = applyPose(inversePose(sceneShift), event.point);
  plants = [...plants, { member: event.object, at: applyPose(inversePose(objectPose), inModel), world: inModel }];
  message = "Planted. Drag another point.";
  syncPose();
}
function removePlant(index: number): void {
  if (tool !== "reach" || index < 0 || index >= plants.length) return;
  plants = plants.filter((_, at) => at !== index);
  message = "Plant removed.";
  syncPose();
}
function noteReach(target: Vec3, result: { anchor: string; point: Vec3; distance: number }): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#pose");
  if (!canvas) return;
  canvas.dataset.reachAnchor = result.anchor;
  canvas.dataset.reachTarget = JSON.stringify(target);
  canvas.dataset.reachPoint = JSON.stringify(result.point);
  canvas.dataset.reachDistance = String(result.distance);
}
/**
 * A Reach with no plant solves from the pointer-down pose, as it always has, and is one undo step.
 * With plants, each move starts from the last pose of this gesture that held them.
 */
function reach(event: ReachEvent): boolean | void {
  if (event.phase === "start") {
    if (plantArmed) { placePlant(event); return false; }
    // A seated spring follows its seats: it is never grabbed and dragged itself (docs/plan-spring.md §3).
    const seatHome = assemblyOf(liveAssemblies(), event.object);
    const seat = seatHome?.springs?.find((row) => row.spring === event.object);
    if (seatHome && seat) { message = springKeySentence(seatHome, seat, loopNames, poseOf, "move"); renderPanel(); return false; }
    if (plants.length === 0) {
      if (!sceneShift) return false;
      if (event.object !== state.plate.selectedId) fx.selectPlateObject(event.object);
      const row = selected();
      if (!row || !poseChain([row.assembly], event.object).size) {
        message = "This part has no jointed chain to reach with."; renderPanel(); return false;
      }
      const objectPose = poseOf(event.object);
      if (!objectPose) return false;
      const inModel = applyPose(inversePose(sceneShift), event.point);
      const poses = new Map(state.plate.objects.map((part) => [part.id, structuredClone(modelPoseOf(part))]));
      const centres = new Map<string, Vec3>();
      for (const { object: id, joint } of row.assembly.members) if (joint?.kind === "ball" && joint.cone !== undefined) centres.set(id, centre(id));
      reachStart = { assembly: structuredClone(row.assembly), object: event.object, at: applyPose(inversePose(objectPose), inModel), poses, centres, shift: structuredClone(sceneShift) };
      const canvas = document.querySelector<HTMLCanvasElement>("#pose");
      if (canvas) { canvas.dataset.reachObject = event.object; canvas.dataset.reachLocal = JSON.stringify(reachStart.at); }
      reachDistance = null;
      reachStopped = null;
      holdEdit(); dragging = true;
      return true;
    }
    if (!sceneShift) return false;
    if (event.object !== state.plate.selectedId) fx.selectPlateObject(event.object);
    const assemblies = liveAssemblies();
    const assembly = assemblyOf(assemblies, event.object);
    const home = assemblyOf(assemblies, plants[0]!.member);
    if (!assembly || !home || assembly.id !== home.id) { message = "A plant is in the same assembly as the drag."; renderPanel(); return false; }
    const objectPose = poseOf(event.object);
    if (!objectPose) return false;
    const inModel = applyPose(inversePose(sceneShift), event.point);
    const poses = new Map(state.plate.objects.map((part) => [part.id, structuredClone(modelPoseOf(part))]));
    const centres = new Map<string, Vec3>();
    const free = new Set<string>(poseChain([assembly], event.object));
    for (const plant of plants) for (const id of poseChain([assembly], plant.member)) free.add(id);
    for (const id of free) {
      const joint = assembly.members.find((member) => member.object === id)?.joint;
      if (joint?.kind === "ball" && joint.cone !== undefined) centres.set(id, centre(id));
    }
    reachStart = { assembly: structuredClone(assembly), object: event.object, at: applyPose(inversePose(objectPose), inModel), poses, centres, shift: structuredClone(sceneShift) };
    const canvas = document.querySelector<HTMLCanvasElement>("#pose");
    if (canvas) { canvas.dataset.reachObject = event.object; canvas.dataset.reachLocal = JSON.stringify(reachStart.at); }
    reachDistance = null;
    reachStopped = null;
    holdEdit(); dragging = true;
    return true;
  }
  if (event.phase === "cancel" || event.phase === "end") {
    const cancelled = event.phase === "cancel";
    const wasDragging = dragging;
    dragging = false; reachStart = null;
    if (wasDragging) { if (cancelled) cancelEdit(); else flushEdit(); }
    // A push goes as far as the joints let it: the hand is seldom where the part is, and that is no news.
    message = tool === "move" ? (cancelled ? "" : reachStopped ?? "") : cancelled ? "Reach cancelled." : reachStatus(reachDistance, reachStopped);
    refreshPoseConsumers();
    return;
  }
  if (!reachStart) return;
  const target = applyPose(inversePose(reachStart.shift), event.target);
  const begun = reachStart;
  // A seated spring stops a Reach as it stops a turn (docs/plan-spring.md §3), through the shared bisection: the target
  // is moved back along the line from where the grabbed point stood to the last one every spring allows, as
  // model_place {reach} does.
  const sprung = <R extends { assembly: Assembly; poses: Map<string, Affine> }>(startAssembly: Assembly, startPoses: ReadonlyMap<string, Affine>, solve: (to: Vec3) => R | { reason: string }): { result: R; stopped?: string; lines: string[] } | { reason: string } => {
    const whole = solve(target);
    if ("reason" in whole) return whole;
    if (!startAssembly.springs?.length) return { result: whole, lines: [] };
    const grabbed = startPoses.get(begun.object);
    const from = grabbed ? applyPose(grabbed, begun.at) : target;
    const toward = (t: number): Vec3 => [0, 1, 2].map((k) => from[k]! + (target[k]! - from[k]!) * t) as Vec3;
    const tried = new Map<number, R>();
    const ctx = { ...springCtx(), poseOf: (id: string) => startPoses.get(id) ?? poseOf(id) };
    const gated = springMove(startAssembly, (t) => {
      const one = t >= 1 ? whole : solve(toward(t));
      if ("reason" in one) return null;
      tried.set(t, one);
      return one.assembly;
    }, begun.object, ctx, true);
    if ("reason" in gated) return gated;
    const kept = gated.fraction === undefined || gated.fraction >= 1 ? whole : tried.get(gated.fraction) ?? solve(toward(gated.fraction));
    if ("reason" in kept) return kept;
    return { result: { ...kept, assembly: gated.assembly }, ...(gated.stopped ? { stopped: gated.stopped } : {}), lines: gated.lines };
  };
  if (plants.length === 0) {
    const answer = sprung(begun.assembly, begun.poses, (to) => solvePose(begun.assembly, (id) => begun.poses.get(id), begun.object, begun.at, to, (id) => begun.centres.get(id), undefined, loopNames, begun.last));
    if ("reason" in answer) { message = answer.reason; return; }
    const result = answer.result;
    begun.last = result.assembly;
    reachDistance = result.distance;
    reachStopped = [answer.stopped, ...answer.lines].filter(Boolean).join(" ") || null;
    noteReach(target, result);
    writeAssembly(result.assembly, result.poses, true);
    return;
  }
  const start = begun.held ?? begun;
  const answer = sprung(start.assembly, start.poses, (to) => {
    const one = solvePlanted(start.assembly, (id) => start.poses.get(id), begun.object, begun.at, to, plants, (id) => begun.centres.get(id), loopNames);
    if ("reason" in one) return one;
    const poses = new Map(start.poses);
    for (const [id, pose] of one.poses) poses.set(id, structuredClone(pose));
    return { ...one, poses };
  });
  if ("reason" in answer) { message = answer.reason; return; }
  const result = answer.result;
  const poses = result.poses;
  reachDistance = result.distance;
  reachStopped = [("stopped" in result && result.stopped) || null, answer.stopped, ...answer.lines].filter(Boolean).join(" ") || null;
  begun.held = { assembly: structuredClone(result.assembly), poses };
  noteReach(target, result);
  writeAssembly(result.assembly, poses, true);
}

function mount(): PoseView | null {
  if (view) return view;
  const canvas = document.querySelector<HTMLCanvasElement>("#pose");
  if (!canvas) return null;
  view = createPoseView(canvas);
  view.onPick(pick);
  view.onTurn(turn);
  view.onReach(reach);
  view.onPlantMark(removePlant);
  view.onMove((event) => poseMove(event));
  view.setMove(tool === "move");
  view.setPushed(pushes);
  // The tool rail and the view buttons are heard in wire.ts (pickPoseTool, pickPoseView): they are on screen before
  // this module has loaded.
  document.querySelector("#posePanel")?.addEventListener("click", panelClick);
  const panel = document.querySelector<HTMLElement>("#posePanel");
  if (panel) watchTyping(panel);
  panel?.addEventListener("change", (event) => {
    entered = event.target;
    try { panelChange(event); } finally { entered = null; }
  });
  document.querySelector("#posePanel")?.addEventListener("focusin", (event) => {
    const input = event.target;
    if (input instanceof HTMLSelectElement && input.id === "poseAlignTo" && input.value) highlightAlign(input.value);
  });
  window.addEventListener("keydown", (event) => {
    if (state.stage !== "pose") return;
    if (event.target instanceof Element && event.target.closest("dialog")) return;
    if (event.key === "Escape" && (collisions.close(true) || together.close(true))) {
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && preparing) cancelPreparation("Animation cancelled.");
    if (event.key === "Escape" && motionRunning) cancelMotion("Run cancelled: nothing changed.");
    else if (event.key === "Escape" && animation) { stopAnimation(); message = ""; syncPose(); }
    else if (event.key === "Escape") setTool("select");
    else if (event.code === "Space" && animation && !event.repeat && !event.defaultPrevented &&
      !controlInUse(event.target) && !fieldTakes(event.target, " ")) {
      event.preventDefault();
      togglePlayback();
    }
  });
  fx.syncPose = syncPose;
  fx.revealPose = revealInPose;
  return view;
}
/**
 * A press on a Pose tool of the rail, or its key. A press made while this module was still loading can be handed over
 * before the stage's own first showPose (the loads finish in no fixed order), so the scene is shown first.
 */
export function pickPoseTool(value: string): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  // A disabled Turn does not open; its tip says why. Turn already open stays, so a click on a jointed part finds it.
  if (value === "turn" && tool !== "turn" && turnCommandReason()) { paintTurnTool(); return; }
  if (value === "select" || value === "turn" || value === "joint" || value === "link" || value === "reach" || value === "move") setTool(value);
}
/** A press on one of Pose's view buttons (Top, Front, Iso), or its key. The same holds: the view needs its parts first. */
export function pickPoseView(preset: string): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  if (preset === "top" || preset === "front" || preset === "iso") view?.setCamera(preset as PoseCamera);
}
export function showPose(): void {
  collisions.close(); together.close();
  stopAnimation();
  cancelPreparation();
  const poseView = mount();
  if (!poseView) return;
  sceneShift = undefined;
  poseView.resize();
  syncPose();
  void refreshAnimations();
}
export function syncPose(): void {
  if (!view || state.stage !== "pose") return;
  // Turn's rail state follows the selection even while an animation holds the panel still.
  paintTurnTool();
  if (animationsMoved()) void refreshAnimations();
  const { bedX, bedY, bedZ } = state.profile;
  const assemblies = liveAssemblies();
  const springState = currentSpringOverrides(assemblies);
  // A hand move that a seated spring stopped or refused (the rail's nudge, the Move tool, Link) says so here, and so
  // does a spring whose mesh at its length did not build.
  const springLine = takeSpringLine();
  if (springLine !== null) message = springLine;
  for (const line of springState.failed) if (!message.includes(line)) message = [message, line].filter(Boolean).join(" ");
  const placed = assembledParts(bedX, bedY, sceneShift, springState.overrides);
  sceneShift ??= placed.shift;
  if (dragging || animation) { collisions.close(); together.close(); }
  else { collisions.sync(assemblies, springState.overrides); together.sync(assemblies, springState.overrides); }
  const row = selected();
  const object = row && state.plate.objects.find((part) => part.id === row.member.object);
  let gizmo: PoseGizmo | undefined;
  // A slide shows an arrow along its axis. A hinge shows its ring with its stops, a ball its three rings with its cone
  // (docs/plan-rotation-gizmo.md, section 6). The frame and the pivot are drawn, not written.
  if (tool === "turn" && (row?.member.parent || turnsOnPlate(row?.member)) && row?.member.joint && object && sceneShift) {
    const pose = modelPoseOf(object), joint = row.member.joint;
    const pivot = applyPose(sceneShift, applyPose(pose, joint.pivot));
    const axes: Vec3[] = joint.kind === "ball" ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => turnDir(pose, axis)) : [turnDir(pose, joint.axis)];
    const b = boundsOf(object.sourcePos);
    const radius = Math.max(8, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 0.55);
    const here = centre(object.id);
    if (joint.kind === "slide") gizmo = { key: object.id, kind: "slide", pivot, axes, radius };
    else if (joint.kind === "hinge") {
      const arm = hingeArm(joint.axis, joint.pivot, here);
      gizmo = {
        key: object.id, kind: "hinge", pivot, axes, radius, angle: joint.angle ?? 0,
        ...(arm ? { arm: turnDir(pose, arm) } : {}),
        ...(joint.min !== undefined ? { min: joint.min } : {}),
        ...(joint.max !== undefined ? { max: joint.max } : {}),
        ...(angleFlash?.object === object.id ? { flashFrom: angleFlash.from } : {}),
      };
    } else {
      const local: Vec3 = [here[0] - joint.pivot[0], here[1] - joint.pivot[1], here[2] - joint.pivot[2]];
      const rest = joint.cone !== undefined ? ballRestArm(row.member, local) : null;
      gizmo = { key: object.id, kind: "ball", pivot, axes, radius, ...(rest ? { cone: { rest: turnDir(pose, rest), arm: turnDir(pose, local), deg: joint.cone! } } : {}), ...(dragging && turnStopped ? { stopped: true } : {}) };
    }
  }
  // Move has the rings round its arrows, in the frame its switch sets. One that turns the part, or a right-drag, is hot.
  const grab = tool === "move" && sceneShift ? moveTurnHandle() : null;
  if (grab && sceneShift) {
    gizmo = { key: grab.object, kind: "grab", frame: grab.frame, pivot: applyPose(sceneShift, grab.centre), axes: grab.axes, radius: grab.radius, hot: "xyz".indexOf(grab.axis), turned: grab.turned, fields: grab.object === state.plate.selectedId };
  }
  const movedId = tool === "move" && !animation && sceneShift ? state.plate.selectedId : null, handles = movedId ? moveHandles(movedId) : null;
  if (handles?.turns && movedId && !grab) gizmo = { key: movedId, kind: "grab", frame: handles.frame, pivot: applyPose(sceneShift!, handles.centre), axes: handles.axes, radius: handles.radius, fields: true };
  const mover: PoseMover | undefined = handles && movedId ? { key: movedId, pivot: applyPose(sceneShift!, handles.centre), axes: handles.axes, turns: handles.turns, rides: ridesWith(movedId), nameOf: loopNames } : undefined;
  angleFlash = null;
  const chain = poseChain(assemblies, state.plate.selectedId);
  const marks: { pivot: Vec3; axis?: Vec3; plant?: number }[] = [];
  if (sceneShift) for (const id of chain) {
    const part = state.plate.objects.find((object) => object.id === id);
    const joint = assemblyOf(assemblies, id)?.members.find((member) => member.object === id)?.joint;
    if (!part || !joint) continue;
    const pose = modelPoseOf(part);
    marks.push({ pivot: applyPose(sceneShift, applyPose(pose, joint.pivot)), ...(joint.kind === "hinge" ? { axis: turnDir(pose, joint.axis) } : {}) });
  }
  if (tool === "reach" && sceneShift) plants.forEach((plant, index) => marks.push({ pivot: applyPose(sceneShift!, plant.world), plant: index }));
  // The selected spring's seat points: the ones picked for the draft, else where it is seated (docs/plan-spring.md §7).
  let seatMarks = 0;
  const springId = state.plate.selectedId;
  if (sceneShift && springId && springOf(springId)) {
    const draft = springDraft?.forId === springId ? springDraft : null;
    const seated = assemblies.map((row) => springSeatOf(row, springId)).find(Boolean);
    const ends: [string | null | undefined, Vec3 | null | undefined][] = draft ? [[draft.from, draft.fromAt], [draft.to, draft.toAt]] : seated ? [[seated.from.member, seated.from.at], [seated.to.member, seated.to.at]] : [];
    for (const [member, at] of ends) {
      const pose = member && at ? poseOf(member) : undefined;
      if (!pose || !at) continue;
      marks.push({ pivot: applyPose(sceneShift, applyPose(pose, at)) });
      seatMarks += 1;
    }
  }
  const frameIdx = animation ? animation.clock.frame(performance.now()) : -1;
  const frame = animation ? animation.result.frames[frameIdx] : undefined;
  if (animation && controls?.clock === animation.clock) controls.update(frameIdx);
  const poseCanvas = document.querySelector<HTMLCanvasElement>("#pose");
  if (poseCanvas) {
    let gap = 0;
    let any = false;
    for (const assembly of assemblies) {
      if (!assembly.closures?.length) continue;
      any = true;
      gap = Math.max(gap, closureGapMm(assembly, poseOf));
    }
    if (any) poseCanvas.dataset.loopGap = gap.toFixed(6);
    else delete poseCanvas.dataset.loopGap;
    if (tool === "reach" && plants.length) poseCanvas.dataset.plants = JSON.stringify(plants);
    else delete poseCanvas.dataset.plants;
    if (seatMarks) poseCanvas.dataset.springSeatMarks = String(seatMarks);
    else delete poseCanvas.dataset.springSeatMarks;
    if (frame) {
      if (frame.springs?.size) {
        poseCanvas.dataset.springLengths = JSON.stringify(Object.fromEntries([...frame.springs].map(([id, s]) => [id, Math.round(s.length * 100) / 100])));
      } else delete poseCanvas.dataset.springLengths;
    } else if (springState.solvedById.size) {
      poseCanvas.dataset.springLengths = JSON.stringify(Object.fromEntries([...springState.solvedById].map(([id, s]) => [id, Math.round(s.length * 100) / 100])));
    } else {
      delete poseCanvas.dataset.springLengths;
    }
  }
  view.setBed(bedX, bedY, bedZ);
  // Drawing only: a part with a solid and no normals yet asks for them once, when the app is idle.
  warmShadingLater();
  const keep = new Set<Float32Array>(springState.keep);
  const shown = frame && sceneShift ? placed.parts.filter((part) => !frame.hidden?.has(part.id)).map((part) => {
    const pose = frame.poses.get(part.id), object = state.plate.objects.find((item) => item.id === part.id);
    if (!pose || !object) return part;
    // A frame keeps only each spring's length; its mesh is made here, as it is drawn, through the byte-capped cache.
    const frameSpring = frame.springs?.get(part.id);
    const params = frameSpring ? springOf(part.id) : null;
    // Played with the cheaper mesh: a 100-coil spring's full mesh is 4 MB a length.
    const mesh = frameSpring && params ? springSolver.springMeshAt(part.id, frameSpring.length, true) : null;
    if (mesh) {
      keep.add(mesh);
      return { ...part, positions: mesh, seat: 0, matrix: thenPose(pose, sceneShift!) };
    }
    const seated = thenPose(seatLift(meshSeat(object.bytes) ?? 0), pose);
    return { ...part, matrix: thenPose(seated, sceneShift!) };
  }) : placed.parts;
  const glass = new Set(state.plate.objects.filter(seeThrough).map((item) => item.id));
  // A part with a material looks like it. One with the old glass switch alone keeps the look it had.
  const surfaces = new Map(state.plate.objects.flatMap((item) => { const { name, look } = lookOf(item); return name !== null && !(item.glass && item.look === undefined) ? [[item.id, look] as const] : []; }));
  // Each part's own colour (docs/plan-kicad-parts.md D4): drawn here, under an animation frame's colours.
  const partColors = new Map(state.plate.objects.filter((item) => item.color).map((item) => [item.id, item.color!] as const));
  const poseBearings: PoseBearingDraw[] = [];
  const debugBearings: Record<string, { id: string; seatId: string; bearing: string; inner: string; innerAngleDeg: number; cageAngleDeg: number; ballSpinDeg: number; elementCount: number; elementDiameter: number; rolling: string }> = {};
  if (frame && animation) {
    const frameBearings = animation.spin
      ? spinBearingAnglesAt(animation.result, frameIdx, animation.clock.cycles, bearingOf, animation.spin.periods)
      : frame.bearings;
    if (frameBearings?.size) {
      for (const seat of frame.assembly.bearings ?? []) {
        const fb = frameBearings.get(seat.bearing);
        const params = bearingOf(seat.bearing);
        if (!fb || !params) continue;
        poseBearings.push({ id: seat.bearing, seatId: fb.seatId, inner: seat.inner, params, innerAngleDeg: fb.innerAngleDeg, cageAngleDeg: fb.cageAngleDeg, ballSpinDeg: fb.ballSpinDeg });
        debugBearings[fb.seatId] = { id: fb.seatId, seatId: fb.seatId, bearing: seat.bearing, inner: seat.inner, innerAngleDeg: fb.innerAngleDeg, cageAngleDeg: fb.cageAngleDeg, ballSpinDeg: fb.ballSpinDeg, elementCount: params.elementCount, elementDiameter: params.elementDiameter, rolling: params.rolling };
      }
    } else {
      const solvedList = solveBearings(frame.assembly, (id) => frame.poses.get(id) ?? poseOf(id), bearingOf, loopNames, bearingUnwrap);
      for (const sb of solvedList) {
        poseBearings.push({ id: sb.bearing, seatId: sb.id, inner: sb.inner, params: sb.params, innerAngleDeg: sb.innerAngleDeg, cageAngleDeg: sb.cageAngleDeg, ballSpinDeg: sb.ballSpinDeg });
        debugBearings[sb.id] = { id: sb.id, seatId: sb.id, bearing: sb.bearing, inner: sb.inner, innerAngleDeg: sb.innerAngleDeg, cageAngleDeg: sb.cageAngleDeg, ballSpinDeg: sb.ballSpinDeg, elementCount: sb.params.elementCount, elementDiameter: sb.params.elementDiameter, rolling: sb.params.rolling };
      }
    }
  } else {
    for (const assembly of assemblies) {
      if (!assembly.bearings?.length) continue;
      for (const sb of solveBearings(assembly, poseOf, bearingOf, loopNames, bearingUnwrap)) {
        poseBearings.push({ id: sb.bearing, seatId: sb.id, inner: sb.inner, params: sb.params, innerAngleDeg: sb.innerAngleDeg, cageAngleDeg: sb.cageAngleDeg, ballSpinDeg: sb.ballSpinDeg });
        debugBearings[sb.id] = { id: sb.id, seatId: sb.id, bearing: sb.bearing, inner: sb.inner, innerAngleDeg: sb.innerAngleDeg, cageAngleDeg: sb.cageAngleDeg, ballSpinDeg: sb.ballSpinDeg, elementCount: sb.params.elementCount, elementDiameter: sb.params.elementDiameter, rolling: sb.params.rolling };
      }
    }
  }
  (window as unknown as Record<string, unknown>).__limePoseBearings = debugBearings;
  const background = frame ? animation?.background ?? frame.background : undefined;
  showScene({ parts: shown, ...(dragging || frame ? { moving: true } : {}), ...(keep.size ? { keep } : {}), ...(poseBearings.length ? { bearings: poseBearings } : {}), ...(glass.size ? { glass } : {}), ...(surfaces.size ? { surfaces } : {}), ...(partColors.size ? { partColors } : {}), palette: plateColours(state.plate.objects, assemblies), selectedId: frame ? null : state.plate.selectedId, chain: frame ? new Set() : chain, marks: frame ? [] : marks, ...(frame ? { colors: animation?.swatches ?? frame.colors, ...(background ? { background } : {}) } : {}), ...(!frame && gizmo ? { gizmo } : {}), ...(!frame && mover ? { mover } : {}) });
  const empty = document.querySelector<HTMLElement>("#poseEmpty");
  if (empty) empty.hidden = placed.parts.length > 0;
  if (!dragging && !animation) renderPanel();
  if (tool === "move" && state.stage === "pose") {
    const nudge = document.querySelector<HTMLElement>("#gizmoNudge");
    if (nudge) nudge.hidden = !state.plate.selectedId;
  }
}
/** Shows all of a part, right of a card that ends at `right` on the page. */
export function revealInPose(id: string, right: number): void {
  const box = document.querySelector("#pose")?.getBoundingClientRect();
  if (box?.width) view?.reveal(id, Math.max(0, (right - box.left) / box.width));
}
export function setPoseTheme(): void { view?.setTheme(); }

/** "none" beside a heading with nothing under it yet; the sentence is its tip and what a screen reader says. */
function noneYet(sentence: string): HTMLElement {
  return make("span", { className: "pose-chip", "data-tip": sentence }, make("span", { textContent: "none yet", "aria-hidden": "true" }), make("span", { className: "sr-only", textContent: sentence }));
}
function addText(parent: HTMLElement, tag: string, text: string, className?: string): HTMLElement {
  const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; parent.append(node); return node;
}
function button(parent: HTMLElement, text: string, action: string): HTMLButtonElement {
  const node = make("button", { type: "button", className: "btn", "data-pose-action": action, textContent: text }); parent.append(node); return node;
}
/** A control that cannot run now stays, with the reason in its tip. */
function cannotRun(control: HTMLElement, label: string, why: string): void {
  control.setAttribute("aria-disabled", "true");
  control.classList.add("is-disabled");
  control.dataset.tip = `${label}.\n${why}`;
  control.title = why;
}
/** A list this long stands open; a longer one opens when asked. What the person folds or opens stays so. */
const SHORT_LIST = 6;
const openLists = new Map<string, boolean>();
/** Couplings under their heading and count, folded when they are many: a line each, its whole sentence in the tip and for a screen reader. */
function couplingList(parent: HTMLElement, title: string, rows: readonly Coupling[]): HTMLElement[] {
  const box = make("details", { className: "pose-list", open: openLists.get(title) ?? rows.length <= SHORT_LIST }); parent.append(box);
  const head = make("summary"); box.append(head);
  addText(head, "h3", title);
  addText(head, "span", String(rows.length));
  head.addEventListener("click", () => openLists.set(title, !box.open));
  const list = make("div", { role: "list" }); box.append(list);
  return rows.map((row) => {
    const { parts, moves } = couplingShort(row), said = `${couplingLine(row)}.`;
    const line = make("div", { className: "pose-coupling", role: "listitem", "data-tip": said }); list.append(line);
    addText(line, "span", said, "sr-only");
    addText(line, "b", parts).ariaHidden = "true";
    addText(line, "i", moves).ariaHidden = "true";
    return line;
  });
}
function field(parent: HTMLElement, label: string, name: string, value: number | undefined, placeholder = ""): void {
  const wrap = make("label", { className: "pose-field" });
  addText(wrap, "span", label);
  const input = make("input", { type: "number", step: "any", "data-pose-field": name, value: value === undefined ? "" : String(Math.round(value * 10000) / 10000), placeholder, "aria-label": label }); wrap.append(input); parent.append(wrap);
}
/** The three steps of preparing an animation, in the order they run, as the panel names them. */
const PREPARE_STEPS = [["build", "Build script"], ["run", "Run script"], ["frames", "Prepare frames"]] as const;
/** Where a preparation stands, in words: what is happening, the bar's share (null while it cannot be known), a note. */
function progressWords(stage: AnimationStage | { stage: "start" }): { title: string; share: number | null; detail: string; step: number; live: string } {
  switch (stage.stage) {
    case "start": return { title: "Getting the animation ready…", share: null, detail: "", step: 0, live: "Getting the animation ready" };
    case "build": return { title: "Building the animation script…", share: null, detail: "The script is compiled once; a script built before is quick.", step: 0, live: "Building the animation script" };
    case "run": return { title: "Running the animation script…", share: null, detail: "The script reads the assembly and sets its keys.", step: 1, live: "Running the animation script" };
    case "frames": return {
      title: stage.frame >= stage.count ? `Prepared ${stage.count} ${stage.count === 1 ? "frame" : "frames"}` : `Preparing frame ${stage.frame + 1} of ${stage.count}`,
      share: stage.count ? stage.frame / stage.count : 0,
      detail: "Each frame poses the assembly and checks it for parts that cross.",
      step: 2,
      live: `Preparing ${stage.count} ${stage.count === 1 ? "frame" : "frames"}`,
    };
    case "finish": return { title: "Finishing…", share: 1, detail: "", step: 3, live: "Finishing" };
  }
}
/** The progress block of the Animations section, while one is prepared. `drawProgress` fills it. */
function progressBlock(panel: HTMLElement): void {
  const block = make("div", { className: "pose-progress", "data-pose-progress": "" });
  const steps = make("ol", { className: "pose-progress-steps", "aria-hidden": "true" });
  for (const [, label] of PREPARE_STEPS) { const item = document.createElement("li"); const mark = make("span", { className: "pose-progress-mark" }); item.append(mark, document.createTextNode(label)); steps.append(item); }
  const head = make("div", { className: "pose-progress-head" });
  const title = addText(head, "span", "", "pose-progress-title"); title.dataset.poseProgressText = "";
  const share = addText(head, "span", "", "pose-progress-share"); share.dataset.poseProgressShare = "";
  const bar = make("div", { className: "pose-progress-bar", role: "progressbar", "aria-label": "Preparing the animation", "data-pose-progress-bar": "" }, document.createElement("span"));
  const detail = make("p", { className: "pose-progress-detail" });
  const foot = make("div", { className: "pose-progress-foot" }, detail);
  const cancel = button(foot, "Cancel", "animation-cancel");
  cancel.dataset.tip = "Stop preparing this animation (Esc).";
  // Said once per stage, not per frame: the bar's value is there for whoever asks for it.
  const live = make("span", { className: "sr-only", "aria-live": "polite", "data-pose-progress-live": "" });
  block.append(steps, head, bar, foot, live);
  panel.append(block);
  drawProgress();
}
function drawProgress(): void {
  const block = document.querySelector<HTMLElement>("[data-pose-progress]");
  if (!block || !preparing) return;
  const words = progressWords(preparing.stage);
  block.dataset.stage = preparing.stage.stage;
  block.querySelectorAll<HTMLElement>(".pose-progress-steps > li").forEach((item, at) => { item.dataset.state = at < words.step ? "done" : at === words.step ? "active" : "todo"; });
  block.querySelector<HTMLElement>("[data-pose-progress-text]")!.textContent = words.title;
  block.querySelector<HTMLElement>("[data-pose-progress-share]")!.textContent = words.share === null ? "" : `${Math.floor(words.share * 100)}%`;
  const bar = block.querySelector<HTMLElement>("[data-pose-progress-bar]")!;
  bar.classList.toggle("indeterminate", words.share === null);
  if (preparing.stage.stage === "frames") {
    bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", String(preparing.stage.count));
    bar.setAttribute("aria-valuenow", String(preparing.stage.frame)); bar.setAttribute("aria-valuetext", `${preparing.stage.frame} of ${preparing.stage.count} frames`);
  } else for (const name of ["aria-valuemin", "aria-valuemax", "aria-valuenow"]) bar.removeAttribute(name);
  if (preparing.stage.stage !== "frames") bar.setAttribute("aria-valuetext", words.title.replace(/…$/, ""));
  (bar.firstElementChild as HTMLElement).style.width = words.share === null ? "" : `${Math.max(0, Math.min(100, words.share * 100))}%`;
  const detail = block.querySelector<HTMLElement>(".pose-progress-detail")!;
  detail.textContent = words.detail; detail.hidden = !words.detail;
  // A live region is read when its text changes after it is in the page, so a new block says its stage a moment later.
  const live = block.querySelector<HTMLElement>("[data-pose-progress-live]")!;
  if (live.dataset.said !== words.live) { live.dataset.said = words.live; window.setTimeout(() => { live.textContent = words.live; }, 100); }
}
/** What the palette's animation commands can do. Published even when the panel is not on screen. */
function publishAnimationFacts(): void {
  const file = animationFiles.find((item) => item.plugin === animationChoice);
  const ready = !!animation && !animation.motion;
  setAnimationFacts({
    plugins: animationFiles.length > 0,
    assembly: !!selected() && !!file,
    ready,
    steps: !!animation?.build,
    preparing: !!preparing,
    inLibrary: !!animation && libraryShas.has(animation.plugin.sha),
  });
}
function publishPlantFacts(): void {
  setPlantFacts({ reachTool: state.stage === "pose" && tool === "reach", reason: state.stage === "pose" && tool === "reach" ? plantControlReason() : null });
}
function publishFromContactFacts(): void {
  const row = state.stage === "pose" ? selected() : null;
  const joint = row ? contactBody(row.assembly, row.member)?.joint : undefined;
  setFromContactFacts({ reason: state.stage === "pose" ? fromContactBlock(joint) : "From contact is in Pose." });
}
/** The selected part the panel was last drawn for. */
let drawnFor: string | null = null;
/** The field whose value the person just entered, while it is taken over. */
let entered: EventTarget | null = null;
function renderPanel(): void {
  if (animation && controls?.clock !== animation.clock && state.stage === "pose") {
    controls?.remove();
    controls = transport(animation.clock, !!animation.motion, togglePlayback, seekPlayback, () => {
      stopAnimation(); message = ""; syncPose();
    }, animation.build && stepCaption(animation.build, playStep));
  }
  if (animation) controls?.update(animation.clock.frame(performance.now()));
  publishAnimationFacts();
  const panel = document.querySelector<HTMLElement>("#posePanel");
  if (!panel || state.stage !== "pose") { publishLoopFacts(); publishPlantFacts(); publishFromContactFacts(); return; }
  // A field being typed in stays where it is, as long as it is the same part's: a rebuild that lands mid-typing (a late
  // library read, an assistant's part) keeps the number. Once it is entered the field lets go, so the keys are Pose's
  // again; a Move field keeps the focus for the next number.
  const field = heldField(panel);
  const held = field && drawnFor === state.plate.selectedId && (field.field !== entered || field.field.id.startsWith("poseMove")) ? field : null;
  // So does the list of parts, always: it updates itself in place (pose-parts.ts).
  for (const node of [...panel.childNodes]) if (node !== held?.branch && !(node instanceof HTMLElement && node.classList.contains("pose-parts"))) node.remove();
  fillPanel(panel);
  if (held && !held.branch.classList.contains("pose-parts")) putBack(panel, held);
  drawnFor = state.plate.selectedId;
  publishLoopFacts();
  publishPlantFacts();
  publishFromContactFacts();
}
function fillPanel(panel: HTMLElement): void {
  const list = posePartsList(selectFound);
  if (list.parentElement !== panel) panel.prepend(list);
  const assemblies = liveAssemblies();
  const look = make("div", { className: "pose-look" }); panel.append(look);
  look.append(materialField());
  colourCard(look);
  glassCard(look);
  glowCard(look);
  if (tool === "move") appendMoveCard(panel);
  if (tool === "reach") plantSection(panel);
  if (assemblies.some((assembly) => assembly.members.length > 1)) {
    collisions.controls(panel, !!animation);
    const overrides = () => currentSpringOverrides(assemblies).overrides;
    together.controls(panel, !!animation, assemblies, overrides);
    const linked = assemblies.filter((assembly) => assembly.members.length > 1), picked = selected()?.assembly.id;
    buildRow.controls(panel, animation?.build ? "steps" : animation ? "animation" : null, linked.find((assembly) => assembly.id === (animation?.assembly ?? picked)) ?? linked[0]!, assemblies, overrides);
    if (animation?.build) {
      const actions = make("div", { className: "pose-buttons" }); panel.append(actions);
      const page = button(actions, "Save as a page…", "pose-export"); page.dataset.format = "steps"; page.dataset.assembly = animation.assembly;
      page.dataset.tip = "Export the parts list and a picture and a sentence for every step, as one page to print.";
      button(actions, "Save animation…", "animation-save").dataset.tip = "Save the build as a GIF, an animated PNG or PNG frames.";
      if (!libraryShas.has(animation.plugin.sha)) button(actions, "Keep in library…", "animation-library").dataset.tip = "Keep the build as an animation script in your plugin library: a row a step, so the order can be corrected by hand.";
    }
  }
  const animations = addText(panel, "h3", "Animations");
  if (animationFiles.length) {
    const select = make("select", { "data-pose-animation": "choice", "aria-label": "Animation" });
    for (const file of animationFiles) { const option = make("option", { value: file.plugin, textContent: file.title }); select.append(option); }
    select.value = animationChoice; panel.append(select);
    const file = animationFiles.find((item) => item.plugin === animationChoice);
    const on = selected()?.assembly ?? null;
    const values = file ? animationValues(file, on) : {};
    for (const param of file?.params ?? []) {
      if (param.kind === "face" || param.kind === "outline") continue;
      const label = make("label", { className: "pose-field" }); addText(label, "span", param.label || param.name);
      const value = values[param.name] ?? param.default;
      if (param.kind === "text" && file!.memberParams?.includes(param.name)) {
        // A member parameter: the selected assembly's members, so the same animation plays on parts named otherwise. A
        // stacked row, so a long member name shows whole.
        label.classList.add("pose-field-stacked");
        label.append(memberSelect(param.name, param.label || param.name, String(value ?? ""), on ? rigNamesOf(on) : []));
      } else if (param.kind === "choice") {
        const input = make("select", { "data-pose-animation-param": param.name, "aria-label": param.label || param.name });
        for (const item of param.options ?? []) { const option = make("option", { value: item, textContent: item }); input.append(option); }
        input.value = String(value ?? ""); label.append(input);
      } else {
        const input = make("input", { "data-pose-animation-param": param.name, "aria-label": param.label || param.name, type: param.kind === "toggle" ? "checkbox" : param.kind === "text" ? "text" : "number" });
        if (input.type === "checkbox") input.checked = value === true;
        else { input.value = String(value ?? ""); if (param.min !== undefined) input.min = String(param.min); if (param.max !== undefined) input.max = String(param.max); if (param.step !== undefined) input.step = String(param.step); }
        label.append(input);
      }
      panel.append(label);
    }
    if (preparing) progressBlock(panel);
    const actions = make("div", { className: "pose-buttons" }); if (!preparing) panel.append(actions);
    if (!preparing && !animation) button(actions, "Play", "animation-play");
    if (animation && !preparing && !animation.motion && !animation.spin && !animation.build) {
      button(actions, "Keep this frame", "animation-keep"); button(actions, "Save animation…", "animation-save");
      const exportFrame = button(actions, "Export…", "pose-export");
      exportFrame.dataset.assembly = animation.assembly;
      exportFrame.dataset.tip = "Export this frame (or the whole animation as glTF) as STEP, glTF, 3MF, STL, OBJ or Pose sheet.";
      // Code the library does not hold yet (a project's animation, an edited one): keep it there, for any assembly.
      if (!libraryShas.has(animation.plugin.sha)) button(actions, "Keep in library…", "animation-library").dataset.tip = "Keep this animation in your plugin library, so it plays on any assembly, its member names chosen there.";
    }
  } else animations.append(noneYet("No animation plugins in this project or library."));
  // Turn stays on when a part is picked that it cannot turn: said here, or a drag that only turns the view says nothing.
  const still = !message && tool === "turn" && state.plate.selectedId ? turnCommandReason() : null;
  if (message || still) {
    const note = addText(panel, "p", message || `Turn: ${still}`);
    note.dataset.poseStatus = "";
    note.setAttribute("role", "status");
  }
  if (chainSelected) addText(panel, "p", "Chain selected. Press Esc to select the part.");
  const row = selected();
  if (!row) {
    // A gear in no assembly: Couple gears makes its train (docs/plan-gear-kinds.md, stage 1).
    freeGearSection(panel);
    if (state.plate.selectedId && springOf(state.plate.selectedId)) {
      springStatusSection(panel, null, state.plate.selectedId);
    }
    if (tool === "joint") {
      springSeatSection(panel, state.plate.selectedId);
      bearingSeatSection(panel, state.plate.selectedId);
      loopSection(panel, null);
    }
    return;
  }
  const title = addText(panel, "h3", loopNames(row.member.object));
  title.dataset.posePart = "";
  // What the part hangs on, beside its name: its parent, or that it is the assembly's root.
  const parent = state.plate.objects.find((item) => item.id === row.member.parent)?.name;
  const turns = turnsOnPlate(row.member);
  title.append(make("span", {
    className: "pose-chip", textContent: parent ? `on ${parent}` : turns ? "root, turns" : "root",
    "data-tip": parent ? `Parent: ${parent}. It rides that part.` : turns ? "The assembly's root. It turns on the plate." : "The assembly's root. It stays where it is; the other parts move from it.",
  }));
  if (springOf(row.member.object)) springStatusSection(panel, row.assembly, row.member.object);
  if (bearingOf(row.member.object)) bearingStatusSection(panel, row.assembly, row.member.object);
  gearSection(panel, row.assembly);
  if (coupleDraftFor !== row.member.object) { coupleDraft = { ...EMPTY_DRAFT }; coupleNote = null; coupleDraftFor = row.member.object; }
  couplingSection(panel, row.assembly, row.member);
  const isRoot = !row.member.parent;
  const label = make("label", { className: "pose-field" }); addText(label, "span", "Joint");
  const select = make("select", { "data-pose-field": "kind", "aria-label": "Joint kind" });
  // A root turns only on a hinge, on the plate. Held: fixed on purpose, and Couple gears leaves it so.
  const kinds = isRoot ? [["none", "Fixed"], ["hinge", "Hinge"], ["held", "Held"]] : [["none", "Fixed"], ["hinge", "Hinge"], ["ball", "Ball"], ["slide", "Slide"], ["held", "Held"]];
  for (const [value, name] of kinds) { const option = make("option", { value: value!, textContent: name! }); select.append(option); }
  select.value = row.member.joint?.kind ?? (row.member.held ? "held" : "none"); label.append(select); panel.append(label);
  select.dataset.tip = "Fixed rides its parent. Held stays fixed on purpose: Couple gears never gives it a hinge.";
  // A seated spring has no joint: giving it one would drop its seats. The select stays, disabled, with the reason.
  const seatedHere = springSeatOf(row.assembly, row.member.object);
  const seatedReason = seatedHere ? springKeySentence(row.assembly, seatedHere, loopNames, poseOf, "joint") : null;
  if (seatedReason) cannotRun(select, "Joint", seatedReason);
  const joint = row.member.joint;
  if (joint) {
    for (let i = 0; i < 3; i++) field(panel, `Pivot ${"XYZ"[i]} mm`, `pivot${i}`, joint.pivot[i]);
    if (joint.kind === "hinge") {
      for (let i = 0; i < 3; i++) field(panel, `Axis ${"XYZ"[i]}`, `axis${i}`, joint.axis[i]);
      field(panel, "Angle °", "angle", joint.angle ?? 0);
      field(panel, "Minimum °", "min", joint.min, "Free"); field(panel, "Maximum °", "max", joint.max, "Free");
    } else if (joint.kind === "slide") {
      // A slide (docs/plan-gear-kinds.md, stage 3): along its axis, in mm.
      for (let i = 0; i < 3; i++) field(panel, `Axis ${"XYZ"[i]}`, `axis${i}`, joint.axis[i]);
      field(panel, "Travel mm", "travel", joint.travel ?? 0);
      field(panel, "Minimum mm", "min", joint.min, "Free"); field(panel, "Maximum mm", "max", joint.max, "Free");
    } else field(panel, "Cone °", "cone", joint.cone, "Free");
  }
  const mover = joint ? null : movedBy(row.assembly, row.member.object);
  if (mover?.joint) addText(panel, "p", `Fixed on ${loopNames(mover.object)}, which ${mover.joint.kind === "slide" ? "slides" : "turns"}.`).dataset.poseMover = mover.object;
  fromContactSection(panel, row.assembly, row.member, seatedReason);
  if (tool === "joint") {
    springSeatSection(panel, row.member.object);
    bearingSeatSection(panel, row.member.object);
    loopSection(panel, row);
  }
  if (!bearingOf(row.member.object) && row.member.joint?.kind === "hinge") {
    const spinBox = make("div", { "data-pose-spin": "hinge" }); panel.append(spinBox);
    spinControlSection(spinBox, row.member.object);
  }
  contactSection(panel, row.assembly, row.member);
  fitSection(panel, row.assembly, row.member.object);
  const actions = make("div", { className: "pose-buttons" }); panel.append(actions);
  button(actions, "Rest", "rest"); button(actions, "Make rest", "make-rest");
  for (const [name, action, node] of [["Undo", "undo", Undo2], ["Redo", "redo", Redo2]] as const) {
    const step = button(actions, "", action);
    step.classList.add("pose-step-back");
    step.setAttribute("aria-label", name);
    step.dataset.tip = tipWithShortcut(name, keyOf(action));
    setHtml(step, icon(node, 14));
  }
  massSection(panel, row.assembly, row.member.object);
  motionSection(panel, row.assembly);
}
/**
 * The selected member's body weighed, as model_mass weighs it (docs/plan-mass-properties.md): the part and what rides
 * on it without a joint, a solid at the filament's density, its centre of gravity in model space and, on a hinge, its
 * inertia, lever arm and period as a pendulum. Read-only; a mesh that does not close says so instead.
 */
/** Plant, in the Reach tool. The button stays on screen, disabled, when it cannot run. */
function plantSection(panel: HTMLElement): void {
  const box = make("div", { "data-pose-plant": "section" });
  panel.append(box);
  addText(box, "h3", "Plant");
  const actions = make("div", { className: "pose-buttons" });
  box.append(actions);
  const control = button(actions, "Plant", "plant");
  control.setAttribute("aria-pressed", String(plantArmed));
  const reason = plantControlReason();
  if (reason) { control.setAttribute("aria-disabled", "true"); control.dataset.tip = `Plant.\n${reason}`; control.title = reason; }
  else control.dataset.tip = "Plant a point, then drag another. Click a mark to remove it.";
  if (!plants.length) addText(box, "p", "No plants.");
  else for (const plant of plants) addText(box, "p", `On ${loopNames(plant.member)}: ${fmt3(plant.world)}`);
}
function fmt3(at: Vec3): string {
  return at.map((value) => String(Math.round(value * 100) / 100)).join(", ");
}
/** Close a loop, in the Joint tool (docs/plan-pose-loops.md L3). The button stays, disabled, when it cannot run. */
function loopSection(panel: HTMLElement, row: { assembly: Assembly; member: Member } | null): void {
  const box = make("div", { "data-pose-loop": "section" }); panel.append(box);
  addText(box, "h3", "Close a loop");
  const memberId = row?.member.object ?? null;
  const draft = memberId ? loopDraftFor(memberId) : null;
  if (draft && row) {
    const mine = button(box, "Pick a point", "loop-arm"); mine.dataset.loopArm = "a"; mine.setAttribute("aria-pressed", String(draft.arm === "a"));
    addText(box, "p", draft.at ? `On this part: ${fmt3(draft.at)}` : "Click this part, or one of its cylindrical faces.");
    const other = button(box, "Pick the other", "loop-arm"); other.dataset.loopArm = "b"; other.setAttribute("aria-pressed", String(draft.arm === "b"));
    addText(box, "p", draft.other && draft.toAt ? `On ${loopNames(draft.other)}: ${fmt3(draft.toAt)}` : "Then click the other part.");
    const kindLabel = make("label", { className: "pose-field" }); addText(kindLabel, "span", "Loop");
    const select = make("select", { "data-pose-loop": "kind", "aria-label": "Loop kind" });
    for (const [value, name] of [["pin", "Pin"], ["line", "Line"]] as const) { const option = make("option", { value, textContent: name }); select.append(option); }
    select.value = draft.kind; kindLabel.append(select); box.append(kindLabel);
    if (draft.kind === "line") {
      const hinted = draft.axisB ?? (draft.axisA && draft.other ? axisInFrame(draft.axisA, draft.forId, draft.other) : null);
      for (let i = 0; i < 3; i++) {
        const wrap = make("label", { className: "pose-field" }); addText(wrap, "span", `Line ${"XYZ"[i]}`);
        const input = make("input", {
          type: "number", step: "any", "data-pose-loop": "xyz"[i]!, value: draft.typed[i], placeholder: hinted ? String(Math.round(hinted[i] * 10000) / 10000) : "",
          "aria-label": `Line ${"XYZ"[i]}`,
        }); wrap.append(input); box.append(wrap);
      }
    }
  }
  const actions = make("div", { className: "pose-buttons" }); box.append(actions);
  const close = button(actions, "Close loop", "close-loop");
  const reason = loopReason(memberId);
  if (reason) { close.setAttribute("aria-disabled", "true"); close.dataset.tip = `Close a loop.\n${reason}`; close.title = reason; }
  else close.dataset.tip = "Close a loop.";
  if (!row) return;
  const loops = (row.assembly.closures ?? []).filter((closure) => closure.a.member === row.member.object || closure.b.member === row.member.object);
  if (!loops.length) addText(box, "p", "No loops on this part.");
  for (const closure of loops) {
    const otherId = closure.a.member === row.member.object ? closure.b.member : closure.a.member;
    const line = make("div", { className: "pose-coupling" });
    addText(line, "p", `${closure.kind === "line" ? "Line" : "Pin"} to ${loopNames(otherId)}`);
    const remove = button(line, "Remove", "remove-loop"); remove.dataset.loopId = closure.id;
    box.append(line);
  }
}
function commitLoop(): void {
  const row = selected();
  const draft = loopDraft;
  if (!row || !draft || draft.forId !== row.member.object || !draft.at || !draft.other || !draft.toAt) return;
  const along = draft.kind === "line" ? lineDirection(draft) : null;
  if (draft.kind === "line" && !along) { message = "A line needs a direction."; renderPanel(); return; }
  let toAt = draft.toAt;
  if (draft.axisA && draft.axisB) {
    const aPose = poseOf(draft.forId);
    const bPose = poseOf(draft.other);
    if (aPose && bPose) {
      const foot = coaxialPinAt({ at: draft.at, axis: draft.axisA }, aPose, { at: draft.toAt, axis: draft.axisB }, bPose);
      if (foot) toAt = foot;
    }
  }
  const result = closeLoop(row.assembly, { member: row.member.object, at: draft.at, to: draft.other, toAt, ...(along ? { along } : {}) }, loopNames, poseOf);
  if ("reason" in result) { message = result.reason; renderPanel(); return; }
  message = "Loop closed.";
  loopDraft = { ...draft, arm: null };
  editAssembly(result.assembly);
}
function dropLoop(id: string): void {
  const row = selected();
  if (!row) return;
  const result = removeLoop(row.assembly, id);
  if ("reason" in result) { message = result.reason; renderPanel(); return; }
  message = "Loop removed.";
  editAssembly(result.assembly);
}
/** "solid at 9.00 mm", or "coils touch at 24.01 mm, before solid height 24.00 mm" (src/pose-springs.ts springStopWords). */
function stopShort(solved: SolvedSpring): string {
  const words = springStopWords(solved);
  return words.startsWith(" is ") ? words.slice(4) : words.slice(3).replace("its solid height", "solid height");
}
/** Selected spring's live sizing & seat status in Pose (docs/plan-spring.md §7, §8). */
function springStatusSection(panel: HTMLElement, assembly: Assembly | null, springId: string): void {
  const box = make("div", { "data-pose-spring": "status" }); panel.append(box);
  addText(box, "h3", "Spring");
  const seat = assembly ? springSeatOf(assembly, springId) : undefined;
  if (!assembly || !seat) {
    addText(box, "p", "Not seated. Open Joint (J) to seat it between two parts.");
    if (tool !== "joint") {
      const actions = make("div", { className: "pose-buttons" }); box.append(actions);
      const seatBtn = button(actions, "Seat spring", "seat-spring");
      const reason = springSeatCommandReason(springId);
      if (reason) cannotRun(seatBtn, "Seat spring", reason);
      else seatBtn.dataset.tip = "Seat this spring between two parts in the Joint tool.";
    }
    return;
  }
  const solved = solveSprings(assembly, poseOf, springOf).springs.find((s) => s.spring === springId);
  if (!solved) return;
  const fromName = loopNames(seat.from.member);
  const toName = loopNames(seat.to.member);
  addText(box, "p", `Seats: ${fromName} → ${toName}`);
  const rateTag = solved.rateFrom === "typed" ? "" : " in steel";
  let line: string;
  if (solved.freeGap > 0) {
    line = `${loopNames(springId)} is free: ${solved.freeGap.toFixed(2)} mm off ${toName}. ${solved.length.toFixed(2)} mm, coil gap ${solved.coilGap.toFixed(2)} mm, 0.0 N${rateTag}.`;
  } else {
    const compressed = Math.max(0, solved.freeLength - solved.length);
    const travel = solved.belowMin
      ? `below minimum working length ${solved.minLength.toFixed(2)} mm (${stopShort(solved)})`
      : `${solved.travelLeft.toFixed(2)} mm travel left (${stopShort(solved)})`;
    line = `${solved.length.toFixed(2)} mm (${compressed.toFixed(2)} mm compressed), coil gap ${solved.coilGap.toFixed(2)} mm, ${travel}, ${solved.force.toFixed(1)} N${rateTag}.`;
  }
  const statusP = addText(box, "p", line, solved.belowMin ? "warn-text" : undefined);
  statusP.dataset.poseSpringLine = "";
  // The seats picked on faces that lean more than 3 degrees off the axis (docs/plan-spring.md §3: "the line says so").
  const solvedPoses = solveAssembly(assembly, poseOf).poses;
  for (const lean of springLeanLines(seat, solved, (id) => solvedPoses.get(id) ?? poseOf(id), loopNames)) addText(box, "p", lean, "warn-text").dataset.poseSpringLean = "";
  const actions = make("div", { className: "pose-buttons" }); box.append(actions);
  const edit = button(actions, "Edit seats", "seat-spring");
  edit.dataset.tip = "Edit this spring's seats in the Joint tool.";
  const remove = button(actions, "Remove seats", "remove-spring-seats");
  remove.dataset.tip = "Remove this spring's seats (Ctrl+Z undoes).";
}
/** Seat a spring, in the Joint tool beside Close a loop (docs/plan-spring.md §7). */
function springSeatSection(panel: HTMLElement, springId: string | null): void {
  const box = make("div", { "data-pose-spring": "seat-section" }); panel.append(box);
  addText(box, "h3", "Seat a spring");
  // Shown in the Joint tool whatever is selected, disabled with its reason when the selection cannot be seated
  // (docs/plan-spring.md §7, question 4).
  const cannot = springSeatCommandReason(springId);
  if (cannot || !springId) {
    // What to do, in words, as Close a loop says it: the spring to select is a button that selects it.
    const near = springId && !springOf(springId) ? springsNear(springId) : [];
    const line = addText(box, "p", near.length === 1 ? `${loopNames(springId!)} is not a spring: select ` : cannot ?? "");
    line.dataset.poseSpringHint = "";
    if (near.length === 1) {
      const pickSpring = button(line, loopNames(near[0]!), "select-spring");
      pickSpring.classList.add("pose-inline-link");
      pickSpring.dataset.springId = near[0]!;
      pickSpring.dataset.tip = `Select ${loopNames(near[0]!)}.`;
      line.append(" to seat it.");
    }
    const disabled = (parent: HTMLElement, label: string, action: string) => {
      const one = button(parent, label, action);
      cannotRun(one, label, cannot ?? "");
      return one;
    };
    disabled(box, "Pick from seat", "spring-end").dataset.springEnd = "from";
    disabled(box, "Pick to seat", "spring-end").dataset.springEnd = "to";
    const actions = make("div", { className: "pose-buttons" }); box.append(actions);
    disabled(actions, "Seat spring", "commit-spring-seat");
    return;
  }
  const draft = springDraftFor(springId);
  const fromBtn = button(box, "Pick from seat", "spring-end");
  fromBtn.dataset.springEnd = "from";
  fromBtn.setAttribute("aria-pressed", String(draft.end === "from"));
  addText(box, "p", draft.from && draft.fromAt ? `From ${loopNames(draft.from)}: ${fmt3(draft.fromAt)}` : "Click the first seat on a part.");
  const toBtn = button(box, "Pick to seat", "spring-end");
  toBtn.dataset.springEnd = "to";
  toBtn.setAttribute("aria-pressed", String(draft.end === "to"));
  addText(box, "p", draft.to && draft.toAt ? `To ${loopNames(draft.to)}: ${fmt3(draft.toAt)}` : "Click the second seat on another part.");
  const actions = make("div", { className: "pose-buttons" }); box.append(actions);
  const commit = button(actions, "Seat spring", "commit-spring-seat");
  const reason = springSeatCommitReason(springId);
  if (reason) cannotRun(commit, "Seat spring", reason);
  else {
    commit.dataset.tip = "Seat this spring between the two picked points.";
  }
}
function commitSpringSeat(): void {
  const springId = state.plate.selectedId;
  if (!springId) return;
  const reason = springSeatCommitReason(springId);
  if (reason) { message = reason; renderPanel(); return; }
  const draft = springDraft;
  if (!draft || draft.forId !== springId || !draft.from || !draft.fromAt || !draft.to || !draft.toAt) return;
  const assemblies = liveAssemblies();
  const res = seatSpring(assemblies, { spring: springId, from: draft.from, fromAt: draft.fromAt, to: draft.to, toAt: draft.toAt, fromNormal: draft.fromNormal, toNormal: draft.toNormal }, springOf, loopNames, poseOf);
  if ("reason" in res) { message = res.reason; renderPanel(); return; }
  // A seat picked on a face more than 3 degrees off the axis says so here, and on the panel line while it stays so.
  const warnings = springLeanLines(res.seat, res.solved, poseOf, loopNames);
  message = [springNote(res.solved, loopNames), ...warnings].filter(Boolean).join(" ");
  springDraft = { ...draft, end: null };
  if (editAssembly(res.assembly)) delete document.querySelector<HTMLCanvasElement>("#pose")?.dataset.springSeatPoint;
}
function dropSpringSeat(): void {
  const row = selected();
  if (!row) return;
  const res = removeSpringSeats(row.assembly, row.member.object, loopNames);
  if ("reason" in res) { message = res.reason; renderPanel(); return; }
  message = `${loopNames(row.member.object)}'s seats removed.`;
  springDraft = null;
  if (editAssembly(res.assembly)) delete document.querySelector<HTMLCanvasElement>("#pose")?.dataset.springSeatPoint;
}
/** Shared Spin control (RPM input + Spin / Stop button), used on any hinge, in Seat a bearing, and on a seated bearing's panel line. */
function spinControlSection(parent: HTMLElement, targetId: string | null): void {
  const wrap = make("div", { className: "pose-buttons", "data-pose-spin-control": "" }); parent.append(wrap);
  const rpmLabel = make("label", { className: "pose-field" });
  addText(rpmLabel, "span", "RPM");
  const rpmInput = make("input", { type: "number", step: "any", value: String(spinRpm), "data-pose-spin-rpm": "", "aria-label": "Spin RPM" });
  rpmLabel.append(rpmInput); wrap.append(rpmLabel);
  if (animation?.spin) {
    const stopBtn = button(wrap, "Stop spin", "spin-stop");
    stopBtn.dataset.tip = "Stop spinning and restore the shaft.";
    return;
  }
  const btn = button(wrap, "Spin", "spin");
  const cannot = spinCommandReason(targetId);
  if (cannot) cannotRun(btn, "Spin", cannot);
  else {
    btn.dataset.tip = "Spin this hinge continuously at the given RPM (not saved; Stop restores it).";
  }
}
/** Compute instantaneous shaft angular speed (rad/s) for a seated bearing during motion_run playback. */
function motionBearingHzLine(solved: SolvedBearing): string | null {
  if (!animation?.motion) return null;
  const frames = animation.result.frames;
  if (frames.length < 2) return null;
  const idx = animation.clock.frame(performance.now());
  const i0 = Math.max(0, Math.min(frames.length - 2, idx));
  const f0 = frames[i0]!, f1 = frames[i0 + 1]!;
  const dt = f1.time - f0.time;
  if (!(dt > 1e-6)) return null;
  const m0 = f0.assembly.members.find((m) => m.object === solved.inner)?.joint;
  const m1 = f1.assembly.members.find((m) => m.object === solved.inner)?.joint;
  if (m0?.kind !== "hinge" || m1?.kind !== "hinge") return null;
  const omegaRadS = ((jointAt(m1) - jointAt(m0)) / dt) * (Math.PI / 180);
  const hz = bearingFrequencies(solved.params, solved.kinematics, omegaRadS, 0);
  return `Motion: cage ${hz.ftfHz.toFixed(2)} Hz · BPFO ${hz.bpfoHz.toFixed(2)} Hz · BPFI ${hz.bpfiHz.toFixed(2)} Hz`;
}
/** Panel line for a selected seated bearing (docs/plan-bearings.md §6 Q2). */
function bearingStatusSection(panel: HTMLElement, assembly: Assembly, bearingId: string): void {
  const seat = bearingSeatOf(assembly, bearingId);
  if (!seat) return;
  const solved = solveBearings(assembly, poseOf, bearingOf, loopNames, bearingUnwrap).find((s) => s.bearing === bearingId);
  if (!solved) return;
  const box = make("div", { "data-pose-bearing": "status" }); panel.append(box);
  addText(box, "h3", "Bearing");
  const kin = solved.kinematics;
  const line = `Seated on ${loopNames(seat.inner)} · μb ${solved.frictionMu} (${solved.frictionSource}) · cage ${kin.cageRatioInner.toFixed(2)}× · BPFO ${kin.bpfoOrder.toFixed(2)}× · BPFI ${kin.bpfiOrder.toFixed(2)}×`;
  addText(box, "p", line).dataset.poseBearingLine = "";
  const hzLine = motionBearingHzLine(solved);
  if (hzLine) addText(box, "p", hzLine).dataset.poseBearingHz = "";
  if (solved.axisLine) addText(box, "p", solved.axisLine, "warn-text").dataset.poseBearingAxis = "";
  const actions = make("div", { className: "pose-buttons" }); box.append(actions);
  if (solved.makeHinge) {
    const mk = button(actions, "Make the hinge", "bearing-make-hinge");
    mk.dataset.tip = `Add a coaxial hinge on ${loopNames(seat.inner)} at the bearing's centre (one Undo).`;
  }
  const edit = button(actions, "Edit seat", "seat-bearing");
  edit.dataset.tip = "Edit this bearing's seat in the Joint tool.";
  const remove = button(actions, "Remove seat", "remove-bearing-seat");
  remove.dataset.tip = "Remove this bearing's seat (Ctrl+Z undoes).";
  spinControlSection(box, bearingId);
}
/** "Seat a bearing" section in the Joint tool, beside "Seat a spring" (docs/plan-bearings.md §6 Q2, M4). */
function bearingSeatSection(panel: HTMLElement, bearingId: string | null): void {
  const box = make("div", { "data-pose-bearing": "seat-section" }); panel.append(box);
  addText(box, "h3", "Seat a bearing");
  const cannot = bearingSeatCommandReason(bearingId);
  if (cannot || !bearingId) {
    const line = addText(box, "p", cannot ?? "");
    line.dataset.poseBearingHint = "";
    const actions = make("div", { className: "pose-buttons" }); box.append(actions);
    const commit = button(actions, "Seat bearing", "commit-bearing-seat");
    cannotRun(commit, "Seat bearing", cannot ?? "");
    return;
  }
  const assembly = assemblyOf(liveAssemblies(), bearingId)!;
  const draft = bearingDraftFor(bearingId);
  const candidates = assembly.members.filter((m) => m.object !== bearingId);
  const label = make("label", { className: "pose-field" });
  addText(label, "span", "Inner member");
  const select = make("select", { "data-pose-bearing-inner": "", "aria-label": "Bearing inner member" });
  for (const m of candidates) {
    const opt = make("option", { value: m.object, textContent: loopNames(m.object) });
    select.append(opt);
  }
  if (draft.inner && candidates.some((m) => m.object === draft.inner)) select.value = draft.inner;
  else if (candidates[0]) { select.value = candidates[0].object; draft.inner = candidates[0].object; }
  label.append(select);
  box.append(label);

  const params = bearingOf(bearingId);
  const defaultMu = params ? defaultBearingFrictionMu(params) : 0.0015;
  const muLabel = make("label", { className: "pose-field" });
  addText(muLabel, "span", "Friction μb");
  const muInput = make("input", {
    type: "number", step: "0.0001", min: "0", max: "0.05", placeholder: String(defaultMu), value: draft.frictionMu, "data-pose-bearing-mu": "",
    "aria-label": "Bearing friction coefficient",
  });
  muLabel.dataset.tip = `Rolling friction μb in motion runs (0 to 0.05; blank uses default ${defaultMu}).`;
  muLabel.append(muInput);
  box.append(muLabel);

  const pickRow = make("div", { className: "pose-buttons" }); box.append(pickRow);
  const pickBtn = button(pickRow, draft.picking ? "Click shaft…" : "Pick inner", "bearing-pick-inner");
  pickBtn.setAttribute("aria-pressed", String(draft.picking));
  const commit = button(pickRow, "Seat bearing", "commit-bearing-seat");
  if (!draft.inner) {
    commit.setAttribute("aria-disabled", "true");
    commit.classList.add("is-disabled");
  } else {
    commit.dataset.tip = `Seat ${loopNames(bearingId)} on ${loopNames(draft.inner)} (one Undo).`;
  }

  const existing = bearingSeatOf(assembly, bearingId);
  if (existing) {
    const solved = solveBearings(assembly, poseOf, bearingOf, loopNames, bearingUnwrap).find((s) => s.bearing === bearingId);
    if (solved) {
      const kin = solved.kinematics;
      addText(box, "p", `Cage ${kin.cageRatioInner.toFixed(2)}× · BPFO ${kin.bpfoOrder.toFixed(2)}× · BPFI ${kin.bpfiOrder.toFixed(2)}×`).dataset.poseBearingReadout = "";
      if (solved.axisLine) addText(box, "p", solved.axisLine, "warn-text").dataset.poseBearingAxis = "";
      const seatBtns = make("div", { className: "pose-buttons" }); box.append(seatBtns);
      if (solved.makeHinge) {
        const mk = button(seatBtns, "Make the hinge", "bearing-make-hinge");
        mk.dataset.tip = `Add a coaxial hinge on ${loopNames(existing.inner)} at the bearing's centre (one Undo).`;
      }
      button(seatBtns, "Remove seat", "remove-bearing-seat");
      spinControlSection(box, bearingId);
    }
  }
}
function commitBearingSeat(): void {
  const bearingId = state.plate.selectedId;
  if (!bearingId) return;
  const reason = bearingSeatCommandReason(bearingId);
  if (reason) { message = reason; renderPanel(); return; }
  const draft = bearingDraftFor(bearingId);
  if (!draft.inner) { message = "Choose the inner member (shaft or gear)."; renderPanel(); return; }
  const muText = draft.frictionMu.trim();
  let frictionMu: number | null = null;
  if (muText !== "") {
    const parsed = Number(muText);
    if (!isValidBearingFrictionMu(parsed)) {
      message = "Bearing frictionMu must be a finite number from 0 to 0.05.";
      renderPanel();
      return;
    }
    frictionMu = parsed;
  }
  const res = seatBearing(liveAssemblies(), { bearing: bearingId, inner: draft.inner, frictionMu }, bearingOf, loopNames, poseOf, bearingUnwrap);
  if ("reason" in res) { message = res.reason; renderPanel(); return; }
  const parts = [`${loopNames(bearingId)} seated on ${loopNames(draft.inner)}.`, res.solved.axisLine ?? ""].filter(Boolean);
  message = parts.join(" ");
  bearingDraft = { ...draft, picking: false };
  editAssembly(res.assembly);
}
function dropBearingSeat(): void {
  const row = selected();
  if (!row) return;
  const res = removeBearingSeat(row.assembly, row.member.object, loopNames);
  if ("reason" in res) { message = res.reason; renderPanel(); return; }
  bearingUnwrap.delete(res.removed.id);
  message = `${loopNames(row.member.object)}'s seat removed.`;
  bearingDraft = null;
  editAssembly(res.assembly);
}
function makeBearingHinge(): void {
  const row = selected();
  if (!row) return;
  const seat = bearingSeatOf(row.assembly, row.member.object);
  if (!seat) { message = "Seat the bearing first."; renderPanel(); return; }
  const params = bearingOf(seat.bearing);
  if (!params) return;
  const poses = solveAssembly(row.assembly, poseOf).poses;
  const bearingPose = poses.get(seat.bearing) ?? poseOf(seat.bearing);
  const innerPose = poses.get(seat.inner) ?? poseOf(seat.inner);
  if (!bearingPose || !innerPose) return;
  const innerMember = row.assembly.members.find((m) => m.object === seat.inner);
  if (!innerMember) return;
  const offer = makeBearingHingeOffer(bearingPose, params.width, seat.inner, innerPose);
  const nextMember: Member = {
    ...innerMember,
    joint: { kind: "hinge", pivot: offer.input.joint.pivot, axis: offer.input.joint.axis, angle: 0 },
  };
  const updated = withMember(row.assembly, nextMember);
  if ("reason" in updated) { message = updated.reason; renderPanel(); return; }
  message = `Added coaxial hinge on ${loopNames(seat.inner)}.`;
  editAssembly(updated);
}
function massSection(panel: HTMLElement, assembly: Assembly, object: string): void {
  const moving = movingBody(assembly, object);
  if (!moving) return;
  const box = make("div", { "data-pose-mass": "" }); panel.append(box);
  addText(box, "h3", "Mass");
  const density = state.profile.filamentDensityGCm3;
  const parts: BodyPart[] = [];
  const names: string[] = [], weighed: typeof state.plate.objects = [];
  for (const id of moving.parts) {
    const part = state.plate.objects.find((item) => item.id === id);
    if (!part || part.sourcePos.length < 9) continue;
    const integrals = partIntegrals(part.sourcePos, part.name);
    if ("reason" in integrals) { addText(box, "p", integrals.reason, "pose-error"); return; }
    parts.push({ integrals, pose: meshToModel(part), densityGCm3: densityOf(part, density) });
    names.push(part.name);
    weighed.push(part);
  }
  if (!parts.length) return;
  if (weighed.every(forShow)) { addText(box, "p", "Nothing: a part for show weighs nothing."); return; }
  const body = massBodyOf(parts);
  const fixed = (value: number, digits: number) => (Math.round(value * 10 ** digits) / 10 ** digits + 0).toLocaleString(undefined, { maximumFractionDigits: digits });
  if (names.length > 1) addText(box, "p", `Body: ${partNames(names)}`);
  const own = weighed.some((part) => part.material !== undefined);
  // Only what is printed can have infill.
  const lighter = weighed.some((part) => part.material === undefined) ? ` ${own ? "What is printed" : "A print"} with infill weighs less.` : "";
  addText(box, "p", `${fixed(body.massG, 2)} g, ${fixed(body.volumeMm3, 0)} mm³ solid${own ? `: ${materialPhrase(weighed, { densityGCm3: density })}` : ` at ${density} g/cm³`}.${lighter}`);
  addText(box, "p", `Centre of gravity (model): ${body.centreMm.map((v) => fixed(v, 2)).join(", ")} mm`);
  const member = assembly.members.find((item) => item.object === moving.body);
  const joint = member?.joint;
  const hinged = state.plate.objects.find((item) => item.id === moving.body);
  if (joint?.kind !== "hinge" || !hinged) return;
  const pose = modelPoseOf(hinged);
  const point = applyPose(pose, joint.pivot), axis = turnDir(pose, joint.axis);
  const about = aboutAxis(body, point, axis);
  if ("reason" in about) return;
  addText(box, "p", `About the hinge: ${fixed(about.inertiaGmm2, 0)} g·mm², lever ${fixed(about.leverMm, 2)} mm`);
  const swung = swing(body, point, axis);
  if ("reason" in swung) { addText(box, "p", swung.reason); return; }
  addText(box, "p", `Period ${fixed(swung.periodS, 3)} s for small swings (simple pendulum ${fixed(swung.lengthMm, 1)} mm), gravity along −Z${swung.offRestDeg > 0.5 ? `; turned ${fixed(swung.offRestDeg, 1)}° from rest` : ""}`);
}
/** The assembly's members on a hinge or a slide, by name: what a drive, an escapement or a pendulum can name. */
function jointedOf(assembly: Assembly): [string, string][] {
  return assembly.members.filter((row) => drives(row.joint) && row.parent !== null).map((row) => [row.object, state.plate.objects.find((item) => item.id === row.object)?.name ?? row.object]);
}
function motionSelect(parent: HTMLElement, label: string, key: keyof MotionDraft, options: [string, string][], value: string): void {
  // Stacked, as a member parameter is, so a part's whole name shows.
  const wrap = make("label", { className: "pose-field pose-field-stacked" }); addText(wrap, "span", label);
  const select = make("select", { "data-pose-motion": key, "aria-label": label });
  for (const [v, text] of options) { const option = make("option", { value: v, textContent: text }); select.append(option); }
  select.value = value; wrap.append(select); parent.append(wrap);
}
function motionField(parent: HTMLElement, label: string, key: keyof MotionDraft, value: string, placeholder = ""): void {
  const wrap = make("label", { className: "pose-field" }); addText(wrap, "span", label);
  const input = make("input", { type: "number", step: "any", "data-pose-motion": key, value, placeholder, "aria-label": label });
  wrap.append(input); parent.append(wrap);
}
/**
 * Run (docs/plan-hinge-dynamics.md, stage D): the assembly run in time under gravity, a drive and friction, in a worker,
 * with its progress and Cancel in the panel's own block; at the end the motion plays and the answers are said in
 * sentences. A Graham escapement is described by horology's numbers and fitted to the parts.
 */
function motionSection(panel: HTMLElement, assembly: Assembly): void {
  const jointed = jointedOf(assembly);
  if (!jointed.length) return;
  if (motionDraft?.assembly !== assembly.id) {
    motionDraft = { assembly: assembly.id, drive: jointed[0]![0], kind: "torque", amount: "0.25", wheel: "", anchor: "", teeth: "30", tip: "", root: "", lean: "", span: "", pendulum: "", friction: "0.3", seconds: "20" };
  }
  const draft = motionDraft;
  const box = make("div", { "data-pose-motion": "section" }); panel.append(box);
  addText(box, "h3", "Run");
  addText(box, "p", "Runs the assembly in time: gravity, each part's mass from its mesh, the drive, and friction at the pins. Printed pivots' friction is not known, so each run also sweeps it.", "pose-help");
  motionSelect(box, "Drive part", "drive", jointed, draft.drive);
  motionSelect(box, "Drive", "kind", [["torque", "Torque (N·mm)"], ["weight", "Weight on its winch (g)"]], draft.kind);
  motionField(box, draft.kind === "torque" ? "Torque N·mm" : "Weight g", "amount", draft.amount);
  motionSelect(box, "Escape wheel", "wheel", [["", "None"], ...jointed], draft.wheel);
  if (draft.wheel) {
    motionSelect(box, "Anchor", "anchor", [["", "Choose"], ...jointed.filter(([id]) => id !== draft.wheel)], draft.anchor);
    motionField(box, "Teeth", "teeth", draft.teeth);
    motionField(box, "Tip radius mm", "tip", draft.tip);
    motionField(box, "Root radius mm", "root", draft.root);
    motionField(box, "Lean °", "lean", draft.lean);
    motionField(box, "Span teeth", "span", draft.span, "7.5");
  } else motionSelect(box, "Pendulum", "pendulum", [["", "None"], ...jointed], draft.pendulum);
  motionField(box, "Friction", "friction", draft.friction);
  motionField(box, "Seconds", "seconds", draft.seconds);
  if (motionRunning?.assembly === assembly.id) motionProgressBlock(box);
  else {
    const actions = make("div", { className: "pose-buttons" }); box.append(actions);
    const run = button(actions, "Run", "motion-run");
    run.dataset.tip = "Run it from rest and from a push, each again at half the step to check the answer, then at friction 0.1 to 0.5.";
    run.disabled = !!motionRunning;
  }
  if (motionNote?.assembly === assembly.id) {
    const note = make("div", { "data-pose-motion-report": "", role: "status" }); box.append(note);
    if (motionNote.verdict) addText(note, "p", VERDICT_WORDS[motionNote.verdict] ?? motionNote.verdict, "pose-motion-verdict").dataset.verdict = motionNote.verdict;
    for (const line of motionNote.lines) addText(note, "p", line, motionNote.error ? "pose-error" : undefined);
  }
}
/** The run's progress, as the animation's preparation shows its own: what runs, a bar, Cancel. */
/** A run's verdict as the panel's heading (src/motion.ts says what each means). */
const VERDICT_WORDS: Record<string, string> = {
  "not converged": "Not converged", runs: "It runs", "not settled": "Not settled", stalls: "It does not run", overswings: "It swings past its pallets",
  swings: "It swings", "swings, decaying": "It swings, decaying", still: "It hangs still", moves: "It moves",
};
function motionProgressBlock(parent: HTMLElement): void {
  const block = make("div", { className: "pose-progress", "data-pose-motion-progress": "" });
  const head = make("div", { className: "pose-progress-head" });
  addText(head, "span", "", "pose-progress-title").dataset.poseMotionStage = "";
  addText(head, "span", "", "pose-progress-share").dataset.poseMotionShare = "";
  const bar = make("div", { className: "pose-progress-bar", role: "progressbar", "aria-label": "Running the assembly", "aria-valuemin": "0", "aria-valuemax": "100", "data-pose-motion-bar": "" },
    document.createElement("span"),
  );
  const foot = make("div", { className: "pose-progress-foot" });
  const detail = make("p", { className: "pose-progress-detail", textContent: "From rest and from a push, each again at half the step, then the friction sweep." });
  foot.append(detail);
  button(foot, "Cancel", "motion-cancel").dataset.tip = "Stop the run (Esc). Nothing changes.";
  block.append(head, bar, foot);
  parent.append(block);
  drawMotionProgress();
}
function drawMotionProgress(): void {
  const block = document.querySelector<HTMLElement>("[data-pose-motion-progress]");
  if (!block || !motionRunning) return;
  block.querySelector<HTMLElement>("[data-pose-motion-stage]")!.textContent = motionRunning.stage || "Getting the run ready…";
  const share = Math.floor(motionRunning.fraction * 100);
  block.querySelector<HTMLElement>("[data-pose-motion-share]")!.textContent = `${share}%`;
  const bar = block.querySelector<HTMLElement>("[data-pose-motion-bar]")!;
  bar.setAttribute("aria-valuenow", String(share));
  (bar.firstElementChild as HTMLElement).style.width = `${share}%`;
}
function cancelMotion(said: string): void {
  if (!motionRunning) return;
  const assembly = motionRunning.assembly;
  motionRunning.stop();
  motionRunning = null;
  motionTicket += 1;
  motionNote = { assembly, lines: [said] };
  renderPanel();
}
/** The draft as a run's spec, or what is wrong with it in a sentence. */
function motionSpecOf(draft: MotionDraft): MotionSpec | string {
  const n = (text: string, what: string): number | string => { const v = Number(text); return text.trim() !== "" && Number.isFinite(v) ? v : what; };
  const amount = n(draft.amount, `Enter the drive's ${draft.kind === "torque" ? "torque in N·mm" : "weight in grams"}.`);
  const friction = n(draft.friction, "Enter a friction coefficient, 0 to 1.");
  const seconds = n(draft.seconds, "Enter the seconds to run, up to 600.");
  for (const v of [amount, friction, seconds]) if (typeof v === "string") return v;
  if ((friction as number) < 0 || (friction as number) > 1) return "Friction is 0 to 1.";
  if (!((seconds as number) > 0 && (seconds as number) <= 600)) return "Run 0 to 600 seconds.";
  const spec: MotionSpec = { densityGCm3: state.profile.filamentDensityGCm3, friction: friction as number, seconds: seconds as number, fps: 10, drive: { member: draft.drive, ...(draft.kind === "torque" ? { torqueNmm: amount as number } : { weightG: amount as number }) } };
  if (draft.wheel) {
    if (!draft.anchor) return "Choose the anchor.";
    const words = { teeth: "teeth", tip: "tip radius in mm", root: "root radius in mm", lean: "teeth lean in degrees", span: "span in teeth" } as const;
    const nums = (["teeth", "tip", "root", "lean", "span"] as const).map((key) => n(draft[key], `Enter the escape wheel's ${words[key]}, as horology built it.`));
    const bad = nums.find((v) => typeof v === "string");
    if (typeof bad === "string") return bad;
    const [teeth, tip, root, lean, span] = nums as number[];
    spec.escapement = { wheel: draft.wheel, anchor: draft.anchor, teeth: teeth!, tip: tip!, root: root!, lean: lean!, span: span! };
  } else if (draft.pendulum) spec.pendulum = draft.pendulum;
  return spec;
}
/** Run: the assembly's copy and its meshes to the worker (or in slices on this thread), then play what it did. */
async function startMotion(): Promise<void> {
  const row = selected();
  if (!row || !motionDraft || motionRunning) return;
  const spec = motionSpecOf(motionDraft);
  if (typeof spec === "string") { motionNote = { assembly: row.assembly.id, lines: [spec], error: true }; renderPanel(); return; }
  stopAnimation();
  const snapshot = structuredClone(row.assembly);
  const names = new Map(snapshot.members.map((m) => [m.object, state.plate.objects.find((item) => item.id === m.object)?.name ?? m.object]));
  const rig = memberNamesOf(snapshot.members, (id) => names.get(id));
  const parts = snapshot.members.flatMap((m) => {
    const part = state.plate.objects.find((item) => item.id === m.object);
    if (!part) return [];
    const bearing = bearingOf(part.id);
    return [{ object: part.id, name: part.name, positions: part.sourcePos.slice(), pose: meshToModel(part), frame: modelPoseOf(part), ...(part.material !== undefined ? { material: part.material } : {}), ...(bearing ? { bearing } : {}) }];
  });
  const ticket = ++motionTicket;
  const job: MotionJobMessage = { id: ticket, assembly: snapshot, parts, spec, names: [...names], rig: [...rig] };
  const current = () => ticket === motionTicket && state.stage === "pose";
  const progress = (value: { fraction: number; stage: string }) => {
    if (!current() || !motionRunning) return;
    motionRunning.fraction = value.fraction; motionRunning.stage = value.stage;
    drawMotionProgress();
  };
  const done = (report: MotionReport | { reason: string }) => { if (current()) void finishMotion(ticket, snapshot, report); };
  let worker: Worker | null = null;
  try { worker = new Worker(new URL("../motion-worker.ts", import.meta.url), { type: "module" }); } catch { worker = null; }
  if (worker) {
    const w = worker;
    motionRunning = { ticket, assembly: row.assembly.id, worker: w, stop: () => w.terminate(), fraction: 0, stage: "" };
    w.addEventListener("message", (ev: MessageEvent<MotionJobReply>) => {
      if (ev.data.id !== ticket) return;
      if ("progress" in ev.data) progress(ev.data.progress);
      else { w.terminate(); done(ev.data.done); }
    });
    w.addEventListener("error", () => { w.terminate(); if (current()) { motionRunning = null; motionNote = { assembly: snapshot.id, lines: ["The run stopped: press Run again."], error: true }; renderPanel(); } }, { once: true });
    motionNote = null; renderPanel();
    w.postMessage(job, parts.map((part) => part.positions.buffer as ArrayBuffer));
    return;
  }
  // No worker: the same steps in slices, so the window keeps answering and Cancel is heard.
  const { motionJobSteps } = await import("../motion-worker.ts");
  const steps = motionJobSteps(job);
  let stopped = false;
  motionRunning = { ticket, assembly: row.assembly.id, worker: null, stop: () => { stopped = true; }, fraction: 0, stage: "" };
  motionNote = null; renderPanel();
  const slice = () => {
    if (stopped || !current()) return;
    const until = performance.now() + 30;
    for (;;) {
      const step = steps.next();
      if (step.done) { done(step.value); return; }
      if (performance.now() > until) { progress(step.value); break; }
    }
    window.setTimeout(slice, 0);
  };
  slice();
}
/** The run's report into the panel, and its keys sampled into frames that play as an animation. */
async function finishMotion(ticket: number, snapshot: Assembly, report: MotionReport | { reason: string }): Promise<void> {
  motionRunning = null;
  if ("reason" in report) { motionNote = { assembly: snapshot.id, lines: [report.reason], error: true }; renderPanel(); return; }
  const lines = [...report.sentences, ...report.notes, `Left out: ${report.leftOut.join("; ")}.`];
  motionNote = { assembly: snapshot.id, verdict: report.verdict, lines };
  if (report.animation) {
    const { sampleAnimation } = await import("../pose-anim.ts");
    if (ticket !== motionTicket || state.stage !== "pose") return;
    const poses = new Map(snapshot.members.map((member) => [member.object, poseOf(member.object)]));
    const parts: AnimationPart[] = snapshot.members.flatMap((member) => {
      const part = state.plate.objects.find((item) => item.id === member.object);
      if (!part) return [];
      const seat = meshSeat(part.bytes) ?? 0, positions = part.sourcePos.slice();
      if (seat) for (let i = 2; i < positions.length; i += 3) positions[i] += seat;
      return [{ object: part.id, name: part.name, positions }];
    });
    const result = sampleAnimation(report.animation, snapshot, (id) => poses.get(id), parts, { interference: false });
    if ("issues" in result) lines.push(`The motion cannot be shown: ${result.issues.map((issue) => issue.reason).join("; ")}`);
    else {
      const played: PoseAnimationState = { result, spec: report.animation, original: snapshot, poses, parts, clock: new PosePlayback(result.frames.length, result.fps, false), assembly: snapshot.id, plugin: { sha: "", text: "", name: "motion-run", source: "", api: RECIPE_API.join("."), params: {} }, motion: true };
      animation = played;
      played.clock.play(performance.now()); animationDrawn = -1; animationTick();
    }
  }
  renderPanel();
}
/** The driven joint of a selected member: its own hinge or slide, or that of the part it is seated on without a joint. */
function contactBody(assembly: Assembly, member: Member): Member | null {
  const body = bodyOf(assembly, member.object);
  if (!body || "reason" in body || body.fixed) return null;
  const driven = assembly.members.find((row) => row.object === body.body);
  return driven && drives(driven.joint) ? driven : null;
}
/** "From contact", beside Minimum and Maximum. Disabled, with the reason, when it cannot run. It does not move the joint. */
function fromContactSection(panel: HTMLElement, assembly: Assembly, member: Member, seatedReason: string | null = null): void {
  const driven = contactBody(assembly, member);
  const joint = driven?.joint;
  // A seated spring: its seats set where it stands, so the reason is that sentence, on the button only.
  const block = seatedReason ?? fromContactBlock(joint);
  const actions = make("div", { className: "pose-buttons", "data-pose-from-contact": "" }); panel.append(actions);
  const control = button(actions, "From contact", "from-contact");
  const minBlock = joint && drives(joint) ? slideSideBlock(joint, -1) : null;
  const maxBlock = joint && drives(joint) ? slideSideBlock(joint, 1) : null;
  if (block) cannotRun(control, "From contact", block);
  else {
    const sides = [minBlock ? `Minimum: ${minBlock}` : "", maxBlock ? `Maximum: ${maxBlock}` : ""].filter(Boolean);
    control.dataset.tip = ["Set Minimum and Maximum to the first contact each way. The angle or travel stays put. One Undo.", ...sides].join("\n");
  }
  if (contactBusy) control.disabled = true;
  control.setAttribute("aria-pressed", String(fromContactRunning));
  const said = fromContactNote?.object === member.object ? fromContactNote.text : "";
  const waiting = !said && !block ? [minBlock ? `Minimum: ${minBlock}` : "", maxBlock ? `Maximum: ${maxBlock}` : ""].filter(Boolean).join(" ") : "";
  const line = said || waiting;
  if (line) { const note = addText(panel, "p", line); note.dataset.poseFromContactNote = ""; note.setAttribute("role", "status"); }
}
/** "Until contact", one button for each way, and what the last press found. */
function contactSection(panel: HTMLElement, assembly: Assembly, member: Member): void {
  const body = contactBody(assembly, member);
  if (!body) return;
  const slide = body.joint?.kind === "slide";
  const verb = slide ? "Slide" : "Turn";
  const actions = make("div", { className: "pose-buttons", "data-pose-contact": "" }); panel.append(actions);
  const back = button(actions, "◀ Until contact", "contact-back"), on = button(actions, "Until contact ▶", "contact-on");
  back.setAttribute("aria-label", `${verb} back until contact`); on.setAttribute("aria-label", `${verb} on until contact`);
  const what = body.object === member.object ? `this part's ${slide ? "slide" : "hinge"}` : `the ${slide ? "slide" : "hinge"} it rides on`;
  back.dataset.tip = `${verb} ${what} backwards (${slide ? "against its axis" : "clockwise about its axis"}), with its gear train, until a part it moves first touches another part of the assembly, and stop there. One Undo.`;
  on.dataset.tip = `${verb} ${what} forwards (${slide ? "along its axis" : "anticlockwise about its axis"}), with its gear train, until a part it moves first touches another part of the assembly, and stop there. One Undo.`;
  for (const one of [back, on]) one.disabled = contactBusy;
  if (!contactBusy && contactExact?.object === member.object) {
    const exact = button(actions, "Exact contact", "contact-exact");
    exact.dataset.tip = `Ask the kernel for the exact contact on these curved faces: it checks the solids' common volume, at most ${KERNEL_CHECKS} times (each a boolean of the two solids, so it can take some seconds), and moves the joint to the last pose it calls clear or a touch. One Undo.`;
  }
  const line = contactBusy ? (contactBusyText ?? "Finding contact…") : contactNote?.object === member.object ? contactNote.text : "";
  if (line) { const note = addText(panel, "p", line); note.dataset.poseContactNote = ""; note.setAttribute("role", "status"); }
}
/** KERNEL_CALLS in src/contact.ts, kept here so the panel does not load the solve to draw a tip. */
const KERNEL_CHECKS = 12;
let contactBusyText: string | null = null;
/** The chord a plate part's mesh was made at when the kernel made it (a Model solid or a STEP); none for a mesh file, which is its own triangles. */
function contactChord(part: (typeof state.plate.objects)[number]): number | undefined {
  const solid = !!part.modelTree || !!part.brep || /\.(step|stp)$/i.test(part.fileName);
  return solid ? Math.max(part.stepTolerance || 0, state.stepTolerance || 0) || undefined : undefined;
}
const mmText = (value: number) => `${Math.round(value * 1000) / 1000} mm`;
/** The line under the buttons for a contact found by the shared solve: on curved faces, what the facets can and cannot say. */
function contactLine(answer: ContactAnswer, nameOf: (id: string) => string, at: (value: number) => string, ignored: string): string {
  const pair = answer.pair!, meets = `${nameOf(pair.moving)} meets ${nameOf(pair.other)} at ${at(answer.value)}`;
  const bound = answer.boundMm ?? 0, left = answer.clearanceMm!;
  if (!(bound > 0)) return `${meets}, ${mmText(left)} left.${ignored}`;
  if (answer.marginKept === false) return `${meets}, ${mmText(left)} left between the meshes; their curved faces are meshed to within ${mmText(bound)}, and they already stood that close, so the parts may overlap by up to ${mmText(Math.max(0, bound - left))}.${ignored}`;
  return `${meets}, clear by at most ${mmText(left + bound)}. On curved faces it stops just short, so the parts cannot overlap.${ignored}`;
}
/** A solve off the UI thread; on the UI thread when no worker can be made. */
async function solveContact(job: ContactJob): Promise<ContactJobReply> {
  let worker: Worker;
  try {
    contactWorker ??= new Worker(new URL("../contact-worker.ts", import.meta.url), { type: "module" });
    worker = contactWorker;
  } catch {
    contactWorker = null;
    const { solveContactJob } = await import("../contact-worker.ts");
    return solveContactJob(job);
  }
  return await new Promise<ContactJobReply>((resolve, reject) => {
    const done = (ev: MessageEvent<ContactJobReply>) => { if (ev.data.id !== job.id) return; worker.removeEventListener("message", done); resolve(ev.data); };
    worker.addEventListener("message", done);
    worker.addEventListener("error", () => { worker.terminate(); if (contactWorker === worker) contactWorker = null; reject(new Error("The contact search stopped: press again.")); }, { once: true });
    worker.postMessage(job, job.parts.map((part) => part.positions.buffer as ArrayBuffer));
  });
}
/** The seated springs' numbers a contact search draws them at each pose's length with (docs/plan-spring.md §4). */
function contactSprings(assembly: Assembly): { springs?: [string, SpringParams][] } {
  const rows = (assembly.springs ?? []).flatMap((row) => { const params = springOf(row.spring); return params ? [[row.spring, params] as [string, SpringParams]] : []; });
  return rows.length ? { springs: rows } : {};
}
/** Plate meshes in their CAD frames, up by their seat, as Until contact and From contact hand them to the worker. */
function contactParts(assembly: Assembly): ContactJob["parts"] {
  return assembly.members.flatMap((member) => {
    const part = state.plate.objects.find((item) => item.id === member.object);
    if (!part || part.sourcePos.length < 9) return [];
    const seat = meshSeat(part.bytes) ?? 0, positions = new Float32Array(part.sourcePos);
    if (seat) for (let i = 2; i < positions.length; i += 3) positions[i] += seat;
    const chordMm = contactChord(part);
    return [{ object: part.id, positions, ...(chordMm ? { chordMm } : {}) }];
  });
}
/**
 * Drive the selected part's joint (with its train) until a part it moves first touches another, by the shared solve
 * (src/contact.ts, the same as model_place {until}), and move it there: one Undo. Nothing moves when nothing is met.
 */
async function untilContact(dir: 1 | -1): Promise<void> {
  const row = selected();
  if (!row || contactBusy) return;
  const object = row.member.object, assembly = row.assembly;
  if (!contactBody(assembly, row.member)) return;
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const parts = contactParts(assembly);
  const poses = assembly.members.flatMap((member) => { const pose = poseOf(member.object); return pose ? [[member.object, pose] as [string, Affine]] : []; });
  const job: ContactJob = { id: ++contactJob, assembly: structuredClone(assembly), poses, parts, object, dir, names: assembly.members.map((member) => [member.object, nameOf(member.object)]), ...contactSprings(assembly) };
  contactBusy = true; contactNote = null; contactExact = null; renderPanel();
  let reply: ContactJobReply;
  try {
    reply = await solveContact(job);
  } catch (error) {
    contactBusy = false; contactNote = { object, text: error instanceof Error ? error.message : String(error) }; renderPanel(); return;
  }
  contactBusy = false;
  document.querySelector("#posePanel")?.setAttribute("data-contact-ms", String(Math.round(reply.ms)));
  if (state.stage !== "pose") return;
  const now = liveAssemblies().find((item) => item.id === assembly.id);
  if (!now || JSON.stringify(now) !== JSON.stringify(assembly)) { contactNote = { object, text: "The assembly changed while contact was being found. Press again." }; renderPanel(); return; }
  const answer = reply.answer;
  if ("reason" in answer) { contactNote = { object, text: answer.reason }; renderPanel(); return; }
  const slide = answer.kind === "slide";
  const at = (value: number) => `${Math.round(value * 100) / 100}${slide ? " mm" : "°"}`;
  const ignored = answer.ignored.length ? ` Left out, already crossing where it stood: ${answer.ignored.map((pair) => `${nameOf(pair.moving)} and ${nameOf(pair.other)}`).join("; ")}.` : "";
  if (!answer.contact) {
    contactNote = { object, text: `Nothing met ${slide ? "sliding" : "turning"} ${nameOf(answer.body)} from ${at(answer.searched.from)} to ${at(answer.searched.to)}${answer.searched.limit ? ", where a joint limit stops it" : ""}. Nothing moved.${ignored}` };
    renderPanel(); return;
  }
  const pair = answer.pair!;
  contactNote = { object, text: contactLine(answer, nameOf, at, ignored) };
  // On curved faces of two solids, the desktop app can ask the kernel for the exact contact.
  const solidOf = (id: string) => { const part = state.plate.objects.find((item) => item.id === id); return !!part && contactChord(part) !== undefined; };
  const offer = (answer.boundMm ?? 0) > 0 && fx.isTauri() && solidOf(pair.moving) && solidOf(pair.other);
  const before = structuredClone(assembly);
  // A seated spring that goes solid before the contact stops the joint there, through the shared solver, as
  // model_place {until} does: the line says where it stopped and that the contact was not reached.
  const gated = springTurn(assembly, answer.body, answer.value - answer.from, turnOptions(), springCtx(), { assembly: answer.assembly, angles: answer.angles, clamped: false });
  if ("reason" in gated) { contactNote = { object, text: gated.reason }; renderPanel(); return; }
  if (gated.stopped) contactNote = { object, text: [gated.stopped, `${nameOf(pair.moving)} would touch ${nameOf(pair.other)} at ${at(answer.value)}, past that stop.`, ...gated.lines].join(" ") };
  else if (gated.lines.length) contactNote = { object, text: [contactNote.text, ...gated.lines].join(" ") };
  if (!editAssembly(gated.assembly)) return;
  if (offer && !gated.stopped) { contactExact = { object, before, after: JSON.stringify(liveAssemblies().find((item) => item.id === assembly.id)), answer }; renderPanel(); }
}
/** The palette's From contact, and the Joint panel's button. Opens the Joint tool, then runs the search. */
export function runPoseFromContact(): void {
  if (state.stage !== "pose") return;
  if (!view) showPose();
  if (tool !== "joint") setTool("joint");
  void fromContact();
}
/**
 * Offer Minimum and Maximum from the first contact each way. The joint's angle or travel is not written.
 * One `replaceMember`, so one Ctrl+Z puts both fields back.
 */
async function fromContact(): Promise<void> {
  const row = selected();
  if (!row || contactBusy) return;
  const object = row.member.object, assembly = row.assembly;
  const driven = contactBody(assembly, row.member);
  const joint = driven?.joint;
  const block = fromContactBlock(joint);
  if (!driven || !joint || !drives(joint) || block) {
    fromContactNote = { object, text: block ?? FROM_CONTACT_JOINT };
    renderPanel();
    return;
  }
  const dirs = ([-1, 1] as const).filter((dir) => !slideSideBlock(joint, dir));
  if (!dirs.length) { fromContactNote = { object, text: FROM_CONTACT_NO_LIMIT }; renderPanel(); return; }
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const valueBefore = jointAt(joint);
  const answers = new Map<1 | -1, ContactAnswer | { reason: string }>();
  const times: string[] = [];
  contactBusy = true; fromContactRunning = true; fromContactNote = null; contactBusyText = "Finding limits…"; renderPanel();
  try {
    for (const dir of dirs) {
      const poses = assembly.members.flatMap((member) => { const pose = poseOf(member.object); return pose ? [[member.object, pose] as [string, Affine]] : []; });
      const job: ContactJob = { id: ++contactJob, assembly: structuredClone(assembly), poses, parts: contactParts(assembly), object, dir, names: assembly.members.map((member) => [member.object, nameOf(member.object)]), ...contactSprings(assembly) };
      const reply = await solveContact(job);
      answers.set(dir, reply.answer);
      times.push(`${dir}:${Math.round(reply.ms)}`);
    }
  } catch (error) {
    contactBusy = false; fromContactRunning = false; contactBusyText = null;
    fromContactNote = { object, text: error instanceof Error ? error.message : String(error) };
    renderPanel();
    return;
  }
  contactBusy = false; fromContactRunning = false; contactBusyText = null;
  document.querySelector("#posePanel")?.setAttribute("data-from-contact-ms", times.join(","));
  if (state.stage !== "pose") return;
  const now = liveAssemblies().find((item) => item.id === assembly.id);
  if (!now || JSON.stringify(now) !== JSON.stringify(assembly)) {
    fromContactNote = { object, text: "The assembly changed while contact was being found. Press From contact again." };
    renderPanel();
    return;
  }
  const side = (dir: 1 | -1) => slideSideBlock(joint, dir) ? { kind: "skip" as const } : { kind: "answer" as const, answer: answers.get(dir)! };
  const plan = limitsFromSides(joint, side(-1), side(1), nameOf(driven.object));
  if (!plan.write || jointAt(plan.joint) !== valueBefore) { fromContactNote = { object, text: plan.text }; renderPanel(); return; }
  const checked = readJoint(plan.joint);
  if (!checked || jointAt(checked) !== valueBefore) { fromContactNote = { object, text: "Check the axis, limits and current angle; the joint was not changed." }; renderPanel(); return; }
  const member = now.members.find((item) => item.object === driven.object);
  if (!member) return;
  fromContactNote = { object, text: plan.text };
  replaceMember(now, { ...member, joint: checked });
}
/**
 * "Exact contact": the kernel's contact from the last answer on curved faces (`kernelContact`, the same as model_place
 * {until} over MCP). It asks the kernel for the pair's common volume at the facets' own contact and between, at most
 * KERNEL_CALLS times, and moves the joint to the last pose it calls clear or a touch: one Undo. Nothing moves when it
 * finds none within the budget, and the line says so.
 */
async function exactContact(): Promise<void> {
  const held = contactExact;
  const row = selected();
  if (!held || !row || contactBusy || row.member.object !== held.object) return;
  const object = held.object, answer = held.answer, pair = answer.pair!;
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const live = () => liveAssemblies().find((item) => item.id === held.before.id);
  if (JSON.stringify(live()) !== held.after) { contactExact = null; contactNote = { object, text: "The assembly changed since contact was found. Press Until contact again." }; renderPanel(); return; }
  const [{ kernelContact }, { exactVerdict, meshVolume }, model] = await Promise.all([import("../contact.ts"), import("../interference.ts"), loadModel()]);
  const partOf = (id: string) => state.plate.objects.find((item) => item.id === id);
  const a = partOf(pair.moving), b = partOf(pair.other);
  if (!a || !b) return;
  const volumes: [number, number] = [meshVolume(a.sourcePos), meshVolume(b.sourcePos)];
  const measure = async (value: number): Promise<KernelVerdict | { reason: string }> => {
    const turned = trainTurn(held.before, answer.body, value - answer.from, turnOptions());
    if ("reason" in turned) return { reason: turned.reason };
    // A seated spring is measured as its solid at the length its seats give it there (docs/plan-spring.md §4).
    const sprung = turned.assembly.springs?.length ? solveSprings(turned.assembly, poseOf, springOf) : null;
    const poses = solveAssembly(sprung?.assembly ?? turned.assembly, poseOf).poses;
    const pa = poses.get(a.id), pb = poses.get(b.id);
    if (!pa || !pb) return { reason: "Both parts need a pose in the assembly." };
    const springsAt = new Map((sprung?.springs ?? []).flatMap((row) => { const params = springOf(row.spring); return params ? [[row.spring, { pose: row.worldPose, spring: { params, length: row.length } }] as const] : []; }));
    const volume = await model.commonVolume(a.id, b.id, [pa, pb], springsAt);
    if (typeof volume === "string") return { reason: volume };
    return { verdict: volume === 0 ? "clear" : exactVerdict(volume, volumes), volumeMm3: Math.round(volume * 1000) / 1000 };
  };
  contactBusy = true; contactBusyText = "Asking the kernel…"; renderPanel();
  const started = performance.now();
  let kernel: Awaited<ReturnType<typeof kernelContact>>;
  try {
    kernel = await kernelContact(answer, measure);
  } catch (error) {
    kernel = { reason: error instanceof Error ? error.message : String(error) };
  }
  contactBusy = false; contactBusyText = null;
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (state.stage !== "pose") return;
  if (JSON.stringify(live()) !== held.after) { contactExact = null; contactNote = { object, text: "The assembly changed while the kernel was asked. Press Until contact again." }; renderPanel(); return; }
  contactExact = null;
  if ("reason" in kernel) { contactNote = { object, text: `The kernel could not measure ${nameOf(pair.moving)} and ${nameOf(pair.other)}: ${kernel.reason} Nothing moved.` }; renderPanel(); return; }
  const slide = answer.kind === "slide";
  const at = (value: number) => `${Math.round(value * 100) / 100}${slide ? " mm" : "°"}`;
  const checks = `${kernel.calls} kernel check${kernel.calls === 1 ? "" : "s"}, ${seconds} s`;
  if (!kernel.reached) {
    contactNote = { object, text: `The kernel finds ${kernel.meshAnswer.volumeMm3} mm³ shared at the facets' contact (${at(kernel.meshValue)}) and found no pose it calls clear within ${checks}. Nothing moved: the pose stays at ${at(answer.value)}.` };
    renderPanel(); return;
  }
  const turned = turnWithSprings(held.before, answer.body, kernel.value - answer.from);
  if ("reason" in turned) { contactNote = { object, text: turned.reason }; renderPanel(); return; }
  const there = kernel.at.verdict === "clear" ? "no shared volume" : `${kernel.at.volumeMm3} mm³ shared, a touch`;
  const short = kernel.backedOff > 0 ? `, ${at(kernel.backedOff)} short of the facets' contact` : ", at the facets' own contact";
  contactNote = { object, text: [`${nameOf(pair.moving)} meets ${nameOf(pair.other)} at ${at(kernel.value)} by the kernel: ${there} there${short} (${checks}).`, turned.note].filter(Boolean).join(" ") };
  editAssembly(turned.assembly);
}
/** The assembly's gears where they stand, from each member's Model history. Model fills the trees it holds. */
function assemblyGears(assembly: Assembly, poses: ReadonlyMap<string, Affine>): WorldGear[] {
  return assembly.members.flatMap((member) => {
    const object = state.plate.objects.find((part) => part.id === member.object);
    const tree = object?.modelTree ? modelTrees.get(object.modelTree) : undefined;
    const pose = poses.get(member.object);
    return object && tree && pose ? gearsInTree(tree, pose, object.id, object.name) : [];
  });
}
/** Every plate object that holds gears, at its model pose, in plate order. */
function plateGears(): GearPart[] {
  return state.plate.objects.flatMap((object) => {
    const tree = object.modelTree ? modelTrees.get(object.modelTree) : undefined;
    const pose = modelPoseOf(object);
    const gears = tree ? gearsInTree(tree, pose, object.id, object.name) : [];
    return gears.length ? [{ id: object.id, name: object.name, pose, gears }] : [];
  });
}
/** The Gears section for a selected gear in no assembly: Couple gears makes its train. False when it is no gear. */
function freeGearSection(panel: HTMLElement): boolean {
  const id = state.plate.selectedId;
  const parts = id ? plateGears() : [];
  if (!id || !parts.some((part) => part.id === id) || parts.length < 2) return false;
  addText(panel, "h3", state.plate.objects.find((item) => item.id === id)?.name ?? id);
  addText(panel, "h3", "Gears");
  const list = make("div", { "data-pose-gears": "" }); panel.append(list);
  const notes = gearNotes?.assembly === `free:${id}` ? gearNotes.lines : [];
  for (const line of notes) addText(list, "p", line);
  if (!notes.length) addText(list, "p", "Couple the gears that mesh, so turning one turns its train. Each gear gets a hinge about its own axis.");
  const actions = make("div", { className: "pose-buttons" }); panel.append(actions);
  button(actions, "Couple gears", "couple-gears").dataset.tip = "Find the gears that mesh with this one, give each a hinge about its own axis, and couple them: turning one turns its train at the tooth ratio.";
  return true;
}
/** Gears: the couplings, any locked train, what the last Couple gears said, and its buttons. */
function gearSection(panel: HTMLElement, assembly: Assembly): void {
  // Found gear meshes only: declared couplings are listed under Couplings.
  const couplings = (assembly.couplings ?? []).filter((row) => row.gears);
  const notes = gearNotes?.assembly === assembly.id ? gearNotes.lines : [];
  const made = gearNotes?.assembly === assembly.id ? gearNotes.made ?? [] : [];
  const gears = couplings.length || notes.length || made.length ? null : assemblyGears(assembly, solveAssembly(assembly, poseOf).poses);
  if (!couplings.length && !notes.length && !made.length && (gears?.length ?? 0) < 2) return;
  const list = make("div", { "data-pose-gears": "" }); panel.append(list);
  if (couplings.length) couplingList(list, "Gears", couplings);
  else addText(list, "h3", "Gears");
  // What Couple gears made: the hinges it gave, and the assembly it made.
  for (const line of made) addText(list, "p", line);
  const seen = new Set<string>();
  for (const row of couplings) {
    if (seen.has(row.driver)) continue;
    const train = trainScales(assembly, row.driver);
    for (const id of train.scales.keys()) seen.add(id);
    if (train.locked) addText(list, "p", train.locked.reason);
  }
  for (const line of notes) addText(list, "p", line);
  if (!couplings.length && !notes.length && !made.length) addText(list, "p", "Couple the gears that mesh, so turning one turns its train.");
  const actions = make("div", { className: "pose-buttons" }); panel.append(actions);
  button(actions, "Couple gears", "couple-gears").dataset.tip = "Find the gears that mesh, by the mesh check, and couple them: turning one turns its train at the tooth ratio.";
  if (couplings.length) button(actions, "Uncouple", "uncouple-gears");
}
/**
 * Couplings (docs/plan-coupling-kinds.md): the declared couplings of the assembly, each with Remove, and a form to couple
 * the selected part's joint to another part's: a ratio, a winch, a ratchet (with its click) or a clutch. One Undo each.
 */
function couplingSection(panel: HTMLElement, assembly: Assembly, member: Member): void {
  const declared = (assembly.couplings ?? []).map((row, index) => ({ row, index })).filter(({ row }) => row.kind !== undefined);
  const body = bodyOf(assembly, member.object);
  const moves = !!body && !("reason" in body) && !body.fixed;
  if (!declared.length && !moves) return;
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const box = make("div", { "data-pose-couplings": "" }); panel.append(box);
  if (!declared.length) addText(box, "h3", "Couplings");
  else couplingList(box, "Couplings", declared.map(({ row }) => row)).forEach((line, at) => {
    const { row, index } = declared[at]!;
    const remove = button(line, "", "remove-coupling");
    setHtml(remove, icon(Trash2, 14));
    remove.dataset.index = String(index);
    remove.dataset.tip = "Remove";
    remove.setAttribute("aria-label", `Remove: ${couplingNames(row).join(" and ")}`);
  });
  if (moves) {
    const own = (body as { body: string }).body;
    const draft = coupleDraft;
    const kinds: [CoupleKind, string][] = [["ratio", "Ratio"], ["winch", "Winch: drum and cord"], ["ratchet", "Ratchet: one way only"], ["clutch", "Clutch: can slip"]];
    addText(box, "p", `${nameOf(own)} drives:`, "pose-couple-lead");
    const others = assembly.members.filter((row) => {
      const other = bodyOf(assembly, row.object);
      return row.object !== own && !!other && !("reason" in other) && other.body !== own;
    });
    coupleSelect(box, "Other part", "driven", [["", "Choose a part"], ...others.map((row) => [row.object, nameOf(row.object)] as [string, string])], draft.driven);
    coupleSelect(box, "Kind", "kind", kinds, draft.kind);
    if (draft.kind === "ratio") coupleField(box, "Ratio", "ratio", draft.ratio, "1");
    if (draft.kind === "winch") {
      coupleField(box, "Drum radius mm", "radius", draft.radius, "");
      coupleSelect(box, "Turning the drum forward", "wind", [["in", "winds the cord in"], ["out", "pays the cord out"]], draft.wind);
    }
    if (draft.kind === "ratchet") ratchetFields(box, assembly, member, own);
    if (draft.kind === "clutch") coupleField(box, "Ratio", "ratio", draft.ratio, "1");
    const help: Record<CoupleKind, string> = {
      ratio: "The other part moves this many degrees (or mm on a slide) for each degree (or mm) of this one. Either part can be turned.",
      winch: "This part is the drum. The other part is the load on a slide: it moves the length of cord the drum winds, 2πr for each turn.",
      ratchet: "This part is the ratchet wheel. The other part is what its click is mounted on, or the frame. Turned one way, the wheel carries that part; the other way it runs free. Add the click, seated in a tooth now: the click rides each tooth and drops. A wheel or click made by the built-in Ratchet wheel and Ratchet click gives its numbers itself.",
      clutch: "No torque is computed: the clutch slips only when the other part is held, stuck or turned by itself.",
    };
    addText(box, "p", help[draft.kind], "pose-couple-help");
    const actions = make("div", { className: "pose-buttons" }); box.append(actions);
    const go = button(actions, "Couple", "couple-declared");
    go.dataset.tip = "Couple this part's joint to the other part's, as set above. Turning either then moves the other. One Undo.";
  }
  if (coupleNote?.assembly === assembly.id) { const note = addText(box, "p", coupleNote.text); note.dataset.poseCoupleNote = ""; note.setAttribute("role", "status"); }
}
/** A part's Model tree, where a plugin's stamp is. */
function treeOfPart(id: string) {
  const obj = state.plate.objects.find((part) => part.id === id);
  return obj?.modelTree ? modelTrees.get(obj.modelTree) : undefined;
}
const projectCode = (sha256: string) => session.plugins?.[sha256];
/** The parts of a ratchet coupling as the stamp readers take them. */
function couplingParts(assembly: Assembly, wheel: string, click: string | null): { wheel: CouplingPart; click: CouplingPart | null } {
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const joint = assembly.members.find((row) => row.object === wheel)?.joint;
  return {
    wheel: { name: nameOf(wheel), tree: treeOfPart(wheel), hingeAxis: joint?.kind === "hinge" ? joint.axis : undefined },
    click: click ? { name: nameOf(click), tree: treeOfPart(click), pose: poseOf(click) } : null,
  };
}
/**
 * The ratchet's own fields (docs/plan-clock-parts.md): the free way, the click (those made by Ratchet click for this
 * wheel first, and chosen when the person has not), and the wheel's teeth, tip and root, shown as read from the parts'
 * stamps, with Type them for a wheel made another way. Without a stamp the numbers are typed, as before.
 */
function ratchetFields(box: HTMLElement, assembly: Assembly, member: Member, own: string): void {
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const wheelId = member.object;
  const wheelStamp = ratchetStamp(treeOfPart(wheelId), projectCode, [RATCHET_WHEEL]);
  const { wheel } = couplingParts(assembly, wheelId, null);
  const free = wheelStamp && wheel.hingeAxis ? freeWayOf(wheel.hingeAxis) : null;
  if (free && coupleDraft.freeSet !== "1") coupleDraft = { ...coupleDraft, free: String(free) };
  const clicks = assembly.members.filter((row) => row.joint?.kind === "hinge" && row.parent !== null && row.object !== own && row.object !== wheelId);
  const stamps = new Map(clicks.map((row) => [row.object, ratchetStamp(treeOfPart(row.object), projectCode, [RATCHET_CLICK])] as const));
  const fits = (id: string) => !!stamps.get(id) && (!wheelStamp || clickFits(stamps.get(id)!, wheelStamp.numbers));
  const ordered = [...clicks.filter((row) => fits(row.object)), ...clicks.filter((row) => !fits(row.object))];
  if (!coupleDraft.click && coupleDraft.clickSet !== "1" && ordered[0] && fits(ordered[0].object)) coupleDraft = { ...coupleDraft, click: ordered[0].object };
  const draft = coupleDraft;
  coupleSelect(box, "Runs free turning", "free", [["1", "forward"], ["-1", "back"]], draft.free);
  if (free && draft.freeSet !== "1") addText(box, "p", `As ${wheelStamp!.title} cuts its teeth, ${nameOf(wheelId)} runs free turning ${free === 1 ? "forward" : "back"} on its hinge.`, "pose-couple-help");
  coupleSelect(box, "Click", "click", [["", "None"], ...ordered.map((row) => [row.object, fits(row.object) ? `${nameOf(row.object)} (made for this wheel)` : nameOf(row.object)] as [string, string])], draft.click);
  if (!draft.click) return;
  const parts = couplingParts(assembly, wheelId, draft.click);
  const read = readRatchet(parts.wheel, parts.click, projectCode);
  if (read && !("reason" in read) && draft.manual !== "1") {
    const line = addText(box, "p", `Read from the parts: ${read.said}`, "pose-couple-read");
    line.dataset.poseCoupleRead = read.from;
    const type = button(box, "Type them", "couple-type");
    type.dataset.tip = "Type the wheel's teeth and radii yourself, for a wheel made another way.";
    return;
  }
  if (read && "reason" in read) addText(box, "p", read.reason, "pose-couple-help").dataset.poseCoupleRead = "refused";
  coupleField(box, "Teeth", "teeth", draft.teeth, "");
  coupleField(box, "Tip radius mm", "tip", draft.tip, "");
  coupleField(box, "Root radius mm", "root", draft.root, "");
}
function coupleSelect(parent: HTMLElement, label: string, name: keyof CoupleDraft, options: [string, string][], value: string): void {
  const wrap = make("label", { className: "pose-field" });
  addText(wrap, "span", label);
  const select = make("select", { "data-pose-couple": name, "aria-label": label });
  for (const [key, text] of options) { const option = make("option", { value: key, textContent: text }); select.append(option); }
  select.value = value; wrap.append(select); parent.append(wrap);
}
function coupleField(parent: HTMLElement, label: string, name: keyof CoupleDraft, value: string, placeholder: string): void {
  const wrap = make("label", { className: "pose-field" });
  addText(wrap, "span", label);
  const input = make("input", { type: "number", step: "any", "data-pose-couple": name, value, placeholder, "aria-label": label });
  wrap.append(input); parent.append(wrap);
}
/** Whether the parts give the ratchet's numbers, so the form shows them read. */
function readsRatchet(assembly: Assembly, wheel: string, click: string): boolean {
  const parts = couplingParts(assembly, wheel, click);
  const read = readRatchet(parts.wheel, parts.click, projectCode);
  return !!read && !("reason" in read);
}
/** Couple the selected part's joint to the chosen part's, as the form says: one edit, one Undo. */
function coupleDeclared(): void {
  const row = selected();
  if (!row) return;
  const draft = coupleDraft;
  const say = (text: string) => { coupleNote = { assembly: row.assembly.id, text }; renderPanel(); };
  if (!draft.driven) { say("Choose the other part."); return; }
  const number = (text: string) => (text.trim() === "" ? undefined : Number(text));
  const spec: DeclareSpec = { driver: row.member.object, driven: draft.driven, kind: draft.kind };
  if (draft.kind === "ratio" || draft.kind === "clutch") { const ratio = number(draft.ratio); if (ratio !== undefined) spec.ratio = ratio; else if (draft.kind === "ratio") spec.ratio = 1; }
  if (draft.kind === "winch") { const radius = number(draft.radius); if (radius !== undefined) spec.radius = radius; spec.wind = draft.wind === "out" ? "out" : "in"; }
  if (draft.kind === "ratchet") {
    spec.free = draft.free === "-1" ? -1 : 1;
    if (draft.click) {
      spec.click = draft.click;
      if (draft.manual === "1" || !readsRatchet(row.assembly, row.member.object, draft.click)) for (const key of ["teeth", "tip", "root"] as const) { const value = number(draft[key]); if (value !== undefined) spec[key] = value; }
      const pose = poseOf(draft.click);
      if (pose) spec.clickCentre = applyPose(pose, centre(draft.click));
      // docs/plan-clock-parts.md: what the person did not type is read from the stamps, and a stamped click's hand from
      // its own outline.
      const parts = couplingParts(row.assembly, row.member.object, draft.click);
      const stamped = ratchetFromStamps(parts.wheel, parts.click, { teeth: spec.teeth, tip: spec.tip, root: spec.root, free: spec.free }, projectCode);
      if ("reason" in stamped) { say(stamped.reason); return; }
      Object.assign(spec, stamped.fill);
      if (stamped.clickCentre) spec.clickCentre = stamped.clickCentre;
    }
  }
  for (const value of [spec.ratio, spec.radius, spec.teeth, spec.tip, spec.root]) if (value !== undefined && !Number.isFinite(value)) { say("Enter finite numbers."); return; }
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const next = declareCoupling(row.assembly, solveAssembly(row.assembly, poseOf).poses, spec, nameOf);
  if ("reason" in next) { say(next.reason); return; }
  const made = next.couplings![next.couplings!.length - 1]!;
  coupleNote = { assembly: row.assembly.id, text: `Coupled: ${couplingLine(made)}.` };
  coupleDraft = { ...EMPTY_DRAFT };
  editAssembly(next);
}
/**
 * Couple gears (docs/plan-gear-kinds.md, stage 1): the gears that mesh with `start`'s get a hinge about their own axes
 * where they need one, gears in no assembly get one of their own, and the meshes are coupled. One edit, one Undo.
 */
function coupleGears(start: string): void {
  const live = liveAssemblies();
  const nameOf = (id: string) => state.plate.objects.find((part) => part.id === id)?.name ?? id;
  const prepared = prepareTrain(live, plateGears(), start, poseOf, freshAssemblyId(live));
  if (!prepared.assembly) {
    // Gears whose axes cross say so: bevel gears and worms are not covered (docs/plan-gear-kinds.md, stage 4).
    const crossed = crossedNotes(plateGears().flatMap((part) => part.gears), start);
    gearNotes = { assembly: `free:${start}`, lines: crossed.length ? crossed : ["This gear meshes with no gear of another part that stands in no assembly. The gear card in Model says when two gears mesh."] };
    renderPanel(); return;
  }
  const assembly = prepared.assembly;
  const poses = solveAssembly(assembly, poseOf).poses;
  const gears = assemblyGears(assembly, poses);
  if (gears.length < 2) { gearNotes = { assembly: assembly.id, lines: ["This assembly has fewer than two gears that Model knows: open the gears' parts in Model once, then couple."] }; renderPanel(); return; }
  const found = findCouplings(assembly, gears, poses, nameOf);
  const made = preparedLines(prepared, nameOf);
  // The validator, as the MCP runs it: each train turned through one turn of its first body in 24 steps and every
  // coupled pair asked again by the mesh check. A frame that does not mesh is said; the driver never reads this.
  const coupled = withFound(assembly, found.couplings);
  const checked: string[] = [];
  const seen = new Set<string>();
  for (const row of found.couplings) {
    if (seen.has(row.driver)) continue;
    const train = trainScales(coupled, row.driver);
    for (const id of train.scales.keys()) seen.add(id);
    if (train.locked) continue;
    const sweep = trainCheck(coupled, poseOf, (at) => assemblyGears(coupled, at), row.driver, CHECK_ANGLES);
    const bad = "reason" in sweep ? undefined : sweep.bad[0];
    if (bad) checked.push(`Turned ${Math.round(bad.angle)}°, ${bad.names[0]} and ${bad.names[1]} do not mesh: check where they stand, then couple again.`);
  }
  gearNotes = { assembly: assembly.id, made, lines: [...(found.couplings.length || found.notCoupled.length || made.length ? [] : ["No pair of these gears meshes."]), ...found.notCoupled.map((row) => row.reason), ...checked] };
  noteEdit();
  // The members that joined read their Model numbers in their own frame, as Attach gives them (D2).
  const root = assembly.members.find((member) => member.parent === null)?.object;
  const joined = new Set(prepared.joined.filter((id) => id !== root));
  if (joined.size) state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (joined.has(obj.id) ? { ...obj, frame: "part" as const } : obj)) };
  writeAssembly(withFound(assembly, found.couplings));
  flushEdit();
}
/** The part the last click in the list selected, or null when it was selected already. */
let listPicked: string | null = null;
function panelClick(event: Event): void {
  if ((event.target as Element).closest("[data-pose-material]")) { openMaterialMenu(); return; }
  const target = (event.target as Element).closest<HTMLButtonElement>("[data-pose-action]");
  if (!target) return;
  if (target.dataset.poseAction === "lamp-view") {
    if (state.plate.selectedId) view?.lookFrom(state.plate.selectedId);
    return;
  }
  if (target.dataset.poseAction === "colour-clear") {
    if (target.dataset.poseColourOf) setColour(target.dataset.poseColourOf, null);
    return;
  }
  if (target.dataset.poseAction === "move-by") { runPoseMoveBy(target.dataset.poseMoveBy === "place" ? "place" : "push"); return; }
  if (target.dataset.poseAction === "move-frame") {
    const frame = target.dataset.placeFrame;
    if (frame === "part" || frame === "model") setMoveFrame(frame);
    return;
  }
  if (target.dataset.poseAction === "move-align") {
    const to = document.querySelector<HTMLSelectElement>("#poseAlignTo");
    const how = document.querySelector<HTMLSelectElement>("#poseAlignHow");
    if (to?.value && how && isAlignRelation(how.value)) alignMove(to.value, how.value);
    noteMoveSpringLine();
    return;
  }
  const action = target.dataset.poseAction;
  if (animation && action && !action.startsWith("animation-") && action !== "pose-export" && action !== "spin-stop") stopAnimation();
  if (action === "pose-export") {
    const current = animation;
    const frameIndex = current ? current.clock.frame(performance.now()) : undefined;
    if (current?.clock.playing) {
      current.clock.pause(performance.now());
      stopTicking();
      syncPose();
      renderPanel();
    }
    const title = current ? (current.build ? "Build steps" : animationFiles.find((item) => item.plugin === current.plugin.name)?.title ?? current.plugin.name) : undefined;
    const assemblyId = target.dataset.assembly || current?.assembly || selected()?.assembly.id || liveAssemblies()[0]?.id;
    void import("./pose-export-dialog.ts").then(({ showPoseExport }) => {
      if (state.stage !== "pose") return;
      showPoseExport({ assemblyId, animation: current, animationTitle: title, frameIndex, ...(target.dataset.format === "steps" ? { steps: true } : {}), ...(assemblyId ? { apart: together.known(assemblyId)?.answer } : {}) });
    });
    return;
  }
  if (action === "animation-play") { void playAnimation(); return; }
  if (action === "motion-run") { void startMotion(); return; }
  if (action === "motion-cancel") { cancelMotion("Run cancelled: nothing changed."); return; }
  if (action === "animation-cancel") { cancelPreparation("Animation cancelled."); return; }
  if (action === "animation-save") {
    if (animation && view && sceneShift) {
      const current = animation, poseView = view, shift = sceneShift;
      void import("./pose-animation-save.ts").then(({ showAnimationSave }) => { if (animation === current && state.stage === "pose") showAnimationSave({ current, view: poseView, shift, active: () => animation, isPose: () => state.stage === "pose", sync: syncPose, render: renderPanel }); });
    }
    return;
  }
  if (action === "animation-library") {
    if (animation) {
      const current = animation;
      void import("./pose-animation-keep.ts").then(({ showAnimationKeep }) => {
        if (animation !== current || state.stage !== "pose") return;
        const file = animationFiles.find((item) => item.plugin === current.plugin.name);
        showAnimationKeep({ current, file, done: (id, said) => {
          message = said;
          // The kept plugin starts from the values it was played with, its members' on this assembly included.
          const played = Object.entries(current.plugin.params).filter((entry): entry is [string, string | number | boolean] => ["string", "number", "boolean"].includes(typeof entry[1]));
          animationParameters.set(id, Object.fromEntries(played));
          animationMembers.set(memberKey(id, current.original.id), Object.fromEntries(played.filter((entry): entry is [string, string] => typeof entry[1] === "string")));
          // The keep added its file to the project's plugins: the same project, so the values set here stay.
          animationParameterPlugins = session.plugins;
          void refreshAnimations().then(() => { if (animationFiles.some((item) => item.plugin === id)) { animationChoice = id; renderPanel(); } });
        } });
      });
    }
    return;
  }
  if (action === "animation-stop") { stopAnimation(); message = ""; syncPose(); return; }
  if (action === "animation-keep" && animation) {
    const frame = animation.result.frames[animation.clock.frame(performance.now())];
    const plugin = animation.plugin, assembly = animation.assembly;
    stopAnimation();
    if (frame) {
      session.plugins = { ...(session.plugins ?? {}), [plugin.sha]: plugin.text };
      const prior = session.mcpModel?.animations;
      const kept = prior && typeof prior === "object" && !Array.isArray(prior) ? prior as Record<string, unknown> : {};
      session.mcpModel = { ...(session.mcpModel ?? {}), animations: { ...kept, [plugin.name]: { source: plugin.source, plugin: plugin.name, api: plugin.api, params: plugin.params, assembly } } };
      editAssembly(frame.assembly);
    }
    syncPose(); return;
  }
  if (action === "ungroup" && target.dataset.assembly) {
    message = "Ungrouped. Every part kept where it is.";
    ungroupAssembly(target.dataset.assembly);
    return;
  }
  if (action === "deselect") {
    if (state.plate.selectedId !== null) {
      pickSerial++;
      chainSelected = false;
      listPicked = null;
      linkParent = null;
      loopDraft = null;
      springDraft = null;
      bearingDraft = null;
      clearPlateSelection();
    }
    return;
  }
  if (action === "select" && target.dataset.object) {
    const id = target.dataset.object;
    // A double-click renames the part, and leaves its chain as it was: the second click undoes what the first one did to
    // it. Read here and not from `dblclick`, which a list drawn again by the second click never hears.
    if (tool === "select" && (event as MouseEvent).detail === 2) {
      if (listPicked !== id) pick(id);
      void import("./rename-object.ts").then(({ startRenameObject }) => startRenameObject(id));
      return;
    }
    listPicked = id === state.plate.selectedId ? null : id;
    pick(id);
    return;
  }
  if (action === "select-spring" && target.dataset.springId) { pick(target.dataset.springId); return; }
  if (action === "contact-back" || action === "contact-on") { void untilContact(action === "contact-on" ? 1 : -1); return; }
  if (action === "from-contact") { if (target.getAttribute("aria-disabled") === "true") return; void fromContact(); return; }
  if (action === "contact-exact") { void exactContact(); return; }
  if (action === "couple-declared") { coupleDeclared(); return; }
  if (action === "couple-type") {
    // Type the numbers over those read: the fields start from them.
    const row = selected();
    const parts = row && coupleDraft.click ? couplingParts(row.assembly, row.member.object, coupleDraft.click) : null;
    const read = parts ? readRatchet(parts.wheel, parts.click, projectCode) : null;
    const numbers = read && !("reason" in read) ? read.numbers : null;
    coupleDraft = { ...coupleDraft, manual: "1", ...(numbers ? { teeth: String(numbers.teeth), tip: String(numbers.tip), root: String(numbers.root) } : {}) };
    renderPanel();
    return;
  }
  if (action === "remove-coupling") {
    const row = selected(), index = Number(target.dataset.index);
    const gone = row?.assembly.couplings?.[index];
    if (!row || !gone || gone.kind === undefined) return;
    coupleNote = { assembly: row.assembly.id, text: `Removed: ${couplingLine(gone)}.` };
    editAssembly(withCouplings(row.assembly, row.assembly.couplings!.filter((_, at) => at !== index)));
    return;
  }
  if (action === "undo") { undoUserEdit(); syncPose(); return; }
  if (action === "redo") { redoUserEdit(); syncPose(); return; }
  if (action === "couple-gears" || action === "uncouple-gears") {
    const row = selected();
    if (action === "couple-gears") { if (state.plate.selectedId) coupleGears(state.plate.selectedId); }
    else if (row) { gearNotes = null; editAssembly(withFound(row.assembly, undefined)); }
    return;
  }
  if (action === "loop-arm") {
    const arm = target.dataset.loopArm === "b" ? "b" : "a";
    const armed = selected();
    if (!armed) { message = LOOP_EMPTY; renderPanel(); return; }
    const draft = loopDraftFor(armed.member.object);
    loopDraft = { ...draft, arm: draft.arm === arm ? null : arm };
    // One pick waits at a time: arming a loop point stops waiting for a spring seat.
    if (loopDraft.arm && springDraft?.end) springDraft = { ...springDraft, end: null };
    message = loopDraft.arm === "a" ? "Click a point on this part." : loopDraft.arm === "b" ? "Click a point on the other part." : "";
    renderPanel();
    return;
  }
  if (action === "plant") { runPosePlant(); return; }
  if (action === "close-loop") {
    const reason = loopReason(selected()?.member.object ?? null);
    if (reason) { message = reason; renderPanel(); return; }
    commitLoop();
    return;
  }
  if (action === "remove-fit") {
    const row = selected();
    if (row && target.dataset.fitWith) setFit(row.member.object, target.dataset.fitWith, null);
    return;
  }
  if (action === "remove-loop") {
    const id = target.dataset.loopId;
    if (id) dropLoop(id);
    return;
  }
  if (action === "seat-spring") { runPoseSeatSpring(); return; }
  if (action === "spring-end") {
    const end = target.dataset.springEnd === "to" ? "to" : "from";
    const id = state.plate.selectedId;
    if (!id || !springOf(id)) { message = "Select a spring part."; renderPanel(); return; }
    const draft = springDraftFor(id);
    springDraft = { ...draft, end: draft.end === end ? null : end };
    if (springDraft.end && loopDraft?.arm) loopDraft = { ...loopDraft, arm: null };
    message = springDraft.end === "from" ? "Click the first seat on a part." : springDraft.end === "to" ? "Click the second seat on another part." : "";
    renderPanel();
    return;
  }
  if (action === "commit-spring-seat") { commitSpringSeat(); return; }
  if (action === "remove-spring-seats") { dropSpringSeat(); return; }
  if (action === "seat-bearing") { runPoseSeatBearing(); return; }
  if (action === "bearing-pick-inner") {
    const id = state.plate.selectedId;
    if (!id || bearingSeatCommandReason(id)) { message = bearingSeatCommandReason(id) ?? "Select a bearing part."; renderPanel(); return; }
    const draft = bearingDraftFor(id);
    bearingDraft = { ...draft, picking: !draft.picking };
    message = bearingDraft.picking ? "Click the shaft or gear on the bearing's bore." : "";
    renderPanel();
    return;
  }
  if (action === "commit-bearing-seat") { commitBearingSeat(); return; }
  if (action === "remove-bearing-seat") { dropBearingSeat(); return; }
  if (action === "bearing-make-hinge") { makeBearingHinge(); return; }
  if (action === "spin") { void runPoseSpin(); return; }
  if (action === "spin-stop") { stopAnimation(); message = ""; syncPose(); renderPanel(); return; }
  const row = selected(); if (!row || (action !== "rest" && action !== "make-rest")) return;
  const ids = poseChain([row.assembly], row.member.object);
  // A root that turns on the plate goes back to rest with its train. Its zero stays: the parts hinged on it keep their
  // couplings by it (couplingSeat), so Make rest leaves a root as it is.
  if (action === "rest" && turnsOnPlate(row.member)) ids.add(row.member.object);
  let assembly = row.assembly;
  for (const member of assembly.members) {
    if (!ids.has(member.object) || !member.joint) continue;
    let updated: Member = member;
    if (action === "rest" && drives(member.joint)) {
      // Through its gear train, if it has one: the train follows the gear (or the rack) back to rest.
      const live = assembly.members.find((row) => row.object === member.object)!;
      const result = turnWithSprings(assembly, member.object, -jointAt(live.joint));
      if ("reason" in result) { message = result.reason; renderPanel(); return; }
      assembly = result.assembly;
      if (result.note) message = result.note;
      continue;
    } else if (action === "make-rest") {
      // A slide keeps its zero: its couplings are seated by it (couplingSeat), as a root's hinge's are.
      if (member.joint.kind === "slide") continue;
      const joint = member.joint.kind === "hinge" ? { ...member.joint, angle: 0 } : { ...member.joint, rest: rotationQuaternion(memberPose(member).m) };
      // Limits are relative to rest; translate them with the hinge's zero point.
      if (joint.kind === "hinge" && member.joint.kind === "hinge") {
        const old = member.joint.angle ?? 0;
        if (joint.min !== undefined) joint.min -= old;
        if (joint.max !== undefined) joint.max -= old;
      }
      updated = { ...member, joint };
    }
    const next = withMember(assembly, updated); if (!("reason" in next)) assembly = next;
  }
  editAssembly(assembly);
}
/** The selected part's look: a part of glass is drawn see-through, here and in renders. Drawing only; the slice never reads it. */
function glassCard(panel: HTMLElement): void {
  const part = state.plate.objects.find((item) => item.id === state.plate.selectedId);
  // The material glass says it now. The switch stays for a part that has it, from an older file or a recipe.
  if (!part?.glass) return;
  const label = make("label", { className: "pose-field pose-glass" });
  addText(label, "span", "Glass");
  const input = make("input", { type: "checkbox", "data-pose-glass": part.id, checked: part.glass === true, "aria-label": `Glass: ${part.name}` });
  label.dataset.tip = "Draw this part see-through, here and in renders and animation frames, as a part of glass looks. Its outline stays. The print is not changed.";
  label.append(input); panel.append(label);
}
/**
 * The selected part's colour (docs/plan-kicad-parts.md D1, D4): a swatch and Clear. Pose, renders, animation frames and
 * every export use it; the print does not. With nothing selected it is shown disabled, with the reason in its tip.
 */
function colourCard(panel: HTMLElement): void {
  const part = state.plate.objects.find((item) => item.id === state.plate.selectedId);
  const row = make("div", { className: "pose-field pose-colour" });
  addText(row, "span", "Colour");
  const controls = make("div", { className: "pose-colour-controls" });
  const input = make("input", {
    type: "color", "data-pose-colour": part?.id ?? "", value: plateColours(state.plate.objects, liveAssemblies()).get(part?.id ?? "") ?? themeColors().context,
    disabled: !part, "aria-label": part ? `Colour: ${part.name}` : "Colour",
  });
  if (part && !part.color) input.dataset.poseColourNone = "true";
  const clear = button(controls, "Clear", "colour-clear");
  clear.dataset.poseColourOf = part?.id ?? "";
  clear.disabled = !part?.color;
  clear.setAttribute("aria-label", part ? `Clear the colour of ${part.name}` : "Clear the colour");
  clear.dataset.tip = !part ? "Select a part." : part.color ? "Take the colour away: the part goes back to its place in the palette, here and in renders and files." : "This part has no colour of its own.";
  controls.prepend(input);
  row.dataset.tip = !part ? "Select a part." : "The part's colour: drawn here, in renders and animation frames, and written into every STEP, glb, 3MF and OBJ. The print is not changed.";
  row.append(controls); panel.append(row);
}
function glowCard(panel: HTMLElement): void {
  const part = state.plate.objects.find((item) => item.id === state.plate.selectedId);
  const row = make("label", { className: "pose-field" });
  addText(row, "span", "Glow");
  const input = make("input", {
    type: "number", min: "0", max: String(MAX_GLOW), step: "any", value: String(part?.glow ?? 0), "data-pose-glow": part?.id ?? "", disabled: !part,
    "aria-label": part ? `Glow: ${part.name}` : "Glow",
  });
  row.dataset.tip = part
    ? `Emit light in this part’s colour in Raytrace Studio and Live RT. Set the strength from 0 (off) to ${MAX_GLOW}. Printing stays the same.`
    : "Select a part.";
  row.append(input);
  panel.append(row);
  if (!part?.glow || state.plate.objects.length < 2) return;
  const look = button(panel, "Look from this lamp", "lamp-view");
  look.dataset.tip = "Move the camera to the lamp. What you see from there is what it lights; the rest is in shadow.";
}

/** One Undo step: the part's colour, `#rrggbb`, or none. */
function setColour(id: string, color: string | null): void {
  const part = state.plate.objects.find((item) => item.id === id);
  if (!part || (part.color ?? null) === color) return;
  noteEdit();
  state.plate = withColor(state.plate, [id], color);
  markProjectDirty();
  flushEdit();
  syncPose();
}
/** One Undo step: the part's glass flag, on or off. */
function setGlass(id: string, on: boolean): void {
  const part = state.plate.objects.find((item) => item.id === id);
  if (!part || (part.glass === true) === on) return;
  noteEdit();
  state.plate = { ...state.plate, objects: state.plate.objects.map((item) => {
    if (item.id !== id) return item;
    const { glass: _was, ...rest } = item;
    return on ? { ...rest, glass: true as const } : rest;
  }) };
  markProjectDirty();
  flushEdit();
  syncPose();
}
function panelChange(event: Event): void {
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  if (input.dataset.poseGlass && input instanceof HTMLInputElement) {
    setGlass(input.dataset.poseGlass, input.checked);
    return;
  }
  if (input.dataset.poseGlow && input instanceof HTMLInputElement) {
    const glow = input.valueAsNumber;
    if (!isGlow(glow)) {
      message = GLOW_REFUSAL;
      renderPanel();
      return;
    }
    const plate = withGlow(state.plate, input.dataset.poseGlow, glow);
    if (plate === state.plate) return;
    noteEdit();
    state.plate = plate;
    markProjectDirty();
    flushEdit();
    message = "";
    syncPose();
    return;
  }
  if (input.dataset.poseColour && input instanceof HTMLInputElement) {
    const color = readPartColour(input.value);
    if (color) setColour(input.dataset.poseColour, color);
    return;
  }
  if (input.id.startsWith("poseMove") && input instanceof HTMLInputElement && input.type === "number") {
    moveFieldChanged(input);
    noteMoveSpringLine();
    return;
  }
  if (input.id === "poseSettleOn" && input instanceof HTMLInputElement) {
    poseSettleChanged(input.checked);
    return;
  }
  if (input.id === "poseAlignTo" && input instanceof HTMLSelectElement) {
    highlightAlign(input.value);
    return;
  }
  if (input.dataset.poseAnimation === "choice") { stopAnimation(); cancelPreparation(""); animationChoice = input.value; syncPose(); return; }
  if (input.dataset.poseAnimationMember) {
    const assembly = selected()?.assembly;
    if (!assembly) return;
    const key = memberKey(animationChoice, assembly.id);
    animationMembers.set(key, { ...animationMembers.get(key), [input.dataset.poseAnimationMember]: input.value });
    message = ""; stopAnimation(); cancelPreparation(""); syncPose(); return;
  }
  if (input.dataset.poseAnimationParam) {
    const name = input.dataset.poseAnimationParam, previous = animationParameters.get(animationChoice) ?? {};
    const value = input instanceof HTMLInputElement && input.type === "checkbox" ? input.checked : input instanceof HTMLInputElement && input.type === "number" ? Number(input.value) : input.value;
    if (typeof value === "number" && (!Number.isFinite(value) || input.value.trim() === "")) { message = "Enter a finite animation parameter."; renderPanel(); return; }
    animationParameters.set(animationChoice, { ...previous, [name]: value }); stopAnimation(); cancelPreparation(""); syncPose(); return;
  }
  const motionKey = input.dataset.poseMotion as keyof MotionDraft | undefined;
  if (motionKey && motionDraft) {
    motionDraft = { ...motionDraft, [motionKey]: input.value } as MotionDraft;
    // A choice that changes which fields show draws the panel again; a typed number waits for Run.
    if (motionKey === "wheel" || motionKey === "kind") renderPanel();
    return;
  }
  if (input.hasAttribute("data-pose-bearing-inner") && input instanceof HTMLSelectElement) {
    const id = state.plate.selectedId;
    if (id) {
      const draft = bearingDraftFor(id);
      bearingDraft = { ...draft, inner: input.value || null, picking: false };
    }
    return;
  }
  if (input.hasAttribute("data-pose-bearing-mu") && input instanceof HTMLInputElement) {
    const id = state.plate.selectedId;
    if (id) {
      const draft = bearingDraftFor(id);
      bearingDraft = { ...draft, frictionMu: input.value };
    }
    return;
  }
  if (input.hasAttribute("data-pose-spin-rpm") && input instanceof HTMLInputElement) {
    const v = Number(input.value);
    if (Number.isFinite(v) && Math.abs(v) > 1e-6) spinRpm = v;
    return;
  }

  const couple = input.dataset.poseCouple as keyof CoupleDraft | undefined;
  if (couple) {
    // A new kind starts its numbers afresh: a ratio typed for one kind means something else in another.
    if (couple === "kind" && input.value === coupleDraft.kind) return;
    coupleDraft = couple === "kind" ? { ...EMPTY_DRAFT, driven: coupleDraft.driven, kind: input.value as CoupleKind } : { ...coupleDraft, [couple]: input.value, ...(couple === "free" ? { freeSet: "1" } : couple === "click" ? { clickSet: "1", manual: "" } : {}) } as CoupleDraft;
    // A choice that changes which fields the form shows draws it again; a typed number waits for Couple.
    if (couple === "kind" || couple === "click" || couple === "driven" || couple === "free") { coupleNote = null; renderPanel(); }
    return;
  }
  const loopKey = input.dataset.poseLoop;
  if (loopKey && loopDraft) {
    if (loopKey === "kind") { loopDraft = { ...loopDraft, kind: input.value === "line" ? "line" : "pin" }; renderPanel(); return; }
    const index = "xyz".indexOf(loopKey);
    if (index >= 0) {
      const typed: [string, string, string] = [...loopDraft.typed];
      typed[index] = input.value;
      loopDraft = { ...loopDraft, typed };
      renderPanel();
    }
    return;
  }
  const name = input.dataset.poseField;
  if (name && animation) stopAnimation();
  const row = selected(); if (!name || !row || (!row.member.parent && name !== "kind" && !turnsOnPlate(row.member))) return;
  message = "";
  if (name === "kind" && input.getAttribute("aria-disabled") === "true") { message = input.title; renderPanel(); return; }
  if (name === "kind") {
    const kind = input.value;
    const pivot = row.member.joint?.pivot ?? [0, 0, 0];
    const joint: Joint | undefined = kind === "hinge" ? { kind, pivot, axis: [0, 0, 1], angle: 0 } : kind === "slide" ? { kind, pivot, axis: [1, 0, 0], travel: 0 } : kind === "ball" ? { kind, pivot, rest: rotationQuaternion(memberPose(row.member).m) } : undefined;
    const { joint: _joint, held: _held, ...plain } = row.member;
    let next: Member = joint ? { ...plain, joint } : kind === "held" ? { ...plain, held: true } : plain;
    if (!row.member.parent) {
      // A root that turns on the plate holds its pose in its offset and turn; a fixed one stands at its model pose.
      const pose = poseOf(row.member.object);
      if (joint && pose && Math.abs(poseScale(pose) - 1) > 1e-9) { message = "This part is scaled in model space, so it cannot turn on the plate."; renderPanel(); return; }
      next = joint && pose ? { ...next, ...(turnsOnPlate(row.member) ? {} : memberFields(pose)) } : { ...next, offset: [0, 0, 0], turn: [0, 0, 0] };
    }
    let baseAssembly = row.assembly;
    if (joint && springSeatOf(baseAssembly, row.member.object)) {
      const dropped = removeSpringSeats(baseAssembly, row.member.object, loopNames);
      if (!("reason" in dropped)) {
        baseAssembly = dropped.assembly;
        springDraft = null;
        message = `${loopNames(row.member.object)}'s seats were removed: a spring with a joint has no seats.`;
      }
    }
    replaceMember(baseAssembly, next);
    return;
  }
  const old = row.member.joint; if (!old) return;
  const optional = name === "min" || name === "max" || name === "cone";
  const value = input.value.trim() === "" && optional ? undefined : Number(input.value);
  if ((value === undefined && !optional) || (value !== undefined && (!Number.isFinite(value) || input.value.trim() === ""))) { message = "Enter a finite number."; renderPanel(); return; }
  if (name === "travel" && old.kind === "slide") {
    const next = turnWithSprings(row.assembly, row.member.object, value! - (old.travel ?? 0));
    if ("reason" in next) { message = next.reason; renderPanel(); return; }
    message = next.note;
    editAssembly(next.assembly); return;
  }
  if (name === "angle" && old.kind === "hinge") {
    angleFlash = { object: row.member.object, from: old.angle ?? 0 };
    const next = turnWithSprings(row.assembly, row.member.object, value! - (old.angle ?? 0));
    if ("reason" in next) { message = next.reason; renderPanel(); return; }
    message = next.note;
    editAssembly(next.assembly); return;
  }
  const raw = structuredClone(old) as Joint;
  if (name.startsWith("pivot")) raw.pivot[Number(name.slice(-1))] = value!;
  else if (name.startsWith("axis") && (raw.kind === "hinge" || raw.kind === "slide")) raw.axis[Number(name.slice(-1))] = value!;
  else if ((name === "min" || name === "max") && (raw.kind === "hinge" || raw.kind === "slide")) { if (value === undefined) delete raw[name]; else raw[name] = value; }
  else if (name === "cone" && raw.kind === "ball") { if (value === undefined) delete raw.cone; else raw.cone = value; }
  const checked = readJoint(raw);
  if (!checked) { message = "Check the axis, limits and current angle; the joint was not changed."; renderPanel(); return; }
  replaceMember(row.assembly, { ...row.member, joint: checked });
}
