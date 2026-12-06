import assert from "node:assert/strict";
import { bearingSizeNames, bearingFormsFor, bearingNameForForm, bearingRowText } from "./model-part.ts";
import { editPanel } from "./model-edit.ts";
assert.equal(bearingSizeNames("ball")[0], "608");
assert.deepEqual(bearingSizeNames("roller"), ["NU202", "NU203", "NU204"]);
assert.ok(bearingSizeNames("roller", "nj").includes("NJ204"));
assert.ok(bearingSizeNames("needle", "rna").includes("RNA4900"));
assert.deepEqual(bearingFormsFor("needle", "HK0810"), ["hk"]);
assert.deepEqual(bearingFormsFor("needle", "RNA4900"), ["na", "rna"]);
assert.equal(bearingNameForForm("NU204", "nj"), "NJ204");
assert.equal(bearingNameForForm("NA4900", "rna"), "RNA4900");
assert.equal(bearingNameForForm("HK0810", "na"), "HK0810");
assert.equal(bearingNameForForm("custom", "nj"), "custom");
for (const [rolling, form, nominal] of [["roller", "nj", "NJ204"], ["needle", "hk", "HK0810"], ["needle", "rna", "RNA4900"]] as const) {
  const panel = editPanel({ kind: "root", primitive: "part", partKind: "bearing", rolling, form, nominal, origin: [0,0,0], size: [0,0,0], radius: 0, height: 0, turn: [0,0,0] }, { m: [1,0,0,0,1,0,0,0,1], t: [0,0,0] }, [0,0,0]);
  assert.equal(panel.rolling, rolling);
  assert.equal(panel.form, form);
  assert.equal(panel.nominal, nominal);
  assert.ok(panel.fields.modelPartElementLength! > 0);
  assert.ok(panel.fields.modelPartElements! >= 3);
}
assert.match(bearingRowText({ partKind: "bearing", rolling: "roller", form: "nu", nominal: "NU204", height: 0 }), /12 rollers ⌀7.5.*pitch ⌀34.*derived/);
console.log("model-part: catalogue choices, form preservation and roller/needle edit fields passed");
