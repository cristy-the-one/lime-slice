/**
 * The box tree the ribs, the frames and the picks share (`box-tree.ts`) against looking at every triangle: the nearest
 * one, those a box meets and those within a reach, and the closest point of a triangle against points tried all over it.
 */
import { check, done } from "../test-kit.ts";
import { add, cross, dist, dot, len, scale, sub, type Point3 } from "../vec.ts";
import { BoxTree, boxTreeOf, closestOnTriangle, pointTriangleDistance, triDistSq } from "./box-tree.ts";

let seed = 7;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const at = (span: number): [number, number, number] => [random() * span, random() * span, random() * span];

// Small triangles all over a cube, some laid twice so that ties are met.
const soup: number[] = [];
for (let i = 0; i < 400; i += 1) {
  const middle = at(100);
  for (let corner = 0; corner < 3; corner += 1) soup.push(...add(middle, at(6)));
  if (i % 40 === 0) soup.push(...soup.slice(-9));
}
const count = soup.length / 9;
const corners = (i: number) => [0, 3, 6].map((k) => soup.slice(i * 9 + k, i * 9 + k + 3) as unknown as Point3) as [Point3, Point3, Point3];
const tree = boxTreeOf(soup, 3);

let far = 0;
for (let turn = 0; turn < 500; turn += 1) {
  const p = at(130);
  const each = Array.from({ length: count }, (_, i) => triDistSq(...p, soup, i * 9));
  const least = Math.min(...each);
  const hit = tree.nearestSq(...p, Infinity, (i) => each[i]!);
  check("the nearest triangle, the first of two alike", hit?.dSq === least && hit.i === each.indexOf(least), { p, hit, least, first: each.indexOf(least) });

  const reach = random() * 20;
  const near = tree.nearest(p, reach, (i) => Math.sqrt(each[i]!));
  check("nothing past the reach asked for", (near !== null) === (Math.sqrt(least) <= reach), { p, reach, near, least });
  if (!near) far += 1;

  const met = new Set<number>();
  const hi = add(p, at(30));
  tree.overlap(p, hi, (i) => met.add(i));
  const within = new Set<number>();
  tree.within(p, reach, (i) => within.add(i));
  for (let i = 0; i < count; i += 1) {
    const own = corners(i);
    const touches = [0, 1, 2].every((k) => Math.min(...own.map((c) => c[k]!)) <= hi[k]! && Math.max(...own.map((c) => c[k]!)) >= p[k]!);
    if (touches) check("a box meets every triangle whose box it meets", met.has(i), { p, hi, i });
    if (each[i]! <= reach * reach) check("every triangle within the reach is visited", within.has(i), { p, reach, i });
  }
  check("a small box does not visit them all", met.size < count);
}
check("some points had nothing within reach", far > 20, far);

// Two corners in one place: no distance is measured to it, and the tree passes it over for the next one.
const needle = [5, 5, 5, 5, 5, 5, 9, 5, 5, ...soup.slice(0, 9)];
check("a triangle with two corners in one place is passed over", boxTreeOf(needle, 3).nearestSq(6, 5, 5, Infinity, (i) => triDistSq(6, 5, 5, needle, i * 9))?.i === 1);

const none = new BoxTree([], [], 0);
check("an empty tree has nothing near", none.nearest([0, 0, 0], Infinity, () => 0) === null);

// The closest point: on the triangle, as far as its three forms say, and no point of the triangle is nearer.
let inside = 0;
for (let i = 0; i < count; i += 1) {
  const [a, b, c] = corners(i);
  const p = add(a, sub(at(12), [6, 6, 6]));
  const { q, w } = closestOnTriangle(p, a, b, c);
  const d = dist(p, q);
  const said = add(add(scale(a, w[0]), scale(b, w[1])), scale(c, w[2]));
  check("the weights name the point", dist(said, q) < 1e-9 && Math.abs(w[0] + w[1] + w[2] - 1) < 1e-9 && Math.min(...w) >= 0, { i, q, w });
  check("both distances agree", Math.abs(d - Math.sqrt(triDistSq(...p, soup, i * 9))) < 1e-9 && d === pointTriangleDistance(p, a, b, c), { i, d });
  for (let u = 0; u <= 10; u += 1) for (let v = 0; v <= 10 - u; v += 1) {
    const tried = add(a, add(scale(sub(b, a), u / 10), scale(sub(c, a), v / 10)));
    check("no point of the triangle is nearer", dist(p, tried) >= d - 1e-9, { i, u, v });
  }
  const flat = cross(sub(b, a), sub(c, a));
  if (Math.min(...w) === 0) continue;
  inside += 1;
  check("inside, the way to it is square to the triangle", Math.abs(Math.abs(dot(sub(p, q), flat)) - d * len(flat)) < 1e-6 * len(flat), { i });
}
check("some points lie over the inside", inside > 10, inside);

done("box tree: nearest, overlap and reach match looking at every triangle");
