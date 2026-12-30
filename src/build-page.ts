/**
 * An assembly's build steps as one page to print or send (docs/plan-build-wins.md, W5): the parts list, then a picture and
 * a sentence a step. One HTML file with everything in it: no script, no other file, no network.
 */
import type { Assembly } from "./assembly.ts";
import { drawParts, drawStep, seenFrom, type Picture, type PicturePart } from "./build-pictures.ts";
import { buildSteps, sharedName, type BuildPart, type BuildStep } from "./build-steps.ts";
import { madeOf, type PartLook } from "./looks.ts";
import { densityOf, type PartMaterial } from "./part-material.ts";
import { encodeRgbaPng } from "./png-rgba.ts";
import { apartFits } from "./fits.ts";
import { apartFitSentence, overlapSentence, tightSentence } from "./take-apart-words.ts";
import type { ApartAnswer } from "./take-apart.ts";

export interface PagePart extends PicturePart {
  name: string;
  /** Absent for the filament. */
  material?: PartMaterial;
  look?: PartLook;
  /** Not printed (`dontPrint`): bought, or made another way. */
  bought?: boolean;
}

export interface PageJob {
  assembly: Assembly;
  parts: PagePart[];
  filament: { name?: string; densityGCm3: number };
}

export interface PartRow {
  /** What the parts of the row share of their names. */
  name: string;
  ids: string[];
  /** What it is made of, in a word or two. */
  made: string;
  /** One of them, solid. */
  grams: number;
}

/** The parts by kind, in the order they are needed. */
export function partsList(job: PageJob, built: readonly BuildPart[], steps: readonly BuildStep[]): PartRow[] {
  const of = new Map(job.parts.map((part) => [part.id, part])), by = new Map(built.map((part) => [part.id, part]));
  const order = [...new Set([...steps.flatMap((step) => step.moves.flatMap((move) => move.parts)), ...built.map((part) => part.id)])];
  const rows = new Map<string, string[]>();
  for (const id of order) {
    const part = of.get(id), known = by.get(id);
    if (!part || !known) continue;
    // Two of one shape, one printed and one of brass, are two rows.
    const key = JSON.stringify([known.alike, part.material ?? null, part.bought === true]);
    rows.set(key, [...(rows.get(key) ?? []), id]);
  }
  return [...rows.values()].map((ids) => {
    const part = of.get(ids[0]!)!, filament = `Printed${job.filament.name ? `, ${job.filament.name}` : ""}`;
    const material = madeOf(part);
    return {
      name: sharedName(ids.map((id) => by.get(id)!.name)),
      ids,
      made: part.bought ? `Not printed${material ? `, ${material.toLowerCase()}` : ""}` : material ?? filament,
      grams: (by.get(ids[0]!)!.volume / 1000) * densityOf(part, job.filament.densityGCm3),
    };
  });
}

const html = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const weight = (grams: number) => (grams < 0.05 ? "under 0.1 g" : grams >= 99.5 ? `${Math.round(grams)} g` : `${grams.toFixed(grams >= 9.95 ? 0 : 1)} g`);
const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 1000px; padding: 32px 24px; font: 15px/1.45 system-ui, "Segoe UI", sans-serif; color: #1d2126; background: #fff; }
h1 { margin: 0; font-size: 30px; line-height: 1.2; }
h2 { margin: 36px 0 12px; font-size: 19px; break-after: avoid; }
p { margin: 4px 0; }
.quiet { color: #5a636e; font-size: 13px; }
img { display: block; max-width: 100%; height: auto; }
.whole { margin: 12px auto; width: 720px; }
h3 { margin: 18px 0 8px; font-size: 15px; break-after: avoid; }
ul, ol { margin: 0; padding: 0; list-style: none; display: grid; gap: 16px; }
.parts { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px 16px; }
.parts li { break-inside: avoid; font-size: 14px; line-height: 1.3; }
.parts img { width: 132px; }
.steps { grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
.steps li { break-inside: avoid; display: grid; }
.steps div { position: relative; border: 1px solid #dfe3e8; border-radius: 8px; padding: 10px 12px 12px; }
.steps img { margin: 0 auto; }
.steps b { position: absolute; font-size: 20px; }
@media print {
  @page { margin: 12mm; }
  body { max-width: none; padding: 0; font-size: 11pt; }
  .parts { grid-template-columns: repeat(5, 1fr); gap: 3mm; }
  .parts li { font-size: 9.5pt; }
  .parts img { width: 26mm; }
  /* Lines of two: a grid leaves pieces of the next row's borders at the end of a page. */
  .steps { display: block; font-size: 0; }
  .steps li { display: inline-block; width: calc(50% - 2mm); margin: 0 4mm 3.5mm 0; vertical-align: top; font-size: 11pt; }
  .steps li:nth-child(2n) { margin-right: 0; }
  .steps div { padding: 2.5mm; }
  .steps img { width: 74mm; }
  h2 { margin: 5mm 0 3mm; }
}`;

/** Each picture's size on the page, in its own pixels: a step is shown at about two thirds of it, so it prints sharp. */
const STEP: [number, number] = [600, 450], PART: [number, number] = [176, 132], WHOLE: [number, number] = [1080, 780];

async function shown(picture: Picture, alt: string): Promise<string> {
  const png = await encodeRgbaPng(picture.rgba, picture.width, picture.height);
  if (!png) throw new Error("The pictures could not be written: this browser cannot make PNG files here.");
  let binary = "";
  for (let at = 0; at < png.length; at += 0x8000) binary += String.fromCharCode(...png.subarray(at, at + 0x8000));
  return `<img src="data:image/png;base64,${btoa(binary)}" width="${picture.width}" height="${picture.height}" alt="${html(alt)}">`;
}

export interface Page { html: string; steps: BuildStep[]; list: PartRow[] }

/** Makes the page a picture at a time and says how many are done. Null when no part comes off. */
export async function* buildPage(job: PageJob, answer: ApartAnswer, built: readonly BuildPart[]): AsyncGenerator<{ done: number; of: number }, Page | null> {
  const steps = buildSteps(answer, job.assembly, built);
  if (!steps) return null;
  const of = new Map(job.parts.map((part) => [part.id, part])), list = partsList(job, built, steps), names = new Map(built.map((part) => [part.id, part.name]));
  const pictures = 1 + list.length + steps.length;
  let done = 0;
  const title = html(job.assembly.name), printed = list.filter((row) => !of.get(row.ids[0]!)!.bought).reduce((sum, row) => sum + row.ids.length, 0);
  const whole = await shown(drawParts(job.parts, ...WHOLE), `${job.assembly.name}, put together`);
  yield { done: (done += 1), of: pictures };

  const cards = new Map<string, string[]>();
  for (const row of list) {
    // As it lies in the assembly, so it is found in the pictures again.
    const picture = await shown(drawParts([of.get(row.ids[0]!)!], ...PART), "");
    cards.set(row.made, [...(cards.get(row.made) ?? []), `<li>${picture}<b>${row.ids.length} ×</b> ${html(row.name)}<br><span class="quiet">${weight(row.grams)}${row.ids.length > 1 ? " each" : ""}</span></li>`]);
    yield { done: (done += 1), of: pictures };
  }

  const sections: string[] = [];
  let items: string[] = [], heading = "";
  const close = () => { if (items.length) sections.push(`<h2>${html(heading)}</h2>\n<ol class="steps">\n${items.join("\n")}\n</ol>`); items = []; };
  const several = steps.some((step) => step.kind === "side");
  for (const [index, step] of steps.entries()) {
    if (step.kind !== "add") {
      close();
      heading = step.kind === "start" ? (several ? "Put it all together" : "Steps") : `On the side: ${names.get(groupLead(steps, index, built))!}`;
    }
    const from = seenFrom(step);
    const picture = await shown(drawStep(of, step, ...STEP), step.text);
    items.push(`<li><div><b>${index + 1}</b>${picture}<p>${html(step.text)}</p>${from ? `<p class="quiet">Seen ${html(from)}.</p>` : ""}</div></li>`);
    yield { done: (done += 1), of: pictures };
  }
  close();

  const tight = apartFits(job.assembly).fits.length;
  const doubts = [overlapSentence(answer, (id) => names.get(id) ?? id), tightSentence(answer), tight ? apartFitSentence(tight) : null].filter(Boolean).join(" ");
  const total = list.reduce((sum, row) => sum + row.grams * row.ids.length, 0);
  return {
    steps, list,
    html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="generator" content="Lime Slice">
<title>${title}: build steps</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${title}</h1>
<p>${counted(job.parts.length, "part")}${printed < job.parts.length ? `, ${printed} of them printed` : ""}, ${counted(steps.length, "step")}.</p>
<div class="whole">${whole}</div>
<h2>Parts</h2>
${[...cards].map(([made, items]) => `<h3>${html(made)}</h3>\n<ul class="parts">\n${items.join("\n")}\n</ul>`).join("\n")}
<p class="quiet">${weight(total)} in all. Weights are of solid parts: a print with infill weighs less.</p>
${sections.join("\n")}
<p class="quiet">Lime Slice worked this order out from the shapes: every part goes in with one straight push, clear of the parts before it. ${html(doubts)}</p>
</body>
</html>
`,
  };
}

/** The largest part of the group whose steps begin at `index`. */
function groupLead(steps: readonly BuildStep[], index: number, built: readonly BuildPart[]): string {
  const size = new Map(built.map((part) => [part.id, part.volume])), ids = [...steps[index]!.moves[0]!.parts];
  for (const step of steps.slice(index + 1)) {
    if (step.kind !== "add") break;
    ids.push(...step.moves.flatMap((move) => move.parts));
  }
  return ids.reduce((best, id) => ((size.get(id) ?? 0) > (size.get(best) ?? 0) ? id : best));
}
