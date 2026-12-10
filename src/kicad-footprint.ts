/**
 * A KiCad footprint (`.kicad_mod`) read for the KiCad model check (docs/plan-kicad-parts.md, section 8, D14): its kind
 * (`attr`), its front pads with their holes, its `F.CrtYd` courtyard and its `(model …)` entries. Nothing else is
 * read, and nothing is imported: the check changes nothing.
 *
 * Rule R8: a footprint's Y runs down the screen, a model's Y runs up, so a pad at footprint (x, y) sits under model
 * point (x, −y). That negation is made here, once, in `toModelFrame`, for a footprint file and a typed pads list alike:
 * every point this module hands out is in the model's frame, and each pad also keeps its footprint numbers (`fp`) for
 * the sentences a person reads. A pad's outline is turned by its angle in the footprint's numbers first (counter-
 * clockwise on KiCad's screen), then its corners are mapped, so no rule for the sign of an angle is needed later.
 *
 * Dependency-free: no DOM, no Node. Shared by the MCP server and the window's Check panel.
 */

/** A footprint file larger than this is refused (a footprint is a few kB; this is not one). */
export const FOOTPRINT_MAX_BYTES = 2 * 1024 * 1024;

export type FootprintKind = "smd" | "tht";
export type XY = [number, number];

/** A pad as the check reads it, in the model's frame. */
export interface KicadPad {
  /** The pad's number as the footprint gives it ("1", "A2", "" for an unnumbered pad). */
  number: string;
  /** Plated pad, hole through (a THT lead goes in), or a hole with no copper (no lead). */
  type: "smd" | "thru_hole" | "np_thru_hole";
  shape: "rect" | "roundrect" | "circle" | "oval" | "trapezoid" | "custom";
  /** Its centre in the model's frame: footprint (x, y) is model (x, −y) (R8). */
  at: XY;
  /** Its centre in the footprint's own numbers, as KiCad shows them, for the sentences. */
  fp: XY;
  /** Width and height before the turn, mm. */
  size: XY;
  /** Degrees, in the footprint's numbers. */
  angle: number;
  /** The outline's corners in the model's frame: four for every shape but a circle, which has `radius`. */
  corners: XY[];
  radius?: number;
  /** The hole's diameter, mm (the smaller width of an oval hole), and its centre in the model's frame. */
  drill?: number;
  hole?: XY;
}

/** A `(model …)` entry: the 3D file and its offset, scale and turn, which KLC F9.3 wants at 0, 1 and 0 (R2). */
export interface KicadModelEntry {
  path: string;
  offset: [number, number, number];
  scale: [number, number, number];
  rotate: [number, number, number];
  hidden?: true;
}

export interface KicadFootprint {
  /** The footprint's name, as its first form gives it. */
  name: string;
  /** From `(attr smd)` or `(attr through_hole)`; null when the file sets neither. */
  attr: FootprintKind | null;
  /** The kind the check uses: `attr`, else read from the pads (a plated hole makes it THT). */
  kind: FootprintKind;
  pads: KicadPad[];
  /** The `F.CrtYd` outline in the model's frame, the largest closed one; null when the file has none. */
  courtyard: XY[] | null;
  models: KicadModelEntry[];
  /** What was read but not fully understood: a custom pad taken as its size box, a courtyard that is not closed. */
  warnings: string[];
}

/** A typed pad, in the footprint's own numbers as KiCad shows them (model_check {kicad:{pads}}). */
export interface TypedPad {
  number?: string | number;
  x: number;
  y: number;
  w: number;
  h: number;
  angle?: number;
  drill?: number;
  shape?: KicadPad["shape"];
}

// ---------------------------------------------------------------------------------------------------------------------
// R8, once.

/**
 * A pad given in the footprint's numbers, in the model's frame. The one place footprint Y becomes model Y (R8): the
 * reader and a typed pads list both come through here.
 */
export function toModelFrame(pad: { number: string; type: KicadPad["type"]; shape: KicadPad["shape"]; x: number; y: number; w: number; h: number; angle: number; drill?: number; drillAt?: XY }): KicadPad {
  const flip = (p: XY): XY => [p[0] + 0, -p[1] + 0];
  const rad = (pad.angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // KiCad's screen has Y down: counter-clockwise there, by the footprint's numbers, is (x, y) → (x c + y s, −x s + y c).
  const turn = (dx: number, dy: number): XY => [pad.x + dx * c + dy * s, pad.y - dx * s + dy * c];
  const hw = pad.w / 2;
  const hh = pad.h / 2;
  const round = pad.shape === "circle";
  const corners = round ? [] : [turn(-hw, -hh), turn(hw, -hh), turn(hw, hh), turn(-hw, hh)].map(flip);
  return {
    number: pad.number,
    type: pad.type,
    shape: pad.shape,
    at: flip([pad.x, pad.y]),
    fp: [pad.x + 0, pad.y + 0],
    size: [pad.w, pad.h],
    angle: pad.angle,
    corners,
    ...(round ? { radius: Math.min(pad.w, pad.h) / 2 } : {}),
    ...(pad.drill !== undefined ? { drill: pad.drill, hole: flip(pad.drillAt ?? [pad.x, pad.y]) } : {}),
  };
}

/** A footprint point in the model's frame (R8), for a courtyard. */
function pointToModel(p: XY): XY {
  return [p[0] + 0, -p[1] + 0];
}

/** A typed pads list in the model's frame, or why it cannot be read. */
export function typedPads(raw: unknown): KicadPad[] | { reason: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { reason: "pads is a list of {number, x, y, w, h, angle, drill}, in the footprint's own numbers as KiCad shows them." };
  const out: KicadPad[] = [];
  for (const [at, row] of raw.entries()) {
    const pad = row as Partial<TypedPad> | null;
    const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
    if (!pad || typeof pad !== "object" || !finite(pad.x) || !finite(pad.y) || !finite(pad.w) || !finite(pad.h) || pad.w! <= 0 || pad.h! <= 0) {
      return { reason: `Pad ${at + 1} needs x, y, w and h in mm (w and h above 0), in the footprint's own numbers.` };
    }
    if (pad.angle !== undefined && !finite(pad.angle)) return { reason: `Pad ${at + 1}: angle is degrees.` };
    if (pad.drill !== undefined && (!finite(pad.drill) || pad.drill <= 0)) return { reason: `Pad ${at + 1}: drill is the hole's diameter in mm.` };
    const shape = pad.shape && ["rect", "roundrect", "circle", "oval", "trapezoid", "custom"].includes(pad.shape) ? pad.shape : "rect";
    out.push(toModelFrame({
      number: pad.number === undefined ? String(at + 1) : String(pad.number),
      type: pad.drill !== undefined ? "thru_hole" : "smd",
      shape,
      x: pad.x!,
      y: pad.y!,
      w: pad.w!,
      h: pad.h!,
      angle: pad.angle ?? 0,
      ...(pad.drill !== undefined ? { drill: pad.drill } : {}),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The s-expression.

type Sexp = string | Sexp[];

/** Atoms and lists. A quoted string is an atom without its quotes. */
function parseSexp(text: string): Sexp[] | { reason: string } {
  const stack: Sexp[][] = [[]];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (ch === "(") {
      const list: Sexp[] = [];
      stack.at(-1)!.push(list);
      stack.push(list);
      i += 1;
    } else if (ch === ")") {
      if (stack.length < 2) return { reason: "The footprint file has a ) without its (." };
      stack.pop();
      i += 1;
    } else if (ch === '"') {
      let out = "";
      i += 1;
      while (i < n && text[i] !== '"') {
        if (text[i] === "\\" && i + 1 < n) {
          const next = text[i + 1]!;
          out += next === "n" ? "\n" : next;
          i += 2;
        } else {
          out += text[i];
          i += 1;
        }
      }
      if (i >= n) return { reason: "The footprint file has a string that never ends." };
      stack.at(-1)!.push(out);
      i += 1;
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
    } else {
      let j = i;
      while (j < n && !" \t\r\n()\"".includes(text[j]!)) j += 1;
      stack.at(-1)!.push(text.slice(i, j));
      i = j;
    }
  }
  if (stack.length !== 1) return { reason: "The footprint file ends before its last ( is closed." };
  return stack[0]!;
}

const isList = (value: Sexp | undefined): value is Sexp[] => Array.isArray(value);
const head = (list: Sexp[]) => (typeof list[0] === "string" ? list[0] : "");
/** The first child list named `name`. */
const child = (list: Sexp[], name: string) => list.find((item): item is Sexp[] => isList(item) && head(item) === name);
const children = (list: Sexp[], name: string) => list.filter((item): item is Sexp[] => isList(item) && head(item) === name);
const num = (value: Sexp | undefined): number => (typeof value === "string" ? Number(value) : NaN);
/** `(name x y …)` as numbers. */
function numbers(list: Sexp[] | undefined, count: number): number[] | null {
  if (!list) return null;
  const out = list.slice(1, 1 + count).map(num);
  return out.length === count && out.every(Number.isFinite) ? out : null;
}
/** `(name (xyz x y z))`. */
function xyz(list: Sexp[] | undefined): [number, number, number] | null {
  const inner = list ? child(list, "xyz") : undefined;
  const v = numbers(inner, 3);
  return v ? [v[0]!, v[1]!, v[2]!] : null;
}
/** The layers a form lists: `(layers "F.Cu" "F.Mask")` or `(layer "F.CrtYd")`. */
function layersOf(list: Sexp[]): string[] {
  const form = child(list, "layers") ?? child(list, "layer");
  return form ? form.slice(1).filter((item): item is string => typeof item === "string") : [];
}

const FRONT_COPPER = new Set(["F.Cu", "*.Cu", "F&B.Cu"]);
const isFrontCopper = (layers: readonly string[]) => layers.some((layer) => FRONT_COPPER.has(layer));
const isBackCopper = (layers: readonly string[]) => layers.includes("B.Cu");

// ---------------------------------------------------------------------------------------------------------------------
// The courtyard.



/** An arc through three points, as points every 10° or less. */
function arcPoints(a: XY, m: XY, b: XY): XY[] {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) return [a, b];
  const sq = (p: XY) => p[0] * p[0] + p[1] * p[1];
  const cx = (sq(a) * (m[1] - b[1]) + sq(m) * (b[1] - a[1]) + sq(b) * (a[1] - m[1])) / d;
  const cy = (sq(a) * (b[0] - m[0]) + sq(m) * (a[0] - b[0]) + sq(b) * (m[0] - a[0])) / d;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  const ang = (p: XY) => Math.atan2(p[1] - cy, p[0] - cx);
  const a0 = ang(a);
  let am = ang(m) - a0;
  let a1 = ang(b) - a0;
  const wrap = (v: number) => ((v % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  am = wrap(am);
  a1 = wrap(a1);
  // The arc runs the way that passes through m.
  const sweep = am <= a1 ? a1 : a1 - 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
  const out: XY[] = [];
  for (let k = 0; k <= steps; k += 1) {
    const t = a0 + (sweep * k) / steps;
    out.push(k === 0 ? a : k === steps ? b : [cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return out;
}

function circlePoints(c: XY, r: number): XY[] {
  const out: XY[] = [];
  for (let k = 0; k < 36; k += 1) out.push([c[0] + r * Math.cos((k * Math.PI) / 18), c[1] + r * Math.sin((k * Math.PI) / 18)]);
  return out;
}

const loopArea = (loop: readonly XY[]) => {
  let area = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i]!;
    const b = loop[(i + 1) % loop.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) / 2;
};

/** Open pieces joined end to end into loops. A chain that does not close is closed and said. */
function joinLoops(pieces: XY[][], warnings: string[]): XY[][] {
  const tol = 1e-3;
  const same = (a: XY, b: XY) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
  const left = pieces.filter((piece) => piece.length >= 2).map((piece) => [...piece]);
  const loops: XY[][] = [];
  let open = 0;
  while (left.length) {
    const chain = left.shift()!;
    let grew = true;
    while (grew && !same(chain[0]!, chain.at(-1)!)) {
      grew = false;
      for (let k = 0; k < left.length; k += 1) {
        const piece = left[k]!;
        if (same(chain.at(-1)!, piece[0]!)) chain.push(...piece.slice(1));
        else if (same(chain.at(-1)!, piece.at(-1)!)) chain.push(...[...piece].reverse().slice(1));
        else if (same(chain[0]!, piece.at(-1)!)) chain.unshift(...piece.slice(0, -1));
        else if (same(chain[0]!, piece[0]!)) chain.unshift(...[...piece].reverse().slice(0, -1));
        else continue;
        left.splice(k, 1);
        grew = true;
        break;
      }
    }
    if (same(chain[0]!, chain.at(-1)!)) chain.pop();
    else open += 1;
    if (chain.length >= 3) loops.push(chain);
  }
  if (open) warnings.push(`The F.CrtYd courtyard has ${open === 1 ? "a line that does not close" : `${open} lines that do not close`}; ${open === 1 ? "it was" : "they were"} closed end to start.`);
  return loops;
}

// ---------------------------------------------------------------------------------------------------------------------
// The reader.

/**
 * Read a `.kicad_mod`'s text. `bytes` is the file's size, when the caller knows it (a file over 2 MiB is refused
 * before it is parsed). A back-only footprint and one with no front pads are refused with a sentence.
 */
export function readFootprint(text: string, bytes = text.length): KicadFootprint | { reason: string } {
  if (bytes > FOOTPRINT_MAX_BYTES) return { reason: `That footprint file is ${(bytes / (1024 * 1024)).toFixed(1)} MiB; a .kicad_mod is a few kB, and files over 2 MiB are not read.` };
  const parsed = parseSexp(text);
  if ("reason" in parsed) return parsed;
  const root = parsed.find((item): item is Sexp[] => isList(item) && (head(item) === "footprint" || head(item) === "module"));
  if (!root) return { reason: "That is not a KiCad footprint: a .kicad_mod starts with (footprint …) or, before KiCad 6, (module …)." };
  const name = typeof root[1] === "string" ? root[1] : "";
  const warnings: string[] = [];
  if (layersOf(root).includes("B.Cu")) return { reason: `${name || "This footprint"} is on the back (B.Cu). The check reads a footprint as it sits on the front; flip it to the front in KiCad's footprint editor first.` };

  const attrForm = child(root, "attr");
  const attrWords = attrForm ? attrForm.slice(1).filter((item): item is string => typeof item === "string") : [];
  const attr: FootprintKind | null = attrWords.includes("smd") ? "smd" : attrWords.includes("through_hole") ? "tht" : null;

  const pads: KicadPad[] = [];
  let backOnly = 0;
  for (const form of children(root, "pad")) {
    const number = typeof form[1] === "string" ? form[1] : "";
    const type = form[2];
    const shape = form[3];
    if (type !== "smd" && type !== "thru_hole" && type !== "np_thru_hole" && type !== "connect") continue;
    const layers = layersOf(form);
    // A pad with no copper (paste only, say) holds no lead.
    if (type !== "np_thru_hole" && !layers.some((layer) => layer.endsWith(".Cu"))) continue;
    if (!isFrontCopper(layers) && type !== "np_thru_hole") {
      if (isBackCopper(layers)) backOnly += 1;
      continue;
    }
    const at = numbers(child(form, "at"), 2);
    const size = numbers(child(form, "size"), 2);
    if (!at || !size) {
      warnings.push(`Pad ${number || "(no number)"} has no position or size and was left out.`);
      continue;
    }
    const angle = num(child(form, "at")?.[3]);
    const knownShape = ["rect", "roundrect", "circle", "oval", "trapezoid", "custom"].includes(String(shape)) ? (shape as KicadPad["shape"]) : "rect";
    if (knownShape === "custom") warnings.push(`Pad ${number || "(no number)"} is a custom shape, read as its size box (${size[0]} × ${size[1]} mm).`);
    const drillForm = child(form, "drill");
    let drill: number | undefined;
    let drillAt: XY | undefined;
    if (drillForm) {
      const words = drillForm.slice(1);
      const values = words.filter((item): item is string => typeof item === "string" && item !== "oval").map(Number).filter(Number.isFinite);
      if (values.length) drill = words.includes("oval") && values.length >= 2 ? Math.min(values[0]!, values[1]!) : values[0]!;
      const offset = numbers(child(drillForm, "offset"), 2);
      if (offset) drillAt = [at[0]! + offset[0]!, at[1]! + offset[1]!];
    }
    pads.push(toModelFrame({
      number,
      type: type === "connect" ? "smd" : type,
      shape: knownShape,
      x: at[0]!,
      y: at[1]!,
      w: size[0]!,
      h: size[1]!,
      angle: Number.isFinite(angle) ? angle : 0,
      ...(drill !== undefined && type !== "smd" && type !== "connect" ? { drill, ...(drillAt ? { drillAt } : {}) } : {}),
    }));
  }
  if (!pads.some((pad) => pad.type !== "np_thru_hole")) {
    return { reason: backOnly ? `${name || "This footprint"} has pads on the back copper (B.Cu) only. The check reads the front pads, where a part's leads land.` : `${name || "This footprint"} has no pads on the front copper (F.Cu), so there is nothing for a lead to land on.` };
  }
  if (backOnly) warnings.push(`${backOnly} pad${backOnly === 1 ? " is" : "s are"} on the back copper only and ${backOnly === 1 ? "was" : "were"} left out.`);
  const kind: FootprintKind = attr ?? (pads.some((pad) => pad.type === "thru_hole") ? "tht" : "smd");
  if (!attr) warnings.push(`The footprint sets no (attr smd) or (attr through_hole) (KLC F6.1, F7.1); it was read as ${kind === "smd" ? "SMD" : "THT"} from its pads.`);

  // --- F.CrtYd: lines, rectangles, polygons, circles and arcs, joined into one outline (the largest closed one).
  const pieces: XY[][] = [];
  const closed: XY[][] = [];
  for (const form of root.filter((item): item is Sexp[] => isList(item))) {
    const kind = head(form);
    if (!["fp_line", "fp_rect", "fp_poly", "fp_circle", "fp_arc"].includes(kind)) continue;
    if (!layersOf(form).includes("F.CrtYd")) continue;
    const start = numbers(child(form, "start"), 2) as XY | null;
    const end = numbers(child(form, "end"), 2) as XY | null;
    if (kind === "fp_line" && start && end) pieces.push([start, end]);
    else if (kind === "fp_rect" && start && end) closed.push([start, [end[0], start[1]], end, [start[0], end[1]]]);
    else if (kind === "fp_poly") {
      const pts = child(form, "pts");
      const list = pts ? children(pts, "xy").map((xy) => numbers(xy, 2)).filter((p): p is number[] => !!p).map((p) => [p[0]!, p[1]!] as XY) : [];
      if (list.length >= 3) closed.push(list);
    } else if (kind === "fp_circle") {
      const centre = numbers(child(form, "center"), 2) as XY | null;
      if (centre && end) closed.push(circlePoints(centre, Math.hypot(end[0] - centre[0], end[1] - centre[1])));
    } else if (kind === "fp_arc" && start && end) {
      const mid = numbers(child(form, "mid"), 2) as XY | null;
      if (mid) pieces.push(arcPoints(start, mid, end));
      else {
        // Before KiCad 6: start is the centre, end the arc's start, angle its sweep in degrees.
        const sweep = num(child(form, "angle")?.[1]);
        if (Number.isFinite(sweep)) {
          const r = Math.hypot(end[0] - start[0], end[1] - start[1]);
          const a0 = Math.atan2(end[1] - start[1], end[0] - start[0]);
          const steps = Math.max(2, Math.ceil(Math.abs(sweep) / 10));
          const pts: XY[] = [];
          for (let k = 0; k <= steps; k += 1) {
            const t = a0 + ((sweep * Math.PI) / 180) * (k / steps);
            pts.push([start[0] + r * Math.cos(t), start[1] + r * Math.sin(t)]);
          }
          pieces.push(pts);
        }
      }
    }
  }
  const loops = [...closed, ...joinLoops(pieces, warnings)];
  let courtyard: XY[] | null = null;
  if (loops.length) {
    const largest = loops.reduce((best, loop) => (loopArea(loop) > loopArea(best) ? loop : best));
    courtyard = largest.map(pointToModel);
    if (loops.length > 1) warnings.push(`The F.CrtYd courtyard has ${loops.length} outlines; the largest is the one checked.`);
  }

  // --- (model …): the 3D file and its offset, scale and turn.
  const models: KicadModelEntry[] = children(root, "model").map((form) => {
    const path = typeof form[1] === "string" ? form[1] : "";
    const offset = xyz(child(form, "offset"));
    // Before KiCad 6 the offset was (at (xyz …)), in inches.
    const atInches = offset ? null : xyz(child(form, "at"));
    const hide = form.includes("hide") || child(form, "hide")?.[1] === "yes";
    return {
      path,
      offset: offset ?? (atInches ? (atInches.map((v) => v * 25.4) as [number, number, number]) : [0, 0, 0]),
      scale: xyz(child(form, "scale")) ?? [1, 1, 1],
      rotate: xyz(child(form, "rotate")) ?? [0, 0, 0],
      ...(hide ? { hidden: true as const } : {}),
    };
  });
  return { name, attr, kind, pads, courtyard, models, warnings };
}
