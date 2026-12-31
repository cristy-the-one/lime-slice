/**
 * Model's tool cards as one table: every field, choice and box a tool shows, when it shows, and its limits. The markup
 * is written from here once; `ui/card-kit.ts` reads and sets its choices, `ui/dom.ts` any control by id; `ui/model-chrome.ts` answers the
 * facts a row's conditions ask about (`cardFacts`). A new field is one row. Field ids are saved in projects with the
 * expressions typed into them, so an id never changes.
 */
import { BEARING_DESIGNATIONS } from "../model-bearing.ts";
import { SCREWS } from "../model-hole.ts";
import { HEAT_ROWS, PART_GROUPS, PART_NOMINALS, V_SECTIONS, type PartKind } from "../model-part.ts";
import { SPLIT_TILT_MAX_DEG } from "../model-plane.ts";
import { PRIMITIVES } from "../model-primitive.ts";
import { DEFAULT_TEXT_FONT, PEN_FONTS, TEXT_FONTS } from "../modeling/text-fonts.ts";
import { kebab } from "./dom.ts";
import { type Html, escapeHtml, html, joinHtml, raw } from "./html.ts";

/** What a row can ask before it shows, as its `data-` attribute. Several words: any of them will do. `for` is the open tool. */
export const CONDITIONS = ["for", "with", "prim", "partKind", "gearKind", "gearBore", "springPrint", "bearingKind", "bearingSeat", "shape", "cell", "fontkind", "round", "curved", "flat", "bore", "chamfer", "bool", "filletProfile", "filletVar", "when", "mode", "hole"] as const;
type Show = Partial<Record<(typeof CONDITIONS)[number], string>>;
/** A row of the table, written under the conditions of the scopes around it. */
type Row = (outer: Show) => Html;

interface Field extends Show {
  tip?: string;
  /** What a screen reader says, when the label alone is not enough. */
  aria?: string;
  wide?: boolean;
  /** An id for the row itself, for one the card shows or greys on its own. */
  row?: string;
  hidden?: boolean;
}
interface NumberField extends Field {
  step?: number | "any";
  min?: number;
  max?: number;
  /** What Shift snaps a scrub to. */
  snap?: number;
  whole?: boolean;
  /** Shown as a diameter, stored as a radius. */
  diameter?: boolean;
}

/** ` name="value"` for each value there is; `true` is the bare attribute. */
function attrs(values: Record<string, string | number | boolean | undefined>): Html {
  return raw(Object.entries(values).map(([name, value]) => (value === undefined || value === false ? "" : value === true ? ` ${name}` : ` ${name}="${escapeHtml(String(value))}"`)).join(""));
}
const conditions = (show: Show) => attrs(Object.fromEntries(CONDITIONS.map((key) => [`data-${kebab(key)}`, show[key]])));
const rowAttrs = (field: Field, outer: Show) => html`${attrs({ id: field.row, hidden: field.hidden, "data-tip": field.tip, "data-wide": field.wide })}${conditions({ ...outer, ...field })}`;

const scope = (show: Show, ...rows: Row[]): Row => (outer) => joinHtml(rows.map((row) => row({ ...outer, ...show })));
const as = (markup: Html): Row => () => markup;

function num(id: string, label: string, value: number | "", field: NumberField = {}): Row {
  return (outer) => html`<label${rowAttrs(field, outer)} data-snap="${field.snap ?? 1}"><span class="scrub-label" id="${id}Label" data-scrub>${label}</span><input${attrs({ id, type: "number", step: field.step ?? 0.1, min: field.min, max: field.max, value, "data-whole": field.whole, "data-diameter": field.diameter, "aria-label": field.aria ?? label })}></label>\n`;
}
/** One row an axis: `*` is X, Y, Z and `?` is x, y, z in the id, the label and the spoken name. */
function axes(id: string, label: string, values: readonly number[], field: NumberField): Row {
  const on = (text: string, i: number) => text.replace("*", "XYZ"[i]!).replace("?", "xyz"[i]!);
  return scope({}, ...values.map((value, i) => num(on(id, i), on(label, i), value, { ...field, aria: field.aria && on(field.aria, i) })));
}
type Options = Record<string, string> | readonly string[];
function pick(id: string, label: string, options: Options, on: string, field: Field): Row {
  const list = Array.isArray(options) ? options.map((name) => [name, name]) : Object.entries(options);
  return (outer) => html`<label${rowAttrs(field, outer)}><span>${label}</span><select${attrs({ id, "aria-label": field.aria ?? label })}>${list.map(([value, text]) => html`<option${attrs({ value, selected: value === on })}>${text}</option>`)}</select></label>\n`;
}
/** A box under the fields, its words after it. */
function tick(id: string, label: string, on: boolean, field: Field = {}): Row {
  return (outer) => html`<label class="model-keep"${rowAttrs(field, outer)}><input${attrs({ id, type: "checkbox", checked: on })}> ${label}</label>\n`;
}
/** A box among the fields, its label in the fields' column. */
function box(id: string, label: string, on: boolean, field: Field = {}): Row {
  return (outer) => html`<label${rowAttrs(field, outer)}><span>${label}</span><input${attrs({ id, type: "checkbox", checked: on, "aria-label": field.aria ?? label })}></label>\n`;
}
/** A line the card writes. `text` is what it starts with. */
function line(id: string, show: Field & { cls?: string; status?: boolean }, text: Html | string = ""): Row {
  return (outer) => html`<p${attrs({ class: show.cls ?? "model-note", id, role: show.status && "status" })}${rowAttrs(show, outer)}>${text}</p>\n`;
}
function more(id: string, cls: string, show: Show, ...rows: Row[]): Row {
  return (outer) => html`<details class="stress-more ${cls}" id="${id}"${conditions({ ...outer, ...show })}><summary>More</summary><div class="model-fields">${rows.map((row) => row({}))}</div></details>\n`;
}

/** A row of buttons of which one is on: its options by value, as words, or as `[words, tip, id]`. */
interface Modes extends Show {
  attr: string;
  label: string;
  tip?: string;
  cls?: string;
  /** The option it opens on, else the first; `""` for none. */
  on?: string;
  options: Record<string, string | readonly [text: string, tip?: string, id?: string]>;
}

const PRIMITIVE: Show = { for: "boolean create", with: "primitive" };
const AXES = { x: "X", y: "Y", z: "Z" } as const;

export const MODES = {
  modelWpModes: { for: "workplane", attr: "wp", label: "Workplane", cls: "model-plane-modes", options: { global: ["Global", "Model space: U is X, V is Y, W is Z", "modelWpGlobal"], bed: ["Bed", "Under the middle of the part, W up", "modelWpBed"], face: ["Face", "On a picked flat face, W out of it", "modelWpFace"] } },
  modelWpPlanes: { for: "workplane", attr: "wpPlane", label: "Named plane", cls: "model-plane-modes", on: "", options: { XY: ["XY", "XY: U is +X, V is +Y, W is +Z"], XZ: ["XZ", "XZ: U is +X, V is +Z, W is −Y"], YZ: ["YZ", "YZ: U is +Y, V is +Z, W is +X"] } },
  modelEdgeModes: { for: "fillet chamfer", attr: "edgeMode", label: "Edges", options: { picked: ["Picked", undefined, "modelEdgesPicked"], step: ["A step", "Every sharp edge a history step made that is still on this solid", "modelEdgesStep"] } },
  modelBlendContinuity: { for: "blend", attr: "blendContinuity", label: "Blend continuity", options: { g1: ["G1", "The blend leaves each edge with the same tangent as the sheet."], g2: ["G2", "The blend also matches curvature across each edge."] } },
  modelFilletProfile: { for: "fillet", attr: "filletProfile", label: "Fillet profile", options: { g1: ["Circular G1", "Circular arc cross-section (G1, default)"], g2: ["Smooth G2", "Curvature-continuous blend (G2), exact on a straight edge between two flat faces"], conic: ["Conic", "Conic profile with fullness ρ, on a straight edge between two flat faces"] } },
  modelChamferForm: { for: "chamfer", attr: "chamferForm", label: "Chamfer sides", options: { equal: ["Equal", "Size along both faces"], two: ["Two sizes", "Size along the upper face, Other side along the other"], angle: ["Angle", "Size along the upper face, at an angle from it"] } },
  modelPlaneModes: { for: "split", attr: "plane", label: "Plane", cls: "model-plane-modes", on: "z", options: { x: ["X", "Cut square to X", "modelSplitX"], y: ["Y", "Cut square to Y", "modelSplitY"], z: ["Z", "Cut square to Z", "modelSplitZ"], face: ["Face", "Cut parallel to a picked flat face", "modelSplitFace"] } },
  modelPlaceBy: { for: "boolean", with: "primitive", attr: "placeBy", label: "Place X, Y, Z at", cls: "model-place-by", options: { corner: ["Corner", "X, Y, Z are the min corner of the tool's box before its turn, the same for every kind"], centre: ["Centre", "X, Y, Z are the point the tool turns about: a box's middle, halfway up an axis, a sphere's centre"] } },
  modelEdgeFilter: { for: "fillet chamfer", when: "step", attr: "edgeFilter", label: "Which edges", options: { all: ["All", undefined, "modelEdgeAll"], convex: ["Convex", undefined, "modelEdgeConvex"], concave: ["Concave", undefined, "modelEdgeConcave"] } },
  modelAcrossModes: { ...PRIMITIVE, prim: "polygon", attr: "across", label: "Width across", on: "flats", options: { corners: ["Corners", "Size the polygon from corner to corner", "modelCorners"], flats: ["Flats", "Size the polygon from flat to flat, as a nut is sized", "modelFlats"] } },
  modelBoolOp: { for: "boolean", attr: "bool", label: "Boolean", options: { fuse: ["Fuse", undefined, "modelFuse"], cut: ["Cut", undefined, "modelCut"], common: ["Common", undefined, "modelCommon"] } },
  modelFeatShape: { for: "pocket boss", attr: "shape", label: "Shape", tip: "rect, circle, arch.", options: { rect: "Rect", circle: "Circle", arch: "Arch" } },
  modelFeatFrom: { for: "pocket boss text", attr: "from", label: "From", tip: "U, V = 0 at the face centre, min corner, or bottom or top edge middle.", options: { centre: "Centre", corner: "Corner", bottom: "Bottom", top: "Top" } },
  modelTexPattern: { for: "texture", attr: "pattern", label: "Pattern", tip: "brick and shingle stagger rows.", options: { lines: "Lines", grid: "Grid", brick: "Brick", shingle: "Shingle" } },
  modelArrCell: { for: "array", attr: "cell", label: "Cell", tip: "Default rect.", options: { rect: "Rect", circle: "Circle", polygon: "Polygon" } },
  modelArrFit: { for: "array", attr: "fit", label: "Fit", tip: "Whole cell on the face (default), or its centre.", options: { inside: "Inside", centre: "Centre" } },
  modelRibAlong: { for: "ribs", attr: "along", label: "Along", tip: "u is level (default).", options: { u: "Along U", v: "Along V" } },
  modelFeatOp: { for: "array ribs", attr: "op", label: "Raise or cut", tip: "fuse raises (default); cut recesses.", options: { fuse: "Raise", cut: "Cut" } },
  modelTextStyle: { for: "text", fontkind: "outline", attr: "style", label: "Style", tip: "Regular, bold, italic. A font with no italic is slanted; one with no bold is refused.", on: "bold", options: { regular: "Regular", bold: "Bold", italic: "Italic", "bold-italic": "Bold italic" } },
  modelTextAlign: { for: "text", attr: "align", label: "Align", tip: "Each line: at is its middle, start or end.", options: { centre: "Centre", left: "Left", right: "Right" } },
  // Text on a curved face: Around and Along are for a cylinder or a cone; U, V, Wrap and Project for a sphere, a torus or a freeform face.
  modelTextWay: { for: "text", round: "1", curved: "round", attr: "way", label: "Direction", tip: "Around reads round the part, like a label. Along runs the letters up the part.", options: { around: "Around", axis: "Along" } },
  modelTextDir: { for: "text", round: "1", curved: "skin", attr: "dir", label: "Direction", tip: "Which way the first line runs from the anchor: along the face's U or along its V.", options: { u: "Along U", v: "Along V" } },
  modelTextWrap: { for: "text", round: "1", curved: "skin", attr: "wrap", label: "Wrap or project", tip: "Wrap lays the letters along the surface and keeps their size. Project pushes them straight onto it from the front, like a slide, and stretches them on slopes.", options: { wrap: "Wrap", project: "Project" } },
  modelTextOp: { for: "text", attr: "op", label: "Raise or engrave", tip: "fuse raises (default); cut recesses.", options: { fuse: "Raise", cut: "Engrave" } },
  modelPatMode: { for: "pattern", attr: "pat", label: "Pattern", options: { linear: "Linear", polar: "Polar", path: "Path" } },
  modelPatAxis: { for: "pattern", mode: "polar", attr: "axis", label: "Axis", on: "z", options: { ...AXES, pick: ["Edge", "An edge, or a cylinder or a cone"] } },
  modelMirPlane: { for: "mirror", attr: "plane", label: "Mirror plane", on: "z", options: { ...AXES, face: ["Face", "A picked flat face"] } },
} as const satisfies Record<string, Modes>;

export type ModeId = keyof typeof MODES;
export type ModeValue<K extends ModeId> = keyof (typeof MODES)[K]["options"] & string;

/** What a group opens on. */
export function modeDefault(id: ModeId): string {
  const { on, options }: Modes = MODES[id];
  return on ?? Object.keys(options)[0]!;
}

function modes(id: ModeId, extra: Html = raw("")): Row {
  const group: Modes = MODES[id];
  const first = modeDefault(id);
  return (outer) => html`<div class="modes${group.cls ? ` ${group.cls}` : ""}" id="${id}"${conditions({ ...outer, ...group })} role="group" aria-label="${group.label}"${attrs({ "data-tip": group.tip })}>${Object.entries(group.options).map(([value, option]) => {
    const [text, tip, button] = typeof option === "string" ? [option] : option;
    return html`<button class="btn mode${value === first ? " on" : ""}"${attrs({ id: button, type: "button", [`data-${kebab(group.attr)}`]: value, "aria-pressed": String(value === first), "data-tip": tip })}>${text}</button>`;
  })}${extra}</div>\n`;
}

const COUNT = { step: 1, whole: true } as const;
const DEGREES = { step: 1, snap: 15 } as const;
const TURN = { ...DEGREES, min: -360, max: 360 } as const;
const MARGIN = { tip: "Kept from the face's edges.", aria: "Margin from the face's edges", min: 0, max: 100 } as const;
const ON_THE_PART = "In the part's own frame: this point becomes 0, 0, 0.";
const THEN_TURNS = "Then the part turns about the new origin: X first, then Y, then Z.";

const PRIMITIVE_FIELDS = scope(PRIMITIVE,
  scope({ prim: "box wedge ellipsoid" }, num("modelDx", "Width X", 10), num("modelDy", "Depth Y", 10), num("modelDz", "Height Z", 10)),
  num("modelTopX", "Top X", 3, { prim: "wedge", aria: "Top face length along x", min: 0 }),
  num("modelRadius", "Radius", 5, { prim: "cylinder sphere cone torus tube", min: 0 }),
  num("modelTopR", "Top radius", 2, { prim: "cone", min: 0 }),
  num("modelTube", "Tube radius", 1.5, { prim: "torus", min: 0 }),
  num("modelInnerR", "Inner radius", 3, { prim: "tube", min: 0 }),
  num("modelSides", "Sides", 6, { prim: "polygon", ...COUNT, min: 3, max: 64 }),
  num("modelAcross", "Across flats", 10, { prim: "polygon", aria: "Width across flats", min: 0 }),
  // A gear: teeth, module and thickness first; the bore and the hub next; the tooth form under More.
  scope({ prim: "gear" },
    num("modelGearTeeth", "Teeth", 20, { tip: "6 to 1000.", aria: "Teeth, 6 to 1000", ...COUNT, min: 6, max: 1000 }),
    num("modelGearModule", "Module", 1.5, { tip: "Tooth size: the pitch diameter over the teeth.", aria: "Module, mm", step: 0.05, min: 0.05, max: 50, snap: 0.25 }),
    pick("modelGearKind", "Gear", { external: "External", ring: "Ring (internal)", rack: "Rack" }, "external", { tip: "External: teeth out. Ring: teeth in, an internal gear a pinion turns inside, the same way round. Rack: straight, along X, teeth up Y; a pinion moves it pi m z / 360 mm a degree.", aria: "Gear kind" }),
    num("modelGearBack", "Back", 0, { gearKind: "rack", tip: "The rack's bar under its roots. 0 for 1.5 modules.", aria: "Rack back under the roots, mm; 0 for 1.5 modules", min: 0 }),
    num("modelGearRim", "Rim ⌀", 0, { gearKind: "ring", tip: "The ring's outside diameter. 0 for two modules outside its roots.", aria: "Ring rim diameter, mm; 0 for two modules outside its roots", min: 0 })),
  num("modelHeight", "Height", 10, { prim: "cylinder cone polygon tube gear", min: 0 }),
  scope({ prim: "gear", gearKind: "external" },
    num("modelGearBore", "Bore", 0, { tip: "0 for none.", aria: "Bore, mm; 0 for none", min: 0 }),
    pick("modelGearBoreShape", "Bore shape", { round: "Round", hex: "Hex", d: "D" }, "round", { tip: "Round, hex (sized across flats), or D." })),
  num("modelGearBoreFlat", "Flat", 0, { prim: "gear", gearBore: "d", tip: "From the flat to the far side. 0 for 0.9 × the bore.", aria: "D bore, flat to far side, mm; 0 for 0.9 times the bore", min: 0, snap: 0.5 }),
  scope({ prim: "gear", gearKind: "external" },
    num("modelGearHub", "Hub ⌀", 0, { tip: "0 for none.", aria: "Hub diameter, mm; 0 for none", min: 0 }),
    num("modelGearHubH", "Hub height", 0, { tip: "Above the gear. 0 for none.", aria: "Hub height above the gear, mm; 0 for none", min: 0 })),
  more("modelGearMore", "model-gear-more", { prim: "gear" },
    num("modelGearPressure", "Pressure°", 20, { tip: "10 to 30. Gears that mesh share it.", aria: "Pressure angle, degrees", step: 0.5, min: 10, max: 30, snap: 5 }),
    num("modelGearBacklash", "Backlash", 0.1, { tip: "Play at the pitch circle, 0 to one module.", aria: "Backlash, mm", step: 0.01, min: 0, snap: 0.05 }),
    num("modelGearShift", "Shift", 0, { gearKind: "external", tip: "Profile shift, times the module: -1 to 1.", aria: "Profile shift, times the module", step: 0.05, min: -1, max: 1, snap: 0.1 }),
    num("modelGearPhase", "Phase°", 0, { gearKind: "external ring", tip: "Turns the teeth about the axis.", aria: "Phase, degrees", ...DEGREES })),
);

const FITS = { running: "Running", sliding: "Sliding", press: "Press" };

/** Parts (docs/plan-mech-parts.md): one Part button; the table's row on the card, overrides under More. */
const PART_FIELDS = scope({ ...PRIMITIVE, prim: "part" },
  as(html`<label data-for="boolean create" data-with="primitive" data-prim="part" data-wide><span>Kind</span><select id="modelPartKind" aria-label="Part kind">${PART_GROUPS.map((group) => html`<optgroup label="${group.label}">${group.kinds.map((kind) => html`<option value="${kind.id}">${kind.label}</option>`)}</optgroup>`)}</select></label>\n`),
  scope({ partKind: "plate bracket" },
    pick("modelPartHoleFor", "Hole for", { ...Object.fromEntries(PART_NOMINALS.map((name) => [name, name])), free: "Free" }, "M4", {}),
    num("modelPartWidth", "Width", 80, { min: 0 }),
    num("modelPartDepth", "Depth", 60, { min: 0 }),
    num("modelPartGauge", "Thickness", 4, { aria: "Thickness, mm", min: 0, snap: 0.5 }),
    num("modelPartHoles", "Holes", 4, { ...COUNT, min: 0 })),
  num("modelPartPitch", "Pitch circle", 0, { partKind: "plate", tip: "0 lays the holes on a rectangle inset from the edges.", aria: "Pitch circle, mm; 0 for the inset rectangle", min: 0, max: 200 }),
  pick("modelPartNominal", "Nominal", PART_NOMINALS, "M6", { partKind: "nut socket hex washer", aria: "Nominal size" }),
  pick("modelPartArticle", "Article", HEAT_ROWS.map((row) => row.article), "RX-M3x5,7", { partKind: "heat-set", aria: "Heat-set article" }),
  pick("modelShaftFit", "Fit", FITS, "sliding", { partKind: "shaft", aria: "Shaft fit" }),
  pick("modelPartSection", "Section", V_SECTIONS, "SPZ", { partKind: "v", aria: "V-belt section" }),
  scope({ partKind: "bearing" },
    pick("modelPartBearingType", "Type", { ball: "Ball", roller: "Cylindrical roller", needle: "Needle" }, "ball", { aria: "Bearing type" }),
    pick("modelPartBearingSize", "Size", { ...Object.fromEntries(BEARING_DESIGNATIONS.map((name) => [name, name])), custom: "Custom" }, "608", { aria: "Bearing size" }),
    pick("modelPartBearingForm", "Form", { nu: "NU" }, "nu", { bearingKind: "roller needle", aria: "Bearing form" })),
  line("modelPartRow", { cls: "model-part-row" }),
  line("modelPartBearingAxial", { cls: "model-bearing-axial", partKind: "bearing", bearingKind: "roller needle" }),
  num("modelPartTeeth", "Teeth", 20, { partKind: "gt2", tip: "12 to 60, a whole number.", aria: "Teeth, 12 to 60", ...COUNT, min: 12, max: 60 }),
  num("modelPartGrooves", "Grooves", 1, { partKind: "v", tip: "1 to 6, a whole number.", aria: "Grooves, 1 to 6", ...COUNT, min: 1, max: 6 }),
  num("modelPartWire", "Wire ⌀", 1, { partKind: "spring", tip: "Wire diameter, mm.", aria: "Wire diameter, mm", min: 0.1, snap: 0.1 }),
  num("modelPartDiameter", "Outside ⌀", 10, { partKind: "spacer shaft collar heat-set v spring bearing", min: 0, snap: 0.5 }),
  scope({ partKind: "spring" },
    num("modelPartCoils", "Coils", 6, { tip: "Total coils (fractional allowed, up to 100).", aria: "Total coils", step: 0.5, min: 1, max: 100, snap: 0.5 }),
    pick("modelPartEnds", "Ends", { open: "Open", closed: "Closed", "closed-ground": "Closed, ground" }, "closed-ground", { aria: "Spring ends" }),
    pick("modelPartHand", "Hand", { right: "Right", left: "Left" }, "right", { aria: "Spring hand" }),
    num("modelPartFreeLength", "Free length", 15.33, { tip: "Unloaded length, mm.", aria: "Free length, mm", step: "any", min: 0, snap: 0.5 }),
    pick("modelPartPrintMode", "Print length", { free: "Free", typed: "Typed" }, "free", { aria: "Print length mode" }),
    num("modelPartPrintLength", "Typed length", 15.33, { springPrint: "typed", tip: "The length the spring is printed at when Print length is Typed, mm.", aria: "Typed print length, mm", step: "any", min: 0, snap: 0.5 }),
    (outer) => html`<button type="button" id="modelPartUseCurrentLength" class="model-part-current-btn is-disabled"${conditions(outer)} aria-disabled="true" data-tip="Seat this spring in Pose to copy its current length.">Use current length</button>\n`),
  num("modelPartBore", "Hole ⌀", 4.2, { partKind: "spacer collar plate-free bracket-free gt2 v bearing", min: 0, snap: 0.5 }),
  scope({ partKind: "bearing" },
    num("modelPartBearingWidth", "Width", 7, { aria: "Bearing width, mm", min: 1.5, max: 200, snap: 0.5 }),
    num("modelPartElements", "Balls", 7, { tip: "Number of rolling balls.", aria: "Ball count", ...COUNT, min: 3, max: 60 }),
    num("modelPartElementDiameter", "Ball ⌀", 3.969, { tip: "Ball diameter, mm.", aria: "Ball diameter, mm", step: 0.001, min: 0.5, max: 100, snap: 0.1 }),
    num("modelPartElementLength", "Length", 7.5, { bearingKind: "roller needle", tip: "Rolling element length, mm.", aria: "Element length, mm", min: 0.5, max: 200, snap: 0.1 }),
    pick("modelPartVariant", "Variant", { reference: "Reference", print: "Print" }, "reference", { aria: "Bearing variant" }),
    pick("modelPartShields", "Shields", { none: "None", both: "Both" }, "none", { aria: "Bearing shields" }),
    box("modelPartCage", "Cage", true, { aria: "Bearing cage" }),
    box("modelPartSeat", "Seat", false, { row: "modelPartSeatWrap", tip: "Select the body to cut the seat into.", aria: "Cut bearing seat" }),
    pick("modelPartSeatFit", "Fit", FITS, "sliding", { bearingSeat: "on", aria: "Bearing seat fit" })),
  box("modelPartHollow", "Hollow", true, { partKind: "spacer" }),
  num("modelPartLength", "Length", 25, { partKind: "socket hex spacer shaft collar heat-set gt2", tip: "Under the head. 0 is the head alone. A socket starts at 25, a hex screw at 20. A GT2 pulley's belt width starts at 6.", min: 0, snap: 0.5 }),
  num("modelPartAllowance", "Allowance", 0, { partKind: "nut washer shaft heat-set plate-sized bracket-sized bearing-seat", tip: "Added to the hole, 0 to 1 mm.", aria: "Hole allowance, mm", step: 0.05, min: 0, max: 1, snap: 0.1 }),
  num("modelPartTaper", "Taper", 0, { partKind: "heat-set", tip: "How much the top diameter is under the base.", aria: "Taper, mm", min: 0, max: 2, snap: 0.1 }),
  num("modelPartScrew", "Set screw", 3, { partKind: "collar", tip: "On +Y, into the bore. At most the width minus 1 mm.", aria: "Set screw diameter, mm", min: 0, snap: 0.1 }),
  more("modelPartMore", "model-part-more", { partKind: "nut socket hex washer spring" },
    num("modelPartThick", "Thickness", 0, { partKind: "nut hex washer", tip: "0 uses the table row.", aria: "Thickness override, mm; 0 for the table row", min: 0, max: 1000, snap: 0.1 }),
    scope({ partKind: "socket" },
      num("modelPartHeadD", "Head ⌀", 0, { tip: "0 uses the ISO 4762 head.", aria: "Head diameter, mm; 0 for the table row", min: 0, snap: 0.1 }),
      num("modelPartHeadH", "Head height", 0, { tip: "0 uses the ISO 4762 head.", aria: "Head height, mm; 0 for the table row", min: 0, snap: 0.1 }),
      num("modelPartSocket", "Socket depth", 0, { tip: "0 uses the ISO 4762 socket.", aria: "Socket depth, mm; 0 for the table row", min: 0, snap: 0.1 })),
    num("modelPartRate", "Rate", 0, { partKind: "spring", tip: "Optional rate in N/mm. 0 uses spring steel (79.3 GPa).", aria: "Spring rate, N/mm; 0 for spring steel", min: 0, snap: 0.5 })),
);

/** How a part kind says and limits a field it shares with others: `[label, spoken name, limits]`. A kind not named here has the first row. */
type Dress = readonly [label: string, aria?: string, limits?: { min?: number; max?: number; step?: number }];
export const PART_DRESS: Record<string, Partial<Record<PartKind | "other", Dress>>> = {
  modelPartLength: {
    other: ["Length", "Length, mm", { min: 0, max: 200, step: 0.1 }],
    socket: ["Length", "Length, mm", { min: 0, max: 200, step: 0.5 }],
    hex: ["Length", "Length, mm", { min: 0, max: 200, step: 0.5 }],
    shaft: ["Length", "Length, mm", { min: 0, max: 300, step: 0.1 }],
    collar: ["Width", "Collar width, mm", { min: 0, max: 15, step: 0.1 }],
    "heat-set": ["Height", "Boss height, mm", { min: 0, max: 40, step: 0.1 }],
    gt2: ["Belt width", "Belt width, mm", { min: 4, max: 15, step: 0.5 }],
  },
  modelPartDiameter: {
    other: ["Outside ⌀", undefined, { step: 0.1 }],
    shaft: ["Nominal ⌀", undefined, { step: 0.1 }],
    "heat-set": ["Boss ⌀", undefined, { step: 0.1 }],
    v: ["Datum ⌀", "Datum diameter, mm", { step: 0.5, max: 400 }],
    spring: ["Mean ⌀", "Mean coil diameter, mm", { step: 0.1 }],
  },
  modelPartBore: {
    other: ["Hole ⌀", undefined, { min: 0 }],
    collar: ["Bore ⌀", undefined, { min: 0 }],
    bearing: ["Bore ⌀", undefined, { min: 0 }],
    gt2: ["Bore ⌀", undefined, { min: 3, max: 20 }],
    v: ["Bore ⌀", undefined, { min: 3 }],
    plate: ["Free ⌀", "Free diameter, mm", { min: 0 }],
    bracket: ["Free ⌀", "Free diameter, mm", { min: 0 }],
  },
  modelPartAllowance: { other: ["Allowance", "Hole allowance, mm", { min: 0, max: 1 }], shaft: ["Allowance", "Hole allowance, mm", { min: 0, max: 0.5 }] },
  modelPartWidth: { other: ["Width", "Width, mm"], bracket: ["Leg", "Leg, mm"] },
  modelPartDepth: { other: ["Depth", "Depth, mm"], bracket: ["Width", "Width, mm"] },
  modelPartHoles: { other: ["Holes"], bracket: ["Holes per leg"] },
  modelPartThick: { other: ["Thickness", "Thickness override, mm; 0 for the table row"], hex: ["Head height", "Thickness override, mm; 0 for the table row"] },
};

const SCULPT = raw(`<div data-for="sculpt" class="model-sculpt">
  <p id="modelNurbsNote">Drag a pole, a row, or a column. Release commits the surface.</p>
  <button type="button" id="modelNurbsNew" data-tip="A flat 8 × 8 bicubic surface, as a new object beside the others.">New NURBS surface</button>
  <div class="sculpt-modes" role="group" aria-label="What a drag moves">
    <button type="button" data-sculpt-mode="pole" aria-pressed="true">Pole</button>
    <button type="button" data-sculpt-mode="row" aria-pressed="false">Row</button>
    <button type="button" data-sculpt-mode="column" aria-pressed="false">Column</button>
  </div>
  <label data-tip="Poles within this distance of the selection follow it, less the farther they are. 0 moves the selection alone.">Falloff (mm)<input id="modelNurbsFalloff" type="range" min="0" max="80" step="1" value="0"></label>
  <label class="sculpt-check" data-tip="Mirror each drag across the part's own X = 0 plane."><input id="modelNurbsSymmetry" type="checkbox" aria-describedby="modelNurbsSymmetryNote"> Symmetry (part X = 0)</label>
  <p id="modelNurbsSymmetryNote" hidden></p>
  <button type="button" id="modelNurbsMakeSymmetric" hidden data-tip="Each pole and its mirror pole meet halfway, so the surface is symmetric about the part's X = 0 plane.">Make symmetric</button>
  <details>
    <summary>Exact NURBS</summary>
    <label>Degree U<input id="modelNurbsDegreeU" data-own-enter type="number" min="1" max="8" step="1" value="3"></label>
    <label>Degree V<input id="modelNurbsDegreeV" data-own-enter type="number" min="1" max="8" step="1" value="3"></label>
    <label data-tip="The selected pole's weight. Above 1 pulls the surface toward it.">Weight<input id="modelNurbsWeight" data-own-enter type="number" min="0.05" step="0.05" value="1"></label>
    <label data-tip="Where Insert and Crease cut across the surface: 0 at one edge, 1 at the other.">Knot at<input id="modelNurbsParam" data-own-enter type="number" min="0" max="1" step="0.05" value="0.5"></label>
    <button type="button" id="modelNurbsInsertU">Insert U knot</button>
    <button type="button" id="modelNurbsInsertV">Insert V knot</button>
    <button type="button" id="modelNurbsCreaseU">Crease U</button>
    <button type="button" id="modelNurbsCreaseV">Crease V</button>
    <button type="button" id="modelNurbsElevateU">Raise U degree</button>
    <button type="button" id="modelNurbsElevateV">Raise V degree</button>
  </details>
</div>
`);

const tension = (side: "A" | "B") => as(html`<label data-for="blend">Side ${side} tension<input id="modelBlendTension${side}" type="range" min="0.2" max="3" step="0.05" value="1" aria-label="Side ${side} tension"></label>\n`);

const TOOL_FIELDS = scope({},
  modes("modelPlaceBy"),
  axes("model*", "*", [10, 0, 0], { for: "boolean hole", with: "primitive", hole: "single", aria: "Place ?" }),
  axes("modelR?", "Turn *", [0, 0, 0], { for: "boolean", with: "primitive", prim: "box ellipsoid cylinder cone torus wedge polygon tube gear part", aria: "Turn about ?, degrees", ...DEGREES }),
  num("modelPlane", "Plane Z", 5, { for: "split", aria: "Split plane Z, mm", step: "any" }),
  num("modelTiltA", "Tilt A°", 0, { for: "split", aria: "Tilt A, degrees", ...DEGREES, min: -SPLIT_TILT_MAX_DEG, max: SPLIT_TILT_MAX_DEG }),
  num("modelTiltB", "Tilt B°", 0, { for: "split", aria: "Tilt B, degrees", ...DEGREES, min: -SPLIT_TILT_MAX_DEG, max: SPLIT_TILT_MAX_DEG }),
  num("modelBlend", "Size", 1, { for: "fillet chamfer", aria: "Fillet or chamfer size", min: 0 }),
  tension("A"), tension("B"), as(SCULPT),
  num("modelFilletRho", "Conic ρ", 0.5, { for: "fillet", filletProfile: "conic", tip: "Conic fullness ρ: 0.05 flat, 0.5 parabolic, 0.95 very full.", aria: "Conic fullness rho", step: 0.05, min: 0.05, max: 0.95, snap: 0.05 }),
  num("modelFilletStart", "Start r", 1, { for: "fillet", filletVar: "1", tip: "Radius at the start of the edge (u = 0).", aria: "Variable fillet start radius", min: 0.05, snap: 0.5 }),
  num("modelFilletMid", "Middle r", 0, { for: "fillet", filletVar: "1", tip: "Optional radius at the middle (u = 0.5). 0 tapers linearly.", aria: "Variable fillet middle radius", min: 0, snap: 0.5 }),
  num("modelFilletEnd", "End r", 3, { for: "fillet", filletVar: "1", tip: "Radius at the end of the edge (u = 1).", aria: "Variable fillet end radius", min: 0.05, snap: 0.5 }),
  num("modelChamfer2", "Other side", 2, { for: "chamfer", chamfer: "two", tip: "Along the other face.", aria: "Chamfer distance along the other face", min: 0 }),
  num("modelChamferAngle", "Angle°", 45, { for: "chamfer", chamfer: "angle", tip: "From the face Size runs along.", aria: "Chamfer angle from the first face, degrees", ...DEGREES, min: 1, max: 89 }),
  // P1: the distance, typed. A drag writes the same field.
  num("modelPull", "Distance", 0, { for: "pushpull", aria: "Push or pull distance, mm" }),
  as(html`<label id="modelPullDiameterRow" hidden><span>Diameter</span><input id="modelPullDiameter" type="number" step="0.1" min="0" aria-label="Cylinder diameter, mm"></label>\n`),
  // A5: the step, by its row or by its number.
  pick("modelEdgeStep", "Step", {}, "", { for: "fillet chamfer", when: "step", aria: "History step", wide: true }),
  num("modelEdgeNode", "Step number", 0, { when: "step", ...COUNT, min: 0 }),
  scope({ for: "hole" },
    num("modelHoleR", "Diameter", 4, { aria: "Hole diameter", min: 0, diameter: true }),
    num("modelHoleD", "Depth", 12, { aria: "Hole depth", min: 0 }),
    as(html`<label data-for="hole"><span class="scrub-label">Screw</span><select id="modelScrew" aria-label="Screw size: a clearance hole through, counterbored for a socket head" data-tip="A clearance hole through, counterbored for a socket head cap screw"><option value="" disabled>Custom</option>${SCREWS.map((screw) => html`<option value="${screw.name}">${screw.name}</option>`)}</select></label>\n`),
    num("modelBoreR", "Bore diameter", 8, { bore: "on", aria: "Counterbore diameter", min: 0, diameter: true }),
    num("modelBoreD", "Bore depth", 3, { bore: "on", aria: "Counterbore depth", min: 0 })),
  num("modelShell", "Thickness", 1, { for: "shell", aria: "Wall thickness", min: 0.05 }),
  num("modelDraft", "Angle", 0, { for: "draft", aria: "Draft angle", min: -30, max: 30, snap: 0.1 }),
  axes("modelDraftPull*", "Pull *", [0, 0, 1], { for: "draft", snap: 0.1 }),
  num("modelFactor", "Factor", 2, { for: "scale", aria: "Uniform scale", min: 0.1, max: 20, snap: 0.5 }),
  // docs/plan-kicad-parts.md D7. Set origin, in the part's own frame: this point becomes 0, 0, 0, then the part turns about it.
  axes("modelOrigin*", "*", [0, 0, 0], { for: "origin", tip: ON_THE_PART, aria: "New origin, part ?" }),
  axes("modelOriginR?", "Turn *", [0, 0, 0], { for: "origin", tip: THEN_TURNS, aria: "Turn the part about ?, degrees", ...DEGREES }),
  axes("modelA?", "A *", [0, 0, 0], { for: "measure", aria: "Point A ?" }),
  axes("modelB?", "B *", [0, 0, 0], { for: "measure", aria: "Point B ?" }),
  axes("modelWp*", "*", [0, 0, 0], { for: "workplane", aria: "Workplane origin, model ?" }),
  axes("modelWpR?", "Turn *", [0, 0, 0], { for: "workplane", aria: "Turn the workplane about model ?, degrees", ...DEGREES }),
  num("modelFeatW", "Width", 10, { for: "pocket boss", shape: "rect arch", tip: "U size.", aria: "U size", min: 0.1, max: 1000 }),
  num("modelFeatH", "Height", 10, { for: "pocket boss", shape: "rect arch", tip: "V size.", aria: "V size", min: 0.1, max: 1000 }),
  num("modelFeatR", "Corner r", 0, { for: "pocket boss", shape: "rect", tip: "Rounds the four corners. 0 is sharp.", aria: "Corner radius", min: 0, max: 500, snap: 0.5 }),
  num("modelFeatDia", "Diameter", 10, { for: "pocket boss", shape: "circle", tip: "Circle.", aria: "Circle", min: 0.1, max: 1000 }),
  num("modelFeatDepth", "Depth", 2, { for: "pocket boss texture array ribs text", min: 0.1, max: 1000 }),
  num("modelFeatU", "U", 0, { for: "pocket boss text", flat: "1", tip: "Centre on the face.", aria: "Position along U" }),
  num("modelFeatV", "V", 0, { for: "pocket boss text", flat: "1", tip: "Centre on the face.", aria: "Position along V" }),
  num("modelFeatBarsV", "Bars across", 0, { for: "pocket", tip: "Count.", aria: "Vertical bars", ...COUNT, min: 0, max: 20 }),
  num("modelFeatBarsH", "Bars along", 0, { for: "pocket", tip: "Count.", aria: "Horizontal bars", ...COUNT, min: 0, max: 20 }),
  num("modelFeatBarW", "Bar width", 1, { for: "pocket", tip: "Default 1.", aria: "Bar width, default 1", min: 0.1, max: 50 }),
  num("modelTexPitchU", "Pitch U", 5, { for: "texture", tip: "[U, V] tile size.", aria: "Pitch along U", min: 0.1 }),
  num("modelTexPitchV", "Pitch V", 5, { for: "texture", tip: "[U, V] tile size.", aria: "Pitch along V", min: 0.1 }),
  num("modelTexGroove", "Groove", 0.8, { for: "texture", tip: "Default 0.8.", aria: "Groove width, default 0.8", min: 0.1, max: 20 }),
  scope({ for: "array" },
    num("modelArrW", "Cell width", 4, { cell: "rect", tip: "U size.", aria: "Cell width along U", min: 0.1, max: 500 }),
    num("modelArrH", "Cell height", 3, { cell: "rect", tip: "V size.", aria: "Cell height along V", min: 0.1, max: 500 }),
    num("modelArrDia", "Diameter", 4, { cell: "circle", tip: "Circle.", aria: "Cell diameter", min: 0.1, max: 500 }),
    num("modelArrSides", "Sides", 6, { cell: "polygon", tip: "Polygon.", aria: "Polygon sides", ...COUNT, min: 3, max: 64 }),
    num("modelArrAcross", "Across", 4, { cell: "polygon", tip: "Polygon corners.", aria: "Width across corners", min: 0.1, max: 500 }),
    num("modelArrTurn", "Turn", 0, { tip: "Cell turn.", aria: "Cell turn, degrees", ...TURN }),
    num("modelArrPitchU", "Pitch U", 6, { tip: "[U, V] cell spacing.", aria: "Cell spacing along U", min: 0.1 }),
    num("modelArrPitchV", "Pitch V", 5, { tip: "[U, V] cell spacing.", aria: "Cell spacing along V", min: 0.1 }),
    num("modelArrAngle", "Angle", 0, { tip: "Turns the layout in the face.", aria: "Layout angle, degrees", ...TURN }),
    num("modelArrMargin", "Margin", 0, MARGIN)),
  scope({ for: "ribs" },
    num("modelRibWidth", "Width", 1.2, { tip: "Rib width.", aria: "Rib width", min: 0.1, max: 100 }),
    num("modelRibPitch", "Pitch", 4, { tip: "Centre spacing.", aria: "Centre spacing", min: 0.1, max: 1000 }),
    num("modelRibCount", "Count", 0, { tip: "Or this many, evenly.", aria: "How many ribs, evenly. 0 uses the pitch", ...COUNT, min: 0, max: 200 }),
    num("modelRibAngle", "Angle", 0, { tip: "Turns the layout in the face.", aria: "Rib angle, degrees", ...TURN }),
    num("modelRibMargin", "Margin", 0, MARGIN)),
  scope({ for: "text" },
    num("modelTextHeight", "Height", 6, { tip: "Capitals, mm.", aria: "Capitals, mm", min: 0.1, max: 500 }),
    num("modelTextStroke", "Stroke", 0.9, { fontkind: "stroke", tip: "Default height × 0.15.", aria: "Stroke width, default height × 0.15", min: 0.1, max: 100 }),
    num("modelTextSpace", "Spacing", 2, { fontkind: "stroke", tip: "Default height / 3.", aria: "Spacing, default height / 3", min: 0, max: 100 }),
    num("modelTextTrack", "Letter spacing", 0, { fontkind: "outline", tip: "Added after every letter, on top of the font's own kerning.", aria: "Letter spacing, mm after every letter", min: -50, max: 100, snap: 0.1 }),
    num("modelTextLines", "Line spacing", 1.3, { fontkind: "lines", tip: "Capital heights between lines. Default 1.3.", aria: "Line spacing, capital heights between lines", min: 0, max: 10, snap: 0.1 }),
    num("modelTextWeight", "Weight", 400, { fontkind: "variable", tip: "The weight of a variable font: 100 light, 400 regular, 700 bold, 900 black.", aria: "Weight of the variable font", step: 10, min: 1, max: 1000, snap: 10 }),
    num("modelTextAngle", "Angle", 0, { tip: "Turns the layout in the face.", aria: "Text angle, degrees", ...TURN })),
  scope({ for: "pattern" },
    axes("modelPatS?", "Step *", [10, 0, 0], { mode: "linear", tip: "The first direction, in model space.", aria: "Step along *" }),
    num("modelPatCount", "Count", 6, { tip: "Copies, including the original.", aria: "Copies, including the original", ...COUNT, min: 1, max: 200 }),
    axes("modelPatS2?", "Step 2 *", [0, 0, 0], { mode: "linear", tip: "A second direction. Count 1 leaves it out.", aria: "Second step along *" }),
    num("modelPatCount2", "Count 2", 1, { mode: "linear", tip: "Copies in the second direction. 1 leaves it out.", aria: "Copies in the second direction", ...COUNT, min: 1, max: 200 }),
    num("modelPatAngle", "Angle", 360, { mode: "polar", tip: "360 spaces the copies evenly around the whole turn.", aria: "Total angle, degrees", ...TURN }),
    axes("modelPatC?", "Centre *", [0, 0, 0], { mode: "polar", tip: "The centre the copies turn about.", aria: "Centre ?" }),
    axes("modelPatP?", "Point *", [0, 0, 0], { mode: "path", tip: "The last point. Add point keeps it.", aria: "Path point ?" })),
  axes("modelMir*", "Plane *", [0, 0, 0], { for: "mirror", tip: "A point the plane passes through.", aria: "Plane point ?" }),
);

const flip = html`<button class="btn mode" id="modelWpFlip" type="button" aria-pressed="false" data-tip="Flip: the plane turns half round V, so U and W reverse and V stays up">Flip</button>`;

const PRIMITIVE_PICKER = html`<div class="model-prims" id="modelPrim" data-for="boolean create" role="radiogroup" aria-label="Primitive">${PRIMITIVES.map((entry, i) => html`<button class="model-prim" type="button" role="radio" data-kind="${entry.kind}" aria-label="${entry.label}" data-tip="${entry.label}" aria-checked="${String(i === 0)}" tabindex="${i === 0 ? 0 : -1}">${entry.label}</button>`)}<button class="model-prim" id="modelWithObject" type="button" role="radio" data-kind="object" data-for="boolean" aria-label="Another object" data-tip="Another object on the plate: a split piece, an import, or a new solid" aria-checked="false" tabindex="-1">Object</button></div>
<div class="model-objects" id="modelObjects" data-for="boolean" data-with="object" role="radiogroup" aria-label="Tool object"></div>
`;

/** Text with real fonts: the picker draws each name in its own font. Add font file… keeps a font of the person's in the library and the project. */
const FONTS = html`<div class="model-fonts" id="modelTextFont" data-for="text" role="group" aria-label="Font" data-tip="Stroke, Line and the Hershey fonts are single-stroke fonts. The others are real outline fonts.">${PEN_FONTS.map((pen) => html`<button class="btn mode font-pick" type="button" data-font="${pen.id}" aria-pressed="false" data-tip="${pen.about}">${pen.name}</button>\n`)}${TEXT_FONTS.map((font) => html`<button class="btn mode font-pick${font.id === DEFAULT_TEXT_FONT ? " on" : ""}" type="button" data-font="${font.id}@${font.version}" aria-pressed="${String(font.id === DEFAULT_TEXT_FONT)}" style="font-family: '${font.family}', sans-serif" data-tip="${font.about}">${font.name}</button>\n`)}<span class="font-user-host" id="modelTextUserFonts" role="presentation"></span></div>
<div class="model-font-tools" data-for="text">
  <button class="btn" type="button" id="modelTextAddFont" data-tip="Pick a TrueType (.ttf), OpenType (.otf) or collection (.ttc) file. It is kept in your font library and saved in the project, so the project opens the same on another computer.">Add font file…</button>
  <input id="modelTextFontFile" type="file" accept=".ttf,.otf,.ttc,font/ttf,font/otf" hidden>
  <select id="modelTextFace" aria-label="Which font of this collection" hidden></select>
</div>
`;
const TEXT_BOX = html`<label class="model-text-box" data-for="text" data-tip="Any letters the font has. Enter starts a new line; Ctrl+Enter applies. Stroke takes A-Z, 0-9, space, -+.,:!?/'&; Line adds lowercase."><span class="scrub-label">Text</span><textarea id="modelFeatText" rows="2" maxlength="400" spellcheck="false" aria-label="Text, Enter for a new line, Ctrl+Enter to apply">A</textarea></label>\n`;
const ANCHOR = html`<span id="modelTextAnchorText">In the middle of the face. Click the face to place the text.</span> <button class="btn" id="modelTextCentre" type="button" data-tip="Put the text in the middle of the face, across from its seam.">Centre on the face</button>`;

/** The tool card's body: the choices that decide the fields, the fields, then the boxes, choices and lines under them. */
export function toolCard(): Html {
  const rows: Row[] = [
    modes("modelWpModes"), modes("modelWpPlanes", flip), modes("modelEdgeModes"),
    as(html`<button class="btn" type="button" id="modelEdgesParallel" data-for="fillet chamfer" data-when="picked" data-tip="Add straight edges parallel to the last pick and of equal length, including inner and hidden edges. Ctrl+Z reverses the expansion before another pick. Shift-click removes one edge.">Add matching parallels</button>\n`),
    modes("modelBlendContinuity"), modes("modelFilletProfile"),
    line("modelFilletProfileNote", { for: "fillet", filletProfile: "g2 conic", tip: "Built exactly only on a straight edge between two flat faces. Picked edges that meet at a corner are refused, with the reason." }, "Only on straight edges between flat faces."),
    modes("modelChamferForm"), modes("modelPlaneModes"), as(PRIMITIVE_PICKER),
    (outer) => html`<div class="model-fields">${[PRIMITIVE_FIELDS, PART_FIELDS, TOOL_FIELDS].map((row) => row(outer))}</div>\n`,
    modes("modelEdgeFilter"), line("modelEdgeOf", { for: "fillet chamfer", when: "step", hidden: true }),
    modes("modelAcrossModes"), modes("modelBoolOp"),
    tick("modelSeparate", "Separate piece", false, { for: "boolean", bool: "fuse", tip: "The shape may stand apart from the part, as a second leg does. Both stay one object." }),
    tick("modelKeepTool", "Keep the tool object", false, { for: "boolean", with: "object" }),
    line("modelHolePoints", { for: "hole", hole: "points", hidden: true }),
    as(html`<div class="model-hole-opts" data-for="hole">${tick("modelThrough", "Through all", false)({})}${tick("modelCounterbore", "Counterbore", false)({})}</div>\n`),
    tick("modelFilletVariable", "Variable radius", false, { for: "fillet", tip: "Taper the fillet radius along the edge (Start, optional Middle, End)." }),
    line("modelChamferSide", { for: "chamfer", chamfer: "two angle" }, "Size runs along each edge's upper face."),
    tick("modelChamferFlip", "Flip the sides", false, { for: "chamfer", chamfer: "two angle" }),
    line("modelShellFaces", { for: "shell" }), tick("modelShellClosed", "Keep it closed (hollow inside)", false, { for: "shell" }),
    modes("modelFeatShape"), modes("modelFeatFrom"), modes("modelTexPattern"), modes("modelArrCell"), modes("modelArrFit"),
    tick("modelArrStagger", "Stagger", false, { for: "array", tip: "Every other row half a pitch over." }),
    modes("modelRibAlong"), modes("modelFeatOp"), as(FONTS),
    line("modelTextLicence", { for: "text", fontkind: "outline", cls: "model-note model-text-licence", status: true, hidden: true }),
    as(html`<p class="model-font-sample" id="modelTextSample" data-for="text" data-fontkind="outline" aria-hidden="true"></p>\n`),
    modes("modelTextStyle"), as(TEXT_BOX), modes("modelTextAlign"), modes("modelTextWay"), modes("modelTextDir"), modes("modelTextWrap"),
    tick("modelTextFlip", "Flip", false, { for: "text", round: "1", tip: "Turns the text half way about its anchor: it reads the other way round, upside down." }),
    line("modelTextAnchor", { for: "text", round: "1", cls: "model-note model-text-anchor", status: true }, ANCHOR),
    modes("modelTextOp"), line("modelTextThin", { for: "text", fontkind: "lines", cls: "model-note model-text-thin", status: true, hidden: true }),
    line("modelRepeatOf", { for: "pattern mirror" }), modes("modelPatMode"), modes("modelPatAxis"), line("modelPathList", { for: "pattern", mode: "path" }),
    as(html`<div class="modes" id="modelPathActions" data-for="pattern" data-mode="path" role="group" aria-label="Path points"><button class="btn" id="modelPathAdd" type="button">Add point</button><button class="btn" id="modelPathDrop" type="button">Remove last</button></div>\n`),
    tick("modelPatAlign", "Align to the path", true, { for: "pattern", mode: "path", tip: "Each copy turns to follow the path." }),
    tick("modelPatCombine", "Build all copies at once", false, { for: "pattern", tip: "Much faster for many copies. The copies are checked together, not one by one." }),
    modes("modelMirPlane"),
  ];
  return joinHtml(rows.map((row) => row({})));
}
