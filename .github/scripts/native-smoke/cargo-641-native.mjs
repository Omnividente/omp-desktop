// Proof-only unanchored template. Replace exactly these pins in the final reviewed witness;
// do not loosen hosted/repository/branch/parent/tree/run-attempt checks or execute locally.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile,open,link,unlink,utimes} from "node:fs/promises"
import {basename,join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./cargo-641-host.mjs"
import {inventory, inventoryHash, verifyDeletion, seedSynthetic, PROMPT, PROMPT_REL, TITLE, AGE_A, AGE_B, CREATED} from "./cargo-641-fixture.mjs"
const H="ae0394993ae6b3dabb72db056ee5b09367a32a2a",T="d3487573f7b2b890cdae546ffc4358825ca462ba",BR="refs/heads/dot/proof-cargo-641-once",e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},sha=b=>createHash("sha256").update(b).digest("hex")
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&/^[a-f0-9]{40}$/.test(H)&&/^[a-f0-9]{40}$/.test(T)&&(windows?e.RUNNER_OS==="Windows":e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"cargo-641-native-")),p=n=>join(root,n),ctl=p("control")
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"synthetic-offline-pty-compat-19.8.13",stages:[],paint:[],screenshots:[],journalChecks:[]}
let phase="identity",host,receiver,exe,settings,settingsBaseline,settingsBytes,session,seedBytes,appEnv,ordinaryHome,ordinaryProtectedPaths=[],terminalId,receiverPid,currentGrid,leaseIdentity=null,leaseActiveSize=null,leaseFingerprint=null
let fixture,sessionInventory,workspaceInventory,outsideBaseline
const witnessStarted=Date.now()
const line=v=>JSON.stringify(v)+"\n",hashFile=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const dest=join(out,"cargo-641-native.json"),tmp=dest+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
async function mark(s){phase=s;result.stages.push(s);await checkpoint()}
async function partition(s){phase=s;await checkpoint()}
const absent=async q=>{try{await lstat(q)}catch(x){if(x.code==="ENOENT")return;throw x}throw Error("unexpected-file")}
const keyPath=s=>windows?s.replaceAll("\\","/").toLowerCase():s
const ordered=v=>Array.isArray(v)?v.map(ordered):v!==null&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])])):v
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",visible=s=>q(s)+"?.getClientRects().length>0",wait=(n,x)=>until(n,()=>host.evaluate(x)),one=s=>count(s)+"===1 && "+visible(s)
const active=".terminal-pane.is-active",screen=active+" .xterm-screen",textarea=active+" .xterm-helper-textarea",copy=active+" .terminal-visible-block-copy",outputGroup=active+" .terminal-output-mark",markButton=outputGroup+" > button:first-of-type",find=active+" .terminal-buffer-find",findInput=find+" input",findStatus=active+" .terminal-buffer-find-status [role=status]",ans=active+" .completed-answers"
const focused=s=>"document.hasFocus() && document.activeElement==="+q(s)
const command=(file,args,opts={})=>execFileSync(file,args,{timeout:10000,maxBuffer:65536,encoding:"utf8",stdio:["ignore","pipe","ignore"],...opts})
async function click(s){await wait("action-ready",one(s)+" && !"+q(s)+".disabled");await host.click(s)}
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
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),probe=p("cargo-641-known-folder-probe.exe"),source=await realpath(".github/scripts/native-smoke/cargo-641-known-folder-probe.cs")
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
 for(const n of ["workspace","sessions","agent","home","tmp","config","data","cache","codex","control"])await mkdir(p(n),{mode:0o700})
 const keys=windows?"SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH":"DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME"
 appEnv={...Object.fromEntries(keys.split(" ").filter(k=>e[k]).map(k=>[k,e[k]])),PATH:windows?e.SystemRoot+"\\System32;"+e.SystemRoot:"/usr/bin:/bin",HOME:p("home"),TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),PI_CODING_AGENT_DIR:p("agent"),CODEX_HOME:p("codex"),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost"}
 let config=p("config")
 if(windows){
  const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"))
  checked(Object.keys(f).sort().join("|")==="Home|Local|Roaming"&&["Home","Local","Roaming"].every(k=>typeof f[k]==="string"&&isAbsolute(f[k]))&&f.Home===e.USERPROFILE&&f.Local===e.LOCALAPPDATA&&f.Roaming===e.APPDATA,"known-folders")
  config=await windowsFixtureConfig(f)
 }else{ordinaryHome=e.HOME;checked(!!ordinaryHome,"host-home");ordinaryProtectedPaths=[join(ordinaryHome,".omp"),join(ordinaryHome,".codex")];Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp"),GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LANG:"C.UTF-8",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})}
 await checkOrdinary();await partition("fixture-seed")
 fixture=await seedSynthetic(root)
 const {workspace,sessions,b}=fixture
 session=fixture.a;seedBytes=await readFile(session,"utf8")
 const app=join(config,"com.ompdesk.desktop");await absent(app);await mkdir(app,{mode:0o700});if(windows)await ownDir(app);settings=join(app,"settings.json")
 // Only surviving B owns a title pin. Canonicalization is observed on startup;
 // later deleting A must not legitimately alter the B pin or project settings.
 const noncanonical=sessions+"/../sessions/"+basename(b);checked(await realpath(noncanonical)===await realpath(b),"fixture-normalization")
 settingsBaseline={ompExecutable:receiver,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],favoriteWorkspaces:[workspace],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{[keyPath(await realpath(b))]:TITLE},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:17,providerEnvKeys:[]}
 await write(settings,line({...settingsBaseline,providerEnv:{},sessionTitlePins:{[noncanonical]:TITLE}}))
 sessionInventory=await inventory(sessions);workspaceInventory=await inventory(workspace);outsideBaseline=await readFile(fixture.outside)
 result.inventories={initialSessions:inventoryHash(sessionInventory),initialWorkspace:inventoryHash(workspaceInventory),outside:sha(outsideBaseline)}
}
async function checkSettings(){const bytes=await readFile(settings);const v=JSON.parse(bytes.toString("utf8"));assert.deepEqual(v,settingsBaseline);if(settingsBytes)assert.deepEqual(bytes,settingsBytes);else settingsBytes=bytes;return sha(JSON.stringify(ordered(v)))}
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
 if(denied.length){const kinds=["unknown-metadata","config-path","config-text-env","unpack-target","pty-env","pty-args","pty-target","pty-cwd","pty-timeout","raw-mode","pty-size","control-stage","pty-input"],counts={};for(const n of denied.slice(0,16)){const f=join(ctl,n),s=await lstat(f);let k="unclassified";if(s.isFile()&&s.size<=64){const value=await readFile(f,"utf8");if(kinds.includes(value))k=value}counts[k]=(counts[k]??0)+1}result.denials={total:denied.length,kinds:counts};throw Error("receiver-denied")}
 return names
}
async function attest(){
 if(windows){
  const enc=Buffer.from(receiver).toString("base64"),de=Buffer.from(exe).toString("base64")
  const rows=JSON.parse(ps(`$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${enc}'));$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${de}'));$n=${receiverPid};$owner=${host.pid};$a=@();for($i=0;$i -lt 8;$i++){ $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$n); if(!$p -or !$p.ExecutablePath -or !$p.CreationDate){throw 'process'}; if($n -eq $owner){if($p.ExecutablePath -ine $d){throw 'desktop'}}elseif($p.ExecutablePath -ine $r){throw 'receiver'};$a+= [pscustomobject]@{pid=[int]$n;parent=[int]$p.ParentProcessId;start=[string]$p.CreationDate.ToUniversalTime().Ticks};if($n -eq $owner){ConvertTo-Json -Compress -InputObject @($a);return};$n=[int]$p.ParentProcessId};throw 'ancestry'`))
  checked(Array.isArray(rows)&&rows.length>=2&&rows[0].pid===receiverPid&&rows.at(-1).pid===host.pid,"receiver-ancestry");return rows
 }
 const rows=[];let n=receiverPid
 for(let i=0;i<8;i++){
  const path=await realpath("/proc/"+n+"/exe"),stat=await readFile("/proc/"+n+"/stat","utf8"),fields=stat.slice(stat.lastIndexOf(") ")+2).trim().split(/\s+/),parent=Number(fields[1]),start=fields[19]
  checked(path===(n===host.pid?exe:receiver)&&Number.isSafeInteger(parent)&&/^\d+$/.test(start),"receiver-ancestry");rows.push({pid:n,parent,start});if(n===host.pid)return rows;n=parent
 }
 throw Error("receiver-ancestry")
}
function readClipboard(){
 try{return windows?command("pwsh.exe",["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Write([string](Get-Clipboard -Raw))"]):command("/usr/bin/xclip",["-selection","clipboard","-out","-target","UTF8_STRING"])}catch{throw Error("clipboard-read")}
}
function sentinel(tag){checked(/^[a-z-]+$/.test(tag),"sentinel");const value="omp-native-copy-"+tag
 try{if(windows)ps("Set-Clipboard -Value '"+value+"' -ErrorAction Stop");else command("/usr/bin/xclip",["-selection","clipboard","-in","-target","UTF8_STRING"],{input:value,stdio:["pipe","ignore","ignore"]})}catch{throw Error("clipboard-seed")}
 assert.equal(readClipboard(),value);return value
}
function clipboardBody(value,expected){const format=value===expected?"LF":windows&&value===expected.replaceAll("\n","\r\n")?"CRLF":null;checked(format,"clipboard-body");return {format,digest:sha(expected),actualDigest:sha(value),bytes:Buffer.byteLength(expected),actualBytes:Buffer.byteLength(value)}}
function unchangedClipboard(value){checked(readClipboard()===value,"unexpected-clipboard-write")}
async function snap(stage){
 await wait("owned-frame",'document.querySelector(".app-shell")!==null && location.hostname==='+(windows?'"tauri.localhost"':'"localhost"'))
 const b=await host.screenshot();checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot");await write(join(out,stage+".png"),b);result.screenshots.push(stage+".png")
}

async function signal(name){
 const target=join(ctl,name+"-"+terminalId),temporary=target+".pending"
 await write(temporary,"ok")
 try{await link(temporary,target)}finally{await unlink(temporary)}
}
async function paint(stage){
 await signal("paint-"+stage)
 const value=await until("native-paint",async()=>{await checkNoDenied();try{return await readFile(join(ctl,"painted-"+stage+"-"+terminalId),"utf8")}catch(x){if(x.code==="ENOENT")return false;throw x}})
 const m=/^(\d{1,3}) (\d{1,3})$/.exec(value);checked(m,"pty-grid");currentGrid={cols:Number(m[1]),rows:Number(m[2])};checked(currentGrid.cols>=60&&currentGrid.cols<=240&&currentGrid.rows>=15&&currentGrid.rows<=100,"pty-grid");result.paint.push({stage,...currentGrid});return currentGrid
}
const tags={"open-good":"longprobeopengood","open-bad":"longprobeopenbad","close-good":"longprobeclosegood","close-bad":"longprobeclosebad"}
async function findPaint(stage){
 await click(active+" .terminal-buffer-find-trigger");await wait("find-focus",focused(findInput));await host.text(tags[stage])
 await wait("find-query",q(findInput)+".value==="+JSON.stringify(tags[stage]));await host.key("Enter")
 await wait("actual-pty-marker",q(findStatus)+"?.textContent==='Match selected.'");await host.key("Escape")
 await wait("find-closed",q(find)+".hidden && "+focused(textarea));await checkNoDenied()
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
async function ownedReceiverCount(){
 if(windows){const value=Buffer.from(receiver).toString("base64"),count=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); @(Get-CimInstance Win32_Process -Filter \"Name = 'receiver.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $p }).Count");checked(/^\d+$/.test(count),"receiver-process-count");return Number(count)}
 let count=0;for(const name of await readdir("/proc"))if(/^\d+$/.test(name)){try{if(await realpath("/proc/"+name+"/exe")===receiver)count++}catch(x){if(!["ENOENT","EACCES","EPERM"].includes(x.code))throw x}}
 return count
}
async function stopped(){
 await until("receiver-exit",async()=>{if(windows)return ps("if (Get-Process -Id "+receiverPid+" -ErrorAction SilentlyContinue) {'running'}else{'gone'}")==="gone";try{await realpath("/proc/"+receiverPid+"/exe");return false}catch(x){if(x.code==="ENOENT")return true;throw x}})
}
const LEASE_NAME="copy-a.jsonl.omp-desktop.lock",LEASE_MAX=64*1024
async function checkFixtureUnchanged(leaseState,stage){
 // While a Windows lease is locked, never include its raw data in a general
 // inventory. Only our exact owned sidecar is special-cased below.
 const inventoryNow=await inventory(fixture.sessions,new Set([LEASE_NAME]))
 assert.deepEqual(inventoryNow,sessionInventory)
 assert.deepEqual(await inventory(fixture.workspace),workspaceInventory)
 assert.deepEqual(await readFile(fixture.outside),outsideBaseline)
 const before=Buffer.from(seedBytes,"utf8"),actual=await boundedBytes(session,LEASE_MAX),lease=join(fixture.sessions,LEASE_NAME)
 assert.deepEqual(actual,before)
 const record={stage,sessionInventory:inventoryHash(inventoryNow),workspaceInventory:inventoryHash(workspaceInventory),journalBytes:actual.length,journalDigest:sha(actual),lease:{state:leaseState}}
 if(leaseState==="absent")await absent(lease)
 else{
  const st=await lstat(lease,{bigint:true});checked(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.ino>0n&&keyPath(await realpath(lease))===keyPath(lease),"lease-file");await assertNonReparse(lease)
  const identity=st.dev+":"+st.ino,size=Number(st.size);checked(size>=0&&size<=LEASE_MAX,"lease-size")
  if(leaseIdentity!==null)checked(identity===leaseIdentity,"lease-replaced")
  record.lease={state:leaseState,size,sameFile:leaseIdentity===null?null:true,metadataRead:null}
  if(leaseState==="active"){
   checked(size>0,"lease-active-size");if(leaseIdentity===null){leaseIdentity=identity;leaseActiveSize=size}checked(size===leaseActiveSize,"lease-active-size-changed")
   const read=await activeLeaseBytes(lease,size)
   if(read.failed)throw Error("lease-read")
   if(read.blocked)record.lease.metadataRead=read.blocked
   else{Object.assign(record.lease,validateLeaseOwner(JSON.parse(read.data.toString("utf8")),result.desktopPid,session,windows,witnessStarted,Date.now()));const f=sha(read.data);if(leaseFingerprint!==null)checked(f===leaseFingerprint,"lease-owner-changed");else leaseFingerprint=f}
  }else{checked(leaseIdentity!==null&&size===0&&(await boundedBytes(lease,LEASE_MAX)).length===0,"lease-not-empty");record.lease.metadataRead="empty"}
  const fin=await lstat(lease,{bigint:true});checked(fin.ino===st.ino&&fin.dev===st.dev&&fin.size===st.size,"lease-race")
 }
 result.journalChecks.push(record);return record
}
async function clipboardProbe(){
 const card=".project-prompt-card",browse=card+" .card-heading button",file=card+" .project-prompt-file",preview=card+" .project-prompt-preview",copy=preview+" .markdown-copy-button"
 const candidates=windows?["check/ignore.md",PROMPT_REL]:[PROMPT_REL]
 await click(browse);await wait("prompt-catalog",`JSON.stringify([...document.querySelectorAll(${JSON.stringify(file)})].map(n=>n.textContent.trim()))===${JSON.stringify(JSON.stringify(candidates))}`)
 // Unix catalog checks st_nlink up front. Windows catalog is intentionally
 // cheaper: it lists an ordinary-looking hardlink but rejects on opening the
 // pinned handle (GetFileInformationByHandle nNumberOfLinks != 1).
 const rejectedSeed=sentinel("prompt-hardlink");let hardlinkState="omitted-in-catalog"
 if(windows){
  await click(card+" .project-prompt-list li:first-child .project-prompt-file")
  await wait("prompt-hardlink-refused",q(preview+" h3")+"?.textContent==='check/ignore.md' && "+q(preview+" [role=status]")+"?.textContent==='This file is unavailable, has changed, or cannot be previewed. Select it again or close the list.' && "+count(preview+" textarea")+"===0 && "+count(copy)+"===0")
  hardlinkState="listed-but-read-refused"
 }
 unchangedClipboard(rejectedSeed)
 await click(card+" .project-prompt-list li:last-child .project-prompt-file");await wait("prompt-preview",one(preview+" textarea")+" && "+q(preview+" textarea")+".readOnly && "+q(preview+" textarea")+".value==="+JSON.stringify(PROMPT)+" && "+q(preview+" h3")+".textContent==="+JSON.stringify(PROMPT_REL))
 checked(await host.evaluate(count(".terminal-tab")+"===0"),"prompt-opened-terminal")
 const seed=sentinel("prompt-copy");unchangedClipboard(seed);await click(copy)
 await wait("prompt-copy-ack",q(copy+" [role=status]")+"?.textContent==='Copied'")
 result.prompt={catalogCount:candidates.length,hardlinkState,hardlinkClipboardUnchanged:true,sourceExact:true,clipboard:clipboardBody(readClipboard(),PROMPT),trustedClicks:(await observed()).prompt}
 assert.deepEqual(result.prompt.trustedClicks,[true]);await snap("prompt")
 await click(browse);await wait("prompt-closed",q(browse)+".getAttribute('aria-expanded')==='false'");await checkNoDenied()
}
async function installObserve(){await host.evaluate(`(()=>{const a={prompt:[],cancel:[],accept:[]};window.__cargo641=a;document.addEventListener('click',ev=>{if(ev.target.closest('.project-prompt-preview .markdown-copy-button'))a.prompt.push(ev.isTrusted);if(ev.target.closest('.session-deletion-cancel'))a.cancel.push(ev.isTrusted);if(ev.target.closest('.session-deletion-accept'))a.accept.push(ev.isTrusted)},true);return true})()`)}
const observed=()=>host.evaluate("JSON.parse(JSON.stringify(window.__cargo641))")
// Compute a literal selector for the unique actual visible row, without writing
// attributes or injecting focus. Age marker is independent of the twin title.
function findRowExpr(age){return `(()=>{const rows=[...document.querySelectorAll('.session-list .session-item')].filter(r=>r.querySelector('.session-select')?.getAttribute('aria-label')===${JSON.stringify(TITLE)}&&[...r.querySelectorAll('.session-copy > small > span')].some(s=>s.textContent===${JSON.stringify(age)}));if(rows.length!==1)return false;let el=rows[0],parts=[];while(el&&el!==document.body){const par=el.parentElement;if(!par)return false;parts.unshift(el.tagName.toLowerCase()+':nth-child('+(Array.from(par.children).indexOf(el)+1)+')');el=par;}return 'body>'+parts.join('>')})()`}
async function row(age){const selector=await wait("exact-row",findRowExpr(age));checked(typeof selector==="string"&&selector.startsWith("body>"),"row-selector");return selector}
async function rowAction(age,suffix){const sel=(await row(age))+suffix;await wait("exact-row-action",one(sel)+" && !"+q(sel)+".disabled"+(suffix.includes(".session-play")||suffix.includes(".session-delete")?" && Number(getComputedStyle("+q(sel)+").opacity)>=0.99":""));checked(await host.evaluate(`(${findRowExpr(age)})===${JSON.stringify(sel.slice(0,-suffix.length))}`),"row-changed");await host.click(sel)}
async function assertTwins(){await row(AGE_A);await row(AGE_B);checked(await host.evaluate(count('.session-list .session-item')+'===2'),"unexpected-sessions")}
async function openDelete(){await rowAction(AGE_A," .session-select");await rowAction(AGE_A," .session-delete");const d=".session-deletion-dialog";await wait("delete-confirm",one(d)+" && "+q(d)+".getAttribute('aria-modal')==='true' && "+q(d+" .session-deletion-path")+"?.textContent==="+JSON.stringify(session)+" && "+q(d+" .session-deletion-folder")+"?.textContent==="+JSON.stringify("Recorded project folder: "+fixture.workspace)+" && "+q(d+" .session-deletion-created")+"?.textContent==="+JSON.stringify("Recorded creation timestamp: "+CREATED)+" && "+count(d+" .session-deletion-reclaim-check")+"===0 && "+q('.app-shell')+".hasAttribute('inert') && !"+q(d+" .session-deletion-accept")+".disabled");return d}
async function deleteProbe(){
 const before=await inventory(fixture.sessions),beforeHash=inventoryHash(before)
 let d=await openDelete();await click(d+" .session-deletion-cancel");await wait("delete-cancelled",count(d)+"===0");await assertTwins();assert.deepEqual(await inventory(fixture.sessions),before)
 result.deletion={cancelled:true,cancelInventory:beforeHash,exactTargetDialog:true};d=await openDelete();await snap("delete-confirm")
 await click(d+" .session-deletion-accept");await wait("delete-accepted",count(d)+"===0 && "+count('.session-list .session-item')+"===1");await row(AGE_B)
 const after=await until("exact-deletion",async()=>{const v=await inventory(fixture.sessions);return verifyDeletion(before,v).ok?v:false})
 const verified=verifyDeletion(before,after);checked(verified.ok,"delete-inventory");assert.deepEqual(await inventory(fixture.workspace),workspaceInventory);assert.deepEqual(await readFile(fixture.outside),outsideBaseline)
 const ev=await observed();assert.deepEqual(ev,{prompt:[true],cancel:[true],accept:[true]});result.deletion={...result.deletion,...verified,afterInventory:inventoryHash(after),trustedCancels:ev.cancel.length,trustedAccepts:ev.accept.length,workspaceUnchanged:true,outsideUnchanged:true};await checkNoDenied()
}
try{
 await checkpoint()
 checked(e.SOURCE_SHA===H&&git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
 receiver=await realpath(join(temp,windows?"receiver.exe":"receiver"));exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"))
 const lock=await readFile("product/src-tauri/Cargo.lock","utf8");checked(/\[\[package\]\]\nname = "libc"\nversion = "0\.2\.192"/.test(lock)&&/\[\[package\]\]\nname = "rustix"\nversion = "1\.1\.7"/.test(lock)&&sha(lock)==="3c36b9152e8235e2f312c1682384278f0d615b36f2f6557526f9e30ee560e6ca","cargo-lock")
 result.cargoLock=sha(lock);result.desktop=await hashFile(exe);result.receiver=await hashFile(receiver)
 await mark("fixture");await seed();await checkFixtureUnchanged("absent","prelaunch")
 await mark("startup");host=await launch(root,appEnv,exe);result.engine=host.engine;result.engineVersion=host.version;result.desktopPid=host.pid;await host.resize(1400,880);await installObserve();await wait("ready",one(".runtime-pill.is-ready"));await assertTwins()
 result.metadataStartup=await until("startup-config",async()=>{await checkNoDenied();const v=await metadata(true);if(!v||!requiredMetadata.every(k=>(v[k]??0)>=1))return false;return await host.evaluate('!Array.from(document.querySelectorAll(".app-notices .app-notice-text strong")).some(n=>["Loading OMP configuration…","Could not load OMP configuration"].includes(n.textContent.trim()))')&&v},25000)
 result.settingsBaseline=await checkSettings();await mark("prompt");await clipboardProbe();await checkFixtureUnchanged("absent","after-prompt")
 await mark("resume");await assertTwins();await rowAction(AGE_A," .session-select");await rowAction(AGE_A,' .session-play[title="Resume session"]')
 const ready=await until("resume-pty",async()=>{const names=(await checkNoDenied()).filter(n=>n.startsWith("ready-terminal-"+host.pid+"-"));if(names.length!==1)return false;const m=/^copy-a\.jsonl\n([1-9]\d*)\n$/.exec(await readFile(join(ctl,names[0]),"utf8"));return m?{name:names[0],pid:Number(m[1])}:false})
 terminalId=ready.name.slice(6);receiverPid=ready.pid;result.terminalId=terminalId;result.receiverPid=receiverPid;const lineage=await attest();checked(terminalId.startsWith("terminal-"+host.pid+"-")&&receiverPid!==host.pid,"actual-pty-owner")
 await wait("one-terminal",count(".terminal-tab")+"===1 && "+one(screen));await checkFixtureUnchanged("active","before-pty");await click(screen);await wait("raw-focus",focused(textarea))
 for(const [name,act] of [["z",()=>host.text("z")],["enter",()=>host.key("Enter")]]){await signal("calibrate-"+name);await act();await until("raw-calibration",async()=>{await checkNoDenied();try{return (await readFile(join(ctl,"calibrated-"+name+"-"+terminalId),"utf8"))==="1"}catch(x){if(x.code==="ENOENT")return false;throw x}})}
 await mark("pty");await paint("open-good");await findPaint("open-good");await snap("pty");assert.deepEqual(await attest(),lineage);await checkFixtureUnchanged("active","before-exit")
 await signal("paint-finish");await wait("actual-successful-exit",count(".terminal-tab")+"===1 && "+one('.terminal-tab.is-exited > button[aria-label$=" — Process completed successfully"]'));await stopped();await checkFixtureUnchanged("released","after-exit");await until("receiver-cleanup",async()=>await ownedReceiverCount()===0)
 await click('.terminal-tab.is-exited .tab-close');await wait("tab-closed",count('.terminal-tab')+'===0');await assertTwins();await mark("delete");await deleteProbe();await checkOrdinary();result.settingsFinal=await checkSettings();assert.equal(result.settingsFinal,result.settingsBaseline)
 await mark("final");const names=(await checkNoDenied()).sort(),expected=["metadata","ready-"+terminalId,"done-"+terminalId,"calibrated-z-"+terminalId,"calibrated-enter-"+terminalId,"painted-open-good-"+terminalId].sort();assert.deepEqual(names,expected);checked((await readFile(join(ctl,"done-"+terminalId),"utf8"))==="ok","receiver-finished");const calibrated=await Promise.all(["z","enter"].map(async n=>await readFile(join(ctl,"calibrated-"+n+"-"+terminalId),"utf8")));assert.deepEqual(calibrated,["1","1"]);result.verifiedInput={calibrated:2,unexpected:0};result.successfulExit=true
 result.metadataFinal=await metadata();checked(requiredMetadata.every(k=>result.metadataFinal[k]>=1),"metadata-completion");await host.stop();host=null;await stopped();await checkOrdinary();result.ordinaryProtectedPathsAbsent=true;result.status="passed";await mark("complete")
}catch(err){result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(err?.message)?err.message:err?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native dependency proof stopped:",phase,result.code);try{await checkNoDenied()}catch{}await checkpoint()}
finally{try{await host?.stop()}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}if(ordinaryProtectedPaths.length){try{await checkOrdinary();result.ordinaryProtectedPathsAbsent=true}catch{result.ordinaryProtectedPathsAbsent=false;result.status="failed";result.cleanup="ordinary-profile-path";process.exitCode=1}await checkpoint()}}
