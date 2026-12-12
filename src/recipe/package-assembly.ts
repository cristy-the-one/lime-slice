import type { Assembly } from "../assembly.ts";
import type { RunOutcome } from "./host.ts";

const families = new Map([
  ["chip_rc", "Chip"], ["qfn_dfn", "QFN/DFN"], ["soic_tsop", "SOIC/TSOP"],
  ["sot23", "SOT-23"], ["qfp", "QFP"], ["diode_smd", "SMD diode"],
]);

/**
 * The family returns its package at done, after the leads were attached to Body.
 * Keep that part's name and give only its new assembly a useful STEP tree root.
 * The window builds off-plate, so it also supplies the names already on the plate.
 */
export function namePackageAssembly(
  assemblies: Assembly[], done: NonNullable<RunOutcome["done"]>, source: string,
  footprint?: string, existing: readonly string[] = [],
): Assembly[] {
  const { family, size } = done.metrics;
  const kind = typeof family === "string" ? families.get(family) : undefined;
  if (!kind || typeof size !== "string" || !/^\s*\/\/!\s*kicad:\s*smd\s*$/im.test(source)) return assemblies;
  const own = assemblies.find(row => row.members.some(m => m.parent === null && m.object === done.object));
  if (!own) return assemblies;
  const label = footprint?.trim() || (size === "custom" ? kind : size.toUpperCase());
  const base = `${label} assembly`;
  const used = new Set([...existing, ...assemblies.filter(row => row !== own).map(row => row.name)].map(name => name.toLowerCase()));
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  return assemblies.map(row => row === own ? { ...row, name } : row);
}
