// Separate closed actual receipt and exact app PNG validation.
import {readFile,readdir,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {H,T,admitEnv,need,verifyPassed,png,images} from './contract.mjs'
import {plainFile,plainDir} from './profile.mjs'
const env=process.env,windows=process.platform==='win32'
try {
 need(admitEnv(env,windows),'hosted-only')
 const evidence=join(await realpath(env.RUNNER_TEMP),'legacy-reader-evidence')
 await plainDir(evidence)
 const names=(await readdir(evidence)).sort()
 need(JSON.stringify(names)===JSON.stringify(['result.json',...images].sort()),'receipt-files')
 const bytes=await readFile(await plainFile(join(evidence,'result.json')))
 need(bytes.length<=32768,'receipt-size')
 const r=JSON.parse(bytes.toString('utf8'))
 verifyPassed(r,env)
 for(const i of r.images){
   const b=await readFile(await plainFile(join(evidence,i.name))),p=png(b)
   for(const k of ['sha256','bytes','width','height'])need(i[k]===p[k],'receipt-image')
 }
 const git=(...args)=>execFileSync('git',['-C','product',...args],{encoding:'utf8',timeout:12000,stdio:['ignore','pipe','ignore']}).trim()
 need(git('rev-parse','HEAD')===H&&git('rev-parse','HEAD^{tree}')===T&&git('status','--porcelain','--untracked-files=all')==='','source-final')
 const exe=await plainFile(await realpath(join('product','src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')))
 const h=createHash('sha256');for await(const chunk of createReadStream(exe))h.update(chunk)
 need(h.digest('hex')===r.productBinary,'binary-final')
 console.log('Verified exact closed native reader receipt.')
}catch{console.log('Native reader receipt is incomplete or failed.');process.exitCode=1}
