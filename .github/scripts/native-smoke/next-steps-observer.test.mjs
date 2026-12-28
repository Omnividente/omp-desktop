// Unit preflight only: verifies observer forwards the same response and counts attempts.
// This does not substitute for an actual native IPC or WebView run.
import assert from "node:assert/strict"
import {test} from "node:test"
import {createRequire} from "node:module"
import {confirmButton,exactX11Readback,x11PointerObservation} from "./next-steps-host.mjs"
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

test("strict X11 readback allows only a settled owned exact point before the deadline",async()=>{
 const client='Absolute upper-left X: 140\nAbsolute upper-left Y: 100\nWidth: 1400\nHeight: 850\n'
 const observed=(rootX=1383,rootY=622,window=42,focus='42',owner='12407',screen=0)=>x11PointerObservation(client,`X=${rootX}\nY=${rootY}\nSCREEN=${screen}\nWINDOW=${window}`,1242.5,522,42,12407,focus,owner)
 assert.deepEqual(observed().failed,[]);assert.ok(observed(1380).failed.includes('delta-x'));assert.ok(observed(1383,620).failed.includes('delta-y'));assert.ok(observed(1383,622,43).failed.includes('window'));assert.ok(observed(1383,622,42,'43').failed.includes('focus'));assert.ok(observed(1383,622,42,'42','12408').failed.includes('owner'));assert.ok(observed(1383,622,42,'42','12407',1).failed.includes('screen'))
 let time=0,trial=0,press=0
 const clock=()=>time,pause=ms=>{time+=ms}
 const proof=await exactX11Readback(()=>++trial===1?observed(1300):observed(),clock,pause);press++
 assert.equal(proof.samples,2);assert.equal(proof.rootMatch,true);assert.equal(proof.readback.elapsedMs,25);assert.equal(press,1)
 for(const wrong of [observed(1383,622,43),observed(1383,622,42,'43'),observed(1383,622,42,'42','12408')]){
  time=0;await assert.rejects(async()=>{await exactX11Readback(()=>wrong,clock,pause);press++},e=>e.pointerDiagnostic?.observations.every(s=>s.elapsedMs<=500&&s.failed.length>0));assert.equal(press,1)
 }
 time=0;await assert.rejects(async()=>{await exactX11Readback(()=>{time=501;return observed()},clock,pause);press++},e=>e.pointerDiagnostic?.deadlineMs===500&&e.pointerDiagnostic.observations[0].failed.includes("deadline"));assert.equal(press,1)
})
