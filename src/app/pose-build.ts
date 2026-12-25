/**
 * Build steps in Pose (docs/plan-build-wins.md, W5): the order "Can it go together?" found, played one part after another
 * with what each step says. View state only: nothing moves and nothing is saved.
 */
import type { Assembly } from "../assembly.ts";
import { buildSteps, stepAt, type BuildShow, type BuildStep } from "../build-steps.ts";
import { NO_STEPS } from "../take-apart-words.ts";
import { html, setHtml } from "../ui/html.ts";
import type { MeshOverride } from "./assemblies.ts";
import type { createTogetherCheck } from "./pose-together.ts";
import { reviewButton } from "./pose-review-card.ts";

export interface Build { steps: BuildStep[]; show: BuildShow }

export function createBuildSteps(hooks: {
  together: ReturnType<typeof createTogetherCheck>;
  redraw(): void;
  /** Plays the steps of `assembly`. Says why it cannot, or null. */
  play(assembly: Assembly, steps: BuildStep[], sizeMm: number): Promise<string | null>;
  stop(): void;
}) {
  let failed: string | null = null;
  let trigger: HTMLButtonElement | undefined;
  /** The assembly whose order is being worked out. */
  let asked: string | null = null;

  async function show(assembly: Assembly, assemblies: readonly Assembly[], overrides: ReadonlyMap<string, MeshOverride>): Promise<void> {
    failed = null;
    asked = assembly.id;
    const answer = hooks.together.answerFor(assembly.id, assemblies, overrides);
    hooks.redraw();
    const row = await answer;
    asked = null;
    // Without an answer it was stopped, or the parts moved meanwhile, or it failed: the check's own line says which.
    if (row) {
      const steps = buildSteps(row.answer, assembly, row.built);
      failed = steps ? await hooks.play(assembly, steps, row.sizeMm) : NO_STEPS;
    }
    hooks.redraw();
  }

  /** `playing`: what the view plays now, these steps or an animation. `on`: the assembly the row is about. */
  function controls(panel: HTMLElement, playing: "steps" | "animation" | null, on: Assembly, assemblies: readonly Assembly[], overrides: () => ReadonlyMap<string, MeshOverride>): HTMLElement {
    const group = document.createElement("div");
    group.className = "pose-collisions pose-build";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Build steps");
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    const known = hooks.together.known(on.id);
    const none = known && !known.answer.steps.length;
    status.textContent = asked ? "Working out the order…" : failed ?? (assemblies.length > 1 ? `Build steps of ${on.name}` : "Build steps");
    if (failed) status.className = "warn-text";
    trigger = reviewButton(playing === "steps" ? "Stop" : "Show");
    trigger.dataset.poseBuild = "";
    const why = playing === "animation" ? "Stop the animation to see the build steps." : none ? NO_STEPS : asked ? "The check above is working out the order." : null;
    trigger.disabled = why !== null;
    trigger.dataset.tip = why ?? (playing === "steps" ? "Stop and show the assembly as it stands." : "Put the assembly together one part at a time, in an order where every part goes in with one straight push. Nothing moves in the project.");
    trigger.onclick = () => {
      if (playing === "steps") hooks.stop();
      else void show(on, assemblies, overrides());
    };
    group.append(status, trigger);
    panel.append(group);
    return group;
  }

  /** The assembly changed: what was said about it is over. */
  const forget = () => { failed = null; };
  return { controls, forget };
}

/** The line over the transport that says what a step does, with a way to the step before and after. */
export function stepCaption(build: Build, playStep: (index: number) => void): { bar: HTMLElement; update(frame: number): void } {
  const bar = document.createElement("div");
  bar.className = "pose-step";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Build steps");
  const arrow = (label: string, path: string) => {
    const node = document.createElement("button");
    node.type = "button";
    node.setAttribute("aria-label", label);
    node.dataset.tip = label;
    setHtml(node, html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`);
    return node;
  };
  const back = arrow("Previous step", "m10 3-5 5 5 5"), next = arrow("Next step", "m6 3 5 5-5 5");
  const text = document.createElement("p"), count = document.createElement("strong"), says = document.createElement("span");
  text.setAttribute("aria-live", "polite");
  text.append(count, " ", says);
  bar.append(back, text, next);
  let at = -1;
  back.onclick = () => playStep(at - 1);
  next.onclick = () => playStep(at + 1);
  return {
    bar,
    update(frame) {
      const now = stepAt(build.show, frame);
      if (now === at) return;
      at = now;
      count.textContent = `${at + 1} of ${build.steps.length}`;
      says.textContent = build.steps[at]!.text;
      back.disabled = at === 0;
      next.disabled = at === build.steps.length - 1;
    },
  };
}
