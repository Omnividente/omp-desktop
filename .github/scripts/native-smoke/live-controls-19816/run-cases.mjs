// Hosted proof orchestration only. A case that failed but fully contained
// may be followed by another isolated case. Missing/uncertain cleanup stops
// all remaining runtime launches. Aggregate failure is never hidden.
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import {lstat,readFile} from "node:fs/promises"
import {join} from "node:path"
import {fileURLToPath} from "node:url"
import {source,tree,branch,caseOrder,collectCases} from "./case-admission.mjs"
const e=process.env
assert(process.platform==="win32"&&e.GITHUB_ACTIONS==="true"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.RUNNER_OS==="Windows"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===branch&&e.GITHUB_RUN_ATTEMPT==="1","hosted-only")
const identity={witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID};assert(/^[a-f0-9]{40}$/.test(identity.witness)&&/^\d+$/.test(identity.run),"run-identity")
const dir=join(e.RUNNER_TEMP,"native-evidence"),timeouts={narrow16:480000,explicit16:480000,reload15:420000,legacyExit:300000}
const git=(...args)=>{const r=spawnSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:10000});assert(r.status===0&&!r.error);return r.stdout.trim()}
assert.equal(git("rev-parse","HEAD"),identity.witness);assert.equal(git("show","-s","--format=%P","HEAD"),source);assert.equal(git("-C","product","rev-parse","HEAD"),source);assert.equal(git("-C","product","rev-parse","HEAD^{tree}"),tree)
const report=await collectCases(async name=>{
 const path=join(dir,name+".json")
 try{await lstat(path);throw Error("case-receipt-preexisting")}catch(err){if(err.code!=="ENOENT")throw err}
 const child=spawnSync(process.execPath,[fileURLToPath(new URL("./run.mjs",import.meta.url)),name],{stdio:"inherit",windowsHide:true,timeout:timeouts[name]})
 let r=null
 try{const item=await lstat(path);assert(item.isFile()&&!item.isSymbolicLink()&&item.size>0&&item.size<=128*1024,"receipt-file");r=JSON.parse(await readFile(path,"utf8"))}catch{/* missing/unverified receipt: never continue */}
 return {child:{status:child.status,signal:child.signal,error:!!child.error},r}
},identity,(name,v)=>console.log("Native case:",name,v.reason))
if(!report.passed){console.error("Native suite incomplete or failed:",report.completed,"of",caseOrder.length);process.exitCode=1}
