// Artifact admission checks. No transport trace is inferred from GUI evidence.
import assert from "node:assert/strict"
import {readFile,readdir,stat} from "node:fs/promises"
import {join} from "node:path"
import {assertPrefix} from "./journal-receipt.mjs"
import {fingerprintRoutes} from "./provider.mjs"
import {caseOrder} from "./case-admission.mjs"
const H="781682f1a7638d3fefbd47f6ba9877fec3962d06", T="dde4ea5ffc8add97f1aa1123423ac00c58882c2b"
const expected={
 legacyExit:{v:"19.8.14",sha:"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872",id:495641735,actions:[],reloads:[],users:0,exitOnly:true},
 reload15:{v:"19.8.15",sha:"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723",id:499746911,actions:[["effort","low",1],["model","fixture-local/beta",1],["model","fixture-local/alpha",2],["effort","high",2]],reloads:["/reload"],users:1},
 narrow16:{v:"19.8.16",sha:"b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",id:501815505,actions:[["effort","low",1],["model","fixture-local/beta",1],["effort","off",1],["effort","low",2],["model","fixture-local/alpha",3],["effort","high",3]],reloads:["/reload","/reload keep"],users:3},
 explicit16:{v:"19.8.16",sha:"b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",id:501815505,actions:[["effort","low",1],["model","fixture-local/beta",1],["effort","off",1],["effort","low",2],["model","fixture-local/alpha",3],["effort","high",3]],reloads:["/reload","/reload keep"],users:3},
}
const dir=join(process.env.RUNNER_TEMP,"native-evidence"),hash=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s)
const files=(await readdir(dir)).sort(),wanted=Object.keys(expected).map(k=>k+".json").sort()
let desktop,failed=JSON.stringify(files)!==JSON.stringify(wanted)
if(failed)console.error("Native receipt inventory incomplete or unexpected")
for(const name of caseOrder){
 const x=expected[name]
 try{
 const path=join(dir,name+".json");assert((await stat(path)).size<=128*1024,"artifact-size")
 const r=JSON.parse(await readFile(path,"utf8"));assert.equal(r.case,name);assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,process.env.GITHUB_SHA);assert.equal(r.run,process.env.GITHUB_RUN_ID);assert.equal(r.attempt,"1")
 assert.equal(r.coreSha,"03bf6cf30638525e944dd9e2357371b7ad3cec830ef5ee6206bcb93ef52dd210");assert.equal(r.registrationSha,"c2dbbb74f610021a2142ca60fe725dce999daf55508a45706484f87115cfd4d0");assert.equal(r.runtimeVersion,x.v);assert.equal(r.runtimeSha,x.sha);assert.equal(r.releaseId,x.id)
 assert(hash(r.desktop));desktop??=r.desktop;assert.equal(r.desktop,desktop)
 assert.equal(r.status,"passed");assert.equal(r.guiRoute,"passed");assert.equal(r.os,"Windows");assert.equal(r.engine,"WebView2")
 assert.equal(r.normalExit,true);assert.equal(r.runtimeProvenance,true);assert.equal(r.profileUnchanged,true);assert.deepEqual(r.exitProgress,{markerPublished:true,shutdownObserved:true,childAbsent:true,profileCompared:true});assert.deepEqual(r.finalIsolation,{ordinaryProtectedPathsAbsent:true,providerClosed:true});assert.equal(r.cleanup.remaining,0);assert.equal(r.cleanup.status,"complete");assert.equal(r.cleanup.hostStopped,true);assert.equal(r.cleanup.daemonClean,true);assert.equal(r.cleanup.failureStage,null)
 assert.equal(r.transportPeer,"not-directly-observed; product source requires original PID");assert.equal(r.runtimeGeneration,"not-directly-observed")
 assert(r.egress.effectivePolicy&&r.egress.reverified&&r.egress.cleaned&&r.egress.initialProcessesAbsent&&r.egress.finalProcessesAbsent&&!r.egress.externalProbe&&!r.egress.cleanupFailed);assert.equal(r.egress.cleanupStatus,"removed");assert.equal(r.egress.cleanupAttempted,true)
 assert(r.windowsKnownFolders.accepted&&r.windowsKnownFolders.ordinaryProtectedPathsAbsent)
 assert(r.owner.oneTab&&hash(r.owner.session)&&r.owner.actor!==r.owner.desktop)
 assert(r.owner.lineage.length>=2&&r.owner.lineage[0].pid===r.owner.actor&&r.owner.lineage.at(-1).pid===r.owner.desktop&&r.owner.lineage.slice(0,-1).every(y=>y.job===true))
 assert.deepEqual(r.actions.map(a=>[a.kind,a.target,a.registration]),x.actions)
 assert(r.actions.every(a=>a.trusted&&a.actualReceipt&&a.decodedInputDelta===0&&a.activeProviderDelta===0&&a.pid===r.owner.actor&&a.session===r.owner.session))
 if(!x.exitOnly){
  assert(r.firstJournal?.assistantCount>0&&r.firstJournal.reads===1&&r.firstJournal.users.length===1)
  for(const a of r.actions){
    assert(a.receipt?.kind===a.kind&&typeof a.receipt.id==="string"&&hash(a.receipt.digest))
    assert(a.expectedPrefix.some(row=>row.kind===a.receipt.kind&&row.id===a.receipt.id&&row.digest===a.receipt.digest))
    assertPrefix(a.expectedPrefix,a.physical.facts);assertPrefix(a.expectedPrefix,r.finalJournal)
    if(a.physical.status==="verified-after-first-assistant"){
      assert.equal(a.registration,1);assert.deepEqual(a.physical.deferredFrom,{status:"deferred-first-held",onDisk:false,pathAbsent:true,assistantCount:0});assert.deepEqual(a.physical.facts,r.firstJournal)
    }else{
      assert.equal(a.physical.status,"verified");assert.deepEqual(a.expectedPrefix,a.physical.facts.journalRows)
    }
  }
 }else{
   assert.deepEqual(r.exitOnly,{fresh:true,userCount:0,activeRequests:0,modelEffortEdits:0,allocatedPathAbsent:true,pathAbsentAfterExit:true})
   assert.equal(r.firstJournal,undefined);assert.equal(r.finalJournal,undefined);assert.deepEqual(r.actions,[])
 }
 assert.deepEqual(r.reloads.map(y=>y.command),x.reloads)
 assert(r.reloads.every((y,i)=>y.from===i+1&&y.to===i+2&&y.sameSession&&y.sameProcess&&y.pid===r.owner.actor&&y.session===r.owner.session&&y.providerDelta===0))
 assert.equal(r.provider.failure,null);assert.deepEqual(r.provider.rejections,[])
 assert(Array.isArray(r.provider.rows)&&r.provider.rows.length<=24&&r.provider.rows.every(y=>["catalog","fingerprint","aux","active"].includes(y.kind)))
 assert(r.provider.rows.filter(y=>y.kind==="fingerprint").every(y=>Object.values(fingerprintRoutes).includes(y.probe)&&y.status===404))
 const active=r.provider.rows.filter(y=>y.kind==="active")
 if(x.exitOnly)assert.deepEqual(active,[])
 else{
   assert.equal(r.finalJournal.users.length,x.users);assert(r.finalJournal.users.every(hash));assert.equal(new Set(r.finalJournal.users).size,x.users);assert.equal(r.finalJournal.reads,1)
   assertPrefix(r.firstJournal.journalRows,r.finalJournal)
   assert.deepEqual(r.firstJournal.users,r.finalJournal.users.slice(0,1))
   if(x.v==="19.8.16"){
     const explicit=name==="explicit16",level=explicit?"none":"low"
     assert.deepEqual(r.offDuringRun,{available:explicit,attempted:explicit,accepted:explicit?true:null,beforeRelease:true})
     assert.deepEqual(active.map(y=>[y.n,y.model,y.effort,y.hasEffort,y.users,y.last,y.toolResults]),[[1,"alpha","high",true,1,"user",0],[2,"beta",level,true,1,"tool",1],[3,"beta",level,true,2,"user",1],[4,"alpha","high",true,3,"user",1]])
     for(const y of r.reloads)assert.deepEqual(y.userDigests,r.finalJournal.users.slice(0,2))
   }else{
     assert.deepEqual(active.map(y=>[y.n,y.model,y.effort,y.hasEffort,y.users,y.last,y.toolResults]),[[1,"alpha","high",true,1,"user",0],[2,"beta","low",true,1,"tool",1]]);for(const y of r.reloads)assert.deepEqual(y.userDigests,r.finalJournal.users)
   }
 }
 assert.deepEqual(r.lifecycle.filter(y=>y[0]==="start").map(y=>y[1]),Array.from({length:x.reloads.length+1},(_,i)=>i+1))
 assert.deepEqual(r.lifecycle.filter(y=>y[0]==="human-input").map(y=>y[2]),x.exitOnly?[]:x.v==="19.8.16"?[1,2,3]:[1])
 assert.equal(r.lifecycle.at(-1)[0],"shutdown-complete")
 assert.deepEqual(r.shutdownEvents,x.exitOnly?[{type:"shutdown-complete",registration:1,reason:null,reasonPresent:false}]:[...x.reloads.map((_,i)=>({type:"reload-suspend",registration:i+1,reason:"reload",reasonPresent:true})),{type:"shutdown-complete",registration:x.reloads.length+1,reason:"shutdown",reasonPresent:true}])
 if(x.exitOnly)assert.deepEqual(r.lifecycle,[["start",1,null],["stop-requested",1,null],["shutdown-complete",1,null]])
 console.log("Native receipt admitted:",name)
 }catch{failed=true;console.error("Native receipt missing or failed:",name)}
}
assert(!failed,"native-case-receipt")
console.log("Three active/reload cases and separate .14 idle exit-only admitted; prior .14 active evidence remains a separate failed-overall receipt. No direct named-pipe transport trace asserted.")
