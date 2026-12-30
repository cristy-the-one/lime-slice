/** A plate object's pose and mesh, as a person's edit can change them. `mesh` is any token that changes with the mesh. */
export interface BridgeTouchRow {
  id: string;
  name: string;
  orient: readonly number[];
  partScale: number;
  centered: boolean;
  offset: { x: number; y: number; z: number };
  mesh?: string;
  dontPrint?: boolean;
  material?: string | number;
  look?: unknown;
}

/** The objects an edit changed, added or removed: what goes in `touched`. */
export function bridgeTouched(before: readonly BridgeTouchRow[], after: readonly BridgeTouchRow[]): string[] {
  const was = new Map(before.map((row) => [row.id, row]));
  const ids = new Set<string>();
  for (const row of after) {
    const old = was.get(row.id);
    was.delete(row.id);
    if (!old || old.name !== row.name || old.partScale !== row.partScale || old.centered !== row.centered || old.mesh !== row.mesh || old.dontPrint !== row.dontPrint || old.material !== row.material || old.look !== row.look
      || old.offset.x !== row.offset.x || old.offset.y !== row.offset.y || old.offset.z !== row.offset.z
      || old.orient.some((value, index) => value !== row.orient[index])) ids.add(row.id);
  }
  for (const id of was.keys()) ids.add(id);
  return [...ids];
}
