/** The table of Model's tool cards: every id once, every condition a word that means something, every number of a part on the card. */
import { GEAR_ROWS, PART_LISTS, PART_ROWS, PRIMITIVE_ROWS, fieldsFrom } from "../model-fields.ts";
import { MODEL_TOOLS } from "../model-drag.ts";
import { PART_GROUPS } from "../model-part.ts";
import { PRIMITIVES, type PrimitiveSpec } from "../model-primitive.ts";
import { check, done, eq } from "../test-kit.ts";
import { CONDITIONS, MODES, PART_DRESS, modeDefault, toolCard, type ModeId } from "./model-cards.ts";

const card = toolCard().markup;
const ids = [...card.matchAll(/ id="([\w-]+)"/g)].map((match) => match[1]!);
eq("every id is on the card once", ids.filter((id, i) => ids.indexOf(id) !== i), []);

const parts: string[] = PART_GROUPS.flatMap((group) => group.kinds.map((kind) => kind.id));
const words: Partial<Record<(typeof CONDITIONS)[number], readonly string[]>> = {
  for: MODEL_TOOLS,
  prim: PRIMITIVES.map((entry) => entry.kind),
  partKind: [...parts, "plate-free", "bracket-free", "plate-sized", "bracket-sized", "bearing-seat"],
  shape: Object.keys(MODES.modelFeatShape.options),
  cell: Object.keys(MODES.modelArrCell.options),
  chamfer: Object.keys(MODES.modelChamferForm.options),
  bool: Object.keys(MODES.modelBoolOp.options),
  when: Object.keys(MODES.modelEdgeModes.options),
  mode: Object.keys(MODES.modelPatMode.options),
};
for (const [name, known] of Object.entries(words)) {
  // Only a row's own conditions: a group's buttons carry their value under the same names.
  const asked = [...card.matchAll(new RegExp(`<(?:label|p|div|details)[^>]*? data-${name.replace("K", "-k")}="([^"]*)"`, "g"))].flatMap((match) => match[1]!.split(" "));
  check(`rows ask about ${name}`, asked.length > 0);
  eq(`every ${name} a row asks for exists`, [...new Set(asked)].filter((word) => !known.includes(word)), []);
}
for (const id of Object.keys(MODES) as ModeId[]) check(`${id} opens on one of its options, or on none`, modeDefault(id) === "" || modeDefault(id) in MODES[id].options);

const rows = [...Object.values(PRIMITIVE_ROWS).flat(), ...Object.values(PART_ROWS).flat(), ...Object.values(PART_LISTS).flat(), ...Object.values(GEAR_ROWS)];
eq("every number and list of a primitive or a part has its field", [...new Set(rows.map(([, id]) => id))].filter((id) => !ids.includes(id)), []);
eq("every field a part kind words its own way is on the card", Object.keys(PART_DRESS).filter((id) => !ids.includes(id)), []);
check("each of them says what the other kinds read", Object.values(PART_DRESS).every((by) => by.other !== undefined));

const spec = (more: Partial<PrimitiveSpec>): PrimitiveSpec => ({ primitive: "part", origin: [0, 0, 0], size: [0, 0, 0], radius: 0, height: 0, turn: [0, 0, 0], ...more });
eq("a stored part shows its own numbers", fieldsFrom(PART_ROWS.collar, spec({ diameter: 16, bore: 9, height: 7, setScrew: 4 })), { modelPartDiameter: 16, modelPartBore: 9, modelPartLength: 7, modelPartScrew: 4 });
eq("one that names none shows what the kind opens on", fieldsFrom(PART_ROWS.collar, spec({})), { modelPartDiameter: 14, modelPartBore: 8, modelPartLength: 6, modelPartScrew: 3 });
eq("a plate's 0 is the table's size", fieldsFrom(PART_ROWS.plate, spec({ size: [90, 0, 0] })), { modelPartWidth: 90, modelPartDepth: 60, modelPartGauge: 4, modelPartHoles: 4, modelPartPitch: 0, modelPartAllowance: 0.2 });
done("model-cards: ok");
