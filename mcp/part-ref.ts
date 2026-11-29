/**
 * One plate object, wherever a tool asks for one: an id wins, a unique name becomes that id,
 * a shared name is refused with the ids, and an unknown name is left so the tool keeps its sentence.
 * Lists of objects are not resolved here.
 */
import type { Refusal } from "./refusals.ts";
import { isOnePart, opBranchFor, partLiterals, TOOLS, toolByName } from "./schema.ts";
import { resolvePartRef } from "./session/shared.ts";

type PartRow = { id: string; name: string };

export function rewritePartRefs(tool: string, args: unknown, objects: readonly PartRow[]): { args: unknown } | { refusal: Refusal } {
  const spec = toolByName(tool);
  if (!spec || args === null || typeof args !== "object") return { args };
  const copy = structuredClone(args);
  let changed = false;
  const refusal = walk(spec.inputSchema, copy, objects, 0, () => {
    changed = true;
  });
  if (refusal) return { refusal };
  return { args: changed ? copy : args };
}

/** Every field that names one plate object, for the guide and the tests. A list of handles is not one. */
export function onePartFields(): { path: string; description: string }[] {
  const found: { path: string; description: string }[] = [];
  const seen = new Set<string>();
  for (const tool of TOOLS) visit(tool.inputSchema, tool.name, found, seen, new Set());
  return found;
}

function visit(schema: unknown, path: string, found: { path: string; description: string }[], seen: Set<string>, stack: Set<object>): void {
  if (!schema || typeof schema !== "object" || stack.has(schema)) return;
  if (isOnePart(schema)) {
    if (seen.has(path)) return;
    seen.add(path);
    found.push({ path, description: String((schema as { description?: unknown }).description ?? "") });
    return;
  }
  const node = schema as Record<string, unknown>;
  if (node.type === "array" && isOnePart(node.items)) return;
  stack.add(schema);
  const props = node.properties;
  if (props && typeof props === "object") {
    for (const [key, child] of Object.entries(props as Record<string, unknown>)) visit(child, `${path}.${key}`, found, seen, stack);
  }
  if (node.items && typeof node.items === "object") visit(node.items, `${path}[]`, found, seen, stack);
  for (const list of [node.oneOf, node.anyOf]) {
    if (!Array.isArray(list)) continue;
    for (const branch of list) {
      if (!branch || typeof branch !== "object") continue;
      const kind = (branch as { properties?: { kind?: { const?: unknown } } }).properties?.kind?.const;
      visit(branch, typeof kind === "string" ? `${path}.${kind}` : path, found, seen, stack);
    }
  }
  stack.delete(schema);
}

function walk(schema: unknown, value: unknown, objects: readonly PartRow[], depth: number, changed: () => void): Refusal | null {
  if (depth > 32 || !schema || typeof schema !== "object") return null;
  const node = schema as Record<string, unknown>;
  if (Array.isArray(value)) {
    if (isOnePart(node.items)) return null;
    const items = node.items;
    if (!items || typeof items !== "object") return null;
    for (const item of value) {
      const refusal = walk(items, item, objects, depth + 1, changed);
      if (refusal) return refusal;
    }
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const props: Record<string, unknown> = {};
  if (node.properties && typeof node.properties === "object") Object.assign(props, node.properties);
  const branch = branchFor(node, record);
  if (branch?.properties && typeof branch.properties === "object") Object.assign(props, branch.properties);
  if (Object.keys(props).length === 0 && typeof record.kind === "string") {
    const loose = opBranchFor(record.kind);
    if (loose?.properties && typeof loose.properties === "object") Object.assign(props, loose.properties);
  }
  if (Object.keys(props).length === 0) {
    for (const child of Object.values(record)) {
      const refusal = walk({ type: "object" }, child, objects, depth + 1, changed);
      if (refusal) return refusal;
    }
    return null;
  }
  for (const [key, child] of Object.entries(props)) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const current = record[key];
    if (isOnePart(child)) {
      if (typeof current !== "string" || current === "") continue;
      if (partLiterals(child).includes(current)) continue;
      const resolved = resolvePartRef(objects, current);
      if ("refusal" in resolved) return resolved.refusal;
      if (resolved.id !== current) {
        record[key] = resolved.id;
        changed();
      }
      continue;
    }
    const refusal = walk(child, current, objects, depth + 1, changed);
    if (refusal) return refusal;
  }
  return null;
}

function branchFor(node: Record<string, unknown>, value: Record<string, unknown>): Record<string, unknown> | null {
  const kind = value.kind;
  if (typeof kind !== "string") return null;
  for (const list of [node.oneOf, node.anyOf]) {
    if (!Array.isArray(list)) continue;
    for (const branch of list) {
      if (!branch || typeof branch !== "object") continue;
      const props = (branch as { properties?: { kind?: { const?: unknown } } }).properties;
      if (props?.kind?.const === kind) return branch as Record<string, unknown>;
    }
  }
  return null;
}
