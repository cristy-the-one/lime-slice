/**
 * From contact (docs/plan-assist.md A5, D11): what Minimum and Maximum become after two `firstContact` answers.
 * The joint's angle or travel is copied through. Nothing here calls the solve or touches the DOM; Pose runs the
 * searches on the contact worker and writes the plan with the same `replaceMember` a typed limit uses.
 */
import { drives, jointAt, type Joint } from "./assembly.ts";
import type { ContactAnswer } from "./contact.ts";

export const FROM_CONTACT_POSE = "From contact is in Pose.";
export const FROM_CONTACT_JOINT = "From contact is a hinge or a slide.";
export const FROM_CONTACT_NO_LIMIT = "This slide has no limit that way.";

export type DrivenJoint = Extract<Joint, { kind: "hinge" | "slide" }>;

/** Why the button cannot run. Null when at least one direction can be searched. */
export function fromContactBlock(joint: Joint | undefined): string | null {
  if (!joint || !drives(joint)) return FROM_CONTACT_JOINT;
  if (joint.kind === "slide" && joint.min === undefined && joint.max === undefined) return FROM_CONTACT_NO_LIMIT;
  return null;
}

/** A slide with no limit that way is not searched. A hinge always has the default turn. */
export function slideSideBlock(joint: DrivenJoint, dir: 1 | -1): string | null {
  if (joint.kind !== "slide") return null;
  return (dir > 0 ? joint.max : joint.min) === undefined ? FROM_CONTACT_NO_LIMIT : null;
}

export type FromContactSide =
  | { kind: "skip" }
  | { kind: "answer"; answer: ContactAnswer | { reason: string } };

export interface FromContactPlan {
  /** False leaves every field as it was: a refusal, or an offer that changes nothing. */
  write: boolean;
  joint: DrivenJoint;
  text: string;
}

function atText(value: number, slide: boolean): string {
  return `${Math.round(value * 100) / 100}${slide ? " mm" : "°"}`;
}

/** The range `firstContact` already reports, when that direction finds nothing. */
function missSentence(answer: ContactAnswer, name: string): string {
  const slide = answer.kind === "slide";
  const limit = answer.searched.limit ? ", where a joint limit stops it" : "";
  return `Nothing met ${slide ? "sliding" : "turning"} ${name} from ${atText(answer.searched.from, slide)} to ${atText(answer.searched.to, slide)}${limit}.`;
}

/**
 * Minimum is dir −1, Maximum is dir 1. A contact offers that value. Nothing in the range leaves the field Free.
 * A skipped side (a slide with no limit that way) stays as it was. Any refusal leaves both fields.
 */
export function limitsFromSides(joint: DrivenJoint, min: FromContactSide, max: FromContactSide, name: string): FromContactPlan {
  const next = structuredClone(joint);
  const lines: string[] = [];
  let refused = false;
  const apply = (which: "Minimum" | "Maximum", side: FromContactSide, key: "min" | "max") => {
    if (side.kind === "skip") {
      lines.push(`${which}: ${FROM_CONTACT_NO_LIMIT}`);
      return;
    }
    const answer = side.answer;
    if ("reason" in answer) {
      refused = true;
      lines.push(answer.reason);
      return;
    }
    if (!answer.contact) {
      delete next[key];
      lines.push(`${which}: ${missSentence(answer, name)}`);
      return;
    }
    next[key] = answer.value;
    lines.push(`${which} ${atText(answer.value, next.kind === "slide")}.`);
  };
  apply("Minimum", min, "min");
  apply("Maximum", max, "max");
  const text = lines.join(" ");
  if (refused || (next.min === joint.min && next.max === joint.max && jointAt(next) === jointAt(joint))) return { write: false, joint: structuredClone(joint), text };
  return { write: true, joint: next, text };
}
