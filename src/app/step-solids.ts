/** The solids of a STEP file, each as a STEP file of its own, as the kernel's `stepSolids` writes them. */
import { base64ToBytes, bytesToBase64Async } from "../base64";
import type { StepSolidRow } from "../step-solids";
import { stepImportColour } from "../step-text";
import { readPartColour } from "../part-colour";
import { authHeaders, currentApiTarget } from "../ui/api-base";

/**
 * Each solid of this STEP file in the file's order, with its product name, its own STEP file and the colour the file
 * gives it (`#rrggbb`, on its instance, its product or the solid; docs/plan-kicad-parts.md D10); or the refusal.
 */
export async function stepSolidFiles(bytes: ArrayBuffer): Promise<(StepSolidRow & { bytes: ArrayBuffer; colour?: string })[] | string> {
  const reply = await treeCall({ call: "stepSolids", dataB64: await bytesToBase64Async(new Uint8Array(bytes)), files: true });
  if (typeof reply.error === "string") return reply.error;
  const rows = Array.isArray(reply.solids) ? (reply.solids as { name?: unknown; bytesBase64?: unknown; colour?: unknown }[]) : [];
  const out: (StepSolidRow & { bytes: ArrayBuffer; colour?: string })[] = [];
  for (const row of rows) {
    const file = typeof row.bytesBase64 === "string" ? base64ToBytes(row.bytesBase64) : null;
    if (!file) return "The kernel did not write the solids of this STEP file.";
    const colour = readPartColour(row.colour);
    out.push({ name: typeof row.name === "string" ? row.name : "", bytes: file.slice().buffer as ArrayBuffer, ...(colour ? { colour } : {}) });
  }
  return out;
}

/**
 * --- docs/plan-kicad-parts.md section 16, item 7. The colour Add to plate gives a STEP file's one part, as the MCP's
 * `mesh_import` does (`stepImportColour`): its only colour, or the colour on the most volume. Undefined for a file with
 * no colour, which costs no kernel read, or when the kernel cannot be asked.
 */
export function stepFileColour(bytes: ArrayBuffer): Promise<string | undefined> {
  return stepImportColour(new Uint8Array(bytes), async () => {
    const reply = await treeCall({ call: "stepSolids", dataB64: await bytesToBase64Async(new Uint8Array(bytes)) });
    return typeof reply.error === "string" || !Array.isArray(reply.solids) ? null : (reply.solids as { volumeMm3?: unknown; colour?: unknown }[]);
  });
}

export async function treeCall(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      const { invoke } = await import("@tauri-apps/api/core");
      // The reply decoder loads with Model, or here on the first STEP split; the kernel call costs far more.
      const { unpackModelReply } = await import("../model-reply");
      return unpackModelReply(await invoke<ArrayBuffer | string>("model_tree", { payload: JSON.stringify(payload) }));
    }
    const { base, token } = currentApiTarget();
    const res = await fetch(`${base}/api/model/tree`, {
      method: "POST",
      headers: authHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as Record<string, unknown>;
    return res.ok || typeof body.error === "string" ? body : { error: "The modeler did not answer." };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: message === "Failed to fetch" ? `Opening a STEP file's solids needs the slicer engine at ${currentApiTarget().base}.` : message };
  }
}
