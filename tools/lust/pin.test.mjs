// Run: node tools/lust/pin.test.mjs (listed in tools/unit-tests.txt).
// One lust release is pinned for four packages, and install.sh / zig.sh select the Intel macOS
// package when LUST_TARGET is x86_64-apple-darwin (the Intel dmg is built on an arm64 runner).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

let failed = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

const version = readFileSync(join(here, "LUST_VERSION"), "utf8").trim();
check("LUST_VERSION is a release", /^\d+\.\d+\.\d+$/.test(version), version);

const rows = readFileSync(join(here, "LUST_SHA256"), "utf8").trim().split(/\n/).filter((line) => line.trim() !== "");
check("LUST_SHA256 has four rows", rows.length === 4, `${rows.length} rows`);
const keys = rows.map((row) => row.split(/\s+/)[0]);
for (const key of ["x86_64-windows", "x86_64-linux", "aarch64-macos", "x86_64-macos"]) {
  check(`pin row ${key}`, keys.includes(key), keys.join(","));
}
for (const row of rows) {
  const parts = row.split(/\s+/);
  check(`${parts[0]} hash is 64 hex`, /^[0-9a-f]{64}$/.test(parts[1] ?? ""), parts[1] ?? "");
  check(`${parts[0]} names its archive`, (parts[2] ?? "").startsWith(`lust-${version}-${parts[0]}.`), parts[2] ?? "");
}

const pin = readFileSync(join(here, "pin.sh"), "utf8");
check("pin.sh fetches x86_64-macos:tar.gz", pin.includes("x86_64-macos:tar.gz"));

function printKey(script, env) {
  try {
    const stdout = execFileSync("bash", [join(here, script), "--print-key"], {
      cwd: root,
      env: { ...process.env, ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout: stdout.trim(), stderr: "" };
  } catch (error) {
    return {
      status: typeof error.status === "number" ? error.status : 1,
      stdout: `${error.stdout ?? ""}`.trim(),
      stderr: `${error.stderr ?? ""}`.trim(),
    };
  }
}

// The host row is whichever package this machine installs. Windows CI is x86_64-windows; Linux CI is x86_64-linux.
const hostKey = process.platform === "win32" ? "x86_64-windows" : process.platform === "darwin" ? (process.arch === "arm64" ? "aarch64-macos" : "x86_64-macos") : "x86_64-linux";
const intel = printKey("install.sh", { LUST_TARGET: "x86_64-apple-darwin" });
check("install.sh selects x86_64-macos for x86_64-apple-darwin", intel.status === 0 && intel.stdout === "x86_64-macos", JSON.stringify(intel));
const intelKey = printKey("install.sh", { LUST_TARGET: "x86_64-macos" });
check("install.sh selects x86_64-macos for the package key", intelKey.status === 0 && intelKey.stdout === "x86_64-macos", JSON.stringify(intelKey));
const host = printKey("install.sh", { LUST_TARGET: "" });
check("install.sh without LUST_TARGET stays on this host", host.status === 0 && host.stdout === hostKey, JSON.stringify(host));
const zig = printKey("zig.sh", { LUST_TARGET: "x86_64-apple-darwin" });
check("zig.sh selects x86_64-macos for x86_64-apple-darwin", zig.status === 0 && zig.stdout === "x86_64-macos", JSON.stringify(zig));
const zigHost = printKey("zig.sh", { LUST_TARGET: "" });
check("zig.sh without LUST_TARGET stays on this host", zigHost.status === 0 && zigHost.stdout === hostKey, JSON.stringify(zigHost));

if (failed > 0) {
  console.error(`pin: ${failed} failed`);
  process.exit(1);
}
console.log("pin: all passed");
