// Independent receipt readback. No raw session text/path or profile files are uploaded.
import assert from "node:assert/strict"
import {readFile,readdir} from "node:fs/promises"
import {createHash} from "node:crypto"
import {join} from "node:path"
import {validateX11PressProof} from "./next-steps-x11-proof.mjs"
import {validateWindowsActorClose} from "./next-steps-win-close.mjs"
const H="b903849d0c99eeabd03a00f76bc990d5b4c97e3c",T="3c627486fae8e0b839fb44ec97ddd68e30d233b7",e=process.env,win=e.RUNNER_OS==="Windows",dir=join(e.RUNNER_TEMP,"native-evidence")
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
 {lang:"zh",theme:"dark",font:32,width:1400,height:850,hidden:false,reads:[["restricted-B-restored","read_session_transcript",true,"restricted",true,17]],writes:[3]}
]
assert.equal(report.passes.length,groups.length)
const allowed=new Set(["bootstrap","read_project_launch_declaration","read_project_git_checkout","sample_resource_health","desktop_update_status","read_session_transcript","read_scoped_session_transcript","plugin:app|version","plugin:event|listen","plugin:event|unlisten","plugin:window|is_focused"]),denied=new Set(["save_workspace_selection","desktop_update_check","check_omp_update","plugin:window|set_progress_bar"])
for(let i=0;i<groups.length;i++){
 const p=report.passes[i],g=groups[i],v=p.ledger;for(const k of ["lang","theme","font","width","height","hidden"])assert.equal(p[k],g[k]);digest(p.settingsHash);digest(p.finalRaw);assert.deepEqual(p.fixtureFinal,f.hashes)
 assert.equal(p.engine,win?"WebView2":"WebKitGTK");assert.match(p.engineVersion,/^\d[0-9A-Za-z.+:~_-]{0,70}$/);assert.ok(Number.isInteger(p.desktopPid)&&p.desktopPid>0)
 assert.deepEqual(p.catalogue.sessions,[f.A.path,f.B.path]);assert.deepEqual(p.catalogue.visibleProjects,g.hidden?[f.A.cwd]:[f.A.cwd,f.B.cwd])
 assert.ok(p.closed.preTransportActorZero&&p.closed.actors>=2&&p.closed.engineActors>=1&&p.closed.desktopExit===(win?"exit-0":"observed-exited"));assert.equal(p.closed.otherDriverGroupMembers,win?null:0);assert.equal(p.closed.driverOnlyDisposed,win?null:true)
 if(win){assert.ok(validateWindowsActorClose(p.closeProof,p.desktopPid));assert.equal(p.closed.actors,p.closeProof.roster.actors.length);assert.equal(p.closed.engineActors,p.closeProof.roster.actors.filter(x=>x.category==="engine").length)}else assert.equal(p.closeProof,undefined)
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
 if(pointer){const a=p.disabledAttempts[0];assert.deepEqual([a.tag,a.reads,a.writes],pointer);assert.equal(a.disabled,true);assert.equal(a.noDialog,true);assert.equal(a.ownedClient,true);assert.equal(a.transport,win?"webview2-cdp":"x11-owned-xtest");assert.equal(a.rootMatch,win?null:true);if(!win){const d=a.domPoint,r=a.readback;assert.ok(validateX11PressProof(r));const e=r.prepress.expected;assert.ok(d&&d.dpr===1&&d.hit===true&&[d.x,d.y].every(Number.isFinite)&&Number.isInteger(d.width)&&Number.isInteger(d.height));assert.equal(e.pid,p.desktopPid);assert.deepEqual([e.x,e.y,e.width,e.height],[Math.round(d.x),Math.round(d.y),d.width,d.height])}assert.ok(p.steps.some(s=>s.tag===a.tag&&s.reads===a.reads&&s.writes===a.writes))}
 if(i===1||i===2){
  const kind=i===1?"narrow-editor":"wide-editor-32",m=p.geometry.find(x=>x.kind===kind);assert.ok(m)
  const info=s=>m.info.find(x=>x.selector===s)
  for(const s of [".next-step-form textarea",".next-step-form .primary",".next-step-form .secondary",".next-step-label",".next-step-form-messages > small:first-child",".transcript-search-field input"])assert.equal(info(s)?.hit,true)
  const scroll=info(".transcript-scroll"),toolbar=info(".transcript-toolbar"),root=info(".session-next-step-editor.is-open");assert.ok(scroll.clientHeight>=64&&scroll.scrollHeight>scroll.clientHeight&&toolbar.clientHeight>=50)
  for(const s of [".next-step-label",".next-step-form-messages > small:first-child"]){const x=info(s);assert.ok(x.y>=root.y-1&&x.y+x.h<=root.y+root.h+1)}
  const words=i===1?{label:"Что нужно сделать дальше?",help:"До 240 символов. Хранится только в этом профиле Desktop, не отправляется в OMP. Не сохраняйте секреты.",error:"Проверьте текст: не более 240 символов, без управляющих символов."}:{label:"接下来要做什么？",help:"最多 240 个字符。仅保存在当前 Desktop 配置中，不会发送给 OMP。请勿保存敏感信息。",error:"请检查文本：最多 240 个字符，不含控制字符。"}
  const proof=p.editorChecks
  for(const [field,n,bad] of [["before",i===1?240:[..."Bravo 下一步 Проверить output"].length,false],["valid",240,false],["invalid",241,true],["restored",240,false]])assert.deepEqual(proof[field],{label:words.label,help:words.help+" · "+n+"/240",error:bad?words.error:null,linked:true,expanded:true,described:true,invalid:bad,disabled:bad,value:true})
  assert.equal(proof.invalidVisible,true);assert.deepEqual(proof.tabOrder,["textarea","save","cancel","search"]);assert.deepEqual(proof.search,{matched:"1 / 1",cleared:"0 / 0",hit:true})
  const t=proof.toolbarScroll;assert.ok(t.start.height>=50&&t.end.height>=50&&t.tailHit);assert.equal(t.overflow,t.start.total>t.start.height+1);assert.ok(t.overflow?["keyboard-focus","owned-wheel"].includes(t.method)&&t.end.top>t.start.top+1:t.method==="fits"&&t.end.total<=t.end.height+1)
  const readerScroll=r=>{const {start,end}=r;assert.ok(start.top<=1&&end.top>start.top+1&&end.height>=64&&end.total-end.height-end.top<=2)}
  readerScroll(proof.openReaderScroll);assert.ok(p.steps.some(s=>s.tag===(i===1?"narrow-open-editor-search-scroll":"wide32-open-editor-search-scroll")&&s.reads===1&&s.writes===0))
  if(i===1){
   const d=p.geometry.find(x=>x.kind==="narrow-done");assert.ok(d?.info.length===2&&d.info.every(x=>x.hit));readerScroll(p.readerScroll)
   const k=p.postCancelFocus;assert.equal(k.readerReached,true);assert.deepEqual(k.preview,{tabIndex:0,role:"group",label:"Что нужно сделать дальше?",textMatches:true})
   assert.ok(k.trace.length>=6&&k.trace.length<=105&&k.trace.every(x=>x.hasFocus===true&&x.inPanel===true))
   assert.deepEqual(k.trace.slice(0,5).map(x=>[x.tag,x.key,x.zone,x.target]),[["cancel-trigger",null,"trigger",true],["preview-forward","Tab","preview",true],["preview-reverse","Shift+Tab","trigger",true],["preview-again","Tab","preview",true],["onward-summary","Tab","summary",true]])
   for(const x of [k.trace[1],k.trace[3]]){assert.equal(x.tabIndex,0);assert.equal(x.explicit,true);assert.equal(x.control,true);assert.equal(x.role,"group")}
   assert.ok(k.trace.every(x=>Number.isSafeInteger(x.token)&&x.token>0));assert.equal(k.trace[0].token,k.trace[2].token);assert.equal(k.trace[1].token,k.trace[3].token)
   const visited=new Set(k.trace.slice(0,5).map(x=>x.token));for(const x of k.trace.slice(5)){assert.equal(x.tag,"reader-traversal");assert.equal(x.key,"Tab");assert.notEqual(x.zone,"header");assert.ok(!visited.has(x.token));visited.add(x.token)}
   assert.equal(k.trace.at(-1).zone,"reader");assert.equal(k.trace.at(-1).target,true)
   const v=k.previewScroll;assert.equal(v.overflow,v.start.total>v.start.height+1)
   if(v.overflow){assert.ok(Number.isInteger(v.downKeys)&&v.downKeys>=1&&v.downKeys<=3&&v.end.top>v.start.top+1);assert.ok(Number.isInteger(v.upKeys)&&v.upKeys>=0&&v.upKeys<=v.downKeys&&v.restored.top<=v.end.top)}
   else{assert.equal(v.downKeys,0);assert.equal(v.upKeys,0);assert.deepEqual(v.start,v.end);assert.deepEqual(v.restored,v.start)}
   assert.ok(p.steps.some(s=>s.tag==="post-cancel-preview-keyboard"&&s.reads===1&&s.writes===0))
  }
 }
}
const [en,ru,zh]=report.passes;assert.equal(en.finalRaw,en.ledger.noteWrites.at(-1).digest);assert.equal(ru.finalRaw,en.finalRaw);assert.equal(zh.finalRaw,zh.ledger.noteWrites[0].digest);assert.notEqual(zh.finalRaw,en.finalRaw)
for(const name of ["select-without-read","length-refusal","draft-preservation","other-disclosure","next-disclosure","missing-redaction","missing-restoration"])assert.ok(en.steps.some(s=>s.tag===name));assert.ok(ru.steps.some(s=>s.tag==="hidden-redaction"));assert.ok(zh.steps.some(s=>s.tag==="done-cancel"))
if(win){assert.ok(report.knownFolders?.compiler?.outcome==="exited"&&report.knownFolders?.resolver?.outcome==="exited");const f=report.knownFolders.folders;for(const n of ["roaming","local"]){assert.equal(f[n].verified.pathClass,"fixture-expected");assert.deepEqual(f[n].verified,f[n].dontVerify)}}else assert.equal(report.knownFolders,undefined)
const names=["en-reader.png","en-notes.png","ru-hidden.png","ru-narrow-done.png","ru-narrow-editor.png","zh-wide-editor.png","zh-after-done.png"];assert.deepEqual(report.screenshots.map(s=>s.name),names)
for(const s of report.screenshots){const bytes=await readFile(join(dir,s.name));assert.equal(s.sha256,sha(bytes));assert.equal(s.bytes,bytes.length);assert.ok(bytes.length>1024&&bytes.length<8*1024*1024);assert.equal(bytes.subarray(0,8).toString("hex"),"89504e470d0a1a0a");assert.equal(bytes.readUInt32BE(16),s.width);assert.equal(bytes.readUInt32BE(20),s.height)}
assert.deepEqual((await readdir(dir)).sort(),[...names,"next-steps-native.json"].sort())
console.log("Native next steps receipt and actual PNG identities verified. Independent visual inspection remains required.")
