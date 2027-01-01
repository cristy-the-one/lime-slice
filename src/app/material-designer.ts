/**
 * The material designer (docs/plan-materials.md, M5): nodes on a board, joined by their plugs, and the material they make
 * on a ball or on the part itself, drawn by Pose's own surfaces. It starts from the part's material, never from nothing.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { askedMade, LOOKS, lookOf, withChoice, type Look, type MadeMaterial } from "../looks.ts";
import { bridge, roomFor, type Offer } from "../material-hints.ts";
import { compileMaterial, FORMS, MATH_OPS, MAX_NODES, MAX_STOPS, NODES, SHAPES, SURFACE, type Graph, type Input, type MaterialNode, type MathOp, type NodeKind, type Plug } from "../material-nodes.ts";
import { DENSITY_RANGE } from "../part-material.ts";
import { paletteColour } from "../part-colour.ts";
import { poseSurfaces } from "../pose-surface.ts";
import { mountStudioLights } from "../viewport-chrome.ts";
import { meshSeat } from "../plate.ts";
import { markProjectDirty } from "../project-dirty.ts";
import { make } from "../ui/dom.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { flushEdit, noteEdit } from "./history.ts";
import { mountHints } from "./material-designer-hints.ts";
import { forgetMaterial, keepMaterial, myMaterials } from "./my-materials.ts";
import { state } from "./state.ts";

interface Draft { name: string; density: number | null; look: Look; graph: Graph; surfaceAt: [number, number] }
/** 2.6 × 9 is 23.400000000000002 to the computer. A field says 23.4. */
const shortNumber = (value: unknown): string => String(Number(Number(value).toPrecision(6)));
type Slot = { plug: Plug; label: string; value?: number | string; min?: number; max?: number; typed?: true };
/** The nodes by what they are for, as the list shows them. */
const FAMILIES: [string, NodeKind[]][] = [["Patterns", ["noise", "rings", "stripes", "checks", "bricks", "cells", "distance", "angle"]], ["Colours", ["ramp", "mix", "partColour"]], ["Numbers", ["math", "range", "repeat"]], ["Places", ["bend", "stretch", "move", "place"]]];

const isLink = (input: Input | undefined): input is { node: string } => typeof input === "object" && input !== null;
const slotsOf = (id: string, node?: MaterialNode): Record<string, Slot> => (id === "surface" ? SURFACE : NODES[node!.kind].in) as Record<string, Slot>;

/** A look as a draft: its own nodes, or one plain surface in its numbers. */
function draftOf(name: string | null, look: Look): Draft {
  const made = "name" in look ? (look as MadeMaterial).name : null;
  const graph = structuredClone(look.graph ?? { nodes: [], surface: { colour: look.colour || { node: "own" } } } as Graph);
  if (isLink(graph.surface.colour) && graph.surface.colour.node === "own" && !graph.nodes.some((node) => node.id === "own")) graph.nodes.push({ id: "own", kind: "partColour", at: [80, 80] });
  graph.surface = { colour: look.colour || "#ffffff", roughness: look.roughness, metal: look.metal, coat: look.coat, clear: look.clear, ...graph.surface };
  graph.nodes.forEach((node, i) => (node.at ??= [40 + 200 * (i % 4), 40 + 160 * Math.floor(i / 4)]));
  return { name: made ?? `my ${name ?? "plastic"}`, density: look.density ?? null, look, graph, surfaceAt: [Math.max(300, ...graph.nodes.map((node) => node.at![0] + 230)), 60] };
}

let open: (() => void) | null = null;

export function openMaterialDesigner(): void {
  if (open) return;
  const part = state.plate.objects.find((obj) => obj.id === state.plate.selectedId);
  if (state.stage !== "pose" || !part) return void pushToast("Select a part in Pose first.", "error");
  const shown = lookOf(part), own = part.color ?? paletteColour(Math.max(0, state.plate.objects.indexOf(part)));
  let draft = draftOf(shown.name, shown.look);
  // --- Undo inside the designer: every settled state, as text.
  let past: string[] = [JSON.stringify(draft)], now = 0;
  const settle = () => {
    const text = JSON.stringify(draft);
    if (text === past[now]) return;
    past = [...past.slice(0, now + 1), text].slice(-200);
    now = past.length - 1;
    chrome();
    hints.refresh();
  };
  const travel = (step: number) => {
    if (!past[now + step]) return;
    hints.close();
    now += step;
    aside = null;
    fresh = new Set();
    draft = JSON.parse(past[now]!) as Draft;
    drawBoard();
    chrome();
  };
  // --- An offer tried on: the draft steps aside for it, and comes back when the pointer leaves.
  let aside: Draft | null = null, fresh = new Set<string>(), stood: typeof view | null = null;
  const wear = (offer: Offer | null) => {
    if (!offer && !aside) return;
    draft = aside ?? draft;
    aside = offer ? draft : null;
    if (offer) draft = { ...draft, graph: structuredClone(offer.board.graph) };
    fresh = new Set(offer?.fresh);
    if (stood) Object.assign(view, stood);
    stood = null;
    place();
    drawBoard();
    // New nodes outside the view are brought into it, and the view comes back with the draft.
    if (offer && !freshSeen()) { stood = { ...view }; fit(); }
  };
  const freshSeen = () => {
    const box = board.getBoundingClientRect(), left = box.left + hints.covered();
    return [...fresh].every((id) => { const at = layer.querySelector(`[data-node="${CSS.escape(id)}"]`)!.getBoundingClientRect(); return at.left >= left && at.top >= box.top && at.right <= box.right && at.bottom <= box.bottom; });
  };
  const take = (offer: Offer, from: "hint" | "effect" | "wire") => {
    draft = { ...(aside ?? draft), graph: structuredClone(offer.board.graph) };
    aside = null;
    fresh = new Set(offer.fresh);
    if (stood) Object.assign(view, stood);
    stood = null;
    place();
    drawBoard();
    if (from === "effect" || !freshSeen()) fit();
    settle();
    fresh = new Set();
    // The button that was pressed is gone with its bubble. The keys stay here.
    if (from === "hint") board.focus({ preventScroll: true });
  };

  const root = make("div", { id: "materialDesigner", className: "designer", role: "dialog", "aria-modal": "true", "aria-label": "Material designer" });
  const before = document.activeElement as HTMLElement | null;
  const bar = make("div", { className: "designer-bar" }), board = make("div", { className: "designer-board", tabIndex: 0, "aria-label": "Nodes" }), layer = make("div", { className: "designer-layer" });
  const side = make("div", { className: "designer-side" }), said = make("p", { className: "designer-said", role: "status" });
  const wires = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  wires.setAttribute("class", "designer-wires");
  board.append(layer);
  root.append(bar, board, side);

  // --- The bar: add a node, start from another material, undo.
  const button = (text: string, id: string, tip = "") => make("button", { type: "button", className: "btn", id, textContent: text, ...(tip ? { "data-tip": tip } : {}) });
  const add = make("select", { id: "designerAdd", "aria-label": "Add a node" }, make("option", { value: "", textContent: "Add a node…" }), ...FAMILIES.map(([label, kinds]) => make("optgroup", { label }, ...kinds.map((kind) => make("option", { value: kind, textContent: NODES[kind].label })))));
  const start = make("select", { id: "designerStart", "aria-label": "Start from a material" }, make("option", { value: "", textContent: "Start from…" }));
  for (const one of myMaterials()) start.append(make("option", { value: `my:${one.name}`, textContent: one.name }));
  for (const [name, look] of LOOKS) if (name !== "nothing") start.append(make("option", { value: name, textContent: `${name}${look.graph ? " (nodes)" : ""}` }));
  const undo = button("Undo", "designerUndo"), redo = button("Redo", "designerRedo"), fitView = button("Fit", "designerFit", "Show every node."), shut = button("Close", "designerClose");

  // --- The side: the preview, the name and the weight, and what to do with it.
  const canvas = make("canvas", { className: "designer-preview", "aria-label": "Preview" });
  const shape = make("select", { id: "designerShape", "aria-label": "Shown on" }, make("option", { value: "ball", textContent: "Ball" }), make("option", { value: "block", textContent: "Block" }), make("option", { value: "part", textContent: part.name }));
  const nameInput = make("input", { id: "designerName", type: "text", maxLength: 60, spellcheck: false });
  const densityInput = make("input", { id: "designerDensity", type: "number", min: String(DENSITY_RANGE.min), max: String(DENSITY_RANGE.max), step: "any", placeholder: "as printed" });
  const keep = make("input", { id: "designerKeep", type: "checkbox", checked: true });
  const save = make("button", { type: "button", className: "btn primary", id: "designerSave", textContent: "Save and use" });
  const forget = button("Forget", "designerForget", "Take it out of your materials. Parts made of it keep it.");
  side.append(
    canvas, make("label", {}, make("span", { textContent: "Shown on" }), shape), make("label", {}, make("span", { textContent: "Name" }), nameInput), make("label", {}, make("span", { textContent: "Density, g/cm³" }), densityInput),
    make("label", { className: "designer-check" }, keep, make("span", { textContent: "Keep for every project" })), said, make("div", { className: "designer-actions" }, save, forget),
  );
  save.dataset.tip = `Make ${part.name} of it. Every part made of a material by this name changes with it.`;

  // --- The preview, drawn when something changes.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.1, 1e5), surfaces = poseSurfaces(renderer);
  camera.up.set(0, 0, 1);
  mountStudioLights(scene, "z-up");
  const orbit = new OrbitControls(camera, canvas);
  orbit.enablePan = false;
  const geometries: Record<string, () => THREE.BufferGeometry> = {
    ball: () => new THREE.SphereGeometry(14, 96, 64).rotateX(Math.PI / 2),
    block: () => new THREE.BoxGeometry(24, 24, 24),
    part: () => { const made = new THREE.BufferGeometry(); made.setAttribute("position", new THREE.BufferAttribute(part.sourcePos.slice(), 3)); made.computeVertexNormals(); return made.translate(0, 0, meshSeat(part.bytes) ?? 0); },
  };
  const mesh = new THREE.Mesh(geometries.ball!());
  mesh.visible = false;
  scene.add(mesh);
  const frameShape = () => {
    mesh.geometry.computeBoundingSphere();
    const { center, radius } = mesh.geometry.boundingSphere!;
    orbit.target.copy(center);
    camera.position.copy(center).add(new THREE.Vector3(0.45, -0.8, 0.5).normalize().multiplyScalar(radius * 4.1));
    camera.near = radius / 50;
    camera.far = radius * 50;
    camera.updateProjectionMatrix();
    orbit.update();
  };
  let wanted = 0;
  const paint = () => {
    if (wanted) return;
    wanted = requestAnimationFrame(() => {
      wanted = 0;
      const size = Math.max(64, canvas.clientWidth);
      renderer.setPixelRatio(devicePixelRatio || 1);
      renderer.setSize(size, size, false);
      renderer.render(scene, camera);
    });
  };
  orbit.addEventListener("change", paint);
  // Other nodes need another shader. It is built beside the window, one at a time, and the ball keeps its look until then.
  let dressing = false, closed = false, waiting: Look | null = null;
  const letGo = () => { mesh.geometry.dispose(); renderer.dispose(); renderer.forceContextLoss(); };
  const dress = (look: Look) => {
    if (dressing) return void (waiting = look);
    dressing = true;
    const made = surfaces.of(look, own, "part");
    void renderer.compileAsync(new THREE.Mesh(mesh.geometry, made), camera, scene).then(() => {
      dressing = false;
      if (closed) return letGo();
      mesh.material = made;
      mesh.visible = true;
      surfaces.sweep();
      paint();
      const next = waiting;
      waiting = null;
      if (next) dress(next);
    });
  };
  /** The material as it stands, or why it is none. */
  const material = (): MadeMaterial | { reason: string } => {
    const s = draft.graph.surface, plain = (key: "roughness" | "metal" | "coat" | "clear") => (typeof s[key] === "number" ? s[key] : draft.look[key]);
    const colour = typeof s.colour === "string" ? s.colour : draft.look.colour || own;
    return askedMade({ ...draft.look, name: draft.name, ...(draft.density === null ? { density: undefined } : { density: draft.density }), colour, roughness: plain("roughness"), metal: plain("metal"), coat: plain("coat"), clear: plain("clear"), graph: draft.graph });
  };
  const show = () => {
    const made = material(), compiled = compileMaterial(draft.graph);
    said.textContent = "reason" in compiled ? compiled.reason : "reason" in made ? made.reason : "";
    save.disabled = "reason" in made;
    if ("reason" in compiled) return;
    const look: Look = "reason" in made ? { ...draft.look, graph: draft.graph } : made;
    dress(structuredClone(look));
  };

  // --- The board.
  const view = { x: 0, y: 0, zoom: 1 };
  const place = () => { layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`; };
  const nodeOf = (id: string) => draft.graph.nodes.find((node) => node.id === id);
  const inputsOf = (id: string): Record<string, Input> => (id === "surface" ? (draft.graph.surface as Record<string, Input>) : (nodeOf(id)!.in ??= {}));
  const placeOf = (id: string) => (id === "surface" ? draft.surfaceAt : nodeOf(id)!.at!);
  const plugAt = (node: string, key: string): [number, number] | null => {
    const plug = layer.querySelector<HTMLElement>(`[data-node="${CSS.escape(node)}"] [data-plug="${key}"]`);
    if (!plug) return null;
    const a = plug.getBoundingClientRect(), b = layer.getBoundingClientRect();
    return [(a.left + a.width / 2 - b.left) / view.zoom, (a.top + a.height / 2 - b.top) / view.zoom];
  };
  const curve = (a: [number, number], b: [number, number]) => { const bend = Math.max(40, Math.abs(b[0] - a[0]) / 2); return `M${a[0]} ${a[1]} C${a[0] + bend} ${a[1]} ${b[0] - bend} ${b[1]} ${b[0]} ${b[1]}`; };
  const wire = (from: [number, number], to: [number, number], plug: Plug, loose = false) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", curve(from, to));
    path.setAttribute("class", `designer-wire is-${plug}${loose ? " is-loose" : ""}`);
    wires.append(path);
  };
  let loose: { from: string; plug: Plug; to: [number, number] } | null = null;
  const drawWires = () => {
    wires.replaceChildren();
    for (const id of [...draft.graph.nodes.map((node) => node.id), "surface"]) for (const [key, input] of Object.entries(inputsOf(id))) {
      if (!isLink(input)) continue;
      const a = plugAt(input.node, "out"), b = plugAt(id, `in-${key}`);
      if (a && b) wire(a, b, slotsOf(id, nodeOf(id))[key]!.plug);
    }
    if (loose) { const a = plugAt(loose.from, "out"); if (a) wire(a, loose.to, loose.plug, true); }
    for (const plug of layer.querySelectorAll<HTMLElement>("[data-plug]")) {
      const takes = plug.dataset.plug !== "out", through = loose?.plug === "number" && plug.dataset.gives === "colour" && takes;
      plug.dataset.fits = through ? "through" : String(!loose || (takes && plug.dataset.gives === loose.plug));
      if (through) plug.dataset.via = "+ Colour ramp"; else delete plug.dataset.via;
    }
  };
  const changed = (redraw = true) => { if (redraw) drawBoard(); else drawWires(); show(); };
  /** Joins an output to an input, unless the node would wait for itself. */
  const join = (from: string, to: string, key: string) => {
    const inputs = inputsOf(to), was = inputs[key];
    inputs[key] = { node: from };
    const compiled = compileMaterial(draft.graph);
    if ("reason" in compiled) {
      if (was === undefined) delete inputs[key];
      else inputs[key] = was;
      said.textContent = compiled.reason;
      return drawWires();
    }
    changed();
    settle();
  };
  /** Puts a wire into an input. A number goes to a colour through a Colour ramp. */
  const plugIn = (from: string, to: string, key: string): boolean => {
    const slot = slotsOf(to, nodeOf(to))[key], gives = NODES[nodeOf(from)!.kind].gives;
    if (!slot || slot.typed) return false;
    if (slot.plug === gives) { join(from, to, key); return true; }
    const offer = bridge({ graph: draft.graph, surfaceAt: draft.surfaceAt }, from, to, key), built = offer && compileMaterial(offer.board.graph);
    if (!offer || !built) return false;
    if ("reason" in built) { said.textContent = built.reason; drawWires(); } else take(offer, "wire");
    return true;
  };
  const control = (id: string, key: string, slot: Slot): HTMLElement | null => {
    const inputs = inputsOf(id), value = inputs[key];
    if (isLink(value) || slot.plug === "place") return null;
    if (slot.plug === "colour") {
      const input = make("input", { type: "color", value: String(value ?? slot.value), "aria-label": slot.label });
      input.addEventListener("input", () => { inputs[key] = input.value; show(); });
      input.addEventListener("change", settle);
      return input;
    }
    const input = make("input", { type: "number", value: shortNumber(value ?? slot.value), min: String(slot.min), max: String(slot.max), step: "any", "aria-label": slot.label });
    const set = (v: number) => { inputs[key] = Math.min(slot.max!, Math.max(slot.min!, v)); show(); };
    input.addEventListener("input", () => { if (Number.isFinite(input.valueAsNumber)) set(input.valueAsNumber); });
    input.addEventListener("change", () => { input.value = shortNumber(inputs[key] ?? slot.value); settle(); });
    return input;
  };
  /** A number's name is its handle: drag it sideways. */
  const scrub = (label: HTMLElement, id: string, key: string, slot: Slot) => {
    label.classList.add("is-handle");
    label.addEventListener("pointerdown", (ev) => {
      const input = label.parentElement!.querySelector<HTMLInputElement>('input[type="number"]');
      if (!input || ev.button) return;
      ev.preventDefault();
      ev.stopPropagation();
      label.setPointerCapture(ev.pointerId);
      const from = Number(input.value), x = ev.clientX, span = slot.max! <= 1 ? 1 : Math.max(1, Math.abs(from) * 2);
      const move = (to: PointerEvent) => {
        const v = Math.min(slot.max!, Math.max(slot.min!, from + ((to.clientX - x) / 180) * span));
        input.value = String(Number(v.toPrecision(3)));
        inputsOf(id)[key] = Number(input.value);
        show();
      };
      const up = () => { label.removeEventListener("pointermove", move); settle(); };
      label.addEventListener("pointermove", move);
      label.addEventListener("pointerup", up, { once: true });
      label.addEventListener("pointercancel", up, { once: true });
    });
  };
  const plugButton = (id: string, plug: string, gives: Plug, label: string) => make("button", { type: "button", className: `designer-plug is-${gives}`, "data-plug": plug, "data-gives": gives, "aria-label": label, "data-of": id });
  const drawNode = (id: string): HTMLElement => {
    const node = nodeOf(id), kind = node && NODES[node.kind], box = make("div", { className: `designer-node${node ? "" : " is-surface"}${fresh.has(id) ? " is-fresh" : ""}`, "data-node": id, role: "group", "aria-label": kind?.label ?? "Surface" });
    const [x, y] = placeOf(id);
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    const head = make("div", { className: "designer-node-head" }, make("b", { textContent: kind?.label ?? "Surface" }));
    if (node) {
      const away = make("button", { type: "button", className: "designer-away", "aria-label": `Delete ${kind!.label}`, textContent: "×" });
      away.addEventListener("click", () => remove(id));
      head.append(away, plugButton(id, "out", kind!.gives, `${kind!.label}: its result`));
    }
    box.append(head);
    for (const [key, slot] of Object.entries(slotsOf(id, node))) {
      const label = make("span", { textContent: slot.label }), row = make("div", { className: "designer-row", "data-key": key }, ...(slot.typed ? [] : [plugButton(id, `in-${key}`, slot.plug, `${kind?.label ?? "Surface"}: ${slot.label}`)]), label);
      const field = control(id, key, slot);
      if (field) row.append(field);
      if (field && slot.plug === "number") scrub(label, id, key, slot);
      box.append(row);
    }
    const pick = (label: string, options: readonly string[], value: string, set: (v: string) => void) => {
      const select = make("select", { "aria-label": label }, ...options.map((v) => make("option", { value: v, textContent: v, selected: v === value })));
      select.addEventListener("change", () => { set(select.value); show(); settle(); });
      box.append(make("div", { className: "designer-row is-setting" }, make("span", { textContent: label }), select));
    };
    if (kind && "shape" in kind) pick("From a", SHAPES, node!.shape ?? "point", (v) => { node!.shape = v as (typeof SHAPES)[number]; drawBoard(); });
    if (kind && "axis" in kind && !("shape" in kind && (node!.shape ?? "point") === "point")) pick("Axis", ["x", "y", "z"], node!.axis ?? "z", (v) => (node!.axis = v as "x" | "y" | "z"));
    if (kind && "op" in kind) pick("Does", MATH_OPS, node!.op ?? "multiply", (v) => (node!.op = v as MathOp));
    if (kind && "form" in kind) pick("Goes", FORMS, node!.form ?? "up and down", (v) => (node!.form = v as (typeof FORMS)[number]));
    if (kind && "edge" in kind) pick("Gives", ["numbers", "edges"], node!.edge ? "edges" : "numbers", (v) => { if (v === "numbers") delete node!.edge; else node!.edge = true; });
    if (kind && "stops" in kind) {
      pick("Edges", ["soft", "hard"], node!.hard ? "hard" : "soft", (v) => { if (v === "soft") delete node!.hard; else node!.hard = true; });
      const stops = node!.stops!;
      stops.forEach((stop, i) => {
        const at = make("input", { type: "range", min: "0", max: "1", step: "0.01", value: String(stop[0]), "aria-label": `Stop ${i + 1}: place` }), colour = make("input", { type: "color", value: stop[1], "aria-label": `Stop ${i + 1}: colour` });
        at.addEventListener("input", () => { stop[0] = Math.min(stops[i + 1]?.[0] ?? 1, Math.max(stops[i - 1]?.[0] ?? 0, Number(at.value))); show(); });
        at.addEventListener("change", () => { at.value = String(stop[0]); settle(); });
        colour.addEventListener("input", () => { stop[1] = colour.value; show(); });
        colour.addEventListener("change", settle);
        const drop = make("button", { type: "button", className: "designer-away", "aria-label": `Delete stop ${i + 1}`, textContent: "×", disabled: stops.length <= 2 });
        drop.addEventListener("click", () => { stops.splice(i, 1); changed(); settle(); });
        box.append(make("div", { className: "designer-row is-stop" }, at, colour, drop));
      });
      const more = make("button", { type: "button", className: "btn", textContent: "Add a stop", disabled: stops.length >= MAX_STOPS });
      more.addEventListener("click", () => { const [a, b] = stops.slice(-2) as [[number, string], [number, string]]; stops.splice(-1, 0, [(a[0] + b[0]) / 2, b[1]]); changed(); settle(); });
      box.append(make("div", { className: "designer-row" }, more));
    }
    return box;
  };
  function drawBoard(): void {
    const active = document.activeElement as HTMLElement | null, inside = layer.contains(active), held = active?.closest<HTMLElement>("[data-key]"), of = active?.closest<HTMLElement>("[data-node]")?.dataset.node, plug = active?.dataset.plug;
    layer.replaceChildren(wires, ...draft.graph.nodes.map((node) => drawNode(node.id)), drawNode("surface"));
    // Drawn anew, the board keeps the focus, or the next key would go to the window behind.
    if (inside) (layer.querySelector<HTMLElement>(`[data-node="${CSS.escape(of!)}"] ${plug ? `[data-plug="${plug}"]` : `[data-key="${held?.dataset.key}"] input`}`) ?? board).focus({ preventScroll: true });
    nameInput.value = draft.name;
    densityInput.value = draft.density === null ? "" : String(draft.density);
    drawWires();
    hints.mark(draft.graph);
    show();
  }
  function remove(id: string): void {
    draft.graph.nodes = draft.graph.nodes.filter((node) => node.id !== id);
    for (const at of [...draft.graph.nodes.map((node) => node.id), "surface"]) { const inputs = inputsOf(at); for (const [key, input] of Object.entries(inputs)) if (isLink(input) && input.node === id) delete inputs[key]; }
    changed();
    settle();
  }
  const fit = () => {
    const ids = [...draft.graph.nodes.map((node) => node.id), "surface"].map((id) => ({ at: placeOf(id), box: layer.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)! }));
    const lo = [Math.min(...ids.map((n) => n.at[0])), Math.min(...ids.map((n) => n.at[1]))], hi = [Math.max(...ids.map((n) => n.at[0] + n.box.offsetWidth)), Math.max(...ids.map((n) => n.at[1] + n.box.offsetHeight))];
    // A surface alone stands to the right: what feeds it comes from the left.
    const left = hints.covered() + (ids.length === 1 ? board.clientWidth * 0.35 : 0), wide = board.clientWidth - left;
    view.zoom = Math.min(1.1, Math.max(0.3, Math.min((wide - 60) / (hi[0]! - lo[0]!), (board.clientHeight - 60) / (hi[1]! - lo[1]!))));
    view.x = left + (wide - (lo[0]! + hi[0]!) * view.zoom) / 2;
    view.y = (board.clientHeight - (lo[1]! + hi[1]!) * view.zoom) / 2;
    place();
    drawWires();
  };
  const inLayer = (ev: PointerEvent): [number, number] => { const box = layer.getBoundingClientRect(); return [(ev.clientX - box.left) / view.zoom, (ev.clientY - box.top) / view.zoom]; };

  const hints = mountHints({
    root, board, layer, colour: own, wear, take,
    now: () => ({ graph: (aside ?? draft).graph, surfaceAt: (aside ?? draft).surfaceAt }),
    look: (graph) => ({ ...draft.look, graph }),
    busy: () => loose !== null,
  });
  bar.append(make("h2", { textContent: "Material designer" }), add, hints.effects, start, undo, redo, fitView, make("span", { className: "designer-gap" }), hints.toggle, shut);

  // --- Dragging: a plug draws a wire, a head moves its node, the board pans.
  board.addEventListener("pointerdown", (ev) => {
    const target = ev.target as HTMLElement, plug = target.closest<HTMLElement>("[data-plug]"), id = target.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (ev.button > 1) return;
    if (plug && id) {
      ev.preventDefault();
      const key = plug.dataset.plug!;
      // A second press joins what the first picked up.
      if (loose && key !== "out" && plug.dataset.fits !== "false") { const from = loose.from; loose = null; return void plugIn(from, id, key.slice(3)); }
      if (key === "out") loose = { from: id, plug: plug.dataset.gives as Plug, to: inLayer(ev) };
      else {
        const inputs = inputsOf(id), input = inputs[key.slice(3)];
        if (!isLink(input)) return;
        loose = { from: input.node, plug: plug.dataset.gives as Plug, to: inLayer(ev) };
        delete inputs[key.slice(3)];
        changed();
      }
      const from = [ev.clientX, ev.clientY];
      const move = (to: PointerEvent) => { if (loose) { loose.to = inLayer(to); drawWires(); } };
      const up = (to: PointerEvent) => {
        removeEventListener("pointermove", move);
        const on = document.elementFromPoint(to.clientX, to.clientY)?.closest<HTMLElement>(".designer-row, [data-plug]"), end = on?.closest<HTMLElement>("[data-node]")?.dataset.node;
        const into = on?.dataset.key ?? on?.dataset.plug?.replace(/^in-/, "");
        const held = loose, still = Math.hypot(to.clientX - from[0]!, to.clientY - from[1]!) < 5;
        // A click keeps the wire in hand, for the next press or for the keyboard.
        if (held && still && key === "out") return drawWires();
        loose = null;
        if (held && end && into && into !== "out" && plugIn(held.from, end, into)) return;
        drawWires();
        settle();
        // Let go over nothing, a result asks what it could go into.
        if (held && key === "out" && !end) hints.open(held.from, "out", { x: to.clientX, y: to.clientY });
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up, { once: true });
      return drawWires();
    }
    if (loose) { loose = null; drawWires(); }
    const head = target.closest(".designer-node-head");
    if (head && !target.closest("button") && id) {
      ev.preventDefault();
      const at = placeOf(id), from = [at[0], at[1]], x = ev.clientX, y = ev.clientY, box = target.closest<HTMLElement>("[data-node]")!;
      const move = (to: PointerEvent) => {
        at[0] = Math.round(from[0]! + (to.clientX - x) / view.zoom);
        at[1] = Math.round(from[1]! + (to.clientY - y) / view.zoom);
        box.style.left = `${at[0]}px`;
        box.style.top = `${at[1]}px`;
        drawWires();
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", () => { removeEventListener("pointermove", move); settle(); }, { once: true });
    } else if (!id) {
      const x = ev.clientX - view.x, y = ev.clientY - view.y;
      const move = (to: PointerEvent) => { view.x = to.clientX - x; view.y = to.clientY - y; place(); };
      addEventListener("pointermove", move);
      addEventListener("pointerup", () => removeEventListener("pointermove", move), { once: true });
    }
  });
  // Enter or Space on a plug picks its wire up, and puts it into another.
  board.addEventListener("click", (ev) => {
    const plug = (ev.target as HTMLElement).closest<HTMLElement>("[data-plug]"), id = plug?.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (ev.detail !== 0 || !plug || !id) return;
    hints.close();
    if (plug.dataset.plug === "out") { loose = { from: id, plug: plug.dataset.gives as Plug, to: plugAt(id, "out")! }; return drawWires(); }
    const key = plug.dataset.plug!.slice(3);
    if (loose && plug.dataset.fits !== "false") { const from = loose.from; loose = null; plugIn(from, id, key); }
    else if (isLink(inputsOf(id)[key])) { delete inputsOf(id)[key]; changed(); settle(); }
  });
  board.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const zoom = Math.min(2, Math.max(0.25, view.zoom * Math.exp(-ev.deltaY * 0.0012))), box = board.getBoundingClientRect(), x = ev.clientX - box.left, y = ev.clientY - box.top;
    view.x = x - ((x - view.x) * zoom) / view.zoom;
    view.y = y - ((y - view.y) * zoom) / view.zoom;
    view.zoom = zoom;
    place();
  }, { passive: false });

  add.addEventListener("change", () => {
    const kind = add.value as NodeKind;
    add.value = "";
    if (!kind) return;
    if (draft.graph.nodes.length >= MAX_NODES) return void (said.textContent = `A material takes at most ${MAX_NODES} nodes.`);
    let n = 1;
    while (nodeOf(`${kind}${n}`)) n++;
    const id = `${kind}${n}`, middle: [number, number] = [Math.round((board.clientWidth * 0.4 - view.x) / view.zoom), Math.round((board.clientHeight * 0.4 - view.y) / view.zoom)];
    const node: MaterialNode = { id, kind, in: {}, ...("stops" in NODES[kind] ? { stops: [[0, "#3a2a20"], [1, "#d9b98c"]] as [number, string][] } : {}) };
    draft.graph.nodes.push({ ...node, at: roomFor({ graph: draft.graph, surfaceAt: draft.surfaceAt }, node, middle) });
    changed();
    settle();
    layer.querySelector<HTMLElement>(`[data-node="${id}"] [data-plug="out"]`)?.focus({ focusVisible: false } as FocusOptions);
    if (hints.on()) hints.open(id, "out");
  });
  start.addEventListener("change", () => {
    const name = start.value;
    start.value = "";
    const look = name.startsWith("my:") ? myMaterials().find((one) => one.name === name.slice(3)) : LOOKS.get(name);
    if (!look) return;
    draft = draftOf(name, look);
    drawBoard();
    fit();
    settle();
  });
  nameInput.addEventListener("input", () => { draft.name = nameInput.value; show(); });
  nameInput.addEventListener("change", settle);
  densityInput.addEventListener("input", () => { draft.density = Number.isFinite(densityInput.valueAsNumber) ? densityInput.valueAsNumber : null; show(); });
  densityInput.addEventListener("change", settle);
  shape.addEventListener("change", () => { mesh.geometry.dispose(); mesh.geometry = geometries[shape.value]!(); frameShape(); paint(); });
  undo.addEventListener("click", () => travel(-1));
  redo.addEventListener("click", () => travel(1));
  fitView.addEventListener("click", () => { hints.close(); fit(); });
  shut.addEventListener("click", () => finish());
  save.addEventListener("click", () => {
    const made = material();
    if ("reason" in made) return;
    flushEdit();
    noteEdit();
    state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (obj.id === part.id || (typeof obj.look === "object" && obj.look.name === made.name) ? withChoice(obj, made) : obj)) };
    markProjectDirty();
    flushEdit();
    if (keep.checked) keepMaterial(made);
    fx.syncPose?.();
    pushToast(`${part.name} is made of ${made.name}.`);
    finish();
  });
  forget.addEventListener("click", () => { forgetMaterial(draft.name); pushToast(`${draft.name} is out of your materials.`); chrome(); });
  function chrome(): void {
    undo.disabled = now === 0;
    redo.disabled = now >= past.length - 1;
    forget.hidden = !myMaterials().some((one) => one.name === draft.name);
  }
  root.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    const typing = ev.target instanceof HTMLInputElement && ev.target.type !== "range" && ev.target.type !== "checkbox";
    const key = ev.key.toLowerCase();
    if (hints.key(ev)) ev.preventDefault();
    else if (ev.key === "Escape") {
      ev.preventDefault();
      if (loose) { loose = null; drawWires(); } else finish();
    } else if ((ev.ctrlKey || ev.metaKey) && (key === "z" || key === "y")) {
      ev.preventDefault();
      travel(key === "y" || ev.shiftKey ? 1 : -1);
    } else if ((ev.key === "Delete" || ev.key === "Backspace") && !typing) {
      const id = (ev.target as HTMLElement).closest<HTMLElement>("[data-node]")?.dataset.node;
      if (id && id !== "surface") { ev.preventDefault(); remove(id); }
    } else if (ev.key === "Tab") {
      // The page behind is not to be reached from here.
      const all = [...root.querySelectorAll<HTMLElement>("button, input, select, [tabindex='0']")].filter((el) => !(el as HTMLButtonElement).disabled && el.getClientRects().length), last = all.at(-1);
      if (ev.shiftKey ? ev.target === all[0] : ev.target === last) { ev.preventDefault(); (ev.shiftKey ? last : all[0])?.focus(); }
    }
  });
  const resized = new ResizeObserver(() => { drawWires(); paint(); });
  const finish = () => {
    open = null;
    resized.disconnect();
    cancelAnimationFrame(wanted);
    hints.close();
    orbit.dispose();
    closed = true;
    if (!dressing) letGo();
    root.remove();
    before?.focus?.({ preventScroll: true });
  };
  open = finish;
  document.body.append(root);
  frameShape();
  drawBoard();
  fit();
  chrome();
  resized.observe(board);
  board.focus({ preventScroll: true });
}
