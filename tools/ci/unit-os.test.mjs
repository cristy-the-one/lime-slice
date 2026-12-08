/**
 * Keeps the `# os` tags in tools/unit-tests.txt honest (CI C4).
 *
 * "MCP server (Windows)" runs only the tagged files on a pull request (`node tools/run-unit.mjs --only os`); the
 * Platforms workflow runs the whole list there every night, and Linux runs the whole list on every pull request.
 * A file is tagged when it touches the operating system: it starts a process, opens a socket, makes a temporary
 * folder, writes, renames or deletes a file, or branches on the platform. Those are the places Windows behaves
 * differently (a locked file, a path, a junction, a child that will not die); 2026-12-02's Windows-only failure
 * was an EBUSY unlink in mcp/recipe-find.test.ts.
 *
 * The check: a listed file that uses one of the markers below carries `# os`, unless EXEMPT says why it is plain
 * TypeScript anyway; and a tagged file uses a marker, unless EXTRA says why it is kept. In doubt, tag it.
 *
 * Run: node tools/ci/unit-os.test.mjs (listed in tools/unit-tests.txt).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** What touches the operating system in a test file. */
export const OS_MARKERS =
  /child_process|\bspawn(?:Sync)?\(|\bexecFile|\bexecSync|\bfork\(|process\.platform|\bwin32\b|\bAPPDATA\b|\bLOCALAPPDATA\b|\bhomedir\(|createServer|node:net|node:http|node:worker|\bWorker\(|symlink|junction\(|\bmkdtemp|\btmpdir\(|\bwriteFile|\bappendFile|\bmkdir(?:Sync)?\(|\brm(?:Sync)?\(|\brmdir|\brename(?:Sync)?\(|\bunlink(?:Sync)?\(|\butimes|\bcopyFile|\bcpSync|process\.kill/;

/** Files that match a marker but test nothing the OS can change, and why. */
export const EXEMPT = new Map([
  ["src/modeling/index.test.ts", "names child_process only inside the banned-import pattern it checks src/modeling against"],
  ["tools/ci/", "CI scripts that run only on the Linux runner (what changed, release target, coverage checks)"],
]);

/** Files tagged without a marker, and why. */
export const EXTRA = new Map([
  ["src/windows-quiet.test.ts", "checks the Windows process, console and shell-hook flags in the sources (C4 review)"],
]);

const exemptWhy = (file) => [...EXEMPT].find(([key]) => (key.endsWith("/") ? file.startsWith(key) : file === key))?.[1];

/** tools/unit-tests.txt as { file, tagged } rows. */
export function listed(text) {
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    const file = raw.replace(/#.*$/, "").trim();
    if (!file) continue;
    rows.push({ file, tagged: /\B#\s*os\b/.test(raw) });
  }
  return rows;
}

let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

// The tag parser and the markers on small cases.
const rows = listed("a.test.ts # os\nb.test.ts # serial - slow\nc.test.ts # os # serial - stdio\n# os comment only\nd.test.ts # osmosis\n");
ok("listed reads the # os tag", JSON.stringify(rows.map((r) => [r.file, r.tagged])) === JSON.stringify([["a.test.ts", true], ["b.test.ts", false], ["c.test.ts", true], ["d.test.ts", false]]), JSON.stringify(rows));
ok("a temporary folder is a marker", OS_MARKERS.test('const dir = mkdtempSync(join(tmpdir(), "x-"));'));
ok("a child process is a marker", OS_MARKERS.test('import { spawn } from "node:child_process";'));
ok("cpus() is not a marker", !OS_MARKERS.test('import { cpus } from "node:os";'));
ok("a geometric T-junction is not a marker", !OS_MARKERS.test('check("T-junction: split", true);'));
ok("readFileSync of a fixture is not a marker", !OS_MARKERS.test('const text = readFileSync(new URL("./x.json", import.meta.url), "utf8");'));

const list = listed(readFileSync(join(root, "tools", "unit-tests.txt"), "utf8"));
let tagged = 0;
for (const { file, tagged: isTagged } of list) {
  const path = join(root, file);
  if (!existsSync(path)) {
    ok(`${file} exists`, false);
    continue;
  }
  const touches = OS_MARKERS.test(readFileSync(path, "utf8"));
  if (isTagged) tagged += 1;
  if (touches && !isTagged) {
    ok(`${file} touches the OS, so tools/unit-tests.txt tags it # os`, exemptWhy(file) !== undefined, "(or add it to EXEMPT in tools/ci/unit-os.test.mjs with the reason)");
  }
  if (isTagged && !touches) {
    ok(`${file} is tagged # os but touches nothing in OS_MARKERS`, EXTRA.has(file), "(drop the tag, or add it to EXTRA with the reason)");
  }
  if (isTagged && exemptWhy(file) !== undefined) {
    ok(`${file} is both tagged # os and exempt`, false);
  }
}
for (const file of EXTRA.keys()) {
  ok(`EXTRA ${file} is tagged # os`, list.some((row) => row.file === file && row.tagged));
}
ok("some files are tagged # os", tagged > 0);

if (failed > 0) process.exit(1);
console.log(`unit os tags ok: ${tagged} of ${list.length} files run on Windows pull requests`);
