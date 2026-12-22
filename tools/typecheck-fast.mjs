/**
 * The fast type pre-check: runs TypeScript 7.0.2's native compiler with the arguments given.
 *
 *   node tools/typecheck-fast.mjs --noEmit          (npm run typecheck:fast)
 *   node tools/typecheck-fast.mjs -p mcp --noEmit   (npm run typecheck:fast:mcp)
 *
 * The compiler comes from its platform package, @typescript/typescript-<platform>-<arch>, pinned in package.json's
 * optionalDependencies (npm installs only the one for this machine). The `typescript@7` package itself is not used:
 * its bin is named `tsc`, and installed beside TypeScript 5.9 it can take `node_modules/.bin/tsc`, so `npx tsc`, the
 * judge, would quietly run TypeScript 7 (it did on Windows after an `npm install`). The platform packages declare no
 * bin. This does what that package's own launcher does: find the binary and run it.
 *
 * tsc stays the judge. tools/ci/typecheck-precheck.test.mjs keeps the pins exact and `tsc` on TypeScript 5.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The platforms pinned in package.json's optionalDependencies, as `<platform>-<arch>`. */
export const PLATFORMS = ["win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];

/** The platform package for a machine. */
export function platformPackage(platform = process.platform, arch = process.arch) {
  return `@typescript/typescript-${platform}-${arch}`;
}

/** The compiler binary for this machine, or an error that says what is missing. */
export function compilerPath() {
  const name = platformPackage();
  if (!PLATFORMS.includes(`${process.platform}-${process.arch}`)) {
    throw new Error(`${name} is not pinned in package.json; add it to optionalDependencies and PLATFORMS`);
  }
  const require = createRequire(import.meta.url);
  let manifest;
  try {
    manifest = require.resolve(`${name}/package.json`);
  } catch {
    throw new Error(`${name} is not installed; run npm ci`);
  }
  const exe = join(dirname(manifest), "lib", process.platform === "win32" ? "tsc.exe" : "tsc");
  if (!existsSync(exe)) throw new Error(`${exe} is missing; run npm ci`);
  return exe;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let exe;
  try {
    exe = compilerPath();
  } catch (e) {
    console.error(`typecheck:fast: ${e.message}`);
    process.exit(2);
  }
  try {
    execFileSync(exe, process.argv.slice(2), { stdio: "inherit" });
  } catch (e) {
    if (typeof e.status === "number") process.exit(e.status);
    throw e;
  }
}
