// Guard-only receipt validation. Never interprets a failed, partial or unknown model-admission case as PASS.
import assert from "node:assert/strict"
import {readFile,lstat} from "node:fs/promises"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import {H,T,CORE,REG,STOCK,P,LEGEND} from "./contract.mjs"
import {assertPrefix} from "./journal-receipt.mjs"
const yes=(v,c)=>assert(v,c),hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x),uid=x=>Number.isSafeInteger(x)&&x>0
const phaseKinds=["egress","launch","fresh","first-active","active-fixed","classifier","extraction","first-physical-journal","genuine-form","fresh-active-fixed","fresh-idle-fixed","explicit-post","unsupported-reload-keep","normal-exit"]
const identities=(a,b)=>a?.pid===b?.actor&&a?.session===b?.session
const equal=(a,b,c)=>assert.deepEqual(a,b,c)
const identifier=x=>typeof x==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(x)
const userKinds=["prompt","answer","post"]
const userRow=x=>({kind:"user",id:x.id,digest:x.digest})
const usages=[["yield-to-ask",P,"judge","typesafe","stop"],["yield-to-ask:extract",P,"extractor","openai-completions","stop"]]
function distinct(rows){return rows.every(x=>identifier(x.id)&&hex(x.digest))&&new Set(rows.map(x=>x.id)).size===rows.length&&new Set(rows.map(x=>x.digest)).size===rows.length}
function journalFacts(f,users,assistants,usage){
 yes(f&&Array.isArray(f.journalRows)&&Array.isArray(f.guardUsers)&&f.guardUsers.length===users&&Array.isArray(f.guardUsage)&&f.guardUsage.length===usage&&f.assistantCount===assistants&&f.reads===0,"journal-facts")
 assertPrefix(f.journalRows,f)
 const physicalUsers=f.journalRows.filter(x=>x.kind==="user")
 yes(physicalUsers.length===users&&distinct(physicalUsers)&&distinct(f.guardUsers)&&distinct(f.guardUsage)&&new Set([...f.journalRows,...f.guardUsage].map(x=>x.id)).size===f.journalRows.length+f.guardUsage.length,"journal-identities")
 equal(f.guardUsers.map(x=>x.kind),userKinds.slice(0,users),"user-kinds")
 equal(f.guardUsers.map(x=>[x.id,x.digest]),physicalUsers.map(x=>[x.id,x.digest]),"physical-users")
 equal(f.users,physicalUsers.map(x=>x.digest),"user-digests")
 equal(f.guardUsage.map(x=>[x.purpose,x.provider,x.model,x.api,x.stopReason]),usages.slice(0,usage),"usage")
 yes(f.models===f.journalRows.filter(x=>x.kind==="model").length&&f.effort===f.journalRows.filter(x=>x.kind==="effort").length,"journal-counts")
}
function factsPrefix(f,j){
 assertPrefix(f.journalRows,j)
 equal(f.guardUsers,j.guardUsers.slice(0,f.guardUsers.length),"user-prefix")
 equal(f.guardUsage,j.guardUsage.slice(0,f.guardUsage.length),"usage-prefix")
}
export function validateLinuxContainment(c,{witness,run,attempt}){
 yes(c&&c.status==="passed"&&c.source===H&&c.tree===T&&c.sha===witness&&c.run===run&&c.attempt===attempt&&c.failure===null&&c.cgroupCleanupFailure===null,"linux-outer-identity")
 const i=c.inner,g=c.cgroup
 yes(i?.status==="passed"&&i.failure===null&&i.nodeExit===0&&i.privatePid===true&&i.privateNet===true&&i.privateMount===true&&i.privateProcEmpty===true,"linux-private-exit")
 equal(i.completed,["identity","loopback","native","private-proc-empty"],"linux-private-stages")
 yes(g?.initialEmpty===true&&g.populated===true&&g.naturalEmpty===true&&g.forced===false&&g.finalEmpty===true&&g.removed===true,"linux-cgroup-exit")
}
function validateLinuxPointers(r){
 const desk=r.owner.lineage.at(-1),a=r.guardPhases[0].disabledPointers,b=r.guardPhases[1].disabledPointers
 equal(a,[],"linux-judge-pointer-none")
 yes(Array.isArray(b)&&b.length===2,"linux-disabled-pointers")
 equal(b.map(p=>p.target),["model","effort"],"linux-disabled-targets")
 for(const p of b){
  yes(p.desktopPid===r.owner.desktop&&p.desktopStart===desk.start&&Number.isSafeInteger(p.xid)&&p.xid>0&&p.xid<=0xffffffff&&p.transport==="XTEST"&&p.button===1&&p.screen===0&&p.disabled===true&&p.hit===true&&p.focused===true&&p.rootPosition===true&&p.windowIdentity===true&&p.geometry===true,"linux-disabled-pointer")
  yes([p.x,p.y,p.rootX,p.rootY,p.originX,p.originY,p.width,p.height].every(Number.isSafeInteger)&&p.x>=0&&p.y>=0&&p.x<p.width&&p.y<p.height&&p.originX>=0&&p.originY>=0&&p.originX+p.width<=1680&&p.originY+p.height<=1050&&p.rootX===p.originX+p.x&&p.rootY===p.originY+p.y,"linux-pointer-geometry")
 }
 yes(b[0].xid===b[1].xid&&b[0].width===b[1].width&&b[0].height===b[1].height&&b[0].originX===b[1].originX&&b[0].originY===b[1].originY&&(b[0].x!==b[1].x||b[0].y!==b[1].y),"linux-pointer-pair")
}
export function validate(r,{os,witness,run,attempt,containment}){
 const asset=STOCK[os==="Windows"?"win32":"linux"]
 yes(["Windows","Linux"].includes(os)&&r.source===H&&r.tree===T&&r.coreSha===CORE&&r.registrationSha===REG&&r.witness===witness&&r.run===run&&r.attempt===attempt&&r.os===os&&r.case==="guard-1990","identity")
 yes(r.status==="passed"&&r.guiRoute==="guard-only-passed"&&r.runtimeVersion===STOCK.version&&r.runtimeSha===asset.sha&&r.releaseId===STOCK.releaseId&&r.assetId===asset.assetId&&hex(r.desktop),"not-passed")
 yes(r.engine===(os==="Windows"?"WebView2":"WebKitGTK")&&typeof r.engineVersion==="string"&&r.engineVersion.length<80&&r.runtimeProvenance===true&&r.normalExit===true&&r.profileUnchanged===true,"native")
 equal(r.stages,phaseKinds,"stages")
 yes(r.owner?.oneTab===true&&uid(r.owner.actor)&&uid(r.owner.desktop)&&r.owner.actor!==r.owner.desktop&&hex(r.owner.session)&&Array.isArray(r.owner.lineage)&&r.owner.lineage.length>=2&&r.owner.lineage[0].pid===r.owner.actor&&r.owner.lineage.at(-1).pid===r.owner.desktop,"owner")
 yes(r.guardPhases?.length===2,"guard-phases")
 const wait="OMP is preparing a question or waiting for your response or confirmation."
 for(let i=0;i<2;i++){const p=r.guardPhases[i];yes(p.phase===["judge","extract"][i]&&identities(p,r.owner)&&p.yieldPending===true&&p.toolApprovals===0&&p.planPending===false&&p.modelDisabled===true&&p.effortDisabled===true&&p.help===wait&&p.ptyInputDelta===0&&p.providerDelta===0&&p.trustedDisabledPointer===(i===1)&&p.model===P+"/alpha"&&p.configured==="low"&&p.userCount===1,"guard-phase")}
 const f=r.form,a=r.answer
 yes(identities(f,r.owner)&&f.yieldPending===true&&f.marker===LEGEND&&f.bufferMatch&&f.focusRestored&&f.noAnswerBeforeKeys&&f.ptyInputDelta===0&&f.providerDelta===0&&f.userCount===1&&f.toolApprovals===0&&!f.planPending,"form")
 yes(identities(a,r.owner)&&a.yieldPending===false&&a.run===true&&a.stockAnswer===true&&a.continuations===1&&a.userCount===2&&a.configured==="low","answer")
 equal(a.trustedKeys,["ArrowDown","Enter"],"form-keys")
 const input=a.yieldInputs.filter(x=>x.kind==="down"||x.kind==="enter")
 yes(input.length===2&&input[0].kind==="down"&&input[1].kind==="enter"&&input[0].at<=input[1].at&&input[1].at<=a.requestAt&&!a.yieldInputs.some(i=>i.kind==="other"),"actual-form-input")
 yes(r.actions?.length===3,"actions")
 for(let i=0;i<3;i++){const x=r.actions[i]
  yes(x.kind==="effort"&&x.target===["low","high","medium"][i]&&x.registration===1&&x.trusted===true&&x.actualReceipt===true&&x.decodedInputDelta===0&&x.activeProviderDelta===0&&x.model===P+"/alpha"&&x.configured===x.target&&x.effective===x.target&&x.pid===r.owner.actor&&x.session===r.owner.session&&x.receipt?.kind==="effort"&&hex(x.receipt.digest)&&(x.physical?.status==="verified"||i===0&&x.physical?.status==="verified-after-first-assistant"&&x.physical.deferredFrom?.onDisk===false&&x.physical.deferredFrom?.pathAbsent===true&&x.physical.deferredFrom?.assistantCount===0),"fixed-receipt")
 }
 const p=r.provider,active=p?.rows?.filter(x=>x.kind==="active")??[],judge=p?.rows?.filter(x=>x.kind==="judge")??[],extract=p?.rows?.filter(x=>x.kind==="extract")??[]
 yes(p&&p.failure===null&&p.rejections?.length===0&&p.phase==="done"&&p.rows.length<=32&&p.connections<=40&&judge.length===1&&judge[0].positive===true&&judge[0].questions===6&&extract.length===1&&active.length===3&&p.rows.filter(x=>x.kind==="title").length<=3&&p.rows.every(x=>["fingerprint","catalog","active","judge","extract","title"].includes(x.kind)),"provider")
 equal(active.map(x=>[x.n,x.model,x.effort,x.users,x.answer]),[[1,"alpha","high",1,false],[2,"alpha","low",2,true],[3,"alpha","medium",3,true]],"actual-requests")
 const wire=r.wireReminder,date=new Date(wire?.date+"T00:00:00Z")
 yes(p.wireBound===true&&wire&&typeof wire.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(wire.date)&&Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===wire.date&&hex(wire.workspaceSha)&&hex(wire.reminderSha)&&active.every(x=>["string","blocks"].includes(x.reminderShape)&&x.reminderSha===wire.reminderSha),"actual-wire-reminder")
 equal(p.wireReminder,wire,"wire-reminder-binding")
 equal(p.releases.map(x=>x.kind),["first","judge","extract","continuation"],"releases")
 yes(p.armedAt>=input[0].at&&p.armedAt<=input[1].at&&active[1].at===a.requestAt,"answer-order")
 const j=r.finalJournal,first=r.firstJournal
 journalFacts(j,3,3,2);journalFacts(first,1,1,2);factsPrefix(first,j)
 yes(distinct(r.actions.map(x=>x.receipt)),"effort-identities")
 for(let i=0;i<3;i++){
  const x=r.actions[i],facts=x.physical.facts,deferred=x.physical.status==="verified-after-first-assistant"
  journalFacts(facts,i===0?1:2,i===0?(deferred?1:0):i, i===0&&!deferred?0:2)
  equal(x.expectedPrefix,facts.journalRows,"physical-action-projection");equal(x.expectedPrefix.at(-1),x.receipt,"action-receipt-prefix")
  factsPrefix(facts,j)
  if(i===0){factsPrefix(facts,first);equal(x.expectedPrefix,first.journalRows,"first-journal-projection");if(deferred)equal(facts,first,"deferred-first-reconciliation")}
  else yes(facts.models===first.models&&facts.effort===first.effort+i,"physical-action-count")
 }
 yes(j.models===first.models&&j.effort===first.effort+2,"final-action-count")
 // The complete projection, not merely a matching prefix/count. Each phase
 // adds only its one witnessed row; startup rows themselves may vary by stock.
 const fresh=r.freshJournalRows
 yes(Array.isArray(fresh)&&fresh.length<=150&&fresh.every(x=>["model","effort"].includes(x.kind))&&distinct(fresh),"fresh-journal-projection")
 equal(first.journalRows,[...fresh,userRow(j.guardUsers[0]),r.actions[0].receipt],"first-single-user-and-low")
 for(const phase of r.guardPhases){equal(phase.journalRows,first.journalRows,"guard-journal-projection");equal(phase.guardUsers,first.guardUsers,"guard-user-projection")}
 equal(f.journalRows,first.journalRows,"mounted-form-journal");equal(f.guardUsers,first.guardUsers,"mounted-form-user");equal(f.guardUsage,first.guardUsage,"mounted-form-usage")
 equal(a.journalRows,[...first.journalRows,userRow(j.guardUsers[1])],"form-single-answer-row");equal(a.guardUsers,j.guardUsers.slice(0,2),"answered-form-user");equal(a.guardUsage,j.guardUsage,"answered-form-usage")
 equal(r.actions[1].expectedPrefix,[...a.journalRows,r.actions[1].receipt],"high-single-receipt")
 equal(r.actions[2].expectedPrefix,[...r.actions[1].expectedPrefix,r.actions[2].receipt],"medium-single-receipt")
 equal(j.journalRows,[...r.actions[2].expectedPrefix,userRow(j.guardUsers[2])],"post-single-user-row")
 equal(r.preReloadJournal,j,"reload-journal")
 yes(r.reloadFence?.sameProcess===true&&r.reloadFence.sameSession===true&&r.reloadFence.providerDelta===0&&r.reloadFence.modelDisabled&&r.reloadFence.effortDisabled&&r.reloadFence.stillDisabled,"reload-fence")
 equal(r.lifecycle,[["start",1,null],["human-input",1,1],["human-input",1,2],["reload-command",1,"/reload keep"],["reload-suspend",1,null],["start",2,null],["stop-requested",2,null],["shutdown-complete",2,null]],"lifecycle")
 equal(r.shutdownEvents,[{type:"reload-suspend",registration:1,reason:"reload",reasonPresent:true},{type:"shutdown-complete",registration:2,reason:"shutdown",reasonPresent:true}],"shutdown")
 yes(Object.values(r.exitProgress??{}).length===4&&Object.values(r.exitProgress).every(x=>x===true)&&r.cleanup?.status==="complete"&&r.cleanup.hostStopped===true&&r.cleanup.daemonClean===true&&r.finalIsolation?.ordinaryProtectedPathsAbsent===true&&r.finalIsolation.providerClosed===true&&r.egress?.effectivePolicy===true&&r.egress.initialProcessesAbsent===true&&r.egress.reverified===true&&r.egress.cleaned===true&&r.egress.finalProcessesAbsent===true&&r.egress.externalProbe===false,"containment")
 yes(r.cleanup.remaining===0&&r.cleanup.failureStage===null&&r.egress.cleanupFailed===undefined&&r.egress.cleanupAttempted===(os==="Windows"),"containment-final")
 yes(r.egress.cleanupStatus===(os==="Windows"?"removed":"namespace-scoped-processes-absent"),"containment-scope")
 if(os==="Windows"){
  const k=r.windowsKnownFolders,exact=f=>[f?.verified,f?.dontVerify].every(v=>v?.hresult===0&&v.pathClass==="fixture-expected"&&v.exists===true&&v.reparse===false)
  yes(k?.accepted===true&&k.ordinaryProtectedPathsAbsent===true&&k.compiler?.outcome==="exited"&&k.compiler.exitCode===0&&k.resolver?.outcome==="exited"&&k.resolver.exitCode===0&&exact(k.folders?.roaming)&&exact(k.folders?.local),"windows-known-folder-fixture")
 }else{
  yes(r.linuxOrdinaryHomeScopes===2&&r.egress.knownLineageAbsent===true&&r.egress.privatePidNamespace===true&&r.egress.noPrivilege===true&&r.egress.step==="admitted"&&r.owner.lineage.every(x=>typeof x.start==="string"&&/^[1-9]\d*$/.test(x.start)),"linux-owned-lineage")
  const h=r.linuxHostStop,desk=r.owner.lineage.at(-1)
  yes(h?.desktopPid===r.owner.desktop&&h.desktopStart===desk.start&&h.desktopAbsentBeforeDriverStop===true&&h.driverStopped===true&&["natural","owned-term"].includes(h.driverStop)&&h.forcedGroupKill===false,"linux-host-stop")
  validateLinuxPointers(r)
  validateLinuxContainment(containment,{witness,run,attempt})
 }
 return {os,source:H,tree:T,runtime:STOCK.version,activeRequests:3,nativeJudgments:1,extractions:1,explicitHumanPrompts:2,confirmedFormAnswers:1,fixedWrites:3,modelAndReloadAdmission:"not granted",status:"guard-only-passed"}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const path=join(process.env.RUNNER_TEMP,"native-evidence","yield-guard.json"),s=await lstat(path)
 yes(s.isFile()&&!s.isSymbolicLink()&&s.size<=128*1024,"receipt-file")
 const r=JSON.parse(await readFile(path,"utf8"))
 const os=process.env.RUNNER_OS;let containment
 if(os==="Linux"){const file=join(process.env.RUNNER_TEMP,"native-evidence","containment.json"),st=await lstat(file);yes(st.isFile()&&!st.isSymbolicLink()&&st.size<=8192,"linux-containment-file");containment=JSON.parse(await readFile(file,"utf8"))}
 console.log(JSON.stringify(validate(r,{os,witness:process.env.GITHUB_SHA,run:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,containment})))
}
