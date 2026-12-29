/**
 * The one harness of the unit and server tests. Each file is its own node process (tools/run-unit.mjs), so the count is
 * the file's. A failed check is printed and the process exits with 1, also when the file never asks.
 */
let failures = 0;

function said(detail: unknown): string {
  if (detail === undefined || detail === "") return "";
  return `: ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 3000)}`;
}

/** `detail` is printed when the check fails: what was got instead. */
export function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) return;
  failures += 1;
  console.error(`FAIL ${name}${said(detail)}`);
}

/** The two are the same as JSON. */
export function eq(name: string, got: unknown, want: unknown): void {
  const left = JSON.stringify(got), right = JSON.stringify(want);
  check(name, left === right, `\n  got  ${left}\n  want ${right}`);
}

/** The file's last line: `summary` is printed when every check held. */
export function done(summary: string): void {
  if (!failures) console.log(summary);
}

process.on("exit", (code) => {
  if (!failures) return;
  console.error(`${failures} failed`);
  if (!code) process.exitCode = 1;
});
