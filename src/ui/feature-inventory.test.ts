/**
 * No feature is lost on the way to the beta (docs/plan-beta-interface.md section 6): the commands, keys, settings and
 * stage tools of 9.10.0 are all still there. New ones are fine. A line leaves feature-inventory.json only in a PR that
 * says where the feature went, in `moved`.
 */
import { readFileSync } from "node:fs";
import { COMMANDS } from "./commands.ts";
import { CONTROLS } from "./settings-schema.ts";

type Inventory = { commands: string[]; keys: string[]; settings: string[]; tools: string[] };
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const saved = JSON.parse(read("./feature-inventory.json")) as Inventory & { moved: Record<string, string> };

/** The stage tools are markup: every `data-tool`, and the ids of the Features menu. */
function toolsIn(...sources: string[]): string[] {
  return [...new Set(sources.flatMap((source) => [...source.matchAll(/data-tool="([\w-]+)"|id="(modelMenu\w+)"/g)].map((m) => m[1] ?? m[2]!)))].sort();
}

const now: Inventory = {
  commands: COMMANDS.map((command) => command.id),
  keys: COMMANDS.flatMap((command) => (command.keys ?? []).map((key) => `${key} = ${command.id}`)),
  settings: CONTROLS.map((control) => control.id),
  tools: toolsIn(read("../app/markup.ts"), read("../app/model/markup.ts"), read("./chrome.ts")),
};

if (process.argv.includes("--print")) {
  console.log(JSON.stringify({ ...now, moved: {} }, null, 1));
  process.exit(0);
}

let failed = 0;
for (const kind of ["commands", "keys", "settings", "tools"] as const) {
  if (saved[kind].length < 10) { failed += 1; console.error(`FAIL the saved list of ${kind} is too short to mean anything`); }
  const have = new Set(now[kind]);
  for (const item of saved[kind]) {
    if (have.has(item) || saved.moved[`${kind}: ${item}`]) continue;
    failed += 1;
    console.error(`FAIL ${kind}: "${item}" was in 9.10.0 and is gone. Bring it back, or say where it went under "moved" in feature-inventory.json.`);
  }
}
if (failed) process.exit(1);
console.log(`feature inventory ok: ${now.commands.length} commands, ${now.keys.length} keys, ${now.settings.length} settings, ${now.tools.length} tools`);
