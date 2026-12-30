/** The materials a person designed and kept, for every project (docs/plan-materials.md, M5). A part holds its own copy. */
import { readMade, type MadeMaterial } from "../looks.ts";
import { prefs } from "../prefs.ts";

const KEY = "lime-slice-materials";
let held: MadeMaterial[] | null = null;

export function myMaterials(): readonly MadeMaterial[] {
  const stored: unknown = held ? null : prefs.getJson(KEY);
  return (held ??= (Array.isArray(stored) ? stored : []).flatMap((one) => readMade(one) ?? []));
}

const keep = (next: MadeMaterial[]): void => {
  held = next;
  prefs.setJson(KEY, next);
};

/** Keeps one under its name, in the place of an older one by that name. */
export const keepMaterial = (material: MadeMaterial): void => keep([...myMaterials().filter((one) => one.name !== material.name), material]);

export const forgetMaterial = (name: string): void => keep(myMaterials().filter((one) => one.name !== name));
