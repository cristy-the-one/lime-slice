import {
  type BedRect, type Box, type DimEdge, type FeatureCallout, type Point, type Rect, type ScaleBar, type Vec3,
  MIN_TICK_GAP_PX, chooseEdges, clearOfBox, cullByDistance, cullLabels, flatEdges, formatMm, keepLonger, labelBeside, majorTicks, nearBedEdges, overlaps, scaleBar, segmentHitsRect, tickPriority, within,
} from "./measure";
import { measureOn } from "./measure-pref";
import "./ui/measure.css";

/** What a view tells the overlay about itself each frame. Lengths are print millimetres, Z up; screen values are CSS pixels in the host. */
export interface MeasureFrame {
  w: number;
  h: number;
  /** The part's printed box, or null for none. */
  box: Box | null;
  /** The eye, or null for a view straight down with +Y up the screen. */
  cam: Vec3 | null;
  /** Null when the point is behind the camera. */
  project(p: Vec3): [number, number] | null;
  /** Millimetres one pixel spans at the view centre. */
  mmPerPx: number;
  /** The bed the numbers sit along, or null when the view draws no bed. */
  bed: BedRect | null;
  /**
   * At most two feature callouts beside the box. Omitted when Measure is off, nothing is selected, the point-measure
   * readout is open, or the part has neither a hole nor a thin wall. Their span is 0.
   */
  features?: readonly FeatureCallout[];
}

export interface MeasureOverlay {
  /** Draw this frame, or clear the overlay for null. Draws nothing while the Measure toggle is off. */
  render(frame: MeasureFrame | null): void;
}

export interface MeasureOptions {
  /** Pixels between the scale bar and the right edge, for a view that has its own corner widget. */
  scaleRight?: number;
  /** Where the scale bar sits on a phone, where the layer slider, a Slice button and the playback bar float over the corners. */
  scalePhone?: { right: number; bottom: number };
}

const FONT_PX = 11;
/** Advance of the mono face: 0.6 of its size. */
const CHAR_PX = FONT_PX * 0.6;
const LABEL_H = FONT_PX + 3;
/** Shortest callout line worth drawing. */
const MIN_LINE_PX = 24;
/**
 * A callout line stands this far off the box's edge, outside the silhouette, with a short extension at each
 * end. The label is pushed further when that still leaves it on the solid's projected box.
 */
const STAND_OFF_PX = 12;
/** The label's screen box stays at least this far from the solid's projected box. */
const SILHOUETTE_GAP_PX = 12;
const EXTEND_PX = 3;
const LABEL_GAP_PX = 3;
const SCALE_BOTTOM_PX = 8;
/** Air kept round the scale bar. */
const BAR_CLEAR_PX = 4;

const textWidth = (text: string) => Math.ceil(text.length * CHAR_PX);
const n = (value: number) => value.toFixed(1);

/** One callout: the segments of its line and extensions on screen, and its label's rectangle. */
interface Callout extends Rect {
  /** Set for a box edge. A feature callout has `role` instead. */
  axis?: DimEdge["axis"];
  /** Length of this axis. A feature callout is 0, so a box edge wins an overlap. */
  span: number;
  segments: [Point, Point][];
  label: string;
  /** Text turned to read along the line: the 2D view's Y, which has no room beside the layer for it to lie flat. */
  turned: boolean;
  role?: FeatureCallout["role"];
}

/** The solid's box on screen: the axis-aligned rectangle of its eight corners. */
function projectedBox(frame: MeasureFrame, box: Box): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const p = frame.project([x, y, z]);
        if (!p) continue;
        seen = true;
        minX = Math.min(minX, p[0]);
        minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]);
        maxY = Math.max(maxY, p[1]);
      }
    }
  }
  if (!seen) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function callouts(frame: MeasureFrame, box: Box, edges: DimEdge[], solid: Rect | null): Callout[] {
  const center = frame.project([
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ]);
  if (!center) return [];
  const out: Callout[] = [];
  for (const edge of edges) {
    const a = frame.project(edge.from);
    const b = frame.project(edge.to);
    if (!a || !b) continue;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < MIN_LINE_PX) continue;
    const axis = edge.axis === "x" ? 0 : edge.axis === "y" ? 1 : 2;
    const span = Math.abs(edge.to[axis]! - edge.from[axis]!);
    const label = formatMm(span);
    // Off the line, on the side away from the part.
    const perp: [number, number] = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
    const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (perp[0] * (mid[0] - center[0]) + perp[1] * (mid[1] - center[1]) < 0) {
      perp[0] = -perp[0];
      perp[1] = -perp[1];
    }
    const turned = !frame.cam && edge.axis === "y";
    const [w, h] = turned ? [LABEL_H, textWidth(label)] : [textWidth(label), LABEL_H];
    const atOf = (stand: number): [number, number] => [mid[0] + perp[0] * stand, mid[1] + perp[1] * stand];
    let stand = STAND_OFF_PX;
    let placed = labelBeside(atOf(stand), perp, w, h, LABEL_GAP_PX);
    if (solid) {
      const cleared = clearOfBox(placed, solid, perp, SILHOUETTE_GAP_PX);
      const step = (cleared.x - placed.x) * perp[0] + (cleared.y - placed.y) * perp[1];
      if (step > 0.5) {
        stand += step;
        placed = cleared;
      }
    }
    const off = (p: [number, number], d: number): Point => [p[0] + perp[0] * d, p[1] + perp[1] * d];
    const segments: [Point, Point][] = [[a, off(a, stand + EXTEND_PX)], [b, off(b, stand + EXTEND_PX)], [off(a, stand), off(b, stand)]];
    out.push({ axis: edge.axis, span, segments, label, turned, ...placed });
  }
  return out;
}

/** Feature labels in the top corner, stepped down until they clear the solid and the box callouts. Span stays 0. */
function placeFeatures(frame: MeasureFrame, items: readonly FeatureCallout[], solid: Rect | null, edges: readonly Callout[]): Callout[] {
  const out: Callout[] = [];
  let y = 16;
  for (const item of items.slice(0, 2)) {
    const w = textWidth(item.label);
    const h = LABEL_H;
    const rectAt = (top: number): Rect => ({ x: 16, y: top, w, h });
    let rect = rectAt(y);
    for (let step = 0; step < 12; step += 1) {
      const blocked = (solid != null && overlaps(rect, solid, 8)) || edges.some((edge) => overlaps(rect, edge, 4) || edge.segments.some(([p, q]) => segmentHitsRect(p, q, rect, 2))) || out.some((other) => overlaps(rect, other, 4));
      if (!blocked && within(rect, frame.w, frame.h, 2)) break;
      y += h + 6;
      rect = rectAt(y);
    }
    out.push({ span: 0, segments: [], label: item.label, turned: false, role: item.role, ...rect });
    y = rect.y + h + 6;
  }
  return out;
}

function calloutMarkup(c: Callout): string {
  const path = c.segments.length === 0 ? "" : `<path class="m-line" d="${c.segments.map(([p, q]) => `M${n(p[0])} ${n(p[1])}L${n(q[0])} ${n(q[1])}`).join("")}"/>`;
  const cx = n(c.x + c.w / 2);
  const cy = n(c.y + c.h / 2);
  const turn = c.turned ? ` transform="rotate(-90 ${cx} ${cy})"` : "";
  if (c.role) return `${path}<text class="m-feature" data-feature="${c.role}" x="${cx}" y="${cy}" dy="0.35em" text-anchor="middle"${turn}>${c.label}</text>`;
  return `${path}<text class="m-dim" data-axis="${c.axis}" x="${cx}" y="${cy}" dy="0.35em" text-anchor="middle"${turn}>${c.label}</text>`;
}

/** A bed number: its value and where its text is centred. */
interface BedLabel {
  mm: number;
  x: number;
  y: number;
}

/** The numbers at the bed's 50 mm lines along its front and near side, thinned to what the screen can hold. */
function bedLabels(frame: MeasureFrame, bed: BedRect, cam: Vec3, taken: Rect[]): BedLabel[] {
  const edges = nearBedEdges(cam, bed);
  const z = bed.z0 ?? 0;
  const found: (Rect & { mm: number })[] = [];
  const lay = (mm: number, at: Vec3, out: Vec3) => {
    const p = frame.project(at);
    const q = frame.project(out);
    if (!p || !q) return;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const dir: [number, number] = len > 1e-6 ? [(q[0] - p[0]) / len, (q[1] - p[1]) / len] : [0, 1];
    found.push({ mm, ...labelBeside(p, dir, textWidth(String(mm)), LABEL_H, 5) });
  };
  for (const mm of majorTicks(bed.x1 - bed.x0)) {
    const x = bed.x0 + mm;
    lay(mm, [x, edges.frontY, z], [x, edges.frontY + edges.outY, z]);
  }
  for (const mm of majorTicks(bed.y1 - bed.y0)) {
    const y = bed.y0 + mm;
    lay(mm, [edges.sideX, y, z], [edges.sideX + edges.outX, y, z]);
  }
  found.sort((p, q) => tickPriority(p.mm) - tickPriority(q.mm) || p.mm - q.mm);
  const fits = cullLabels(found, frame.w, frame.h, taken);
  return cullByDistance(fits.map((l) => ({ mm: l.mm, x: l.x + l.w / 2, y: l.y + l.h / 2 })), MIN_TICK_GAP_PX);
}

/** Does any part of the callout, its label or its line, reach the rectangle? */
function blocks(c: Callout, rect: Rect): boolean {
  return overlaps(c, rect, BAR_CLEAR_PX) || c.segments.some(([p, q]) => segmentHitsRect(p, q, rect, BAR_CLEAR_PX));
}

function bedMarkup(label: BedLabel): string {
  return `<text class="m-bed" x="${n(label.x)}" y="${n(label.y)}" dy="0.35em" text-anchor="middle">${label.mm}</text>`;
}

interface ScaleLayout {
  bar: ScaleBar;
  x0: number;
  x1: number;
  y: number;
  rect: Rect;
}

/** The scale bar along the bottom, `edge` px in from the right or the left: its parts, and the rectangle it takes. Null when the view is too small for one. */
function scaleLayout(frame: MeasureFrame, side: "right" | "left", edge: number, bottom: number): ScaleLayout | null {
  const bar = scaleBar(frame.mmPerPx);
  if (!bar) return null;
  const x1 = side === "right" ? frame.w - edge : edge + bar.px;
  const x0 = x1 - bar.px;
  const y = frame.h - bottom;
  if (x0 < 8 || y < 24) return null;
  return { bar, x0, x1, y, rect: { x: x0, y: y - 11 - LABEL_H / 2, w: bar.px, h: 11 + LABEL_H / 2 } };
}

function scaleMarkup(s: ScaleLayout): string {
  return `<path class="m-scale" d="M${n(s.x0)} ${n(s.y - 5)}L${n(s.x0)} ${n(s.y)}L${n(s.x1)} ${n(s.y)}L${n(s.x1)} ${n(s.y - 5)}"/>`
    + `<text class="m-scale-label" x="${n((s.x0 + s.x1) / 2)}" y="${n(s.y - 11)}" text-anchor="middle">${s.bar.label}</text>`;
}

export function mountMeasureOverlay(host: HTMLElement, options: MeasureOptions = {}): MeasureOverlay {
  const root = document.createElement("div");
  root.className = "measure";
  root.setAttribute("aria-hidden", "true");
  host.append(root);
  let shown = "";
  const show = (html: string) => {
    if (html === shown) return;
    shown = html;
    root.innerHTML = html;
  };
  return {
    render(frame) {
      if (!frame || !measureOn() || frame.w < 2 || frame.h < 2) {
        delete root.dataset.solid;
        show("");
        return;
      }
      const phone = options.scalePhone && document.documentElement.classList.contains("layout-compact") ? options.scalePhone : null;
      const solid = frame.box ? projectedBox(frame, frame.box) : null;
      if (solid) root.dataset.solid = [solid.x, solid.y, solid.w, solid.h].map((n) => n.toFixed(1)).join(",");
      else delete root.dataset.solid;
      const edges = !frame.box ? [] : frame.cam ? chooseEdges(frame.cam, frame.box) : flatEdges(frame.box);
      const boxCallouts = frame.box ? callouts(frame, frame.box, edges, solid) : [];
      const features = frame.box && frame.features?.length ? placeFeatures(frame, frame.features, solid, boxCallouts) : [];
      const shown = frame.box ? keepLonger([...boxCallouts, ...features], frame.w, frame.h) : [];
      const bottom = phone?.bottom ?? SCALE_BOTTOM_PX;
      const right = scaleLayout(frame, "right", phone?.right ?? options.scaleRight ?? 14, bottom);
      // The bar takes the right corner, or the left one when a callout reaches the right; nothing draws over it.
      const clear = (s: ScaleLayout | null) => !!s && !shown.some((c) => blocks(c, s.rect));
      const left = phone || clear(right) ? null : scaleLayout(frame, "left", 14, bottom);
      const scale = clear(right) ? right : clear(left) ? left : right;
      const kept = scale ? shown.filter((c) => !blocks(c, scale.rect)) : shown;
      let body = kept.map(calloutMarkup).join("");
      if (frame.bed && frame.cam) body += bedLabels(frame, frame.bed, frame.cam, scale ? [...kept, scale.rect] : kept).map(bedMarkup).join("");
      if (scale) body += scaleMarkup(scale);
      show(body ? `<svg width="${frame.w}" height="${frame.h}">${body}</svg>` : "");
    },
  };
}
