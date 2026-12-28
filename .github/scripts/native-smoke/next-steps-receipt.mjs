// Independent receipt readback. No raw session text/path or profile files are uploaded.
import assert from "node:assert/strict"
import {readFile,readdir} from "node:fs/promises"
import {createHash} from "node:crypto"
import {join} from "node:path"
const H="4fa9ae85be0e2a00274cd2728724ea93447c77fa",T="589a37cc2c9ef2e4937a542fbbdc96e855d61e29",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
const sha=b=>createHash("sha256").update(b).digest("hex"),digest=x=>assert.match(x,/^[a-f0-9]{64}$/)
const report=JSON.parse(await readFile(join(dir,"next-steps-native.json"),"utf8"))
assert.equal(report.source,H);assert.equal(report.tree,T);assert.equal(report.witness,e.GITHUB_SHA);assert.equal(report.run,e.GITHUB_RUN_ID);assert.equal(report.attempt,"1");assert.equal(report.os,e.RUNNER_OS)
assert.equal(report.status,"passed");assert.equal(report.phase,"complete");assert.equal(report.terminalProgram,"configured-missing");assert.equal(report.pty,false);assert.equal(report.ordinaryProtectedPathsAbsent,true)
assert.ok(!report.failure&&!report.failureScreenshot);assert.deepEqual(report.stages,["fixture","complete"])
assert.equal(report.binary,sha(await readFile(join("product/src-tauri/target/debug",win?"omp-desktop.exe":"omp-desktop"))))
for(const [name,path] of [["build","src-tauri/build.rs"],["capability","src-tauri/capabilities/default.json"],["main","src/main.tsx"],["observer","src/nextStepsNativeObserver.ts"]])assert.equal(report.overlay[name],sha(await readFile(join("product",path))))
const f=report.fixture;assert.equal(f.A.id,f.B.id);assert.equal(f.A.createdAt,f.B.createdAt);assert.notEqual(f.A.path,f.B.path);assert.notEqual(f.A.cwd,f.B.cwd);assert.notEqual(f.A.projectKey,f.B.projectKey);for(const d of [f.A.path,f.B.path,f.A.cwd,f.B.cwd,f.A.projectKey,f.B.projectKey,...f.noteHashes,...Object.values(f.hashes)])digest(d)
assert.deepEqual(report.fixtureFinal,f.hashes)
const groups=[
 {lang:"en",theme:"dark",font:16,width:1400,height:850,hidden:false,reads:[["ordinary-A","read_session_transcript",false,"ordinary",true,17],["refresh-A","read_session_transcript",false,"ordinary",true,17],["branch-A","read_scoped_session_transcript",false,"savedBranch",true,16],["ordinary-branch-A","read_scoped_session_transcript",false,"ordinary",true,17],["restricted-B","read_session_transcript",true,"restricted",true,17],["stale-restricted-B","read_session_transcript",true,"restricted",false,0]],writes:[1,2]},
 {lang:"ru",theme:"light",font:24,width:1040,height:650,hidden:true,reads:[["restricted-A-narrow","read_session_transcript",true,"restricted",true,17]],writes:[]},
 {lang:"zh",theme:"dark",font:16,width:1400,height:850,hidden:false,reads:[["restricted-B-restored","read_session_transcript",true,"restricted",true,17]],writes:[3]}
]
assert.equal(report.passes.length,groups.length)
const allowed=new Set(["bootstrap","read_project_launch_declaration","read_project_git_checkout","sample_resource_health","desktop_update_status","read_session_transcript","read_scoped_session_transcript","plugin:app|version","plugin:event|listen","plugin:event|unlisten","plugin:window|is_focused"]),denied=new Set(["save_workspace_selection","desktop_update_check","check_omp_update","plugin:window|set_progress_bar"])
for(let i=0;i<groups.length;i++){
 const p=report.passes[i],g=groups[i],v=p.ledger;for(const k of ["lang","theme","font","width","height","hidden"])assert.equal(p[k],g[k]);digest(p.settingsHash);digest(p.finalRaw);assert.deepEqual(p.fixtureFinal,f.hashes)
 assert.equal(p.engine,win?"WebView2":"WebKitGTK");assert.match(p.engineVersion,/^\d[0-9A-Za-z.+:~_-]{0,70}$/);assert.ok(Number.isInteger(p.desktopPid)&&p.desktopPid>0)
 assert.deepEqual(p.catalogue.sessions,[f.A.path,f.B.path]);assert.deepEqual(p.catalogue.visibleProjects,g.hidden?[f.A.cwd]:[f.A.cwd,f.B.cwd])
 assert.ok(p.closed.preTransportActorZero&&p.closed.actors>=2&&p.closed.engineActors>=1&&p.closed.desktopExit===(win?"exit-0":"observed-exited"));assert.equal(p.closed.otherDriverGroupMembers,win?null:0);assert.equal(p.closed.driverOnlyDisposed,win?null:true)
 assert.equal(v.bad,0);assert.equal(v.pending,0);assert.equal(v.overflow,false);assert.equal(v.otherWrites,0);assert.equal(v.untrusted,0);assert.ok(Number.isInteger(v.assetFetches)&&v.assetFetches>=0&&v.assetFetches<=64)
 assert.ok(v.calls.length<=512&&v.calls.every(c=>c.finished&&Number.isInteger(c.seq)&&Number.isInteger(c.done)&&(c.category==="allowed"?allowed.has(c.cmd):c.category==="denied"&&denied.has(c.cmd)&&!c.ok)))
 assert.deepEqual(v.calls.map(c=>c.done).sort((a,b)=>a-b),Array.from({length:v.calls.length},(_,n)=>n+1))
 assert.equal(new Set([...v.calls,...v.noteWrites].map(x=>x.seq)).size,v.calls.length+v.noteWrites.length)
 assert.ok(v.calls.some(c=>c.cmd==="bootstrap"&&c.ok));assert.ok(v.calls.every(c=>c.ok||c.category==="denied"||c.cmd==="read_session_transcript"))
 assert.deepEqual(p.reads.map(r=>[r.label,r.cmd,r.expectedIdentity,r.view,r.ok,r.entries]),g.reads)
 const actual=v.calls.filter(c=>["read_session_transcript","read_scoped_session_transcript"].includes(c.cmd));assert.deepEqual(actual.map(c=>[c.seq,c.cmd,c.ok]),p.reads.map(r=>[r.seq,r.cmd,r.ok]))
 for(const r of p.reads){
  const name=r.label.includes("B")?"Bravo":"Alpha",target=name==="Bravo"?f.B:f.A,base=name.toLowerCase();assert.equal(r.path,target.path);assert.equal(r.cwd,target.cwd)
  if(r.ok){
   const expected=Array.from({length:16},(_,n)=>[base+"-m"+n.toString().padStart(2,"0"),n===0?name+" original user prompt":name+" active saved message "+n+". "+"Synthetic readable paragraph. ".repeat(12)])
   if(r.view!=="savedBranch"){expected.splice(1,0,[base+"-off",name+" abandoned branch sentinel"]);assert.equal(r.verified,true)}
   assert.deepEqual(r.entryIds,expected.map(e=>e[0]));assert.equal(r.dialogueDigest,sha(JSON.stringify(expected)));assert.equal(r.error,null)
  }else{assert.deepEqual(r.entryIds,[]);assert.equal(r.dialogueDigest,null);assert.deepEqual(r.error,{code:"transcript_read_failed",details:"Не удалось подтвердить выбранную сессию"})}
 }
 assert.deepEqual(v.noteWrites.map(w=>w.generation),g.writes);assert.deepEqual(v.noteWrites.map(w=>w.count),g.writes.map(n=>n===2?2:1));for(const w of v.noteWrites)digest(w.digest)
 assert.equal(p.steps[0].tag,"startup");assert.equal(p.steps[0].reads,0);assert.equal(p.steps[0].writes,0);assert.equal(p.steps.at(-1).tag,"final-before-close");assert.equal(p.steps.at(-1).reads,g.reads.length);assert.equal(p.steps.at(-1).writes,g.writes.length)
 assert.ok(p.steps.every((s,j)=>Number.isInteger(s.reads)&&Number.isInteger(s.writes)&&(!j||s.reads>=p.steps[j-1].reads&&s.writes>=p.steps[j-1].writes)));assert.ok(v.trustedGestures["keydown:Enter"]>=1&&v.trustedGestures["keydown:Tab"]>=1)
 for(const m of p.geometry){assert.equal(m.dpr,1);assert.equal(m.font,p.font+"px");assert.ok(Math.abs(m.width-p.width)<=60&&Math.abs(m.height-p.height)<=95);assert.ok(m.info.every(x=>x.w>0&&x.h>0&&x.x>=-1&&x.y>=-1&&x.x+x.w<=m.width+1&&x.y+x.h<=m.height+1&&x.scrollWidth<=x.clientWidth+2))}
 const pointer=i===0?["missing-disabled-press",6,2]:i===1?["hidden-disabled-press",0,0]:null
 assert.equal(p.disabledAttempts.length,pointer?1:0)
 if(pointer){const a=p.disabledAttempts[0];assert.deepEqual([a.tag,a.reads,a.writes],pointer);assert.equal(a.disabled,true);assert.equal(a.noDialog,true);assert.equal(a.ownedClient,true);assert.equal(a.transport,win?"webview2-cdp":"x11-root-client");assert.equal(a.rootMatch,win?null:true);if(!win){assert.ok(Number.isInteger(a.samples)&&a.samples>=1&&a.samples<=12);const r=a.readback;assert.deepEqual(r.failed,[]);assert.ok(r.elapsedMs>=0&&r.elapsedMs<=500);assert.equal(r.observed.window,r.expected.window);assert.equal(r.observed.focus,r.expected.window);assert.equal(r.observed.owner,r.expected.pid);assert.equal(r.observed.screen,0);assert.ok(Math.abs(r.observed.rootX-r.observed.originX-r.expected.x)<=1&&Math.abs(r.observed.rootY-r.observed.originY-r.expected.y)<=1)}assert.ok(p.steps.some(s=>s.tag===a.tag&&s.reads===a.reads&&s.writes===a.writes))}
 if(i===1){const m=p.geometry.find(x=>x.kind==="narrow-editor"),d=p.geometry.find(x=>x.kind==="narrow-done");assert.ok(m&&m.info.filter(x=>x.selector.includes(".next-step-form .")).every(x=>x.hit));assert.ok(d?.info.length===2&&d.info.every(x=>x.hit));const scroll=m.info.find(x=>x.selector===".transcript-scroll");assert.ok(scroll.clientHeight>=64&&scroll.scrollHeight>scroll.clientHeight);const {start,end}=p.readerScroll;assert.ok(start.top<=1&&end.top>start.top+1&&end.height>=64&&end.total-end.height-end.top<=2)}
}
const [en,ru,zh]=report.passes;assert.equal(en.finalRaw,en.ledger.noteWrites.at(-1).digest);assert.equal(ru.finalRaw,en.finalRaw);assert.equal(zh.finalRaw,zh.ledger.noteWrites[0].digest);assert.notEqual(zh.finalRaw,en.finalRaw)
for(const name of ["select-without-read","length-refusal","draft-preservation","other-disclosure","next-disclosure","missing-redaction","missing-restoration"])assert.ok(en.steps.some(s=>s.tag===name));assert.ok(ru.steps.some(s=>s.tag==="hidden-redaction"));assert.ok(zh.steps.some(s=>s.tag==="done-cancel"))
if(win){assert.ok(report.knownFolders?.compiler?.outcome==="exited"&&report.knownFolders?.resolver?.outcome==="exited");const f=report.knownFolders.folders;for(const n of ["roaming","local"]){assert.equal(f[n].verified.pathClass,"fixture-expected");assert.deepEqual(f[n].verified,f[n].dontVerify)}}else assert.equal(report.knownFolders,undefined)
const names=["en-reader.png","en-notes.png","ru-hidden.png","ru-narrow-done.png","ru-narrow-editor.png","zh-after-done.png"];assert.deepEqual(report.screenshots.map(s=>s.name),names)
for(const s of report.screenshots){const bytes=await readFile(join(dir,s.name));assert.equal(s.sha256,sha(bytes));assert.equal(s.bytes,bytes.length);assert.ok(bytes.length>1024&&bytes.length<8*1024*1024);assert.equal(bytes.subarray(0,8).toString("hex"),"89504e470d0a1a0a");assert.equal(bytes.readUInt32BE(16),s.width);assert.equal(bytes.readUInt32BE(20),s.height)}
assert.deepEqual((await readdir(dir)).sort(),[...names,"next-steps-native.json"].sort())
console.log("Native next steps receipt and actual PNG identities verified. Independent visual inspection remains required.")
