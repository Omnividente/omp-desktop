// Owned synthetic filesystem fixture and independent inventory/deletion oracle.
import { createHash } from "node:crypto"
import { readFile, readdir, lstat, realpath, mkdir, writeFile, link, utimes } from "node:fs/promises"
import { join, relative, sep } from "node:path"
export const PROMPT_REL="check/Привет.md"
export const PROMPT="# Native dependency fixture\n\n  literal Привет 世界\n\t$1 stays literal\n"
export const TITLE="Native dependency twin history"
export const AGE_A="2 days ago",AGE_B="4 days ago",CREATED="2026-12-15T19:00:00.000Z"
const A="copy-a.jsonl",B="copy-b.jsonl",LEASE=A+".omp-desktop.lock"
const sha=b=>createHash("sha256").update(b).digest("hex")
const write=(p,v)=>writeFile(p,v,{flag:"wx",mode:0o600})
const check=(v,code)=>{if(!v)throw Error(code)}
export async function seedSynthetic(root){
 const workspace=await realpath(join(root,"workspace")),sessions=await realpath(join(root,"sessions")),a=join(sessions,A),b=join(sessions,B),outside=join(root,"outside.marker")
 for(const [path,id,days,marker] of [[a,"019b2467-5e00-7000-8000-000000000641",2,"A"],[b,"019b2467-5e00-7000-8000-000000000642",4,"B"]]){
  const rows=[{type:"session",version:3,id,timestamp:CREATED,cwd:workspace,title:TITLE,titleSource:"user"},{type:"message",id:"a1000001",parentId:null,timestamp:CREATED,message:{role:"user",content:[{type:"text",text:"Synthetic saved history "+marker}],timestamp:Date.parse(CREATED)}}]
  await write(path,rows.map(r=>JSON.stringify(r)).join("\n")+"\n")
  const age=new Date(Date.now()-days*86400000);await utimes(path,age,age)
  const artifacts=path.slice(0,-6);await mkdir(artifacts,{mode:0o700});await write(join(artifacts,"synthetic-preservation.marker"),"Owned artifact "+marker+"\n")
 }
 await write(join(workspace,"unrelated-workspace-marker.txt"),"Unrelated owned marker.\n")
 const promptDir=join(workspace,".omp","prompts","check")
 await mkdir(promptDir,{recursive:true,mode:0o700});await write(join(promptDir,"Привет.md"),PROMPT)
 await write(outside,"Owned outside-prompt hardlink sentinel.\n");const alias=join(promptDir,"ignore.md");await link(outside,alias)
 const [o,l]=await Promise.all([lstat(outside,{bigint:true}),lstat(alias,{bigint:true})]);check(o.isFile()&&l.isFile()&&o.nlink===2n&&l.nlink===2n&&o.dev===l.dev&&o.ino===l.ino,"fixture-hardlink")
 return {workspace,sessions,a,b,outside}
}
// Do not read the known active lease's raw bytes. The driver validates its exact
// owned path/identity separately. Every other row is bounded and hashed.
export async function inventory(root,skip=new Set(),dir=root,depth=0){
 check(depth<=5,"inventory-depth");const rows=[]
 for(const name of (await readdir(dir)).sort()){
  const p=join(dir,name),rel=relative(root,p).split(sep).join("/");if(skip.has(rel))continue
  const st=await lstat(p,{bigint:true});check(!st.isSymbolicLink()&&st.ino>0n,"inventory-link")
  const identity={relative:rel,dev:String(st.dev),inode:String(st.ino)}
  if(st.isDirectory()){rows.push({...identity,kind:"directory"});rows.push(...await inventory(root,skip,p,depth+1))}
  else{check(st.isFile()&&st.size>=0n&&st.size<=65536n,"inventory-file");const b=await readFile(p);check(BigInt(b.length)===st.size,"inventory-size");const after=await lstat(p,{bigint:true});check(after.ino===st.ino&&after.dev===st.dev&&after.size===st.size&&after.mtimeNs===st.mtimeNs,"inventory-race");rows.push({...identity,kind:"file",links:String(st.nlink),bytes:String(st.size),mtimeNs:String(st.mtimeNs),sha:sha(b)})}
 }
 check(rows.length<=64,"inventory-bound");return rows.sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0)
}
export const inventoryHash=rows=>sha(JSON.stringify(rows))
// A was resumed and released before delete. Its existing empty lock is reused;
// only this lock's mtime is allowed to change when acquired/released for Delete.
export function verifyDeletion(before,after){
 const expectedNames=[A,"copy-a","copy-a/synthetic-preservation.marker",B,"copy-b","copy-b/synthetic-preservation.marker",LEASE].sort()
 const shape=JSON.stringify(before.map(x=>x.relative).sort())===JSON.stringify(expectedNames)
 const removed=x=>x.relative===A||x.relative==="copy-a"||x.relative.startsWith("copy-a/")
 const keep=before.filter(x=>!removed(x)&&x.relative!==LEASE),survivors=after.filter(x=>x.relative!==LEASE)
 const leasesBefore=before.filter(x=>x.relative===LEASE),leasesAfter=after.filter(x=>x.relative===LEASE),l=leasesBefore[0],r=leasesAfter[0]
 const leaseSame=leasesBefore.length===1&&leasesAfter.length===1&&l.kind==="file"&&r.kind==="file"&&l.links==="1"&&r.links==="1"&&l.inode===r.inode&&l.dev===r.dev&&l.bytes==="0"&&r.bytes==="0"&&l.sha===sha("")&&r.sha===sha("")
 const targetGone=!after.some(x=>x.relative===A),artifactsGone=!after.some(x=>x.relative==="copy-a"||x.relative.startsWith("copy-a/"))
 const exactSurvivors=JSON.stringify(keep)===JSON.stringify(survivors),survivorExpectedDigest=inventoryHash(keep),survivorActualDigest=inventoryHash(survivors)
 return {ok:shape&&leaseSame&&targetGone&&artifactsGone&&exactSurvivors&&after.length===4,shape,leaseSame,targetGone,artifactsGone,exactSurvivors,survivorExpectedDigest,survivorActualDigest,afterCount:after.length}
}
