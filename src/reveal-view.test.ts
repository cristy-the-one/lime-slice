/** A new or moved part is seen whole, and the camera never turns (src/reveal-view.ts). */
import { strict as assert } from "node:assert";
import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { cornersOf, inSight, revealPart } from "./reveal-view.ts";

/** A camera on a 20 mm cube at the origin, as Model and Pose frame it, and controls that only hold their target. */
const view = (aspect = 1.6) => {
  const camera = new THREE.PerspectiveCamera(40, aspect, 0.1, 5000), target = new THREE.Vector3(0, 0, 10);
  camera.up.set(0, 0, 1);
  camera.position.copy(target).add(new THREE.Vector3(1, -1.15, 0.72).normalize().multiplyScalar(68));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  return { camera, controls: { target, enableDamping: true, update: () => true } as unknown as OrbitControls };
};
const box = (x: number, y: number, z: number, size = 20) => cornersOf({ min: [x - size / 2, y - size / 2, z], max: [x + size / 2, y + size / 2, z + size] });
const first = box(0, 0, 0);

{
  const { camera, controls } = view(), before = camera.position.clone();
  assert.ok(inSight(camera, first));
  assert.equal(revealPart(camera, controls, first), false, "in view, nothing moves");
  assert.ok(camera.position.equals(before));
}
// The second solid, beside the first as New solid puts it, and further and further away, on every side.
for (const aspect of [0.6, 1.6, 2.4]) for (const at of [30, 60, 200, 900]) for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0.7, -0.7, 0]] as const) {
  const { camera, controls } = view(aspect), turned = camera.quaternion.clone(), second = box(x * at, y * at, z * at), seen = inSight(camera, second), kept = inSight(camera, first), name = `${aspect} ${at} ${x},${y},${z}`;
  assert.equal(revealPart(camera, controls, second, kept ? first : second), !seen, name);
  assert.ok(inSight(camera, second), `${name}: the new one is seen whole`);
  if (kept) assert.ok(inSight(camera, first), `${name}: and so is the first`);
  // It looks the same way still: the target lies straight ahead.
  const ahead = (controls as unknown as { target: THREE.Vector3 }).target.clone().sub(camera.position).normalize();
  assert.ok(ahead.distanceTo(new THREE.Vector3(0, 0, -1).applyQuaternion(turned)) < 1e-6, `${name}: it did not turn`);
}
{
  // A card over the left third: a part under it is moved out from there.
  const { camera, controls } = view(), free = { left: 0.35 };
  assert.ok(inSight(camera, first) && !inSight(camera, first, free));
  assert.equal(revealPart(camera, controls, first, first, free), true);
  assert.ok(inSight(camera, first, free));
}
{
  // Right beside it, a small step is enough: nothing shrinks to a dot.
  const { camera, controls } = view(), near = box(30, 0, 0);
  revealPart(camera, controls, near, first);
  assert.ok(camera.position.distanceTo((controls as unknown as { target: THREE.Vector3 }).target) < 68 * 1.6);
}
{
  // From right in front of the first, the target stays and the camera only backs away.
  const { camera, controls } = view(), target = (controls as unknown as { target: THREE.Vector3 }).target, was = target.clone();
  camera.position.lerp(target, 0.95);
  camera.updateMatrixWorld(true);
  assert.ok(!inSight(camera, first));
  revealPart(camera, controls, box(24, 0, 0), undefined, { stay: true });
  assert.ok(inSight(camera, box(24, 0, 0)));
  assert.ok(target.distanceTo(was) < 1e-9, "it looks at the same place");
}
console.log("reveal-view: ok");
