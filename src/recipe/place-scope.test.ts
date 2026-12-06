import { placementOthers } from "./place-scope.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} (${JSON.stringify(detail)})`);
}
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

check("to and align.to are named; the bed is not a part", same(placementOthers({ object: "a", to: "frame", align: { to: "bed" } }), ["frame"]));
check("a coupling names its driven part and its click", same(placementOthers({ object: "a", couple: { driven: "wheel", click: "pawl" } }), ["wheel", "pawl"]));
check("a loop names its other member", same(placementOthers({ object: "a", loop: { to: "crank", at: [0, 0, 0], toAt: [0, 0, 0] } }), ["crank"]));
const seats = placementOthers({ object: "spring", spring: { from: "block", fromAt: [0, 0, 0], to: "retainer", toAt: [0, 0, 2] } });
check("a spring names both its seats", same(seats, ["block", "retainer"]), seats);
check("spring {remove: true} names no other part", same(placementOthers({ object: "spring", spring: { remove: true } }), []));
const bearing = placementOthers({ object: "bearing", bearing: { bearing: "bearing", inner: "shaft" } });
check("a bearing seat names the bearing and the shaft it seats on", same(bearing, ["bearing", "shaft"]), bearing);
check("bearing {remove: true} names only the bearing", same(placementOthers({ object: "b", bearing: { bearing: "b", remove: true } }), ["b"]));
check("odd values are ignored", same(placementOthers({ object: "a", to: 3, couple: "x", loop: null, spring: [1, 2], bearing: "x" }), []));

if (failed > 0) {
  console.error(`${failed} place-scope test(s) failed`);
  process.exit(1);
}
console.log("place-scope: ok");
