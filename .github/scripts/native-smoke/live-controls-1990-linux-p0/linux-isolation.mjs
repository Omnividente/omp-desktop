// Hosted Linux guard witness: runtime inside a fresh network namespace, not host firewall.
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {readFile,readlink,realpath,readdir,stat} from "node:fs/promises"
const nsFormat=/^net:\[\d+\]$/
const check=(x,c)=>assert(x,c)
export function validateNamespace({outer,current,uid,status,links,inet,inet6}){
 check(nsFormat.test(outer)&&nsFormat.test(current)&&outer!==current&&Number.isSafeInteger(uid)&&uid>0,"linux-namespace")
 check(/^CapEff:\s+0+$/m.test(status)&&/^NoNewPrivs:\s+1$/m.test(status),"linux-privileges")
 check(Array.isArray(links)&&links.length===1&&links[0].ifname==="lo"&&links[0].flags?.includes("LOOPBACK")&&links[0].flags?.includes("UP"),"linux-loopback")
 for(const routes of [inet,inet6])check(Array.isArray(routes)&&routes.every(r=>r.dev==="lo"&&r.dst!=="default"&&r.gateway===undefined),"linux-route")
 return current
}
const ip=(...args)=>JSON.parse(execFileSync("/usr/sbin/ip",["-j",...args],{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:5000,maxBuffer:16384}))
export async function assertLoopbackNamespace(outer){
 return validateNamespace({outer,current:await readlink("/proc/self/ns/net"),uid:process.getuid(),status:await readFile("/proc/self/status","utf8"),links:ip("link","show"),inet:ip("-4","route","show","table","all"),inet6:ip("-6","route","show","table","all")})
}
function parseStat(raw,pid){
 const i=raw.lastIndexOf(") ");check(i>0&&raw.startsWith(pid+" ("),"linux-proc-stat")
 const f=raw.slice(i+2).trim().split(/\s+/),parent=Number(f[1]),start=f[19]
 check(Number.isSafeInteger(parent)&&parent>0&&/^\d+$/.test(start),"linux-proc-stat")
 return {pid,parent,start}
}
async function proc(pid,exe,ns){
 const base="/proc/"+pid
 check((await stat(base)).uid===process.getuid()&&await realpath(base+"/exe")===exe&&await readlink(base+"/ns/net")===ns,"linux-proc-identity")
 const row=parseStat(await readFile(base+"/stat","utf8"),pid)
 check(await realpath(base+"/exe")===exe&&await readlink(base+"/ns/net")===ns,"linux-proc-identity")
 assert.deepEqual(parseStat(await readFile(base+"/stat","utf8"),pid),row,"linux-proc-reused")
 return row
}
export async function attestLinux(actor,desktop,cli,exe,ns){
 const rows=[],seen=new Set();let pid=actor
 check(Number.isSafeInteger(actor)&&actor>0&&actor!==desktop,"linux-actor")
 for(let i=0;i<12;i++){
  check(!seen.has(pid),"linux-lineage");seen.add(pid);const row=await proc(pid,pid===desktop?exe:cli,ns);rows.push(row)
  if(pid===desktop){
   check(rows.length>=2,"linux-lineage")
   for(const r of rows)assert.deepEqual(await proc(r.pid,r.pid===desktop?exe:cli,ns),r,"linux-lineage-reused")
   return rows
  }
  pid=row.parent
 }
 throw Error("linux-lineage")
}
const procIO={readFile,readlink,readdir,stat}
const vanished=e=>["ENOENT","ESRCH"].includes(e?.code)
function terminationStat(raw,pid){
 // Keep state separate from the live lineage receipt; process state itself
 // can change while its immutable start time and parent remain identical.
 const i=raw.lastIndexOf(") ");check(i>0&&raw.startsWith(pid+" ("),"linux-proc-stat")
 const f=raw.slice(i+2).trim().split(/\s+/)
 check(/^[A-Za-z]$/.test(f[0])&&/^[1-9]\d*$/.test(f[19]),"linux-proc-stat")
 return {start:f[19],state:f[0]}
}
async function readTermination(pid,io){
 try{return terminationStat(await io.readFile("/proc/"+pid+"/stat","utf8"),pid)}
 catch(error){if(vanished(error))return null;throw error}
}
export async function linuxOriginalGone(row,io=procIO){
 check(Number.isSafeInteger(row?.pid)&&row.pid>0&&typeof row.start==="string"&&/^[1-9]\d*$/.test(row.start),"linux-owned-identity")
 const current=await readTermination(row.pid,io)
 // The exact owned PID/start must be gone or reused, even if a zombie is
 // temporarily still present. A newly reused number is not the old actor.
 return current===null||current.start!==row.start
}
async function goneOrExited(pid,io){
 const current=await readTermination(pid,io)
 return current===null||["Z","X","x"].includes(current.state)
}
export async function exactLinuxAbsent(exes,ns,owned=[],io=procIO,uid=process.getuid()){
 check(Array.isArray(exes)&&exes.length===2&&exes[0].endsWith("/omp-desktop")&&exes[1].endsWith("/omp")&&nsFormat.test(ns)&&Number.isSafeInteger(uid)&&uid>0,"linux-cleanup-scope")
 check(Array.isArray(owned)&&owned.length<=12,"linux-owned-lineage")
 const paths=exes.flatMap(x=>[x,x+" (deleted)"])
 const verifyOwned=async()=>{for(const r of owned)check(await linuxOriginalGone(r,io),"linux-owned-process-remains")}
 await verifyOwned()
 const names=await io.readdir("/proc");check(names.length<=32768,"linux-proc-cap")
 for(const n of names.filter(x=>/^\d+$/.test(x))){
  const p="/proc/"+n,pid=Number(n);check(Number.isSafeInteger(pid)&&pid>0,"linux-proc-stat")
  try{if((await io.stat(p)).uid!==uid)continue}
  catch(error){if(vanished(error)&&await goneOrExited(pid,io))continue;throw error}
  try{if(await io.readlink(p+"/ns/net")!==ns)continue}
  catch(error){if(vanished(error)&&await goneOrExited(pid,io))continue;throw error}
  // readlink, not realpath: a live unlinked stock binary remains a protected
  // executable. Missing exe alone may be a zombie or a live unknown process.
  try{check(!paths.includes(await io.readlink(p+"/exe")),"linux-processes-remain")}
  catch(error){if(vanished(error)&&await goneOrExited(pid,io))continue;throw error}
 }
 await verifyOwned()
 return true
}
