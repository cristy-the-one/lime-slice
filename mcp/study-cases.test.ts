import assert from "node:assert/strict";
import { stressMethods } from "./session/stress.ts";
import type { Session } from "./session.ts";
import type { PlateObject } from "./session/shared.ts";
import { emptyStudy, type ObjectStudy } from "../src/sim/study.ts";
const studies = [emptyStudy(), emptyStudy(), emptyStudy()];
let calls = 0, separate = 0, refuseBatch = false;
const context = {
  stressCells: null,
  slicedStudyBody(_obj: unknown, study: ObjectStudy) {
    const i = studies.indexOf(study);
    return {payload: JSON.stringify({request:{part:"same"},study:{holds:["bed"],card:{e:2000},checkResolution:false,loads:[{force:[0,0,-i-1]}]}}),study};
  },
  async solveSliced(_obj: unknown, study: ObjectStudy) {
    separate++;
    return {ok: studies.indexOf(study)!==1, maxDisplacementMm:studies.indexOf(study)+1, reason:"case refusal"};
  },
  engine: {simStudy(body: string) {
    calls++;
    const sent = JSON.parse(body) as {study:{loadCases:{name:string;loads:unknown[]}[]}};
    assert.deepEqual(sent.study.loadCases.map(row=>row.name),["case-2","case-1","case-0"]);
    assert.ok(sent.study.loadCases.every(row=>row.loads.length===1));
    if (refuseBatch) return '{"ok":false,"reason":"one case refused"}';
    return JSON.stringify({ok:true,report:{trust:"usable",maxDisplacementMm:3,massG:5,minSafetyFactor:null,caseSummaries:sent.study.loadCases.map(row=>({name:row.name,maxDisplacementMm:Number(row.name.slice(5))+1,minSafetyFactor:null,massG:5}))},slice:{seconds:10,filamentG:2}});
  }},
};
const result = await stressMethods.solveSlicedCases.call(context as unknown as Session, {} as PlateObject, studies);
assert.equal(calls,1); assert.equal(separate,0);
assert.deepEqual(result.map(row=>row.maxDisplacementMm),[1,2,3]);
assert.ok(result.every(row=>row.slicerSeconds===10 && row.massG===5));
refuseBatch=true;
const failed = await stressMethods.solveSlicedCases.call(context as unknown as Session, {} as PlateObject, studies);
assert.equal(separate,3); assert.equal(failed[1]!.ok,false); assert.equal(failed[0]!.ok,true); assert.equal(failed[2]!.ok,true);
studies[0]!.constraints = [{kind:"maxDeflectionMm",value:1}];
const priorCalls = calls;
await stressMethods.solveSlicedCases.call(context as unknown as Session, {} as PlateObject, studies);
assert.equal(calls,priorCalls); assert.equal(separate,6);
console.log("study-cases: one engine call for all loads; every case result and individual refusal preserved");
