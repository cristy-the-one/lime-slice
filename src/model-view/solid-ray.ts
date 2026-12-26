/** The open solid's own ray test: three.js's, run on the few triangles a box tree names instead of on all of them. */
import * as THREE from "three";
import { rayCandidates, rayTreeOf, rayTreeOfIndexed } from "./ray-tree.ts";

const inverse = new THREE.Matrix4();
const sphere = new THREE.Sphere();
const ray = new THREE.Ray();
const vA = new THREE.Vector3();
const vB = new THREE.Vector3();
const vC = new THREE.Vector3();
const point = new THREE.Vector3();
const world = new THREE.Vector3();
const candidates: number[] = [];

/**
 * `Mesh.raycast` for a mesh of plain or indexed triangles (no groups, one material, no morphs).
 * It pushes the same hits `THREE.Mesh.prototype.raycast` pushes, in the same order, with the same numbers: each
 * candidate goes through the same `Ray.intersectTriangle`, the same world point and the same distance. Only the
 * triangles the ray cannot strike are left out, so every caller of `intersectObject` reads what it read before.
 */
export function treeRaycast(this: THREE.Mesh, raycaster: THREE.Raycaster, intersects: THREE.Intersection[]): void {
  const geometry = this.geometry;
  const material = this.material;
  const position = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  const array = position?.array;
  const indexAttr = geometry.index;
  const indexArray = indexAttr?.array;
  const supportedIndex = indexAttr === null || indexArray instanceof Uint16Array || indexArray instanceof Uint32Array;
  // Anything this was not written for goes the long way round.
  if (!(array instanceof Float32Array) || position!.itemSize !== 3 || !supportedIndex || Array.isArray(material) || material === undefined
    || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity || geometry.morphAttributes.position) {
    THREE.Mesh.prototype.raycast.call(this, raycaster, intersects);
    return;
  }
  const matrixWorld = this.matrixWorld;
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  if (geometry.boundingSphere !== null) {
    sphere.copy(geometry.boundingSphere).applyMatrix4(matrixWorld);
    if (!raycaster.ray.intersectsSphere(sphere)) return;
  }
  inverse.copy(matrixWorld).invert();
  ray.copy(raycaster.ray).applyMatrix4(inverse);
  const normal = geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
  const o = ray.origin;
  const d = ray.direction;
  const tree = indexAttr === null
    ? rayTreeOf(array)
    : rayTreeOfIndexed(array, indexArray as Uint16Array | Uint32Array);
  rayCandidates(tree, o.x, o.y, o.z, d.x, d.y, d.z, candidates);
  for (const triangle of candidates) {
    const a = indexAttr === null ? triangle * 3 : (indexArray as Uint16Array | Uint32Array)[triangle * 3]!;
    const b = indexAttr === null ? a + 1 : (indexArray as Uint16Array | Uint32Array)[triangle * 3 + 1]!;
    const c = indexAttr === null ? a + 2 : (indexArray as Uint16Array | Uint32Array)[triangle * 3 + 2]!;
    vA.fromArray(array, a * 3);
    vB.fromArray(array, b * 3);
    vC.fromArray(array, c * 3);
    const hit = material.side === THREE.BackSide ? ray.intersectTriangle(vC, vB, vA, true, point) : ray.intersectTriangle(vA, vB, vC, material.side === THREE.FrontSide, point);
    if (hit === null) continue;
    world.copy(point).applyMatrix4(matrixWorld);
    const distance = raycaster.ray.origin.distanceTo(world);
    if (distance < raycaster.near || distance > raycaster.far) continue;
    const barycoord = new THREE.Vector3();
    THREE.Triangle.getBarycoord(point, vA, vB, vC, barycoord);
    const intersection: THREE.Intersection = { distance, point: world.clone(), object: this };
    if (normal) {
      intersection.normal = THREE.Triangle.getInterpolatedAttribute(normal, a, b, c, barycoord, new THREE.Vector3());
      if (intersection.normal.dot(ray.direction) > 0) intersection.normal.multiplyScalar(-1);
    }
    const face = { a, b, c, normal: new THREE.Vector3(), materialIndex: 0 };
    THREE.Triangle.getNormal(vA, vB, vC, face.normal);
    intersection.face = face;
    intersection.faceIndex = triangle;
    intersection.barycoord = barycoord;
    intersects.push(intersection);
  }
}
