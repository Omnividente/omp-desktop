// One local validation/publication gate: only same-handle checked bytes can pass.
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat,mkdir,readFile,realpath,readdir,writeFile,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {readEvidence} from '../evidence.mjs'
import {safeNativeFailure} from '../transport-diagnostics.mjs'
import {FAILURES,png,sha} from './contract.mjs'
import {HEAD,TREE,BASE,ACTIONS,EVENTS,STAGES,IMAGES,admission,need,eq,canonicalReceipt,verifyPassed} from './rail-contract.mjs'
const e=process.env
need(admission(e,JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8'))),'hosted-only')
const temp=await realpath(e.RUNNER_TEMP),raw=join(temp,'archive-position-raw'),dest=join(temp,'archive-position-publication')
const git=(...args)=>execFileSync('git',['-C','product',...args],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:10000}).trim()
const identity={schema:1,scope:'native-archive-reading-position',source:HEAD,tree:TREE,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:'1',platform:e.RUNNER_OS}
const outcome=e.RUNNER_OS==='Windows'?e.EXERCISE_WINDOWS:e.EXERCISE_LINUX
need(['success','failure','cancelled','skipped'].includes(outcome),'exercise-outcome')
const safeCode=new Set([...FAILURES,'stage','archive-surface','archive-geometry','archive-mid','archive-bottom','archive-restore','hidden-state','refresh-state','receipt-images','unsafe-evidence'])
let bytes,r,matched=false,canonical=false,pass=false,checked=[],failure='before-exercise'
try{
 const m=await lstat(raw);need(m.isDirectory()&&!m.isSymbolicLink()&&(await realpath(raw))===raw,'unsafe-evidence')
 bytes=readEvidence(join(raw,'result.json'),16*1024);need(bytes,'unsafe-evidence')
 r=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
 matched=Object.entries(identity).every(([k,v])=>r?.[k]===v)
 need(matched,'receipt-identity')
 canonical=canonicalReceipt(bytes,r)
 need(canonical,'receipt-shape')
 need(outcome==='success','native-failure')
 verifyPassed(r,e)
 need(git('rev-parse','HEAD')===HEAD&&git('rev-parse','HEAD^{tree}')===TREE&&git('show','-s','--format=%P','HEAD')===BASE&&
  git('status','--porcelain','--untracked-files=all')==='','source-binding')
 const exe=join(process.cwd(),'product','src-tauri','target','debug',e.RUNNER_OS==='Windows'?'omp-desktop.exe':'omp-desktop')
 const h=createHash('sha256');for await(const b of createReadStream(exe))h.update(b)
 need(h.digest('hex')===r.productBinary,'binary-changed')
 need(eq((await readdir(raw)).sort(),['result.json',...IMAGES].sort()),'receipt-images')
 for(const [i,name] of IMAGES.entries()){
  const b=readEvidence(join(raw,name),8*1024*1024)
  need(b&&eq({name,...png(b)},r.images[i]),'receipt-images');checked.push([name,b])
 }
 pass=true
}catch(err){
 failure=safeCode.has(err?.message)?err.message:err?.message==='native-failure'?'native-failure':'receipt-invalid'
 if(!bytes&&err?.code==='ENOENT')failure='before-exercise'
}
await mkdir(dest,{mode:0o700})
const m=await lstat(dest);need(m.isDirectory()&&!m.isSymbolicLink()&&(await realpath(dest))===dest,'publication-dir')
const dump=async(name,v)=>await writeFile(join(dest,name),Buffer.isBuffer(v)?v:JSON.stringify(v)+'\n',{flag:'wx',mode:0o600})
if(pass){
 await dump('result.json',bytes)
 for(const [name,b] of checked)await dump(name,b)
}else{
 const admitted=matched&&canonical
 const stage=admitted&&STAGES.includes(r.stage)?r.stage:'preflight'
 const primary=admitted&&outcome!=='success'&&safeCode.has(r.failure)?r.failure:failure
 const actions=admitted&&Array.isArray(r.actions)&&r.actions.length<=ACTIONS.length&&r.actions.every((x,i)=>x===ACTIONS[i])?r.actions.length:0
 const c=r?.cleanup
 const cleanupVerified=admitted&&Number.isInteger(c?.actors)&&c.actors>=2&&c.actors<=128&&Number.isInteger(c.engines)&&c.engines>=1&&c.engines<c.actors&&
 ['observedAbsent','runtimeScopeAbsent','binaryUnchanged','sourceUnchanged','rootRemoved','runtimeRemoved','ordinaryPathsAbsent'].every(k=>c[k]===true)
 await dump('result.json',{...identity,status:'failed',stage,failure:primary,detail:admitted?safeNativeFailure(primary,r.detail)??null:null,completedActions:actions,cleanupVerified})
}
await dump('publication.json',{...identity,status:pass?'passed':'failed',exerciseOutcome:outcome,rawSha256:bytes?sha(bytes):null,
 validated:pass,images:pass?IMAGES:[]})
await appendFile(e.GITHUB_OUTPUT,'ready=true\n')
if(!pass)process.exitCode=1
console.log(pass?'Bound native receipt published.':'Bounded failure receipt only.')
