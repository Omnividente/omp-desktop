import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {readFile,readdir,stat} from "node:fs/promises"
import {join} from "node:path"
const H="b364fe11d32d42928b0e7d476b7b3932b4734598",T="8d3f512ff0a9747372c9cae227b1f13f68865d2f",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
assert.ok(win?process.platform==="win32":process.platform==="linux"&&e.RUNNER_OS==="Linux")
const hash=async p=>{const h=createHash("sha256");for await(const b of createReadStream(p))h.update(b);return h.digest("hex")}
const sha=b=>createHash("sha256").update(b).digest("hex")
const r=JSON.parse(await readFile(join(dir,"terminal-link-rearm.json"),"utf8"))
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
assert.equal(r.status,"passed");assert.equal(r.phase,"complete");assert.ok(!r.failure&&!r.cleanup&&!r.denials)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,"1")
assert.equal(r.engine,win?"WebView2":"WebKitGTK");assert.ok(typeof r.engineVersion==="string"&&r.engineVersion.length>0)
assert.equal(r.desktop,await hash(join("product","src-tauri","target","debug",win?"omp-desktop.exe":"omp-desktop")))
assert.equal(r.receiver,await hash(join(e.RUNNER_TEMP,win?"receiver.exe":"receiver")))
assert.equal(r.terminalProgram,"synthetic-offline-pty-compat-19.8.13");assert.ok(Number.isSafeInteger(r.desktopPid)&&r.desktopPid>0&&Number.isSafeInteger(r.receiverPid)&&r.receiverPid>0&&r.receiverPid!==r.desktopPid);assert.match(r.terminalId,new RegExp("^terminal-"+r.desktopPid+"-\\d+$"))
assert.deepEqual(r.stages,["fixture","startup","resume","calibrate","actual-link-output","initial-preview","single-move-offer","cancel-rehover","single-move-reoffer","explicit-copy","final","complete"])
assert.deepEqual(r.calibrated,["z","enter"]);assert.deepEqual(r.verifiedInput,{calibrated:2,unexpected:0})
const stages=["close-good"]
assert.deepEqual(r.paint.map(x=>x.stage),stages);assert.ok(r.paint.every(x=>Number.isSafeInteger(x.cols)&&x.cols>=60&&x.cols<=240&&Number.isSafeInteger(x.rows)&&x.rows>=15&&x.rows<=100))
const URL_LINE=("  URL: https://example.invalid/"+"literal-path-".repeat(50)).slice(0,499)+"tail"
const BODY=[...Array.from({length:120},(_,j)=>{const i=j+1;return `  section ${String(i).padStart(3,"0")}: Привет 世界 / exact ${i*i+17}`}),URL_LINE,...Array.from({length:4},(_,j)=>{const i=j+1;return `  tail ${String(i).padStart(2,"0")}: строка λ exact ${i*11+19}`})].join("\n")+"\n"
assert.ok(URL_LINE.length===503);assert.equal(r.viewportProbe,undefined)
function scroll(v,p,closing){assert.ok(v&&[v.height,v.thumb,v.top,v.bottom].every(Number.isFinite)&&v.height>0&&v.thumb>=20&&v.thumb<v.height&&v.top>=-1&&v.bottom>=-1&&Math.abs(v.thumb-Math.max(20,Math.floor(v.height*p.rows/p.physicalRows)))<=2);assert.ok(closing?v.bottom<=1&&v.top>1:v.top<=1&&v.bottom>1)}
assert.deepEqual(r.viewports.map(x=>x.stage),stages)
for(let i=0;i<1;i++){const v=r.viewports[i],p=r.paint[i],wraps=Math.ceil(503/p.cols),filler=p.rows-5-wraps;assert.ok(filler>=0&&503%p.cols!==0);assert.equal(v.cols,p.cols);assert.equal(v.rows,p.rows);assert.equal(v.wraps,wraps);assert.equal(v.filler,filler);assert.equal(v.physicalRows,127+wraps+filler);assert.equal(v.topRow,122);assert.equal(v.hoverRow,wraps);assert.equal(v.changedRow,null);assert.equal(v.changedUrlOffset,null);assert.equal(v.wheels,0);scroll(v.thumb,v,true);scroll(v.bottomStart,v,true);const q=v.initialBottom;assert.ok(q&&[q.height,q.thumb,q.top,q.bottom].every(Number.isFinite)&&q.height===v.bottomStart.height&&q.thumb===v.bottomStart.thumb&&q.top>1&&q.bottom>=-1&&q.bottom<=Math.ceil((q.height-q.thumb)/(v.physicalRows-v.rows))+1);assert.equal(v.downCorrections,q.bottom>1?1:0)}
const route=["initial-preview","single-move-offer","cancel-rehover","single-move-reoffer"],p=r.viewports[0]
const url=URL_LINE.slice("  URL: ".length)
assert.equal(r.routeProbe,undefined);assert.deepEqual(r.route.map(x=>x.stage),route)
for(let i=0;i<4;i++){
 const a=r.route[i],g=a.geometry,preview=i%2===0
 assert.ok(g&&[g.x,g.y,g.w,g.h,g.vw,g.vh].every(Number.isFinite)&&g.dpr===1&&g.w/p.cols>=4&&g.w/p.cols<=30&&g.h/p.rows>=14&&g.h/p.rows<=45&&g.x>=0&&g.y>=0&&g.x+g.w<=g.vw+1&&g.y+g.h<=g.vh+1)
 assert.deepEqual(g,r.route[0].geometry)
 assert.equal(a.row,preview?0:p.hoverRow);assert.equal(a.x,Math.round(g.x+5.5*g.w/p.cols));assert.equal(a.y,Math.round(g.y+(a.row+.5)*g.h/p.rows))
 assert.ok(a.clipboardUnchanged&&a.focusUnchanged&&a.scrollUnchanged);assert.equal(a.clipboardUnchanged,true);assert.equal(a.focusUnchanged,true);assert.equal(a.scrollUnchanged,true)
 assert.deepEqual(Object.keys(a.input).sort(),["clicks","downs","ups","wheelDowns","wheelUps"]);assert.ok(Object.values(a.input).every(n=>Number.isSafeInteger(n)&&n>=0&&n<=256));assert.equal(a.input.clicks,0);assert.deepEqual(a.input,r.route[0].input)
 assert.ok(Array.isArray(a.events)&&a.events.length===2);assert.deepEqual(a.events.map(x=>x.kind),["pointermove","mousemove"])
 for(const m of a.events){assert.equal(m.trusted,true);assert.equal(m.type,"mouse");assert.equal(m.buttons,0);assert.equal(m.screen,true);assert.ok(Math.abs(m.x-a.x)<=1&&Math.abs(m.y-a.y)<=1&&Number.isFinite(m.stamp))}
 assert.ok(a.events[1].stamp>=a.events[0].stamp&&a.events[1].stamp-a.events[0].stamp<=50)
 if(i)assert.ok(a.events[0].stamp-r.route[i-1].events[1].stamp>=r.route[i-1].holdMs)
 if(preview){assert.equal(a.holdMs,i===0?300:500);assert.equal(a.urlDigest,sha(url));assert.equal(a.urlBytes,Buffer.byteLength(url));assert.equal(a.previewVisible,true);assert.equal(a.copyAbsent,true);assert.equal(a.copyOffered,undefined)}
 else{assert.equal(a.holdMs,420);assert.equal(a.previewAbsent,true);assert.equal(a.copyOffered,true);assert.ok(Number.isSafeInteger(a.buttonRow)&&a.buttonRow>=p.wraps-1&&a.buttonRow<=p.wraps+3);assert.equal(a.previewVisible,undefined)}
}
assert.deepEqual(r.clipboard.map(x=>x.stage),["explicit-copy"]);assert.deepEqual(r.preactivation,[{stage:"explicit-copy",hoverUnchanged:true,pressedUnchanged:true}])
{const a=r.clipboard[0];assert.equal(a.format,"LF");assert.equal(a.digest,sha(BODY));assert.equal(a.bytes,Buffer.byteLength(BODY));assert.equal(a.focusUnchanged,true);assert.equal(a.scrollUnchanged,true);assert.deepEqual(a.after,p.thumb);assert.equal(a.row,r.route[3].buttonRow)}
const pointer={trusted:true,type:"mouse",button:0,copy:true};assert.deepEqual(r.activation,{downs:[pointer],ups:[pointer],clicks:[{trusted:true}]})
assert.equal(r.staleOutputRefused,undefined)
assert.equal(r.ordinaryProtectedPathsAbsent,true)
if(win){
 const k=r.knownFolders;assert.deepEqual(Object.keys(k).sort(),["compiler","folders","resolver"])
 for(const p of [k.compiler,k.resolver]){assert.deepEqual(Object.keys(p).sort(),["exitCode","outcome","stderrBytes","stdoutBytes"]);assert.equal(p.outcome,"exited");assert.equal(p.exitCode,0);assert.equal(p.stderrBytes,0);assert.ok(Number.isSafeInteger(p.stdoutBytes)&&p.stdoutBytes>=0&&p.stdoutBytes<=4096)};assert.ok(k.resolver.stdoutBytes>0)
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 assert.deepEqual(Object.keys(k.folders).sort(),["local","profile","roaming"])
 for(const n of ["local","profile","roaming"]){const f=k.folders[n];assert.deepEqual(Object.keys(f).sort(),["dontVerify","verified"]);assert.deepEqual(f.verified,n==="profile"&&f.verified.pathClass==="ordinary-host"?ordinary:fixture);assert.deepEqual(f.dontVerify,f.verified)}
}else assert.equal(r.knownFolders,undefined)
function validateJournalChecks(checks,win,desktopPid){
 assert.ok(Array.isArray(checks)&&checks.length===5)
 assert.deepEqual(checks.map(x=>x.stage),["prelaunch","before-actions","before-exit","native-exit","final-ledger"])
 for(let i=0;i<checks.length;i++){
  const c=checks[i],j=c.journal,l=c.lease
  assert.deepEqual(Object.keys(c).sort(),["entries","journal","lease","stage"])
  assert.deepEqual(c.entries,{count:i===0?1:2,journalPresent:true,leasePresent:i!==0,extra:0})
  assert.deepEqual(Object.keys(j).sort(),["actualBytes","actualDigest","expectedBytes","expectedDigest","firstDiffOffset"])
  assert.ok(Number.isSafeInteger(j.expectedBytes)&&j.expectedBytes>0&&j.expectedBytes<=65536)
  assert.equal(j.actualBytes,j.expectedBytes);assert.match(j.expectedDigest,/^[a-f0-9]{64}$/);assert.equal(j.actualDigest,j.expectedDigest);assert.equal(j.firstDiffOffset,null)
  if(i===0){assert.equal(l,null);continue}
  assert.deepEqual(Object.keys(l).sort(),["metadataRead","ownerPid","purpose","sameFile","sessionPathMatches","size","state"])
  assert.equal(l.sameFile,i===1?null:true)
  if(i<=2){
   assert.equal(l.state,"active");assert.ok(Number.isSafeInteger(l.size)&&l.size>0&&l.size<=65536)
   if(l.metadataRead==="verified"){assert.equal(l.ownerPid,desktopPid);assert.equal(l.sessionPathMatches,true);assert.equal(l.purpose,"resume")}
   else{assert.ok(win&&["sharing-violation","lock-violation"].includes(l.metadataRead));assert.equal(l.ownerPid,null);assert.equal(l.sessionPathMatches,null);assert.equal(l.purpose,null)}
  }else assert.deepEqual(l,{state:"released",size:0,sameFile:true,metadataRead:"empty",ownerPid:null,sessionPathMatches:null,purpose:null})
 }
 assert.equal(checks[0].journal.actualDigest,checks[1].journal.actualDigest);assert.equal(checks[0].journal.actualBytes,checks[1].journal.actualBytes)
 assert.equal(checks[1].lease.size,checks[2].lease.size)
 for(const i of [2,3,4]){assert.equal(checks[i].journal.actualDigest,checks[0].journal.actualDigest);assert.equal(checks[i].journal.actualBytes,checks[0].journal.actualBytes)}
}
assert.equal(r.journalFailure,undefined);validateJournalChecks(r.journalChecks,win,r.desktopPid)
assert.equal(r.successfulExit,true);assert.equal(r.journalExact,true);assert.equal(r.noUnrelatedSettings,true);assert.match(r.settingsBaseline,/^[a-f0-9]{64}$/);assert.equal(r.settingsFinal,r.settingsBaseline)
const allowed=["version","config","config-path","config-text","model-refresh","models","usage","update","agents-unpack"],req=["version","config","config-path","config-text","model-refresh","usage","agents-unpack"]
for(const m of [r.metadataStartup,r.metadataFinal]){assert.ok(Object.keys(m).every(k=>allowed.includes(k)));assert.ok(req.every(k=>Number.isSafeInteger(m[k])&&m[k]>=1));assert.ok(Object.values(m).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100))}
for(const k of Object.keys(r.metadataStartup))assert.ok(r.metadataFinal[k]>=r.metadataStartup[k])
assert.deepEqual(r.screenshots,[...route,"explicit-copy"].map(s=>s+".png"))
assert.deepEqual((await readdir(dir)).sort(),["terminal-link-rearm.json",...r.screenshots].sort())
for(const n of r.screenshots){const path=join(dir,n),s=await stat(path);assert.ok(s.size>1024&&s.size<8*1024*1024);const b=await readFile(path);assert.equal(b.subarray(0,8).toString("hex"),"89504e470d0a1a0a")}
console.log("Verified native single-move link preview copy rearm and exact isolated clipboard/PTy evidence for "+e.RUNNER_OS)
