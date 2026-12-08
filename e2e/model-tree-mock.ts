import { expect, type Page, type Route } from "@playwright/test";
import { encodeSolid } from "../src/model-reply";
import { fnv1aHex } from "../src/slice-action";
import { unpackLime } from "./lime-file";

/** A solid with plain number arrays. The mock sends it in the engine's binary reply format. */
export interface MockSolid {
  volumeMm3: number;
  positions: number[];
  triangles: number[];
  faces: { id: number; areaMm2: number; normal?: [number, number, number]; surface?: "cylinder" | "cone" | "sphere"; radiusMm?: number; axisPoint?: [number, number, number]; axis?: [number, number, number] }[];
  edges: { id: number; lengthMm: number; points: number[] }[];
  /** Edges (by index) that are the seam of a round face. */
  seams?: number[];
  /** False for an open sheet. Absent means a closed solid. */
  solid?: boolean;
  /** Vertex normals, nine per triangle, as the kernel sends its analytic normals. Absent: the view welds its own. */
  normals?: number[];
  /** The view's finer mesh, sent under `display` as the kernel does for `meshQuality: "display"`. */
  display?: { positions: number[]; normals?: number[]; triangles: number[] };
  /** Open-border edge indexes on a sheet. */
  nakedEdges?: number[];
  /** --- A10. The node that made each face, when a test wants colour by step. */
  stepFaces?: (number | null)[];
}

export type Body = Record<string, unknown>;

/** What one Apply builds from its parent: a solid, a split's two pieces, a split to print's pieces, or a refusal. */
export type Built = MockSolid | { kept: MockSolid; other: MockSolid } | { kept: MockSolid; pieces: MockSolid[]; pins?: MockSolid; connectors?: Body } | { error: string; broken?: number };

export interface TreeMock {
  /** Every request to `/api/model/tree`, in order. */
  calls: Body[];
  of(call: string): Body[];
  /**
   * The newest `call`, once more than `after` have been sent. `after` is `of(call).length` read before the click,
   * so a spec waits for the request it is about to read instead of taking an empty list.
   */
  sent(call: string, after: number): Promise<Body>;
  /** Drop every tree, as a restarted engine does: the next call on one answers `{error: "unknown"}`. */
  forget(): void;
}

interface Handlers {
  /** The root solid of a file (`request.filename` names it) or of a primitive (`request.primitive`), or why there is none. */
  open(request: Body): MockSolid | { error: string };
  /** What `request.op` builds on `parent`. A join gets its tool's solid at the step it names, when the mock holds it. */
  apply?(request: Body, parent: MockSolid, tool?: MockSolid): Built;
  /** A dry-run of `request.op` on `on`, the solid of the node it names. */
  probe?(request: Body, on: MockSolid): Body | Promise<Body>;
  /** --- A5. The edges step `request.node` made. Absent answers the first few edges of that step's solid. --- */
  stepEdges?(request: Body, on: MockSolid): Body;
  /** --- Print transitions, auto-find: the answer to `transitionFind` on `on`, the solid of node `node`. */
  transitionFind?(request: Body, on: MockSolid, node: number): Body;
  /** --- Print transitions, step 6: the tangent chain through `request.edge` on `on`. Absent answers the edge alone. */
  edgeChain?(request: Body, on: MockSolid, node: number): Body;
  /** The shape a dry-run that works answers when the request asks for a preview; without it the mock sends none. */
  preview?(request: Body, on: MockSolid, tool?: MockSolid): MockSolid | null;
  /** An answer of its own for a jump, such as a step that no longer rebuilds. Null answers as usual. */
  goto?(request: Body): Body | null;
  /** Answer each step with `held`, the steps of its tree the mock holds, as the engine does. Off, the app sees none. */
  held?: boolean;
  /** Why the engine refuses an open's saved solid (`request.seed`), as its `seedRefused`; null takes it. */
  seedRefused?(request: Body): string | null;
  distanceMm?: number;
  /** How long an export takes, so a test can act while one is still on its way. */
  exportMs?: number;
  /** Held until it resolves before an apply answers, so a test can act while one is still on its way. */
  applyGate?(request: Body): Promise<void> | void;
  /** The answer to a `stepSolids` call. Absent answers one unnamed solid. */
  stepSolids?(request: Body): Body;
  /** The answer to a `fitCoupon` call: `{plate, pins, engravedMm3}`, each a STEP file in `stepB64`. Absent refuses. */
  fitCoupon?(request: Body): Body;
  /** The answer to a `textLayout` call (a text laid out as outlines, for the Text card's preview). Absent refuses. */
  textLayout?(request: Body): Body;
  /** The answer to a `textFontAdd` call (a font file of the person's, base64: what it is). Absent refuses. */
  textFontAdd?(request: Body): Body;
  /** The answer to a `textFontPack` call (the outlines of the letters a restricted font's texts use, base64). Absent refuses. */
  textFontPack?(request: Body): Body;
  /** The answer to a `textCurved` call (a text laid out on the cylinder or cone under `point`, for the Text card's preview). Absent refuses. */
  textCurved?(request: Body): Body;
}

interface MockNode {
  solid: MockSolid;
  parent: number | null;
  /** The op and the split piece's key, as one string, so a repeated Apply can be told from another. */
  step: string;
  op?: Body;
  /** A step an edit kept without building it: broken, or under a broken one. */
  unbuilt?: true;
}

/** A join's tool, as the op names it. */
type ToolRef = { key: string; node: number };

const TOOL_MISSING = "The tool object's history is not open in the modeler";

/**
 * The Model history tree engine, mocked at `/api/model/tree`. It keeps every node's solid by tree
 * and node as the real one does, so a jump answers the solid that node was built with, and it
 * refuses what the real one refuses: an existing id for another step, and calls on a tree it forgot.
 */
export async function mockModelTree(page: Page, handlers: Handlers): Promise<TreeMock> {
  const calls: Body[] = [];
  const docs = new Map<string, Map<number, MockNode>>();
  /** Saved joins an `open` could not build yet, their tool's tree not open: built once it is, as the engine does. */
  const waiting = new Map<string, Map<number, { parent: number; op: Body }>>();
  const toolOf = (op: unknown): ToolRef | null => {
    const body = op as { kind?: unknown; tool?: ToolRef } | undefined;
    return body?.kind === "join" && body.tool ? body.tool : null;
  };
  const toolHeld = (tool: ToolRef) => docs.get(tool.key)?.has(tool.node) ?? false;
  /** The solid a join's tool step holds, for the handlers. */
  const toolSolid = (op: unknown) => {
    const tool = toolOf(op);
    return tool ? docs.get(tool.key)?.get(tool.node)?.solid : undefined;
  };
  const build = (request: Body, parent: MockSolid): Built => handlers.apply?.(request, parent, toolSolid(request.op)) ?? { error: "no apply" };
  const toolMissing = (tool: ToolRef, broken?: number) => ({ error: TOOL_MISSING, ...(broken === undefined ? {} : { broken }), missingTool: { key: tool.key, node: tool.node } });
  /** Node `id` of tree `key`, built now if a saved join was waiting for its tool; a reply instead while it still must wait. */
  const materialize = (key: string, doc: Map<number, MockNode>, id: number): Body | null => {
    const pending = waiting.get(key)?.get(id);
    if (!pending || doc.has(id)) return null;
    const parentFirst = materialize(key, doc, pending.parent);
    if (parentFirst) return parentFirst;
    const tool = toolOf(pending.op);
    if (tool && !toolHeld(tool)) return toolMissing(tool, id);
    const built = build({ call: "apply", key, op: pending.op, parent: pending.parent, node: id }, doc.get(pending.parent)!.solid);
    if ("error" in built) return built;
    doc.set(id, { solid: "kept" in built ? built.kept : built, parent: pending.parent, step: JSON.stringify([pending.op, null]), op: pending.op });
    waiting.get(key)!.delete(id);
    return null;
  };
  /** Each STEP the mock wrote, and the solid it holds, so opening that STEP again opens that solid. */
  const exported = new Map<string, MockSolid>();
  let exports = 0;
  const fingerprint = (solid: MockSolid) => ({ volumeMm3: solid.volumeMm3, faces: solid.faces.length, edges: solid.edges.length });
  const reply = (solid: MockSolid, id: number) => ({ id, ...encodeSolid(solid), fingerprint: fingerprint(solid) });
  const stepOf = (request: Body) => JSON.stringify([request.op, request.otherKey ?? null]);
  const subtree = (doc: Map<number, MockNode>, id: number) => {
    const gone = new Set([id]);
    for (const [child, node] of [...doc].sort(([a], [b]) => a - b)) if (node.parent !== null && gone.has(node.parent)) gone.add(child);
    return gone;
  };
  /**
   * As the engine's `edit`: for each tool tree in `request.tools`, deepest first, then the tree asked about, the op on
   * `parent` as a new node, then each replayed op on the last that built. The first that does not build is kept, broken,
   * with the rest, and so is a join whose tool step broke; nothing is kept in any tree when an edited op itself does not
   * build. Steps the mock does not build are kept too, unbuilt, as the engine keeps them.
   */
  const edit = (request: Body): Body => {
    type Level = { key: string; parent: number; node: number; op: Body; replay?: { id: number; op: Body }[] };
    const levels: Level[] = [...((request.tools ?? []) as Level[]), { key: String(request.key), parent: Number(request.parent), node: Number(request.node), op: request.op as Body, replay: request.replay as Level["replay"] }];
    const kept: [Map<number, MockNode>, number[]][] = [];
    const undo = (answer: Body) => {
      for (const [doc, ids] of kept) for (const id of ids) doc.delete(id);
      return answer;
    };
    // As the engine checks before it builds: each tree once, and each tool part feeding the join above it.
    if (new Set(levels.map((level) => level.key)).size !== levels.length) return { error: "One edit changes each tree once" };
    const tip = (level: Level) => level.replay?.at(-1)?.id ?? level.node;
    if (levels.some((level, at) => at > 0 && !(toolOf(level.op)?.key === levels[at - 1]!.key && toolOf(level.op)?.node === tip(levels[at - 1]!)))) {
      return { error: "Each tool tree's edit must feed the join above it" };
    }
    const solidOf = (made: Built) => ("error" in made ? made : "kept" in made ? made.kept : made);
    let ownPieces: MockSolid[] = [];
    let ownPins: MockSolid | null = null;
    const parts: Body[] = [];
    let below: { tip: number } | { error: string } | null = null;
    for (const [at, level] of levels.entries()) {
      const own = at === levels.length - 1;
      const doc = docs.get(level.key);
      const base = doc?.get(level.parent);
      if (!doc || !base) return undo(own ? { error: "unknown", missing: [doc ? level.parent : 0] } : toolMissing({ key: level.key, node: level.parent }));
      const replay = level.replay ?? [];
      const ids = [level.node, ...replay.map((step) => step.id)];
      if (ids.some((id) => doc.has(id))) return undo({ error: `Node ${ids.find((id) => doc.has(id))} is already in this tree for another step` });
      if (replay.some((step) => step.op.kind === "root")) return undo({ error: "A new solid's primitive can only be built again right under its root" });
      kept.push([doc, ids]);
      const built: Body[] = [];
      let broken: { id: number; error: string } | null = null;
      let last = level.parent;
      let tail = level.parent;
      for (const [index, step] of [{ id: level.node, op: level.op }, ...replay].entries()) {
        let made: MockSolid | { error: string } | null = null;
        if (!broken && index === 0 && below && "error" in below) broken = { id: step.id, error: `The tool object's step could not be rebuilt: ${below.error}` };
        if (!broken) {
          const whole = build({ call: "apply", key: level.key, op: step.op, parent: last, node: step.id }, doc.get(last)!.solid);
          if (own && index === 0 && "pieces" in whole) {
            ownPieces = whole.pieces;
            ownPins = whole.pins ?? null;
          }
          made = solidOf(whole);
          if ("error" in made) {
            // --- D9. keepBroken keeps a rebuilt piece's first later step broken, as the engine does.
            if (index === 0 && !(own && request.keepBroken === true)) return undo(made);
            broken = { id: step.id, error: made.error };
            made = null;
          }
        }
        if (made && !("error" in made)) {
          doc.set(step.id, { solid: made, parent: last, step: JSON.stringify([step.op, null]), op: step.op });
          built.push({ id: step.id, op: step.op, fingerprint: fingerprint(made) });
          last = step.id;
        } else {
          // Kept unbuilt, as the engine keeps it: in the tree, without a solid the mock could answer.
          doc.set(step.id, { solid: doc.get(tail)!.solid, parent: tail, step: JSON.stringify([step.op, null]), op: step.op, unbuilt: true });
        }
        tail = step.id;
      }
      if (!own) {
        parts.push({ key: level.key, built, ...(broken ? { broken } : {}) });
        below = broken ? { error: broken.error } : { tip: last };
        continue;
      }
      const pieceFields = (request.op as Body | undefined)?.kind === "partition" ? { parts: ownPieces.length + 1, pieces: startPieces(request, ownPieces), ...startPins(request, ownPins) } : {};
      return { ...reply(doc.get(last)!.solid, last), built, ...(broken ? { broken } : {}), ...(parts.length > 0 ? { tools: parts } : {}), ...pieceFields };
    }
    return { error: "no levels" };
  };
  /** --- Split to print, milestone 5. The pins start a tree of their own under `pinsKey`, as the engine's `start_pins` does. */
  const startPins = (request: Body, pins: MockSolid | null | undefined): Body => {
    const key = typeof request.pinsKey === "string" ? request.pinsKey : "";
    if (!pins || !key) return {};
    docs.set(key, new Map([[0, { solid: pins, parent: null, step: "" }]]));
    return { pins: { ...reply(pins, 0), key } };
  };
  /** --- Split to print. Each piece after the first with a key starts its own tree, as the engine's `start_pieces` does. */
  const startPieces = (request: Body, pieces: MockSolid[]) => {
    const keys = (request.pieceKeys ?? []) as (string | null)[];
    return pieces.map((piece, at) => {
      const key = keys[at];
      if (!key) return null;
      docs.set(key, new Map([[0, { solid: piece, parent: null, step: "" }]]));
      return { ...reply(piece, 0), key, part: at + 2 };
    });
  };
  const answer = async (request: Body): Promise<Body> => {
    const key = String(request.key);
    const doc = docs.get(key);
    if (request.call === "open") {
      const data = typeof request.dataB64 === "string" ? Buffer.from(request.dataB64, "base64").toString() : "";
      // The handler hears every open, and a STEP this mock wrote opens as the solid it was written from.
      const read = handlers.open(request);
      if ("error" in read) return read;
      const nodes = new Map<number, MockNode>([[0, { solid: exported.get(data) ?? read, parent: null, step: "" }]]);
      const later = new Map<number, { parent: number; op: Body }>();
      // Saved nodes come back as the ops that built them; a join whose tool's tree is not open waits for it.
      for (const saved of (request.nodes ?? []) as { id: number; parent: number; op: Body }[]) {
        const tool = toolOf(saved.op);
        if (later.has(saved.parent) || (tool && !toolHeld(tool))) {
          later.set(saved.id, { parent: saved.parent, op: saved.op });
          continue;
        }
        const built = handlers.apply?.({ ...request, call: "apply", op: saved.op, parent: saved.parent, node: saved.id }, nodes.get(saved.parent)!.solid, toolSolid(saved.op));
        if (built && !("error" in built)) nodes.set(saved.id, { solid: "kept" in built ? built.kept : built, parent: saved.parent, step: JSON.stringify([saved.op, null]), op: saved.op });
      }
      // As the engine: a step seeded from a solid this mock wrote holds that solid, and nothing above it is built for it.
      const seed = request.seed as { node: number; dataB64: string } | undefined;
      const seedSolid = seed ? exported.get(Buffer.from(seed.dataB64, "base64").toString()) : undefined;
      const seedStep = seed ? ((request.nodes ?? []) as { id: number; parent: number; op: Body }[]).find((saved) => saved.id === seed.node) : undefined;
      if (seedSolid && seedStep && !handlers.seedRefused?.(request)) {
        nodes.set(seedStep.id, { solid: seedSolid, parent: seedStep.parent, step: JSON.stringify([seedStep.op, null]), op: seedStep.op });
        later.delete(seedStep.id);
      }
      docs.set(key, nodes);
      waiting.set(key, later);
      const current = Number(request.current ?? 0);
      const wait = materialize(key, nodes, current);
      if (wait) return wait;
      const refused = request.seed ? handlers.seedRefused?.(request) : null;
      return { ...reply(nodes.get(current)!.solid, current), ...(refused ? { seedRefused: refused } : {}) };
    }
    if (request.call === "close") {
      const used = [...docs].some(([other, nodes]) => other !== key && [...nodes.values()].some((node) => toolOf(node.op)?.key === key));
      if (used) return { error: "A step of another part's history uses this part as its tool, so it stays open" };
      docs.delete(key);
      waiting.delete(key);
      return { ok: true };
    }
    if (!doc) return { error: "unknown", missing: [0] };
    const node = Number(request.call === "apply" || request.call === "edit" ? request.parent : request.node);
    const wait = materialize(key, doc, node);
    if (wait) return wait;
    const asked = toolOf(request.op);
    if (asked && (request.call === "apply" || request.call === "probe") && !toolHeld(asked)) return toolMissing(asked);
    const base = doc.get(node);
    if (!base) return { error: "unknown", missing: [node] };
    if (base.unbuilt && request.call !== "drop") return { error: "This step could not be rebuilt", broken: node };
    switch (request.call) {
      case "goto":
        return handlers.goto?.(request) ?? reply(base.solid, node);
      case "probe": {
        const answer = (await handlers.probe?.(request, base.solid)) ?? { ok: true };
        const shape = answer.ok === true && request.preview ? handlers.preview?.(request, base.solid, toolSolid(request.op)) : null;
        return shape ? { ...answer, preview: reply(shape, node) } : answer;
      }
      case "distance":
        return { id: node, distanceMm: handlers.distanceMm ?? 20 };
      // --- A5. Indexes of the edges one step made. The real call answers them on the current solid. ---
      case "stepEdges":
        return handlers.stepEdges?.(request, base.solid) ?? { edges: base.solid.edges.slice(0, 4).map((edge) => edge.id) };
      // --- Print transitions, auto-find: the edges that start in the air on the step's solid. Absent finds none.
      case "transitionFind":
        return handlers.transitionFind?.(request, base.solid, node) ?? { id: node, rows: [], curvedSkipped: 0 };
      case "edgeChain":
        return handlers.edgeChain?.(request, base.solid, node) ?? { id: node, edge: request.edge, edges: [request.edge], closed: false };
      // --- Recipe API 1.2 (and I5): a face's outline, the box of its corners in the frame asked for.
      case "faceOutline":
        return { id: node, ...faceOutline(request, base.solid) };
      case "drop": {
        const gone = subtree(doc, node);
        for (const id of gone) doc.delete(id);
        return { dropped: [...gone], current: 0 };
      }
      case "export": {
        // As the engine does: a piece whose tree it does not hold is a tool to open, named.
        for (const piece of Array.isArray(request.pieces) ? (request.pieces as ToolRef[]) : []) {
          if (!docs.has(piece.key)) return toolMissing(piece);
        }
        exports += 1;
        // A `brep` export starts as the engine's binary solid does, so the app takes it as that step exactly.
        const bytes = Buffer.from(request.format === "brep" ? `LIMEBREP 1 mock 0 *\nEDITED-${exports}` : `EDITED-STEP-${exports}`);
        exported.set(bytes.toString(), base.solid);
        // The STEP an older app would have written for the same export opens as the same solid (`olderFile`).
        exported.set(`EDITED-STEP-${exports}`, base.solid);
        // Kept: a spec that sets `exportMs` asks for a slow engine export; it is test data, not a wait.
        if (handlers.exportMs) await new Promise((resolve) => setTimeout(resolve, handlers.exportMs));
        return { bytesBase64: bytes.toString("base64"), byteLength: bytes.length };
      }
      case "apply":
        await handlers.applyGate?.(request);
        break;
      case "edit":
        return edit(request);
      default:
        return { error: `unexpected ${String(request.call)}` };
    }
    const id = Number(request.node);
    const known = doc.get(id);
    if (known) {
      if (known.parent !== node || known.step !== stepOf(request)) return { error: `Node ${id} is already in this tree for another step` };
      return reply(known.solid, id);
    }
    const built = build(request, base.solid);
    if ("error" in built) return built;
    if ("pieces" in built) {
      doc.set(id, { solid: built.kept, parent: node, step: stepOf(request), op: request.op as Body });
      const keyed = ((request.pieceKeys ?? []) as unknown[]).length > 0;
      return { ...reply(built.kept, id), op: request.op, parts: built.pieces.length + 1, ...(keyed ? { pieces: startPieces(request, built.pieces) } : {}), ...startPins(request, built.pins), ...(built.connectors ? { connectors: built.connectors } : {}) };
    }
    if ("kept" in built) {
      doc.set(id, { solid: built.kept, parent: node, step: stepOf(request), op: request.op as Body });
      // As the engine: the piece goes out only to start its own tree.
      if (!request.otherKey) return { ...reply(built.kept, id), op: request.op };
      const otherKey = String(request.otherKey);
      docs.set(otherKey, new Map([[0, { solid: built.other, parent: null, step: "" }]]));
      return { ...reply(built.kept, id), op: request.op, other: { ...reply(built.other, 0), key: otherKey } };
    }
    doc.set(id, { solid: built, parent: node, step: stepOf(request), op: request.op as Body });
    return { ...reply(built, id), op: request.op };
  };
  await page.route("**/api/model/tree", async (route: Route) => {
    const request = route.request().postDataJSON() as Body;
    // The import's count of a STEP file's solids is no step of a tree: one solid, unless the spec says otherwise.
    if (request.call === "stepSolids") {
      await route.fulfill({ json: handlers.stepSolids?.(request) ?? { solids: [{ name: "", volumeMm3: 0 }] } });
      return;
    }
    // Prepare and Pose ask the kernel for a solid's plate-mesh normals (src/app/plate-shading-warm.ts), stateless and
    // for drawing only. The mock meshes no STEP: those parts are drawn as before, and the call is no step of a tree.
    if (request.call === "meshStep") {
      await route.fulfill({ json: { error: "The mock meshes no STEP." } });
      return;
    }
    // Split to print's fit coupon is stateless too: the plate and the pin as STEP files.
    if (request.call === "fitCoupon") {
      calls.push(request);
      await route.fulfill({ json: handlers.fitCoupon?.(request) ?? { error: "The mock builds no coupon." } });
      return;
    }
    // Text with real fonts: the card's layout is stateless too, outlines of the letters and the ones too thin for the nozzle.
    if (request.call === "textLayout") {
      calls.push(request);
      await route.fulfill({ json: handlers.textLayout?.(request) ?? { error: "The mock lays out no text." } });
      return;
    }
    // Text milestone 4: the person's fonts, likewise stateless.
    if (request.call === "textFontAdd") {
      calls.push(request);
      await route.fulfill({ json: handlers.textFontAdd?.(request) ?? { error: "The mock reads no fonts." } });
      return;
    }
    if (request.call === "textFontPack") {
      calls.push(request);
      await route.fulfill({ json: handlers.textFontPack?.(request) ?? { error: "The mock packs no fonts." } });
      return;
    }
    // Text on a cylinder or a cone: the layout on the face under the anchor, read on the node's solid.
    if (request.call === "textCurved") {
      calls.push(request);
      await route.fulfill({ json: handlers.textCurved?.(request) ?? { error: "The mock lays out no text on a curve." } });
      return;
    }
    calls.push(request);
    const body = await answer(request);
    // As the engine: a step's answer lists the steps of its tree that hold a solid; the mock holds them all.
    const doc = docs.get(String(request.key));
    const step = typeof body.id === "number" && typeof body.error !== "string";
    await route.fulfill({ json: handlers.held && step && doc ? { ...body, held: [...doc.keys()].sort((a, b) => a - b) } : body });
  });
  const of = (call: string) => calls.filter((request) => request.call === call);
  return {
    calls,
    of,
    sent: async (call, after) => {
      await expect.poll(() => of(call).length).toBeGreaterThan(after);
      return of(call).at(-1)!;
    },
    forget: () => {
      docs.clear();
      waiting.clear();
    },
  };
}

/** A face's outline as the engine answers `faceOutline`: here the box of its triangles' corners in the request's frame. */
export function faceOutline(request: Body, solid: MockSolid): Body {
  const face = Number(request.face);
  const f = (Array.isArray(request.frame) ? request.frame : [0, 0, 0, 1, 0, 0, 0, 1, 0]).map(Number);
  const inset = Number(request.insetMm ?? 0) || 0;
  const us: number[] = [];
  const vs: number[] = [];
  solid.triangles.forEach((owner, tri) => {
    if (owner !== face) return;
    for (let k = 0; k < 3; k += 1) {
      const d = [0, 1, 2].map((axis) => solid.positions[tri * 9 + k * 3 + axis]! - f[axis]!);
      us.push(d[0]! * f[3]! + d[1]! * f[4]! + d[2]! * f[5]!);
      vs.push(d[0]! * f[6]! + d[1]! * f[7]! + d[2]! * f[8]!);
    }
  });
  if (us.length === 0) return { error: "That face is not on this solid." };
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  const [u0, u1, v0, v1] = [Math.min(...us) + inset, Math.max(...us) - inset, Math.min(...vs) + inset, Math.max(...vs) - inset].map(r) as [number, number, number, number];
  if (u1 <= u0 || v1 <= v0) return { loops: [], regions: [], areaMm2: 0 };
  const outer = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  return { loops: [{ start: outer[0], segments: [...outer.slice(1), outer[0]].map((to) => ({ kind: "line", to })) }], regions: [{ outer, holes: [] }], areaMm2: r((u1 - u0) * (v1 - v0)) };
}

/**
 * A saved project as an app before version 3 wrote it: version 2, each solid (`brep`) the STEP the mock would have
 * written in its place, which the mock opens as the same solid.
 */
export function olderFile(saved: Buffer): Buffer {
  const doc = JSON.parse(unpackLime(saved).toString("utf8")) as { version: number; objects?: { brep?: { name: string; bytesBase64: string; byteLength: number; hash: string } }[] };
  doc.version = 2;
  for (const obj of doc.objects ?? []) {
    if (!obj.brep) continue;
    const text = Buffer.from(obj.brep.bytesBase64, "base64").toString();
    const step = Buffer.from(text.replace(/^LIMEBREP 1 mock 0 \*\nEDITED-/, "EDITED-STEP-"));
    obj.brep = { name: obj.brep.name.replace(/\.brep$/, ".step"), bytesBase64: step.toString("base64"), byteLength: step.length, hash: fnv1aHex(step) };
  }
  return Buffer.from(JSON.stringify(doc));
}
