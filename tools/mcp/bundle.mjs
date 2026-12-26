// Bundles the MCP server for the installer: plain JavaScript that a stock Node 22
// runs without type stripping. The engine library is copied next to it by the
// release workflow. Usage: node tools/mcp/bundle.mjs [outdir]
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = fileURLToPath(new URL("../..", import.meta.url));
const outdir = process.argv[2] ?? `${root}src-tauri/resources/mcp`;
const { version } = JSON.parse(readFileSync(`${root}package.json`, "utf8"));

// The folder also holds the engine library; only the scripts are rebuilt.
for (const name of ["server.mjs", "engine-worker.mjs", "frame-worker.mjs", "crossing-worker.mjs"]) rmSync(`${outdir}/${name}`, { force: true });
// The release workflow adds one of these to an installer's server (mcp/bridge-client.ts): tandem-beta for a beta tag,
// stable for any other. A later build must not inherit either.
rmSync(`${outdir}/tandem-beta.identity`, { force: true });
rmSync(`${outdir}/stable.identity`, { force: true });
await build({
  entryPoints: [`${root}mcp/server.ts`, `${root}mcp/engine-worker.ts`, `${root}mcp/frame-worker.ts`, `${root}mcp/crossing-worker.ts`],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir,
  outExtension: { ".js": ".mjs" },
  // An installed app has no package.json to read the version from.
  define: { __LIME_MCP_VERSION__: JSON.stringify(version) },
  logLevel: "warning",
});
// recipe_run builds recipes against lime-recipe; the server finds this copy beside it (mcp/recipe.ts).
mkdirSync(`${outdir}/lime-recipe/src`, { recursive: true });
copyFileSync(`${root}crates/lime-recipe/src/lib.rs`, `${outdir}/lime-recipe/src/lib.rs`);
// docs/plan-recipe-plugins.md D12: after a major bump, the last crate of each earlier major is kept in the repo as
// crates/lime-recipe-<major>/ (not a workspace member) and ships beside the current one, where recipeCrates finds it.
for (const name of readdirSync(`${root}crates`)) {
  if (!/^lime-recipe-\d+$/.test(name) || !existsSync(`${root}crates/${name}/src/lib.rs`)) continue;
  mkdirSync(`${outdir}/${name}/src`, { recursive: true });
  copyFileSync(`${root}crates/${name}/src/lib.rs`, `${outdir}/${name}/src/lib.rs`);
}
// The skill travels with the server (docs/plan-mcp-2026-07-28.md §3a). The running
// server reads `skills/` beside server.mjs, which is this folder in an install.
rmSync(`${outdir}/skills`, { recursive: true, force: true });
cpSync(`${root}mcp/skills`, `${outdir}/skills`, { recursive: true });
console.log(`MCP server ${version} bundled into ${outdir}`);
