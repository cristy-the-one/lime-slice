/**
 * Part colour (docs/plan-kicad-parts.md, milestone 1) through the MCP server against real Open CASCADE.
 *
 * Four parts in one assembly: a body coloured at birth (solid_new {colour}), a lead and its duplicate (two members of
 * one part) coloured in two colours with model_place {colour}, and a cap with no colour. The STEP tree and the flat
 * STEP are read back two ways:
 * - with the engine's XCAF reader (`stepAssembly`): each member's colour is its own part's, the cap's is the palette
 *   colour a pose_animate frame draws it in, and the two-colour part is two products;
 * - as text: every MANIFOLD_SOLID_BREP is the item of exactly one STYLED_ITEM whose style chain ends in one COLOUR_RGB,
 *   the colours are the parts' (to 1/255), and the file has no OVER_RIDING_STYLED_ITEM.
 * Also: the reply lists each part's colour and where it came from and names the palette part in a warning, a single
 * coloured part's STEP carries its colour, a colour that is not #rrggbb is refused with the plan's sentence, Ctrl+Z
 * (plate_undo) takes a colour back, plate_list shows it, and render_view {partColours: {"Lead *": …}} paints all four
 * leads. Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { bytesToBase64 } from "../src/base64.ts";
import { colourRgb, paletteColour } from "../src/part-colour.ts";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { partPaletteColour } from "./render.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("part-colour-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("part-colour-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-part-colour-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";
// Never join a window: the bridge file is one that does not exist.
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window", "tandem-bridge.json");

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail === "" ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const engine = loadEngineWorker(root);
const session = new Session(engine);
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Record<string, unknown>;
type Row = { object: string; name: string; colour?: string };
const plate = async () => (await call("plate_list", { limit: 100 })).objects as Row[];

await call("project_create", {});

// --- Setting a colour: at birth, by model_place, refused when it is not a hex, and one Undo step.
const bodyMade = await call("solid_new", { primitive: "box", dx: 6, dy: 6, dz: 3.5, name: "Body", colour: "#1C1C1E" });
check("solid_new {colour} makes a coloured part and says so", bodyMade.ok === true && bodyMade.colour === "#1c1c1e", bodyMade);
const body = String(bodyMade.object);
const lead = String((await call("solid_new", { primitive: "box", dx: 1, dy: 0.7, dz: 0.2, name: "Lead 1" })).object);
const cap = String((await call("solid_new", { primitive: "cylinder", radius: 1, height: 0.5, name: "Cap" })).object);
const badNew = await call("solid_new", { primitive: "box", dx: 1, dy: 1, dz: 1, colour: "black" });
check("solid_new with a colour that is not #rrggbb is refused with the plan's sentence, and makes nothing", badNew.ok === false && badNew.reason === 'colour is a hex colour like "#1c1c1e".' && (await plate()).length === 3, badNew);
const bad = await call("model_place", { object: lead, colour: "#c0c0c" });
check("model_place {colour} that is not #rrggbb is refused with the plan's sentence", bad.ok === false && bad.reason === 'colour is a hex colour like "#1c1c1e".', bad);
const tinned = await call("model_place", { object: lead, colour: "#c0c0c0" });
check("model_place {colour} colours a part", tinned.ok === true && tinned.colour === "#c0c0c0", tinned);
check("plate_list shows each part's colour", JSON.stringify((await plate()).map((row) => row.colour ?? null)) === JSON.stringify(["#1c1c1e", "#c0c0c0", null]), await plate());
const red = await call("model_place", { object: cap, colour: "#ff0000" });
check("a cap made red", red.ok === true && (await plate()).find((row) => row.object === cap)?.colour === "#ff0000", red);
const undone = await call("plate_undo", {});
check("plate_undo takes a colour back in one step", undone.ok === true && (await plate()).find((row) => row.object === cap)?.colour === undefined, { undone, plate: await plate() });
const cleared = await call("model_place", { object: body, colour: null });
check("colour null clears it", cleared.ok === true && (await plate()).find((row) => row.object === body)?.colour === undefined, cleared);
await call("model_place", { object: body, colour: "#1c1c1e" });

// --- The assembly: the lead's duplicate is another member of the same part, in another colour.
const dup = await call("object_duplicate", { object: lead });
const lead2 = String((dup.objects as string[] | undefined)?.[0] ?? dup.object);
check("a duplicate keeps the colour", (await plate()).find((row) => row.object === lead2)?.colour === "#c0c0c0", { dup, plate: await plate() });
await call("object_select", { object: lead2, name: "Lead 2" });
await call("model_place", { object: lead, to: body, x: -2.5, y: 0, z: 0, assembly: "Switch" });
await call("model_place", { object: lead2, to: body, x: 2.5, y: 0, z: 0 });
await call("model_place", { object: cap, to: body, x: 0, y: 0, z: 3.5 });
const sameColour = await call("export", { scope: "assembly", format: "step", assembly: "Switch", name: "one-colour.step" });
check("before the second colour, the two leads are one part", sameColour.ok === true && sameColour.members === 4 && sameColour.distinctParts === 3, sameColour);
await call("model_place", { object: lead2, colour: "#b87333" });

const members = (await call("plate_list", { limit: 100 })).objects as (Row & { assembly?: string })[];
const capIndex = ["Body", "Lead 1", "Lead 2", "Cap"].indexOf("Cap");
const want: Record<string, string> = { Body: "#1c1c1e", "Lead 1": "#c0c0c0", "Lead 2": "#b87333", Cap: paletteColour(capIndex) };
check("the cap's palette colour is the one a pose_animate frame draws it in", JSON.stringify(colourRgb(want.Cap!)) === JSON.stringify(partPaletteColour(capIndex)), want.Cap);

const tree = await call("export", { scope: "assembly", format: "step", assembly: "Switch", name: "switch-tree.step" });
const flat = await call("export", { scope: "assembly", format: "step", assembly: "Switch", step: "flat", name: "switch-flat.step" });
type ColourRow = { object: string; name: string; colour: string; colourFrom: string };
const fromOf = (reply: Record<string, unknown>) => Object.fromEntries(((reply.parts ?? []) as ColourRow[]).map((row) => [row.name, [row.colour, row.colourFrom]]));
const wantFrom = { Body: [want.Body, "part"], "Lead 1": [want["Lead 1"], "part"], "Lead 2": [want["Lead 2"], "part"], Cap: [want.Cap, "palette"] };
check("the tree export writes 4 members", tree.ok === true && tree.members === 4, tree);
check("its reply lists each part's colour and where it came from", JSON.stringify(fromOf(tree)) === JSON.stringify(wantFrom), tree.parts);
check("and names the part on the palette in a warning", JSON.stringify(tree.warnings ?? []).includes("1 part has no colour and was written in palette colours: Cap."), tree.warnings);
check("the flat export's reply says the same", flat.ok === true && JSON.stringify(fromOf(flat)) === JSON.stringify(wantFrom), flat);

// --- Read back with Lime's own reader (XCAF).
type Instance = { name: string; productId: string; color?: number[] };
const readBack = async (path: string) => JSON.parse(await engine.modelTree(JSON.stringify({ call: "stepAssembly", dataB64: bytesToBase64(new Uint8Array(readFileSync(path))) }))) as { products: { id: string; name: string }[]; instances: Instance[]; error?: string };
const close = (got: number[] | undefined, hex: string) => !!got && colourRgb(hex).every((v, i) => Math.abs(got[i]! * 255 - v) <= 1);
for (const [label, reply] of [["tree", tree], ["flat", flat]] as const) {
  const back = await readBack(String(reply.path));
  const byName = new Map(back.instances.map((row) => [row.name, row]));
  for (const [name, hex] of Object.entries(want)) {
    check(`${label}: read back, ${name} is ${hex}`, close(byName.get(name)?.color, hex), byName.get(name) ?? back);
  }
  if (label === "tree") {
    check("tree: a part in two colours is two products", byName.get("Lead 1")?.productId !== byName.get("Lead 2")?.productId, back.instances);
  }
}

// --- Read back as text: one STYLED_ITEM a solid, its chain ends in one COLOUR_RGB, and no over-riding style.
type Entity = { type: string; args: string };
function entities(text: string): Map<string, Entity> {
  const out = new Map<string, Entity>();
  const data = text.slice(text.indexOf("DATA;"));
  for (const match of data.matchAll(/#(\d+)\s*=\s*([\s\S]*?);\s*(?=#\d+\s*=|ENDSEC)/g)) {
    const body = match[2]!.trim();
    const head = /^([A-Z_0-9]+)\s*\(/.exec(body);
    out.set(`#${match[1]}`, { type: head ? head[1]! : "(complex)", args: body });
  }
  return out;
}
const refs = (args: string) => [...args.matchAll(/#\d+/g)].map((m) => m[0]);
function stepText(path: string, label: string): void {
  const text = readFileSync(path, "utf8");
  const all = entities(text);
  const solids = [...all].filter(([, e]) => e.type === "MANIFOLD_SOLID_BREP").map(([id]) => id);
  const styled = [...all].filter(([, e]) => e.type === "STYLED_ITEM");
  const overriding = [...all].filter(([, e]) => e.args.includes("OVER_RIDING_STYLED_ITEM"));
  check(`${label} text: 4 solids`, solids.length === 4, solids.length);
  check(`${label} text: no OVER_RIDING_STYLED_ITEM`, overriding.length === 0 && !text.includes("OVER_RIDING_STYLED_ITEM"), overriding.length);
  const colours: string[] = [];
  for (const solid of solids) {
    // STYLED_ITEM('name', (styles), item): the item is its last reference.
    const mine = styled.filter(([, e]) => refs(e.args).at(-1) === solid);
    if (mine.length !== 1) {
      check(`${label} text: ${solid} is the item of exactly one STYLED_ITEM`, false, mine.length);
      continue;
    }
    // Follow the style chain (every reference but the item) down to the COLOUR_RGB it ends in.
    const found = new Set<string>();
    const seen = new Set<string>();
    const walk = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const e = all.get(id);
      if (!e) return;
      if (e.type === "COLOUR_RGB") {
        const nums = e.args.slice(e.args.indexOf(",") + 1).split(",").map((v) => Number(v.replace(/[^0-9.eE+-]/g, "")));
        found.add(nums.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join(""));
        return;
      }
      for (const next of refs(e.args)) walk(next);
    };
    for (const next of refs(mine[0]![1].args).slice(0, -1)) walk(next);
    check(`${label} text: ${solid}'s STYLED_ITEM chain ends in one COLOUR_RGB`, found.size === 1, [...found]);
    colours.push(`#${[...found][0]}`);
  }
  const expected = Object.values(want).map((hex) => colourRgb(hex)).map((rgb) => rgb.join(",")).sort();
  const gotRgb = colours.map((hex) => colourRgb(hex).join(",")).sort();
  const within = gotRgb.length === expected.length && gotRgb.every((row, i) => row.split(",").every((v, k) => Math.abs(Number(v) - Number(expected[i]!.split(",")[k])) <= 1));
  check(`${label} text: the solids' colours are the parts' colours, to 1/255`, within, { got: colours, want: Object.values(want) });
}
stepText(String(tree.path), "tree");
stepText(String(flat.path), "flat");

// --- One coloured part on its own: its STEP carries the colour on its solid.
const single = await call("export", { scope: "part", format: "step", object: body, name: "body.step" });
check("a part's own STEP says its colour", single.ok === true && single.colour === "#1c1c1e" && single.colourFrom === "part", single);
const singleBack = await readBack(String(single.path));
check("and the file holds it", close(singleBack.instances[0]?.color, "#1c1c1e"), singleBack);
const plain = await call("export", { scope: "part", format: "step", object: cap, name: "cap.step" });
check("an uncoloured part's own STEP is written as before, with no colour", plain.ok === true && !readFileSync(String(plain.path), "utf8").includes("COLOUR_RGB"), plain);

// --- Patterns: partColours {"Lead *"} paints every lead in a render.
// Copies of a member join its assembly on the same parent.
const copies = (await call("object_duplicate", { object: lead, count: 2 })).objects as string[];
await call("object_select", { object: copies[0], name: "Lead 3" });
await call("object_select", { object: copies[1], name: "Lead 4" });
const painted = await call("render_view", { object: body, view: "assembly", camera: "top", partColours: { "Lead *": "#00a000" }, inline: false, name: "leads.png" });
const matched = (painted.patterns as { pattern: string; parts: string[] }[] | undefined)?.find((row) => row.pattern === "Lead *");
check("partColours {\"Lead *\"} paints four parts", painted.ok === true && JSON.stringify(matched?.parts) === JSON.stringify(["Lead 1", "Lead 2", "Lead 3", "Lead 4"]), painted);
const missed = await call("render_view", { object: body, view: "assembly", camera: "top", partColours: { "Pin *": "#00a000" }, inline: false, name: "pins.png" });
check("a pattern that matches nothing is a warning, not a refusal", missed.ok === true && ((missed.warnings ?? []) as { reason: string }[]).some((row) => row.reason.startsWith('partColours."Pin *" matches no part')), missed);
void members;


if (failed) {
  console.error(`part-colour-occt: ${failed} failed`);
  process.exit(1);
}
console.log("part-colour-occt: ok");
process.exit(0);
