import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {mkdtemp,mkdir,writeFile,symlink,rm,realpath} from "node:fs/promises"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {canonicalDigest,journalProjection,assertPrefix,mayDefer,physicalFacts,readOwnedJournal} from "./journal-receipt.mjs"
const header={type:"session",id:"session"},user={type:"message",id:"u1",parentId:null,message:{role:"user",content:"Inspect sample"}},effort={type:"thinking_level_change",id:"e1",parentId:"u1",thinkingLevel:"low",configured:"low"},model={type:"model_change",id:"m1",parentId:"e1",model:"fixture-local/beta",role:"temporary",resolvedModelIsFallback:false},assistant={type:"message",id:"a1",message:{role:"assistant",content:"tool"}},read={type:"message",id:"t1",message:{role:"toolResult",toolName:"read",isError:false}},final={type:"message",id:"a2",message:{role:"assistant",content:"done"}}
const held={onDisk:false,assistantCount:0,run:true,stream:true,agentStreaming:true,editor:"empty",users:[canonicalDigest(user)],reads:0,resets:0,models:[],effort:[{id:"e1",level:"low",configured:"low"}],journalRows:journalProjection([user,effort])}
const gate={freshLazy:true,materialized:false,absent:true,registration:1,held:true,activeCount:1}
const complete=rows=>({onDisk:true,assistantCount:2,users:[canonicalDigest(user)],reads:1,resets:0,models:[{id:"m1",model:"fixture-local/beta",role:"temporary",fallback:false}],effort:held.effort,journalRows:journalProjection(rows)})
const rows=[header,user,effort,model,assistant,read,final],json=rs=>rs.map(r=>JSON.stringify(r)).join("\n")+"\n"
test("exact stock first-assistant lazy gate: absent held journal defers only with every positive fact",()=>{
 assert.equal(mayDefer(held,gate),true)
 for(const [k,v] of Object.entries({freshLazy:false,materialized:true,absent:false,registration:2,held:false,activeCount:2}))assert.equal(mayDefer(held,{...gate,[k]:v}),false,k)
 for(const [k,v] of Object.entries({onDisk:true,assistantCount:1,run:false,stream:false,agentStreaming:false,editor:"other",users:[],reads:1,resets:1}))assert.equal(mayDefer({...held,[k]:v},gate),false,k)
 assert.throws(()=>physicalFacts(null,{...held,onDisk:true}),/journal-missing-on-disk/)
 assert.throws(()=>physicalFacts(null,held),/journal-not-materialized/)
})
test("after actual first assistant completion every deferred exact ordered receipt prefix becomes physical",()=>{
 const s=complete(rows),facts=physicalFacts(json(rows),s)
 assert.equal(facts.assistantCount,2);assert.equal(facts.reads,1);assert.deepEqual(facts.users,[canonicalDigest(user)])
 assertPrefix(held.journalRows,facts);assertPrefix(journalProjection([user,effort,model]),facts)
 assert.equal(physicalFacts(json(rows.slice(0,-1)),s),null)
 const reordered=[header,user,model,effort,assistant,read,final]
 assert.throws(()=>physicalFacts(json(reordered),s),/journal-order-content/)
 assert.throws(()=>physicalFacts(json(rows.map(r=>r===user?{...r,message:{...r.message,content:"wrong"}}:r)),s),/journal-order-content/)
 assert.throws(()=>assertPrefix(journalProjection([user,{...effort,configured:"high"}]),facts),/journal-prefix/)
 assert.throws(()=>journalProjection([user,user]),/journal-projection/)
 assert.equal(physicalFacts(json(rows.filter(r=>r!==model)),s),null)
})
test("stock observer and disk adapter share exact canonical projection source",()=>{
 const observer=readFileSync(new URL("./observer.ts",import.meta.url),"utf8")
 assert(observer.includes(canonicalDigest.toString()));assert(observer.includes(journalProjection.toString()))
 assert.equal(canonicalDigest({a:1,b:2}),canonicalDigest({b:2,a:1}))
})

test("exact owned allocated path absent versus present; wrong identity and symlink never defer",async()=>{
 const base=await mkdtemp(join(await realpath(tmpdir()),"journal-proof-")),root=join(base,"sessions"),owned=join(root,"future","session.jsonl")
 try{
  await mkdir(root);assert.equal(await readOwnedJournal(root,owned),null)
  await mkdir(join(root,"future"));await writeFile(owned,json(rows));assert.equal(await readOwnedJournal(root,owned),json(rows))
  await assert.rejects(readOwnedJournal(root,join(base,"other.jsonl")),/journal-path/)
  if(process.platform!=="win32"){
   await mkdir(join(base,"outside"));await symlink(join(base,"outside"),join(root,"link"),"dir")
   await assert.rejects(readOwnedJournal(root,join(root,"link","missing.jsonl")),/journal-parent/)
   await symlink(owned,join(root,"link.jsonl"));await assert.rejects(readOwnedJournal(root,join(root,"link.jsonl")),/journal-file/)
  }
 }finally{await rm(base,{recursive:true,force:true})}
})
