/** Pose inspection is local view state. Neither the preference nor the report belongs in a project. */
import type { Assembly } from "../assembly.ts";
import { prefs } from "../prefs.ts";
import type { MeshOverride } from "./assemblies.ts";
import { assemblyClashes, measureClashes, type ClashReport } from "./pose-clashes.ts";
import { reviewButton as button, reviewCard } from "./pose-review-card.ts";

const AUTO_CHECK = "lime-slice-pose-auto-check";

export function createCollisionReview(syncPose: () => void, outline: (parts: readonly string[] | null) => void) {
  let auto = prefs.getBool(AUTO_CHECK);
  let requested = false;
  let report: ClashReport | undefined;
  let review: ReturnType<typeof reviewCard> | undefined;
  let trigger: HTMLButtonElement | undefined;

  function close(restoreFocus = false) {
    if (!review) return false;
    review.close(restoreFocus);
    return true;
  }

  function sync(assemblies: Assembly[], overrides: ReadonlyMap<string, MeshOverride>) {
    const next = assemblyClashes(assemblies, overrides, report, auto || requested);
    requested = false;
    if (next !== report) close();
    report = next;
  }

  function open(checked: ClashReport) {
    const actions: HTMLButtonElement[] = [];
    if (checked.rows.some((row) => row.volumeMm3 === undefined && row.unmeasured === undefined)) {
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
          if (report?.rows.length && !review) open(report);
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
      title: `Collisions (${checked.rows.length})`,
      hint: "Select a pair to outline both parts. Overlaps can be intentional.",
      list: "Collision pairs",
      rows: checked.rows.map((row) => ({
        text: row.unmeasured ? `${row.line} (mesh only: ${row.unmeasured})` : row.line,
        parts: [row.a, row.b],
        data: { collisionPair: `${row.a} ${row.b}`, kind: row.kind },
      })),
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
    const count = playing ? undefined : report?.rows.length;
    const summary = document.createElement("span");
    summary.textContent = count === undefined ? "Collisions" : `${count} ${count === 1 ? "collision" : "collisions"}`;
    summary.setAttribute("role", "status");
    if (count) summary.className = "warn-text";
    const action = button(count ? "Review" : "Check");
    action.dataset.poseCollisions = "";
    action.disabled = playing;
    action.dataset.tip = playing ? "Stop the animation to check the assembled pose." : count
      ? "Review overlapping parts at the assembled pose." : "Check parts at their assembled poses.";
    if (count) action.setAttribute("aria-expanded", String(!!review));
    action.onclick = () => {
      if (close(true)) return;
      if (report?.rows.length) open(report);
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

  return { close, sync, controls };
}
