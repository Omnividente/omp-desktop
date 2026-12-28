// Unit preflight only: verifies observer forwards the same response and counts attempts.
// This does not substitute for an actual native IPC or WebView run.
import assert from "node:assert/strict"
import {test} from "node:test"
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
