// Which browser specs run where. A spec that is not named here runs in the smoke shards, so a new one needs no entry
// and cannot be left out.
//
//   npm run test:engine [-- playwright args]     the ENGINE specs, one at a time, against LIME_EDIT_API
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** They need a running engine: CI's "release bench smoke" serves the release build. */
export const ENGINE = [
  "belt-handedness", "belt-tip-contact", "big-slice-stream-real", "fit-coupon-real", "ironing-real", "mesh-refs",
  "model-auto-ribs-real", "model-edge-move-real", "model-push-real", "model-sketch-real", "model-split-real",
  "overrides-engine", "part-frame", "plate-distinct-real", "plate-real", "plate-shading-real", "support-edits", "support-paint",
];

/** Engine specs with a part that runs on the mocked engine too. */
const ALSO_SMOKE = ["belt-tip-contact"];

/** No job runs these, and why. */
export const OPT_IN = {
  perf: "needs a running engine and a mesh (LIME_PERF_API, LIME_PERF_MESH) and skips without them",
  "preview-orbit": "needs a running engine (LIME_PERF_API) and skips without it",
};

/** Every spec in e2e/, by name. Local probes (zz-*) are git-ignored and run by hand. */
export function allSpecs() {
  return readdirSync(join(root, "e2e")).filter((file) => file.endsWith(".spec.ts") && !file.startsWith("zz-")).map((file) => file.slice(0, -".spec.ts".length)).sort();
}

export const pathOf = (name) => `e2e/${name}.spec.ts`;

export function smokeSpecs() {
  return allSpecs().filter((name) => ALSO_SMOKE.includes(name) || !(ENGINE.includes(name) || Object.hasOwn(OPT_IN, name))).map(pathOf);
}

/** Playwright on `args`, with its own exit code. */
export function playwright(args) {
  return spawnSync(process.execPath, [join(root, "node_modules", "@playwright", "test", "cli.js"), "test", ...args], { cwd: root, stdio: "inherit" }).status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(playwright(["--workers=1", ...process.argv.slice(2), ...ENGINE.map(pathOf)]));
