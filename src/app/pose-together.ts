/**
 * "Can it go together?" in Pose (docs/plan-build-wins.md, W2): the assembly taken apart one straight pull at a time, off the
 * UI thread, and what is locked listed on a card. View state only: nothing moves and nothing is saved.
 */
import type { Assembly } from "../assembly.ts";
import { apartFits } from "../fits.ts";
import { APART_LIMITS, apartFitSentence, apartRows, apartSentence, lockedParts, overlapSentence, tightSentence } from "../take-apart-words.ts";
import type { ApartJob, ApartReply } from "../take-apart-worker.ts";
import type { MeshOverride } from "./assemblies.ts";
import { checkedParts } from "./pose-clashes.ts";
import { checkRow, reviewButton, reviewCard, type Found } from "./pose-review-card.ts";

type Checked = ReturnType<typeof checkedParts>;
/** What the worker says of one assembly: the answer, and what the build steps need of its parts. */
type Said = Pick<Extract<ApartReply, { answer: unknown }>, "answer" | "built" | "sizeMm">;
export interface Together extends Said { id: string; name: string; count: number }

const TITLE = "Can it go together?";
/** "9/17" from "9 of 17 parts out…". */
const howFar = (text: string) => /(\d+) of (\d+)/.exec(text)?.slice(1).join("/");

export function createTogetherCheck(redraw: () => void, outline: (parts: readonly string[] | null) => void) {
  let checked: Checked | null = null;
  /** The pairs meant to be tight, and those glued, the answer was given with, an assembly each. */
  let fits: ReturnType<typeof apartFits>[] = [];
  const fitsNow = (assemblies: readonly Assembly[]) => assemblies.map((assembly) => apartFits(assembly));
  /** The check under way: what it says, and how to stop it. */
  let running: { text: string; stop(): void; done: Promise<void> } | null = null;
  let found: Together[] | null = null;
  let failed: string | null = null;
  let names = new Map<string, string>();
  let card: ReturnType<typeof reviewCard> | undefined;
  let trigger: HTMLButtonElement | undefined;
  let row: HTMLElement | undefined;

  function close(restoreFocus = false): boolean {
    if (!card) return false;
    card.close(restoreFocus);
    return true;
  }

  function drop(): void {
    close();
    running?.stop();
    running = null;
    checked = found = failed = null;
  }

  /** The parts moved, changed or were renamed, or a pair was marked: an answer about how they stood says nothing any more. */
  function sync(assemblies: readonly Assembly[], overrides: ReadonlyMap<string, MeshOverride>): void {
    if (checked && (checkedParts(assemblies, overrides).signature !== checked.signature || JSON.stringify(fitsNow(assemblies)) !== JSON.stringify(fits))) drop();
  }

  function say(text: string): void {
    if (running) running.text = text;
    if (row) row.querySelector("[role=status]")!.textContent = text;
    const word = row?.querySelector(".pose-check-found b"), out = howFar(text);
    if (word && out) word.textContent = out;
  }

  /** One assembly's answer from the worker, or null when it was stopped. */
  function ask(job: ApartJob, progress: (text: string) => void): { answer: Promise<Said | null>; stop(): void } {
    const worker = new Worker(new URL("../take-apart-worker.ts", import.meta.url), { type: "module" });
    let stop = () => {};
    const answer = new Promise<Said | null>((resolve, reject) => {
      const end = () => { worker.terminate(); };
      stop = () => { end(); resolve(null); };
      worker.onmessage = (event: MessageEvent<ApartReply>) => {
        if (!("answer" in event.data)) { progress(`${event.data.out} of ${event.data.of} parts out…`); return; }
        end();
        document.getElementById("posePanel")?.setAttribute("data-together-ms", String(Math.round(event.data.ms)));
        resolve(event.data);
      };
      worker.onerror = () => { end(); reject(new Error("The check stopped. Press Check again.")); };
      worker.postMessage(job, job.parts.map((part) => part.positions.buffer as ArrayBuffer));
    });
    return { answer, stop: () => stop() };
  }

  /** `quiet`: asked for the build steps, so what is locked does not open its card and the focus stays where it is. */
  async function run(assemblies: readonly Assembly[], overrides: ReadonlyMap<string, MeshOverride>, quiet = false): Promise<void> {
    drop();
    const mine = checked = checkedParts(assemblies, overrides);
    fits = fitsNow(assemblies);
    names = new Map(mine.groups.flat().map(({ obj }) => [obj.id, obj.name]));
    const out: Together[] = [];
    let stop = () => {}, end = () => {};
    running = { text: "Checking…", stop: () => { stop(); end(); }, done: new Promise((resolve) => { end = resolve; }) };
    redraw();
    try {
      for (const [at, group] of mine.groups.entries()) {
        if (group.length < 2) continue;
        // A copy: the worker takes the meshes it is sent.
        const job: ApartJob = { parts: group.map(({ obj, positions, pose }) => ({ id: obj.id, name: obj.name, positions: positions.slice(), pose })), ...fits[at]! };
        const asked = ask(job, say);
        stop = asked.stop;
        const said = await asked.answer;
        if (!said || checked !== mine) return;
        out.push({ id: assemblies[at]!.id, name: assemblies[at]!.name, count: group.length, answer: said.answer, built: said.built, sizeMm: said.sizeMm });
      }
      found = out;
    } catch (error) {
      if (checked !== mine) return;
      failed = error instanceof Error ? error.message : String(error);
    }
    running = null;
    end();
    redraw();
    if (quiet) return;
    if (found?.some((row) => row.answer.locked.length)) open(found);
    else trigger?.focus({ preventScroll: true });
  }

  /** The answer for one assembly as it stands: the one that is there, or a check of its own. Null when it was stopped or failed. */
  async function answerFor(id: string, assemblies: readonly Assembly[], overrides: ReadonlyMap<string, MeshOverride>): Promise<Together | null> {
    sync(assemblies, overrides);
    if (running) await running.done;
    else if (!found) await run(assemblies, overrides, true);
    return found?.find((row) => row.id === id) ?? null;
  }
  const known = (id: string): Together | undefined => found?.find((row) => row.id === id);

  /** What the answer cannot vouch for, said beside it. */
  const doubt = (rows: readonly Together[]) => {
    const said = rows.map((row) => tightSentence(row.answer)).filter((text) => text !== null);
    if (said.length) said.push("See Collisions.");
    const tight = fits.reduce((sum, row) => sum + row.fits.length, 0);
    if (tight) said.push(apartFitSentence(tight));
    return [...rows.map((row) => overlapSentence(row.answer, (id) => names.get(id) ?? id)).filter((text) => text !== null), ...said].join(" ");
  };
  const sentence = (rows: readonly Together[]) => rows.map((row) => `${rows.length > 1 ? `${row.name}: ` : ""}${apartSentence(row.answer, row.count)}`).join(" ");

  function open(rows: readonly Together[]): void {
    const nameOf = (id: string) => names.get(id) ?? id;
    card = reviewCard({
      label: TITLE,
      title: sentence(rows),
      hint: [APART_LIMITS, doubt(rows), "Select a row to outline its parts."].filter(Boolean).join(" "),
      list: "Locked parts",
      rows: rows.flatMap((row) => apartRows(row.answer, nameOf)).map((row) => ({ ...row, data: { lockedParts: row.parts.join(" ") } })),
      outline,
      closed(restoreFocus) {
        card = undefined;
        trigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) trigger?.focus({ preventScroll: true });
      },
    });
    trigger?.setAttribute("aria-expanded", "true");
  }

  function controls(panel: HTMLElement, playing: boolean, assemblies: readonly Assembly[], overrides: () => ReadonlyMap<string, MeshOverride>): void {
    const held = found?.reduce((sum, row) => sum + lockedParts(row.answer), 0) ?? 0;
    const locked = held > 0;
    const unsure = found && !locked ? doubt(found) : "";
    const says = running?.text ?? failed ?? (found ? [sentence(found), unsure].filter(Boolean).join(" ") : TITLE);
    const verdict: Found | null = running ? { mark: "busy", word: howFar(running.text) ?? "…" }
      : failed ? { mark: "bad", word: "stopped" }
      : !found ? null
      : locked ? { mark: "warn", word: `${held} locked` }
      : unsure ? { mark: "warn", word: "likely" } : { mark: "ok", word: "yes" };
    trigger = reviewButton(running ? "Stop" : locked ? "Review" : "Check");
    trigger.dataset.poseTogether = "";
    trigger.disabled = playing;
    trigger.dataset.tip = playing ? "Stop the animation to check the assembled pose."
      : running ? "Stop the check."
      : locked ? "See which parts hold each other."
      : "Take the assembly apart one straight pull at a time, to see that every part can be fitted. Nothing moves.";
    if (locked) trigger.setAttribute("aria-expanded", String(!!card));
    trigger.onclick = () => {
      if (running) {
        drop();
        redraw();
        trigger?.focus({ preventScroll: true });
      } else if (locked && found) {
        if (!close(true)) open(found);
      } else void run(assemblies, overrides());
    };
    row = checkRow(panel, TITLE, says, verdict, "pose-together", trigger);
  }

  return { close, drop, sync, controls, answerFor, known };
}
