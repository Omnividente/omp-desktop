import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile,open,link,unlink} from "node:fs/promises"
import {basename,join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./workset-host.mjs"
const H="ffb248f08cbca1f33e8ae181366bd24bae796665",T="6dccabdefbe4902268b4fdf27d7dc45eebe5ca4f",BR="refs/heads/dot/proof-named-worksets-cold-r4-once",e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},sha=b=>createHash("sha256").update(b).digest("hex")
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&(windows?e.RUNNER_OS==="Windows":process.platform==="linux"&&e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"named-worksets-")),p=n=>join(root,n),ctl=p("control")
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"synthetic-offline-pty-compat-19.8.13",stages:[],boots:[],instances:[],states:[],captions:[],actions:[],screenshots:[]}
const HKEY="omp-desktop:saved-work-tabs-v2",NKEY="omp-desktop:saved-work-sets-v1",sharedId="019b2467-5e00-7000-8000-000000000627",titleA="Fixture Alpha 17",titleB="Fixture Bravo 29",unavailable="The session history is unavailable or has changed."
const LEASE_MAX=64*1024,witnessStarted=Date.now(),line=v=>JSON.stringify(v)+"\n",keyPath=s=>windows?s.replaceAll("\\","/").replace(/^\/\/\?\//,"").toLowerCase():s
const hashFile=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
let phase="identity",host,receiver,exe,settings,settingsBaseline,settingsBytes,settingsShape,appEnv,ordinaryHome,ordinaryProtectedPaths=[],rows,parked=false,legacyRaw=null,namedRaw=null,otherStore=null,legacyEntries=null,allInstances=[],alive=[],epoch=0
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const f=join(out,"named-worksets-cold.json"),tmp=f+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,f)}
async function mark(s){phase=s;result.stages.push(s);await checkpoint()}
const absent=async q=>{try{await lstat(q)}catch(x){if(x.code==="ENOENT")return;throw x}throw Error("unexpected-file")}
const ordered=v=>Array.isArray(v)?v.map(ordered):v!==null&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])])):v
const command=(file,args,opts={})=>execFileSync(file,args,{timeout:10000,maxBuffer:65536,encoding:"utf8",stdio:["ignore","pipe","ignore"],...opts})
// W1a actual Windows probe proved flags=0 requires existing owned AppData.
const ownedInside=(parent,path)=>{const r=relative(parent,path);return r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r)}
async function ownDir(path){
 checked(ownedInside(root,path),"fixture-dir-scope");const st=await lstat(path)
 checked(st.isDirectory()&&!st.isSymbolicLink()&&keyPath(await realpath(path))===keyPath(path),"fixture-dir-identity")
 const value=Buffer.from(path).toString("base64")
 checked(ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==="plain","fixture-dir-reparse")
}
async function checkOrdinary(){for(const path of ordinaryProtectedPaths)await absent(path)}
function boundedChild(file,args,env){
 const max=4096,x=spawnSync(file,args,{cwd:root,env,stdio:["ignore","pipe","pipe"],windowsHide:true,maxBuffer:max,timeout:30000})
 const outcome=x.error?(x.error.code==="ETIMEDOUT"?"timeout":x.error.code==="ENOBUFS"?"output-limit":"spawn-error"):x.signal!==null?"signaled":x.status===0?"exited":"nonzero"
 return {x,receipt:{outcome,exitCode:Number.isSafeInteger(x.status)&&x.status>=0&&x.status<=255?x.status:null,stdoutBytes:Buffer.isBuffer(x.stdout)?Math.min(x.stdout.length,max+1):null,stderrBytes:Buffer.isBuffer(x.stderr)?Math.min(x.stderr.length,max+1):null}}
}
function validateKnownFolders(value){
 const keys=(obj,expected)=>obj!==null&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).sort().join("|")===expected.slice().sort().join("|")
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 checked(keys(value,["roaming","local","profile"]),"known-folder-shape")
 const out={}
 for(const name of ["roaming","local","profile"]){
  const pair=value[name];checked(keys(pair,["verified","dontVerify"]),"known-folder-shape")
  for(const sample of [pair.verified,pair.dontVerify]){
   checked(keys(sample,Object.keys(fixture)),"known-folder-shape")
   if(name==="profile"&&sample.pathClass==="ordinary-host")assert.deepEqual(sample,ordinary)
   else assert.deepEqual(sample,fixture)
  }
  assert.deepEqual(pair.verified,pair.dontVerify);out[name]={verified:{...pair.verified},dontVerify:{...pair.dontVerify}}
 }
 return out
}
async function windowsFixtureConfig(f){
 ordinaryHome=f.Home;ordinaryProtectedPaths=[join(f.Roaming,"com.ompdesk.desktop"),join(f.Local,"com.ompdesk.desktop"),join(f.Home,".omp"),join(f.Home,".codex")]
 await checkOrdinary()
 const home=p("home"),match=home.match(/^([A-Za-z]:)(\\.*)$/);checked(match,"fixture-home")
 const appData=join(home,"AppData"),roaming=join(appData,"Roaming"),local=join(appData,"Local")
 await ownDir(home);await absent(appData)
 await mkdir(appData,{mode:0o700});await ownDir(appData)
 for(const dir of [roaming,local]){await absent(dir);await mkdir(dir,{mode:0o700});await ownDir(dir)}
 Object.assign(appEnv,{HOME:home,USERPROFILE:home,HOMEDRIVE:match[1],HOMEPATH:match[2],APPDATA:roaming,LOCALAPPDATA:local})
 // Byte-identical W1a C# resolver; compile under separate disposable HOME
 // so neither ordinary host nor the actual fixture profile receives compiler files.
 await partition("windows-folder-compiler");result.knownFolders={}
 const compilerHome=p("compiler-home"),cm=compilerHome.match(/^([A-Za-z]:)(\\.*)$/);checked(cm,"compiler-home")
 const compilerRoaming=join(compilerHome,"AppData","Roaming"),compilerLocal=join(compilerHome,"AppData","Local")
 await absent(compilerHome);await mkdir(compilerRoaming,{recursive:true,mode:0o700});await mkdir(compilerLocal,{mode:0o700})
 for(const dir of [compilerHome,join(compilerHome,"AppData"),compilerRoaming,compilerLocal])await ownDir(dir)
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),probe=p("workset-known-folder-probe.exe"),source=await realpath(".github/scripts/native-smoke/workset-known-folder-probe.cs")
 checked((await lstat(csc)).isFile(),"known-folder-compiler");await absent(probe)
 const compilerEnv={...appEnv,HOME:compilerHome,USERPROFILE:compilerHome,HOMEDRIVE:cm[1],HOMEPATH:cm[2],APPDATA:compilerRoaming,LOCALAPPDATA:compilerLocal}
 const compile=boundedChild(csc,["/nologo","/target:exe","/platform:x64","/out:"+probe,source],compilerEnv)
 result.knownFolders.compiler=compile.receipt;await checkpoint()
 checked(compile.receipt.outcome==="exited"&&compile.receipt.exitCode===0&&compile.receipt.stderrBytes===0&&(await lstat(probe)).isFile(),"known-folder-compiler")
 for(const dir of [home,appData,roaming,local])await ownDir(dir)
 await checkOrdinary()
 // Only use our locally constructed Roaming path IF this fresh child under
 // the exact Desktop launch environment proves both flags0 and DONT_VERIFY.
 // Profile KnownFolder may remain ordinary host: no global redirect claim.
 await partition("windows-folder-resolver")
 const resolver=boundedChild(probe,[root,home,f.Roaming,f.Local,f.Home],appEnv)
 result.knownFolders.resolver=resolver.receipt;await checkpoint()
 checked(resolver.receipt.outcome==="exited"&&resolver.receipt.exitCode===0&&resolver.receipt.stderrBytes===0,"known-folder-resolver")
 result.knownFolders.folders=validateKnownFolders(JSON.parse(resolver.x.stdout.toString("utf8")));await checkpoint()
 await checkOrdinary();return roaming
}
async function seed(){
 for(const n of ["workspace","workbench","sessions","agent","home","tmp","config","data","cache","codex","control","quarantine"])await mkdir(p(n),{mode:0o700})
 const keys=windows?"SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH":"DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME"
 appEnv={...Object.fromEntries(keys.split(" ").filter(k=>e[k]).map(k=>[k,e[k]])),PATH:windows?e.SystemRoot+"\\System32;"+e.SystemRoot:"/usr/bin:/bin",HOME:p("home"),TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),PI_CODING_AGENT_DIR:p("agent"),CODEX_HOME:p("codex"),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost"}
 let config=p("config")
 if(windows){
  const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"))
  checked(Object.keys(f).sort().join("|")==="Home|Local|Roaming"&&["Home","Local","Roaming"].every(k=>typeof f[k]==="string"&&isAbsolute(f[k]))&&f.Home===e.USERPROFILE&&f.Local===e.LOCALAPPDATA&&f.Roaming===e.APPDATA,"known-folders")
  config=await windowsFixtureConfig(f)
 }else{ordinaryHome=e.HOME;checked(!!ordinaryHome,"host-home");ordinaryProtectedPaths=[join(ordinaryHome,".omp"),join(ordinaryHome,".codex"),join(e.XDG_CONFIG_HOME||join(ordinaryHome,".config"),"com.ompdesk.desktop"),join(e.XDG_DATA_HOME||join(ordinaryHome,".local","share"),"com.ompdesk.desktop")];Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp"),GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LANG:"C.UTF-8",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})}
 await checkOrdinary()
 const workspace=await realpath(p("workspace")),workbench=await realpath(p("workbench")),sessions=await realpath(p("sessions"))
 const app=join(config,"com.ompdesk.desktop");await absent(app);await mkdir(app,{mode:0o700});if(windows)await ownDir(app);settings=join(app,"settings.json")
 rows=[{key:"A",file:"a1.jsonl",cwd:workspace,title:titleA,createdAt:"2026-12-15T19:00:00.000Z"},{key:"B",file:"b1.jsonl",cwd:workbench,title:titleB,createdAt:"2026-12-15T18:59:00.000Z"}]
 for(const row of rows){
   row.path=join(sessions,row.file);row.leasePath=row.path+".omp-desktop.lock";row.stagePath=p(join("quarantine",row.file))
   const stamp=row.createdAt,header={type:"session",version:3,id:sharedId,timestamp:stamp,cwd:row.cwd,title:row.title,titleSource:"user"}
   const msg={type:"message",id:"msg-"+row.key,parentId:null,timestamp:stamp,message:{role:"user",timestamp:Date.parse(stamp),content:[{type:"text",text:row.title}]}}
   row.bytes=Buffer.from(line(header)+line(msg));await write(row.path,row.bytes);row.identity=await fileIdentity(row.path);row.leaseIdentity=null;row.leaseActive=null
 }
 settingsBaseline={ompExecutable:receiver,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace,workbench],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:14,providerEnvKeys:[]}
 await write(settings,JSON.stringify(settingsBaseline,null,2))
 const stamps=await nativeStamps(rows.map(x=>x.path));checked(stamps[0]!==stamps[1],"distinct-native-generations");rows.forEach((row,i)=>row.stamp=stamps[i])
 result.fixture=rows.map(r=>({key:r.key,id:sharedId,createdAt:r.createdAt,pathDigest:sha(keyPath(r.path)),cwdDigest:sha(keyPath(r.cwd)),stamp:r.stamp,journalDigest:sha(r.bytes),journalBytes:r.bytes.length}))
}
async function checkSettings(workspace,reset=false){
 const bytes=await readFile(settings),v=JSON.parse(bytes.toString("utf8")),expected=rows.find(x=>x.key===workspace).cwd
 checked(typeof v.lastWorkspace==="string"&&keyPath(v.lastWorkspace)===keyPath(expected),"settings-workspace")
 assert.deepEqual({...v,lastWorkspace:expected},{...settingsBaseline,lastWorkspace:expected})
 if(reset||settingsBytes===undefined)settingsBytes=bytes;else assert.deepEqual(bytes,settingsBytes)
 const shape=sha(JSON.stringify(ordered({...v,lastWorkspace:null})));if(settingsShape===undefined)settingsShape=shape;else assert.equal(shape,settingsShape)
 return sha(bytes)
}
async function partition(s){phase=s;await checkpoint()}
const metadataKinds=["version","config","config-path","config-text","model-refresh","models","usage","update","agents-unpack"],requiredMetadata=["version","config","config-path","config-text","model-refresh","usage","agents-unpack"]
async function metadata(partial=false){
 let raw
 try{raw=await readFile(join(ctl,"metadata"),"utf8")}catch(x){if(x.code==="ENOENT"&&partial)return false;throw x}
 if(!raw.endsWith("\n")&&partial)return false
 checked(raw.length<=4096&&raw.endsWith("\n"),"metadata-format");const calls=raw.slice(0,-1).split("\n");checked(calls.every(x=>metadataKinds.includes(x)),"metadata-kind")
 return Object.fromEntries([...new Set(calls)].sort().map(k=>[k,calls.filter(x=>x===k).length]))
}
async function checkNoDenied(){
 const names=await readdir(ctl);const denied=names.filter(x=>x.startsWith("denied-"))
 if(denied.length){const kinds=["unknown-metadata","config-path","config-text-env","unpack-target","pty-env","pty-args","pty-target","pty-cwd","pty-timeout","raw-mode","pty-size","control-stage","pty-input"],counts={},controls=[];for(const n of denied.slice(0,16)){const f=join(ctl,n),s=await lstat(f);let k="unclassified";if(s.isFile()&&s.size<=64){const value=await readFile(f,"utf8");if(kinds.includes(value))k=value;else{const m=/^(control-stage|pty-input):(finish|calibrate-z|calibrate-enter):(missing|metadata|nonregular|reparse|size-zero|size-one|size-over|read|bytes|remove)$/.exec(value);if(m&&((m[1]==="control-stage")===!m[2].startsWith("calibrate-"))){k=m[1];controls.push({stage:m[2],problem:m[3]})}}}counts[k]=(counts[k]??0)+1}result.denials={total:denied.length,kinds:counts,controls};throw Error("receiver-denied")}
 return names
}
function firstDifference(expected,actual){
 const length=Math.min(expected.length,actual.length)
 for(let i=0;i<length;i++)if(expected[i]!==actual[i])return i
 return expected.length===actual.length?null:length
}
function validateLeaseOwner(value,pid,expectedPath,isWindows,started,now){
 checked(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join("|")==="acquiredAt|desktopPid|desktopStartedAt|ownerToken|purpose|sessionPath","lease-owner-shape")
 checked(value.desktopPid===pid&&Number.isSafeInteger(pid)&&pid>0&&pid<=0xffffffff&&value.purpose==="resume","lease-owner-pid-purpose")
 checked(typeof value.desktopStartedAt==="string"&&/^\d{13}$/.test(value.desktopStartedAt)&&typeof value.acquiredAt==="string"&&/^\d{13}$/.test(value.acquiredAt),"lease-owner-time")
 const birth=Number(value.desktopStartedAt),acquired=Number(value.acquiredAt)
 checked(birth>=started-1000&&birth<=acquired&&acquired<=now+1000,"lease-owner-time")
 checked(typeof value.ownerToken==="string"&&new RegExp("^"+pid+"-"+value.desktopStartedAt+"-[0-9a-f]{32}$").test(value.ownerToken),"lease-owner-shape")
 checked(typeof value.sessionPath==="string","lease-owner-path")
 let ownerPath=value.sessionPath
 if(isWindows&&ownerPath.startsWith("\\\\?\\"))ownerPath=ownerPath.slice(4)
 const pathKey=x=>isWindows?x.replaceAll("\\","/").toLowerCase():x
 checked((!isWindows||/^[A-Za-z]:[\\/]/.test(ownerPath))&&pathKey(ownerPath)===pathKey(expectedPath),"lease-owner-path")
 // Never return the owner token, timestamp, literal path, or raw metadata.
 return {metadataRead:"verified",ownerPid:pid,sessionPathMatches:true,purpose:"resume"}
}
async function boundedBytes(path,max){
 const file=await open(path,"r")
 try{
  const {size}=await file.stat();checked(Number.isSafeInteger(size)&&size>=0&&size<=max,"journal-read-bound")
  const data=Buffer.alloc(size);let offset=0
  while(offset<size){const {bytesRead}=await file.read(data,offset,size-offset,offset);checked(bytesRead>0,"journal-short-read");offset+=bytesRead}
  checked((await file.stat()).size===size,"journal-size-changed");return data
 }finally{await file.close()}
}
async function assertNonReparse(path){
 if(windows){const value=Buffer.from(path).toString("base64");checked(ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==="plain","session-reparse")}
}
async function activeLeaseBytes(path,expectedSize){
 if(!windows)return {data:await boundedBytes(path,LEASE_MAX)}
 // Ordinary read only, shared open; never attempt an OS lock/unlock, ACL
 // change, privilege or unprotected token read. Windows byte-range locks
 // may forbid reads of active metadata; admit ONLY exact HRESULT 32/33.
 const value=Buffer.from(path).toString("base64")
 const reply=ps(`$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${value}'));try {
  $f=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try {$n=$f.Length;if($n -ne ${expectedSize} -or $n -le 0 -or $n -gt 65536){'size-changed';return};$b=New-Object byte[] ([int]$n);$o=0;while($o -lt $b.Length){$r=$f.Read($b,$o,$b.Length-$o);if($r -le 0){'short-read';return};$o+=$r};if($f.Length -ne $n){'size-changed';return};'data:'+ [Convert]::ToBase64String($b)}
  finally{$f.Dispose()}
 } catch {
  $x=$_.Exception;$hr=$x.HResult;for($i=0;$i -lt 6 -and $x;$i++) {if($x -is [IO.IOException]){if($x.HResult -eq -2147024864){'sharing-violation';return};if($x.HResult -eq -2147024863){'lock-violation';return}};$hr=$x.HResult;$x=$x.InnerException};'read-error:'+ [string]$hr
 }`)
 if(reply==="sharing-violation"||reply==="lock-violation")return {blocked:reply}
 if(["size-changed","short-read"].includes(reply))return {failed:reply}
 const failure=/^read-error:(-?\d{1,10})$/.exec(reply)
 if(failure){const hresult=Number(failure[1]);checked(Number.isInteger(hresult)&&hresult>=-2147483648&&hresult<=2147483647,"lease-read-format");return {failed:"read-error",hresult}}
 checked(reply.startsWith("data:"),"lease-read")
 const encoded=reply.slice(5);checked(encoded.length<=Math.ceil(LEASE_MAX/3)*4,"lease-read-bound")
 const data=Buffer.from(encoded,"base64");checked(data.length===expectedSize&&data.toString("base64")===encoded,"lease-read-format");return {data}
}
async function fileIdentity(path){
 const st=await lstat(path,{bigint:true});checked(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.ino>0n&&keyPath(await realpath(path))===keyPath(path),"owned-file")
 await assertNonReparse(path)
 // ctime changes on the explicit quarantine rename (and Windows startup
 // ACL setup); retain physical identity, birth, mtime, length and link count.
 return [st.dev,st.ino,st.birthtimeNs,st.mtimeNs,st.size,st.nlink].map(String)
}
async function nativeStamps(paths){
 if(!windows)return Promise.all(paths.map(async path=>{const s=await lstat(path,{bigint:true});checked(s.ino>0n&&s.birthtimeNs>0n,"native-stamp");return ["unix",s.dev,s.ino,s.birthtimeNs].join(":")}))
 // Same GetFileInformationByHandle / creation FILETIME method as actual #612
 // proof and Desktop's own saved_work_file_stamp, independent of app IPC.
 const script=`Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class WorksetFileStamp {
 [StructLayout(LayoutKind.Sequential)] struct FT {public uint low,high;}
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint attr; public FT birth,access,write; public uint volume,highSize,lowSize,links,high,low;}
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info v);
 public static string Generation(string p){using(var f=new FileStream(p,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)){Info v;
  if(!GetFileInformationByHandle(f.SafeFileHandle,out v)||(v.attr & 0x410)!=0||v.links!=1)throw new IOException("fixture");
  ulong file=((ulong)v.high<<32)|v.low,born=((ulong)v.birth.high<<32)|v.birth.low;
  if(file==0||born==0)throw new IOException("generation");return "windows:"+v.volume+":"+file+":"+born;
 }}
}
'@
`+paths.map(x=>"[WorksetFileStamp]::Generation([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(x).toString("base64")+"')))").join("\n")
 const actual=ps(script).split(/\r?\n/);checked(actual.length===paths.length&&actual.every(x=>/^windows:\d+:[1-9]\d*:[1-9]\d*$/.test(x)),"native-stamp")
 return actual
}
async function journal(row,mode){
 const path=parked&&row.key==="B"?row.stagePath:row.path
 assert.deepEqual(await fileIdentity(path),row.identity);const b=await boundedBytes(path,LEASE_MAX);assert.deepEqual(b,row.bytes)
 let lease=null
 if(mode==="absent"){await absent(row.leasePath);checked(row.leaseIdentity===null,"lease-absent")}
 else {
  const z=await lstat(row.leasePath,{bigint:true}),size=Number(z.size)
  checked(z.isFile()&&!z.isSymbolicLink()&&z.nlink===1n&&z.ino>0n&&keyPath(await realpath(row.leasePath))===keyPath(row.leasePath),"lease-file");await assertNonReparse(row.leasePath)
  const identity=z.dev.toString()+":"+z.ino.toString(),same=row.leaseIdentity!==null
  if(same)checked(identity===row.leaseIdentity,"lease-identity");else row.leaseIdentity=identity
  if(mode==="active"){
   const instance=alive.find(x=>x.key===row.key)
   checked(instance&&size>0&&size<=LEASE_MAX,"lease-active-size")
   if(row.leaseActive?.terminalId!==instance.terminalId)row.leaseActive={terminalId:instance.terminalId,size,fingerprint:null}
   checked(size===row.leaseActive.size,"lease-active-size-changed")
   const reply=await activeLeaseBytes(row.leasePath,size)
   checked(!reply.failed,"lease-read")
   if(reply.blocked){checked(windows&&["sharing-violation","lock-violation"].includes(reply.blocked),"lease-read-block");lease={mode,size,sameFile:same,metadataRead:reply.blocked,ownerPid:null}}
   else{checked(reply.data.length===size,"lease-read-size");const valid=validateLeaseOwner(JSON.parse(reply.data.toString("utf8")),instance.desktopPid,row.path,windows,witnessStarted,Date.now()),fp=sha(reply.data)
    if(row.leaseActive.fingerprint)checked(row.leaseActive.fingerprint===fp,"lease-owner-changed");else row.leaseActive.fingerprint=fp
    lease={mode,size,sameFile:same,metadataRead:valid.metadataRead,ownerPid:valid.ownerPid,sessionPathMatches:true,purpose:"resume"}
   }
  }else{
   checked(mode==="released"&&same&&size===0&&(await boundedBytes(row.leasePath,LEASE_MAX)).length===0,"lease-release-size");lease={mode,size:0,sameFile:true,metadataRead:"empty",ownerPid:null}
  }
  const after=await lstat(row.leasePath,{bigint:true});checked(after.ino===z.ino&&after.dev===z.dev&&after.size===z.size,"lease-changed-during-read")
 }
 return {key:row.key,location:path===row.path?"original":"quarantine",journalDigest:sha(b),journalBytes:b.length,identitySame:true,lease}
}
async function checkFiles(modes){
 const expected=rows.flatMap((r,i)=>[...(parked&&r.key==="B"?[]:[r.file]),...(modes[i]==="absent"?[]:[r.file+".omp-desktop.lock"])])
 for(const dir of [p("sessions"),p("quarantine")]){const st=await lstat(dir);checked(st.isDirectory()&&!st.isSymbolicLink()&&keyPath(await realpath(dir))===keyPath(dir),"fixture-directory");await assertNonReparse(dir)}
 assert.deepEqual((await readdir(p("sessions"))).sort(),expected.sort());assert.deepEqual(await readdir(p("quarantine")),parked?["b1.jsonl"]:[])
 return Promise.all(rows.map((row,i)=>journal(row,modes[i])))
}
async function quarantineB(){
 checked(!host&&alive.length===0&&!parked,"quarantine-live-process")
 const r=rows[1];assert.deepEqual(await fileIdentity(r.path),r.identity);await absent(r.stagePath)
 // Same owned filesystem; never overwrite. Atomic rename, no active lease.
 const a=await lstat(p("sessions"),{bigint:true}),b=await lstat(p("quarantine"),{bigint:true});checked(a.dev===b.dev,"quarantine-filesystem")
 await rename(r.path,r.stagePath);parked=true;await absent(r.path);assert.deepEqual(await fileIdentity(r.stagePath),r.identity);assert.deepEqual(await boundedBytes(r.stagePath,LEASE_MAX),r.bytes)
 assert.deepEqual(await nativeStamps([r.stagePath]),[r.stamp])
}
async function restoreB(){
 checked(!host&&alive.length===0&&parked,"restore-live-process")
 const r=rows[1];await absent(r.path);assert.deepEqual(await fileIdentity(r.stagePath),r.identity);assert.deepEqual(await boundedBytes(r.stagePath,LEASE_MAX),r.bytes)
 await rename(r.stagePath,r.path);parked=false;await absent(r.stagePath);assert.deepEqual(await fileIdentity(r.path),r.identity);assert.deepEqual(await nativeStamps(rows.map(x=>x.path)),rows.map(x=>x.stamp))
}
async function ownedReceiverPids(){
 if(windows){const value=Buffer.from(receiver).toString("base64"),v=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); @(Get-CimInstance Win32_Process -Filter \"Name = 'receiver.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $p })| ForEach-Object {[string]$_.ProcessId}");checked(!v||/^\d+(?:\s+\d+)*$/.test(v),"receiver-pids");return v?v.split(/\s+/).map(Number).sort((a,b)=>a-b):[]}
 const found=[];for(const name of await readdir("/proc"))if(/^\d+$/.test(name)){try{if(await realpath("/proc/"+name+"/exe")===receiver)found.push(Number(name))}catch(x){if(!["ENOENT","EACCES","EPERM"].includes(x.code))throw x}}return found.sort((a,b)=>a-b)
}
async function attest(i){
 const receiverPid=i.receiverPid,desktopPid=i.desktopPid
 if(windows){const enc=Buffer.from(receiver).toString("base64"),de=Buffer.from(exe).toString("base64")
  const nodes=JSON.parse(ps(`$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${enc}'));$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${de}'));$n=${receiverPid};$owner=${desktopPid};$a=@();for($i=0;$i -lt 8;$i++){ $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$n); if(!$p -or !$p.ExecutablePath -or !$p.CreationDate){throw 'process'}; if($n -eq $owner){if($p.ExecutablePath -ine $d){throw 'desktop'}}elseif($p.ExecutablePath -ine $r){throw 'receiver'};$a+= [pscustomobject]@{pid=[int]$n;parent=[int]$p.ParentProcessId;start=[string]$p.CreationDate.ToUniversalTime().Ticks};if($n -eq $owner){ConvertTo-Json -Compress -InputObject @($a);return};$n=[int]$p.ParentProcessId};throw 'ancestry'`))
  checked(Array.isArray(nodes)&&nodes.length>=2&&nodes[0].pid===receiverPid&&nodes.at(-1).pid===desktopPid,"receiver-ancestry");return nodes
 }
 const nodes=[];let n=receiverPid
 for(let ix=0;ix<8;ix++){const path=await realpath("/proc/"+n+"/exe"),stat=await readFile("/proc/"+n+"/stat","utf8"),fields=stat.slice(stat.lastIndexOf(") ")+2).trim().split(/\s+/),parent=Number(fields[1]),start=fields[19]
 checked(path===(n===desktopPid?exe:receiver)&&Number.isSafeInteger(parent)&&/^\d+$/.test(start),"receiver-ancestry");nodes.push({pid:n,parent,start});if(n===desktopPid)return nodes;n=parent}
 throw Error("receiver-ancestry")
}
async function checkOwners(){
 const names=await checkNoDenied(),ready=names.filter(s=>s.startsWith("ready-terminal-")).sort()
 assert.deepEqual(ready,allInstances.map(i=>"ready-"+i.terminalId).sort())
 for(const i of allInstances){checked(await readFile(join(ctl,"ready-"+i.terminalId),"utf8")===rows.find(r=>r.key===i.key).file+"\n"+i.receiverPid+"\n","ready-identity")}
 // Metadata child subprocess may be momentarily active; require the exact
 // persistent PTY set within a bounded wait, and independently match every owner.
 await until("owned-receiver-set",async()=>JSON.stringify(await ownedReceiverPids())===JSON.stringify(alive.map(i=>i.receiverPid).sort((a,b)=>a-b)),5000)
 for(const i of alive)assert.deepEqual(await attest(i),i.lineage)
}
async function signal(i,name){
 checked(["calibrate-z","calibrate-enter","finish"].includes(name)&&/^terminal-\d+-\d+$/.test(i.terminalId),"control-name")
 const dest=join(ctl,name+"-"+i.terminalId),tmp=join(ctl,".pending-"+name+"-"+i.terminalId)
 let created=false;try{await write(tmp,"ok");created=true;const m=await lstat(tmp);checked(m.isFile()&&!m.isSymbolicLink()&&m.nlink===1&&m.size===2&&(await readFile(tmp)).equals(Buffer.from("ok")),"control-marker-complete");await link(tmp,dest)}finally{if(created)await unlink(tmp)}
}
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",visible=s=>q(s)+"?.getClientRects().length>0",one=s=>count(s)+"===1 && "+visible(s),focused=s=>"document.hasFocus() && document.activeElement==="+q(s)
const panel=".saved-work-tabs",sel=".named-work-sets-select",create=".named-work-set-create",renameBtn=".named-work-set-rename",deleteBtn=".named-work-set-delete",legacyBtn=panel+" .saved-work-tabs-actions button:first-child",chooser=".named-work-set-chooser",edit=".named-work-set-edit",choice=".saved-work-tab-choice",save=chooser+" .saved-work-chooser-save",nameInput=".named-work-set-name input",commit=edit+" .named-work-set-commit",list=panel+" .saved-work-tabs-list li",resume=panel+" .saved-work-tabs-resume",overview=".workspace-overview-button",screen=".terminal-pane.is-active .xterm-screen",textarea=".terminal-pane.is-active .xterm-helper-textarea"
const wait=(code,expr,ms=15000)=>until(code,()=>host.evaluate(expr),ms),noActive=one(".workspace-home")+" && "+count(".terminal-tab.is-active")+"===0"
async function reveal(s){
 checked(await host.evaluate(`(()=>{const a=document.querySelectorAll(${JSON.stringify(s)});if(a.length!==1)return false;a[0].scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});return true})()`),"reveal")
}
async function rect(s){
 return until("visible-owned-control",()=>host.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(s)});if(!e)return null;const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,st=getComputedStyle(e);
 if(!document.hasFocus()||r.width<=0||r.height<=0||r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1||st.visibility!=='visible'||Number(st.opacity)<0.99||!e.contains(document.elementFromPoint(x,y)))return null;return {x:r.x,y:r.y,w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,dpr:devicePixelRatio}})()`))
}
// Only the genuinely disabled unavailable saved row may use this gate.
// Product App.css:110–114 deliberately renders disabled buttons at .48.
function disabledRowGeometry(){
 const panels=document.querySelectorAll(".saved-work-tabs")
 if(panels.length!==1||!document.hasFocus())return null
 const owned=panels[0],items=owned.querySelectorAll(".saved-work-tabs-list li")
 if(items.length!==1)return null
 const buttons=items[0].querySelectorAll(".saved-work-tabs-resume")
 if(buttons.length!==1)return null
 const e=buttons[0]
 if(!(e instanceof HTMLButtonElement)||!e.disabled||!e.matches(":disabled")||e.closest("[hidden],[inert]")||e.getClientRects().length!==1)return null
 const r=e.getBoundingClientRect(),st=getComputedStyle(e),opacity=Number(st.opacity)
 if(![r.x,r.y,r.width,r.height,r.right,r.bottom,innerWidth,innerHeight].every(Number.isFinite)||r.width<=0||r.height<=0||r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1||st.display==="none"||st.visibility!=="visible"||opacity!==0.48)return null
 for(let a=e.parentElement;a;a=a.parentElement){
  const c=getComputedStyle(a);if(c.display==="none"||c.visibility!=="visible"||Number(c.opacity)===0)return null
  const p=a.getBoundingClientRect(),left=p.left+a.clientLeft,top=p.top+a.clientTop
  if(["hidden","clip","scroll","auto"].includes(c.overflowX)&&(r.left<left-1||r.right>left+a.clientWidth+1))return null
  if(["hidden","clip","scroll","auto"].includes(c.overflowY)&&(r.top<top-1||r.bottom>top+a.clientHeight+1))return null
 }
 const x=r.x+r.width/2,y=r.y+r.height/2
 if(!e.contains(document.elementFromPoint(x,y)))return null
 return {x:r.x,y:r.y,w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,dpr:devicePixelRatio,disabled:true,opacity,ownedRow:true,unclipped:true,centerHit:true}
}
const readDisabledGeometry=()=>host.evaluate("("+disabledRowGeometry+")()")
async function installObserve(){await host.evaluate(`(()=>{const a={events:[],overflow:false};window.__worksetNative=a;const keep=(ev,k)=>{if(a.events.length>=1024){a.overflow=true;return};const e=ev.target instanceof Element?ev.target:null;const s=e?.closest('.named-work-sets-select'),row=e?.closest('.saved-work-tab-choice'),button=e?.closest('button'),modal=e?.closest('.named-work-set-chooser,.named-work-set-edit'),kind=s?'select':row?'choice':e?.matches('.named-work-set-name input')?'name':button?.matches('.named-work-set-create')?'create':button?.matches('.saved-work-chooser-save')?'save':button?.matches('.named-work-set-rename')?'rename':button?.matches('.named-work-set-delete')?'delete':button?.matches('.named-work-set-commit')?'commit':button?.matches('.saved-work-tabs-resume')?'resume':modal?'modal':'other';a.events.push({kind,event:k,trusted:ev.isTrusted,key:['Enter','Tab','Escape','Home','End','ArrowDown','ArrowUp',' '].includes(ev.key)?ev.key:ev.ctrlKey&&ev.key==='a'?'Control+a':null,repeat:!!ev.repeat,row:row?Array.from(document.querySelectorAll('.saved-work-tab-choice')).indexOf(row):null})};for(const k of ['keydown','keyup','click','pointerdown','pointerup','change'])document.addEventListener(k,ev=>keep(ev,k),true);return true})()`)}
const observe=()=>host.evaluate("JSON.parse(JSON.stringify(window.__worksetNative))")
async function click(s,kind=null,row=null){
 await reveal(s);await rect(s);await wait("click-enabled",one(s)+" && !"+q(s)+".disabled")
 const before=await observe();checked(!before.overflow,"event-overflow");await host.click(s)
 if(kind){const event=await until("trusted-click",async()=>{const o=await observe();checked(!o.overflow,"event-overflow");const found=o.events.slice(before.events.length).filter(x=>x.event==="click"&&x.kind===kind);if(!found.length)return false;checked(found.length===1&&found[0].trusted&&found[0].row===row,"click-route");return found[0]},3000);result.actions.push({stage:phase,event})}
}
async function key(k,kind=null,row=null){
 const before=await observe();checked(!before.overflow,"event-overflow");await host.key(k)
 if(kind){const actual=k==="Space"?" ":k,o=await observe(),events=o.events.slice(before.events.length).filter(x=>x.event==="keydown"&&x.key===actual);checked(!o.overflow&&events.length===1&&events[0].trusted&&!events[0].repeat&&events[0].kind===kind&&events[0].row===row,"key-route");result.actions.push({stage:phase,event:events[0]})}
}
async function keyTo(s){
 const before=await observe();checked(!before.overflow,"event-overflow")
 for(let i=0;i<80;i++){
  if(await host.evaluate(focused(s))){await rect(s);const v=await observe(),events=v.events.slice(before.events.length).filter(x=>x.key==="Tab")
   checked(!v.overflow&&events.length===i*2&&events.every((e,j)=>e.trusted&&!e.repeat&&e.event===(j%2?"keyup":"keydown")),"trusted-tab-route")
   return i
  }
  await key("Tab")
 }
 throw Error("physical-tab-route")
}
async function snapshotStorage(){
 const v=await host.evaluate(`(()=>{const x=[];if(localStorage.length>128)throw Error('storage-limit');for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i),v=localStorage.getItem(k);if(typeof k!=='string'||typeof v!=='string'||v.length>128000)throw Error('storage-limit');x.push([k,v])};return x.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)})()`)
 checked(Array.isArray(v)&&v.every(x=>Array.isArray(x)&&x.length===2&&x.every(y=>typeof y==="string")),"storage-shape")
 return {legacy:v.find(x=>x[0]===HKEY)?.[1]??null,named:v.find(x=>x[0]===NKEY)?.[1]??null,other:v.filter(x=>x[0]!==HKEY&&x[0]!==NKEY)}
}
function checkLegacy(raw){
 const v=JSON.parse(raw);checked(Array.isArray(v)&&v.length===2&&JSON.stringify(v)===raw,"legacy-canonical")
 for(let i=0;i<2;i++){const r=rows[i],x=v[i];assert.deepEqual(Object.keys(x),["id","filePath","cwd","createdAt","fileStamp"]);checked(x.id===sharedId&&typeof x.filePath==="string"&&keyPath(x.filePath)===keyPath(r.path)&&typeof x.cwd==="string"&&keyPath(x.cwd)===keyPath(r.cwd)&&x.createdAt===r.createdAt&&x.fileStamp===r.stamp,"native-capture-identity")}
 return v
}
function expectedNamed(generation,names){
 return JSON.stringify({version:1,generation,sets:names.map((name,i)=>({id:i+1,name,tabs:[legacyEntries[i]]}))})
}
async function storageExact(generation,names){
 const got=await snapshotStorage();assert.equal(got.legacy,legacyRaw);assert.deepEqual(got.other,otherStore)
 if(generation===0)assert.equal(got.named,null)
 else assert.equal(got.named,expectedNamed(generation,names))
 namedRaw=got.named
 return {legacyDigest:sha(got.legacy),legacyBytes:Buffer.byteLength(got.legacy),otherDigest:sha(JSON.stringify(got.other)),namedDigest:got.named===null?null:sha(got.named),namedBytes:got.named===null?0:Buffer.byteLength(got.named),generation,sets:names.map((name,i)=>({id:i+1,name,member:rows[i].key,fileStamp:rows[i].stamp}))}
}
async function state(stage,workspace,modes,generation,names,resetSettings=false,expectHome=true){
 await checkOwners()
 if(host&&expectHome)await wait("overview-no-auto-focus",noActive)
 if(host){const n=epoch===1?allInstances.filter(i=>i.epoch===1).length:allInstances.filter(i=>i.epoch===2).length
  checked(await host.evaluate(count(".terminal-tab")+"==="+n+" && "+count(".terminal-tab:not(.is-exited)")+"==="+alive.length),"terminal-count")}
 const files=await checkFiles(modes),settingsDigest=await checkSettings(workspace,resetSettings)
 const storage=legacyRaw!==null&&host?await storageExact(generation,names):null
 result.states.push({stage,workspace,settingsDigest,settingsShape,files,alive:alive.map(i=>i.terminalId),home:host&&expectHome?true:null,storage})
 await checkpoint()
}
async function boot(n){
 epoch=n;host=await launch(root,appEnv,exe);checked(host.engine===(windows?"WebView2":"WebKitGTK"),"engine")
 await host.resize(1400,880);await installObserve();await wait("app-ready",one(".runtime-pill.is-ready")+" && "+one('.project-item[aria-label^="workspace,"]'))
 result.boots.push({epoch:n,desktopPid:host.pid,engine:host.engine,engineVersion:host.version})
 result.metadata??=[];result.metadata.push(await until("startup-config",async()=>{await checkNoDenied();const v=await metadata(true);if(!v||!requiredMetadata.every(k=>(v[k]??0)>=n))return false;return await host.evaluate('!Array.from(document.querySelectorAll(".app-notices .app-notice-text strong")).some(n=>["Loading OMP configuration…","Could not load OMP configuration"].includes(n.textContent.trim()))')&&v},25000))
 checked(await host.evaluate(count(".terminal-tab")+"===0"),"automatic-terminal-launch");await checkOwners()
}
async function launchOne(row){
 const before=allInstances.length
 const got=await until("native-resume-receiver",async()=>{const known=new Set(allInstances.map(i=>"ready-"+i.terminalId)),fresh=(await checkNoDenied()).filter(n=>n.startsWith("ready-terminal-")&&!known.has(n))
 checked(fresh.length<=1,"extra-receiver");if(fresh.length!==1)return false
 const m=/^(a1|b1)\.jsonl\n([1-9]\d*)\n$/.exec(await readFile(join(ctl,fresh[0]),"utf8"))
 checked(m&&m[1]+".jsonl"===row.file&&fresh[0].startsWith("ready-terminal-"+host.pid+"-"),"resume-identity")
 return {key:row.key,epoch,terminalId:fresh[0].slice(6),receiverPid:Number(m[2]),desktopPid:host.pid}
 })
 checked(got.receiverPid!==host.pid&&allInstances.every(i=>i.terminalId!==got.terminalId&&i.receiverPid!==got.receiverPid),"distinct-receiver")
 got.lineage=await attest(got);allInstances.push(got);alive.push(got)
 await wait("native-tab",count(".terminal-tab:not(.is-exited)")+"==="+alive.length+" && "+one(screen))
 await click(screen);await wait("raw-focus",focused(textarea))
 for(const [name,act] of [["z",()=>host.text("z")],["enter",()=>host.key("Enter")]]){await signal(got,"calibrate-"+name);await act();await until("raw-calibration",async()=>{await checkNoDenied();try{return (await readFile(join(ctl,"calibrated-"+name+"-"+got.terminalId),"utf8"))==="1"}catch(x){if(x.code==="ENOENT")return false;throw x}})}
 result.instances.push({...got,calibrated:["z","enter"]});checked(allInstances.length===before+1,"resume-count");await checkOwners()
}
async function project(row){
 const target='.project-item[aria-label^="'+basename(row.cwd)+',"]';await click(target)
 await wait("project-selected",q(target)+".classList.contains('is-active')")
 await until("workspace-persisted",async()=>{const x=JSON.parse(await readFile(settings,"utf8"));return typeof x.lastWorkspace==="string"&&keyPath(x.lastWorkspace)===keyPath(row.cwd)})
}
async function directResume(row){
 const item='.session-item:has(.session-select[aria-label='+JSON.stringify(row.title)+'])'
 await click(item+" .session-select")
 await wait("selected-resume",one(item+' .session-play[title="Resume session"]')+" && Number(getComputedStyle("+q(item+' .session-play[title="Resume session"]')+").opacity)>=0.99")
 await click(item+' .session-play[title="Resume session"]');await launchOne(row)
}
async function finishAll(){
 for(const i of alive)await signal(i,"finish")
 const total=alive.length
 await wait("actual-successful-exit",count(".terminal-tab")+"==="+total+" && "+count('.terminal-tab.is-exited > button[aria-label$=" — Process completed successfully"]')+"==="+total,20000)
 for(const i of alive)checked(await readFile(join(ctl,"done-"+i.terminalId),"utf8")==="ok","receiver-finished")
 alive=[];await checkOwners()
}
async function ownedTree(pid){
 const nodes=[]
 if(windows){
  const v=JSON.parse(ps(`$rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name);$ids=@(${pid});for($i=0;$i -lt $ids.Count;$i++){foreach($p in @($rows|Where-Object {$_.ParentProcessId -eq $ids[$i]})){if($p.ProcessId -notin $ids){$ids+= [int]$p.ProcessId}};if($ids.Count -gt 128){throw 'owned-tree-bound'}};$out=@();foreach($id in $ids){$p=$rows|Where-Object ProcessId -eq $id;if(!$p -or !$p.CreationDate){throw 'owned-tree'};$out+=[pscustomobject]@{pid=[int]$id;start=[string]$p.CreationDate.ToUniversalTime().Ticks;engine=[bool]($p.Name -ieq 'msedgewebview2.exe')}};ConvertTo-Json -Compress -InputObject @($out)`))
  checked(Array.isArray(v)&&v.length>=2&&v.length<=128&&v[0].pid===pid&&v.some(x=>x.engine),"owned-webview-tree");return v
 }
 const info=[]
 for(const name of await readdir("/proc"))if(/^\d+$/.test(name)){try{const raw=await readFile("/proc/"+name+"/stat","utf8"),end=raw.lastIndexOf(") "),a=raw.slice(end+2).trim().split(/\s+/);info.push({pid:Number(name),parent:Number(a[1]),start:a[19]})}catch(x){if(!["ENOENT","EACCES","EPERM","ESRCH"].includes(x.code))throw x}}
 const ids=[pid];for(let i=0;i<ids.length;i++){for(const n of info)if(n.parent===ids[i]&&!ids.includes(n.pid))ids.push(n.pid);checked(ids.length<=128,"owned-tree-bound")}
 for(const id of ids){const n=info.find(x=>x.pid===id);checked(n&&/^\d+$/.test(n.start),"owned-tree");let path;try{path=await realpath("/proc/"+id+"/exe")}catch{continue}
 nodes.push({pid:id,start:n.start,engine:/^WebKit(?:Web|Network|GPU)Process$/.test(basename(path))})}
 checked(nodes.length>=2&&nodes[0].pid===pid&&nodes.some(x=>x.engine),"owned-webview-tree");return nodes
}
async function sameActorsRemain(nodes){
 if(windows){const value=Buffer.from(JSON.stringify(nodes)).toString("base64"),answer=ps(`$nodes=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${value}')));$n=0;foreach($p in $nodes){$q=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.pid);if($q -and [string]($q.CreationDate.ToUniversalTime().Ticks) -ceq $p.start){$n++}};[string]$n`);checked(/^\d+$/.test(answer),"owned-tree-exit");return Number(answer)}
 let n=0;for(const x of nodes){try{const raw=await readFile("/proc/"+x.pid+"/stat","utf8"),a=raw.slice(raw.lastIndexOf(") ")+2).trim().split(/\s+/);if(a[19]===x.start&&!["Z","X"].includes(a[0]))n++}catch(err){if(!["ENOENT","ESRCH"].includes(err.code))throw err}}return n
}
async function closeNormally(){
 const pid=host.pid,nodes=await ownedTree(pid)
 const transport=await host.closeNormally(async()=>{await until("cold-owned-webview-exit-before-transport",async()=>await sameActorsRemain(nodes)===0,20000);return true});host=null
 checked(transport.preTransportActorZero===true,"pre-transport-close-proof")
 result.closed??=[];result.closed.push({epoch,pid,normal:true,actors:nodes.length,engineActors:nodes.filter(x=>x.engine).length,remaining:0,...transport})
 await checkOwners()
}
async function visibleRows(keys,missing=false){
 const v=await host.evaluate(`(()=>Array.from(document.querySelectorAll(${JSON.stringify(list)}),e=>{const b=e.querySelector('.saved-work-tabs-resume'),t=e.querySelector('.recent-copy strong'),s=e.querySelector('.recent-copy small[title]');return {title:t?.textContent,cwd:s?.getAttribute('title')??null,disabled:b?.disabled,label:b?.getAttribute('aria-label')??null}}))()`)
 checked(Array.isArray(v)&&v.length===keys.length,"saved-row-count")
 for(let i=0;i<keys.length;i++){const r=rows.find(x=>x.key===keys[i]),a=v[i]
  if(missing&&r.key==="B"){assert.deepEqual(a,{title:unavailable,cwd:null,disabled:true,label:null});const exposed=await host.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(panel)}),texts=[e.textContent,...Array.from(e.querySelectorAll('*')).flatMap(x=>Array.from(x.attributes,a=>a.value))];return texts.some(t=>${JSON.stringify([r.title,r.cwd,r.path,r.file,basename(r.cwd)])}.some(x=>t.replaceAll(String.fromCharCode(92),"/").toLowerCase().includes(x.replaceAll(String.fromCharCode(92),"/").toLowerCase())))})()`);checked(!exposed,"unavailable-path-title")}
  else{checked(a.title===r.title&&typeof a.cwd==="string"&&keyPath(a.cwd)===keyPath(r.cwd)&&a.disabled===false&&typeof a.label==="string"&&a.label.includes(r.title),"native-saved-row")}
 }
 return v
}
async function caption(stage,id,name,keys,missing=false){
 const expected=id===null?"Last list":"Set: "+name+" (1)"
 await reveal(sel);await wait("actual-select-caption",one(sel)+" && "+q(sel)+".value==="+JSON.stringify(id===null?"":String(id))+" && "+q(sel)+".selectedOptions[0]?.textContent==="+JSON.stringify(expected))
 await visibleRows(keys,missing)
 const geometry=await rect(sel)
 const width=await host.evaluate(`(()=>{const s=document.querySelector(${JSON.stringify(sel)}),c=getComputedStyle(s),canvas=document.createElement('canvas'),x=canvas.getContext('2d');x.font=c.font;return {text:x.measureText(s.selectedOptions[0].textContent).width,available:s.clientWidth-parseFloat(c.paddingLeft)-parseFloat(c.paddingRight)-24}})()`)
 checked(Number.isFinite(width.text)&&width.text>0&&width.available>=width.text&&geometry.dpr===1,"caption-geometry")
 // Actual native pixels, not a DOM screenshot or a simulated select. The
 // independent artifact reviewer MUST visually read this expected full label.
 const b=await host.screenshot(),file=stage+".png"
 checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot")
 const pixels={width:b.readUInt32BE(16),height:b.readUInt32BE(20)}
 checked(pixels.width>=geometry.vw-2&&pixels.height>=geometry.vh-2&&pixels.width<=geometry.vw+128&&pixels.height<=geometry.vh+128,"screenshot-viewport")
 await write(join(out,file),b);result.screenshots.push(file);result.captions.push({stage,id,expected,keys,missing,geometry,pixels,textWidth:width.text,availableWidth:width.available,digest:sha(b),bytes:b.length})
 // Capture did not navigate or alter selection.
 checked(await host.evaluate(q(sel)+".value==="+JSON.stringify(id===null?"":String(id))+" && "+q(sel)+".selectedOptions[0]?.textContent==="+JSON.stringify(expected)),"caption-shifted")
 await checkpoint()
}
async function selectSet(target){
 const tabCount=await keyTo(sel);result.actions.push({stage:phase,tabFocus:"select",steps:tabCount})
 const current=await host.evaluate(q(sel)+".selectedIndex")
 checked(Number.isInteger(current)&&current>=0&&current<=2&&Number.isInteger(target)&&target>=0&&target<=2,"select-index")
 // Closed native select keyboard route; each actual arrow changes exactly one
 // option. No DOM value assignment, event dispatch, popup/blur workaround.
 for(let index=current;index!==target;){
  const k=index<target?"ArrowDown":"ArrowUp";index+=index<target?1:-1
  await key(k,"select");await wait("native-select-step",focused(sel)+" && "+q(sel)+".selectedIndex==="+index)
  await wait("overview-no-auto-focus",noActive)
 }
 checked(await host.evaluate(focused(sel)+" && "+q(sel)+".selectedIndex==="+target),"select-focus")
}
// Fixed synthetic fixture titles align catalog header and legitimate runtime
// first-user fallback. Only bounded classes are exported, never actual paths,
// journal contents or arbitrary rendered titles.
function chooserIdentityProbe(actual,expected,pathKey){
 const classify=(value,field)=>{
  if(typeof value!=="string")return "missing"
  const row=expected.find(r=>field==="title"?r.title===value:pathKey(r[field])===pathKey(value))
  if(row)return row.key+"-expected"
  if(field==="title"){
   const fallback=expected.find(r=>"Offline synthetic fixture "+r.key===value)
   if(fallback)return fallback.key+"-old-fallback"
  }
  return "other"
 }
 if(!Array.isArray(actual))return {count:null,rows:[]}
 return {count:Math.min(actual.length,17),rows:actual.slice(0,4).map(x=>({title:classify(x?.title,"title"),cwd:classify(x?.cwd,"cwd"),path:classify(x?.path,"path"),checked:typeof x?.checked==="boolean"?x.checked:null}))}
}
async function createSet(row,name){
 await click(create,"create");await wait("create-dialog-focus",one(chooser)+" && "+focused(chooser)+" && "+q(chooser)+".getAttribute('aria-modal')==='true'")
 const ix=rows.findIndex(x=>x===row),cell=choice+":nth-child("+(ix+1)+") input[type=checkbox]"
 const v=await host.evaluate(`(()=>Array.from(document.querySelectorAll(${JSON.stringify(choice)}),x=>({title:x.querySelector('strong')?.textContent,cwd:x.querySelector('small:nth-of-type(1)')?.textContent,path:x.querySelector('small:nth-of-type(2)')?.textContent,checked:x.querySelector('input')?.checked})))()`)
 const probe=chooserIdentityProbe(v,rows,keyPath);result.chooserProbe={stage:phase,...probe}
 checked(Array.isArray(v)&&v.length===2,"chooser-rows")
 for(let j=0;j<2;j++){const r=rows[j],x=v[j];checked(x.title===r.title&&typeof x.cwd==="string"&&keyPath(x.cwd)===keyPath(r.cwd)&&typeof x.path==="string"&&keyPath(x.path)===keyPath(r.path)&&x.checked===false,"chooser-identity")}
 result.chooserChecks??=[];result.chooserChecks.push(result.chooserProbe);delete result.chooserProbe
 await click(nameInput);await wait("name-focus",focused(nameInput));await host.text(name);await wait("name-value",q(nameInput)+".value==="+JSON.stringify(name))
 await click(cell,"choice",ix);await wait("one-choice",count(choice+" input:checked")+"===1 && "+q(cell)+".checked")
 await wait("save-ready",one(save)+" && !"+q(save)+".disabled && "+q(save)+".textContent.trim()==='Save set (1)'");await click(save,"save")
 await wait("create-closed",count(chooser)+"===0 && "+focused(create))
 await delay(250);checked(await host.evaluate(count(chooser)+"===0 && "+focused(create)),"create-focus-restored")
}
try{
 await checkpoint()
 checked(e.SOURCE_SHA===H&&git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
 receiver=await realpath(join(temp,windows?"receiver.exe":"receiver"));exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"))
 result.desktop=await hashFile(exe);result.receiver=await hashFile(receiver)
 await mark("fixture");await seed();await state("prelaunch","A",["absent","absent"],0,[],false,false)
 await mark("startup");await boot(1);const initial=await snapshotStorage();assert.equal(initial.legacy,null);assert.equal(initial.named,null);await checkSettings("A",true)
 await mark("resume-a");await project(rows[0]);await directResume(rows[0]);await state("resume-a","A",["active","absent"],0,[],false,false)
 await mark("resume-b");await project(rows[1]);await directResume(rows[1]);await state("resume-b","B",["active","active"],0,[],true,false)
 await mark("legacy-save");await click(overview);await wait("overview",noActive)
 const before=await snapshotStorage();assert.equal(before.legacy,null);assert.equal(before.named,null);otherStore=before.other
 await wait("legacy-capture-ready",one(legacyBtn)+" && "+q(legacyBtn)+".textContent.trim()==='Save list (2)' && !"+q(legacyBtn)+".disabled")
 await click(legacyBtn)
 legacyRaw=await until("native-legacy-save",async()=>{const s=await snapshotStorage();return s.legacy})
 legacyEntries=checkLegacy(legacyRaw);await state("legacy-save","B",["active","active"],0,[])
 result.legacy={digest:sha(legacyRaw),bytes:Buffer.byteLength(legacyRaw),members:rows.map(r=>({key:r.key,fileStamp:r.stamp,pathDigest:sha(keyPath(r.path)),cwdDigest:sha(keyPath(r.cwd))}))}
 // Recreate only the real persisted setup needed for the unverified
 // cold continuation. R2's seven actual native captions, rename, cancel and
 // held Enter are retained separately; do not repeat those accepted paths.
 await mark("create-a");await createSet(rows[0],"charlie");await state("create-a","B",["active","active"],1,["charlie"]);await visibleRows(["A"])
 await mark("create-b");await createSet(rows[1],"bravo");await state("create-b","B",["active","active"],2,["charlie","bravo"]);await visibleRows(["B"])
 await mark("first-normal-exit");await project(rows[0]);await finishAll();await state("first-normal-exit","A",["released","released"],2,["charlie","bravo"],true,false);await closeNormally()
 // Cold test removes only the owned synthetic B catalog member temporarily,
 // keeping its exact physical file and the empty retained lease. This proves
 // absent-catalog privacy, not a hidden-project settings mutation.
 await mark("quarantine-b");await quarantineB();await state("quarantine-b","A",["released","released"],2,["charlie","bravo"],false,false)
 await mark("cold-start");await boot(2);await state("cold-start","A",["released","released"],2,["charlie","bravo"]);await wait("cold-last-list",one(sel)+" && "+q(sel)+".value==='' && "+q(sel)+".selectedOptions[0]?.textContent==='Last list'");await visibleRows(["A","B"],true)
 await mark("cold-unavailable-b");await selectSet(2);await caption("cold-unavailable-b",2,"bravo",["B"],true)
 await reveal(resume);const denied=await until("visible-owned-disabled-control",readDisabledGeometry)
 const cx=denied.x+denied.w/2,cy=denied.y+denied.h/2;await host.move(cx,cy);let down=false,pointer
 assert.deepEqual(await readDisabledGeometry(),denied);checked(await host.evaluate(q(resume)+".disabled && "+q(resume)+".contains(document.elementFromPoint("+cx+","+cy+"))"),"unavailable-owned-hit")
 try{down=windows;pointer=await host.pointerDown(cx,cy);down=true;checked(pointer?.ownedClient===true&&pointer.transport===(windows?"webview2-cdp":"x11-res-root-client")&&pointer.rootMatch===(windows?null:true)&& (windows||pointer.desktopPid===host.pid&&pointer.observation?.accepted===true),"unavailable-pointer-readback");await host.pointerUp(cx,cy);down=false}catch(error){if(!windows&&error?.pointerProbe)result.pointerFailure=error.pointerProbe;throw error}finally{if(down)await host.pointerUp(cx,cy)}
 await delay(500);await state("cold-unavailable-b","A",["released","released"],2,["charlie","bravo"]);await visibleRows(["B"],true);result.unavailable={catalog:"absent",disabled:true,pathTitleAbsent:true,noLaunch:true,geometry:denied,pointer}
 await mark("cold-selected-a");await selectSet(1);await state("cold-selected-a","A",["released","released"],2,["charlie","bravo"]);await caption("cold-selected-a",1,"charlie",["A"])
 await mark("explicit-resume-a");await click(resume,"resume");await launchOne(rows[0]);await state("explicit-resume-a","A",["active","released"],2,["charlie","bravo"],false,false)
 await mark("second-normal-exit");await finishAll();await state("second-normal-exit","A",["released","released"],2,["charlie","bravo"],false,false);await closeNormally()
 await mark("restore-b");await restoreB();await state("restore-b","A",["released","released"],2,["charlie","bravo"],false,false)
 await mark("final-ledger");const names=(await checkNoDenied()).sort(),expected=["metadata",...allInstances.flatMap(i=>["ready","done","calibrated-z","calibrated-enter"].map(x=>x+"-"+i.terminalId))].sort()
 assert.deepEqual(names,expected);for(const i of allInstances){checked(await readFile(join(ctl,"done-"+i.terminalId),"utf8")==="ok","done");for(const name of ["z","enter"])checked(await readFile(join(ctl,"calibrated-"+name+"-"+i.terminalId),"utf8")==="1","calibrated")}
 result.metadataFinal=await metadata();await checkOwners();await checkOrdinary();result.ordinaryProtectedPathsAbsent=true;result.verifiedInput={calibrated:allInstances.length*2,unexpected:names.filter(n=>n.startsWith("denied-")).length};result.restoredExact=true
 result.status="passed";await mark("complete")
}catch(err){
 result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(err?.message)?err.message:err?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native named worksets stopped:",phase,result.code)
 if(host){try{const v=await observe(),native=await host.evaluate(`(()=>{const s=document.querySelector('${sel}'),d=document.querySelector('${chooser},${edit}');return {index:s?.selectedIndex??null,caption:s?.selectedOptions[0]?.textContent??null,focusSelect:document.activeElement===s,dialog:d?d.classList.contains('named-work-set-chooser')?'chooser':'edit':null,activeTabs:document.querySelectorAll('.terminal-tab.is-active').length,tabs:document.querySelectorAll('.terminal-tab').length}})()`)
   result.nativeFailure={events:v.events.slice(-12),overflow:v.overflow,index:[0,1,2].includes(native.index)?native.index:null,caption:["Last list","Set: alpha (1)","Set: bravo (1)","Set: charlie (1)"].includes(native.caption)?native.caption:null,focusSelect:native.focusSelect,dialog:native.dialog,tabs:Math.min(native.tabs,8),activeTabs:Math.min(native.activeTabs,8)}
 }catch{}}
 try{await checkNoDenied()}catch{}await checkpoint()
}finally{
 // Failure cleanup still restores ONLY the exact quarantined synthetic file
 // after stopping owned processes. Never touch another file or overwrite.
 try{if(host){await host.stop();host=null};if(parked){await until("failure-receiver-cleanup",async()=>await ownedReceiverPids().then(x=>x.length===0));alive=[];await restoreB();result.failureRestored=true}}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}
 if(ordinaryProtectedPaths.length){try{await checkOrdinary();result.ordinaryProtectedPathsAbsent=true}catch{result.ordinaryProtectedPathsAbsent=false;result.status="failed";result.cleanup="ordinary-profile-path";process.exitCode=1}await checkpoint()}
}
