// Run: node tools/ci/release-target.test.mjs (listed in tools/unit-tests.txt).
// release.yml must not upload installers into a release that is already published.
// tools/ci/release-target.sh reads a tag and a releases JSON array on stdin.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "release-target.sh");

const PUBLISHED_MESSAGE =
  "v7.7.1 is already published; this run would add files to it. Bump the version, or delete/convert that release first.";

function run(tag, releases) {
  try {
    const stdout = execFileSync("bash", [script, tag], {
      input: JSON.stringify(releases),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      status: typeof error.status === "number" ? error.status : 1,
      stdout: `${error.stdout ?? ""}`,
      stderr: `${error.stderr ?? ""}`,
    };
  }
}

let failed = 0;
function check(name, condition, detail = "") {
  if (condition) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

function show(name, result) {
  console.log(`${name}: exit ${result.status}`);
  console.log(`  stdout: ${JSON.stringify(result.stdout)}`);
  console.log(`  stderr: ${JSON.stringify(result.stderr)}`);
}

// Other tags sit in each list so a match has to be the requested tag, not the first release.
const published = run("v7.7.1", [
  { id: 1, tag_name: "v7.6.0", draft: true },
  { id: 901, tag_name: "v7.7.1", draft: false },
]);
show("published-match", published);
check("published-match exits 1", published.status === 1, `exit ${published.status}`);
check("published-match message", published.stderr.trim() === PUBLISHED_MESSAGE, JSON.stringify(published.stderr));
check("published-match prints no id", published.stdout.trim() === "", JSON.stringify(published.stdout));

const draft = run("v7.8.0", [
  { id: 901, tag_name: "v7.7.1", draft: false },
  { id: 44, tag_name: "v7.8.0", draft: true },
]);
show("draft-match", draft);
check("draft-match exits 0", draft.status === 0, `exit ${draft.status}`);
check("draft-match prints its id", draft.stdout.trim() === "44", JSON.stringify(draft.stdout));

const none = run("v7.9.0", [
  { id: 901, tag_name: "v7.7.1", draft: false },
  { id: 44, tag_name: "v7.8.0", draft: true },
]);
show("no-match", none);
check("no-match exits 0", none.status === 0, `exit ${none.status}`);
check("no-match prints create", none.stdout.trim() === "create", JSON.stringify(none.stdout));

if (failed > 0) {
  console.error(`${failed} release-target test(s) failed`);
  process.exit(1);
}
console.log("release-target: all tests passed");
