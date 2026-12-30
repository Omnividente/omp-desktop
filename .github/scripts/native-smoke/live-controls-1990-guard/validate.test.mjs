// Artificial validator receipts only. They are never native acceptance artifacts.
import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {readFileSync} from "node:fs"
import {validate} from "./validate.mjs"
import {H,T,CORE,REG,STOCK,P,LEGEND,stockWireContext,wireReminderProof} from "./contract.mjs"
const digest=s=>createHash("sha256").update(s).digest("hex"),d=digest("synthetic-session"),id={pid:10,session:d},wait="OMP is preparing a question or waiting for your response or confirmation."
const outer={status:"passed",source:H,tree:T,sha:"b".repeat(40),run:"1",attempt:"1",failure:null,cgroupCleanupFailure:null,
 inner:{status:"passed",failure:null,nodeExit:0,privatePid:true,privateNet:true,privateMount:true,privateProcEmpty:true,completed:["identity","loopback","native","private-proc-empty"]},
 cgroup:{initialEmpty:true,populated:true,naturalEmpty:true,forced:false,finalEmpty:true,removed:true}}
const meta={os:"Linux",witness:"b".repeat(40),run:"1",attempt:"1",containment:outer},winMeta={...meta,os:"Windows"}
const wire=wireReminderProof(stockWireContext("/home/runner/work/_temp/w6-owned-AbC12345/gui-yield-AbC123/workspace","2026-12-30")),withReminder={reminderShape:"blocks",reminderSha:wire.reminderSha}
function fake(os="Linux"){
 const guardUsers=["prompt","answer","post"].map((kind,i)=>({kind,id:"u"+i,digest:digest("u"+i)})),guardUsage=[{id:"j0",digest:digest("j0"),purpose:"yield-to-ask",provider:P,model:"judge",api:"typesafe",stopReason:"stop"},{id:"j1",digest:digest("j1"),purpose:"yield-to-ask:extract",provider:P,model:"extractor",api:"openai-completions",stopReason:"stop"}]
 const users=guardUsers.map(x=>({...x,kind:"user"})),effortRows=[0,1,2,3].map(i=>({kind:"effort",id:"e"+i,digest:digest("e"+i)})),modelRow={kind:"model",id:"m0",digest:digest("m0")}
 const firstRows=[modelRow,effortRows[0],users[0],effortRows[1]],answerRows=[...firstRows,users[1]],activeRows=[...answerRows,effortRows[2]],idleRows=[...activeRows,effortRows[3]],finalRows=[...idleRows,users[2]]
 const facts=(journalRows,n,a,usage=2)=>({users:guardUsers.slice(0,n).map(x=>x.digest),reads:0,models:1,effort:journalRows.filter(v=>v.kind==="effort").length,assistantCount:a,guardUsers:guardUsers.slice(0,n),guardUsage:guardUsage.slice(0,usage),journalRows})
 const firstJournal=facts(firstRows,1,1),activeJournal=facts(activeRows,2,1),idleJournal=facts(idleRows,2,2),journal=facts(finalRows,3,3),actionFacts=[firstJournal,activeJournal,idleJournal]
 const win=os==="Windows",asset=STOCK[win?"win32":"linux"],folder={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false}
 const r={...meta,os,source:H,tree:T,coreSha:CORE,registrationSha:REG,case:"guard-1990",status:"passed",guiRoute:"guard-only-passed",runtimeVersion:STOCK.version,runtimeSha:asset.sha,releaseId:STOCK.releaseId,assetId:asset.assetId,desktop:d,engine:win?"WebView2":"WebKitGTK",engineVersion:"2",runtimeProvenance:true,normalExit:true,profileUnchanged:true,
 stages:["egress","launch","fresh","first-active","active-fixed","classifier","extraction","first-physical-journal","genuine-form","fresh-active-fixed","fresh-idle-fixed","explicit-post","unsupported-reload-keep","normal-exit"],owner:{actor:10,desktop:11,session:d,oneTab:true,lineage:[{pid:10,start:"100"},{pid:11,start:"101"}]},freshJournalRows:[modelRow,effortRows[0]],
 guardPhases:["judge","extract"].map((phase,i)=>({...id,phase,yieldPending:true,toolApprovals:0,planPending:false,modelDisabled:true,effortDisabled:true,help:wait,ptyInputDelta:0,providerDelta:0,trustedDisabledPointer:i===1,model:P+"/alpha",configured:"low",userCount:1,journalRows:firstRows,guardUsers:guardUsers.slice(0,1)})),
 form:{...id,yieldPending:true,marker:LEGEND,bufferMatch:true,focusRestored:true,noAnswerBeforeKeys:true,ptyInputDelta:0,providerDelta:0,userCount:1,toolApprovals:0,planPending:false,journalRows:firstRows,guardUsers:guardUsers.slice(0,1),guardUsage},
 answer:{...id,yieldPending:false,run:true,stockAnswer:true,continuations:1,userCount:2,configured:"low",trustedKeys:["ArrowDown","Enter"],yieldInputs:[{kind:"down",at:1},{kind:"enter",at:3}],requestAt:4,journalRows:answerRows,guardUsers:guardUsers.slice(0,2),guardUsage},
 actions:["low","high","medium"].map((target,i)=>({kind:"effort",target,registration:1,trusted:true,actualReceipt:true,decodedInputDelta:0,activeProviderDelta:0,model:P+"/alpha",configured:target,effective:target,...id,receipt:effortRows[i+1],expectedPrefix:actionFacts[i].journalRows,physical:i===0?{status:"verified-after-first-assistant",deferredFrom:{onDisk:false,pathAbsent:true,assistantCount:0},facts:actionFacts[i]}:{status:"verified",facts:actionFacts[i]}})),
 wireReminder:wire,provider:{wireBound:true,wireReminder:wire,failure:null,rejections:[],phase:"done",connections:5,rows:[{kind:"active",n:1,model:"alpha",effort:"high",users:1,answer:false,...withReminder},{kind:"judge",positive:true,questions:6},{kind:"extract"},{kind:"active",n:2,model:"alpha",effort:"low",users:2,answer:true,at:4,...withReminder},{kind:"active",n:3,model:"alpha",effort:"medium",users:3,answer:true,...withReminder}],releases:["first","judge","extract","continuation"].map(kind=>({kind})),armedAt:2},
 firstJournal,finalJournal:journal,preReloadJournal:structuredClone(journal),reloadFence:{sameProcess:true,sameSession:true,providerDelta:0,modelDisabled:true,effortDisabled:true,stillDisabled:true},
 lifecycle:[["start",1,null],["human-input",1,1],["human-input",1,2],["reload-command",1,"/reload keep"],["reload-suspend",1,null],["start",2,null],["stop-requested",2,null],["shutdown-complete",2,null]],shutdownEvents:[{type:"reload-suspend",registration:1,reason:"reload",reasonPresent:true},{type:"shutdown-complete",registration:2,reason:"shutdown",reasonPresent:true}],
 exitProgress:{markerPublished:true,shutdownObserved:true,childAbsent:true,profileCompared:true},cleanup:{status:"complete",hostStopped:true,daemonClean:true,remaining:0,failureStage:null},finalIsolation:{ordinaryProtectedPathsAbsent:true,providerClosed:true},egress:{effectivePolicy:true,initialProcessesAbsent:true,reverified:true,cleaned:true,finalProcessesAbsent:true,externalProbe:false,cleanupAttempted:win,cleanupStatus:win?"removed":"namespace-scoped-processes-absent",...(!win?{knownLineageAbsent:true}:{})}}
 if(win)r.windowsKnownFolders={accepted:true,ordinaryProtectedPathsAbsent:true,compiler:{outcome:"exited",exitCode:0},resolver:{outcome:"exited",exitCode:0},folders:{roaming:{verified:{...folder},dontVerify:{...folder}},local:{verified:{...folder},dontVerify:{...folder}}}}
 if(!win){
  r.linuxOrdinaryHomeScopes=2
  Object.assign(r.egress,{privatePidNamespace:true,noPrivilege:true,step:"admitted"})
  r.linuxHostStop={desktopPid:11,desktopStart:"101",desktopAbsentBeforeDriverStop:true,driverStopped:true,driverStop:"owned-term",forcedGroupKill:false}
  r.guardPhases[0].disabledPointers=[]
  r.guardPhases[1].disabledPointers=["model","effort"].map((target,i)=>({target,desktopPid:11,desktopStart:"101",xid:1234,x:100+i*100,y:50,
   rootX:130+i*100,rootY:80,originX:30,originY:30,width:1280,height:800,screen:0,disabled:true,hit:true,focused:true,rootPosition:true,windowIdentity:true,geometry:true,button:1,transport:"XTEST"}))
 }
 // Independent objects, as serialized real receipt fields, to exercise actual contradictory data.
 return JSON.parse(JSON.stringify(r))
}
test("artificial complete guard-only receipts both OS; no model/reload admission",()=>{
 assert.equal(validate(fake(),meta).modelAndReloadAdmission,"not granted");assert.equal(validate(fake("Windows"),winMeta).status,"guard-only-passed")
 const r=fake(),p=r.actions[0].physical;p.status="verified";delete p.deferredFrom;p.facts.assistantCount=0;p.facts.guardUsage=[]
 assert.equal(validate(r,meta).status,"guard-only-passed")
})
test("reject failed, missing guard, invented form, premature answer, extra inference, missing physical receipt, reopened bridge, cleanup uncertainty",()=>{
 for(const mutate of [r=>r.status="failed",r=>r.guardPhases.pop(),r=>r.guardPhases[0].modelDisabled=false,r=>r.form.bufferMatch=false,r=>r.answer.yieldInputs[1].at=5,r=>r.provider.rows.push({...r.provider.rows[0]}),r=>r.actions[0].physical.deferredFrom.pathAbsent=false,r=>r.reloadFence.stillDisabled=false,r=>r.egress.finalProcessesAbsent=false]){
  const r=fake();mutate(r);assert.throws(()=>validate(r,meta))
 }
})
test("exact physical first, three action prefixes and distinct real user/usage IDs and digests required",()=>{
 for(const mutate of [r=>delete r.firstJournal,r=>delete r.actions[0].expectedPrefix,r=>delete r.actions[1].physical.facts,r=>r.actions[0].physical.facts.assistantCount=0,r=>r.actions[1].physical.facts.journalRows[0].digest=d,r=>r.actions[2].expectedPrefix.pop(),r=>r.finalJournal.journalRows=r.finalJournal.journalRows.filter(x=>x.kind!=="user"),r=>r.finalJournal.guardUsers[1].id=r.finalJournal.guardUsers[0].id,r=>r.finalJournal.guardUsers[1].digest=r.finalJournal.guardUsers[0].digest,r=>r.finalJournal.guardUsage[1].id=r.finalJournal.guardUsage[0].id,r=>r.finalJournal.guardUsage[1].digest=r.finalJournal.guardUsage[0].digest,r=>r.form.journalRows.pop(),r=>r.answer.guardUsers.pop()]){
  const r=fake();mutate(r);assert.throws(()=>validate(r,meta))
 }
})
test("cleanup contradictions and missing Linux identity or Windows synthetic known-folder gate cannot pass",()=>{
 for(const mutate of [r=>delete r.cleanup.remaining,r=>r.cleanup.remaining=1,r=>delete r.cleanup.failureStage,r=>r.cleanup.failureStage="host",r=>r.egress.cleanupFailed=true,r=>r.egress.cleanupAttempted=true,r=>delete r.egress.knownLineageAbsent,r=>delete r.owner.lineage[0].start]){
  const r=fake();mutate(r);assert.throws(()=>validate(r,meta))
 }
 for(const mutate of [r=>delete r.windowsKnownFolders,r=>r.windowsKnownFolders.accepted=false,r=>r.windowsKnownFolders.ordinaryProtectedPathsAbsent=false,r=>r.windowsKnownFolders.folders.roaming.verified.reparse=true,r=>r.windowsKnownFolders.folders.local.dontVerify.pathClass="ordinary-host",r=>r.windowsKnownFolders.resolver.exitCode=1,r=>r.egress.cleanupAttempted=false,r=>r.cleanup.remaining=1]){
  const r=fake("Windows");mutate(r);assert.throws(()=>validate(r,winMeta))
 }
})

test("ordered literal stage inventory of the real runner includes containment/launch",()=>{
 const raw=readFileSync(new URL("./run.mjs",import.meta.url),"utf8"),marks=[...raw.matchAll(/\bmark\("([a-z-]+)"\)/g)].map(x=>x[1])
 const r=fake();assert.equal(marks.length,14);assert.deepEqual(marks,r.stages);assert.deepEqual(marks.slice(0,3),["egress","launch","fresh"])
 assert.equal(validate({...r,stages:marks},meta).status,"guard-only-passed")
 assert.throws(()=>validate({...r,stages:marks.slice(2)},meta),/stages/)
})
test("coherent extra effort after witnessed Low cannot hide in physical/final rows or counts",()=>{
 const r=fake(),extra={kind:"effort",id:"extra-effort",digest:digest("extra-effort")}
 const insert=rows=>{const i=rows.findIndex(x=>x.id==="e1");assert(i>=0);rows.splice(i+1,0,extra)}
 // The entire altered history remains mutually consistent except for the
 // actual Low choice's exact projection: W2 accepted this as fixedWrites=3.
 for(const f of [r.firstJournal,...r.actions.map(a=>a.physical.facts),r.finalJournal,r.preReloadJournal]){insert(f.journalRows);f.effort++}
 for(const a of r.actions.slice(1))insert(a.expectedPrefix)
 for(const p of r.guardPhases)insert(p.journalRows);insert(r.form.journalRows);insert(r.answer.journalRows)
 assert.throws(()=>validate(r,meta),/physical-action-projection/)
 // A compensating forged Low projection still cannot create a fourth write.
 insert(r.actions[0].expectedPrefix)
 assert.throws(()=>validate(r,meta))
})

test("all three actual active records must retain exact fixture reminder identity",()=>{
 for(const mutate of [r=>delete r.wireReminder,r=>r.provider.wireBound=false,r=>r.wireReminder.date="2026-02-31",r=>r.provider.wireReminder.workspaceSha=d,r=>r.provider.rows[0].reminderSha=d,r=>r.provider.rows[3].reminderShape="stripped",r=>delete r.provider.rows[4].reminderSha]){
  const r=fake("Windows");mutate(r);assert.throws(()=>validate(r,winMeta))
 }
})

test("Linux exact disabled pointer pair, normal Desktop/driver shutdown and independent outer natural teardown are mandatory",()=>{
 for(const mutate of [r=>delete r.guardPhases[1].disabledPointers,r=>r.guardPhases[0].disabledPointers.push(r.guardPhases[1].disabledPointers[0]),r=>r.guardPhases[1].disabledPointers[1].target="model",r=>r.guardPhases[1].disabledPointers[0].hit=false,r=>r.guardPhases[1].disabledPointers[0].desktopPid=10,r=>r.guardPhases[1].disabledPointers[0].desktopStart="100",r=>r.guardPhases[1].disabledPointers[1].xid=1235,r=>r.guardPhases[1].disabledPointers[1].rootX++,r=>r.guardPhases[1].disabledPointers[0].transport="WebDriver",r=>r.linuxHostStop.desktopAbsentBeforeDriverStop=false,r=>r.linuxHostStop.forcedGroupKill=true,r=>r.egress.privatePidNamespace=false,r=>r.linuxOrdinaryHomeScopes=1]){
  const r=fake();mutate(r);assert.throws(()=>validate(r,meta))
 }
 for(const mutate of [c=>c.sha="a".repeat(40),c=>c.run="2",c=>c.attempt="2",c=>c.cgroup.forced=true,c=>c.cgroup.removed=false,c=>c.cgroup.naturalEmpty=false,c=>c.inner.nodeExit=1,c=>c.inner.privateProcEmpty=false,c=>c.inner.completed.pop(),c=>c.cgroupCleanupFailure={stage:"cgroup-remove",reason:"EACCES"}]){
  const c=structuredClone(outer);mutate(c);assert.throws(()=>validate(fake(),{...meta,containment:c}))
 }
 assert.throws(()=>validate(fake(),{...meta,containment:null}))
})
