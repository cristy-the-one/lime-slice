/**
 * Dimensions on a render (docs/plan-kicad-parts.md D13, milestone 10). `render_view {dims}` draws, in the camera's
 * plane, the overall box extents seen from that camera with their numbers, any measured point pairs as dimension lines,
 * and a scale bar. The renderer is orthographic, so a dimension is a line, two ticks and a number; the numbers are the
 * model's, to 0.01 mm. Drawn into a mask the renderer paints over the picture: 1 is the paper halo behind text and
 * lines, 2 the ink.
 */

type Vec = [number, number, number];

/** A dimension the caller asked for: a box extent along an axis, or a measured point pair. */
export interface DimSpec {
  /** Draw the box extents seen from the camera. */
  box: boolean;
  pairs: { from: Vec; to: Vec; label?: string }[];
}

/** What was drawn, for the reply. */
export type DimRow = { kind: "box"; axis: "x" | "y" | "z"; mm: number } | { kind: "distance"; from: Vec; to: Vec; mm: number; label?: string };

/** Screen x, y of a point in the mesh's frame. */
export type Project = (p: Vec) => [number, number];

/** Ink and halo colours: a dark blue that reads on the grey part and on the paper. */
export const DIM_INK: Vec = [22, 64, 150];

const GLYPHS: Record<string, string> = {
  "0": "01110 10001 10011 10101 11001 10001 01110",
  "1": "00100 01100 00100 00100 00100 00100 01110",
  "2": "01110 10001 00001 00010 00100 01000 11111",
  "3": "11111 00010 00100 00010 00001 10001 01110",
  "4": "00010 00110 01010 10010 11111 00010 00010",
  "5": "11111 10000 11110 00001 00001 10001 01110",
  "6": "00110 01000 10000 11110 10001 10001 01110",
  "7": "11111 00001 00010 00100 01000 01000 01000",
  "8": "01110 10001 10001 01110 10001 10001 01110",
  "9": "01110 10001 10001 01111 00001 00010 01100",
  ".": "00000 00000 00000 00000 00000 01100 01100",
  "-": "00000 00000 00000 11111 00000 00000 00000",
  ":": "00000 01100 01100 00000 01100 01100 00000",
  "_": "00000 00000 00000 00000 00000 00000 11111",
  " ": "00000 00000 00000 00000 00000 00000 00000",
  A: "01110 10001 10001 11111 10001 10001 10001",
  B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110",
  D: "11100 10010 10001 10001 10001 10010 11100",
  E: "11111 10000 10000 11110 10000 10000 11111",
  F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111",
  H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110",
  J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001",
  L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001",
  N: "10001 10001 11001 10101 10011 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110",
  P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101",
  R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110",
  T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110",
  V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010",
  X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100",
  Z: "11111 00001 00010 00100 01000 10000 11111",
  m: "00000 00000 11010 10101 10101 10101 10101",
};

/** Text as the font draws it: letters upper case, anything else it has no glyph for a space. */
export function drawable(text: string): string {
  return [...text].map((ch) => (GLYPHS[ch] ? ch : GLYPHS[ch.toUpperCase()] ? ch.toUpperCase() : " ")).join("");
}

/** Pixels a glyph cell takes at `scale`: 5 wide and 7 tall, a column between letters. */
const cellW = (scale: number) => 6 * scale;
const cellH = (scale: number) => 7 * scale;

/** A dimension's number, to 0.01 mm. */
export function mmText(mm: number): string {
  return (Math.round(mm * 100) / 100).toFixed(2);
}

/** A round length for a scale bar near `target` mm: 1, 2 or 5 times a power of ten. */
export function niceLength(target: number): number {
  if (!(target > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(target));
  for (const step of [5, 2, 1]) if (step * power <= target) return step * power;
  return power;
}

class Canvas {
  readonly mask: Uint8Array;
  readonly width: number;
  readonly height: number;

  constructor(mask: Uint8Array, width: number, height: number) {
    this.mask = mask;
    this.width = width;
    this.height = height;
  }

  dot(x: number, y: number, value: 1 | 2): void {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
    const at = py * this.width + px;
    if (this.mask[at]! < value) this.mask[at] = value;
  }

  /** A line of ink, `thick` pixels wide, with a one-pixel paper halo round it. */
  line(ax: number, ay: number, bx: number, by: number, thick = 1): void {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
    for (const pass of [1, 2] as const) {
      const r = pass === 1 ? thick / 2 + 1 : thick / 2;
      for (let i = 0; i <= steps; i += 1) {
        const x = ax + ((bx - ax) * i) / steps;
        const y = ay + ((by - ay) * i) / steps;
        for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy += 1) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx += 1) if (dx * dx + dy * dy <= r * r + 0.25) this.dot(x + dx, y + dy, pass);
      }
    }
  }

  /** Text centred on (cx, cy), on a paper box so it reads over the part. */
  text(text: string, cx: number, cy: number, scale = 2): void {
    const shown = drawable(text);
    const w = shown.length * cellW(scale) - scale;
    const h = cellH(scale);
    const x0 = Math.round(cx - w / 2);
    const y0 = Math.round(cy - h / 2);
    for (let y = y0 - 2; y < y0 + h + 2; y += 1) for (let x = x0 - 2; x < x0 + w + 2; x += 1) this.dot(x, y, 1);
    [...shown].forEach((ch, index) => {
      const rows = GLYPHS[ch]!.split(" ");
      rows.forEach((row, r) => {
        [...row].forEach((bit, c) => {
          if (bit !== "1") return;
          for (let sy = 0; sy < scale; sy += 1) for (let sx = 0; sx < scale; sx += 1) this.dot(x0 + index * cellW(scale) + c * scale + sx, y0 + r * scale + sy, 2);
        });
      });
    });
  }

  textSize(text: string, scale = 2): [number, number] {
    return [drawable(text).length * cellW(scale) - scale, cellH(scale)];
  }
}

const AXES: { axis: "x" | "y" | "z"; i: 0 | 1 | 2 }[] = [{ axis: "x", i: 0 }, { axis: "y", i: 1 }, { axis: "z", i: 2 }];

/**
 * A dimension line from a to b (screen), pushed `out` pixels along the unit normal n, with extension lines from the
 * measured points, ticks at its ends and its text beyond it.
 */
function dimension(canvas: Canvas, a: [number, number], b: [number, number], n: [number, number], out: number, text: string): void {
  const pa: [number, number] = [a[0] + n[0] * out, a[1] + n[1] * out];
  const pb: [number, number] = [b[0] + n[0] * out, b[1] + n[1] * out];
  if (out > 0) {
    canvas.line(a[0] + n[0] * 3, a[1] + n[1] * 3, pa[0] + n[0] * 4, pa[1] + n[1] * 4);
    canvas.line(b[0] + n[0] * 3, b[1] + n[1] * 3, pb[0] + n[0] * 4, pb[1] + n[1] * 4);
  }
  canvas.line(pa[0], pa[1], pb[0], pb[1]);
  // Ticks: short strokes at 45° across each end, as a drawing marks a dimension's ends.
  const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
  const t: [number, number] = [(pb[0] - pa[0]) / len, (pb[1] - pa[1]) / len];
  const tick: [number, number] = [(t[0] + n[0]) * 4, (t[1] + n[1]) * 4];
  for (const p of [pa, pb]) canvas.line(p[0] - tick[0], p[1] - tick[1], p[0] + tick[0], p[1] + tick[1], 2);
  const [tw, th] = canvas.textSize(text);
  // The text stands beyond the line, clear of it whichever way the line runs.
  const clear = Math.abs(n[0]) * (tw / 2) + Math.abs(n[1]) * (th / 2) + 5;
  canvas.text(text, (pa[0] + pb[0]) / 2 + n[0] * clear, (pa[1] + pb[1]) / 2 + n[1] * clear);
}

/**
 * Draws `spec` for a picture of `width` × `height`, the mesh's box `box` (min, max in the mesh's frame) projected by
 * `project`, `pxPerMm` the picture's scale. Returns the mask and the rows drawn, in the order drawn.
 */
export function drawDims(spec: DimSpec, box: { min: Vec; max: Vec } | null, project: Project, width: number, height: number, pxPerMm: number): { mask: Uint8Array; rows: DimRow[] } {
  const canvas = new Canvas(new Uint8Array(width * height), width, height);
  const rows: DimRow[] = [];
  if (spec.box && box) {
    // The box's eight corners on screen, and the drawing's own outline there.
    const corners: Vec[] = [];
    for (let k = 0; k < 8; k += 1) corners.push([k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]]);
    const screen = corners.map(project);
    const lo = [Math.min(...screen.map((p) => p[0])), Math.min(...screen.map((p) => p[1]))];
    const hi = [Math.max(...screen.map((p) => p[0])), Math.max(...screen.map((p) => p[1]))];
    let horizontal = 0;
    let vertical = 0;
    for (const { axis, i } of AXES) {
      const mm = box.max[i] - box.min[i];
      if (!(mm > 1e-6)) continue;
      const along = [0, 0, 0] as Vec;
      along[i] = mm;
      const p0 = project([0, 0, 0]);
      const p1 = project(along);
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      // An axis seen end on (along the camera) has no length on screen: nothing to dimension.
      if (Math.hypot(dx, dy) < 0.25 * mm * pxPerMm) continue;
      const flat = Math.abs(dx) >= Math.abs(dy);
      // The four edges along this axis; the one outermost on the side the dimension goes to.
      const edges = corners.map((c, k) => ({ c, k })).filter(({ c }) => c[i] === box.min[i]).map(({ c, k }) => {
        const end = [...c] as Vec;
        end[i] = box.max[i];
        return { a: screen[k]!, b: project(end) };
      });
      let side: "below" | "above" | "left" | "right";
      if (flat) side = horizontal++ === 0 ? "below" : "above";
      else side = vertical++ === 0 ? "left" : "right";
      const key = (e: { a: [number, number]; b: [number, number] }) => (side === "below" ? -(e.a[1] + e.b[1]) : side === "above" ? e.a[1] + e.b[1] : side === "left" ? e.a[0] + e.b[0] : -(e.a[0] + e.b[0]));
      const edge = [...edges].sort((p, q) => key(p) - key(q))[0]!;
      // The normal points out of the drawing on that side; the line stands clear of the whole outline.
      const n: [number, number] = side === "below" ? [0, 1] : side === "above" ? [0, -1] : side === "left" ? [-1, 0] : [1, 0];
      const reach = side === "below" ? hi[1]! - Math.max(edge.a[1], edge.b[1]) : side === "above" ? Math.min(edge.a[1], edge.b[1]) - lo[1]! : side === "left" ? Math.min(edge.a[0], edge.b[0]) - lo[0]! : hi[0]! - Math.max(edge.a[0], edge.b[0]);
      dimension(canvas, edge.a, edge.b, n, reach + 20, mmText(mm));
      rows.push({ kind: "box", axis, mm: Math.round(mm * 100) / 100 });
    }
  }
  for (const pair of spec.pairs) {
    const a = project(pair.from);
    const b = project(pair.to);
    const mm = Math.hypot(pair.to[0] - pair.from[0], pair.to[1] - pair.from[1], pair.to[2] - pair.from[2]);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // A pair seen end on is drawn as its number at the point.
    const n: [number, number] = len > 1e-6 ? [(b[1] - a[1]) / len, -(b[0] - a[0]) / len] : [0, -1];
    if (n[1] > 0 || (n[1] === 0 && n[0] < 0)) {
      n[0] = -n[0];
      n[1] = -n[1];
    }
    const text = pair.label ? `${pair.label} ${mmText(mm)}` : mmText(mm);
    dimension(canvas, a, b, n, 0, text);
    rows.push({ kind: "distance", from: pair.from, to: pair.to, mm: Math.round(mm * 100) / 100, ...(pair.label ? { label: pair.label } : {}) });
  }
  // The scale bar, bottom right: a round length near a fifth of the picture.
  const bar = niceLength((width * 0.2) / pxPerMm);
  const barPx = bar * pxPerMm;
  const y = height - 12;
  const x1 = width - 14;
  const x0 = x1 - barPx;
  canvas.line(x0, y, x1, y, 2);
  canvas.line(x0, y - 4, x0, y + 1, 2);
  canvas.line(x1, y - 4, x1, y + 1, 2);
  canvas.text(`${bar} mm`, (x0 + x1) / 2, y - 13);
  return { mask: canvas.mask, rows };
}
