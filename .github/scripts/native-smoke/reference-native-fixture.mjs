import assert from "node:assert/strict"
import {createHash} from "node:crypto"
export const ID="reference-twin-identity",TITLE="Same synthetic pinned history",CREATED="2026-12-01T08:30:00Z",ENTRY_COUNT=12,TARGET=ENTRY_COUNT-1
export const PIN_KEY="omp-desktop:transcript-reference-marks-v1",LEGACY_KEY="omp-desktop:transcript-bookmarks-v1",NEXT_KEY="omp-desktop:session-next-steps-v1"
export const names=["Reference Alpha","Reference Beta"]
export const entryId=i=>"m"+String(i).padStart(3,"0")
export const entryText=(name,i)=>name+" private fixture message "+String(i).padStart(2,"0")+". "+("Synthetic content with enough lines for native scroll. ").repeat(8).trimEnd()
export const pin=record=>({path:record.filePath,cwd:record.cwd,sessionId:ID,createdAt:CREATED,entryId:entryId(TARGET)})
export const pinKey=r=>JSON.stringify([r.filePath,r.cwd,ID,CREATED,entryId(TARGET)])
export const sha=b=>createHash("sha256").update(b).digest("hex")
export function journal(record){
 const rows=[{type:"session",version:3,id:ID,timestamp:CREATED,cwd:record.cwd,title:TITLE,titleSource:"user"}]
 for(let i=0;i<ENTRY_COUNT;i++)rows.push({type:"message",id:entryId(i),parentId:i?entryId(i-1):null,timestamp:CREATED,message:{role:"user",content:[{type:"text",text:entryText(record.name,i)}],timestamp:Date.parse(CREATED)}})
 return rows.map(x=>JSON.stringify(x)).join("\n")+"\n"
}
export const projectKey=(path,win)=>win?path.replaceAll("\\","/").replace(/\/$/,"").toLowerCase():path.replaceAll("\\","/").replace(/\/$/,"")
export function verifyRead(row,record,restricted,win){
 const args={path:record.filePath,...(restricted?{expectedIdentity:{id:ID,cwd:record.cwd,createdAt:CREATED}}:{})}
 assert.equal(row.cmd,"read_session_transcript");assert.deepEqual(row.args,args);assert.equal(row.ok,true);assert.equal(row.finished,true)
 const result=row.result;assert.deepEqual(result.session,{filePath:record.filePath,cwd:record.cwd,id:ID,createdAt:CREATED,projectKey:projectKey(record.cwd,win),title:TITLE,source:"omp",hasMessages:true})
 assert.deepEqual({verified:result.verified,truncated:result.truncated,malformed:result.malformed,incomplete:result.incomplete},{verified:true,truncated:false,malformed:0,incomplete:false})
 assert.deepEqual(result.entries,Array.from({length:ENTRY_COUNT},(_,i)=>({id:entryId(i),bookmarkable:true,dialogue:entryText(record.name,i)})))
 return {restricted,path:sha(record.filePath),cwd:sha(record.cwd),entryCount:ENTRY_COUNT,entries:sha(JSON.stringify(result.entries)),verified:true}
}
export function geometryVisible(p){return !!p&&p.width>0&&p.height>0&&p.top>=p.clipTop-1&&p.bottom<=p.clipBottom+1&&p.left>=p.clipLeft-1&&p.right<=p.clipRight+1}
export function geometryPart(p){return !!p&&Math.min(p.bottom,p.clipBottom)-Math.max(p.top,p.clipTop)>=24&&Math.min(p.right,p.clipRight)-Math.max(p.left,p.clipLeft)>=24}
export function neutralShelf(s,records){
 assert.equal(s.count,2);assert.equal(s.expanded,true);assert.equal(s.rows,0);assert.equal(s.readButtons,0);assert.ok(s.text.includes("Unavailable pins: 2."))
 for(const token of [TITLE,ID,CREATED,entryId(TARGET),...records.flatMap(r=>[r.cwd,r.filePath,r.name,entryText(r.name,TARGET).slice(0,40)])])assert.ok(!s.text.includes(token)&&!s.html.includes(token),"hidden identity or contents")
 return true
}

// The Windows query emits only these classifications (never path or raw command
// line). A positive profile-owning browser identity is PID AND creation ticks.
const profileStart=x=>typeof x==="string"&&/^[1-9]\d{0,18}$/.test(x)
const profileError=code=>{throw Error(code)}
function checkedProfileRows(rows){
 if(!Array.isArray(rows)||rows.length>256)profileError("profile-snapshot-shape")
 const ids=new Set()
 for(const x of rows){
  if(!x||Object.keys(x).sort().join("|")!=="pathClass|pid|profileClass|start"||!Number.isSafeInteger(x.pid)||x.pid<=0||ids.has(x.pid)||!(x.start===null||profileStart(x.start))||!["copied","potential","other","unknown"].includes(x.pathClass)||!["owned","not-mentioned","unknown"].includes(x.profileClass))profileError("profile-snapshot-shape")
  ids.add(x.pid)
 }
 return rows
}
export function captureProfileOwners(rows,primaryStart){
 if(!profileStart(primaryStart))profileError("profile-primary-start")
 const owners=[]
 for(const x of checkedProfileRows(rows)){
  if(x.profileClass!=="owned")continue
  if(x.pathClass!=="copied"||!profileStart(x.start))profileError("profile-owner-identity-unresolved")
  if(BigInt(x.start)<BigInt(primaryStart))profileError("profile-owner-preexisting")
  owners.push({pid:x.pid,start:x.start})
 }
 if(!owners.length)profileError("profile-owner-missing")
 return owners.sort((a,b)=>a.pid-b.pid)
}
// Classify one post-close batch. A PID missing from the batch is gone. A
// present previously-positive PID needs a resolved creation identity, even if
// its path/command line is now unreadable. A reused PID is a new candidate;
// fresh unresolved potential copied-runtime processes cannot become false zero.
export function postCloseProfileSafety(owners,rows,primaryStart){
 if(!Array.isArray(owners)||!owners.length||!profileStart(primaryStart))profileError("profile-owner-snapshot-shape")
 const seen=new Set(),byPid=new Map(checkedProfileRows(rows).map(x=>[x.pid,x]))
 let exactGone=0,reused=0,active=0
 const sameOwners=new Set()
 for(const old of owners){
  if(!old||Object.keys(old).sort().join("|")!=="pid|start"||!Number.isSafeInteger(old.pid)||old.pid<=0||!profileStart(old.start)||BigInt(old.start)<BigInt(primaryStart)||seen.has(old.pid))profileError("profile-owner-snapshot-shape")
  seen.add(old.pid);const current=byPid.get(old.pid)
  if(!current){exactGone++;continue}
  if(!profileStart(current.start))profileError("profile-owned-identity-unresolved")
  if(current.start===old.start){
   if(current.pathClass!=="copied"||current.profileClass!=="owned")profileError("profile-owned-identity-unresolved")
   sameOwners.add(old.pid);active++;continue
  }
  if(BigInt(current.start)<=BigInt(old.start))profileError("profile-owned-identity-unresolved")
  reused++;exactGone++
 }
 for(const x of rows){
  if(sameOwners.has(x.pid))continue
  if(x.profileClass==="owned"){
   if(x.pathClass!=="copied"||!profileStart(x.start))profileError("profile-candidate-unresolved")
   if(BigInt(x.start)<BigInt(primaryStart))profileError("profile-owner-preexisting")
   active++;continue
  }
  // An absolute path classified as another executable is positive unrelated
  // evidence. A missing path is only ignorable if its creation proves older
  // than the owned primary. A process using the private copied runtime remains
  // potential regardless of a missing/nonmatching profile token.
  if(x.pathClass==="other")continue
  if(x.pathClass==="unknown"&&profileStart(x.start)&&BigInt(x.start)<BigInt(primaryStart))continue
  profileError("profile-candidate-unresolved")
 }
 return {safe:active===0&&exactGone===owners.length,owners:owners.length,exactGone,reused,active}
}
