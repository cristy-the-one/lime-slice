import { isSkpName, sketchupVersion, skpNote, skpProgressText, type SkpImportReply, type SkpNotePart } from "./skp-note.ts";

let failed = 0;

function eq<T>(name: string, actual: T, expected: T): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  failed += 1;
  console.error(`FAIL ${name}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`);
}

const NOTHING_LEFT = { hidden: 0, hiddenTags: 0, looseLines: 0, backSides: 0, images: 0, textures: 0 };

function read(extra: Partial<SkpImportReply> = {}): SkpImportReply {
  return {
    sketchup: "{17.0.1}",
    parts: [],
    partsInFile: 2,
    joined: false,
    placedTriangles: 352,
    turnedFaces: 0,
    leftOut: { ...NOTHING_LEFT },
    materials: [],
    unreadRootEntities: 0,
    ...extra,
  };
}

function part(name: string, extra: Partial<SkpNotePart> = {}): SkpNotePart {
  return { name, triangles: 12, openEdges: 0, turnedFaces: 0, unturnablePieces: 0, dontPrint: false, ...extra };
}

// The plan's section 6: OpenSKP's chair and table, both open.
eq(
  "the chair and table of section 6",
  skpNote("chair_and_table.skp", read(), [part("Chair", { triangles: 188, openEdges: 64 }), part("Table", { triangles: 164, openEdges: 64 })]),
  {
    text: "chair_and_table.skp: 2 parts from SketchUp 2017, 352 triangles. Both have open edges: Chair (64), Table (64). Close holes is in each part's panel.",
    tone: "warn",
  },
);

eq(
  "closed parts make an info note with only the count",
  skpNote("box.skp", read({ sketchup: "{25.0.575}" }), [part("Box")]),
  { text: "box.skp: 1 part from SketchUp 2025, 12 triangles.", tone: "info" },
);

eq(
  "some of several parts open",
  skpNote("house.skp", read(), [part("Roof", { openEdges: 4 }), part("Deck"), part("Wall west", { openEdges: 1 }), part("Door")]).text,
  "house.skp: 4 parts from SketchUp 2017, 48 triangles. 2 of 4 parts have open edges: Roof (4), Wall west (1). Close holes is in each part's panel.",
);

eq(
  "one of several parts open",
  skpNote("house.skp", read(), [part("Roof", { openEdges: 4 }), part("Deck"), part("Door")]).text,
  "house.skp: 3 parts from SketchUp 2017, 36 triangles. 1 of 3 parts has open edges: Roof (4). Close holes is in each part's panel.",
);

eq(
  "all of many parts open",
  skpNote("a.skp", read(), ["A", "B", "C"].map((name) => part(name, { openEdges: 2 }))).text,
  "a.skp: 3 parts from SketchUp 2017, 36 triangles. All 3 have open edges: A (2), B (2), C (2). Close holes is in each part's panel.",
);

eq(
  "a lone open part",
  skpNote("a.skp", read(), [part("Lid", { openEdges: 1 })]).text,
  "a.skp: 1 part from SketchUp 2017, 12 triangles. Lid has 1 open edge. Close holes is in its panel.",
);

eq(
  "more than six open parts are cut to five and a count",
  skpNote("a.skp", read(), ["A", "B", "C", "D", "E", "F", "G"].map((name) => part(name, { openEdges: 1 }))).text,
  "a.skp: 7 parts from SketchUp 2017, 84 triangles. All 7 have open edges: A (1), B (1), C (1), D (1), E (1), 2 more. Close holes is in each part's panel.",
);

eq(
  "faces of one part turned",
  skpNote("a.skp", read({ turnedFaces: 12 }), [part("Bracket", { turnedFaces: 12 }), part("Base")]).text,
  "a.skp: 2 parts from SketchUp 2017, 24 triangles. 12 faces of Bracket faced inward and were turned.",
);

eq(
  "one face turned",
  skpNote("a.skp", read({ turnedFaces: 1 }), [part("Reversed box", { turnedFaces: 1 })]).text,
  "a.skp: 1 part from SketchUp 2017, 12 triangles. 1 face of Reversed box faced inward and was turned.",
);

eq(
  "faces of several parts turned",
  skpNote("a.skp", read({ turnedFaces: 15 }), [part("Bracket", { turnedFaces: 12 }), part("Lid", { turnedFaces: 3 })]).text,
  "a.skp: 2 parts from SketchUp 2017, 24 triangles. 15 faces faced inward and were turned: Bracket (12), Lid (3).",
);

eq(
  "a part whose faces cannot agree warns",
  skpNote("a.skp", read(), [part("Strip", { unturnablePieces: 1 })]),
  { text: "a.skp: 1 part from SketchUp 2017, 12 triangles. Some faces of Strip could not be made to face one way and were left as drawn.", tone: "warn" },
);

eq(
  "a flat part is set to Don't print",
  skpNote("plan.skp", read(), [part("Floor plan", { dontPrint: true })]),
  { text: "plan.skp: 1 part from SketchUp 2017, 12 triangles. Floor plan encloses nothing, so it is set to Don't print.", tone: "info" },
);

eq(
  "a flat part's open edges are not offered to Close holes: it does not print",
  skpNote("chair_and_table.skp", read(), [part("Chair"), part("Rug", { triangles: 2, openEdges: 4, dontPrint: true }), part("Table")]),
  { text: "chair_and_table.skp: 3 parts from SketchUp 2017, 26 triangles. Rug encloses nothing, so it is set to Don't print.", tone: "info" },
);

eq(
  "open parts are counted among the ones that print",
  skpNote("a.skp", read(), [part("Lid", { openEdges: 3 }), part("Base"), part("Plan", { openEdges: 4, dontPrint: true })]).text,
  "a.skp: 3 parts from SketchUp 2017, 36 triangles. 1 of 2 parts has open edges: Lid (3). Close holes is in each part's panel. Plan encloses nothing, so it is set to Don't print.",
);

eq(
  "two flat parts",
  skpNote("plan.skp", read(), [part("Rug", { dontPrint: true }), part("Chair"), part("Mat", { dontPrint: true })]).text,
  "plan.skp: 3 parts from SketchUp 2017, 36 triangles. Rug and Mat enclose nothing, so they are set to Don't print.",
);

eq(
  "one loose line left out",
  skpNote("a.skp", read({ leftOut: { ...NOTHING_LEFT, looseLines: 1, backSides: 300 } }), [part("A")]).text,
  "a.skp: 1 part from SketchUp 2017, 12 triangles. 1 loose line was left out.",
);

eq(
  "the parts file: hidden, hidden tag, loose line, one face turned, one part open (back sides never said)",
  skpNote(
    "parts_vff.skp",
    read({ sketchup: "{21.0.339}", turnedFaces: 1, leftOut: { hidden: 1, hiddenTags: 1, looseLines: 1, backSides: 72, images: 0, textures: 0 } }),
    [part("Red box"), part("Open box", { triangles: 10, openEdges: 4 }), part("Reversed box", { turnedFaces: 1 }), part("Cube plain"), part("Cube blue"), part("Cube mirrored")],
  ),
  {
    text: "parts_vff.skp: 6 parts from SketchUp 2021, 70 triangles. 1 of 6 parts has open edges: Open box (4). Close holes is in each part's panel. 1 face of Reversed box faced inward and was turned. 1 hidden item, 1 item on a hidden tag and 1 loose line were left out.",
    tone: "warn",
  },
);

eq(
  "many of each kind left out",
  skpNote("a.skp", read({ leftOut: { hidden: 3, hiddenTags: 2, looseLines: 41, backSides: 0, images: 1, textures: 2 } }), [part("A")]).text,
  "a.skp: 1 part from SketchUp 2017, 12 triangles. 3 hidden items, 2 items on hidden tags, 41 loose lines and 1 image were left out.",
);

eq(
  "over 200 parts come in as one object, and that warns",
  skpNote("garden_studio.skp", read({ joined: true, partsInFile: 1240 }), [part("garden_studio", { triangles: 2632 })]),
  {
    text: "garden_studio.skp has 1,240 parts; it came in as one object. Hide tags in SketchUp, or group parts, to bring it in part by part.",
    tone: "warn",
  },
);

eq(
  "a classic file that lost entities says how many",
  skpNote("old.skp", read({ sketchup: "{5.0.1}", unreadRootEntities: 3 }), [part("A")]),
  { text: "old.skp: 1 part from SketchUp 5, 12 triangles. 3 items at the top of the file could not be read and are missing.", tone: "warn" },
);

eq("thousands are grouped", skpNote("a.skp", read(), [part("A", { triangles: 291561 })]).text, "a.skp: 1 part from SketchUp 2017, 291,561 triangles.");

eq("SketchUp versions", ["{17.0.1}", "{8.0.4811}", "{3.0}", "2026", "", "junk"].map(sketchupVersion), [
  "SketchUp 2017",
  "SketchUp 8",
  "SketchUp 3",
  "SketchUp 2026",
  "SketchUp",
  "SketchUp",
]);

eq("progress: reading, then each part, and one part reads as reading", [
  skpProgressText("house.skp", null),
  skpProgressText("house.skp", { step: "reading", stage: "tlv_walk", current: 3, total: 9 }),
  skpProgressText("house.skp", { step: "building", part: 37, parts: 120 }),
  skpProgressText("house.skp", { step: "building", part: 1, parts: 1 }),
], ["Reading house.skp…", "Reading house.skp…", "Building part 37 of 120…", "Reading house.skp…"]);

eq("the extension in any case", ["a.skp", "B.SKP", "c.skb", "skp", "d.skp.stl"].map(isSkpName), [true, true, false, false, false]);

if (failed > 0) {
  console.error(`${failed} skp-note check(s) failed`);
  process.exit(1);
}
console.log("skp-note: all checks passed");
