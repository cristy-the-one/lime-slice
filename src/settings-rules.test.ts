import { ADVANCE, ARCS_OFF_REASON, LOCKABLE, LOCKED_ON, SHALLOW_SKINS_ON_REASON, orderFields, sequentialClearance, settingsRules, tallestLast, type PrintOrder, type RuleInput } from "./settings-rules.ts";

let failed = 0;

function check(name: string, cond: boolean, detail = ""): void {
  if (cond) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

function eq(name: string, got: unknown, want: unknown): void {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  check(name, a === b, `${a} vs ${b}`);
}

const flat: RuleInput = { kind: "cartesian", belt: { raftLayers: 0, maxLengthMm: null }, firmware: "klipper", objects: 1 };
const belt: RuleInput = { ...flat, kind: "belt" };
const hidden = (input: RuleInput) => [...settingsRules(input).hidden].sort();

eq("a flat printer with one object hides only the belt block, its length, its raft layers, and the belt's tip under every row", hidden(flat), ["beltFields", "beltMaxLength", "beltRaftLayers", "printOrder", "supportBeltAnchors", "supportBeltHoldThin", "supportStrictStacking"]);
eq("a flat printer with two objects shows the print order", hidden({ ...flat, objects: 2 }), ["beltFields", "beltMaxLength", "beltRaftLayers", "supportBeltAnchors", "supportBeltHoldThin", "supportStrictStacking"]);

// Ruling 1: a belt raft hides Adaptive and drops it from the request.
check("a belt raft hides adaptive layers", settingsRules({ ...belt, belt: { raftLayers: 2, maxLengthMm: null } }).hidden.has("adaptive"));
check("a belt without a raft keeps adaptive layers", !settingsRules(belt).hidden.has("adaptive"));
check("a raft on a flat printer does not hide adaptive layers", !settingsRules({ ...flat, belt: { raftLayers: 2, maxLengthMm: null } }).hidden.has("adaptive"));
const adaptive = { adaptive: true, adaptiveMin: 0.08, adaptiveMax: 0.2, layerHeight: 0.2 };
eq("adaptive is not sent with a raft", settingsRules({ ...belt, belt: { raftLayers: 2, maxLengthMm: null } }).coerce(adaptive), { layerHeight: 0.2 });
eq("adaptive is sent without one", settingsRules(belt).coerce(adaptive), adaptive);

// Ruling 2: a belt hides the print order and never sends it.
check("a belt hides the print order however many objects it holds", settingsRules({ ...belt, objects: 3 }).hidden.has("printOrder"));
const sequential: PrintOrder = { printOrder: "sequential", clearanceMm: 40, gantryMm: 0 };
eq("a belt plate never sends the order", orderFields(settingsRules({ ...belt, objects: 3 }), sequential), {});
eq("a one-object plate never sends the order", orderFields(settingsRules(flat), sequential), {});
eq("a sequential plate sends the order and its clearance", orderFields(settingsRules({ ...flat, objects: 2 }), sequential), { printOrder: "sequential", sequentialClearanceMm: 40 });
eq("a sequential plate sends the gantry too, capped", orderFields(settingsRules({ ...flat, objects: 2 }), { printOrder: "sequential", clearanceMm: 0, gantryMm: 900 }), { printOrder: "sequential", sequentialGantryMm: 500 });
eq("all at once sends nothing", orderFields(settingsRules({ ...flat, objects: 2 }), { printOrder: "all-at-once", clearanceMm: 40, gantryMm: 0 }), {});
eq("the order keys are dropped from a belt's hash input", settingsRules(belt).coerce({ printOrder: "sequential", sequentialClearanceMm: 40, sequentialGantryMm: 20, mesh: "m" }), { mesh: "m" });


// Ruling 6: sequential Arrange keeps the toolhead clearance.
eq("a sequential plate arranges with the typed clearance", sequentialClearance(settingsRules({ ...flat, objects: 2 }), sequential), 40);
eq("a sequential plate with no clearance typed arranges with the engine's 35 mm", sequentialClearance(settingsRules({ ...flat, objects: 2 }), { printOrder: "sequential", clearanceMm: 0, gantryMm: 0 }), 35);
eq("an all-at-once plate has no clearance", sequentialClearance(settingsRules({ ...flat, objects: 2 }), { printOrder: "all-at-once", clearanceMm: 0, gantryMm: 0 }), null);
eq("objects print tallest last", tallestLast([{ id: "a", h: 30 }, { id: "b", h: 10 }, { id: "c", h: 20 }, { id: "d", h: 10 }], (o) => o.h).map((o) => o.id), ["b", "d", "c", "a"]);

// Ruling 8: a belt forces Z-hop and scarf off, so they are hidden and not sent.
check("a belt hides Z-hop and scarf", settingsRules(belt).hidden.has("zHop") && settingsRules(belt).hidden.has("scarf"));
check("a flat printer shows Z-hop and scarf", !settingsRules(flat).hidden.has("zHop") && !settingsRules(flat).hidden.has("scarf"));
const hopAndScarf = { zHop: "smart", zHopHeight: 0.4, zHopMinTravel: 2, scarfSeam: "outer", scarfLength: 10, scarfSteps: 8, scarfStartHeight: 0.15, scarfStartFlow: 0.55, gyroid3d: "blend" };
eq("a belt request carries neither", settingsRules(belt).coerce(hopAndScarf), { gyroid3d: "blend" });
eq("a flat request carries both", settingsRules(flat).coerce(hopAndScarf), hopAndScarf);

// A belt's layer 0 is the leading slice, not the face on the belt: no elephant's foot. The support brim lies on the belt.
eq("a belt hides elephant's foot", settingsRules(belt).hidden.has("elephantsFoot"), true);
eq("a flat printer shows it", settingsRules(flat).hidden.has("elephantsFoot"), false);
check("a belt shows the tip under every row", !settingsRules(belt).hidden.has("supportStrictStacking"));
eq("a flat request does not carry the tip under every row", settingsRules(flat).coerce({ supportStrictStacking: true, mesh: "m" }), { mesh: "m" });
eq("a belt request carries it", settingsRules(belt).coerce({ supportStrictStacking: true, mesh: "m" }), { supportStrictStacking: true, mesh: "m" });
check("a belt shows the belt anchor lines", !settingsRules(belt).hidden.has("supportBeltAnchors"));
check("a flat printer hides them", settingsRules(flat).hidden.has("supportBeltAnchors"));
eq("a flat request carries no belt anchors", settingsRules(flat).coerce({ supportBeltAnchorMm: 10, supportBeltAnchors: true, mesh: "m" }), { mesh: "m" });
eq("a belt request carries them", settingsRules(belt).coerce({ supportBeltAnchorMm: 10, mesh: "m" }), { supportBeltAnchorMm: 10, mesh: "m" });
check("a belt shows the thin belt edges", !settingsRules(belt).hidden.has("supportBeltHoldThin"));
check("a flat printer hides the thin belt edges", settingsRules(flat).hidden.has("supportBeltHoldThin"));
eq("a flat request carries no thin belt edges, but keeps the bridge limit", settingsRules(flat).coerce({ supportBeltHoldThin: true, supportBridgeMm: 5, mesh: "m" }), { supportBridgeMm: 5, mesh: "m" });
eq("a belt request carries both", settingsRules(belt).coerce({ supportBeltHoldThin: true, supportBridgeMm: 5, mesh: "m" }), { supportBeltHoldThin: true, supportBridgeMm: 5, mesh: "m" });
const firstLayer = { elephantsFootCompensationMm: 0.2, xyHoleCompensationMm: 0.1, supportTreeBrimMm: 4, supportZGapMm: 0.3 };
eq("a belt request carries the support brim but no elephant's foot", settingsRules(belt).coerce(firstLayer), { xyHoleCompensationMm: 0.1, supportTreeBrimMm: 4, supportZGapMm: 0.3 });
eq("a flat request carries both", settingsRules(flat).coerce(firstLayer), firstLayer);

// Ruling 10: one advance control, and only the matching field is sent.
eq("Klipper edits pressure advance", [ADVANCE.klipper.label, ADVANCE.klipper.key], ["Pressure advance", "pressureAdvance"]);
eq("Marlin edits linear advance K", [ADVANCE.marlin.label, ADVANCE.marlin.key], ["Linear advance K", "linearAdvance"]);
const printed = { layerHeight: 0.2, printer: { name: "p", pressureAdvance: 0.05, linearAdvance: 0.8 } };
eq("a Klipper request sends pressure advance only", settingsRules(flat).coerce(printed), { layerHeight: 0.2, printer: { name: "p", pressureAdvance: 0.05 } });
eq("a Marlin request sends linear advance only", settingsRules({ ...flat, firmware: "marlin" }).coerce(printed), { layerHeight: 0.2, printer: { name: "p", linearAdvance: 0.8 } });
eq("a state record drops the unused advance too", settingsRules({ ...flat, firmware: "marlin" }).coerce({ pressureAdvance: 0.05, linearAdvance: 0.8 }), { linearAdvance: 0.8 });

// The Klipper limits and the firmware name go to the engine only for a Klipper printer.
const klipperPrinter = { firmware: "klipper", squareCornerVelocity: 5, minimumCruiseRatio: 0.5, extruderCornerVelocity: 1, maxVelocity: 400, maxZVelocity: 20, maxZAccel: 500, maxAccel: 20000 };
eq("a Klipper request keeps firmware and the limits", settingsRules(flat).coerce({ printer: klipperPrinter }), { printer: klipperPrinter });
eq("a Marlin request drops firmware and the limits", settingsRules({ ...flat, firmware: "marlin" }).coerce({ printer: klipperPrinter }), { printer: { maxAccel: 20000 } });
eq("the limit rows show for Klipper and hide for Marlin", [settingsRules(flat).hidden.has("klipperLimits"), settingsRules({ ...flat, firmware: "marlin" }).hidden.has("klipperLimits")], [false, true]);

// Ruling 15: dependent sub-fields are hidden, not disabled.
check("Max length is hidden while the belt is unlimited", settingsRules(belt).hidden.has("beltMaxLength"));
check("Max length shows once the belt has a cap", !settingsRules({ ...belt, belt: { raftLayers: 0, maxLengthMm: 300 } }).hidden.has("beltMaxLength"));
check("Raft layers is hidden while the raft is off", settingsRules(belt).hidden.has("beltRaftLayers"));
check("Raft layers shows once the raft is on", !settingsRules({ ...belt, belt: { raftLayers: 3, maxLengthMm: null } }).hidden.has("beltRaftLayers"));
check("the belt block shows on a belt and hides on a flat printer", !settingsRules(belt).hidden.has("beltFields") && settingsRules(flat).hidden.has("beltFields"));

// Painted only has no overhang angle: the control hides and the request leaves it out.
const angles = { supports: true, supportAngle: 45, supportStyle: "tree" };
check("Automatic shows the overhang angle", !settingsRules(flat).hidden.has("supportAngle"));
check("Off keeps the overhang angle row for the next Automatic", !settingsRules({ ...flat, supportMode: "off" }).hidden.has("supportAngle"));
check("Painted only hides the overhang angle", settingsRules({ ...flat, supportMode: "paint" }).hidden.has("supportAngle"));
eq("Painted only does not send the angle", settingsRules({ ...flat, supportMode: "paint" }).coerce(angles), { supports: true, supportStyle: "tree" });
eq("Automatic sends the angle", settingsRules({ ...flat, supportMode: "auto" }).coerce(angles), angles);

// A firmware that takes no G2/G3 locks Arc fit off and says why; the request keeps the user's choice.
const ir3: RuleInput = { ...belt, firmwareArcs: false };
const ir3Rules = settingsRules(ir3);
check("the IR3 V2's firmware takes no arcs", ir3Rules.firmwareArcs === false);
eq("Arc fit is locked with the Klipper reason", ir3Rules.disabled.get("arcFit"), ARCS_OFF_REASON.klipper);
check("the reason starts with what the firmware lacks", ARCS_OFF_REASON.klipper.startsWith("This printer's firmware doesn't accept G2/G3 arcs"));
check("Arc fit stays shown", !ir3Rules.hidden.has("arcFit"));
eq("the request keeps arcFit for a printer that allows it", ir3Rules.coerce({ arcFit: true, printer: { firmwareArcs: false } }), { arcFit: true, printer: { firmwareArcs: false } });
check("Klipper that does not say takes no arcs", settingsRules(flat).firmwareArcs === false && settingsRules(flat).disabled.has("arcFit"));
check("Klipper with [gcode_arcs] takes them", settingsRules({ ...flat, firmwareArcs: true }).firmwareArcs && settingsRules({ ...flat, firmwareArcs: true }).disabled.size === 0);
check("Marlin that does not say takes arcs", settingsRules({ ...flat, firmware: "marlin" }).firmwareArcs && !settingsRules({ ...flat, firmware: "marlin" }).disabled.has("arcFit"));
eq("Marlin without ARC_SUPPORT is told what to build", settingsRules({ ...flat, firmware: "marlin", firmwareArcs: false }).disabled.get("arcFit"), ARCS_OFF_REASON.marlin);
check("the reason names [gcode_arcs] on Klipper", ARCS_OFF_REASON.klipper.includes("[gcode_arcs]"));
// A belt always fills shallow slopes: the row is locked on and says why; the request keeps the choice for a flat printer.
eq("Skin on shallow slopes is locked on a belt", settingsRules(belt).disabled.get("shallowSkins"), SHALLOW_SKINS_ON_REASON);
check("and held on, where Arc fit is held off", LOCKED_ON.has("shallowSkins") && !LOCKED_ON.has("arcFit"));
check("what a lock holds on, it can lock", [...LOCKED_ON].every((id) => LOCKABLE.has(id)));
check("a flat printer leaves it to the user", !settingsRules(flat).disabled.has("shallowSkins"));
eq("a belt request keeps the user's choice", settingsRules(belt).coerce({ shallowSkins: true }), { shallowSkins: true });
eq("a Marlin request drops the Klipper firmware name but keeps firmwareArcs", settingsRules({ ...flat, firmware: "marlin" }).coerce({ printer: { firmware: "klipper", firmwareArcs: true, maxAccel: 5000 } }), { printer: { firmwareArcs: true, maxAccel: 5000 } });

if (failed) {
  console.error(`${failed} failed`);
  throw new Error(`${failed} failed`);
}
console.log("settings-rules: hidden controls, request coercion, order ok");
