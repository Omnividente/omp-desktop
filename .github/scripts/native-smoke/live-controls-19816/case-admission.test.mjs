import test from "node:test"
import assert from "node:assert/strict"
import {source,tree,coreSha,registrationSha,caseOrder,verdict,collectCases} from "./case-admission.mjs"
const identity={witness:"a".repeat(40),run:"99"},desktop="b".repeat(64),child={status:0,signal:null,error:false}
const good=()=>({case:"narrow16",source,tree,coreSha,registrationSha,witness:identity.witness,run:identity.run,attempt:"1",os:"Windows",desktop,runtimeVersion:"19.8.16",runtimeSha:"b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",releaseId:501815505,status:"passed",cleanup:{status:"complete",hostStopped:true,daemonClean:true,remaining:0,failureStage:null},egress:{effectivePolicy:true,reverified:true,initialProcessesAbsent:true,finalProcessesAbsent:true,cleaned:true,cleanupStatus:"removed",cleanupAttempted:true,externalProbe:false},finalIsolation:{ordinaryProtectedPathsAbsent:true,providerClosed:true},windowsKnownFolders:{accepted:true,ordinaryProtectedPathsAbsent:true}})
const result=(c,r)=>verdict("narrow16",c,r,identity,desktop)
test("current stock paths first, old .15 then separate .14 exit-only",()=>assert.deepEqual(caseOrder,["narrow16","explicit16","reload15","legacyExit"]))
test("contained GUI failure may collect later cases but cannot pass aggregate",()=>{
 assert.deepEqual(result(child,good()),{safe:true,passed:true,reason:"case-passed"})
 assert.deepEqual(result({...child,status:1},{...good(),status:"failed"}),{safe:true,passed:false,reason:"case-failed-contained"})
 assert.equal(result(child,{...good(),status:"failed"}).safe,false)
 assert.equal(result({...child,status:1},good()).safe,false)
})
test("missing/terminated, mismatched and uncertain isolation receipts stop all later cases",()=>{
 for(const c of [{...child,error:true},{...child,status:null},{...child,signal:"SIGTERM"}])assert.equal(result(c,good()).safe,false)
 assert.equal(result(child,null).safe,false)
 for(const [key,value] of [["source","0".repeat(40)],["desktop","c".repeat(64)],["runtimeSha","d".repeat(64)],["run","100"]])assert.equal(result(child,{...good(),[key]:value}).safe,false)
 for(const [group,key,value] of [["cleanup","hostStopped",false],["cleanup","remaining",1],["cleanup","failureStage","daemon"],["egress","reverified",false],["egress","cleanupStatus","retained-owned-cleanup-incomplete"],["egress","finalProcessesAbsent",false],["egress","cleanupFailed",true],["finalIsolation","ordinaryProtectedPathsAbsent",false],["finalIsolation","providerClosed",false],["windowsKnownFolders","accepted",false]]){
  const r=good();r[group][key]=value;assert.equal(result(child,r).safe,false,group+"."+key)
 }
})

test("actual case collection continues only after contained failure and never reports aggregate pass",async()=>{
 const stock={narrow16:good(),explicit16:{...good(),case:"explicit16"},reload15:{...good(),case:"reload15",runtimeVersion:"19.8.15",runtimeSha:"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723",releaseId:499746911},legacyExit:{...good(),case:"legacyExit",runtimeVersion:"19.8.14",runtimeSha:"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872",releaseId:495641735}}
 let names=[]
 const all=await collectCases(async name=>{names.push(name);return {child,r:stock[name]}},identity)
 assert.deepEqual(names,caseOrder);assert.equal(all.passed,true);assert.equal(all.completed,4)
 names=[];const contained=await collectCases(async name=>{names.push(name);return name==="narrow16"?{child:{...child,status:1},r:{...stock[name],status:"failed"}}:{child,r:stock[name]}},identity)
 assert.deepEqual(names,caseOrder);assert.equal(contained.passed,false);assert.equal(contained.completed,4);assert.equal(contained.outcomes[0].reason,"case-failed-contained")
 names=[];const uncertain=await collectCases(async name=>{names.push(name);return {child:{...child,status:1},r:{...stock[name],status:"failed",cleanup:{status:"incomplete"}}}},identity)
 assert.deepEqual(names,["narrow16"]);assert.equal(uncertain.passed,false);assert.equal(uncertain.completed,0)
 names=[];const missing=await collectCases(async name=>{names.push(name);throw Error("synthetic")},identity)
 assert.deepEqual(names,["narrow16"]);assert.equal(missing.passed,false)
})
