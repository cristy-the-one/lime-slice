/** The crack closer: a seam cut at other corners closes, and open edges stacked on one line end instead of growing. */
import { closeCracks, edgeReport } from "./mesh-check.ts";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) return console.log(name);
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

// A square beside a strip whose shared side has `n` more corners: every one of them is a crack until the square is cut there.
{
  const n = 1000;
  const soup: number[] = [0, 0, 0, 100, 0, 0, 0, -50, 0, 100, 0, 0, 100, -50, 0, 0, -50, 0];
  for (let i = 0; i < n; i += 1) soup.push((100 * (i + 1)) / n, 0, 0, (100 * i) / n, 0, 0, 50, 50, 0);
  const before = edgeReport(new Float32Array(soup), 0), after = edgeReport(closeCracks(new Float32Array(soup)), 0);
  check("a side cut at a thousand corners closes", before.open > n && after.open === 5, `${before.open} open edges, then ${after.open}`);
}

// Found 2026-12-26 on a theatre: a sheet of tight ribs, thickened, folded on itself. Its open edges lie on one line, each
// over the corners of all the others; the split list grew until "Invalid array length".
{
  const n = 12_000;
  const soup = new Float32Array(n * 9);
  for (let i = 0; i < n; i += 1) soup.set([i * 0.002, 0, 0, 100 + i * 0.002, 0, 0, 50, 5 + i * 0.01, (i % 7) * 3], i * 9);
  const began = performance.now();
  const out = closeCracks(soup);
  const took = performance.now() - began;
  check("thousands of open edges on one line come back open, not as an error", out.length === soup.length && edgeReport(out, 0).open > 0, `${out.length / 9} triangles`);
  check("and at once", took < 20_000, `${Math.round(took)} ms`);
}

if (failed) process.exit(1);
console.log("mesh-check: all passed");
