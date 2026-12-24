import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstat,mkdtemp,readFile,readdir,realpath,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {platform,arch,release} from 'node:os'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual as equal} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'

export const H='324a4ec0f125559ad02d3953c40ae1f1124cecfa',TREE='90d1a96c9c0e756025970480164423ce60d5c347',BASE='692af89b117dacfdcdb519fa32b0d270232b3f6f',BASE_TREE='5b115107d2f3ef7c696356dbdee96e7af770a0a2'
export const BRANCH='dot/proof-settings-acl-change-win-once',REF='refs/heads/'+BRANCH
const SCRIPT='.github/scripts/native-settings-acl-diagnostic.mjs',RUST='.github/scripts/native-settings-acl-diagnostic.rs',WORKFLOW='.github/workflows/native-settings-acl-diagnostic-once.yml'
const PRODUCT_PATCH='1728133cecebb7c97cce460b923a3d8dbafe33a1551fd3ad6f38ace49e47a541'
export const EXTRACTION='907b8b82ef44433e00a584ca76d3db1079e7ed72106a6a1fe0a37805a0218970'
const sourcePins={
 'sessions.rs':['db42c8029e5c40b292d606f105ac04a4dade948c','6593d8e37779c03c53c55b960a0138e765983fe580e98f1f7b1c7f66395dbf3a'],
 'settings.rs':['898129a76601396d361b3b2f46923218b33f5888','d34d6750aa8b0676dd6044d187cdbfd54307266f1c18911ce2bd94d102636181'],
 'secrets.rs':['b3113d942de25dc86feea664a78950d66a66b6b3','1049f065cf5bdb4d65f9c50f726892474c2dbc9ccc5ec3d53d05a67bbc1aed76'],
}
const sha=b=>createHash('sha256').update(b).digest('hex')
const check=(condition,code)=>{if(!condition)throw Error('acl614-'+code)}
const hex40=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)
const hex64=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const runId=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)
const cmd=(exe,args,options={})=>execFileSync(exe,args,{stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:2*1024*1024,...options})
const git=(...args)=>cmd('git',args)
const line=(...args)=>git(...args).toString('utf8').trim()
export function admitEnv(e,event){
 check(e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_EVENT_NAME==='push','repository-event')
 check(e.GITHUB_REF===REF&&e.GITHUB_RUN_ATTEMPT==='1'&&runId(e.GITHUB_RUN_ID),'ref-run-attempt')
 check(e.SOURCE_SHA===H&&e.SOURCE_TREE===TREE&&hex40(e.GITHUB_SHA),'source-env')
 check(e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_OS==='Windows'&&e.RUNNER_ARCH==='X64','runner')
 check(event?.repository?.full_name===e.GITHUB_REPOSITORY&&event.ref===REF&&event.before===H&&event.after===e.GITHUB_SHA&&event.created===false&&event.deleted===false&&event.forced===false,'transition')
 check(hex64(e.DIAG_SCRIPT_SHA256)&&hex64(e.DIAG_RUST_SHA256),'pin-env')
}
export function workflowPins(text){
 const refs=text.match(/(?:refs\/heads\/)?dot\/proof-settings-acl-change-win-once\b/g)??[]
 return equal(refs,[BRANCH,REF])&&text.includes(`branches: [${BRANCH}]`)&&text.includes(`github.ref == '${REF}'`)&&text.includes(`github.event.before == '${H}'`)&&text.includes('github.run_attempt == \'1\'')&&text.includes('runs-on: windows-2022')&&text.includes(`SOURCE_SHA: ${H}`)&&text.includes(`SOURCE_TREE: ${TREE}`)&&text.includes(`node ${SCRIPT}`)
}
export function extractExact(bytes){
 check(sha(bytes)===sourcePins['sessions.rs'][1],'sessions-source-sha')
 const a=Buffer.from('pub(crate) fn harden_private_file('),b=Buffer.from('#[cfg(unix)]\npub(crate) fn sync_parent_directory')
 const start=bytes.indexOf(a),end=bytes.indexOf(b,start)
 check(start===22471&&end===34550&&bytes.indexOf(a,start+a.length)===-1&&bytes.indexOf(b,end+b.length)===-1,'extract-bounds')
 const fragment=bytes.subarray(start,end)
 check(fragment.length===12079&&sha(fragment)===EXTRACTION,'extract-sha')
 return fragment
}
async function admit(e){
 // The authenticated hosted branch and immutable Git objects are checked before
 // a compiler or owned test file is opened. No moving source ref is fetched.
 const event=JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8'));admitEnv(e,event)
 check(platform()==='win32'&&arch()==='x64'&&release().split('.').slice(0,3).join('.')==='10.0.20348','windows-server-2022')
 check(line('rev-parse','HEAD')===e.GITHUB_SHA&&line('show','-s','--format=%P','HEAD')===H,'proof-parent')
 check(line('rev-parse',H+'^{tree}')===TREE&&line('rev-parse',BASE+'^{tree}')===BASE_TREE&&line('cat-file','-p',H).split('\n').filter(v=>v.startsWith('parent ')).join('\n')==='parent '+BASE,'product-tree-parent')
 const diff=git('-c','color.ui=false','-c','diff.mnemonicPrefix=false','diff','--no-ext-diff','--no-textconv','--binary','--full-index','--no-renames',BASE,H)
 check(sha(diff)===PRODUCT_PATCH,'product-patch')
 check(line('diff','--no-renames','--name-status',H,'HEAD')===[SCRIPT,RUST,WORKFLOW].map(v=>'A\t'+v).join('\n'),'proof-scope')
 const pins=[ [SCRIPT,e.DIAG_SCRIPT_SHA256], [RUST,e.DIAG_RUST_SHA256] ]
 for(const [path,pin] of pins){check(sha(git('show','HEAD:'+path))===pin&&sha(await readFile(path))===pin,'proof-file-sha')}
 const wf=await readFile(WORKFLOW);check(equal(wf,git('show','HEAD:'+WORKFLOW))&&workflowPins(wf.toString('utf8')),'workflow-pins')
 const source={}
 for(const [name,[blob,pin]] of Object.entries(sourcePins)){
  const path='src-tauri/src/'+name,bytes=git('show',H+':'+path)
  check(line('rev-parse',H+':'+path)===blob&&sha(bytes)===pin,'source-'+name.slice(0,-3));source[name]=bytes
 }
 return extractExact(source['sessions.rs'])
}
const members=['dev','ino','size','mtimeNs','ctimeNs','birthtimeNs','mode','nlink','uid','gid','rdev','blksize','blocks']
const r3Members=['dev','ino','size','mtimeNs','ctimeNs']
const npath=p=>platform()==='win32'?p.replaceAll('\\','/').toLowerCase():p
const stats=s=>Object.fromEntries(members.map(k=>[k,String(s[k])]))
async function snapshot(path){
 const s=await lstat(path,{bigint:true});check(s.isFile()&&s.nlink===1n&&s.ino>0n&&s.size>0n&&s.size<=4096n,'regular-link-size')
 check(members.every(k=>typeof s[k]==='bigint'),'bigint-stat')
 check(npath(await realpath(path))===npath(path),'canonical-file')
 const bytes=await readFile(path),t=await lstat(path,{bigint:true})
 check(t.isFile()&&equal(stats(s),stats(t))&&bytes.length===Number(s.size)&&npath(await realpath(path))===npath(path),'snapshot-stable')
 return {stat:stats(s),bytes}
}
export function compare(before,after){
 const changed=members.filter(k=>before.stat[k]!==after.stat[k]);return {changed,r3Changed:changed.filter(k=>r3Members.includes(k)),bytesEqual:equal(before.bytes,after.bytes),modeBefore:Number(before.stat.mode).toString(8),modeAfter:Number(after.stat.mode).toString(8)}
}
function acl(line){
 const match=/^(true|false),([0-9]{1,5}),(true|false),(true|false),(true|false)$/.exec(line)
 check(match,'acl-shape');return {protected:match[1]==='true',aceCount:Number(match[2]),currentUser:match[3]==='true',system:match[4]==='true',administrators:match[5]==='true'}
}
const expectedAcl={protected:true,aceCount:3,currentUser:true,system:true,administrators:true}
export function parseHardenReceipt(output){
 // The test runner prefixes the first println; an explicit newline in Rust
 // makes both bounded ACL receipts independent of libtest's progress output.
 const take=k=>{const values=output.match(new RegExp('^ACL_'+k+'=([a-z0-9,]+)\\r?$','gm'))??[];check(values.length===1,'acl-receipt');return acl(values[0].trim().slice(k.length+5))}
 const before=take('BEFORE'),after=take('AFTER')
 check(equal(after,expectedAcl)&&/test result: ok\. 1 passed; 0 failed;/.test(output),'private-dacl')
 return {before,after}
}
function harden(exe,root){
 // Test harness contains exactly one test; never surface raw tool output or SID/path.
 let output;try{output=cmd(exe,['--exact','exact_private_file_hardening','--nocapture','--test-threads=1'],{env:{...process.env,OMP_ACL_DIAG_ROOT:root}}).toString('utf8')}catch{throw Error('acl614-native-harden')}
 return parseHardenReceipt(output)
}
async function controls(root){
 const p=join(root,'control.json'),q=join(root,'replacement.json');await writeFile(p,'AAAA',{flag:'wx'});const a=await snapshot(p)
 await delay(120);await writeFile(p,'BBBB');const b=await snapshot(p),content=compare(a,b)
 check(!content.bytesEqual&&a.stat.size===b.stat.size,'content-negative')
 await writeFile(q,'BBBB',{flag:'wx'});const q0=await snapshot(q);check(q0.stat.ino!==b.stat.ino,'replacement-distinct')
 await rename(q,p);const c=await snapshot(p),replacement=compare(b,c)
 check(replacement.bytesEqual&&c.stat.ino===q0.stat.ino&&replacement.r3Changed.includes('ino'),'replacement-negative')
 return {sameSizeContentChangeRefused:true,sameContentReplacementRefused:true,replacementChanged:replacement.r3Changed}
}
export async function execute(e=process.env){
 const result={status:'failed',product:H,tree:TREE,sourceExtraction:EXTRACTION,runId:runId(e.GITHUB_RUN_ID)?e.GITHUB_RUN_ID:null,attempt:e.GITHUB_RUN_ATTEMPT==='1'?1:null,proof:hex40(e.GITHUB_SHA)?e.GITHUB_SHA:null,sourceAdmitted:false,nativeWindows:false,productBuild:false,provider:false,cli:false,passes:[]};let root
 let stage='admission'
 try{
  const fragment=await admit(e);result.sourceAdmitted=true;result.os=release();result.node=process.versions.node
  stage='owned-root';const temp=await realpath(e.RUNNER_TEMP);root=await mkdtemp(join(temp,'omp-acl-diag-'));check(npath(await realpath(root))===npath(root)&&npath(dirname(root))===npath(temp),'root-canonical')
  stage='compiler';let vers;try{vers=cmd('rustc.exe',['--version','--verbose']).toString('utf8')}catch{throw Error('acl614-stock-rustc')}
  check(/^host: x86_64-pc-windows-msvc\r?$/m.test(vers),'rustc-target');const version=/^release: ([0-9.]+(?:-[a-z0-9.]+)?)\r?$/m.exec(vers);check(version,'rustc-version');result.rust=version[1]
  await writeFile(join(root,'product-hardening.rs'),fragment,{flag:'wx'});await writeFile(join(root,'probe.rs'),await readFile(RUST),{flag:'wx'})
  check(sha(await readFile(join(root,'product-hardening.rs')))===EXTRACTION,'compiled-source')
  const exe=join(root,'probe.exe');try{cmd('rustc.exe',['--edition=2021','--test',join(root,'probe.rs'),'-o',exe,'--color=never'],{cwd:root})}catch{throw Error('acl614-standalone-compile')}
  stage='fixture';const files=['settings.json','config.yml','roles.json','models.json','usage.json'].map(n=>join(root,n))
  for(const [i,p] of files.entries())await writeFile(p,`synthetic-${i}\n`,{flag:'wx'})
  const initial=await Promise.all(files.map(snapshot)),names=(await readdir(root)).sort();let prior=initial
  for(let n=1;n<=2;n++){
   stage='native-hardening-'+n;await delay(120);const receipt=harden(exe,root);result.nativeWindows=true;const next=await Promise.all(files.map(snapshot))
   const settings=compare(prior[0],next[0]),siblings=next.slice(1).map((v,i)=>compare(initial[i+1],v))
   const siblingsUnchanged=siblings.every(v=>v.bytesEqual&&v.changed.length===0),entriesUnchanged=equal((await readdir(root)).sort(),names)
   result.passes.push({pass:n,acl:receipt,settings,unchangedSiblingCount:siblings.filter(v=>v.bytesEqual&&v.changed.length===0).length,entriesUnchanged})
   check(siblingsUnchanged&&entriesUnchanged,'unrelated-fixtures')
   check(settings.bytesEqual&&!settings.r3Changed.some(k=>k!=='ctimeNs'),'identity-or-bytes')
   if(n===2)check(equal(receipt.before,expectedAcl),'repeat-private-acl')
   prior=next
  }
  stage='negative-controls';result.controls=await controls(root)
  result.classification=result.passes.map(p=>p.settings.r3Changed.length===0?'r3-stamp-unchanged':p.settings.r3Changed.length===1&&p.settings.r3Changed[0]==='ctimeNs'?'r3-ctime-only':'r3-other-change')
  result.status='passed'
 }catch(err){result.failure=/^acl614-[a-z0-9-]{1,60}$/.test(err?.message??'')?err.message:'acl614-'+stage;result.stage=stage}
 finally{if(root){try{await rm(root,{recursive:true,force:true});result.ownedTempRemoved=true}catch{result.status='failed';result.failure??='acl614-cleanup';result.ownedTempRemoved=false}}}
 return result
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const result=await execute();console.log(JSON.stringify(result));if(result.status!=='passed')process.exitCode=1}
