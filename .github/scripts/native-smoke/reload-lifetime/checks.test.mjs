import test from "node:test"
import assert from "node:assert/strict"
import {mkdtempSync,rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {start} from "./lifetime-v1.mjs"
import {validateRows,expected} from "./checks.mjs"
test("fixed receipt grammar rejects missing registration, invalidated epoch, extra fields or mixed process",()=>{
 const a=expected.map(([type,n,epoch])=>({type,n,epoch,pid:4}))
 validateRows(a,4,true)
 for(const bad of [a.slice(1),a.map((v,i)=>i===4?{...v,epoch:1}:v),a.map((v,i)=>i===8?{...v,pid:5}:v),a.map((v,i)=>i===4?{...v,test:"unexpected"}:v),a.slice(0,-1)])assert.throws(()=>validateRows(bad,4,true))
})
test("replaced registrar, stale and suspended old closures, same manager, same opaque sentinel and fd",()=>{
 const dir=mkdtempSync(join(tmpdir(),"reload-check-"));const ctx={sessionManager:{getSessionId:()=>"synthetic",getSessionFile:()=>"fixture"}},owner={}
 const init=(entry={},ctxOverride=ctx)=>start({ctx:ctxOverride,owner,entry,wrap:fn=>()=>fn(),handlePath:join(dir,"handle")})
 const one={}
 try {
   const a=init(one);assert.deepEqual([a.n,a.epoch,a.fenced()],[1,1,false]);assert.deepEqual(a.end("reload"),{epoch:2,closed:false})
   assert.throws(()=>init(one),/core-identity/);assert.throws(()=>init({}, {...ctx,sessionManager:{...ctx.sessionManager}}),/core-owner/)
   const b=init();assert.deepEqual([b.n,b.epoch,b.fenced()],[2,3,false]);assert.throws(()=>a.end("shutdown"),/unexpected-end/);assert.deepEqual(b.end("reload"),{epoch:4,closed:false})
   const c=init();assert.deepEqual([c.n,c.epoch,c.fenced()],[3,5,false]);assert.deepEqual(c.end("shutdown"),{epoch:6,closed:true});assert.throws(()=>init(),/core-phase/)
 }finally {rmSync(dir,{recursive:true,force:true})}
})
