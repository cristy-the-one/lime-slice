import { BRIDGE_RESEND, bridgeFitChanges, bridgeRest, foldBridge, bridgeBaseline, bridgeHasPlateUpdate, bridgeMergeAssemblies, bridgeModelPoseChanges, bridgeConflict, bridgeDrifted, bridgeHistories, bridgeHistoryKept, bridgeHistoryRelation, bridgeHoldReason, bridgeHolds, bridgeOverrides, bridgeParkNew, bridgePlateKey, bridgeWithPlaces, bridgeSavedRoot, bridgeShapeChanges, bridgeSwapLabel, type BridgeHistoryShape, bridgeHumanChanges, bridgeIsNew, bridgeMerge, bridgeNextBaseline, bridgePreserveHuman, bridgeProtectedModel, bridgeServerBaseline, bridgeSettings, bridgeTouched, decodeBridgeHistory, mirrorPlate, parkBridge, releaseBridge, type BridgeMessage, type BridgePlateRow, type BridgeSeen, type MirrorObject } from "./bridge.ts";
import { ID_MATRIX, rotZ, type Mat3 } from "./mesh-place.ts";
import { parkClear } from "./plate.ts";
import { check, done } from "./test-kit.ts";

const triangle = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
const mesh = (name: string) => ({
  fileName: name,
  bytesB64: Buffer.from(`solid ${name}`).toString("base64"),
  positionsB64: Buffer.from(triangle.buffer).toString("base64"),
  seatMm: 1.5,
});
const row = (object: string, hash: string, x = 0, orient: Mat3 = [...ID_MATRIX]): BridgePlateRow => ({
  object,
  name: object,
  scalePercent: 100,
  centered: false,
  offset: { x, y: 0, z: 0 },
  orient,
  meshHash: hash,
});
const mine: MirrorObject<string> = {
  id: "obj-1",
  name: "mine",
  scalePercent: 100,
  centered: true,
  offset: { x: 0, y: 0, z: 0 },
  orient: [...ID_MATRIX],
  meshHash: "own",
  extra: "desktop paint",
};
const start: BridgeSeen = { session: "", seq: 0 };

const added = mirrorPlate([mine], {
  tool: "solid_new",
  session: "s1",
  seq: 1,
  ok: true,
  objectId: "obj_1",
  plate: [row("obj_1", "h1")],
  meshes: { h1: mesh("sphere.step") },
}, start);
const fresh = added.plate.find((obj) => obj.id === "obj_1");
check("a new server object arrives with its mesh", added.applied && fresh?.mesh?.source.length === 9 && fresh.mesh.fileName === "sphere.step" && fresh.mesh.seatMm === 1.5);
check("the desktop's own object stays", added.plate[0]?.id === "obj-1" && added.plate[0].extra === "desktop paint");
// The selection is the person's: a snapshot never names one (it selected MCP's part until 2026-12-02).
check("the new object is the server's, and the snapshot selects nothing", added.owned.has("obj_1") && !added.owned.has("obj-1") && !("selectId" in added));

const placed = mirrorPlate(added.plate, {
  tool: "object_place",
  session: "s1",
  seq: 2,
  ok: true,
  objectId: "obj_1",
  plate: [row("obj_1", "h1", 12, [...rotZ(90)])],
}, added.seen, added.owned);
const moved = placed.plate.find((obj) => obj.id === "obj_1");
check("a place copies the resulting pose and keeps the mesh", placed.applied && moved?.offset.x === 12 && moved.orient[1] !== 0 && moved.mesh === undefined);

const baseline = bridgeBaseline(placed.plate, placed.owned);
const humanMoved = placed.plate.map((obj) => obj.id === "obj_1" ? { ...obj, offset: { ...obj.offset, x: 19 } } : obj);
const humanSummary = bridgeHumanChanges(humanMoved, baseline);
check("the assistant can inspect the human's changed pose", humanSummary.length === 1 && (humanSummary[0]?.offset as { x: number }).x === 19 && humanSummary[0]?.meshChanged === false);
check("a removed mirrored part is visible in human changes", bridgeHumanChanges([], baseline)[0]?.removed === true);
const incoming: BridgeMessage = { tool: "object_place", session: "s1", seq: 3, ok: true, plate: [row("obj_1", "h1", 25)] };
const protectedPlate = placed.plate.map((obj) => obj.id === "obj_1" ? { ...obj, extra: "model" } : obj);
check("a mesh replacement cannot overwrite an editable desktop Model tree", bridgeProtectedModel(protectedPlate, { ...incoming, tool: "model_commit", plate: [row("obj_1", "new-mesh")] }, placed.seen, placed.owned, (extra) => extra === "model") === "obj_1");
check("a remote removal cannot discard an editable desktop Model tree", bridgeProtectedModel(protectedPlate, { ...incoming, tool: "object_remove", plate: [] }, placed.seen, placed.owned, (extra) => extra === "model") === "obj_1");
check("a new server does not claim an unlisted desktop Model tree", bridgeProtectedModel(protectedPlate, { ...incoming, session: "s2", tool: "plate_sync", plate: [] }, placed.seen, placed.owned, (extra) => extra === "model") === null);
check("a placement that keeps the mesh does not block an editable desktop Model tree", bridgeProtectedModel(protectedPlate, incoming, placed.seen, placed.owned, (extra) => extra === "model") === null);
check("a concurrent desktop move is detected before a snapshot can overwrite it", bridgeConflict(humanMoved, incoming, placed.seen, baseline) === "obj_1");
const unchangedRemote = { ...incoming, plate: [row("obj_1", "h1", 12, [...rotZ(90)])] };
check("a desktop move does not conflict with an unchanged server row", bridgeConflict(humanMoved, unchangedRemote, placed.seen, baseline) === null);
const preserved = mirrorPlate(humanMoved, bridgePreserveHuman(humanMoved, unchangedRemote, placed.seen, baseline), placed.seen, placed.owned);
check("a desktop move survives an unchanged server snapshot", preserved.plate.find((obj) => obj.id === "obj_1")?.offset.x === 19);
check("the baseline still records the server's pose", bridgeServerBaseline(unchangedRemote).get("obj_1")?.offset.x === 12);
const twoObjects = [...placed.plate, { ...mine, id: "obj_2", name: "obj_2", centered: false, meshHash: "h2" }];
const twoOwned = new Set(["obj_1", "obj_2"]);
const twoBaseline = bridgeBaseline(twoObjects, twoOwned);
const humanFirst = twoObjects.map((obj) => obj.id === "obj_1" ? { ...obj, offset: { ...obj.offset, x: 19 } } : obj);
const remoteSecond: BridgeMessage = { ...incoming, plate: [row("obj_1", "h1", 12, [...rotZ(90)]), row("obj_2", "h2", 30)] };
check("independent human and assistant changes do not conflict", bridgeConflict(humanFirst, remoteSecond, placed.seen, twoBaseline) === null);
const combined = mirrorPlate(humanFirst, bridgePreserveHuman(humanFirst, remoteSecond, placed.seen, twoBaseline), placed.seen, twoOwned);
check("independent changes to two parts both survive", combined.plate.find((obj) => obj.id === "obj_1")?.offset.x === 19 && combined.plate.find((obj) => obj.id === "obj_2")?.offset.x === 30);
const laterConflict = { ...remoteSecond, seq: 4, plate: [row("obj_1", "h1", 25), row("obj_2", "h2", 30)] };
check("a later change to the human-edited part still conflicts", bridgeConflict(combined.plate, laterConflict, combined.seen, bridgeServerBaseline(remoteSecond)) === "obj_1");
check("an unmodified desktop accepts the assistant's change", bridgeConflict(placed.plate, incoming, placed.seen, baseline) === null);
check("a desktop deletion is protected", bridgeConflict(placed.plate.filter((obj) => obj.id !== "obj_1"), incoming, placed.seen, baseline) === "obj_1");

const stale = mirrorPlate(placed.plate, { tool: "object_place", session: "s1", seq: 2, ok: true, plate: [] }, placed.seen, placed.owned);
check("an older message changes nothing", !stale.applied && stale.plate.length === 2);

const gap = mirrorPlate(placed.plate, {
  tool: "plate_undo",
  session: "s1",
  seq: 9,
  ok: true,
  plate: [row("obj_1", "h1", 3)],
}, placed.seen, placed.owned);
check("a skipped sequence still applies the snapshot", gap.applied && gap.seen.seq === 9 && gap.plate.find((obj) => obj.id === "obj_1")?.offset.x === 3);

const unsent = mirrorPlate(gap.plate, {
  tool: "model_commit",
  session: "s1",
  seq: 10,
  ok: true,
  commit: { object: "obj_1", meshHash: "h2" },
  plate: [row("obj_1", "h2")],
}, gap.seen, gap.owned);
check("a mesh that never arrived leaves the plate and asks again", unsent.missing === BRIDGE_RESEND && !unsent.applied && unsent.seen.seq === 9 && unsent.plate.length === 2);

const committed = mirrorPlate(gap.plate, {
  tool: "model_commit",
  session: "s1",
  seq: 11,
  ok: true,
  commit: { object: "obj_1", meshHash: "h2" },
  plate: [row("obj_1", "h2")],
  meshes: { h2: mesh("sphere.step") },
}, gap.seen, gap.owned);
check("a commit replaces the mesh", committed.applied && committed.plate.find((obj) => obj.id === "obj_1")?.meshHash === "h2" && committed.plate.find((obj) => obj.id === "obj_1")?.mesh !== undefined);

const removed = mirrorPlate(committed.plate, { tool: "object_remove", session: "s1", seq: 12, ok: true, plate: [] }, committed.seen, committed.owned);
check("remove drops the server's object and nothing else", removed.applied && removed.plate.length === 1 && removed.plate[0]?.id === "obj-1");

const restarted = mirrorPlate(committed.plate, { tool: "project_create", session: "s2", seq: 1, ok: true, plate: [] }, committed.seen, committed.owned);
check("a new server keeps what the old one sent, as the desktop's", restarted.applied && restarted.plate.length === 2 && restarted.owned.size === 0 && restarted.seen.session === "s2");

const shared = mirrorPlate([{ ...mine, id: "obj_1", meshHash: "h1" }], {
  tool: "object_place",
  session: "s1",
  seq: 1,
  ok: true,
  plate: [row("obj_1", "h1", 7)],
}, start);
check("an object both opened from one project is moved, not copied", shared.applied && shared.plate.length === 1 && shared.plate[0]?.offset.x === 7 && shared.plate[0].extra === "desktop paint");

const failedTool = mirrorPlate(committed.plate, { tool: "object_place", session: "s1", seq: 13, ok: false, plate: [] }, committed.seen, committed.owned);
check("a refused tool moves the sequence and leaves the plate", failedTool.applied && failedTool.seen.seq === 13 && failedTool.plate.length === 2);

check("a settings mirror reads the result", bridgeSettings({ tool: "settings_apply", ok: true, settings: { layerHeight: 0.28 } })?.layerHeight === 0.28);
check("a plate tool has no settings", bridgeSettings({ tool: "object_place", ok: true }) === null);
check("a new session is always new", bridgeIsNew({ session: "a", seq: 50 }, { session: "b", seq: 1 }));

let queued: BridgeMessage[] = [];
const duringDrag: BridgeMessage = { tool: "object_place", session: "s1", seq: 3, ok: true, plate: [] };
for (let i = 0; i < 20; i += 1) queued = parkBridge(queued, duringDrag);
let heldAll = true;
for (let i = 0; i < 20; i += 1) {
  const held = releaseBridge(queued, "dragging");
  heldAll = heldAll && held.ready.length === 0 && held.waiting.length === 20;
  queued = held.waiting;
}
check("a mirror during a drag stays queued", heldAll);
const after = releaseBridge(queued, "");
check("the queued mirrors apply after the drag", after.ready.length === 20 && after.waiting.length === 0);

// The desktop keeps one queue and empties it in place after a release. The ready list must survive that.
const live: BridgeMessage[] = [duringDrag, duringDrag];
const freed = releaseBridge(live, "");
live.splice(0, live.length, ...freed.waiting);
check("emptying the queue in place keeps what was released", freed.ready.length === 2);

const savedHistory = { tree: { nodes: [{ id: 0, parent: null, op: null, fingerprint: null }], current: 0, committed: 0, nextId: 1, rootStep: { name: "root.step", bytesBase64: "YWJj", byteLength: 3, hash: "test" } }, brepB64: "ZGVm" } satisfies NonNullable<BridgeMessage["modelHistories"]>[string];
const decodedHistory = decodeBridgeHistory(savedHistory);
check("a self-contained history and solid are decoded", !!decodedHistory && !!decodedHistory.tree.rootStep && new TextDecoder().decode(decodedHistory.tree.rootStep.bytes) === "abc" && new TextDecoder().decode(decodedHistory.brep) === "def");
check("a truncated root is refused", decodeBridgeHistory({ ...savedHistory, tree: { ...savedHistory.tree, rootStep: { name: "root.step", bytesBase64: "YWJj", byteLength: 4, hash: "test" } } }) === null);
check("histories with linked split pieces are refused", decodeBridgeHistory({ ...savedHistory, tree: { ...savedHistory.tree, nodes: [{ ...savedHistory.tree.nodes[0]!, piece: "other" }] } }) === null);

// --- A part cut with another part (found 2026-12-26 on a theatre of 181 parts: each such part was a mesh in the window).
// Its history comes only with every history its joins take a tool from.
{
  type Sent = NonNullable<BridgeMessage["modelHistories"]>[string];
  const box = { primitive: "box", origin: [0, 0, 0], size: [20, 20, 10], radius: 0, height: 0, turn: [0, 0, 0] };
  const joinTo = (id: number, tool: string) => ({ id, parent: id - 1, op: { kind: "join", op: "cut", tool: { object: tool, node: 0, name: tool }, relative: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }, keepTool: true }, fingerprint: null });
  const history = (...tools: string[]) => ({ nodes: [{ id: 0, parent: null, op: null, fingerprint: null }, ...tools.map((tool, at) => joinTo(at + 1, tool))], current: tools.length, committed: tools.length, nextId: tools.length + 1, rootPrimitive: box }) as unknown as Sent["tree"];
  const sent = (histories: Record<string, Sent["tree"]>, tools: Record<string, Sent["tree"]> = {}): BridgeMessage => ({ tool: "recipe_run", session: "s", seq: 1, ok: true, plate: Object.keys(histories).map((id) => row(id, id, 0)), modelHistories: Object.fromEntries(Object.entries(histories).map(([id, tree]) => [id, { tree }])), modelTools: Object.entries(tools).map(([id, modelTree]) => ({ id, name: `${id} by name`, modelTree })) });
  const names = (map: ReadonlyMap<string, unknown>) => [...map.keys()].sort().join();

  const together = bridgeHistories(sent({ wave: history("frame"), frame: history() }), ["wave", "frame"]);
  check("a joined part and its tool in one message are both taken", names(together.trees) === "frame,wave" && together.tools.size === 0 && together.refused.length === 0);
  const apart = bridgeHistories(sent({ wave: history("frame") }, { frame: history("peg"), peg: history() }), ["wave"]);
  check("a tool that rides beside them comes too, and the tool of that tool", names(apart.trees) === "wave" && names(apart.tools) === "frame,peg" && apart.tools.get("peg")!.name === "peg by name" && apart.refused.length === 0);
  const unchanged = bridgeHistories(sent({ wave: history("frame"), frame: history() }), ["wave"]);
  check("a tool whose shape the window has already is read from its own history", names(unchanged.trees) === "wave" && names(unchanged.tools) === "frame");
  const alone = bridgeHistories(sent({ wave: history("frame"), boat: history() }), ["wave", "boat"]);
  check("a join whose tool did not come leaves only that part a mesh", names(alone.trees) === "boat" && alone.tools.size === 0 && alone.refused.join() === "wave");
  const broken = bridgeHistories(sent({ wave: history("frame") }, { frame: { ...history(), nodes: [{ id: 0, parent: null, op: null, fingerprint: null, piece: "other" }] } as unknown as Sent["tree"] }), ["wave"]);
  check("so does a tool that is a split", broken.refused.join() === "wave");
  const loop = bridgeHistories(sent({ a: history("b"), b: history("a") }), ["a", "b"]);
  check("two parts that name each other end", names(loop.trees) === "a,b");

  const older = sent({ wave: history("frame"), boat: history("oar") }, { frame: history("peg"), peg: history(), oar: history() });
  const newer: BridgeMessage = { tool: "recipe_run", session: "s", seq: 2, ok: true, plate: [row("wave", "wave", 0)], modelHistories: {} };
  const folded = foldBridge(older, newer)!;
  check("two waiting snapshots as one keep the tools a kept history needs, and no others", folded.modelTools?.map((tool) => tool.id).sort().join() === "frame,peg" && names(bridgeHistories(folded, ["wave"]).trees) === "wave", folded.modelTools?.map((tool) => tool.id).join());
  const grown = foldBridge(older, { ...newer, modelTools: [{ id: "frame", name: "frame", modelTree: history() }] })!;
  check("the newer version of a tool is the one kept", grown.modelTools?.map((tool) => tool.id).join() === "frame");
  const own = foldBridge(older, { ...newer, plate: [row("wave", "wave", 0), row("frame", "frame", 0)], modelHistories: { frame: { tree: history() } } })!;
  check("a tool that rides as a part's own history is not repeated", own.modelTools === undefined && names(bridgeHistories(own, ["wave", "frame"]).trees) === "frame,wave");
}

// --- Tandem beta, 2026-11-09. A: the window turned a mirrored sphere by itself as MCP added a duck; the turn was
// reported as the person's and then held every update. B: one part in conflict froze the whole plate.
const flipped = [-0.99539, -0.03253, -0.09025, -0.03253, 0.99947, -0.00147, 0.09025, 0.00147, -0.99592] as Mat3;
const sphereSeen: BridgeSeen = { session: "s1", seq: 16 };
const sphereRow = row("obj-1", "sphere", 0);
const sphereBase = bridgeServerBaseline({ tool: "project_open", session: "s1", seq: 16, ok: true, plate: [sphereRow] });
const drifted: MirrorObject<string>[] = [{ ...mine, id: "obj-1", name: "obj-1", centered: false, meshHash: "sphere", orient: flipped, extra: "own history" }];
const duckAdded: BridgeMessage = { tool: "solid_new", session: "s1", seq: 17, ok: true, objectId: "obj_2", plate: [sphereRow, row("obj_2", "duck", 80)], meshes: { duck: mesh("duck.stl") } };
const nobody = new Set<string>();
check("A: a pose the window drifted to by itself is not a person's change", bridgeHumanChanges(drifted, sphereBase, nobody).length === 0);
check("A: a drift holds nothing back", bridgeHolds(drifted, duckAdded, sphereSeen, sphereBase, new Set(["obj-1"]), { touched: nobody }).length === 0);
const healed = bridgeMerge(drifted, duckAdded, sphereSeen, sphereBase, [], nobody);
const healedPlate = mirrorPlate(drifted, healed.message, sphereSeen, new Set(["obj-1"]));
const sphereAfter = healedPlate.plate.find((obj) => obj.id === "obj-1");
check("A: adding a new object puts the other mirrored part back at MCP's pose", !healed.diverged && sphereAfter?.orient.every((value, at) => value === ID_MATRIX[at]) === true && sphereAfter.offset.x === 0 && healedPlate.plate.some((obj) => obj.id === "obj_2"));
const clean: MirrorObject<string>[] = [{ ...drifted[0]!, orient: [...ID_MATRIX] as Mat3 }];
const cleanPlate = mirrorPlate(clean, bridgeMerge(clean, duckAdded, sphereSeen, sphereBase, [], nobody).message, sphereSeen, new Set(["obj-1"]));
const untouchedSphere = cleanPlate.plate.find((obj) => obj.id === "obj-1");
check("A: a snapshot adding a new object leaves another mirrored object's orient and offset alone", untouchedSphere?.orient.every((value, at) => value === ID_MATRIX[at]) === true && untouchedSphere.offset.x === 0 && untouchedSphere.extra === "own history");
check("A: and creates no human change", bridgeHumanChanges(cleanPlate.plate, bridgeServerBaseline(duckAdded), nobody).length === 0 && bridgeHumanChanges(cleanPlate.plate, bridgeServerBaseline(duckAdded)).length === 0);
check("A: a part the mirror wrote and the window then moved is found", bridgeDrifted(cleanPlate.plate, drifted, cleanPlate.owned).join() === "obj-1" && bridgeDrifted(cleanPlate.plate, cleanPlate.plate, cleanPlate.owned).length === 0);
const turnedByPerson = new Set(["obj-1"]);
check("A: the same turn made by a person is reported as theirs", bridgeHumanChanges(drifted, sphereBase, turnedByPerson).length === 1);
const kept = mirrorPlate(drifted, bridgeMerge(drifted, duckAdded, sphereSeen, sphereBase, [], turnedByPerson).message, sphereSeen, new Set(["obj-1"]));
check("A: and a person's turn survives a snapshot that only adds a part", kept.plate.find((obj) => obj.id === "obj-1")?.orient[0] === flipped[0]);
check("touched names the parts an edit changed, added or removed", bridgeTouched(
  [{ id: "a", name: "a", orient: ID_MATRIX, partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, mesh: "m1" }, { id: "b", name: "b", orient: ID_MATRIX, partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, mesh: "m2" }, { id: "c", name: "c", orient: ID_MATRIX, partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, mesh: "m3" }],
  [{ id: "a", name: "a", orient: ID_MATRIX, partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, mesh: "m1" }, { id: "b", name: "b", orient: rotZ(5), partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, mesh: "m2" }, { id: "d", name: "d", orient: ID_MATRIX, partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, mesh: "m4" }],
).sort().join() === "b,c,d");

// B: Sphere 1 holds a Model history here and MCP fused spheres onto it; it alone waits.
const plateB: MirrorObject<string>[] = [
  { ...mine, id: "obj-1", name: "Sphere 1", centered: false, meshHash: "sphere", extra: "own history" },
  { ...mine, id: "obj_3", name: "Box", centered: false, meshHash: "box", offset: { x: 50, y: 0, z: 0 }, extra: null as unknown as string },
];
const ownedB = new Set(["obj-1", "obj_3"]);
const baseB = bridgeServerBaseline({ tool: "plate_sync", session: "s1", seq: 20, ok: true, plate: [row("obj-1", "sphere"), row("obj_3", "box", 50)] });
const seenB: BridgeSeen = { session: "s1", seq: 20 };
const isModel = (obj: MirrorObject<string>) => obj.extra === "own history";
const fusedAndMore: BridgeMessage = { tool: "object_duplicate", session: "s1", seq: 21, ok: true, objectId: "obj_22", plate: [row("obj-1", "fused"), row("obj_3", "box", 70), row("obj_22", "fused", 140)], meshes: { fused: mesh("fused.stl") } };
const holdsB = bridgeHolds(plateB, fusedAndMore, seenB, baseB, ownedB, { protectedModel: isModel, touched: new Set() });
check("B: only the part whose Model history MCP would discard is found, with a reason that asks for no reload", holdsB.length === 1 && holdsB[0]?.object === "obj-1" && holdsB[0].kind === "model-history" && /plate_undo/.test(holdsB[0].reason) && !/project_save|reopen|open that project/.test(holdsB[0].reason));
check("no hold reason asks for project_save and a reopen", (["model-history", "both-changed", "removed-here"] as const).every((kind) => !/project_save|reopen/.test(bridgeHoldReason("Part", kind))));
const mergedB = bridgeMerge(plateB, fusedAndMore, seenB, baseB, holdsB, new Set());
const appliedB = mirrorPlate(plateB, mergedB.message, seenB, ownedB);
const sphereB = appliedB.plate.find((obj) => obj.id === "obj-1");
check("B: the held part keeps the window's mesh, pose and history", appliedB.applied && !appliedB.missing && sphereB?.meshHash === "sphere" && sphereB.mesh === undefined && sphereB.extra === "own history");
check("B: a new object (a duplicate) applies while one part is held", appliedB.plate.find((obj) => obj.id === "obj_22")?.offset.x === 140);
check("B: an edit to a part not in conflict applies", appliedB.plate.find((obj) => obj.id === "obj_3")?.offset.x === 70);
const nextBaseB = bridgeNextBaseline(fusedAndMore, baseB, holdsB);
check("B: the held part keeps the shared version both last agreed on; the rest move on", nextBaseB.get("obj-1")?.meshHash === "sphere" && nextBaseB.get("obj_3")?.offset.x === 70 && nextBaseB.has("obj_22"));
const arranged: BridgeMessage = { tool: "plate_arrange", session: "s1", seq: 22, ok: true, plate: [row("obj-1", "fused", 5), row("obj_3", "box", 90), row("obj_22", "fused", 160)] };
const holdsB2 = bridgeHolds(appliedB.plate, arranged, appliedB.seen, nextBaseB, appliedB.owned, { protectedModel: isModel, touched: new Set() });
const appliedB2 = mirrorPlate(appliedB.plate, bridgeMerge(appliedB.plate, arranged, appliedB.seen, nextBaseB, holdsB2, new Set()).message, appliedB.seen, appliedB.owned);
check("B: a later arrange still moves every other part; the held one stays held", holdsB2.map((hold) => hold.object).join() === "obj-1" && appliedB2.plate.find((obj) => obj.id === "obj_3")?.offset.x === 90 && appliedB2.plate.find((obj) => obj.id === "obj_22")?.offset.x === 160 && appliedB2.plate.find((obj) => obj.id === "obj-1")?.meshHash === "sphere");
const removedB: BridgeMessage = { tool: "object_remove", session: "s1", seq: 23, ok: true, plate: [row("obj_3", "box", 90)] };
const holdsB3 = bridgeHolds(appliedB2.plate, removedB, appliedB2.seen, nextBaseB, appliedB2.owned, { protectedModel: isModel, touched: new Set() });
const appliedB3 = mirrorPlate(appliedB2.plate, bridgeMerge(appliedB2.plate, removedB, appliedB2.seen, nextBaseB, holdsB3, new Set()).message, appliedB2.seen, appliedB2.owned);
check("B: MCP removing the held part keeps it here; MCP's other removal applies", appliedB3.plate.some((obj) => obj.id === "obj-1") && !appliedB3.plate.some((obj) => obj.id === "obj_22"));
// Two parts moved: the person moved Box here, MCP moved Box and Sphere. Box waits, Sphere moves.
const plateC: MirrorObject<string>[] = [{ ...plateB[0]!, extra: "mesh only" }, { ...plateB[1]!, offset: { x: 55, y: 0, z: 0 } }];
const movedBoth: BridgeMessage = { tool: "object_place", session: "s1", seq: 21, ok: true, plate: [row("obj-1", "sphere", 9), row("obj_3", "box", 70)] };
const holdsC = bridgeHolds(plateC, movedBoth, seenB, baseB, ownedB, { protectedModel: isModel, touched: new Set(["obj_3"]) });
const appliedC = mirrorPlate(plateC, bridgeMerge(plateC, movedBoth, seenB, baseB, holdsC, new Set(["obj_3"])).message, seenB, ownedB);
check("B: a part both sides moved is held as both-changed; the other part's move applies", holdsC.length === 1 && holdsC[0]?.kind === "both-changed" && appliedC.plate.find((obj) => obj.id === "obj_3")?.offset.x === 55 && appliedC.plate.find((obj) => obj.id === "obj-1")?.offset.x === 9);

// --- Wave 8, live shapes (eyeglasses session 2026-11-09): MCP fused a gear onto the frame, whose Model history the window
// had from opening the project MCP saved. The window held it back. Now MCP's shape and history apply, every time; what
// they replace is one undo step, and only a person's own edits (or a history MCP's does not continue) are reported.
const box = { kind: "box", size: [20, 20, 10] };
const cut = { kind: "boolean", op: "cut", primitive: "cylinder", radius: 3 };
const join = { kind: "join", op: "fuse", tool: { object: "obj_7", node: 2, name: "Ornament gear" } };
// Key order differs, as an op read from a file and one built in memory do.
const joinReordered = { tool: { name: "Ornament gear", node: 2, object: "obj_7" }, op: "fuse", kind: "join" };
const shape = (ops: unknown[], root = bridgeSavedRoot({ rootPrimitive: box })): BridgeHistoryShape => ({ root, committed: ops.length, nodes: [{ id: 0, parent: null, op: null }, ...ops.map((op, at) => ({ id: at + 1, parent: at, op }))] });
check("live: MCP's history that continues the window's is a fast-forward", bridgeHistoryRelation(shape([cut]), shape([cut, joinReordered])) === "behind");
check("live: the same steps are the same history", bridgeHistoryRelation(shape([cut, join]), shape([cut, joinReordered])) === "same");
check("live: a step of the window's own that MCP's lacks is a divergence", bridgeHistoryRelation(shape([cut, { ...cut, radius: 4 }]), shape([cut, join])) === "diverged");
check("live: another root is a divergence", bridgeHistoryRelation(shape([]), shape([], bridgeSavedRoot({ rootPrimitive: { kind: "box", size: [21, 20, 10] } }))) === "diverged");
check("live: an unknown history is unknown", bridgeHistoryRelation(null, shape([])) === null);
check("live: a branch the plate is not on does not count", bridgeHistoryRelation({ ...shape([cut, { ...cut, radius: 9 }]), committed: 1 }, shape([cut, join])) === "behind");
check("live: MCP stepping back keeps the window's steps in its tree: kept, not lost", bridgeHistoryRelation(shape([cut, join]), { ...shape([cut, joinReordered]), committed: 1 }) === "kept");

const frameSeen: BridgeSeen = { session: "s9", seq: 40 };
const framePlate: MirrorObject<string>[] = [
  { ...mine, id: "obj_1", name: "Glasses frame", centered: false, meshHash: "frame", extra: "history" },
  { ...mine, id: "obj_7", name: "Ornament gear", centered: false, meshHash: "gear", offset: { x: 40, y: 0, z: 0 }, extra: "history" },
];
const frameOwned = new Set(["obj_1", "obj_7"]);
const frameBase = bridgeServerBaseline({ tool: "plate_sync", session: "s9", seq: 40, ok: true, plate: [{ ...row("obj_1", "frame"), name: "Glasses frame" }, { ...row("obj_7", "gear", 40), name: "Ornament gear" }] });
const fused: BridgeMessage = { tool: "model_commit", session: "s9", seq: 41, ok: true, objectId: "obj_1", change: "Fuse Ornament gear", commit: { object: "obj_1", meshHash: "fused" }, plate: [{ ...row("obj_1", "fused"), name: "Glasses frame" }, { ...row("obj_7", "gear", 40), name: "Ornament gear" }], meshes: { fused: mesh("frame.stl") } };
const hasHistory = (obj: MirrorObject<string>) => obj.extra === "history";
const ff = bridgeOverrides(framePlate, fused, frameSeen, frameBase, frameOwned, { hasModel: hasHistory, touched: new Set(), historyBehind: () => true });
check("live: a fast-forward shape commit swaps the part and reports nothing replaced", ff.swaps.join() === "obj_1" && ff.replaced.length === 0);
const ffPlate = mirrorPlate(framePlate, bridgeMerge(framePlate, fused, frameSeen, frameBase, [], new Set()).message, frameSeen, frameOwned);
const frameAfter = ffPlate.plate.find((obj) => obj.id === "obj_1");
check("live: MCP's shape applies (never held back), the gear stays as it was", ffPlate.applied && frameAfter?.meshHash === "fused" && !!frameAfter.mesh && ffPlate.plate.find((obj) => obj.id === "obj_7")?.meshHash === "gear");
check("live: a pose-only change swaps nothing", bridgeOverrides(framePlate, { ...fused, tool: "object_place", plate: [{ ...row("obj_1", "frame", 5), name: "Glasses frame" }, { ...row("obj_7", "gear", 40), name: "Ornament gear" }] }, frameSeen, frameBase, frameOwned, { hasModel: hasHistory, touched: new Set() }).swaps.length === 0);
const older = bridgeOverrides(framePlate, fused, frameSeen, frameBase, frameOwned, { hasModel: hasHistory, touched: new Set(), historyBehind: () => false });
check("live: a window history MCP's does not continue is replaced and reported", older.swaps.join() === "obj_1" && older.replaced.length === 1 && older.replaced[0]?.kind === "model-history" && older.replaced[0].name === "Glasses frame");
// A recipe run again draws its parts anew, so MCP's new history shares nothing with the one before. That one was MCP's
// own: the receipt named 20 parts of the crane as the person's (2026-12-24, seq 3306). A step the person added is theirs.
const drawn = (size: number, ...ops: string[]) => ({ root: `primitive:box ${size}`, nodes: [{ id: 0, parent: null, op: null }, ...ops.map((kind, k) => ({ id: k + 1, parent: k, op: { kind } }))], committed: ops.length });
check("live: a part MCP draws anew over its own version loses nothing of the person's", bridgeHistoryKept(drawn(10, "hole"), drawn(12, "hole"), drawn(10, "hole")) === true);
check("live: a step the person added since is lost, and said", bridgeHistoryKept(drawn(10, "hole", "fillet"), drawn(12, "hole"), drawn(10, "hole")) === false);
check("live: a history MCP never sent is the window's own", bridgeHistoryKept(drawn(10, "hole"), drawn(12, "hole"), null) === false && bridgeHistoryKept(drawn(10), drawn(10, "hole"), null) === true);
check("live: with no history to compare it is unknown", bridgeHistoryKept(null, drawn(12), null) === null && bridgeHistoryKept(drawn(10), null, null) === null);
const edited = framePlate.map((obj) => (obj.id === "obj_1" ? { ...obj, meshHash: "frame-filleted-here" } : obj));
const mineReplaced = bridgeOverrides(edited, fused, frameSeen, frameBase, frameOwned, { hasModel: hasHistory, touched: new Set(["obj_1"]), historyBehind: () => false });
check("live: the person's own unsynced edit to the part is replaced live and reported as human-edits", mineReplaced.swaps.join() === "obj_1" && mineReplaced.replaced.map((row) => `${row.object}:${row.kind}`).join() === "obj_1:human-edits");
const editedApplied = mirrorPlate(edited, bridgeMerge(edited, fused, frameSeen, frameBase, [], new Set(["obj_1"])).message, frameSeen, frameOwned);
check("live: and MCP's version is what the window shows", editedApplied.plate.find((obj) => obj.id === "obj_1")?.meshHash === "fused");
const movedHere = framePlate.map((obj) => (obj.id === "obj_7" ? { ...obj, offset: { x: 44, y: 0, z: 0 } } : obj));
const bothMoved: BridgeMessage = { ...fused, seq: 41, tool: "object_place", commit: undefined, change: undefined, meshes: undefined, plate: [{ ...row("obj_1", "frame"), name: "Glasses frame" }, { ...row("obj_7", "gear", 60), name: "Ornament gear" }] };
const poseClash = bridgeOverrides(movedHere, bothMoved, frameSeen, frameBase, frameOwned, { hasModel: hasHistory, touched: new Set(["obj_7"]) });
const poseApplied = mirrorPlate(movedHere, bridgeMerge(movedHere, bothMoved, frameSeen, frameBase, [], new Set(["obj_7"])).message, frameSeen, frameOwned);
check("live: a move both sides made applies MCP's, with the person's as the undo step and reported", poseClash.swaps.join() === "obj_7" && poseClash.replaced[0]?.kind === "human-edits" && poseApplied.plate.find((obj) => obj.id === "obj_7")?.offset.x === 60);
check("live: MCP removing a part with a Model history removes it here too (the undo step keeps it)", bridgeOverrides(framePlate, { ...bothMoved, tool: "object_remove", plate: [{ ...row("obj_1", "frame"), name: "Glasses frame" }] }, frameSeen, frameBase, frameOwned, { hasModel: hasHistory, touched: new Set() }).swaps.join() === "obj_7");
check("live: the parts whose shape a snapshot changes, for waiting on a Model edit", bridgeShapeChanges(framePlate, fused, frameSeen, frameOwned).join() === "obj_1" && bridgeShapeChanges(framePlate, bothMoved, frameSeen, frameOwned).length === 0);
check("live: the undo step is named for MCP's change and the part, with no vendor", bridgeSwapLabel(fused, ["Glasses frame"]) === "Assistant: Fuse Ornament gear on Glasses frame" && bridgeSwapLabel({ tool: "plate_undo" }, ["A", "B", "C"]) === "Assistant: plate undo on A and 2 more parts");

// A part's place in Model's shared space rides on its row: the window takes it with a new part and a new shape.
{
  const placed = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 28] } as BridgePlateRow["modelPose"];
  const sent = mirrorPlate([], { tool: "plate_sync", session: "p1", seq: 1, ok: true, plate: [{ ...row("obj_1", "h1"), modelPose: placed, frame: "part" }, row("obj_2", "h1"), { ...row("obj_3", "h1"), modelPose: { m: [1, 0, 0], t: [0, 0, 0] } as unknown as BridgePlateRow["modelPose"] }], meshes: { h1: mesh("a.stl") } }, start);
  const byId = new Map(sent.plate.map((item) => [item.id, item]));
  check("a row's model pose reaches the mirrored part, with its frame", JSON.stringify(byId.get("obj_1")?.model) === JSON.stringify({ pose: placed, frame: "part" }), JSON.stringify(byId.get("obj_1")?.model));
  check("a row with none carries none: the window keeps the pose it has", sent.applied && byId.get("obj_2")?.model === undefined);
  check("a pose that is not nine and three numbers is no pose", byId.get("obj_3")?.model === undefined);
  check("the copy is the window's own", byId.get("obj_1")?.model?.pose !== placed && byId.get("obj_1")?.model?.pose.t !== placed!.t);
}
// --- The live mirror (2026-12-02): Model and assembly tools are plate snapshots, and a place MCP changed is MCP's.
{
  const pose = (z: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, z] });
  const row = (object: string, z: number): BridgePlateRow => ({ object, name: object, scalePercent: 100, centered: true, offset: { x: 0, y: 0, z: 0 }, orient: [...ID_MATRIX] as Mat3, meshHash: "h", modelPose: pose(z) as BridgePlateRow["modelPose"] });
  for (const tool of ["model_apply", "model_place", "model_params", "assembly_link", "recipe_run", "model_undo"]) {
    check(`${tool} is a plate snapshot the window takes`, bridgeHasPlateUpdate({ tool, ok: true, plate: [] }));
  }
  check("a paint is not", !bridgeHasPlateUpdate({ tool: "paint_supports", ok: true, plate: [] }));
  const first: BridgeMessage = { tool: "plate_sync", session: "s", seq: 1, ok: true, plate: [row("a", 0), row("b", 28)] };
  const base = bridgeServerBaseline(first);
  check("the baseline keeps each part's place", base.get("b")?.model?.pose.t[2] === 28);
  const placed: BridgeMessage = { tool: "model_place", session: "s", seq: 2, ok: true, plate: [row("a", 0), row("b", 40)] };
  check("a place MCP changed is listed", JSON.stringify(bridgeModelPoseChanges(placed, base)) === JSON.stringify(["b"]));
  check("a place MCP left alone is not", bridgeModelPoseChanges({ ...placed, plate: [row("a", 0), row("b", 28)] }, base).length === 0);
  check("a part MCP never placed is not", bridgeModelPoseChanges({ ...placed, plate: [row("a", 0), row("c", 5)] }, base).length === 0);
  const desk: MirrorObject<null>[] = [{ id: "a", name: "a", scalePercent: 100, centered: true, offset: { x: 0, y: 0, z: 0 }, orient: [...ID_MATRIX] as Mat3, meshHash: "h", extra: null }];
  const applied = mirrorPlate(desk, { tool: "model_apply", session: "s", seq: 3, ok: true, plate: [row("a", 0)] }, { session: "s", seq: 2 }, new Set(["a"]));
  check("the window applies a model_apply snapshot", applied.applied && applied.seen.seq === 3 && applied.owned.has("a"));
}

// --- MCP's assemblies merged into the window's, assembly by assembly (review of #981: MCP's first snapshot replaced the
// whole list, so the person's own assemblies became []).
{
  const member = (object: string, parent: string | null, joint?: unknown) => ({ object, parent, offset: [0, 0, 0] as [number, number, number], turn: [0, 0, 0] as [number, number, number], ...(joint ? { joint } : {}) });
  const hinge = { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 30 };
  const mine = { id: "asm_1", name: "Arm", members: [member("p1", null), member("p2", "p1", hinge)] } as unknown as import("./assembly.ts").Assembly;
  const theirs = { id: "asm_1", name: "Valve", members: [member("m1", null), member("m2", "m1")] } as unknown as import("./assembly.ts").Assembly;
  const owned = new Set(["m1", "m2", "m3"]);
  const none = new Map<string, string>();
  const json = (row: unknown) => JSON.stringify(row);
  const empty = bridgeMergeAssemblies([mine], [], none, owned);
  check("an empty list from a server that sent none leaves the person's assembly", !empty.changed && json(empty.assemblies) === json([mine]) && empty.replaced.length === 0);
  const first = bridgeMergeAssemblies([mine], [theirs], none, owned);
  check("MCP's new assembly joins the person's, which keeps its parts and joint under a fresh id", first.changed && first.assemblies.length === 2 && json(first.assemblies[0]) === json(theirs) && first.assemblies[1]!.id !== "asm_1" && json(first.assemblies[1]!.members) === json(mine.members) && first.replaced.length === 0, json(first.assemblies));
  const base = new Map([[theirs.id, json(theirs)]]);
  const again = bridgeMergeAssemblies(first.assemblies, [theirs], base, owned);
  check("the same list again changes nothing", !again.changed && again.replaced.length === 0);
  const moved = { ...theirs, members: [member("m1", null), member("m2", "m1", hinge)] } as typeof theirs;
  const next = bridgeMergeAssemblies(first.assemblies, [moved], base, owned);
  check("MCP's changed assembly replaces its own, the person's stays, nothing reported", next.changed && json(next.assemblies[0]) === json(moved) && json(next.assemblies[1]!.members) === json(mine.members) && next.replaced.length === 0);
  const linkedHere = { ...theirs, members: [...theirs.members, member("p3", "m2")] } as typeof theirs;
  const mixed = bridgeMergeAssemblies([linkedHere, first.assemblies[1]!], [moved], base, owned);
  check("an assembly the person linked their part into, which MCP changed, takes MCP's and is reported", json(mixed.assemblies[0]) === json(moved) && mixed.replaced.length === 1 && mixed.replaced[0]!.kind === "human-edits" && mixed.replaced[0]!.object === "asm_1", json(mixed.replaced));
  const untouched = bridgeMergeAssemblies([linkedHere], [theirs, { id: "asm_9", name: "Other", members: [member("m3", null)] } as typeof theirs], base, owned);
  check("one MCP did not change keeps the person's edit to it", json(untouched.assemblies.find((row) => row.id === "asm_1")) === json(linkedHere) && untouched.replaced.length === 0);
  const dropped = bridgeMergeAssemblies([theirs, first.assemblies[1]!], [], base, owned);
  // Pairs the person marked as meant to be tight (docs/plan-build-wins.md, W4) stay marked when MCP changes the assembly.
  {
    const marked = { ...theirs, fits: [{ a: "m1", b: "m2", kind: "pressed" }] } as typeof theirs;
    const kept = bridgeMergeAssemblies([marked], [moved], base, owned);
    check("a fit the person set stays in MCP's changed assembly, and is no lost edit", json(kept.assemblies) === json([{ ...moved, fits: marked.fits }]) && kept.replaced.length === 0, json(kept));
    check("it is still theirs to report", json(bridgeFitChanges(kept.assemblies, new Map([[moved.id, json(moved)]]))) === json([{ a: "m1", b: "m2", kind: "pressed", was: null }]));
    const glued = { ...moved, fits: [{ a: "m2", b: "m1", kind: "glued" }] } as typeof theirs;
    check("where MCP says another kind of the same pair, MCP's stands", json(bridgeMergeAssemblies([marked], [glued], base, owned).assemblies) === json([glued]));
    const sent = new Map([[marked.id, json(marked)]]);
    check("one the person took off stays off", json(bridgeMergeAssemblies([theirs], [{ ...moved, fits: marked.fits }], sent, owned).assemblies) === json([moved]));
    check("and is reported as taken off", json(bridgeFitChanges([theirs], sent)) === json([{ a: "m1", b: "m2", kind: null, was: "pressed" }]));
    check("nothing marked, nothing reported", bridgeFitChanges([theirs, mine], base).length === 0);
  }
  check("MCP's removal of its own assembly drops it, and the person's stays", dropped.assemblies.length === 1 && json(dropped.assemblies[0]!.members) === json(mine.members));
}

// Found 2026-12-02 on 7.10.1: MCP's new parts arrived on the bed's centre, on the person's two boxes. The window puts a
// new part MCP dropped on the person's parts where its own Add would, and only that part.
{
  const cube = (size: number) => {
    const s = size;
    return new Float32Array([0, 0, 0, s, 0, 0, s, s, 0, 0, 0, s, s, s, s, 0, s, s]);
  };
  const at = (id: string, x: number, y: number, size = 20) => ({ id, sourcePos: cube(size), orient: [...ID_MATRIX] as Mat3, partScale: 1, centered: false, offset: { x, y, z: 0 } });
  const centred = (id: string, size = 20) => ({ ...at(id, 0, 0, size), centered: true });
  const bed = 220;
  const boxOf = (part: ReturnType<typeof at>, offset = part.offset, centered = part.centered) => {
    const shift = centered ? { x: bed / 2 - 10, y: bed / 2 - 10 } : offset;
    return { min: [shift.x, shift.y], max: [shift.x + 20, shift.y + 20] };
  };
  const clear = (a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }) => a.max[0]! <= b.min[0]! || b.max[0]! <= a.min[0]! || a.max[1]! <= b.min[1]! || b.max[1]! <= a.min[1]!;
  // The person's two boxes on the centre; MCP's post and arm, each dropped on the centre as MCP's solid_new places it.
  const box1 = at("p1", 95, 100);
  const box2 = at("p2", 120, 100);
  const parts = [box1, box2, centred("obj_1"), centred("obj_2")];
  const parked = bridgeParkNew(parts, new Set(["obj_1", "obj_2"]), new Set(["p1", "p2"]), bed, bed);
  check("both new parts on the person's boxes are parked", parked.size === 2, JSON.stringify([...parked]));
  const post = boxOf(centred("obj_1"), parked.get("obj_1")!, false);
  const arm = boxOf(centred("obj_2"), parked.get("obj_2")!, false);
  check("neither overlaps a box of the person's or the other", [boxOf(box1), boxOf(box2)].every((box) => clear(post, box) && clear(arm, box)) && clear(post, arm), JSON.stringify({ post, arm }));
  const added = parkClear({ ...centred("obj_1"), name: "x" } as never, [box1, box2] as never, bed, bed);
  check("the first one lands where the window's own Add puts a part", added.offset.x === parked.get("obj_1")!.x && added.offset.y === parked.get("obj_1")!.y);
  check("a new part clear of the person's keeps MCP's place", bridgeParkNew([box1, at("obj_3", 10, 150)], new Set(["obj_3"]), new Set(["p1"]), bed, bed).size === 0);
  check("a part the window had already is never moved", bridgeParkNew([box1, at("obj_4", 95, 100)], new Set(), new Set(["p1"]), bed, bed).size === 0);
  check("MCP's own parts on each other stay as MCP laid them out", bridgeParkNew([box1, centred("obj_5"), centred("obj_6")].map((part, n) => n === 0 ? at("p1", 10, 10) : part), new Set(["obj_5", "obj_6"]), new Set(["p1"]), bed, bed).size === 0);
  // Review of #983: when no spot on the bed is free, the fallback beyond the last part was taken, and MCP's own slice
  // then had its part off the bed. Now the part stays at MCP's place, overlapping, and is not reported as parked.
  const small = 60;
  const full = [at("p1", 0, 0, 30), at("p2", 30, 0, 30), at("p3", 0, 30, 30), at("p4", 30, 30, 30), centred("obj_7")].map((part) => ({ ...part, sourcePos: part.id === "obj_7" ? cube(20) : cube(30) }));
  check("a full plate parks nothing", bridgeParkNew(full, new Set(["obj_7"]), new Set(["p1", "p2", "p3", "p4"]), small, small).size === 0);
  check("a part larger than the bed parks nothing", bridgeParkNew([at("p1", 95, 100), { ...centred("obj_8"), sourcePos: cube(300) }], new Set(["obj_8"]), new Set(["p1"]), bed, bed).size === 0);
  // The places the window chose ride over MCP's rows, so the mirror keeps them until MCP sends them itself.
  const message: BridgeMessage = { tool: "solid_new", session: "s", seq: 3, ok: true, plate: [{ ...row("obj_1", "h"), centered: true }, row("obj_9", "h", 40)] };
  const placed = bridgeWithPlaces(message, new Map([["obj_1", { x: 12, y: 13, z: 0 }]]));
  check("a parked row takes the window's place, the others stay", placed.plate![0]!.centered === false && placed.plate![0]!.offset.x === 12 && placed.plate![0]!.offset.y === 13 && placed.plate![1] === message.plate![1]);
  check("the place key tells MCP's place from the parked one", bridgePlateKey(message.plate![0]!) !== bridgePlateKey(placed.plate![0]!) && bridgePlateKey(message.plate![0]!) === bridgePlateKey({ ...message.plate![0]! }));
}

// --- Waiting snapshots become one (2026-12-25: a recipe of 260 parts sent 1,148 of them, and the window worked through each).
{
  const at = (object: string, meshHash: string, x = 0) => ({ object, name: object, scalePercent: 100, centered: false, offset: { x, y: 0, z: 0 }, orient: [1, 0, 0, 0, 1, 0, 0, 0, 1] as Mat3, meshHash });
  const mesh = (name: string) => ({ fileName: name, bytesB64: "AAAA", positionsB64: Buffer.from(new Float32Array(9).buffer).toString("base64") });
  const tree = (id: number) => ({ tree: { nodes: [], current: id, committed: id, nextId: id + 1 } }) as unknown as NonNullable<BridgeMessage["modelHistories"]>[string];
  const first: BridgeMessage = { tool: "solid_new", session: "s", seq: 1, ok: true, run: "r", plate: [{ ...at("a", "h1"), placedByDefault: true }, at("gone", "g")], meshes: { h1: mesh("h1"), g: mesh("g") }, modelHistories: { a: tree(1), gone: tree(9) }, assemblies: [{ id: "asm" }], leftOut: [{ object: "b", name: "b", why: "no-shape" }] };
  const second: BridgeMessage = { tool: "model_apply", session: "s", seq: 2, ok: true, run: "r", plate: [at("a", "h1"), at("b", "h2")], meshes: { h2: mesh("h2") }, modelHistories: { b: tree(2) } };
  const third: BridgeMessage = { tool: "model_apply", session: "s", seq: 3, ok: true, run: "r", plate: [at("a", "h3", 5), at("b", "h2")], meshes: { h3: mesh("h3") } };
  const both = foldBridge(first, second)!;
  check("two waiting snapshots are one: the newer's parts, and what only the older carried", both.seq === 2 && both.plate!.length === 2 && Object.keys(both.meshes!).sort().join() === "h1,h2" && Object.keys(both.modelHistories!).sort().join() === "a,b" && JSON.stringify(both.assemblies) === '[{"id":"asm"}]');
  check("a part that is gone again leaves nothing behind", !("g" in both.meshes!) && !("gone" in both.modelHistories!));
  check("the default spot is remembered while the part stands on it", both.plate![0]!.placedByDefault === true && foldBridge(both, third)!.plate![0]!.placedByDefault === undefined);
  check("a part left out and sent since is no longer left out", both.leftOut === undefined);
  const all = foldBridge(both, third)!;
  check("a replaced shape and its history go, the new shape has no older history", Object.keys(all.meshes!).sort().join() === "h2,h3" && Object.keys(all.modelHistories!).join() === "b");
  check("every folded snapshot is named, for its receipt", all.folded!.join() === "1,2" && all.seq === 3);
  let line: BridgeMessage[] = [];
  for (let n = 1; n <= 500; n += 1) line = parkBridge(line, { ...third, seq: n });
  check("a flood waits as one snapshot", line.length === 1 && line[0]!.seq === 500 && line[0]!.folded!.length === 499);
  // The same parts in the end, whether each snapshot is shown or only the folded one.
  const shown = [first, second, third].reduce((state, message) => { const next = mirrorPlate(state.plate, message, state.seen, state.owned); return { plate: next.plate.map((row) => ({ ...row, mesh: undefined, extra: null })), seen: next.seen, owned: next.owned }; }, { plate: [] as MirrorObject<null>[], seen: { session: "", seq: 0 } as BridgeSeen, owned: new Set<string>() });
  const once = mirrorPlate<null>([], all, { session: "", seq: 0 });
  const plain = (rows: readonly MirrorObject<unknown>[]) => JSON.stringify(rows.map((row) => [row.id, row.meshHash, row.offset]));
  check("the plate is the same as when each was shown", once.missing === null && shown.plate.length === 2 && plain(shown.plate) === plain(once.plate));
  check("settings stay a message of their own", foldBridge(first, { tool: "settings_set", session: "s", seq: 2, ok: true, settings: { layerHeight: 0.2 }, plate: [] }) === null);
  check("another server's is not mixed in", foldBridge(first, { ...second, session: "t" }) === null);
  check("two runs are two undo steps, so never one snapshot", foldBridge(first, { ...second, run: "q" }) === null && foldBridge(first, { ...second, run: undefined }) === null);
  check("a read between them changes nothing", foldBridge(first, { tool: "plate_list", session: "s", seq: 2, ok: true, plate: [] }) === first && foldBridge({ ...second, seq: 2, ok: false }, third) === third);
  const film = (name: string) => ({ animations: { [name]: { source: "fn main() {}", assembly: "a", params: {} } } });
  const named = (message: BridgeMessage | null) => Object.keys(message?.animations ?? {}).join();
  check("an animation waits with the snapshot, whichever of the two carries it", named(foldBridge(first, { tool: "pose_animate", session: "s", seq: 2, ok: true, plate: [], ...film("wave") })) === "wave" && named(foldBridge({ ...first, ...film("wave") }, second)) === "wave" && named(foldBridge({ ...first, ...film("old") }, { ...second, ...film("new") })) === "new");
  check("after a snapshot the window rests longer than it took, so clicks get the larger share", bridgeRest(5) === 0 && bridgeRest(400) === 600 && bridgeRest(20) === 100 && bridgeRest(60_000) === 5000);
  check("a run's undo step has the run's name", bridgeSwapLabel(third, ["Tree 4 star"]) === "Assistant: recipe run");
}

done("bridge: mirror waits for a gesture and applies the plate");
