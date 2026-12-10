/**
 * Datasheet provenance on parameters (docs/plan-kicad-parts.md D12, recipe API 1.26). A number can say where it came
 * from (`source`), its tolerance below and above it (`tolerance`), or that it was guessed (`estimated`), never both a
 * source and estimated. Recipe params declare them with `.source`, `.tolerance` and `.estimated`; project variables
 * (`model_params`) take the same three fields. Nothing is written to an exported file: the facts live where the person
 * and the agent read them, the Plugins and Parameters panels and the replies.
 */

/** A value's provenance. */
export interface Provenance {
  source?: string;
  /** Below and above the value, in its unit: [-0.6, 0] is up to 0.6 under and none over. */
  tolerance?: [number, number];
  estimated?: true;
}

/** One number param of a run, as `recipe_run` lists it. */
export interface ParamRow extends Provenance {
  name: string;
  value?: number;
  unit?: string;
}

export const SOURCE_MAX = 120;

/** Why a provenance cannot stand: a source and estimated at once. */
export const SOURCED_AND_ESTIMATED = (name: string) => `${name} has a source and is marked estimated; a value is one or the other. Drop source or estimated.`;

/** The provenance fields of a declaration or a typed object, or null when it carries none. Unreadable fields are left out. */
export function provenanceOf(row: Record<string, unknown> | null | undefined): Provenance | null {
  if (!row) return null;
  const out: Provenance = {};
  if (typeof row.source === "string" && row.source.trim()) out.source = row.source.trim().slice(0, SOURCE_MAX);
  const tol = row.tolerance;
  if (Array.isArray(tol) && tol.length === 2 && tol.every((v) => typeof v === "number" && Number.isFinite(v)) && (tol[0] as number) <= (tol[1] as number)) out.tolerance = [tol[0] as number, tol[1] as number];
  if (row.estimated === true) out.estimated = true;
  return Object.keys(out).length ? out : null;
}

/**
 * A typed provenance (`model_params {about: {name: {source, tolerance, estimated}}}`), checked: a source and estimated
 * together, a tolerance that is not [below, above] with below no greater than above, or another field is refused.
 */
export function readProvenance(name: string, raw: unknown): Provenance | { reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { reason: `about.${name} is {source, tolerance, estimated}.` };
  const row = raw as Record<string, unknown>;
  const extra = Object.keys(row).find((key) => key !== "source" && key !== "tolerance" && key !== "estimated");
  if (extra) return { reason: `about.${name}.${extra} is not a field: give source, tolerance or estimated.` };
  if (row.source !== undefined && (typeof row.source !== "string" || !row.source.trim() || row.source.length > SOURCE_MAX)) return { reason: `about.${name}.source is text, 1 to ${SOURCE_MAX} characters, such as "catalogue p2".` };
  if (row.tolerance !== undefined) {
    const tol = row.tolerance;
    if (!Array.isArray(tol) || tol.length !== 2 || !tol.every((v) => typeof v === "number" && Number.isFinite(v)) || (tol[0] as number) > (tol[1] as number)) return { reason: `about.${name}.tolerance is [below, above] the value, the first no greater than the second, such as [-0.1, 0.1].` };
  }
  if (row.estimated !== undefined && typeof row.estimated !== "boolean") return { reason: `about.${name}.estimated is true or false.` };
  if (row.estimated === true && row.source !== undefined) return { reason: SOURCED_AND_ESTIMATED(name) };
  return provenanceOf(row) ?? {};
}

/** The rows `recipe_run` lists: every number param the run read, in order, with its value, unit and provenance. */
export function paramRows(read: readonly Record<string, unknown>[] | undefined): ParamRow[] {
  return (read ?? []).filter((row) => row.kind === "number" && typeof row.name === "string").map((row) => ({
    name: row.name as string,
    ...(typeof row.value === "number" ? { value: row.value } : {}),
    ...(typeof row.unit === "string" ? { unit: row.unit } : {}),
    ...(provenanceOf(row) ?? {}),
  }));
}

/** Whether any row says where its value came from, its tolerance, or that it was guessed. */
export function anyProvenance(rows: readonly Provenance[]): boolean {
  return rows.some((row) => row.source !== undefined || row.tolerance !== undefined || row.estimated === true);
}

/** "6 of 14 values are estimated: baseH, standoff, …", or null when none is. At most eight names are listed. */
export function estimatedSentence(rows: readonly ParamRow[]): string | null {
  const guessed = rows.filter((row) => row.estimated === true).map((row) => row.name);
  if (!guessed.length) return null;
  const listed = guessed.length > 8 ? `${guessed.slice(0, 8).join(", ")}, …` : guessed.join(", ");
  return `${guessed.length} of ${rows.length} ${rows.length === 1 ? "value" : "values"} ${guessed.length === 1 ? "is" : "are"} estimated: ${listed}.`;
}

/** A tolerance as a person reads it: "−0.6 / +0 mm". */
export function toleranceText(tol: readonly [number, number], unit?: string): string {
  const signed = (v: number) => `${v < 0 ? "−" : "+"}${Math.abs(v)}`;
  return `${signed(tol[0])} / ${signed(tol[1])}${unit ? ` ${unit}` : ""}`;
}

/** The tip a field's provenance adds: "Source: catalogue p2. Tolerance −0.6 / +0 mm." or "Estimated: not read from a source." */
export function provenanceTip(p: Provenance | null | undefined, unit?: string): string {
  if (!p) return "";
  const parts: string[] = [];
  if (p.estimated) parts.push("Estimated: not read from a source.");
  if (p.source) parts.push(`Source: ${p.source}.`);
  if (p.tolerance) parts.push(`Tolerance ${toleranceText(p.tolerance, unit)}.`);
  return parts.join(" ");
}
