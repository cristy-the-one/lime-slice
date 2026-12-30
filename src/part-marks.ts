// What a part says about itself, beyond its mesh and where it lies. The app's plate, the server's plate, the project
// file and both undo steps keep the same marks, so a new one is written here and every way a part travels carries it.

import { copyLimits, type ChainLink, type JointLimits } from "./chain.ts";
import type { PartLook } from "./looks.ts";
import type { PartMaterial } from "./part-material.ts";
import type { Vec3 } from "./pivot.ts";
import type { Mat3 } from "./mesh-place.ts";
import { cloneStudy } from "./sim/study-data.ts";
import type { ObjectStudy } from "./sim/study.ts";

/** Every mark is left out when it says nothing, which is how an older project file reads. An older app drops one it does not know. */
export interface PartMarks {
  /** Stress study. Absent until Stress writes one. A slice never reads it. */
  sim?: ObjectStudy;
  /** Pivot in the source frame. Absent means the bounds centre, the point rotate and scale already use. */
  pivot?: Vec3;
  /** Parent link through pivots. Absent when the part is free. */
  chain?: ChainLink;
  /** Inverse-kinematics limits, degrees. Absent when the joint is free. */
  jointLimits?: JointLimits;
  /**
   * --- Organic surfaces S4: the mesh is an open sheet, not a solid (the kernel's verdict when Model put it here; see
   * src/model-sheet.ts). Slice and Export stop on it. Duplicate and Split shells carry it; Close holes clears it only
   * when no edge is left open. A project with one is version 5.
   */
  sheet?: true;
  /** A part of glass: Pose, renders and animation frames draw it see-through. Drawing only, the slice never reads it. */
  glass?: true;
  /** Light emitted in raytraced views, in the part's colour, from zero (off, left out) to 100. */
  glow?: number;
  /**
   * The part's display colour, `#rrggbb` sRGB (docs/plan-kicad-parts.md D1, D2): Pose, renders, animation frames and every
   * export draw or write it, unless a call or a kept animation colours the part itself (D3). Drawing only, the slice
   * never reads it. Absent takes the palette (`src/part-colour.ts`).
   */
  color?: string;
  /**
   * "Don't print": the part stays in the project, in Model and in Pose, and is left out of the slice, the print-layout
   * files, the bed checks and Arrange. Absent prints. Read it through `printedObjects`, never by itself.
   */
  dontPrint?: true;
  /**
   * What the part is made of, for its weight (docs/plan-build-wins.md, W3): mass, balance and a run in time. The slice
   * never reads it. Absent is the selected filament. Read it through `densityOf` (`src/part-material.ts`).
   */
  material?: PartMaterial;
  /**
   * What the part looks like (docs/plan-materials.md), when its material's name does not say it: a built-in's name, or
   * one from the material designer, whole. Drawing only. Read it through `lookOf` (`src/looks.ts`).
   */
  look?: PartLook;
}

/** The marks of `from`, copied: what is written into one never reaches the other. */
export function copyMarks(from: Readonly<PartMarks>): PartMarks {
  return {
    ...(from.sim ? { sim: cloneStudy(from.sim) } : {}),
    ...(from.pivot ? { pivot: [...from.pivot] as Vec3 } : {}),
    ...(from.chain ? { chain: { parent: from.chain.parent, offset: [...from.chain.offset] as Vec3, turn: [...from.chain.turn] as Mat3 } } : {}),
    ...(from.jointLimits ? { jointLimits: copyLimits(from.jointLimits) } : {}),
    ...(from.sheet ? { sheet: true } : {}),
    ...(from.glass ? { glass: true } : {}),
    ...(from.glow ? { glow: from.glow } : {}),
    ...(from.color ? { color: from.color } : {}),
    ...(from.dontPrint ? { dontPrint: true } : {}),
    ...(from.material !== undefined ? { material: from.material } : {}),
    ...(from.look !== undefined ? { look: from.look } : {}),
  };
}

/** What a piece cut from `parent` keeps: it looks and weighs the same, and prints or not as the whole did. */
export function pieceMarks(parent: Readonly<PartMarks>): Pick<PartMarks, "dontPrint" | "material" | "glow" | "color"> {
  return {
    ...(parent.dontPrint ? { dontPrint: true } : {}),
    ...(parent.material !== undefined ? { material: parent.material } : {}),
    ...(parent.glow ? { glow: parent.glow } : {}),
    // A piece of a coloured part is the same colour (docs/plan-kicad-parts.md, section 3).
    ...(parent.color ? { color: parent.color } : {}),
  };
}

const MARKS = ["sim", "pivot", "chain", "jointLimits", "sheet", "glass", "glow", "color", "dontPrint", "material"] as const satisfies readonly (keyof PartMarks)[];

/** `part` with the marks of `from` in place of its own. */
export function putMarks(part: PartMarks, from: Readonly<PartMarks>): void {
  for (const mark of MARKS) delete part[mark];
  Object.assign(part, copyMarks(from));
}
