// Read-only evidence adapter for stock's first-assistant lazy journal gate.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {lstat,readFile,realpath} from "node:fs/promises"
import {relative,isAbsolute,sep,join} from "node:path"
function canonicalDigest(value) {
 return createHash("sha256").update(JSON.stringify(value,(_key,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest("hex")
}
function journalProjection(entries) {
 const rows=[]
 for(const e of entries){
  const kind=e.type==="model_change"?"model":e.type==="thinking_level_change"?"effort":e.type==="message"&&e.message?.role==="user"?"user":null
  if(!kind)continue
  if(typeof e.id!=="string"||!e.id||e.id.length>128||!/^[A-Za-z0-9._:-]+$/.test(e.id))throw Error("journal-entry-id")
  rows.push({kind,id:e.id,digest:canonicalDigest(e)})
 }
 if(rows.length>150||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error("journal-projection")
 return rows
}

export {canonicalDigest,journalProjection}
const valid=rows=>Array.isArray(rows)&&rows.length>0&&rows.length<=150&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every(r=>["user","model","effort"].includes(r.kind)&&typeof r.id==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(r.id)&&/^[a-f0-9]{64}$/.test(r.digest))
export function assertPrefix(expected,facts) {
 assert(valid(expected)&&valid(facts?.journalRows),"journal-projection")
 assert.deepEqual(facts.journalRows.slice(0,expected.length),expected,"journal-prefix")
}
export function mayDefer(s,gate) {
 return gate.freshLazy===true&&gate.materialized===false&&gate.absent===true&&gate.registration===1&&gate.held===true&&gate.activeCount===1&&
   s.onDisk===false&&s.assistantCount===0&&s.run===true&&s.stream===true&&s.agentStreaming===true&&s.editor==="empty"&&s.users.length===1&&s.reads===0&&s.resets===0
}
// A partial line/count may be in flight, as in the original bounded poll. A
// matching-length but incorrect ordered row, identity or content rejects.
export function physicalFacts(text,s) {
 assert(s.onDisk===true,"journal-not-materialized")
 if(text===null)throw Error("journal-missing-on-disk")
 if(!text.endsWith("\n"))return null
 let rows;try{rows=text.trimEnd().split("\n").map(v=>JSON.parse(v))}catch{throw Error("journal-json")}
 assert(rows.length<=512&&rows.every(v=>v&&typeof v==="object"),"journal-rows")
 const users=rows.filter(v=>v.type==="message"&&v.message?.role==="user"),reads=rows.filter(v=>v.type==="message"&&v.message?.role==="toolResult"&&v.message.toolName==="read"&&!v.message.isError)
 const modelRows=rows.filter(v=>v.type==="model_change"),effortRows=rows.filter(v=>v.type==="thinking_level_change"),assistantCount=rows.filter(v=>v.type==="message"&&v.message?.role==="assistant").length
 if(users.length!==s.users.length||reads.length!==s.reads||modelRows.length!==s.models.length||effortRows.length!==s.effort.length||assistantCount!==s.assistantCount)return null
 assert.equal(rows.filter(v=>v.type==="reset_boundary").length,0,"journal-replay")
 const journalRows=journalProjection(rows)
 assert.deepEqual(journalRows,s.journalRows,"journal-order-content")
 assert.deepEqual(journalRows.filter(r=>r.kind==="user").map(r=>r.digest),s.users,"journal-user-content")
 assert.deepEqual(modelRows.map(v=>[v.id,v.model,v.role??null,v.resolvedModelIsFallback??null]),s.models.map(v=>[v.id,v.model,v.role,v.fallback]))
 assert.deepEqual(effortRows.map(v=>[v.id,v.thinkingLevel,v.configured??null]),s.effort.map(v=>[v.id,v.level,v.configured]))
 return {users:journalRows.filter(r=>r.kind==="user").map(r=>r.digest),reads:reads.length,models:modelRows.length,effort:effortRows.length,assistantCount,journalRows}
}

// Exact allocated path inside the owned session root, no symlinks/junctions,
// and no following a missing or unexpected ancestor into ambient storage.
export async function readOwnedJournal(root,path) {
 const check=(v,code)=>{if(!v)throw Error(code)},samePath=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b
 check(typeof root==="string"&&typeof path==="string"&&isAbsolute(root)&&isAbsolute(path),"journal-path")
 const rel=relative(root,path);check(rel!==""&&rel!==".."&&!rel.startsWith(".."+sep)&&!isAbsolute(rel),"journal-path")
 let parent=root
 for(const part of ["",...rel.split(sep).slice(0,-1)]){
  if(part)parent=join(parent,part)
  try{const item=await lstat(parent);check(item.isDirectory()&&!item.isSymbolicLink()&&samePath(await realpath(parent),parent),"journal-parent")}
  catch(e){if(e.code==="ENOENT"&&parent!==root)break;throw e}
 }
 let item;try{item=await lstat(path)}catch(e){if(e.code==="ENOENT")return null;throw e}
 check(item.isFile()&&!item.isSymbolicLink()&&item.size<=1024*1024,"journal-file");check(samePath(await realpath(path),path),"journal-path")
 const data=await readFile(path,"utf8");check(Buffer.byteLength(data)<=1024*1024,"journal-size");return data
}
