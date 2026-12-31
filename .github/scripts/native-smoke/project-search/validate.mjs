// Read-back validates actual closed receipt and full decoded application PNGs.
import {readFile,readdir,realpath,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {BASE,IMAGES,admitEnv,admitEvent,need,verifyPassed,png,eq,sha} from './contract.mjs'
import {plainFile,plainDir} from './profile.mjs'
import {readEvidence} from '../evidence.mjs'
const e=process.env,windows=process.platform==='win32'
try {
 need(admitEnv(e,windows)&&admitEvent(e,JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8')),windows),'hosted-only')
 const evidence=join(await realpath(e.RUNNER_TEMP),'project-search-evidence')
 await plainDir(evidence)
 need(eq((await readdir(evidence)).sort(),['result.json',...IMAGES].sort()),'receipt-files')
 const bytes=readEvidence(await plainFile(join(evidence,'result.json')),131072)
 need(Buffer.isBuffer(bytes),'receipt-size')
 const text=bytes.toString('utf8'),r=JSON.parse(text);need(JSON.stringify(r)===text,'receipt-canonical');verifyPassed(r,e)
 for(const i of r.images){
  const b=readEvidence(await plainFile(join(evidence,i.name)),8*1024*1024)
  need(Buffer.isBuffer(b),'receipt-image');const m=png(b)
  for(const k of ['sha256','bytes','width','height'])need(i[k]===m[k],'receipt-image')
 }
 const git=(...args)=>execFileSync('git',['-C','product',...args],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','ignore']}).trim()
 need(git('rev-parse','HEAD')===e.SOURCE_SHA&&git('rev-parse','HEAD^{tree}')===e.SOURCE_TREE&&
  git('show','-s','--format=%P','HEAD')===BASE&&git('status','--porcelain','--untracked-files=all')==='','source-final')
 const exe=await plainFile(await realpath(join('product','src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')))
 const h=createHash('sha256');for await(const chunk of createReadStream(exe))h.update(chunk)
 need(h.digest('hex')===r.productBinary,'binary-final')
 // Bind the later publication gate to these exact checked same-handle bytes.
 await appendFile(e.GITHUB_OUTPUT,'receipt_sha256='+sha(bytes)+'\n')
 console.log('Verified exact closed native project-search receipt.')
}catch{console.log('Native project-search receipt is incomplete or failed.');process.exitCode=1}
