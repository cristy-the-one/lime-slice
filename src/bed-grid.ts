import * as THREE from "three";
import { hexToThree, type ThemeColors } from "./theme.ts";
import { BELT_PLANE_FILL, BELT_PLANE_EDGE, tiltPose } from "./belt.ts";
import { planeLean } from "./belt-scene.ts";

const MINOR_MM = 10;
const MAJOR_MM = 50;

/** Major and minor lines on the build plate, in print millimetres. Origin sits at (0, 0). */
export function syncBedGrid(
  group: THREE.Group,
  width: number,
  depth: number,
  minorColor: number,
  majorColor: number,
  centerX = 0,
  centerY = 0,
) {
  const w = Math.max(MINOR_MM, width);
  const d = Math.max(MINOR_MM, depth);
  const key = `${w.toFixed(2)}:${d.toFixed(2)}:${minorColor}:${majorColor}`;
  group.userData.cx = centerX;
  group.userData.cy = centerY;
  if (group.userData.gridKey !== key) {
    group.userData.gridKey = key;
    clearGroup(group);
    group.add(buildLines(w, d, minorColor, majorColor));
  }
  group.position.set(-centerX, 0, centerY);
}

function clearGroup(group: THREE.Group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((node) => {
      const mesh = node as THREE.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((item) => item.dispose());
      else mat?.dispose();
    });
  }
}

function buildLines(width: number, depth: number, minorColor: number, majorColor: number) {
  const minor: number[] = [];
  const major: number[] = [];
  const y = 0.03;
  const bucketFor = (value: number, limit: number) =>
    value <= 0.01 || Math.abs(value - limit) <= 0.01 || Math.round(value) % MAJOR_MM === 0 ? major : minor;
  for (let x = 0; x <= width + 0.01; x += MINOR_MM) {
    bucketFor(x, width).push(x, y, 0, x, y, -depth);
  }
  for (let z = 0; z <= depth + 0.01; z += MINOR_MM) {
    bucketFor(z, depth).push(0, y, -z, width, y, -z);
  }
  const root = new THREE.Group();
  addLines(root, minor, minorColor, 0.7);
  addLines(root, major, majorColor, 1);
  return root;
}

function addLines(root: THREE.Group, pts: number[], color: number, opacity: number) {
  if (pts.length < 6) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  root.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity })));
}

const edges = (color: string, opacity = 1) => new THREE.LineBasicMaterial({ color: hexToThree(color), ...(opacity < 1 ? { transparent: true, opacity } : {}) });
const sheet = (color: string, opacity: number) =>
  new THREE.MeshBasicMaterial({ color: hexToThree(color), side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false });

/**
 * The printer in a view: its bed with the grid, the build volume's edges, and a belt printer's build plane. Prepare and
 * Preview draw the same one; `volumeOpacity` and the bed's height `plateY` are each view's own.
 */
export function drawPrinter(scene: THREE.Scene, colors: ThemeColors, volumeOpacity: number, plateY: number) {
  const bed = new THREE.Group();
  const plateMat = sheet(colors.bed, 0.4);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), plateMat);
  plate.rotation.x = -Math.PI / 2;
  const edge = new THREE.LineLoop(new THREE.BufferGeometry(), edges(colors.teal));
  const volume = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), edges(colors.teal, volumeOpacity));
  const tilt = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sheet(colors.amber, BELT_PLANE_FILL));
  const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(x, y, 0));
  const tiltEdge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners), edges(colors.amber, BELT_PLANE_EDGE));
  tiltEdge.material.depthWrite = false;
  tilt.add(tiltEdge);
  tilt.visible = false;
  tilt.raycast = tiltEdge.raycast = () => undefined;
  scene.add(bed, plate, edge, volume, tilt);

  return {
    bed,
    /** The bed `x` by `y` and `z` high with its print origin off the scene's by `centre`; `belt` leans the build plane. How it leans, for a page to read. */
    lay(x: number, y: number, z: number, colors: ThemeColors, belt: ReturnType<typeof tiltPose> | null, [cx, cy]: readonly [number, number] = [0, 0]) {
      syncBedGrid(bed, x, y, hexToThree(colors.line), hexToThree(colors.bedMinor), cx, cy);
      plate.scale.set(x, y, 1);
      plate.position.set(x / 2 - cx, plateY, cy - y / 2);
      edge.geometry.dispose();
      edge.geometry = new THREE.BufferGeometry().setFromPoints([[-cx, cy], [x - cx, cy], [x - cx, cy - y], [-cx, cy - y]].map(([px, pz]) => new THREE.Vector3(px, 0.08, pz)));
      volume.visible = !belt;
      volume.scale.set(x, z, y);
      volume.position.set(x / 2 - cx, z / 2, cy - y / 2);
      tilt.visible = !!belt;
      if (belt) {
        tilt.scale.set(x, belt.slopeMm, 1);
        tilt.rotation.set(belt.rotationX, 0, 0);
        tilt.position.set(belt.x - cx, belt.y, belt.z + cy);
        tilt.updateMatrixWorld(true);
      }
      return belt ? planeLean(tilt) : "";
    },
    recolour(colors: ThemeColors) {
      plateMat.color.setHex(hexToThree(colors.bed));
      for (const line of [edge, volume]) line.material.color.setHex(hexToThree(colors.teal));
      for (const part of [tilt, tiltEdge]) part.material.color.setHex(hexToThree(colors.amber));
    },
    /** The bed see-through, solid, or gone. */
    setOpacity(opacity: number) {
      const o = Math.min(1, Math.max(0, opacity));
      const solid = o >= 0.999;
      if (plateMat.transparent === solid || plateMat.depthWrite !== solid) {
        plateMat.transparent = !solid;
        plateMat.depthWrite = solid;
        plateMat.needsUpdate = true;
      }
      plateMat.opacity = o;
      plate.visible = o > 0.004;
    },
  };
}
