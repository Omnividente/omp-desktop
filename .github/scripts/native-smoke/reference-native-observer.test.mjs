import {test} from "node:test"
import assert from "node:assert/strict"
import {installReferenceObserver} from "./reference-native-observer.mjs"
test("observer forwards one untouched real response and storage write, detects fallback",async()=>{
 const saved={window:globalThis.window,document:globalThis.document,Storage:globalThis.Storage,warn:console.warn}
 class FakeStorage{constructor(){this.rows=new Map();this.writes=0}setItem(k,v){this.writes++;this.rows.set(k,v)}removeItem(k){this.rows.delete(k)}clear(){this.rows.clear()}}
 const raw=new FakeStorage(),payload={session:{filePath:"/A",cwd:"/P",id:"s"},sourceIdentityVerified:true,truncated:false,malformedRecords:0,incompleteLastRecord:false,entries:[{id:"m",bookmarkable:true,dialogueText:"exact fixture"}]},response=new Response(JSON.stringify(payload),{status:200,headers:{"Tauri-Response":"ok"}})
 let fetches=0
 globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>"http://ipc.localhost/"+s,invoke:()=>{}},fetch:async()=>{fetches++;return response},localStorage:raw,location:{href:"http://tauri.localhost/"}}
 globalThis.Storage=FakeStorage;globalThis.document={addEventListener:()=>{}};console.warn=()=>{}
 try{
  assert.equal(installReferenceObserver(),true)
  const args={path:"/A",expectedIdentity:{id:"s",cwd:"/P",createdAt:"date"}}
  assert.equal(await window.fetch("http://ipc.localhost/read_session_transcript",{method:"POST",body:JSON.stringify(args)}),response)
  await new Promise(resolve=>setTimeout(resolve,20))
  const v=window.__referenceNativeProof.read();assert.equal(v.pending,0);assert.equal(v.bad,0);assert.equal(v.installed,true);assert.equal(v.calls.length,1);assert.equal(v.calls[0].ok,true);assert.deepEqual(v.calls[0].args,args);assert.deepEqual(v.calls[0].result.entries,[{id:"m",bookmarkable:true,dialogue:"exact fixture"}]);assert.equal(fetches,1)
  raw.setItem("omp-desktop:transcript-reference-marks-v1","[]");assert.equal(raw.writes,1);assert.equal(raw.rows.get("omp-desktop:transcript-reference-marks-v1"),"[]")
  assert.equal(window.__referenceNativeProof.read().writes.length,1)
  console.warn("IPC custom protocol failed, Tauri will now use the postMessage interface instead");assert.equal(window.__referenceNativeProof.read().fallback,1)
 }finally{
  globalThis.window=saved.window;globalThis.document=saved.document;globalThis.Storage=saved.Storage;console.warn=saved.warn
 }
})
