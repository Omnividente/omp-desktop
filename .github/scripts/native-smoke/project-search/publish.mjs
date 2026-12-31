// Separate publication gate. No raw evidence directory is ever uploaded.
import {mkdir,lstat,realpath,readdir,readFile,writeFile,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {readEvidence} from '../evidence.mjs'
import {admitEnv,admitEvent,IMAGES,need,eq} from './contract.mjs'
import {plainDir,plainFile,absent} from './profile.mjs'
import {makePublication} from './publication.mjs'
const e=process.env,windows=process.platform==='win32'
try{
 need(admitEnv(e,windows)&&admitEvent(e,JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8')),windows),'hosted-only')
 const temp=await realpath(e.RUNNER_TEMP)
 await plainDir(temp)
 const raw=join(temp,'project-search-evidence'),stage=join(temp,'project-search-publication')
 async function stamp(dir){
   await plainDir(dir)
   const m=await lstat(dir,{bigint:true})
   need(m.isDirectory()&&!m.isSymbolicLink(),'unsafe-directory')
   return [m.dev.toString(),m.ino.toString()]
 }
 let rawStamp,rawError
 try{rawStamp=await stamp(raw)}catch(error){rawError=error.code==='ENOENT'?'missing':'unsafe'}
 async function read(dir,expected,name,limit){
   need(name==='result.json'||name==='publication.json'||IMAGES.includes(name),'publication-name')
   try{
     if(!expected)return {error:rawError??'unsafe'}
     need(eq(await stamp(dir),expected),'unsafe-directory')
     const p=await plainFile(join(dir,name))
     const bytes=readEvidence(p,limit)
     need(eq(await stamp(dir),expected),'unsafe-directory')
     return bytes?{bytes}:{error:'oversized'}
   }catch(error){return {error:error.code==='ENOENT'?'missing':'unsafe'}}
 }
 const rawRead=await read(raw,rawStamp,'result.json',131072)
 const exercise=windows?e.EXERCISE_WINDOWS:e.EXERCISE_LINUX
 const prepared=await makePublication(e,rawRead,name=>read(raw,rawStamp,name,8*1024*1024),exercise,e.VALIDATION_OUTCOME,e.CHECKED_RECEIPT_SHA256)
 await absent(stage);await mkdir(stage,{mode:0o700});const stageStamp=await stamp(stage)
 for(const [name,bytes] of prepared.files){
   need(eq(await stamp(stage),stageStamp),'unsafe-directory')
   const p=join(stage,name)
   await writeFile(p,bytes,{flag:'wx',mode:0o600})
   const limit=name==='result.json'?131072:name==='publication.json'?4096:8*1024*1024
   const check=await read(stage,stageStamp,name,limit)
   need(Buffer.isBuffer(check.bytes)&&Buffer.compare(check.bytes,bytes)===0,'publication-copy')
 }
 need(eq((await readdir(stage)).sort(),[...prepared.files.keys()].sort())&&eq(await stamp(stage),stageStamp),'publication-files')
 await appendFile(e.GITHUB_OUTPUT,'ready=true\n')
 console.log(prepared.passed?'Verified safe publication of complete native evidence.':'Verified safe publication of bounded partial/failure evidence.')
 if(!prepared.passed)process.exitCode=1
}catch{
 // No ready output: workflow may not upload anything from this stage.
 console.log('Safe native evidence publication unavailable. No raw evidence is eligible for upload.')
 process.exitCode=1
}
