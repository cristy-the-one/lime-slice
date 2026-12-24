/**
 * Pose's list of parts as a tree: folding, looking for a name, and what has to open for a part to show.
 * Run: node --experimental-strip-types --no-warnings src/pose-tree.test.ts
 */
import { nextFound, partRows, partsAbove, wordsIn, type TreeMember } from "./pose-tree.ts";

let failed = 0;
function eq(name: string, got: unknown, want: unknown): void {
  const left = JSON.stringify(got), right = JSON.stringify(want);
  if (left === right) return;
  failed += 1;
  console.error(`FAIL ${name}\n  got  ${left}\n  want ${right}`);
}

const names: Record<string, string> = { f: "Frame", s: "Shaft", c1: "Cam 1", c2: "Cam 2", k: "Crank", h: "Handle", w: "Wing left", x: "Feather 12 left" };
const nameOf = (id: string) => names[id];
const crane: TreeMember[] = [
  { object: "f", parent: null }, { object: "s", parent: "f" }, { object: "c1", parent: "s" }, { object: "c2", parent: "s" },
  { object: "k", parent: "s" }, { object: "h", parent: "k" }, { object: "w", parent: "f" }, { object: "x", parent: "w" },
];
const drawn = (folded: string[], words = "") => partRows(crane, nameOf, new Set(folded), words).map((row) => `${".".repeat(row.depth)}${row.folded ? "+" : ""}${row.name}`);

eq("open, each part stands under its parent", drawn([]), ["Frame", ".Shaft", "..Cam 1", "..Cam 2", "..Crank", "...Handle", ".Wing left", "..Feather 12 left"]);
eq("a folded parent hides what is under it, at any depth", drawn(["s"]), ["Frame", ".+Shaft", ".Wing left", "..Feather 12 left"]);
eq("a fold inside a fold is kept for when the outer one opens", [drawn(["s", "k"]), drawn(["k"])], [["Frame", ".+Shaft", ".Wing left", "..Feather 12 left"], ["Frame", ".Shaft", "..Cam 1", "..Cam 2", "..+Crank", ".Wing left", "..Feather 12 left"]]);
eq("a part with nothing under it does not fold", drawn(["h", "c1"]), drawn([]));
eq("how many parts are under each", partRows(crane, nameOf, new Set(["s"])).map((row) => row.under), [7, 4, 1, 0]);

eq("a name is found with its parents above it, folded or not", drawn(["f", "s", "k"], "handle"), ["Frame", ".Shaft", "..Crank", "...Handle"]);
eq("several words in any order, in any case", drawn([], "LEFT feather"), ["Frame", ".Wing left", "..Feather 12 left"]);
eq("only the found parts carry the marks", partRows(crane, nameOf, new Set(), "cam").map((row) => [row.name, row.hits]), [["Frame", []], ["Shaft", []], ["Cam 1", [[0, 3]]], ["Cam 2", [[0, 3]]]]);
eq("a parent that is found keeps out the parts under it that are not", drawn([], "shaft"), ["Frame", ".Shaft"]);
eq("nothing found is no rows", drawn([], "rudder"), []);
eq("spaces alone look for nothing", drawn(["s"], "  "), drawn(["s"]));
eq("words that follow each other in the name are one mark", wordsIn("Cam 12", "12 cam"), [[0, 6]]);
eq("words side by side are one mark", wordsIn("Feather", "fea ath"), [[0, 5]]);
eq("words apart are two marks", wordsIn("Wing left", "left wi"), [[0, 2], [5, 9]]);

// A member that is no longer on the plate has no row of its own; what hangs on it still shows.
eq("a part that is gone leaves its children listed", partRows(crane, (id) => (id === "s" ? undefined : names[id]), new Set()).map((row) => row.name), ["Frame", "Cam 1", "Cam 2", "Crank", "Handle", "Wing left", "Feather 12 left"]);
eq("a loop of parents ends", partRows([{ object: "f", parent: null }, { object: "s", parent: "k" }, { object: "k", parent: "s" }], nameOf, new Set()).map((row) => row.name), ["Frame"]);

eq("what is above a part, the nearest first", [partsAbove(crane, "h"), partsAbove(crane, "f"), partsAbove(crane, "none")], [["k", "s", "f"], [], []]);
eq("the next found part goes round", [nextFound(["a", "b", "c"], null, 1), nextFound(["a", "b", "c"], "c", 1), nextFound(["a", "b", "c"], "a", -1), nextFound(["a", "b", "c"], "z", -1), nextFound([], "a", 1)], ["a", "a", "c", "c", null]);

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("pose-tree: folding, finding and what is above ok");
