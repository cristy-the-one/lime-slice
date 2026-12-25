/** Pose inspection is local view state. Neither the preference nor the report belongs in a project. */
import { FIT_KINDS, type Assembly, type Fit, type FitKind } from "../assembly.ts";
import { FIT_LABEL, FIT_TITLES } from "../fits.ts";
import { prefs } from "../prefs.ts";
import type { MeshOverride } from "./assemblies.ts";
import { assemblyClashes, measureClashes, type Clash, type ClashReport } from "./pose-clashes.ts";
import { reviewButton as button, reviewCard } from "./pose-review-card.ts";
import { state } from "./state.ts";

const AUTO_CHECK = "lime-slice-pose-auto-check";

const pairOf = (a: string, b: string) => [a, b].sort().join(" ");
const nameOf = (id: string) => state.plate.objects.find((obj) => obj.id === id)?.name ?? id;

/**
 * How two parts hold each other (docs/plan-build-wins.md, W4), or that nobody has said so: a fit is given, changed and
 * taken off in the same place.
 */
function fitPick(a: string, b: string, kind: FitKind | null, pick: (kind: FitKind | null) => void): HTMLSelectElement {
  const select = document.createElement("select");
  select.dataset.poseFit = `${a} ${b}`;
  select.setAttribute("aria-label", `${FIT_LABEL}: ${nameOf(a)} and ${nameOf(b)}`);
  select.dataset.tip = kind ? "How the two hold each other. Not tight: the checks look at the pair again." : "Say it once: the checks then leave this pair out, here, in animations and in Can it go together?";
  for (const [value, text] of [...(kind ? [] : [["", FIT_LABEL]]), ...FIT_KINDS.map((one) => [one, FIT_TITLES[one]]), ...(kind ? [["none", "Not tight"]] : [])] as [string, string][]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    select.append(option);
  }
  select.value = kind ?? "";
  select.onchange = () => {
    if (select.value) pick(select.value === "none" ? null : select.value as FitKind);
  };
  return select;
}

export function createCollisionReview(syncPose: () => void, outline: (parts: readonly string[] | null) => void, setFit: (a: string, b: string, kind: FitKind | null) => void) {
  let auto = prefs.getBool(AUTO_CHECK);
  let requested = false;
  let report: ClashReport | undefined;
  let review: ReturnType<typeof reviewCard> | undefined;
  let trigger: HTMLButtonElement | undefined;
  /** The pairs meant to be tight, in the assemblies as they are now. */
  let fits: Fit[] = [];

  /** The crossings nobody has said are meant. */
  const unsaid = (checked: ClashReport): Clash[] => {
    const said = new Set(fits.map((fit) => pairOf(fit.a, fit.b)));
    return checked.rows.filter((row) => !said.has(pairOf(row.a, row.b)));
  };

  function close(restoreFocus = false) {
    if (!review) return false;
    review.close(restoreFocus);
    return true;
  }

  function sync(assemblies: Assembly[], overrides: ReadonlyMap<string, MeshOverride>) {
    const next = assemblyClashes(assemblies, overrides, report, auto || requested);
    requested = false;
    const was = JSON.stringify(fits);
    fits = assemblies.flatMap((assembly) => assembly.fits ?? []);
    const open = !!review;
    if (next !== report || JSON.stringify(fits) !== was) close();
    // A fit given, changed or undone while the card is open: the card goes on with what is left.
    if (open && !review && next && next === report) show(next);
    report = next;
  }

  /** The card, with a pair's own control in focus when there is one: the next pair is one key away. */
  function show(checked: ClashReport) {
    if (!unsaid(checked).length && !fits.length) return;
    open(checked);
    review?.card.querySelector<HTMLElement>("[data-pose-fit]")?.focus({ preventScroll: true });
  }

  function open(checked: ClashReport) {
    const actions: HTMLButtonElement[] = [];
    const crossing = unsaid(checked);
    if (crossing.some((row) => row.volumeMm3 === undefined && row.unmeasured === undefined)) {
      const measure = button("Measure");
      measure.dataset.tip = "Measure the shared volume of each pair. Close this review to stop.";
      measure.onclick = async () => {
        measure.disabled = true;
        measure.textContent = "Measuring…";
        try {
          const stillOpen = () => review === opened && !opened.card.closest("[hidden]");
          await measureClashes(checked, stillOpen);
          if (report !== checked || !stillOpen()) return;
          syncPose();
          if (report && unsaid(report).length && !review) open(report);
          else trigger?.focus({ preventScroll: true });
        } catch (error) {
          measure.disabled = false;
          measure.textContent = "Measure";
          opened.hint.textContent = error instanceof Error ? error.message : String(error);
        }
      };
      actions.push(measure);
    }
    const opened = reviewCard({
      label: "Collision review",
      title: crossing.length ? `Collisions (${crossing.length})` : "No collisions",
      hint: `Select a pair to outline both parts.${crossing.length ? " Say which overlaps are meant, and the checks leave them out." : ""}`,
      list: "Collision pairs",
      rows: crossing.map((row) => ({
        text: row.unmeasured ? `${row.line} (mesh only: ${row.unmeasured})` : row.line,
        parts: [row.a, row.b],
        data: { collisionPair: `${row.a} ${row.b}`, kind: row.kind },
        aside: fitPick(row.a, row.b, null, (kind) => setFit(row.a, row.b, kind)),
      })),
      more: {
        title: FIT_LABEL,
        rows: fits.map((fit) => ({
          text: `${nameOf(fit.a)} and ${nameOf(fit.b)}`,
          parts: [fit.a, fit.b],
          data: { fitPair: `${fit.a} ${fit.b}` },
          aside: fitPick(fit.a, fit.b, fit.kind, (kind) => setFit(fit.a, fit.b, kind)),
        })),
      },
      actions,
      outline,
      closed(restoreFocus) {
        review = undefined;
        trigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) trigger?.focus({ preventScroll: true });
      },
    });
    review = opened;
    trigger?.setAttribute("aria-expanded", "true");
  }

  function controls(panel: HTMLElement, playing: boolean) {
    const group = document.createElement("div");
    group.className = "pose-collisions";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Collisions");
    const count = playing || !report ? undefined : unsaid(report).length;
    const listed = count !== undefined && count + fits.length > 0;
    const summary = document.createElement("span");
    summary.textContent = count === undefined ? "Collisions" : `${count} ${count === 1 ? "collision" : "collisions"}${fits.length ? `, ${fits.length} meant to be tight` : ""}`;
    summary.setAttribute("role", "status");
    if (count) summary.className = "warn-text";
    const action = button(listed ? "Review" : "Check");
    action.dataset.poseCollisions = "";
    action.disabled = playing;
    action.dataset.tip = playing ? "Stop the animation to check the assembled pose." : count
      ? "Review overlapping parts at the assembled pose." : listed ? "See which pairs are meant to be tight." : "Check parts at their assembled poses.";
    if (listed) action.setAttribute("aria-expanded", String(!!review));
    action.onclick = () => {
      if (close(true)) return;
      if (report && listed) open(report);
      else {
        requested = true;
        syncPose();
        trigger?.focus({ preventScroll: true });
      }
    };
    trigger = action;
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = auto;
    input.disabled = playing;
    label.dataset.tip = "Check for collisions automatically after changes in Pose.";
    input.onchange = () => {
      auto = input.checked;
      prefs.setBool(AUTO_CHECK, auto);
      syncPose();
      panel.querySelector<HTMLInputElement>(".pose-collisions input")?.focus({ preventScroll: true });
    };
    label.append(input, "Auto");
    group.append(summary, action, label);
    panel.append(group);
  }

  /** Why no pair can be marked now; null when one can. */
  const fitReason = (): string | null => {
    if (!report) return "Check the collisions first: a pair is picked from their list.";
    return unsaid(report).length || fits.length ? null : "No parts cross, so there is no pair to mark.";
  };
  /** The command: the card, at the pair picked in it or at the first one. */
  const pickFit = () => {
    if (!report || fitReason()) return;
    if (!review) open(report);
    const picked = review?.card.querySelector(".btn[aria-pressed='true']")?.parentElement ?? review?.card;
    picked?.querySelector<HTMLElement>("[data-pose-fit]")?.focus({ preventScroll: true });
  };

  return { close, sync, controls, fitReason, pickFit };
}
