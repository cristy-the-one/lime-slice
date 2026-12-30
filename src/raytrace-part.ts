/** Material and emission shared by Raytrace Studio and MCP stills and films. */
import { partColourOf } from "./part-colour.ts";
import { forShow, type PartMaterial } from "./part-material.ts";

interface Part {
  material?: PartMaterial;
  color?: string;
  glass?: boolean;
  glow?: number;
}

/** A show-only helper stays hidden even when made of glass or given a Studio override. */
export function visibleInRender(obj: Part): boolean {
  return !forShow(obj) || (obj.glow ?? 0) > 0;
}

/** Whether something of `parts` gives light in a raytraced view. */
export const anyLamp = (parts: readonly Part[]): boolean => parts.some((part) => (part.glow ?? 0) > 0);

export function raytraceAppearance(obj: Part, index: number, materialOverride = "auto", animation?: string, call?: string): { material: string; color: string; glow?: number } {
  const preset = obj.glass ? "glass" : typeof obj.material === "string" ? obj.material : "filament";
  const material = forShow(obj) && obj.glow ? "nothing" : materialOverride !== "auto" ? materialOverride : preset;
  const { colour, from } = partColourOf({ call, animation, part: obj.color, index });
  // An unpainted metal keeps the preset's base colour. A lamp always emits its part colour.
  const painted = materialOverride === "auto" && (from !== "palette" || material === "filament");
  return { material, color: obj.glow || painted ? colour : "", glow: obj.glow };
}
