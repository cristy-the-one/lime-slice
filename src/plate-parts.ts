/**
 * Several objects from one file at once (a SketchUp file's parts, docs/plan-skp-import.md D4). Its own module, loaded
 * with the SketchUp reader, so the app's first chunk does not carry it.
 */
import { freshObject, freshPlateId, hold, parkClear, unusedName, type IncomingMesh, type PlateObject, type PlateState } from "./plate.ts";

/**
 * Each mesh a new object in the first clear shelf slot after the ones before it. Each keeps the file's name for it
 * unless the plate already has that name (then " 2", " 3"), and `dontPrint` is the switch's start value. The first is
 * selected and takes `firstId` when given (Open's primary id). Null when there are none.
 */
export function addedParts(plate: PlateState, meshes: readonly (IncomingMesh & { dontPrint?: boolean; color?: string })[], bedX: number, bedY: number, firstId?: string): PlateState | null {
  if (meshes.length === 0) return null;
  const taken = new Set(plate.objects.map((obj) => obj.name));
  const objects = [...plate.objects];
  let selectedId: string | null = null;
  for (const mesh of meshes) {
    const name = taken.has(mesh.name) ? unusedName(taken, mesh.name, 2) : mesh.name;
    taken.add(name);
    const draft: PlateObject = { ...freshObject(selectedId === null && firstId ? firstId : freshPlateId(), name, mesh), ...(mesh.dontPrint ? { dontPrint: true as const } : {}), ...(mesh.color ? { color: mesh.color } : {}) };
    const placed = parkClear(draft, objects, bedX, bedY);
    hold(placed);
    objects.push(placed);
    selectedId ??= placed.id;
  }
  return { objects, selectedId };
}
