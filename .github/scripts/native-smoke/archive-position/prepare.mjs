// Materialize only narrowed, hash-pinned prior test helpers in RUNNER_TEMP.
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdir,lstat,readFile,realpath,readdir,writeFile} from 'node:fs/promises'
import {join,dirname,basename} from 'node:path'
import {fileURLToPath} from 'node:url'
import {HEAD,admission,need} from './rail-contract.mjs'
const W='83148a7774c32e6b07948873b9f2d62e20135117',base='.github/scripts/native-smoke/',prev=base+'project-search/'
const env=process.env,here=dirname(fileURLToPath(import.meta.url))
need(admission(env,JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'))),'hosted-only')
const verify=process.argv[2]==='--verify';need(process.argv.length===(verify?3:2),'prepare-args')
const sha=b=>createHash('sha256').update(b).digest('hex')
const git=(...args)=>execFileSync('git',args,{stdio:['ignore','pipe','ignore'],timeout:10000,maxBuffer:1024*1024})
need(git('rev-parse',W+'^{commit}').toString().trim()===W,'helper-source')
const temp=await realpath(env.RUNNER_TEMP),root=join(temp,'omp-archive-code'),native=join(root,'native-smoke'),dir=join(native,'project-search')
const pins={
  "host.mjs": "12cd3a59989d0f2d76594d8818a16a78894a7fb5bd25b77edbf9acfa5a6838c6",
  "profile.mjs": "1e6f38af2c81db2cb66281e49fd80d55c518f51a4dd54738a2fe625480a6d22a",
  "actors.mjs": "29895e5d96aee8b320513a0fa7231521df15ae178b91277c63240f67851fe692",
  "windows-actors.mjs": "fefaa8421d83c3c3f306c95dba7c2ebca18521825a1284ff339eada9fc4649e4",
  "contract.mjs": "de5528ef79618fcfd42ec4f0feaba9b0d37bca18fa642c5719e030e621392cd3",
  "windows-runtime.ps1": "9b9fd16819b39703a35f27ec3176eadabbb15d32f8e5523f3d5d1ce7da37ab59",
  "workset-known-folder-probe.cs": "a93d726f8e69109ae651c09d7b98bac00b38a94f13437add42672d10362a9d20"
}
const basePins={'host.mjs':'4cf3856cec6eafe9463a793e544adbe19e171b2e956df147a4d0b7e790bfbccc',
 'transport-diagnostics.mjs':'7066abee2126aa57f90d89704f88adf034f3edeaacd0978bfb7677037230450f','evidence.mjs':'f559367c5a80d40487d68a15803cc70e1aa6ac97184b848533cfba98327beacb'}
const hostDelta=[
  [
    "chord==='CtrlShiftP'?'P':chord==='ShiftTab'?'Tab':chord",
    "chord==='CtrlShiftP'?'P':chord==='CtrlB'?'B':chord==='ShiftTab'?'Tab':chord"
  ],
  [
    "{Enter:13,Escape:27,Tab:9,End:35,ArrowDown:40,ArrowUp:38,P:80}",
    "{Enter:13,Escape:27,Tab:9,End:35,PageDown:34,ArrowDown:40,ArrowUp:38,P:80,B:66}"
  ],
  [
    "k==='P'?'KeyP':k",
    "k==='P'?'KeyP':k==='B'?'KeyB':k"
  ],
  [
    "chord==='CtrlShiftP'?10:chord==='ShiftTab'?8:0",
    "chord==='CtrlShiftP'?10:chord==='CtrlB'?2:chord==='ShiftTab'?8:0"
  ],
  [
    "End:'End',ArrowDown:'Down',ArrowUp:'Up',CtrlShiftP:'ctrl+shift+p'",
    "End:'End',PageDown:'Page_Down',ArrowDown:'Down',ArrowUp:'Up',CtrlShiftP:'ctrl+shift+p',CtrlB:'ctrl+b'"
  ]
]
const windowsDelta=[
  [
    "refs/heads/dot/proof-project-message-search-native-once",
    "refs/heads/dot/proof-archive-reading-position-native-once"
  ],
  [
    "omp-project-search-wv2-",
    "omp-archive-wv2-"
  ],
  [
    "& node .github/scripts/native-smoke/project-search/run.mjs",
    "& node (Join-Path $PSScriptRoot 'rail-run.mjs')"
  ]
]
function replaceExact(b,changes,expected){
 let s=b.toString('utf8');need(Buffer.from(s).equals(b),'helper-encoding')
 for(const [a,v] of changes){need(s.split(a).length===2,'helper-delta');s=s.replace(a,v)}
 const out=Buffer.from(s);need(sha(out)===expected,'helper-postimage');return out
}
function source(ref,path,pin){
 const b=git('show',ref+':'+path);need(sha(b)===pin,'helper-pin');return b
}
async function stage(p,b){
 if(!verify)await writeFile(p,b,{flag:'wx',mode:0o600})
 const m=await lstat(p);need(m.isFile()&&!m.isSymbolicLink()&&m.nlink===1&&m.size===b.length&&(await readFile(p)).equals(b),'helper-stage')
}
async function checkedDir(p){if(!verify)await mkdir(p,{mode:0o700});const m=await lstat(p);need(m.isDirectory()&&!m.isSymbolicLink()&&(await realpath(p))===p,'helper-stage')}
for(const p of [root,native,dir])await checkedDir(p)
for(const [n,p] of Object.entries(basePins))await stage(join(native,n),source(HEAD,base+n,p))
for(const [n,p] of Object.entries(pins)){
 let b=source(W,prev+n,p)
 if(n==='host.mjs')b=replaceExact(b,hostDelta,'4fc1ef06a2065cb5b373317b851735fa606dde20974d6607d1e3a61ec5c169bc')
 if(n==='windows-runtime.ps1')b=replaceExact(b,windowsDelta,'d8309290da1ac2e24417addae7f2b8d50d198d34bfc94588e974951d09031b94')
 await stage(join(dir,n),b)
}
for(const n of ['rail-contract.mjs','rail-run.mjs','rail-publish.mjs'])await stage(join(dir,n),await readFile(join(here,n)))
const exact=(a,b)=>a.slice().sort().join('|')===b.slice().sort().join('|')
need(exact(await readdir(root),['native-smoke'])&&exact(await readdir(native),[...Object.keys(basePins),'project-search'])&&
 exact(await readdir(dir),[...Object.keys(pins),'rail-contract.mjs','rail-run.mjs','rail-publish.mjs']),'helper-stage')
console.log(verify?'Pinned witness helpers unchanged.':'Pinned witness helpers staged.')
