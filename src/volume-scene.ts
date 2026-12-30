/**
 * Boxes, cylinders and spheres a person places in Prepare, each see-through with its edges drawn, and arrows or cubes on
 * the selected one to move or size it. Modifier volumes stand on the plate; reinforcement volumes sit in the part's
 * mesh. `up` says which: the scene's own Y, or the mesh's Z.
 */
import * as THREE from "three";
import type { AxisName } from "./overrides.ts";
import type { ReinforceVolumeRegion } from "./reinforcement.ts";

/** A reinforcement volume (docs/reinforcement.md), in the mesh frame, and its index in the object's list. */
export interface ShownReinforceVolume extends ReinforceVolumeRegion {
  index: number;
}

export interface SceneVolume {
  kind: "box" | "cylinder" | "sphere";
  /** What a pick of its body answers with. */
  id: string | number;
  selected: boolean;
  /** Along the scene's own X, Y and Z. */
  size: THREE.Vector3Tuple;
  at: THREE.Vector3;
  color: number;
}

/** An arrow's length and thickness, and a scale cube's side, in mm. */
export interface HandleSizes {
  shaft: [radius: number, length: number, at: number];
  head: [radius: number, length: number, at: number];
  cube: number;
}

const SELECTED = 0xf4efe4;
const AXES = { x: 0xc45c4a, y: 0x3d9a62, z: 0x3d7ec4 } as const;

export function createVolumeScene(name: string, up: "y" | "z", sizes: HandleSizes) {
  const group = new THREE.Group();
  group.name = name;
  const box = new THREE.BoxGeometry(1, 1, 1);
  const shapes = { box, cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 28), sphere: new THREE.SphereGeometry(0.5, 24, 16) };
  // Three.js stands a cylinder on +Y; turned 90° about X, its axis stands on the mesh's Z.
  if (up === "z") shapes.cylinder.rotateX(Math.PI / 2);
  const shaftGeo = new THREE.CylinderGeometry(sizes.shaft[0], sizes.shaft[0], sizes.shaft[1], 8);
  const headGeo = new THREE.ConeGeometry(sizes.head[0], sizes.head[1], 12);
  const cubeGeo = new THREE.BoxGeometry(sizes.cube, sizes.cube, sizes.cube);
  const volumePicks: THREE.Object3D[] = [];
  const handlePicks: THREE.Object3D[] = [];
  /** A print axis in the scene. */
  const along = (axis: AxisName) =>
    axis === "x" ? new THREE.Vector3(1, 0, 0) : up === "y" ? (axis === "y" ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0)) : axis === "y" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);

  function handle(rig: THREE.Group, geo: THREE.BufferGeometry, axis: AxisName, kind: "move" | "scale", distance: number) {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: AXES[axis], depthTest: false }));
    const dir = along(axis);
    if (kind === "move") mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    mesh.position.copy(dir).multiplyScalar(distance);
    mesh.userData.handle = kind;
    mesh.userData.axis = axis;
    mesh.renderOrder = 6;
    rig.add(mesh);
    handlePicks.push(mesh);
  }

  /** `volumes` in place of what was there, over `under`; `tool` is what the handles on the selected one do. */
  function sync(volumes: readonly SceneVolume[], tool: "move" | "scale", under: readonly THREE.Object3D[] = []) {
    clear(group);
    if (under.length) group.add(...under);
    volumePicks.length = 0;
    handlePicks.length = 0;
    for (const { kind, id, selected, size, at, color } of volumes) {
      const geo = shapes[kind];
      const mesh = new THREE.Mesh(geo, seeThrough(selected ? SELECTED : color, selected ? 0.38 : 0.28));
      mesh.scale.set(...size);
      mesh.position.copy(at);
      mesh.userData.volume = id;
      group.add(mesh);
      volumePicks.push(mesh);
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geo),
        new THREE.LineBasicMaterial({ color: selected ? SELECTED : color, transparent: true, opacity: 0.9 }),
      );
      edges.raycast = () => undefined;
      mesh.add(edges);
      if (!selected) continue;
      const rig = new THREE.Group();
      rig.position.copy(mesh.position);
      for (const axis of ["x", "y", "z"] as const) {
        if (tool === "scale") handle(rig, cubeGeo, axis, "scale", Math.abs(along(axis).dot(new THREE.Vector3(...size))) / 2);
        else {
          handle(rig, shaftGeo, axis, "move", sizes.shaft[2]);
          handle(rig, headGeo, axis, "move", sizes.head[2]);
        }
      }
      group.add(rig);
    }
  }

  /** What `ray` meets: a handle of the selected volume, else the id of a volume's body. */
  function hit(ray: THREE.Raycaster): { kind: "move" | "scale"; axis: AxisName } | { id: string | number } | null {
    const handle = ray.intersectObjects(handlePicks, false)[0]?.object.userData;
    if (handle) return { kind: handle.handle as "move" | "scale", axis: handle.axis as AxisName };
    const body = ray.intersectObjects(volumePicks, false)[0]?.object.userData;
    return body ? { id: body.volume as string | number } : null;
  }

  return { group, box, sync, hit, shown: () => volumePicks.length > 0, holds: () => handlePicks.length > 0 };
}

export function seeThrough(color: number, opacity: number) {
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
}

function clear(group: THREE.Group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.geometry && mesh.geometry.type === "EdgesGeometry") mesh.geometry.dispose();
      if (mesh.material && !Array.isArray(mesh.material)) mesh.material.dispose();
    });
  }
}
