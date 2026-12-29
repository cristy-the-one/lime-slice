import assert from "node:assert/strict";
import * as THREE from "three";
import { mountLightPools, poolQuad, poolStrength } from "./light-pool.ts";

assert.equal(poolStrength(0), 1);
assert.equal(poolStrength(-3), 1, "a part sunk in the bed is on it");
assert.equal(poolStrength(60), 0);
assert.ok(poolStrength(10) > poolStrength(30));
assert.deepEqual(poolQuad({ min: [0, 0, 0], max: [50, 20, 5] }), [-15, -15, 65, 35]);

const scene = new THREE.Scene();
const pools = mountLightPools(scene, (x, y, z) => [x, z, -y]);
const mesh = scene.children[0] as THREE.Mesh;
pools.set([{ min: [0, 0, 0], max: [10, 10, 10], colour: "#ff0000" }, { min: [0, 0, 90], max: [10, 10, 100], colour: "#00ff00" }]);
assert.equal(mesh.geometry.getIndex()!.count, 6, "one quad: the part 90 mm up lights nothing");
assert.ok(mesh.geometry.getAttribute("position").getY(0) > 0, "just over the bed, in the view's own axes");
const hits: THREE.Intersection[] = [];
mesh.raycast(new THREE.Raycaster(), hits);
assert.equal(hits.length, 0, "it is never picked");
pools.set([]);
assert.equal(mesh.visible, false);
pools.dispose();
console.log("light pools ok");
