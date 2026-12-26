// Receipt validator; bind the exact product SHA/tree before any activation.
import assert from "node:assert/strict"
import {readFile,readdir,stat} from "node:fs/promises"
import {createReadStream} from "node:fs"
import {createHash} from "node:crypto"
import {join} from "node:path"
import {builtCprSites,matchCprAttribution} from "./effort-cpr-trace.mjs"
const H="6f5220c8e13e5cbf0059417c350d8bb72bb5079b",T="a3df1366c82421c611a12472688a9bb536875365"
const e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const r=JSON.parse(await readFile(join(dir,"effort-result.json"),"utf8"))
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
assert.equal(r.scope,"saved-session-lease-persistence-lifecycle");assert.equal(r.priorFunctionalRun,"51945299938");assert.equal(r.status,"passed");assert.ok(!r.failure&&!r.cleanup&&!r.failureClass);assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1");assert.equal(r.run,e.GITHUB_RUN_ID)
assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof r.engineVersion==="string"&&r.engineVersion.length>0)
const sz=win?388811008:388647440,sha=win?"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872":"91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a"
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
const runtime=join(e.RUNNER_TEMP,win?"omp.exe":"omp")
assert.equal(r.phase,"complete");assert.equal(r.runtimeExpectedVersion,"19.8.14");assert.equal(r.runtimeVersion,"19.8.14");
const vp=r.runtimeVersionProbe;assert.deepEqual(Object.keys(vp).sort(),["accepted","exitCode","lineEnding","outcome","stderrBytes","stdoutBytes","stdoutForm"].sort())
assert.equal(vp.accepted,true);assert.equal(vp.outcome,"exited");assert.equal(vp.exitCode,0);assert.equal(vp.stdoutForm,"omp/19.8.14");assert.ok(["LF","CRLF"].includes(vp.lineEnding));assert.equal(vp.stdoutBytes,vp.lineEnding==="LF"?12:13);assert.ok(Number.isSafeInteger(vp.stderrBytes)&&vp.stderrBytes>=0&&vp.stderrBytes<=256)
if(win){
 const k=r.windowsKnownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","resolver","folders","ordinaryProtectedPathsAbsent","accepted"].sort())
 const elapsed=n=>Number.isSafeInteger(n)&&n>=0&&n<=300000
 const size=n=>Number.isSafeInteger(n)&&n>=0&&n<=4096
 for(const child of [k.compiler,k.resolver]){
  assert.deepEqual(Object.keys(child).sort(),["outcome","exitCode","elapsedMs","stdoutBytes","stderrBytes"].sort())
  assert.equal(child.outcome,"exited");assert.equal(child.exitCode,0);assert.ok(elapsed(child.elapsedMs)&&child.elapsedMs<=60000&&size(child.stdoutBytes)&&size(child.stderrBytes))
 }
 assert.ok(k.resolver.stdoutBytes>0);assert.equal(k.resolver.stderrBytes,0);assert.equal(k.accepted,true);assert.equal(k.ordinaryProtectedPathsAbsent,true)
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"])
 const expected={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false}
 for(const name of ["roaming","local"])assert.deepEqual(k.folders[name],{verified:expected,dontVerify:expected})
 const profile=k.folders.profile;assert.deepEqual(Object.keys(profile).sort(),["dontVerify","verified"])
 for(const row of [profile.verified,profile.dontVerify]){
  assert.deepEqual(Object.keys(row).sort(),["exists","hresult","pathClass","reparse"])
  assert.ok(Number.isInteger(row.hresult)&&row.hresult>=-2147483648&&row.hresult<=2147483647&&["unresolved","invalid","fixture-expected","ordinary-host","fixture-other","outside"].includes(row.pathClass)&&[true,false,null].includes(row.exists)&&[true,false,null].includes(row.reparse))
 }
 assert.equal(r.windowsOrdinaryProtectedPathsAbsent,true)
 assert.ok(elapsed(r.runtimeVersionProbeElapsedMs));assert.deepEqual(Object.keys(r.windowsStartupTimings).sort(),["attachMs","resizeMs","readyWaitMs"].sort());assert.ok(Object.values(r.windowsStartupTimings).every(elapsed))
 assert.equal(r.windowsStartupDiagnostic,undefined)
}else{
 for(const name of ["windowsKnownFolders","windowsOrdinaryProtectedPathsAbsent","runtimeVersionProbeElapsedMs","windowsStartupTimings","windowsStartupDiagnostic"])assert.equal(r[name],undefined)
}
assert.equal(r.releaseId,495641735);assert.equal(r.runtimeSha,sha);assert.equal(await hash(runtime),sha);assert.equal((await stat(runtime)).size,sz)
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.deepEqual(r.stages,["launch","fresh","resume-A","resume-auto-fixed","handoff","handoff-new-effort","nonreasoning","final","shutdown","complete"])
assert.deepEqual(r.actions.map(x=>[x.label,x.model,x.from,x.target]),[["resume-auto-fixed","fixture-local/gpt-5.3-codex","xhigh","xhigh"],["handoff-effect","fixture-local/fixture-second","low","xhigh"]]);for(const x of r.actions)assert.deepEqual(x,{label:x.label,model:x.model,target:x.target,from:x.from,effortEvents:1,deliveredInputDelta:0,draft:"empty",pending:true,trusted:true,truthfulDisplay:true,sameIdentity:true,sameProcessLineage:true,fileExists:true});assert.deepEqual(r.screenshots,[]);assert.equal(r.visualFrames,undefined)
assert.deepEqual(r.runtimePids.length,3);assert.equal(new Set(r.runtimePids).size,3);assert.ok(r.runtimePids.every(x=>Number.isSafeInteger(x)&&x>0))
assert.equal(r.handoff.samePid,true);assert.notEqual(r.handoff.oldFile,r.handoff.newFile);assert.equal(r.handoff.activation,1);assert.match(r.handoff.activationId,/^[0-9a-f]{8}$/);assert.equal(r.handoff.complete,true);assert.equal(r.handoff.exactTitlePair,true)
assert.equal(r.providerConnections,0);assert.equal(r.providerRequests,0);for(const n of ["submitted","beforeTurns","turns","tools","providerResponses"])assert.equal(r[n],0);
assert.equal(r.preservedConfig,true);assert.equal(r.completeLogs,true);assert.equal(r.ordinaryHomeAbsent,true);assert.equal(r.observerShutdowns,3);assert.equal(r.observerInstances,3);assert.equal(r.desktopSuccessfulExitCount,3)
assert.deepEqual(r.runtimeProvenance,{executableAncestry:true,stablePids:true,windowsJobMembership:win?true:null})
// Additive daemon-cleanup acceptance: the previous complete/status/ledger,
// successful exits and exact executable checks above/below remain unchanged.
const dc=r.officialCleanup,dcKeys=(v,n)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("|")===n.slice().sort().join("|")
const dcPid=n=>Number.isSafeInteger(n)&&n>1&&n<=0x7fffffff
assert.ok(dcKeys(dc,["step","preflight","lastExactCount","lastExactPids","roots","knownCliPids","rootsGoneBefore","tabsVerified","boards","mode","stop","naturalZeroBeforeHost","rootsGoneAfter","exactCountAfterHost","complete"]))
assert.equal(dc.step,"complete");assert.equal(dc.complete,true)
const dcFile=await stat(runtime),dcBuild="19.8.14+"+(Math.floor(dcFile.mtimeMs)*1000+dcFile.size%1000)
assert.deepEqual(dc.preflight,{emptyDaemonDir:true,exactProcessCount:0,expectedBuild:dcBuild})
assert.equal(dc.lastExactCount,0);assert.deepEqual(dc.lastExactPids,[])
assert.deepEqual(dc.roots,r.runtimePids);assert.ok(Array.isArray(dc.knownCliPids)&&dc.knownCliPids.length>=3&&dc.knownCliPids.length<=33&&dc.knownCliPids.every(dcPid))
assert.deepEqual(dc.knownCliPids,[...new Set(dc.knownCliPids)].sort((a,b)=>a-b));assert.ok(dc.roots.every(p=>dc.knownCliPids.includes(p)))
assert.equal(dc.rootsGoneBefore,true);assert.equal(dc.tabsVerified,true);assert.equal(dc.naturalZeroBeforeHost,true);assert.equal(dc.rootsGoneAfter,true);assert.equal(dc.exactCountAfterHost,0)
assert.ok(Array.isArray(dc.boards)&&dc.boards.length>=2&&dc.boards.length<=3)
assert.deepEqual(dc.boards.map(b=>b.label),dc.boards.length===2?["initial","offline-final"]:["initial","after-short-grace","offline-final"])
const dcWorkers=[],dcDaemons=[],dcPredicts=[]
for(const b of dc.boards){
 assert.ok(dcKeys(b,["label","beforePids","afterPids","worker","daemon","live","terminalCount","stderrBytes"]))
 for(const a of [b.beforePids,b.afterPids])assert.ok(Array.isArray(a)&&a.length<=1&&a.every(dcPid)&&a.every(p=>!dc.knownCliPids.includes(p)))
 assert.ok(b.afterPids.every(p=>b.beforePids.includes(p)))
 if(b.worker===null)assert.deepEqual(b.beforePids,[])
 else{
  const w=b.worker;assert.ok(dcKeys(w,["pid","parent","start","birthMs","exactExecutable","ownerMatch","workerSelector","workerTitle","ownedEnv"]))
  assert.deepEqual(b.beforePids,[w.pid]);assert.ok(dcPid(w.pid)&&Number.isSafeInteger(w.parent)&&w.parent>=0&&typeof w.start==="string"&&/^\d{1,20}$/.test(w.start)&&Number.isSafeInteger(w.birthMs)&&w.birthMs>0)
  assert.equal(w.exactExecutable,true);assert.equal(w.ownerMatch,true)
  if(win){assert.equal(w.workerSelector,true);assert.equal(w.workerTitle,null);assert.equal(w.ownedEnv,null)}
  else{assert.ok(typeof w.workerSelector==="boolean"&&typeof w.workerTitle==="boolean"&&(w.workerSelector||w.workerTitle));assert.equal(w.ownedEnv,true)}
  dcWorkers.push(w)
 }
 if(b.daemon===null)assert.deepEqual(b.afterPids,[])
 else{
  const d=b.daemon;assert.ok(dcKeys(d,["pid","build","startedAt"])&&b.worker)
  assert.equal(d.pid,b.worker.pid);assert.equal(d.build,dcBuild);assert.ok(Number.isSafeInteger(d.startedAt)&&d.startedAt>=b.worker.birthMs-2000)
  dcDaemons.push(d)
 }
 assert.ok(Number.isSafeInteger(b.terminalCount)&&b.terminalCount>=0&&Number.isSafeInteger(b.stderrBytes)&&b.stderrBytes>=0&&b.stderrBytes<=256*1024)
 assert.ok(Array.isArray(b.live)&&b.live.length+b.terminalCount<=32)
 if(!b.afterPids.length)assert.deepEqual(b.live,[])
 assert.ok(b.live.filter(u=>u.kind==="predict").length<=1)
 for(const u of b.live){
  assert.ok(dcKeys(u,["kind","scope","state","leases","pidCount","hold","idlePolicyMs","onIdle","restart","survive","idleMsRemaining"]))
  assert.ok(["global","project","session"].includes(u.scope));assert.equal(u.leases,0);assert.equal(u.pidCount,0);assert.equal(u.hold,"leases");assert.equal(u.restart,"no");assert.equal(u.survive,"none")
  assert.ok(Number.isSafeInteger(u.idleMsRemaining))
  if(u.kind==="predict"){
   assert.equal(u.scope,"global");assert.equal(u.state,"ready");assert.equal(u.idlePolicyMs,900000);assert.equal(u.onIdle,"flush-stop");assert.ok(u.idleMsRemaining>30000&&u.idleMsRemaining<=902000);dcPredicts.push(b.label)
  }else{
   assert.equal(u.kind,"other");assert.equal(b.label,"initial");assert.ok(["ready","running","stopping"].includes(u.state));assert.equal(u.idlePolicyMs,0);assert.equal(u.onIdle,"stop");assert.ok(u.idleMsRemaining>=-2000&&u.idleMsRemaining<=17000)
  }
 }
}
if(dcWorkers.length)assert.ok(dcWorkers.every(w=>w.pid===dcWorkers[0].pid&&w.start===dcWorkers[0].start&&w.birthMs===dcWorkers[0].birthMs))
if(dcDaemons.length)assert.ok(dcDaemons.every(d=>d.pid===dcDaemons[0].pid&&d.startedAt===dcDaemons[0].startedAt&&d.build===dcDaemons[0].build))
const dcFirst=dc.boards[0],dcLast=dc.boards.at(-1),dcActive=dc.boards.at(-2)
assert.deepEqual(dcLast.beforePids,[]);assert.deepEqual(dcLast.afterPids,[]);assert.equal(dcLast.worker,null);assert.equal(dcLast.daemon,null);assert.deepEqual(dcLast.live,[])
if(dc.boards.length===3)assert.ok(dcFirst.live.some(u=>u.kind==="other"))
assert.ok(["no-daemon","natural","predict-stop"].includes(dc.mode))
if(dc.mode==="predict-stop"){
 assert.ok(dcFirst.live.some(u=>u.kind==="predict"))
 assert.equal(dcActive.live.length,1);assert.equal(dcActive.live[0].kind,"predict");assert.equal(dcActive.afterPids.length,1)
 assert.deepEqual(dcPredicts,dc.boards.length===3?["initial","after-short-grace"]:["initial"])
 assert.deepEqual(dc.stop,{attempts:1,exitCode:0,exactId:true,exactGeneration:true,terminal:true})
}else{
 assert.deepEqual(dcPredicts,[]);assert.equal(dc.stop,null)
 if(dc.mode==="no-daemon"){assert.equal(dcFirst.worker,null);assert.equal(dcFirst.daemon,null);assert.deepEqual(dcFirst.live,[]);assert.equal(dcWorkers.length,0);assert.equal(dc.boards.length,2)}
 else assert.ok(dcFirst.worker&&dcWorkers.length>=1)
}

assert.match(r.settingsBaseline,/^[a-f0-9]{64}$/);assert.match(r.settingsHandoff,/^[a-f0-9]{64}$/);assert.notEqual(r.settingsBaseline,r.settingsHandoff);assert.equal(r.settingsFinal,r.settingsHandoff)
const boundary=r.settingsChecks.findIndex(a=>a.stage==="handoff-exact-title-pair");assert.ok(boundary>0&&boundary<r.settingsChecks.length-1)
assert.ok(r.settingsChecks.every((a,i)=>a.digest===(i<boundary?r.settingsBaseline:r.settingsHandoff)))
assert.equal(r.settingsChecks[0].stage,"startup-normalized");assert.equal(r.settingsChecks.at(-1).stage,"complete")
for(const stage of ["fresh","resume-A","resume-auto-fixed","handoff","handoff-new-effort","nonreasoning","final","shutdown","complete"])assert.ok(r.settingsChecks.some(x=>x.stage===stage))
const [f,a,b,c]=r.finalStates;assert.deepEqual(r.finalStates.map(x=>x.label),["fresh-reserved","A-before-explicit-switch","B-normal-exit","C-normal-exit"])
assert.deepEqual(r.finalStates.map(x=>x.pid),[r.runtimePids[0],r.runtimePids[1],r.runtimePids[1],r.runtimePids[2]])
assert.equal(new Set(r.finalStates.map(x=>x.id)).size,4);assert.ok(r.finalStates.every(x=>x.draft==="empty"&&x.homeMatch===true))
assert.deepEqual(r.finalStates.map(x=>x.fileExists),[false,true,true,true]);assert.deepEqual(r.finalStates.map(x=>x.reasoning),[true,true,true,false])
assert.deepEqual(r.finalStates.map(x=>x.model),["fixture-local/gpt-5.3-codex","fixture-local/gpt-5.3-codex","fixture-local/fixture-second","fixture-local/fixture-plain"])
assert.deepEqual([f.effective,a.effective,b.effective],["xhigh","xhigh","xhigh"]);assert.equal(a.id,r.handoff.oldFile);assert.equal(b.id,r.handoff.newFile)
assert.deepEqual(r.finalJournalTails,{A:2,B:3,C:2})
 assert.deepEqual(r.journalExitDigests.map(x=>x.label),["A","B","C"]);for(const x of r.journalExitDigests){assert.deepEqual(Object.keys(x).sort(),["afterBytes","afterSha256","appendedExit","exactPrefix","label","preBytes","preSha256"]);assert.ok(Number.isSafeInteger(x.preBytes)&&x.preBytes>0&&Number.isSafeInteger(x.afterBytes)&&x.afterBytes>=x.preBytes);assert.match(x.preSha256,/^[a-f0-9]{64}$/);assert.match(x.afterSha256,/^[a-f0-9]{64}$/);assert.equal(x.exactPrefix,true);assert.equal(x.appendedExit,x.label!=="A");if(x.label==="A"){assert.equal(x.preBytes,x.afterBytes);assert.equal(x.preSha256,x.afterSha256)}else{assert.ok(x.afterBytes>x.preBytes);assert.notEqual(x.preSha256,x.afterSha256)}}
 assert.deepEqual(r.finalJournalDigests.map(x=>x.label),["A","B","C"]);for(const x of r.finalJournalDigests){assert.deepEqual(Object.keys(x).sort(),["after","before","bytes","label"]);assert.ok(Number.isSafeInteger(x.bytes)&&x.bytes>0);assert.match(x.before,/^[a-f0-9]{64}$/);assert.equal(x.before,x.after);const exit=r.journalExitDigests.find(y=>y.label===x.label);assert.equal(exit.afterSha256,x.before);assert.equal(exit.afterBytes,x.bytes)}
assert.deepEqual(r.desktopExitedTabs,[f,b,c].map((x,i)=>({label:["F","B","C"][i],id:x.id,pid:x.pid,success:true,controlsUnavailable:true})))
assert.deepEqual(r.sessionTreeInitial,{journals:["A","B","C"],ordinaryEntries:true,allowedEmptyOrLaunchDirectories:0})
assert.deepEqual(r.sessionTreeFinal.journals,["A","B","C"]);assert.equal(r.sessionTreeFinal.ordinaryEntries,true)
assert.ok(Number.isSafeInteger(r.sessionTreeFinal.allowedEmptyOrLaunchDirectories)&&r.sessionTreeFinal.allowedEmptyOrLaunchDirectories>=1&&r.sessionTreeFinal.allowedEmptyOrLaunchDirectories<=5)
assert.deepEqual(r.sessionTreeFinal.cleanLeaseLabels,["A","B","C"])
assert.equal(r.sessionTreeFault,undefined);assert.equal(r.sessionTreeBound,undefined);assert.equal(r.sessionLeaseFailure,undefined);assert.equal(r.leaseCompilerFailure,undefined);assert.equal(r.leaseProbeFailure,undefined)
assert.equal(r.postProbePreserved,true)
const slKeys=(v,n)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("|")===n.slice().sort().join("|")
assert.ok(Number.isSafeInteger(r.sessionLeaseDesktopPid)&&r.sessionLeaseDesktopPid>0&&!r.runtimePids.includes(r.sessionLeaseDesktopPid))
const sl=r.sessionLeaseChecks,sProbe=r.sessionLeaseProbe,emptyLeaseDigest=createHash("sha256").update(Buffer.alloc(0)).digest("hex")
assert.ok(slKeys(sProbe,["compilerExitCode","sourceSha256","fs2Version","fs2RegistryChecksum","fs2RlibSha256","executableSha256","compiled"]))
assert.equal(sProbe.compilerExitCode,0);assert.equal(sProbe.compiled,true);assert.equal(sProbe.sourceSha256,"c31b3780fe308bd745b7b1bd04a7fd6510beddd7a5f56519a94dc67098237720");assert.equal(sProbe.fs2Version,"0.4.3");assert.equal(sProbe.fs2RegistryChecksum,"9564fc758e15025b46aa6643b1b77d047d1a56a1aea6e01002ac0c7026876213");for(const n of ["sourceSha256","fs2RlibSha256","executableSha256"])assert.match(sProbe[n],/^[a-f0-9]{64}$/)
assert.deepEqual(sl.map(x=>[x.label,x.state]),[["A","active"],["B","active"],["C","active"],["A","released"],["B","released"],["C","released"]])
for(let i=0;i<sl.length;i++){
 const x=sl[i]
 if(i<3){
  assert.ok(slKeys(x,["label","state","size","sameFile","metadataRead","ownerPid","sessionPathMatches","purpose"]))
  assert.equal(x.sameFile,null);assert.ok(Number.isSafeInteger(x.size)&&x.size>0&&x.size<=65536)
  if(x.metadataRead==="verified"){assert.equal(x.ownerPid,r.sessionLeaseDesktopPid);assert.equal(x.sessionPathMatches,true);assert.equal(x.purpose,i===1?"runtime_discovered":"resume")}
  else{assert.ok(win&&["sharing-violation","lock-violation"].includes(x.metadataRead));assert.equal(x.ownerPid,null);assert.equal(x.sessionPathMatches,null);assert.equal(x.purpose,null)}
 }else{
  assert.deepEqual(x,{label:["A","B","C"][i-3],state:"released",size:0,sameFile:true,privateOwner:true,sha256:emptyLeaseDigest,probeExitCode:0,lockAvailable:true,stableBytes:true})
 }
}


assert.deepEqual(r.sessionTreeObserved,{journals:["A","B","C"],ordinaryEntries:true,allowedEmptyOrLaunchDirectories:r.sessionTreeFinal.allowedEmptyOrLaunchDirectories,cleanLeaseLabels:["A","B","C"],released:["A","B","C"].map(label=>({label,sameFile:true,privateOwner:true,size:0,sha256:emptyLeaseDigest,stableBytes:true}))})
const progress=r.leaseProgress
assert.ok(slKeys(progress,["entries","firstError"]));assert.equal(progress.firstError,null);assert.ok(Array.isArray(progress.entries)&&progress.entries.length>0&&progress.entries.length<=768)
for(const [i,x] of progress.entries.entries()){assert.ok(slKeys(x,["seq","step","label","outcome"]));assert.equal(x.seq,i+1);assert.match(x.step,/^[a-z-]{1,64}$/);assert.ok(x.label===null||["A","B","C","root","home","omp","agent","sessions","journal","directory","unknown"].includes(x.label));assert.equal(x.outcome,"ok")}
for(const step of ["initial-session-tree","preexit-journal-paths","final-journal-paths","postprobe-journal-paths","final-reserved-path","final-journal","final-profile","final-session-tree","tree-first-walk","preprobe-retained-stat","preprobe-private-owner","preprobe-empty-bytes","compile-readonly-probe","probe-cargo-lock-read","probe-deps-realpath","probe-deps-list","probe-library-lstat","probe-library-hash","probe-path-absent","probe-compiler-spawn","probe-library-rehash","probe-executable-lstat","probe-executable-hash","verify-released-lease","released-probe-spawn","released-after-bytes","tree-second-walk","postprobe-journal","postprobe-profile","postprobe-exact-process-zero","postprobe-roots-gone"])assert.ok(progress.entries.some(x=>x.step===step))
for(const step of ["preprobe-retained-stat","preprobe-private-owner","preprobe-empty-bytes","verify-released-lease","released-probe-spawn","released-after-bytes","final-journal","postprobe-journal","preexit-journal-bytes","final-journal-bytes","journal-exit-byte-proof","postprobe-journal-bytes"])assert.deepEqual(progress.entries.filter(x=>x.step===step).map(x=>x.label),["A","B","C"])

for(const [guard,read] of [["preexit-journal-paths","preexit-journal-bytes"],["final-journal-paths","final-archive-bytes"],["postprobe-journal-paths","postprobe-archive-bytes"]]){
 const g=progress.entries.filter(x=>x.step===guard),rs=progress.entries.filter(x=>x.step===read);assert.equal(g.length,1);assert.ok(rs.length>0&&rs.every(x=>x.seq>g[0].seq))
 const span=progress.entries.filter(x=>x.seq>g[0].seq&&x.seq<rs[0].seq),ancestors=["root","home","omp","agent","sessions"],journals=["A","B","C"],all=[...ancestors,...journals]
 const ls=step=>span.filter(x=>x.step===step).map(x=>x.label)
 assert.deepEqual(ls("journal-ancestor"),ancestors);assert.deepEqual(ls("journal-ordinary-node"),journals);assert.deepEqual(ls("node-lstat"),all);assert.deepEqual(ls("node-realpath"),all);assert.deepEqual(ls("node-reparse"),win?all:[]);assert.deepEqual(ls("journal-root-canonical"),["sessions"]);assert.deepEqual(ls("journal-path-canonical"),journals)
}
assert.equal(r.inputObservation,"official-decoded-key-paste-hook")

assert.deepEqual(r.intentionalInput,[{pid:a.pid,kind:"handoff-A-B",delta:1}])
const summed=new Map();for(const x of r.intentionalInput)summed.set(x.pid,(summed.get(x.pid)??0)+x.delta);
const attributed=r.attributedProtocolReply
if(attributed===null){
 assert.equal(r.cprEvidence?.status,win?"not-requested":"no-unrequested-input")
 if(!win){
  const ce=r.cprEvidence
  assert.ok(["not-installed","restored"].includes(ce.hookState)&&["observed","unavailable"].includes(ce.traceStatus))
  assert.ok(ce.reason===null||typeof ce.reason==="string"&&/^cpr-[a-z-]+$/.test(ce.reason)&&ce.reason.length<=96)
  // No accepted run with an ambiguous install or restore, including the
  // zero-extra path. A non-installed tap has no transport observation.
  assert.ok(ce.fallbackObserved===null||typeof ce.fallbackObserved==="boolean")
  if(ce.hookState==="not-installed"||ce.fallbackObserved===null)assert.ok(ce.traceStatus==="unavailable"&&ce.reason!==null&&ce.fallbackObserved===null)
  if(ce.traceStatus==="observed")assert.ok(ce.hookState==="restored"&&ce.fallbackObserved===false&&ce.reason===null)
  else assert.ok(ce.reason!==null)
 }
}else{
 assert.ok(!win&&r.cprEvidence?.status==="attributed")
 const ce=r.cprEvidence,sites=await builtCprSites()
 assert.deepEqual(ce.sites,sites)
 const baseline=ce.baseline,event=ce.event,observations=ce.observations
 assert.ok(baseline&&baseline.pid===f.pid&&baseline.id===f.id&&baseline.model===f.model&&baseline.effective===f.effective&&typeof baseline.instance==="string"&&baseline.instance.length>0&&baseline.draft==="empty"&&baseline.fileExists===false&&baseline.messageCount===0&&baseline.deliveredInputCount===0&&Number.isSafeInteger(baseline.seq)&&baseline.seq>=1)
 assert.ok(Array.isArray(observations)&&observations.length>=2&&observations.length<=200)
 assert.deepEqual(observations[0],baseline)
 const fieldList=["pid","instance","id","model","effective","draft","fileExists","messageCount","headerDigest","otherDigest","effortDigest","activationDigest","deliveredInputCount","seq"].sort()
 assert.deepEqual(Object.keys(baseline).sort(),fieldList)
 for(const name of ["headerDigest","otherDigest","effortDigest","activationDigest"])assert.match(baseline[name],/^[a-f0-9]{64}$/)
 let previous=0
 for(const [i,x] of observations.entries()){
  assert.deepEqual(Object.keys(x).sort(),fieldList)
  assert.equal(x.seq,baseline.seq+i)
  for(const name of fieldList)if(name!=="seq"&&name!=="deliveredInputCount")assert.deepEqual(x[name],baseline[name])
  assert.ok(Number.isSafeInteger(x.deliveredInputCount)&&x.deliveredInputCount>=previous&&x.deliveredInputCount<=1)
  previous=x.deliveredInputCount
 }
 assert.equal(previous,1)
 assert.deepEqual(Object.keys(event).sort(),["instance","pid","seq","kind","id","category","cpr"].sort())
 assert.deepEqual(Object.keys(event.cpr).sort(),["row","col","atMs"].sort())
 assert.ok(Number.isSafeInteger(ce.firstCheckpointAtMs)&&ce.firstCheckpointAtMs>=ce.trace.armedAtMs&&ce.firstCheckpointAtMs<=ce.trace.finishedAtMs&&event.cpr.atMs>=ce.firstCheckpointAtMs-2)
 assert.deepEqual(matchCprAttribution(ce.trace,baseline,event,sites),attributed)
 assert.equal(attributed.pid,f.pid);assert.equal(attributed.id,f.id)
}
const expectedRaw=new Map(summed);if(attributed)expectedRaw.set(attributed.pid,(expectedRaw.get(attributed.pid)??0)+1)
assert.equal(new Set(r.deliveredInputFinal.map(x=>x.pid)).size,r.deliveredInputFinal.length);assert.equal(r.deliveredInputFinal.length,expectedRaw.size);assert.ok(r.deliveredInputFinal.every(x=>x.count===expectedRaw.get(x.pid)))
assert.equal(new Set(r.deliveredUserInputFinal.map(x=>x.pid)).size,r.deliveredUserInputFinal.length);assert.equal(r.deliveredUserInputFinal.length,summed.size);assert.ok(r.deliveredUserInputFinal.every(x=>x.count===summed.get(x.pid)))
const diagnosticKinds=["cursor-left-shaped","cursor-right-shaped","cursor-report-shaped","terminal-reply-shaped","focus-shaped","bracketed-paste-shaped","control-key-shaped","printable-key-shaped","other"]
const diagnosticLabels=["fresh-open-before-focus","fresh-terminal-before-pointer","resume-A-ready","resume-select-before-pointer","resume-select-before-escape","resume-select-after-escape","resume-auto-fixed-before-prepare","resume-auto-fixed-before-key","resume-auto-fixed-after-key","handoff-terminal-before-pointer","handoff-terminal-after-pointer","handoff-A-B-before-input","handoff-A-B-after-input","handoff-select-before-pointer","handoff-select-before-escape","handoff-select-after-escape","handoff-effect-before-prepare","handoff-effect-before-key","handoff-effect-after-key","resume-C-ready","lifecycle-final-before-shutdown","shutdown-final-ledger"]
const diagnosticIntentKinds=["handoff-A-B"]
const diagnosticIntentPids=[a.pid]
const diagnosticCounts=new Map(),diagMax=64,diagPidMax=8
assert.ok(!r.inputObserverMismatch)
assert.ok(Array.isArray(r.inputDiagnostics)&&r.inputDiagnostics.length<=diagMax)
assert.deepEqual(r.inputDiagnostics.map(d=>d.label),diagnosticLabels)
for(const d of r.inputDiagnostics){
 const k=diagnosticIntentKinds.findIndex(n=>d.label===n+"-after-input")
 assert.deepEqual(Object.keys(d).sort(),[...["label","phase","ownerPid","groups","overflow"],...(k<0?[]:["window"])].sort())
 assert.ok(r.stages.includes(d.phase));assert.ok(d.ownerPid===null||r.runtimePids.includes(d.ownerPid))
 assert.deepEqual(d.overflow,{pids:0,observed:0,allowed:0,protocol:0});assert.ok(Array.isArray(d.groups)&&d.groups.length<=diagPidMax)
 const groups=new Map()
 for(const g of d.groups){
  assert.deepEqual(Object.keys(g).sort(),["pid","observed","allowed","categories","protocol"].sort())
  assert.ok(r.runtimePids.includes(g.pid)&&!groups.has(g.pid));groups.set(g.pid,g)
  assert.ok(Number.isSafeInteger(g.observed)&&g.observed>=0)
  assert.equal(g.allowed,diagnosticCounts.get(g.pid)??0)
  assert.ok(g.categories&&typeof g.categories==="object"&&!Array.isArray(g.categories))
  for(const [kind,count] of Object.entries(g.categories))assert.ok(diagnosticKinds.includes(kind)&&Number.isSafeInteger(count)&&count>0)
  assert.equal(Object.values(g.categories).reduce((a,b)=>a+b,0),g.observed)
  // Attribution, if any, appears exactly at the original pre-pointer
  // checkpoint and persists as a raw protocol count; all user counts remain
  // governed by the single explicit lifecycle handoff window.
  const protocol=attributed?.pid===g.pid&&diagnosticLabels.indexOf(d.label)>=diagnosticLabels.indexOf("fresh-terminal-before-pointer")?1:0
  assert.equal(g.protocol,protocol)
  if(protocol)assert.ok(g.categories["cursor-report-shaped"]>=1)
  assert.ok(g.observed>=g.protocol)
  if(g.pid!==d.ownerPid||k<0)assert.equal(g.observed-g.protocol,g.allowed)
 }
 for(const pid of diagnosticCounts.keys())assert.ok(groups.has(pid))
 if(attributed&&diagnosticLabels.indexOf(d.label)>=diagnosticLabels.indexOf("fresh-terminal-before-pointer"))assert.ok(groups.has(attributed.pid))
 if(d.ownerPid!==null)assert.ok(groups.has(d.ownerPid))
 if(k>=0){
  assert.equal(d.ownerPid,diagnosticIntentPids[k])
  const g=groups.get(d.ownerPid),delta=g.observed-g.protocol-g.allowed
  assert.deepEqual(Object.keys(d.window).sort(),["min","max","delta"].sort())
  assert.equal(d.window.min,1);assert.ok(Number.isSafeInteger(d.window.max)&&d.window.max>=1)
  assert.equal(d.window.delta,delta);assert.equal(delta,r.intentionalInput[k].delta)
  diagnosticCounts.set(g.pid,g.observed-g.protocol)
 }
}
assert.deepEqual([...diagnosticCounts].sort((a,b)=>a[0]-b[0]),r.deliveredUserInputFinal.map(x=>[x.pid,x.count]).sort((a,b)=>a[0]-b[0]))
assert.deepEqual((await readdir(dir)).sort(),["effort-result.json"])
console.log("Verified exact native H5 saved-session lease lifecycle, official isolated runtime, retained same-inode empty released sidecars and actual read-only lock availability, two representative effort writes survived exact journal exit, no new model/visual exercise for "+e.RUNNER_OS)
