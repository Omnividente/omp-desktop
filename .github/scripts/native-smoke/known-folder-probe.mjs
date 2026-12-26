// Standalone Windows resolver discriminator for V5's SettingsRecoveryScreen:path.
// No Desktop/OMP launch, no network, no normal-profile writes, no ACL changes.
import {spawnSync,execFileSync} from "node:child_process"
import {mkdir,mkdtemp,lstat,realpath,writeFile} from "node:fs/promises"
import {join,relative,isAbsolute,sep} from "node:path"
const H="274fdcd137aa1e19ae8b9d4489ebef925cf09737",T="16156fd24c99b9cb1970fead3a2fbec74051b76b",BR="refs/heads/dot/proof-live-effort-windows-known-folder-v1-once"
const e=process.env, checked=b=>{if(!b)throw Error("diagnostic-control")}
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:5000}).trim()
checked(process.platform==="win32"&&e.GITHUB_ACTIONS==="true"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.RUNNER_OS==="Windows"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA))
checked(git("rev-parse","HEAD")===e.GITHUB_SHA&&git("show","-s","--format=%P","HEAD")===H&&git("rev-parse",H+"^{tree}")===T)
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"known-folder-evidence")
await mkdir(out,{mode:0o700})
const r={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,status:"running",scope:"known-folder-resolver-only",desktopOrOmpExecuted:false,ordinaryProfileWritesRequested:false,created:[]}
const elapsed=start=>Math.min(60000,Math.max(0,Math.round(performance.now()-start)))
const pathClassSet=["unresolved","invalid","fixture-expected","ordinary-host","fixture-other","outside"]
const folderNames=["roaming","local","profile"]
const keys=(obj,expected)=>obj!==null&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).sort().join("|")===expected.slice().sort().join("|")
function validateSample(v){
 checked(keys(v,["hresult","pathClass","exists","reparse"])&&Number.isInteger(v.hresult)&&v.hresult>=-2147483648&&v.hresult<=2147483647&&pathClassSet.includes(v.pathClass))
 if(v.hresult!==0)checked(v.pathClass==="unresolved"&&v.exists===null&&v.reparse===null)
 if(["fixture-expected","ordinary-host"].includes(v.pathClass)){
  checked(v.hresult===0&&typeof v.exists==="boolean")
  checked(v.pathClass==="fixture-expected"&&v.exists?typeof v.reparse==="boolean":v.reparse===null)
 }else checked(v.exists===null&&v.reparse===null)
 return {hresult:v.hresult,pathClass:v.pathClass,exists:v.exists,reparse:v.reparse}
}
function validateSnapshot(s){
 checked(keys(s,folderNames))
 return Object.fromEntries(folderNames.map(n=>{
  checked(keys(s[n],["verified","dontVerify"]))
  return [n,{verified:validateSample(s[n].verified),dontVerify:validateSample(s[n].dontVerify)}]
 }))
}
function missingFixture(f){
 return f.verified.hresult!==0&&f.verified.pathClass==="unresolved"&&f.dontVerify.hresult===0&&f.dontVerify.pathClass==="fixture-expected"&&f.dontVerify.exists===false
}
function restoredFixture(f){
 return [f.verified,f.dontVerify].every(v=>v.hresult===0&&v.pathClass==="fixture-expected"&&v.exists===true&&v.reparse===false)
}
function resolveOutcome(before,after,created){
 if(created.length){
  if(!after||created.some(n=>!restoredFixture(after[n])))return "synthetic-create-did-not-prove-repair"
  return created.includes("roaming")?"missing-synthetic-roaming-confirmed":"missing-synthetic-local-only-confirmed"
 }
 const a=before.roaming
 if([a.verified,a.dontVerify].every(v=>v.hresult===0&&v.pathClass==="ordinary-host"&&v.exists===true))return "ordinary-roaming-resolved"
 if(a.verified.hresult!==0)return "roaming-resolution-failed-other-cause"
 if(a.verified.pathClass==="fixture-expected")return "synthetic-roaming-resolved-before-create"
 return "other-resolution"
}
function boundedChild(file,args,options,maxBuffer){
 const start=performance.now()
 const x=spawnSync(file,args,{...options,stdio:["ignore","pipe","pipe"],windowsHide:true,maxBuffer,timeout:30000})
 const outcome=x.error?(x.error.code==="ETIMEDOUT"?"timeout":x.error.code==="ENOBUFS"?"output-limit":"spawn-error"):x.signal!==null?"signaled":x.status===0?"exited":"nonzero"
 const receipt={outcome,exitCode:Number.isSafeInteger(x.status)&&x.status>=0&&x.status<=255?x.status:null,elapsedMs:elapsed(start),stdoutBytes:Buffer.isBuffer(x.stdout)?Math.min(x.stdout.length,maxBuffer+1):null,stderrBytes:Buffer.isBuffer(x.stderr)?Math.min(x.stderr.length,maxBuffer+1):null}
 return {x,receipt}
}
async function absent(p){try{await lstat(p)}catch(err){if(err.code==="ENOENT")return;throw err}throw Error("unexpected-existing")}
const same=(a,b)=>a.toLowerCase()===b.toLowerCase()
const inside=(root,p)=>{const a=relative(root,p);return a!==""&&a!==".."&&!a.startsWith(".."+sep)&&!isAbsolute(a)}
async function ownDir(root,p){
 checked(inside(root,p));const st=await lstat(p)
 checked(st.isDirectory()&&!st.isSymbolicLink()&&same(await realpath(p),p))
}
let phase="host-admission"
try{
 // This is the exact parent-host check from V4, retained for comparison,
 // not used as a substitute for the fresh child token/flags/env resolver.
 const parent=boundedChild("pwsh.exe",["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"],{},4096)
 r.parent=parent.receipt;checked(parent.receipt.outcome==="exited")
 const f=JSON.parse(parent.x.stdout.toString("utf8"))
 checked(keys(f,["Roaming","Home","Local"])&&["Roaming","Home","Local"].every(k=>typeof f[k]==="string"&&isAbsolute(f[k]))&&f.Home===e.USERPROFILE&&f.Local===e.LOCALAPPDATA&&f.Roaming===e.APPDATA)
 const protectedPaths=[join(f.Roaming,"com.ompdesk.desktop"),join(f.Local,"com.ompdesk.desktop"),join(f.Home,".omp"),join(f.Home,".codex")]
 for(const p of protectedPaths)await absent(p)
 phase="fixture"
 const root=await mkdtemp(join(temp,"effort-native-")),p=n=>join(root,n)
 for(const n of ["workspace","daemon","home","tmp","config","data","cache","codex","control"])await mkdir(p(n),{mode:0o700})
 const home=p("home"),match=home.match(/^([A-Za-z]:)(\\.*)$/);checked(match)
 const workspace=await realpath(p("workspace")),agent=p("home/.omp/agent"),sessions=join(agent,"sessions")
 await mkdir(sessions,{recursive:true,mode:0o700});await mkdir(join(agent,"extensions"),{mode:0o700});await mkdir(join(agent,"terminal-sessions"),{mode:0o700})
 // Exact V4 Windows launch environment, apart from OMP binary not being
 // fetched/executed (the value itself is the same). No registry/profile redirect.
 const keyList=["SystemRoot","WINDIR","COMSPEC","SYSTEMDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432","PATHEXT","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","USERNAME","USERPROFILE","APPDATA","LOCALAPPDATA","HOMEDRIVE","HOMEPATH"]
 const appEnv={...Object.fromEntries(keyList.filter(k=>e[k]).map(k=>[k,e[k]])),PATH:e.SystemRoot+"\\System32;"+e.SystemRoot,HOME:home,TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),OMP_EXECUTABLE:join(e.RUNNER_TEMP,"omp.exe"),PI_CODING_AGENT_DIR:agent,CODEX_HOME:p("codex"),HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",OMP_OFFLINE:"1",OMP_SKIP_SETUP:"1",OMP_DAEMON_DIR:p("daemon"),OMP_DAEMON_IDLE_GRACE_MS:"1000",PI_NO_TITLE:"1",OTEL_SDK_DISABLED:"true",AWS_EC2_METADATA_DISABLED:"true",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",NO_UPDATE_NOTIFIER:"1",USERPROFILE:home,HOMEDRIVE:match[1],HOMEPATH:match[2]}
 r.fixtureEnvironment="v4-windows"
 const appData=join(home,"AppData"),expected={roaming:join(appData,"Roaming"),local:join(appData,"Local")}
 await ownDir(root,home);await absent(appData)
 phase="compiler"
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),exe=p("known-folder-probe.exe")
 checked((await lstat(csc)).isFile());await absent(exe)
 const source=await realpath(".github/scripts/native-smoke/known-folder-probe.cs")
 // Compiler-only profile: prevent compiler startup from creating any folder
 // in the exact missing-AppData specimen or ordinary user profile.
 const compilerHome=p("compiler-home"),compilerMatch=compilerHome.match(/^([A-Za-z]:)(\\.*)$/);checked(compilerMatch)
 const compilerRoaming=join(compilerHome,"AppData","Roaming"),compilerLocal=join(compilerHome,"AppData","Local")
 await mkdir(compilerRoaming,{recursive:true,mode:0o700});await mkdir(compilerLocal,{mode:0o700})
 const compilerEnv={...appEnv,HOME:compilerHome,USERPROFILE:compilerHome,HOMEDRIVE:compilerMatch[1],HOMEPATH:compilerMatch[2],APPDATA:compilerRoaming,LOCALAPPDATA:compilerLocal}
 const compile=boundedChild(csc,["/nologo","/target:exe","/platform:x64","/out:"+exe,source],{cwd:root,env:compilerEnv},4096)
 r.compiler=compile.receipt;checked(compile.receipt.outcome==="exited"&&(await lstat(exe)).isFile());await ownDir(root,home);await absent(appData)
 // Fresh processes; V4 Desktop's current working directory was the fixture root.
 // A direct API call with token=NULL, flags=0 is the locked dirs-sys path.
 function probe(key){
  const {x,receipt}=boundedChild(exe,[root,home,f.Roaming,f.Local,f.Home],{cwd:root,env:appEnv},4096)
  r[key]={receipt}
  checked(receipt.outcome==="exited"&&receipt.stderrBytes===0)
  r[key].folders=validateSnapshot(JSON.parse(x.stdout.toString("utf8")))
  return r[key]
 }
 phase="before"
 r.before=probe("before")
 const missing=["roaming","local"].filter(n=>missingFixture(r.before.folders[n]))
 if(missing.length){
  phase="owned-temp-create"
  // No path from Windows is used to write. Only exact, locally constructed,
  // confirmed-missing paths within our new root, never the ordinary AppData.
  await ownDir(root,home);await absent(appData)
  await mkdir(appData,{mode:0o700});await ownDir(root,appData)
  for(const n of missing){await absent(expected[n]);await mkdir(expected[n],{mode:0o700});await ownDir(root,expected[n]);r.created.push(n)}
  phase="after";r.after=probe("after")
 }
 phase="post-admission"
 for(const p of protectedPaths)await absent(p)
 r.ordinaryProtectedPathsAbsent=true
 r.outcome=resolveOutcome(r.before.folders,r.after?.folders,r.created)
 r.status="completed"
}catch{r.status="diagnostic-failed";r.failure=phase;process.exitCode=1}
finally{
 await writeFile(join(out,"known-folder-result.json"),JSON.stringify(r,null,2),{flag:"wx",mode:0o600})
 console.log("Windows known-folder discriminator: "+r.status+(r.outcome?" "+r.outcome:""))
}
