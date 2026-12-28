// Unit preflight only: verifies observer forwards the same response and counts attempts.
// This does not substitute for an actual native IPC or WebView run.
import assert from "node:assert/strict"
import {test} from "node:test"
import {createRequire} from "node:module"
import {confirmButton} from "./next-steps-host.mjs"
import {parseX11Location,validateX11PressProof} from "./next-steps-x11-proof.mjs"
import {mkdtemp,mkdir,writeFile,rm,unlink,link} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {apps,verifyPermissionFiles} from "./next-steps-acl-files.mjs"
import {installNextStepsObserver} from "./next-steps-observer.ts"

test("preboot ledger forwards exact real-response object, records read errors and denies no allowed route",async()=>{
 class PatchStorage { constructor(){this.values=new Map()} getItem(k){return this.values.get(k)??null} setItem(k,v){this.values.set(k,v)} removeItem(k){this.values.delete(k)} clear(){this.values.clear()} }
 const originalWarn=console.warn;globalThis.Storage=PatchStorage;globalThis.document={addEventListener(){}}
 const path="/fixture/history.jsonl",identity={filePath:path,id:"same",cwd:"/fixture",createdAt:"2026-01-01",projectKey:"p",title:"Shared title",source:"omp",hasMessages:true}
 const body={session:identity,sourceIdentityVerified:true,truncated:false,malformedRecords:0,incompleteLastRecord:false,entries:[{id:"m",dialogueText:"actual fixture user message"}]}
 const ok=v=>new Response(JSON.stringify(v),{headers:{"Tauri-Response":"ok","content-type":"application/json"}}),err=()=>new Response('"denied"',{headers:{"Tauri-Response":"error","content-type":"application/json"}})
 const boot=ok({runtime:{ompAvailable:false,sessionRoot:"/fixture"},sessions:[identity],workspaces:[{path:"/fixture",key:"p"}]}),read=ok(body),rejected=new Response(JSON.stringify({code:"transcript_read_failed",details:"Не удалось подтвердить выбранную сессию"}),{headers:{"Tauri-Response":"error","content-type":"application/json"}}),denied=err()
 const replies=[boot,read,rejected,denied],forward=[]
 globalThis.window={location:{href:"tauri://localhost/"},__TAURI_INTERNALS__:{convertFileSrc:s=>"http://ipc.localhost/"+s,invoke(){}},fetch(...args){forward.push(args);return Promise.resolve(replies.shift())},localStorage:new PatchStorage()}
 globalThis.localStorage=window.localStorage
 try{
  assert.equal(installNextStepsObserver(),true)
  const args={path,expectedIdentity:{id:identity.id,cwd:identity.cwd,createdAt:identity.createdAt}}
  const call=(cmd,body={})=>window.fetch("http://ipc.localhost/"+cmd,{method:"POST",body:JSON.stringify(body)})
  assert.equal(await call("bootstrap"),boot);assert.equal(await call("read_session_transcript",args),read)
  assert.equal(await call("read_session_transcript",args),rejected);assert.equal(await call("desktop_update_check"),denied)
  assert.deepEqual(await read.json(),body);assert.deepEqual(await rejected.json(),{code:"transcript_read_failed",details:"Не удалось подтвердить выбранную сессию"});assert.equal(forward.length,4)
  localStorage.removeItem("omp-desktop:client-update-snoozed-until")
  localStorage.setItem("omp-desktop:session-next-steps-v1","synthetic note bytes")
  const ledger=window.__nextStepsNativeProof.read()
  assert.equal(ledger.bad,0);assert.equal(ledger.pending,0);assert.equal(ledger.noopRemovals,1);assert.equal(ledger.otherWrites,0)
  assert.deepEqual(ledger.calls.map(c=>[c.cmd,c.ok,c.category]),[["bootstrap",true,"allowed"],["read_session_transcript",true,"allowed"],["read_session_transcript",false,"allowed"],["desktop_update_check",false,"denied"]]);assert.deepEqual(ledger.calls[1].args,args);assert.deepEqual(ledger.calls[1].result.session,identity)
  assert.deepEqual(ledger.calls[1].result.entryIds,["m"]);assert.deepEqual(ledger.calls[1].result.dialogue,["actual fixture user message"]);assert.deepEqual(ledger.calls[2].error,{code:"transcript_read_failed",details:"Не удалось подтвердить выбранную сессию"});assert.equal(ledger.calls[2].result,undefined)
  assert.equal(ledger.writes.length,1);assert.equal(ledger.raw,"synthetic note bytes")
  const asset=new Response("synthetic module");replies.push(asset);assert.equal(await window.fetch("tauri://localhost/assets/App-test.js"),asset);assert.equal(window.__nextStepsNativeProof.read().assetFetches,1)
  const forbidden=err();replies.push(forbidden);assert.equal(await call("start_terminal"),forbidden);assert.equal(window.__nextStepsNativeProof.read().bad,1)
 }finally{console.warn=originalWarn;delete globalThis.window;delete globalThis.localStorage;delete globalThis.document;delete globalThis.Storage}
})

// Pure proof guard regression, no generated native ACL is simulated as runtime
// evidence. Fixture is the exact tauri-utils 2.11.1 generator template.
test("permission-file admission accepts only the seven exact generated TOMLs",async t=>{
 const commands=["bootstrap","desktop_update_status","read_project_git_checkout","read_project_launch_declaration","read_scoped_session_transcript","read_session_transcript","sample_resource_health"]
 assert.deepEqual([...apps].sort(),commands)
 const dir="src-tauri/permissions/autogenerated",observer="src/nextStepsNativeObserver.ts",paths=[observer,...commands.map(c=>dir+"/"+c+".toml")]
 const fixture=c=>["# Automatically generated - DO NOT EDIT!","","[[permission]]",`identifier = "allow-${c.replaceAll("_","-")}"`,`description = "Enables the ${c} command without any pre-configured scope."`,`commands.allow = ["${c}"]`,"","[[permission]]",`identifier = "deny-${c.replaceAll("_","-")}"`,`description = "Denies the ${c} command without any pre-configured scope."`,`commands.deny = ["${c}"]`,""].join("\n")
 async function scenario(name,action,built=true){await t.test(name,async()=>{
  const root=await mkdtemp(join(tmpdir(),"next-step-acl-unit-"))
  try{
   if(built){await mkdir(join(root,dir),{recursive:true});for(const c of commands)await writeFile(join(root,dir,c+".toml"),fixture(c),{flag:"wx"})}
   await action(root)
  }finally{await rm(root,{recursive:true,force:true})}
 })}
 await scenario("exact prebuild observer only",r=>verifyPermissionFiles(r,[observer],false),false)
 await scenario("unexpected generated directory before build",async r=>assert.rejects(verifyPermissionFiles(r,[observer],false)))
 await scenario("exact postbuild names and bytes",r=>verifyPermissionFiles(r,[...paths].reverse(),true))
 await scenario("missing listed permission",r=>assert.rejects(verifyPermissionFiles(r,paths.slice(0,-1),true)))
 await scenario("extra untracked permission or unrelated file",async r=>{await assert.rejects(verifyPermissionFiles(r,[...paths,dir+"/extra.toml"],true));await assert.rejects(verifyPermissionFiles(r,[...paths,"src/other.ts"],true))})
 await scenario("missing file on disk despite expected list",async r=>{await unlink(join(r,dir,"bootstrap.toml"));await assert.rejects(verifyPermissionFiles(r,paths,true))})
 await scenario("extra disk file not in listed paths",async r=>{await writeFile(join(r,dir,"extra.toml"),fixture("bootstrap"));await assert.rejects(verifyPermissionFiles(r,paths,true))})
 await scenario("wrong allow or deny even with exact file names",async r=>{const p=join(r,dir,"bootstrap.toml"),f=fixture("bootstrap");for(const wrong of [f.replace('commands.allow = ["bootstrap"]','commands.allow = ["bootstraz"]'),f.replace('commands.deny = ["bootstrap"]','commands.deny = ["bootstraz"]'),f.replace('commands.allow = ["bootstrap"]','commands.allow = ["start_terminal"]'),f+'\n[[permission]]\nidentifier = "allow-start-terminal"\ncommands.allow = ["start_terminal"]\n']){await writeFile(p,wrong);await assert.rejects(verifyPermissionFiles(r,paths,true))}})
 await scenario("exact bytes but hard-linked generated file",async r=>{await link(join(r,dir,"bootstrap.toml"),join(r,"outside.toml"));await assert.rejects(verifyPermissionFiles(r,paths,true))})
})

test("confirmation selector selects the actual span + two buttons shape",()=>{
 const {JSDOM}=createRequire(join(process.cwd(),"package.json"))("jsdom")
 const d=new JSDOM('<div class="row"><div class="next-step-confirm"><span>Удалить только запись?</span><button>Удалить запись</button><button>Отмена</button></div></div>').window.document
 assert.equal(d.querySelector('.row .next-step-confirm button:first-child'),null)
 for(const [n,label] of [[1,"Удалить запись"],[2,"Отмена"]]){const selector=confirmButton('.row',n);assert.equal(d.querySelectorAll(selector).length,1);assert.equal(d.querySelector(selector).textContent,label)}
})

// W4 coordinates/IDs, hypothetical ancestry ONLY. This is not an actual X11 result.
function x11Fixture(){
 const root=1293,frame=2097525,window=4194307,leaf=4194309
 const expected={window,pid:12375,x:1243,y:522,width:1400,height:850,xdotoolWindow:frame,rootX:1274,rootY:572,screen:0,xdotoolFocus:window,xdotoolRawFocus:window,xdotoolOwner:12375}
 const row=(w,parent,child,x,y)=>({window:w,root,child,sameScreen:true,rootX:1274,rootY:572,x,y,mask:0,parent,treeRoot:root,childListed:true})
 const chain=[row(root,0,frame,1274,572),row(frame,root,window,1250,545),row(window,frame,leaf,1243,522),row(leaf,window,0,1230,511)]
 const ptr=({parent,treeRoot,childListed,...v})=>v
 const client=ptr(chain[2]),prepress={expected,root,screen:0,screens:1,chain,client,
   geometry:{root,width:1400,height:850,border:0,depth:24},origin:{sameScreen:true,x:31,y:50,child:frame},
   point:{sameScreen:true,x:1274,y:572,child:frame},reverse:{sameScreen:true,x:1243,y:522,child:leaf},
   owner:{value:12375,type:6,format:32,items:1,remaining:0},focus:window,focusChild:null,buttonMap:{count:10,first:1},xtest:{major:2,minor:2}}
 const postGrab={client:{...client},root:ptr(chain[0]),focus:window,owner:{...prepress.owner}}
 return {schema:3,ok:true,events:{down:1,up:1,synced:true},ungrabbed:true,closed:true,prepress,prepressMs:12,
   postGrab,grabMs:15,settle:{deadlineMs:500,samples:[{elapsedMs:1,...structuredClone(postGrab)}],elapsedMs:4,finalGrabMs:2,finalUngrabbed:true},
   final:structuredClone(prepress),xErrors:[]}
}
test("actual W4 xdotool observation parses; it is not itself proof of a hit path",()=>{
 const raw="X=1274\nY=572\nSCREEN=0\nWINDOW=2097525\n"
 assert.deepEqual(parseX11Location(raw),{xdotoolWindow:2097525,rootX:1274,rootY:572,screen:0})
 for(const bad of [raw+"WINDOW=4194307\n",raw.replace("SCREEN=0","SCREEN=1"),raw.replace("WINDOW=2097525","WINDOW=0"),raw.replace("Y=572","W=572"),raw.replace("X=1274","X=1.2")])
  assert.throws(()=>parseX11Location(bad),/x11-proof/)
 assert.throws(()=>validateX11PressProof(parseX11Location(raw)),/x11-proof/)
})
test("independent receipt accepts a complete exact hit chain, direct client and one guarded pair",()=>{
 const r=x11Fixture()
 assert.equal(validateX11PressProof(r,r.prepress.expected),true)
 assert.throws(()=>validateX11PressProof(r,{...r.prepress.expected,pid:12376}),/x11-proof/)
})
test("receipt refuses foreign/sibling/overlay, malformed path/coordinates/owner and incomplete input",()=>{
 const cases=[
  ["unknown observed XID",r=>r.prepress.expected.xdotoolWindow=999],
  ["foreign overlay sibling",r=>{const p=r.prepress;p.chain=p.chain.slice(0,2);p.chain[1].child=999;p.chain.push({...p.client,window:999,parent:2097525,treeRoot:p.root,childListed:true,child:0})}],
  ["stops before client",r=>{r.prepress.chain=r.prepress.chain.slice(0,2);r.prepress.chain.at(-1).child=0}],
  ["duplicate XID",r=>r.prepress.chain[3].window=4194307],
  ["cycle",r=>r.prepress.chain[3].child=1293],
  ["depth",r=>r.prepress.chain=Array(20).fill(r.prepress.chain[0])],
  ["wrong root",r=>r.prepress.chain[1].treeRoot=999],
  ["wrong root query",r=>r.prepress.chain[2].root=999],
  ["wrong parent",r=>r.prepress.chain[2].parent=999],
  ["unlisted child",r=>r.prepress.chain[1].childListed=false],
  ["wrong child",r=>r.prepress.chain[1].child=999],
  ["same-screen false",r=>r.prepress.chain[3].sameScreen=false],
  ["wrong screen",r=>r.prepress.screen=1],
  ["multiple screens",r=>r.prepress.screens=2],
  ["root coords",r=>r.prepress.chain[2].rootX=1273],
  ["local coords",r=>r.prepress.client.x=1242],
  ["translation",r=>r.prepress.origin.x=30],
  ["reverse child",r=>r.prepress.reverse.child=999],
  ["geometry",r=>r.prepress.geometry.width=1399],
  ["focus",r=>r.prepress.focus=2097525],
  ["PID",r=>r.prepress.owner.value=12376],
  ["property type",r=>r.prepress.owner.type=31],
  ["property format",r=>r.prepress.owner.format=8],
  ["property items",r=>r.prepress.owner.items=2],
  ["property remaining",r=>r.prepress.owner.remaining=4],
  ["control held",r=>r.prepress.client.mask=4],
  ["button held",r=>r.prepress.chain[3].mask=256],
  ["wrong mapping",r=>r.prepress.buttonMap.first=2],
  ["unknown XTst",r=>r.prepress.xtest.major=1],
  ["malformed numeric",r=>r.prepress.chain[1].window="2097525"],
  ["malformed boolean",r=>r.prepress.client.mask=false],
  ["extra field",r=>r.prepress.chain[1].fake=true],
  ["deadline",r=>r.grabMs=501],
  ["missing release",r=>r.events.up=0],
  ["double release",r=>r.events.up=2],
  ["unsynced",r=>r.events.synced=false],
  ["not ungrabbed",r=>r.ungrabbed=false],
  ["not closed",r=>r.closed=false],
  ["post-focus change",r=>r.postGrab.focus=999],
  ["post-motion",r=>r.postGrab.root.rootY=571],
  ["post-button held",r=>r.final.client.mask=256],
  ["X error",r=>r.xErrors=[[3,38,0]]],
 ]
 for(const [name,mutate] of cases){
  const r=x11Fixture();mutate(r)
  assert.throws(()=>validateX11PressProof(r),/x11-proof/,name)
 }
})

// Pure hypothetical W6 GTK focus window evidence, NOT measured in W5.
function gtkFocusFixture(raw=4199999){
 const r=x11Fixture(),p=r.prepress,e=p.expected
 p.focus=e.xdotoolRawFocus=r.postGrab.focus=r.settle.samples[0].focus=raw
 p.focusChild={tree:{treeRoot:p.root,parent:e.window},clientTree:{treeRoot:p.root,parent:2097525,childListed:true},
   property:{value:raw,type:33,format:32,items:1,remaining:0},
   geometry:{root:p.root,x:-1,y:-1,width:1,height:1,border:0,depth:0}}
 r.final=structuredClone(p)
 return r
}
test("GTK raw focus is accepted only with exact direct child, typed GTK property and InputOnly geometry",()=>{
 for(const raw of [4194308,4199999]){
  const r=gtkFocusFixture(raw);assert.equal(validateX11PressProof(r,r.prepress.expected),true)
 }
 const observedOnly=gtkFocusFixture(4194308);observedOnly.prepress.focusChild=null
 assert.throws(()=>validateX11PressProof(observedOnly),/x11-proof/)
})
test("GTK focus proof rejects unrelated/overdepth/overlay, malformed property or geometry and raw-focus changes",()=>{
 const cases=[
  ["None",r=>r.prepress.focus=0],["PointerRoot",r=>r.prepress.focus=1],
  ["root",r=>r.prepress.focus=r.prepress.root],["frame",r=>r.prepress.focus=2097525],
  ["resolved focus mismatch",r=>r.prepress.expected.xdotoolFocus=900],
  ["resolved owner mismatch",r=>r.prepress.expected.xdotoolOwner=12376],
  ["raw focus mismatch",r=>r.prepress.expected.xdotoolRawFocus=900],
  ["foreign parent",r=>r.prepress.focusChild.tree.parent=900],
  ["deeper descendant",r=>r.prepress.focusChild.tree.parent=4198000],
  ["wrong root",r=>r.prepress.focusChild.tree.treeRoot=900],
  ["parent root",r=>r.prepress.focusChild.clientTree.treeRoot=900],
  ["parent ancestry",r=>r.prepress.focusChild.clientTree.parent=900],
  ["parent list missing",r=>r.prepress.focusChild.clientTree.childListed=false],
  ["unknown window property",r=>r.prepress.focusChild.property.value=900],
  ["wrong property type",r=>r.prepress.focusChild.property.type=6],
  ["wrong property format",r=>r.prepress.focusChild.property.format=8],
  ["extra property item",r=>r.prepress.focusChild.property.items=2],
  ["property remainder",r=>r.prepress.focusChild.property.remaining=4],
  ["geometry root",r=>r.prepress.focusChild.geometry.root=900],
  ["geometry x",r=>r.prepress.focusChild.geometry.x=0],
  ["geometry y",r=>r.prepress.focusChild.geometry.y=0],
  ["geometry width",r=>r.prepress.focusChild.geometry.width=2],
  ["geometry height",r=>r.prepress.focusChild.geometry.height=2],
  ["geometry border",r=>r.prepress.focusChild.geometry.border=1],
  ["geometry depth",r=>r.prepress.focusChild.geometry.depth=24],
  ["malformed depth",r=>r.prepress.focusChild.geometry.depth=false],
  ["post switched to client",r=>r.final.focus=r.prepress.expected.window],
 ]
 for(const [name,mutate] of cases){
  const r=gtkFocusFixture();mutate(r);assert.throws(()=>validateX11PressProof(r),/x11-proof/,name)
 }
 for(const raw of [0,1,1293,2097525,4194309])assert.throws(()=>validateX11PressProof(gtkFocusFixture(raw)),/x11-proof/)
})

// Pure transition trace; no measured W6 post-ungrab state is substituted.
function drainedFixture(){
 const r=gtkFocusFixture()
 r.postGrab.client.mask=256;r.postGrab.root.mask=256
 const pending=structuredClone(r.postGrab),mixed=structuredClone(r.postGrab)
 mixed.root.mask=0
 const clear=structuredClone(r.postGrab);clear.client.mask=clear.root.mask=0
 r.settle={deadlineMs:500,samples:[{elapsedMs:1,...pending},{elapsedMs:41,...mixed},{elapsedMs:81,...clear}],
   elapsedMs:85,finalGrabMs:2,finalUngrabbed:true}
 return r
}
test("a Button1 pending diagnostic is not success; exact post-ungrab drain and full final mask-zero identity are required",()=>{
 const r=drainedFixture()
 assert.equal(validateX11PressProof(r),true)
 r.settle.samples[1].client.mask=0;r.settle.samples[1].root.mask=256
 assert.equal(validateX11PressProof(r),true)
 r.settle.samples.pop();assert.throws(()=>validateX11PressProof(r),/x11-proof/)
})
test("drain receipt refuses persistent button, changed pointer/owner/focus, deadlines and final identity drift",()=>{
 const cases=[
  ["under-grab modifier",r=>r.postGrab.client.mask=4],
  ["under-grab other button",r=>r.postGrab.root.mask=512],
  ["under-grab owner",r=>r.postGrab.owner.value=999],
  ["under-grab pointer",r=>r.postGrab.root.rootX=1273],
  ["under-grab focus",r=>r.postGrab.focus=999],
  ["outside modifier",r=>r.settle.samples[0].client.mask=16],
  ["outside other button",r=>r.settle.samples[0].root.mask=512],
  ["outside coords",r=>r.settle.samples[1].root.rootY=571],
  ["outside owner",r=>r.settle.samples[1].owner.value=999],
  ["outside focus",r=>r.settle.samples[1].focus=999],
  ["empty samples",r=>r.settle.samples=[]],
  ["too many samples",r=>r.settle.samples=Array(13).fill(r.settle.samples[0])],
  ["negative sample time",r=>r.settle.samples[0].elapsedMs=-1],
  ["sample ordering",r=>r.settle.samples[1].elapsedMs=0],
  ["sample deadline",r=>r.settle.samples[2].elapsedMs=501],
  ["total deadline",r=>r.settle.elapsedMs=501],
  ["wrong deadline",r=>r.settle.deadlineMs=501],
  ["extra sample after clear",r=>{r.settle.samples[0].client.mask=r.settle.samples[0].root.mask=0}],
  ["last root still down",r=>r.settle.samples.at(-1).root.mask=256],
  ["last client still down",r=>r.settle.samples.at(-1).client.mask=256],
  ["read-only regrab timeout",r=>r.settle.finalGrabMs=501],
  ["read-only regrab not released",r=>r.settle.finalUngrabbed=false],
  ["chronology",r=>r.settle.elapsedMs=81],
  ["missing final exact capture",r=>delete r.final],
  ["final mask",r=>r.final.client.mask=256],
  ["final owner",r=>r.final.owner.value=999],
  ["final geometry",r=>r.final.geometry.width=1399],
  ["final tree",r=>r.final.chain[1].parent=999],
  ["final focus",r=>r.final.focus=999],
  ["final property",r=>r.final.focusChild.property.value=999],
 ]
 for(const [name,mutate] of cases){
  const r=drainedFixture();mutate(r);assert.throws(()=>validateX11PressProof(r),/x11-proof/,name)
 }
})
