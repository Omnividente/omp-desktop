import assert from "node:assert/strict"
import {test} from "node:test"
import {join} from "node:path"
import {tmpdir} from "node:os"
import {mkdtemp,readFile,readdir,unlink,rmdir} from "node:fs/promises"
import {publishMarker,assertFocusPreserved} from "./marker.mjs"

test("marker is absent while exclusive temporary write and close are held",async()=>{
 const target="/fixture/stop.json",files=new Map(),opened=Promise.withResolvers(),writeGate=Promise.withResolvers(),written=Promise.withResolvers(),closeGate=Promise.withResolvers(),closing=Promise.withResolvers()
 let closed=false
 const fs={
  async open(path,flag,mode){assert.equal(flag,"wx");assert.equal(mode,0o600);assert(!files.has(path));files.set(path,"");opened.resolve(path);return {
   async writeFile(text){await writeGate.promise;files.set(path,text);written.resolve()},
   async close(){closing.resolve();await closeGate.promise;closed=true}
  }},
  async link(src,dst){assert(closed);assert(!files.has(dst));files.set(dst,files.get(src))},
  async unlink(path){assert(files.delete(path))}
 }
 const payload=JSON.stringify({pid:42,id:"synthetic",action:"stop"}),job=publishMarker(target,payload,fs)
 const tmp=await opened.promise;assert.equal(files.get(tmp),"");assert(!files.has(target))
 writeGate.resolve();await written.promise;await closing.promise
 assert.equal(files.get(tmp),payload);assert(!files.has(target))
 closeGate.resolve();await job
 assert.deepEqual([...files],[[target,payload]])
})

test("duplicate marker link is rejected and existing file is unchanged",async()=>{
 const path="/fixture/stop.json",files=new Map([[path,"original"]])
 const fs={
  async open(tmp,flag){assert.equal(flag,"wx");assert(!files.has(tmp));files.set(tmp,"");return {async writeFile(text){files.set(tmp,text)},async close(){}}},
  async link(src,dst){assert.equal(files.get(src),"different");if(files.has(dst))throw Object.assign(Error("exists"),{code:"EEXIST"});files.set(dst,files.get(src))},
  async unlink(tmp){assert(files.delete(tmp))}
 }
 await assert.rejects(publishMarker(path,"different",fs),{code:"EEXIST"})
 assert.deepEqual([...files],[[path,"original"]])
})

test("real same-directory link exposes completed bytes and cannot replace a marker",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"gui-marker-canary-")),path=join(dir,"stop.json")
 try{
  const payload='{"pid":42,"id":"synthetic","action":"stop"}'
  await publishMarker(path,payload)
  assert.equal(await readFile(path,"utf8"),payload)
  await assert.rejects(publishMarker(path,"different"),{code:"EEXIST"})
  assert.equal(await readFile(path,"utf8"),payload)
  assert.deepEqual(await readdir(dir),["stop.json"])
 }finally{await unlink(path).catch(e=>{if(e.code!=="ENOENT")throw e});await rmdir(dir)}
})

test("focus gesture cannot change input count, identity, live state, draft or journals",()=>{
 const before={pid:42,id:"synthetic",path:"fixture.jsonl",model:"local/a",configured:"high",effective:"high",inputCount:2,messageCount:0,messages:"digest",editor:"empty",models:[{model:"local/a"}],effort:[{level:"high"}]}
 assert.doesNotThrow(()=>assertFocusPreserved(before,structuredClone(before)))
 for(const changed of [{inputCount:3},{pid:43},{id:"other"},{path:"other.jsonl"},{model:"local/b"},{configured:"low"},{effective:"low"},{editor:"other"},{messageCount:1},{messages:"other"},{models:[]},{effort:[]}]){
  assert.throws(()=>assertFocusPreserved(before,{...structuredClone(before),...changed}))
 }
})
