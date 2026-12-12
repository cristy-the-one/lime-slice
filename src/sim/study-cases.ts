/** Share a slice and stiffness factor across independent Auto ribs check loads. */
export interface StudyCaseNumbers {
  maxDisplacementMm: number;
  minSafetyFactor: number | null;
  massG: number;
}
type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const failed = { reason: "The stress solve did not return every load case." };

/** Only loads may differ. The last case is first so the painted field stays the last check's field. */
export function combineStudyBodies(bodies: readonly string[]): string | { reason: string } {
  if (bodies.length < 2) return { reason: "A shared study needs at least two load cases." };
  const parsed: { body: Row; study: Row; loads: unknown[] }[] = [];
  let common: string | null = null;
  for (const text of bodies) {
    let body: Row | null;
    try { body = row(JSON.parse(text)); } catch { return { reason: "The study could not be read." }; }
    const study = row(body?.study);
    if (!body || !study || !Array.isArray(study.loads) || study.loads.length === 0 || study.loadCases) return { reason: "A shared study needs one non-empty load list per case." };
    const targets = study.constraints;
    const defaultTarget = JSON.stringify(targets) === JSON.stringify([{ kind: "minSafetyFactor", value: 1 }]);
    if (study.checkResolution !== false || (Array.isArray(targets) && targets.length > 0 && !defaultTarget)) return { reason: "A shared Auto ribs check uses one cell size and the default safety target." };
    const { loads, ...rest } = study;
    const signature = JSON.stringify({ ...body, study: rest });
    if (common !== null && common !== signature) return { reason: "Load cases must share the same part, material, holds and study settings." };
    common = signature;
    parsed.push({ body, study: rest, loads: loads as unknown[] });
  }
  const first = parsed[0]!;
  return JSON.stringify({ ...first.body, study: { ...first.study, loadCases: parsed.map((part, i) => ({ name: `case-${i}`, loads: part.loads })).reverse() } });
}

/** Read independent case results back in caller order, including repeated user-facing case names. */
export function studyCaseNumbers(text: string, count: number): StudyCaseNumbers[] | { reason: string } {
  const result = studyCaseReport(text, count);
  return "reason" in result ? result : result.cases;
}

export function studyCaseReport(text: string, count: number): { cases: StudyCaseNumbers[]; trust: "rough" | "usable" | "converged" } | { reason: string } {
  let parsed: Row | null;
  try { parsed = row(JSON.parse(text)); } catch { return failed; }
  if (parsed?.ok !== true) return { reason: typeof parsed?.reason === "string" ? parsed.reason : failed.reason };
  const report = row(parsed.report);
  if (!Array.isArray(report?.caseSummaries) || report.caseSummaries.length !== count) return failed;
  const found = new Map<string, StudyCaseNumbers>();
  for (const value of report.caseSummaries) {
    const caseRow = row(value);
    if (!caseRow || typeof caseRow.name !== "string" || found.has(caseRow.name)
      || typeof caseRow.maxDisplacementMm !== "number" || !Number.isFinite(caseRow.maxDisplacementMm)
      || typeof caseRow.massG !== "number" || !Number.isFinite(caseRow.massG)
      || !(caseRow.minSafetyFactor === null || (typeof caseRow.minSafetyFactor === "number" && Number.isFinite(caseRow.minSafetyFactor)))) return failed;
    found.set(caseRow.name, { maxDisplacementMm: caseRow.maxDisplacementMm, minSafetyFactor: caseRow.minSafetyFactor as number | null, massG: caseRow.massG });
  }
  const values: StudyCaseNumbers[] = [];
  for (let i = 0; i < count; i++) {
    const value = found.get(`case-${i}`);
    if (!value) return failed;
    values.push(value);
  }
  return { cases: values, trust: report.trust === "usable" || report.trust === "converged" ? report.trust : "rough" };
}
