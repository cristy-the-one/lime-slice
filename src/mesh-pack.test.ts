/** Old shapes packed for Undo (src/mesh-pack.ts, `packPlateMeshes`): they come back byte for byte, wherever they are held. */
import { strict as assert } from "node:assert";

import { encodeStl, ID_MATRIX } from "./mesh-place.ts";
import { packMesh, unpackMesh } from "./mesh-pack.ts";
import { meshTokenOf, packPlateMeshes, pinPlateMeshes, recallPlateMeshes, releasePlateMeshes, resetHeldGeometry, revivePlate, snapPlate, type PlateObject, type PlateState } from "./plate.ts";

const hex = (bytes: ArrayBufferLike) => Buffer.from(bytes as ArrayBuffer).toString("hex");
/** A bumpy strip of `n` triangles, `lift` higher. */
function strip(n: number, lift: number): Float32Array {
  const out = new Float32Array(n * 9);
  for (let t = 0; t < n; t += 1) out.set([t, 0, lift, t + 1, 0, lift + Math.sin(t), t, 5, lift], t * 9);
  return out;
}

// --- One shape. An STL's positions are its own, so only the file is kept; -0 and odd headers stay as they are.
{
  const positions = strip(400, 1);
  positions[2] = -0;
  const file = encodeStl(positions, "strip.stl");
  new Uint8Array(file).set([7, 7, 7], 0);
  const packed = await packMesh(file, positions);
  assert.equal(packed.positions, null, "the STL has them");
  assert.ok(packed.file.byteLength * 3 < file.byteLength + positions.byteLength, `${packed.file.byteLength} of ${file.byteLength + positions.byteLength} bytes`);
  const back = unpackMesh(packed);
  assert.equal(hex(back.bytes), hex(file));
  assert.equal(hex(back.sourcePos.buffer), hex(positions.buffer));
  // Positions that are not the file's: a STEP, a 3MF, or an STL settled after it was read.
  const moved = positions.map((value) => value + 0.25);
  const both = await packMesh(file, moved);
  assert.notEqual(both.positions, null);
  assert.equal(hex(unpackMesh(both).sourcePos.buffer), hex(moved.buffer));
  assert.equal(hex(unpackMesh(await packMesh(new Uint8Array([1, 2, 3]).buffer, new Float32Array(9))).bytes), "010203");
}

// --- What undo steps hold. Six versions of a part, the last one on the plate, the others also in its Model history.
{
  resetHeldGeometry();
  const version = (n: number): PlateObject => {
    const sourcePos = strip(300, n);
    return { id: "part", name: "part", fileName: "part.stl", bytes: encodeStl(sourcePos, "part.stl"), sourcePos, orient: [...ID_MATRIX], partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, stepTolerance: 0.1, supportEdits: [], supportPaint: [], seamPaint: [], reinforcement: [], settings: {} };
  };
  const versions = Array.from({ length: 6 }, (_, n) => version(n));
  const want = versions.map((obj) => [hex(obj.bytes), hex(obj.sourcePos.buffer)]);
  const plate = (obj: PlateObject): PlateState => ({ objects: [obj], selectedId: obj.id });
  const pins = versions.map((obj) => pinPlateMeshes(plate(obj)));
  const snaps = versions.map((obj) => snapPlate(plate(obj)));
  const history = versions.map((obj) => ({ name: obj.name, bytes: obj.bytes, sourcePos: obj.sourcePos, token: meshTokenOf(obj.bytes) }));
  const holders = () => new Map(history.map((mesh) => [mesh.token, [mesh]]));
  const live = () => new Set([history[5]!.token]);

  assert.equal(await packPlateMeshes(live, holders), 0, "a few small shapes stay as they are");
  const first = history[0]!.bytes;
  assert.equal(await packPlateMeshes(live, holders, 0), 5, "all but the one on the plate");
  assert.equal(await packPlateMeshes(live, holders, 0), 0, "once");
  assert.notEqual(history[0]!.bytes, first, "the history let its buffers go");
  assert.equal(history[5]!.bytes, versions[5]!.bytes, "the plate's own did not");

  // Undo, all the way down and up again: each version whole, and its token the same.
  for (const n of [4, 3, 2, 1, 0, 5, 2]) {
    recallPlateMeshes(pins[n]);
    const obj = revivePlate(snaps[n]!)!.objects[0]!;
    assert.deepEqual([hex(obj.bytes), hex(obj.sourcePos.buffer)], want[n], `version ${n}`);
    assert.equal(meshTokenOf(obj.bytes), pins[n]![0]!.token);
  }
  history.forEach((mesh, n) => assert.deepEqual([hex(mesh.bytes), hex(mesh.sourcePos.buffer)], want[n], `the history's version ${n}`));

  // The steps go, the Model history stays: it still has every shape.
  releasePlateMeshes(live(), new Set(["part"]));
  history.forEach((mesh, n) => assert.deepEqual([hex(mesh.bytes), hex({ ...mesh }.sourcePos.buffer)], want[n], `version ${n} after its step is gone`));
}

console.log("mesh-pack: ok");
