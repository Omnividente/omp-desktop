// One-shot hosted stock .9 guard-only proof. Exact unmodified R6; no candidate model admission.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,readlink,realpath,rename,stat,writeFile} from "node:fs/promises"
import {join,dirname,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./host.mjs"
import {cleanupPreflight,finishCleanup,exactRows} from "./daemon-cleanup.mjs"
import {publishMarker} from "./marker.mjs"
import {makeYieldProvider} from "./provider.mjs"
import {restrict,finishOwnedCleanup,finishEgress} from "./firewall.mjs"
import {mayDefer,physicalFacts,assertPrefix,readOwnedJournal,canonicalDigest} from "./journal-receipt.mjs"
import {inspectObserverRows} from "./lifecycle.mjs"
import {assertLoopbackNamespace,attestLinux,exactLinuxAbsent,linuxOriginalGone} from "./linux-isolation.mjs"
import {H,T,CORE,REG,STOCK,P,FIRST,SECOND,PROMPT,QUESTION,FORM_REPLY,POST,LEGEND,profile,stockWireContext,wireReminderProof} from "./contract.mjs"
const env=process.env,BR="refs/heads/dot/proof-live-controls-1990-guard-w6-linux-once"
const checked=(b,c)=>{if(!b)throw Error(c)},git=(d,...a)=>execFileSync("git",["-C",d,...a],{encoding:"utf8"}).trim()
checked(!windows&&process.platform==="linux"&&env.RUNNER_OS==="Linux"&&env.GITHUB_ACTIONS==="true"&&env.RUNNER_ENVIRONMENT==="github-hosted"&&env.RUNNER_ARCH==="X64"&&env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&env.GITHUB_EVENT_NAME==="push"&&env.GITHUB_REF===BR&&env.GITHUB_RUN_ATTEMPT==="1"&&process.argv.length===2,"hosted-only")
checked(git(".","rev-parse","HEAD")===env.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
const ns=await assertLoopbackNamespace(env.OMP_WITNESS_OUTER_NETNS)
const pidNs=await readlink("/proc/self/ns/pid"),procStatus=await readFile("/proc/self/status","utf8")
checked(/^pid:\[\d+\]$/.test(env.OMP_WITNESS_OUTER_PIDNS)&&/^pid:\[\d+\]$/.test(pidNs)&&env.OMP_WITNESS_OUTER_PIDNS!==pidNs&&await readlink("/proc/self")===String(process.pid),"linux-private-proc")
for(const field of ["CapInh","CapPrm","CapEff","CapBnd","CapAmb"])checked(new RegExp("^"+field+":\\s+0+$","m").test(procStatus),"linux-privileges")
checked(/^NoNewPrivs:\s+1$/m.test(procStatus)&&/^Groups:\s*$/m.test(procStatus),"linux-privileges")
const f={version:STOCK.version,registrations:2,streaming:true},asset=STOCK[process.platform]
const root=await realpath(await mkdtemp(join(await realpath(env.RUNNER_TEMP),"gui-yield-"))),p=n=>join(root,n),out=join(env.RUNNER_TEMP,"native-evidence")
const exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop")),cli=await realpath(join(env.RUNNER_TEMP,"omp-stock-"+f.version,windows?"omp.exe":"omp"))
const digest=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
checked(await digest(cli)===asset.sha&&(await stat(cli)).size===asset.bytes,"official-binary")
const coreSha=await digest("product/src-tauri/resources/session-effort-core.mjs"),registrationSha=await digest("product/src-tauri/resources/session-effort.ts");
checked(coreSha===CORE&&registrationSha===REG,"exact-core")
const result={source:H,tree:T,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,os:env.RUNNER_OS,desktop:await digest(exe),coreSha,registrationSha,runtimeVersion:null,runtimeSha:asset.sha,releaseId:STOCK.releaseId,assetId:asset.assetId,status:"running",case:"guard-1990",stages:[],actions:[],guardPhases:[],transportPeer:"not-directly-observed; product requires original PID",runtimeGeneration:"not-directly-observed"}
let host,phase="fixture",appEnv,ordinaryHome,ordinaryProtectedPaths=[],daemonFixture,daemonPre,launched,egress,knownLinuxLineage;
const rootStat=await lstat(root);checked(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&rootStat.uid===process.getuid()&&rootStat.gid===process.getgid()&&(rootStat.mode&0o077)===0,"fixture-root")
const wire=stockWireContext(p("workspace"));result.wireReminder=wireReminderProof(wire)
const provider=await makeYieldProvider(wire),port=provider.port
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const dest=join(out,"yield-guard.json"),tmp=dest+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
const mark=async name=>{phase=name;result.stages.push(name);await checkpoint()}
await checkpoint()
const absent=async q=>{try{await lstat(q)}catch(x){if(x.code==="ENOENT")return;throw x}throw Error("nonempty-profile")}
async function assertOrdinaryProtectedPathsAbsent(){for(const x of ordinaryProtectedPaths)await absent(x)}
async function assertOwnedWindowsDirectory(path,verifyAttribute=true){
 // Only our freshly allocated fixture tree, never ambient paths.
 const r=relative(root,path);checked(r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r),"windows-fixture-directory")
 const st=await lstat(path);checked(st.isDirectory()&&!st.isSymbolicLink()&&(await realpath(path)).toLowerCase()===path.toLowerCase(),"windows-fixture-directory")
 if(!verifyAttribute)return
 const encoded=Buffer.from(path,"utf8").toString("base64")
 checked(ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+encoded+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==="plain","windows-fixture-directory")
}
const knownFolderNames=["roaming","local","profile"],knownFolderClasses=["unresolved","invalid","fixture-expected","ordinary-host","fixture-other","outside"]
const exactKeys=(v,names)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("|")===names.slice().sort().join("|")
function knownFolderSample(v){
 checked(exactKeys(v,["hresult","pathClass","exists","reparse"])&&Number.isInteger(v.hresult)&&v.hresult>=-2147483648&&v.hresult<=2147483647&&knownFolderClasses.includes(v.pathClass),"windows-known-folder-shape")
 if(v.hresult!==0)checked(v.pathClass==="unresolved"&&v.exists===null&&v.reparse===null,"windows-known-folder-shape")
 if(["fixture-expected","ordinary-host"].includes(v.pathClass)){
  checked(v.hresult===0&&typeof v.exists==="boolean","windows-known-folder-shape")
  checked(v.pathClass==="fixture-expected"&&v.exists?typeof v.reparse==="boolean":v.reparse===null,"windows-known-folder-shape")
 }else checked(v.exists===null&&v.reparse===null,"windows-known-folder-shape")
 return {hresult:v.hresult,pathClass:v.pathClass,exists:v.exists,reparse:v.reparse}
}
function knownFolderSnapshot(s){
 checked(exactKeys(s,knownFolderNames),"windows-known-folder-shape")
 return Object.fromEntries(knownFolderNames.map(n=>{
  checked(exactKeys(s[n],["verified","dontVerify"]),"windows-known-folder-shape")
  return [n,{verified:knownFolderSample(s[n].verified),dontVerify:knownFolderSample(s[n].dontVerify)}]
 }))
}
const knownFolderExact=f=>[f.verified,f.dontVerify].every(v=>v.hresult===0&&v.pathClass==="fixture-expected"&&v.exists===true&&v.reparse===false)
function knownFolderChild(file,args,childEnv){
 const start=performance.now(),probe=spawnSync(file,args,{cwd:root,env:childEnv,stdio:["ignore","pipe","pipe"],windowsHide:true,timeout:30000,maxBuffer:4096})
 const receipt={outcome:probe.error?(probe.error.code==="ETIMEDOUT"?"timeout":probe.error.code==="ENOBUFS"?"output-limit":"spawn-error"):probe.signal!==null?"signaled":probe.status===0?"exited":"nonzero",exitCode:Number.isSafeInteger(probe.status)&&probe.status>=0&&probe.status<=255?probe.status:null,elapsedMs:Math.min(60000,Math.max(0,Math.round(performance.now()-start))),stdoutBytes:Buffer.isBuffer(probe.stdout)?Math.min(probe.stdout.length,4097):null,stderrBytes:Buffer.isBuffer(probe.stderr)?Math.min(probe.stderr.length,4097):null}
 return {probe,receipt}
}
async function windowsFolderPreflight(f){
 // W1a proved flags=0 failed until synthetic AppData existed. Reuse its
 // byte-identical direct Win32 API probe with the final exact env, not .NET
 // GetFolderPath or APPDATA alone. A compiler-only profile stays separate.
 const d={compiler:null,resolver:null,folders:null,ordinaryProtectedPathsAbsent:false,accepted:false}
 result.windowsKnownFolders=d
 try{
  const csc=join(env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),exe=p("known-folder-probe.exe")
  checked((await lstat(csc)).isFile(),"windows-known-folder-fixture");await absent(exe)
  const source=await realpath(".github/scripts/native-smoke/live-controls-1990-guard/known-folder-probe.cs")
  const compilerHome=p("known-folder-compiler-home"),compilerMatch=compilerHome.match(/^([A-Za-z]:)(\\.*)$/);checked(compilerMatch,"windows-known-folder-fixture")
  const compilerRoaming=join(compilerHome,"AppData","Roaming"),compilerLocal=join(compilerHome,"AppData","Local")
  await mkdir(compilerRoaming,{recursive:true,mode:0o700});await mkdir(compilerLocal,{mode:0o700})
  const compilerEnv={...appEnv,HOME:compilerHome,USERPROFILE:compilerHome,HOMEDRIVE:compilerMatch[1],HOMEPATH:compilerMatch[2],APPDATA:compilerRoaming,LOCALAPPDATA:compilerLocal}
  const compile=knownFolderChild(csc,["/nologo","/target:exe","/platform:x64","/out:"+exe,source],compilerEnv)
  d.compiler=compile.receipt
  checked(d.compiler.outcome==="exited"&&d.compiler.exitCode===0&&(await lstat(exe)).isFile(),"windows-known-folder-fixture")
  for(const path of [p("home"),p("home/AppData"),appEnv.APPDATA,appEnv.LOCALAPPDATA])await assertOwnedWindowsDirectory(path,false)
  const {probe,receipt}=knownFolderChild(exe,[root,p("home"),f.Roaming,f.Local,f.Home],appEnv)
  d.resolver=receipt
  checked(receipt.outcome==="exited"&&receipt.exitCode===0&&receipt.stdoutBytes!==null&&receipt.stdoutBytes<=4096&&receipt.stderrBytes===0,"windows-known-folder-fixture")
  d.folders=knownFolderSnapshot(JSON.parse(probe.stdout.toString("utf8")))
  d.accepted=knownFolderExact(d.folders.roaming)&&knownFolderExact(d.folders.local)
 }catch{/* No raw errors, child env, process arguments or paths in artifact. */}
 try{await assertOrdinaryProtectedPathsAbsent();d.ordinaryProtectedPathsAbsent=true}catch{/* fail closed, no ambient cleanup */}
 d.accepted&&=d.ordinaryProtectedPathsAbsent
 await checkpoint()
 if(!d.accepted){result.status="failed";result.failure=phase;result.code="windows-known-folder-fixture";await checkpoint();throw Error("windows-known-folder-fixture")}
}
async function attestRuntime(s){
 const pid=s.pid;checked(Number.isSafeInteger(pid)&&pid>0&&pid!==host.pid,"runtime-pid")
 if(!windows)return attestLinux(pid,host.pid,cli,exe,ns)
 {
  const ce=Buffer.from(cli,"utf8").toString("base64"),de=Buffer.from(exe,"utf8").toString("base64");
  const script=`$cli=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${ce}')); $desktop=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${de}'));
Add-Type -Name WitnessJob -Namespace Smoke -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool i, uint p);
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)] [return: System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Bool)] public static extern bool IsProcessInJob(IntPtr p, IntPtr j, [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Bool)] out bool r);
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
'@
$rows=@(); $seen=@{}; $n=${pid}; $owner=${host.pid};
for($i=0;$i -lt 12;$i++){
 if($seen.ContainsKey($n) -or $n -le 0){throw 'ancestry'}; $seen[$n]=1
 $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$n)
 if(!$p -or !$p.ExecutablePath -or !$p.CreationDate){throw 'process'}
 if($n -eq $owner){if($p.ExecutablePath -ine $desktop){throw 'owner executable'}; $job=$null}
 else{
  if($p.ExecutablePath -ine $cli){throw 'runtime executable'}
  $h=[Smoke.WitnessJob]::OpenProcess(0x1000,$false,[uint32]$n); if(!$h){throw 'process handle'}
  try{$inJob=$false;if(![Smoke.WitnessJob]::IsProcessInJob($h,[IntPtr]::Zero,[ref]$inJob) -or !$inJob){throw 'job absent'};$job=$true}finally{[void][Smoke.WitnessJob]::CloseHandle($h)}
 }
 $rows+= [pscustomobject]@{pid=[int]$n;parent=[int]$p.ParentProcessId;start=[string]$p.CreationDate.ToUniversalTime().Ticks;job=$job}
 if($n -eq $owner){ConvertTo-Json -Compress -InputObject @($rows); return}
 $n=[int]$p.ParentProcessId
}
throw 'ancestry depth'`
  const rows=JSON.parse(ps(script));checked(Array.isArray(rows)&&rows.length>=2&&rows[0].pid===pid&&rows.at(-1).pid===host.pid&&rows.slice(0,-1).every(r=>r.job===true),"runtime-ancestry");return rows
 }

}
try{
for(const n of ["workspace","daemon","home","tmp","config","data","cache","codex","control"])await mkdir(p(n),{mode:0o700})
const keyList=windows?["SystemRoot","WINDIR","COMSPEC","SYSTEMDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432","PATHEXT","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","USERNAME","USERPROFILE","APPDATA","LOCALAPPDATA","HOMEDRIVE","HOMEPATH"]:["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","USER","LOGNAME"]
appEnv={...Object.fromEntries(keyList.filter(k=>env[k]).map(k=>[k,env[k]])),PATH:windows?env.SystemRoot+"\\System32;"+env.SystemRoot:"/usr/bin:/bin",HOME:p("home"),TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),OMP_EXECUTABLE:cli,PI_CODING_AGENT_DIR:p("home/.omp/agent"),CODEX_HOME:p("codex"),HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",OMP_OFFLINE:"1",OMP_SKIP_SETUP:"1",OMP_DAEMON_DIR:p("daemon"),OMP_DAEMON_IDLE_GRACE_MS:"1000",PI_NO_TITLE:"1",OTEL_SDK_DISABLED:"true",AWS_EC2_METADATA_DISABLED:"true",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",NO_UPDATE_NOTIFIER:"1"}
let config=p("config")
if(windows){
 const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"))
 checked(f.Home===env.USERPROFILE&&f.Local===env.LOCALAPPDATA&&f.Roaming===env.APPDATA,"known-folders")
 ordinaryHome=f.Home
 ordinaryProtectedPaths=[join(f.Roaming,"com.ompdesk.desktop"),join(f.Local,"com.ompdesk.desktop"),join(f.Home,".omp"),join(f.Home,".codex")]
 await assertOrdinaryProtectedPathsAbsent()
 const home=p("home"),match=home.match(/^([A-Za-z]:)(\\.*)$/);checked(match,"windows-fixture-home")
 const appData=join(home,"AppData"),roaming=join(appData,"Roaming"),local=join(appData,"Local")
 // The exact W1a discriminator found both missing targets under our
 // synthetic USERPROFILE, not the ordinary profile's known folders.
 await assertOwnedWindowsDirectory(home);await absent(appData)
 await mkdir(appData,{mode:0o700});await mkdir(roaming,{mode:0o700});await mkdir(local,{mode:0o700})
 for(const path of [appData,roaming,local])await assertOwnedWindowsDirectory(path)
 Object.assign(appEnv,{USERPROFILE:home,HOME:home,HOMEDRIVE:match[1],HOMEPATH:match[2],APPDATA:roaming,LOCALAPPDATA:local})
 config=roaming
 phase="windows-known-folder-fixture";await checkpoint();await windowsFolderPreflight(f);phase="fixture"
 await assertOrdinaryProtectedPathsAbsent()
}else {ordinaryHome=env.OMP_WITNESS_ORDINARY_HOME;checked(!!ordinaryHome&&ordinaryHome!==env.HOME&&await realpath(ordinaryHome)===ordinaryHome&&await realpath(env.HOME)===env.HOME&&(await lstat(ordinaryHome)).uid===process.getuid()&&(await lstat(env.HOME)).uid===process.getuid(),"host-home");ordinaryProtectedPaths=[ordinaryHome,env.HOME].flatMap(h=>[join(h,".omp"),join(h,".codex"),join(h,".config","com.ompdesk.desktop"),join(h,".local","share","com.ompdesk.desktop"),join(h,".cache","com.ompdesk.desktop")]);await assertOrdinaryProtectedPathsAbsent();result.linuxOrdinaryHomeScopes=2;Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp"),GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LANG:"C.UTF-8",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})}
const workspace=await realpath(p("workspace")),agent=p("home/.omp/agent"),sessions=join(agent,"sessions"),control=p("control"),appDir=join(config,"com.ompdesk.desktop")
const wsStat=await lstat(workspace);checked(workspace===p("workspace")&&wsStat.isDirectory()&&!wsStat.isSymbolicLink()&&wsStat.uid===process.getuid()&&wsStat.gid===process.getgid()&&(wsStat.mode&0o077)===0&&stockWireContext(workspace,wire.date).workspace===wire.workspace,"fixture-reminder-workspace")
await mkdir(appDir,{mode:0o700});await mkdir(sessions,{recursive:true,mode:0o700});await mkdir(join(agent,"extensions"),{mode:0o700});await mkdir(join(agent,"terminal-sessions"),{mode:0o700})
if(windows)await assertOwnedWindowsDirectory(appDir)
const first=FIRST,second=SECOND,models=[first,second]
await write(join(workspace,"fixture"),"matrix\n")
const modelsFile=join(agent,"models.yml"),configFile=join(agent,"config.yml"),settingsFile=join(appDir,"settings.json")
const stockProfile=profile(port)
await write(modelsFile,JSON.stringify(stockProfile.models)+"\n")
await write(configFile,JSON.stringify(stockProfile.config)+"\n")
await write(settingsFile,JSON.stringify({ompExecutable:cli,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],language:"en",railMode:"expanded",desktopTheme:"dark",providerEnv:{}})+"\n")
const observerFile=join(agent,"extensions/effort-gui-observer.ts")
const template=await readFile(new URL("./observer.ts",import.meta.url),"utf8")
checked(template.split("__NATIVE_GUI_FIXTURE__").length===2,"observer-template")
await write(observerFile,template.replace("__NATIVE_GUI_FIXTURE__",JSON.stringify({workspace,home:p("home"),sessions,control,models,version:f.version,registrations:f.registrations,streaming:true,prompt:PROMPT,formReply:FORM_REPLY,post:POST,judgeBase:"http://127.0.0.1:"+port})))
const profiles=await Promise.all([configFile,modelsFile,observerFile].map(x=>readFile(x)))
daemonFixture={cli,root,version:f.version,home:p("home"),dir:p("daemon"),workspace,env:appEnv}
daemonPre=await cleanupPreflight(daemonFixture)
result.egress={effectivePolicy:false,scope:windows?"exact desktop and stock executable; non-loopback block":"isolated loopback-only network namespace",externalProbe:false,initialProcessesAbsent:false,cleanupStatus:"setup-unverified",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}
await mark("egress")
if(windows)egress=await restrict(exe,cli)
else {result.egress.step="net-recheck";await checkpoint();checked(await assertLoopbackNamespace(env.OMP_WITNESS_OUTER_NETNS)===ns&&await readlink("/proc/self/ns/pid")===pidNs,"linux-namespace");result.egress.step="process-absence";await checkpoint();await exactLinuxAbsent([exe,cli],ns);result.egress.step="admitted";result.egress.privatePidNamespace=true;result.egress.noPrivilege=true}
Object.assign(result.egress,{effectivePolicy:true,initialProcessesAbsent:true,cleanupStatus:"active"});launched=Date.now()
const probe=spawnSync(cli,["--version"],{cwd:workspace,env:appEnv,stdio:["ignore","pipe","pipe"],timeout:10000,maxBuffer:256,windowsHide:true})
checked(!probe.error&&probe.status===0&&probe.signal===null&&["omp/"+f.version+"\n","omp/"+f.version+"\r\n"].includes(probe.stdout?.toString("utf8"))&&probe.stderr.length<=256,"runtime-version")
result.runtimeVersion=f.version;await mark("launch")
host=await launch(root,appEnv,exe);result.engine=host.engine;result.engineVersion=host.version
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",visible=s=>q(s)+"?.getClientRects().length>0",wait=(n,e)=>until(n,()=>host.evaluate(e),35000)
const thinking=".terminal-meta .session-thinking-select",model=".terminal-meta .session-model-select",xterm=".terminal-pane.is-active .xterm-screen",textarea=".terminal-pane.is-active .xterm-helper-textarea"
const focus=s=>"document.hasFocus()&&document.activeElement==="+q(s)
const one=s=>count(s)+"===1&&"+visible(s)
async function click(s){await wait("action-ready",one(s)+"&&!"+q(s)+".disabled");await host.click(s)}
const recordsFile=join(control,"observations.jsonl")
async function records(){let raw;try{raw=await readFile(recordsFile,"utf8")}catch(e){if(e.code==="ENOENT")return [];throw e}
 checked(Buffer.byteLength(raw)<=256*1024,"observer-cap")
 const end=raw.lastIndexOf("\n");if(end<0)return []
 const rows=raw.slice(0,end).split("\n").filter(Boolean).map(x=>JSON.parse(x))
 const inspected=inspectObserverRows(rows,f.registrations)
 if(inspected.failure){result.observerFailure=inspected.failure;throw Error("observer-"+inspected.failure.code)}
 return rows
}
async function state(n,matcher=()=>true){return until("observer-state",async()=>{const rows=await records(),latest=rows.filter(r=>r.type==="state"&&r.n===n).at(-1);return latest&&latest.policy===true&&latest.grantErased===true&&matcher(latest)?latest:false},35000)}
const label={off:"Off",minimal:"Minimal",low:"Low",medium:"Medium",high:"High",xhigh:"Extra high",max:"Maximum",persistent:"Sustained reasoning",auto:"Automatic"}
function domState(){
 const root=document.querySelector(".terminal-meta"),m=root?.querySelector(".session-model-select"),t=root?.querySelector(".session-thinking-select"),c=root?.querySelector(".session-live-effort-value"),l=c?.querySelector(":scope > span")
 if(!m||!t||!l)return null
 const metrics=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}}
 const on=el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.x>=0&&r.y>=0&&r.right<=innerWidth+.5&&r.bottom<=innerHeight+.5}
 const options=el=>Array.from(el.options).filter(o=>!o.disabled).map(o=>o.value)
 const a=metrics(m),b=metrics(t),hit=metrics(l)
 const nonOverlap=a.right<=b.x+.5||b.right<=a.x+.5||a.bottom<=b.y+.5||b.bottom<=a.y+.5
 const a11y=t.getAttribute("aria-describedby")?.split(" ").every(id=>!!document.getElementById(id))
 return {model:m.value,effort:t.value,modelDisabled:m.disabled,effortDisabled:t.disabled,modelOptions:options(m),effortOptions:options(t),caption:l.textContent?.trim(),option:t.selectedOptions[0]?.textContent?.trim(),modelHint:m.title,effortHint:t.title,
 visible:on(m)&&on(t)&&on(c)&&on(l),nonOverlap,a11y,captionHidden:c.getAttribute("aria-hidden")==="true",captionOpaque:getComputedStyle(c).opacity==="1"&&getComputedStyle(c).visibility==="visible",captionHit:document.elementFromPoint(hit.x+hit.w/2,hit.y+hit.h/2)===t&&getComputedStyle(c).pointerEvents==="none",captionFit:l.scrollWidth<=l.clientWidth+1&&l.scrollHeight<=l.clientHeight+1,
 modelRect:a,effortRect:b,captionRect:metrics(c),oneTab:document.querySelectorAll(".terminal-tab").length===1&&document.querySelectorAll(".terminal-pane.is-active").length===1,focused:document.hasFocus(),queued:[...root.querySelectorAll("button")].some(b=>b.textContent?.trim()==="Cancel selection")}
}
const sample=()=>host.evaluate("("+domState.toString()+")()")

const WAIT="OMP is preparing a question or waiting for your response or confirmation.",UNSUPPORTED="This version of OMP does not support this control."
const readyMatches=(v,s)=>v&&v.modelDisabled&&!v.effortDisabled&&v.model===s.model&&(!s.configured||v.effort===s.configured)&&v.modelHint.includes(UNSUPPORTED)&&v.caption===v.option&&v.effortHint.includes("Effective: "+label[s.effective])&&v.oneTab&&!v.queued
async function ui(s){return until("live-fixed-control",async()=>{const v=await sample();return readyMatches(v,s)?v:false},35000)}
const pendingMatches=v=>v&&v.modelDisabled&&v.effortDisabled&&v.modelHint.includes(WAIT)&&v.effortHint===WAIT&&v.oneTab&&!v.queued
const pendingState=r=>r.yieldPending===true&&r.toolApprovals===0&&r.planPending===false&&r.editor==="empty"
async function pendingUI(ms){return until("pending-ui",async()=>{const v=await sample();return pendingMatches(v)?v:false},ms)}
const hash=v=>createHash("sha256").update(typeof v==="string"?v:JSON.stringify(v)).digest("hex")
const identity=s=>hash(s.id+"\0"+s.path)
const same=(a,b)=>a.pid===b.pid&&a.id===b.id&&a.path===b.path
const userRow=x=>({kind:"user",id:x.id,digest:x.digest})
// The allocated session path may legitimately not exist before the first
// completed assistant message. Never force it onto disk. Check the exact
// fixture path/ancestors even when the file is absent; only the first-held
// stock receipt gate can defer a physical read, never a later missing file.
let freshLazy=false,materialized=false
const pendingPhysical=[]

const userFacts=async s=>{
 checked(s.onDisk===true,"journal-not-materialized")
 const facts=await until("physical-journal",async()=>{const raw=await readOwnedJournal(sessions,s.path),facts=physicalFacts(raw,s);if(!facts)return null;
  const rows=raw.trimEnd().split("\n").map(v=>JSON.parse(v)),usage=rows.filter(e=>e.type==="model_usage"&&["yield-to-ask","yield-to-ask:extract"].includes(e.purpose)).map(e=>({id:e.id,purpose:e.purpose,provider:e.provider,model:e.model,api:e.api,stopReason:e.stopReason,digest:canonicalDigest(e)}))
  if(usage.length!==s.guardUsage.length)return null
  assert.deepEqual(usage,s.guardUsage);return {...facts,guardUsers:s.guardUsers,guardUsage:usage}
 },15000)
 materialized=true;return facts
}
async function recordPhysical(action,s,n){
 const data=await readOwnedJournal(sessions,s.path)
 if(mayDefer(s,{freshLazy,materialized,absent:data===null,registration:n,held:provider.held()?.kind==="first",activeCount:provider.active().length})){
  checked(pendingPhysical.length<3,"journal-deferred-cap")
  action.physical={status:"deferred-first-held",onDisk:false,pathAbsent:true,assistantCount:0}
  pendingPhysical.push(action);return
 }
 const facts=await userFacts(s);assert.deepEqual(facts.journalRows,action.expectedPrefix,"physical-action-projection")
 action.physical={status:"verified",facts}
}
async function reconcileFirstJournal(s){
 checked(s.onDisk===true&&s.assistantCount===1&&s.users.length===1&&s.reads===0,"first-journal-materialization")
 const facts=await userFacts(s)
 checked(result.actions.length===1,"first-action-count")
 assert.deepEqual(facts.journalRows,result.actions[0].expectedPrefix,"first-journal-projection")
 for(const action of pendingPhysical){
  assert.deepEqual(facts.journalRows,action.expectedPrefix,"deferred-action-projection")
  action.physical={status:"verified-after-first-assistant",deferredFrom:action.physical,facts}
 }
 pendingPhysical.length=0;result.firstJournal=facts;await checkpoint()
}
const events=()=>host.evaluate("window.__guiSelections")
async function focusSelect(selector){
 await click(selector);await host.paintFrame();await wait("select-pointer-focus",focus(selector))
 await host.key("Escape");await wait("select-keyboard-focus",focus(selector));await host.paintFrame()
}
const stable=(a,b)=>{checked(same(a,b)&&a.model===b.model&&a.configured===b.configured&&a.effective===b.effective&&a.inputCount===b.inputCount&&a.editor===b.editor&&a.reads===b.reads,"changed-before-pick")
 assert.deepEqual(a.users,b.users);assert.deepEqual(a.models,b.models);assert.deepEqual(a.effort,b.effort);assert.deepEqual(a.journalRows,b.journalRows)}
async function choose(n,kind,target,matcher,expectedBefore){
 checked(kind==="effort","guard-only");const selector=thinking,before=await state(n,matcher),lineage=await attestRuntime(before)
 checked(same(before,expectedBefore),"action-owner");assert.deepEqual(before.journalRows,expectedBefore.journalRows,"action-before-projection")
 const v=await ui(before),options=kind==="model"?v.modelOptions:v.effortOptions,input=kind==="model"?v.model:v.effort
 const i=options.indexOf(input),j=options.indexOf(target)
 checked(j>=0&&i!==j&&before.editor==="empty","choice")
 const http=provider.rows.length,activeBefore=provider.active().length;await host.evaluate("window.__guiSelections=[]")
 await focusSelect(selector);stable(await state(n,matcher),before);assert.deepEqual(await events(),[])
 const current=await ui(before);checked((kind==="model"?current.model:current.effort)===input&&await host.evaluate(focus(selector)),"fresh-focus")
 const key=j===0?"Home":j===options.length-1?"End":j===i+1?"ArrowDown":j===i-1?"ArrowUp":null
 if(key)await host.key(key)
 else{
  // Use native popup selection as in the earlier Windows #648 run. Never
  // synthesize change, set value or retry an uncertain input.
  await click(selector);await host.paintFrame();checked(await host.evaluate(focus(selector)),"popup-focus")
  await host.key("Home");for(let k=0;k<j;k++){await host.paintFrame();await host.key("ArrowDown")}
  await host.paintFrame();assert.deepEqual(await events(),[]);await host.key("Enter")
 }
 const after=await state(n,r=>same(r,before)&&matcher(r)&&(kind==="model"?r.model===target&&r.models.length===before.models.length+1:r.configured===target&&r.effective===target&&r.effort.length===before.effort.length+1))
 await ui(after);await host.paintFrame()
 const settled=await state(n,r=>same(r,after)&&r.model===after.model&&r.configured===after.configured&&matcher(r))
 checked(settled.inputCount===before.inputCount&&settled.editor==="empty"&&settled.reads===before.reads&&provider.active().length===activeBefore&&(!before.idle||provider.rows.length===http),"unexpected-terminal-input")
 assert.deepEqual(settled.users,before.users);assertPrefix(before.journalRows,{journalRows:settled.journalRows})
 assert.deepEqual(settled.models.slice(0,before.models.length),before.models);assert.deepEqual(settled.effort.slice(0,before.effort.length),before.effort)
 if(kind==="model"){const add=settled.models.slice(before.models.length);checked(add.length===1&&add[0].model===target&&add[0].role==="temporary"&&add[0].fallback===false,"model-receipt")}
 else{const add=settled.effort.slice(before.effort.length);checked(settled.models.length===before.models.length&&add.length===1&&add[0].level===target&&add[0].configured===target,"effort-receipt")}
 assert.deepEqual(await events(),[{kind,value:target,trusted:true}]);assert.deepEqual(await attestRuntime(settled),lineage)
 const stockRow=(kind==="model"?settled.models:settled.effort).at(-1)
 const receipt=settled.journalRows.find(r=>r.kind===kind&&r.id===stockRow.id)
 checked(!!receipt,"stock-journal-receipt")
 assert.deepEqual(settled.journalRows,[...before.journalRows,receipt],"action-single-receipt")
 const action={kind,target,registration:n,trusted:true,actualReceipt:true,decodedInputDelta:0,activeProviderDelta:0,auxProviderDelta:provider.rows.length-http,session:identity(settled),pid:settled.pid,model:settled.model,configured:settled.configured,effective:settled.effective,receipt,expectedPrefix:settled.journalRows,physical:{status:"pending"}}
 // Persist the actual trusted UI and stock row receipt before touching disk;
 // a failed later materialization cannot erase this evidence or claim success.
 result.actions.push(action);await checkpoint()
 await recordPhysical(action,settled,n);await checkpoint();return settled
}
async function submit(n,text,old,type){
 checked(pendingPhysical.length===0,"journal-pending-before-input")
 const count=(await records()).filter(x=>x.type===type).length;await click(xterm);await wait("terminal-focus",focus(textarea));await host.text(text);await host.paintFrame()
 const typed=await state(n,r=>same(r,old)&&r.editor===text)
 assert.deepEqual(typed.journalRows,old.journalRows,"before-explicit-input")
 await host.key("Enter")
 await until("actual-input",async()=>{const rows=await records();return rows.filter(r=>r.type===type).length===count+1},35000)
}
const active=()=>provider.active()
const idle=r=>r.idle===true&&r.run===false&&r.stream===false&&r.agentStreaming===false&&r.editor==="empty"&&r.yieldPending===false
const streaming=r=>r.run===true&&r.stream===true&&r.agentStreaming===true&&r.editor==="empty"&&r.yieldPending===false
function request(n,level,users){const x=active()[n-1];checked(x?.n===n&&x.model==="alpha"&&x.effort===level&&x.users===users&&x.stream===true,"actual-provider-route")}
const countKinds=()=>Object.fromEntries(["active","judge","extract","title"].map(k=>[k,provider.rows.filter(r=>r.kind===k).length]))
function compactState(s){return {pid:s.pid,session:identity(s),run:s.run,yieldPending:s.yieldPending,toolApprovals:s.toolApprovals,planPending:s.planPending,inputCount:s.inputCount,model:s.model,configured:s.configured,effective:s.effective,userCount:s.users.length,journalRows:s.journalRows,guardUsers:s.guardUsers,guardUsage:s.guardUsage,yieldInputs:s.yieldInputs}}
async function seePending(kind,old,holdMs,clickDisabled=false){
 const h=await until("held-"+kind,()=>{const v=provider.held();return v?.kind===kind?v:false},35000)
 const deadline=h.at+holdMs
 const left=()=>Math.max(1,deadline-Date.now())
 const before=await until("pending-observer",async()=>{const rows=await records(),r=rows.filter(v=>v.type==="state"&&v.n===1).at(-1);return r&&same(r,old)&&pendingState(r)?r:false},left())
 assert.deepEqual(before.journalRows,old.journalRows,"guard-entry-projection")
 const v=await pendingUI(left())
 checked(provider.held()?.kind===kind&&Date.now()<deadline,"guard-deadline")
 const count=provider.rows.length;await host.evaluate("window.__guiSelections=[]");const disabledPointers=[]
 if(clickDisabled){for(const selector of [model,thinking]){checked(await host.evaluate(one(selector)+"&&"+q(selector)+".disabled"),"disabled-toolbar");const proof=await host.click(selector,true);checked(proof?.transport==="XTEST"&&proof.disabled===true&&proof.desktopPid===host.pid&&proof.desktopStart===host.processStart,"disabled-pointer-proof");disabledPointers.push({target:selector===model?"model":"effort",...proof})}}
 const after=await until("pending-observer",async()=>{const rows=await records(),r=rows.filter(v=>v.type==="state"&&v.n===1).at(-1);return r&&same(r,before)&&pendingState(r)?r:false},left())
 checked(after.inputCount===before.inputCount&&after.model===before.model&&after.configured===before.configured&&after.effective===before.effective&&provider.rows.length===count,"blocked-toolbar-change")
 assert.deepEqual(after.journalRows,before.journalRows);assert.deepEqual(await events(),[])
 const receipt={phase:kind,...compactState(after),modelDisabled:v.modelDisabled,effortDisabled:v.effortDisabled,help:v.effortHint,trustedDisabledPointer:clickDisabled,disabledPointers,providerDelta:0,ptyInputDelta:0}
 // Release in the stock timeout window, never auto-grant or run an actual answer.
 checked(Date.now()<deadline&&provider.held()?.kind===kind,"guard-deadline");provider.release(kind)
 result.guardPhases.push(receipt);await checkpoint();return after
}
async function proveForm(old){
 const before=await state(1,r=>same(r,old)&&pendingState(r)&&r.guardUsage.length===2);assert.deepEqual(before.journalRows,old.journalRows,"form-entry-projection");await pendingUI(35000)
 checked(!provider.held()&&active().length===1&&before.guardUsers.length===1,"form-phase")
 checked(before.guardUsage[0].purpose==="yield-to-ask"&&before.guardUsage[0].api==="typesafe"&&before.guardUsage[0].model==="judge"&&before.guardUsage[0].provider===P&&before.guardUsage[0].stopReason==="stop","judge-usage")
 checked(before.guardUsage[1].purpose==="yield-to-ask:extract"&&before.guardUsage[1].api==="openai-completions"&&before.guardUsage[1].model==="extractor"&&before.guardUsage[1].provider===P&&before.guardUsage[1].stopReason==="stop","extract-usage")
 const http=provider.rows.length;await host.evaluate("window.__guiSelections=[]")
 // Real built-in literal current-terminal buffer search, not xterm internals or fake DOM events.
 const prefix=".terminal-pane.is-active ",find=prefix+".terminal-buffer-find",fi=find+" input[type=search]"
 await click(prefix+".terminal-buffer-find-trigger");await wait("find-focus",focus(fi));await host.text(LEGEND);await wait("find-query",q(fi)+"?.value==="+JSON.stringify(LEGEND))
 await until("actual-form-text",async()=>{await click(find+' button[aria-label="Next match"]');return host.evaluate(q(find+' [role="status"]')+"?.textContent==='Match selected.'")},6000)
 await click(find+' button[aria-label="Close"]');await wait("form-terminal-focus",focus(textarea));await host.paintFrame()
 const mounted=await state(1,r=>same(r,before)&&pendingState(r))
 checked(provider.rows.length===http&&active().length===1&&mounted.inputCount===before.inputCount&&mounted.guardUsers.length===1,"form-before-human")
 assert.deepEqual(mounted.journalRows,before.journalRows);assert.deepEqual(await events(),[])
 result.form={...compactState(mounted),marker:LEGEND,bufferMatch:true,focusRestored:true,providerDelta:0,ptyInputDelta:0,noAnswerBeforeKeys:true};await checkpoint()
 // Sole radio: no checked default, Down moves the highlight, Enter explicitly picks and submits (stock model.ts).
 await host.key("ArrowDown")
 const down=await state(1,r=>same(r,mounted)&&pendingState(r)&&r.yieldInputs.some(i=>i.kind==="down")&&r.inputCount>mounted.inputCount)
 checked(active().length===1&&provider.rows.length===http&&down.guardUsers.length===1&&down.yieldInputs.filter(i=>i.kind==="down").length===1&&!down.yieldInputs.some(i=>i.kind==="enter"||i.kind==="other"),"form-down")
 assert.deepEqual(down.journalRows,mounted.journalRows)
 provider.armAnswer();await host.key("Enter")
 await until("held-continuation",()=>provider.held()?.kind==="continuation"&&active().length===2,35000)
 const answered=await state(1,r=>same(r,mounted)&&streaming(r)&&r.guardUsers.length===2&&r.guardUsers[1].kind==="answer")
 const raw=answered.yieldInputs.filter(i=>i.kind==="down"||i.kind==="enter")
 checked(raw.length===2&&raw[0].kind==="down"&&raw[1].kind==="enter"&&raw[0].at<=raw[1].at&&raw[1].at<=active()[1].at&&!answered.yieldInputs.some(i=>i.kind==="other"),"actual-form-input")
 checked(answered.guardUsers[0].digest===mounted.guardUsers[0].digest,"user-prefix")
 assert.deepEqual(answered.journalRows,[...mounted.journalRows,userRow(answered.guardUsers[1])],"form-single-answer-row")
 request(2,"low",2);await ui(answered);result.answer={...compactState(answered),trustedKeys:["ArrowDown","Enter"],stockAnswer:true,continuations:1,requestAt:active()[1].at};await userFacts(answered);await checkpoint();return answered
}

await host.resize(1400,880);await wait("workspace-ready",one(".new-session-button")+"&&document.querySelector('.app-shell')!==null")
await host.evaluate("(()=>{window.__guiSelections=[];document.addEventListener('change',e=>{const k=e.target.matches?.('.session-model-select')?'model':e.target.matches?.('.session-thinking-select')?'effort':null;if(k&&window.__guiSelections.length<16)window.__guiSelections.push({kind:k,value:e.target.value,trusted:e.isTrusted})},true);return true})()")
await mark("fresh");await click(".new-session-button");let s=await state(1,idle),lineage=await attestRuntime(s);await ui(s)
checked(s.model===first&&s.configured==="high"&&s.users.length===0&&s.messageCount===0&&s.resets===0&&s.editor==="empty","fresh-binding")
freshLazy=s.onDisk===false&&s.assistantCount===0
// Actual stock SessionManager cwd must be the exact owned POSIX spelling,
// canonical on disk, in the same original Desktop PID/start lineage.
checked(s.wireCwd===workspace&&await realpath(s.wireCwd)===workspace&&lineage.at(-1).start===host.processStart,"fixture-reminder-workspace")
result.wireReminder=await provider.bindWire(stockWireContext(s.wireCwd,wire.date))
if(!windows)knownLinuxLineage=lineage
result.owner={actor:s.pid,desktop:host.pid,lineage,session:identity(s),oneTab:true};result.freshJournalRows=s.journalRows;await checkpoint()
const baselineSettings=await readFile(settingsFile)
await mark("first-active");await submit(1,PROMPT,s,"human-input")
await until("held-first",()=>provider.held()?.kind==="first"&&active().length===1,35000)
s=await state(1,r=>same(r,s)&&streaming(r)&&r.users.length===1);request(1,"high",1)
assert.deepEqual(s.journalRows,[...result.freshJournalRows,userRow(s.guardUsers[0])],"first-single-user-row")
await mark("active-fixed");s=await choose(1,"effort","low",streaming,s);checked(provider.held()?.kind==="first"&&active().length===1,"original-request")
provider.release("first")
await mark("classifier");s=await seePending("judge",s,3050,false)
await mark("extraction");s=await seePending("extract",s,7850,true)
// Do not consume a judge/extraction timeout waiting for the physical file.
// Reconcile the completed first assistant and all deferred rows before any form answer.
await mark("first-physical-journal");s=await state(1,r=>same(r,s)&&pendingState(r)&&r.assistantCount===1&&r.onDisk===true&&r.guardUsage.length===2);await reconcileFirstJournal(s)
await mark("genuine-form");s=await proveForm(s)
await mark("fresh-active-fixed");s=await choose(1,"effort","high",streaming,s);checked(provider.held()?.kind==="continuation"&&active().length===2,"original-continuation")
const heldContinuationRows=s.journalRows;provider.release("continuation")
s=await state(1,r=>same(r,s)&&idle(r)&&r.guardUsers.length===2&&r.assistantCount===2);assert.deepEqual(s.journalRows,heldContinuationRows,"continuation-no-extra-row");await ui(s);provider.assertHealthy()
checked(active().length===2&&countKinds().judge===1&&countKinds().extract===1,"continuation-replay")
await mark("fresh-idle-fixed");s=await choose(1,"effort","medium",idle,s)
const beforePostRows=s.journalRows;await mark("explicit-post");await submit(1,POST,s,"human-input")
s=await state(1,r=>same(r,s)&&idle(r)&&r.guardUsers.length===3&&r.assistantCount===3);assert.deepEqual(s.journalRows,[...beforePostRows,userRow(s.guardUsers[2])],"post-single-user-row");await ui(s);request(3,"medium",3)
checked(s.reads===0&&s.resets===0&&s.guardUsage.length===2&&countKinds().judge===1&&countKinds().extract===1&&active().length===3&&pendingPhysical.length===0,"guard-work-count")
result.preReloadJournal=await userFacts(s);assert.deepEqual(await attestRuntime(s),lineage);await checkpoint()
await mark("unsupported-reload-keep");const beforeReload=s,http=provider.rows.length
await submit(1,"/reload keep",s,"reload-command")
s=await state(2,r=>same(r,beforeReload)&&idle(r))
checked(s.model===beforeReload.model&&s.configured===beforeReload.configured&&s.effective===beforeReload.effective&&s.messages===beforeReload.messages,"unknown-reload-state")
assert.deepEqual(s.journalRows,beforeReload.journalRows);assert.deepEqual(s.guardUsage,beforeReload.guardUsage);assert.deepEqual(await attestRuntime(s),lineage)
const blocked=await until("unknown-reload-fence",async()=>{const v=await sample();return v&&v.modelDisabled&&v.effortDisabled&&v.oneTab&&!v.queued?v:false},35000)
await delay(2800);const finalUI=await sample();checked(finalUI&&finalUI.modelDisabled&&finalUI.effortDisabled&&finalUI.oneTab&&!finalUI.queued,"unknown-reload-reopened")
s=await state(2,r=>same(r,s)&&idle(r));assert.deepEqual(await userFacts(s),result.preReloadJournal)
checked(provider.rows.length===http&&active().length===3,"unknown-reload-replay")
result.reloadFence={sameProcess:true,sameSession:true,providerDelta:0,modelDisabled:blocked.modelDisabled,effortDisabled:blocked.effortDisabled,stillDisabled:true,modelHint:finalUI.modelHint,effortHint:finalUI.effortHint}
result.finalJournal=await userFacts(s);await checkpoint()
const starts=(await records()).filter(x=>x.type==="start");checked(starts.length===2&&starts.every(x=>same(x,s)),"registrations")
result.exitProgress={markerPublished:false,shutdownObserved:false,childAbsent:false,profileCompared:false}
await mark("normal-exit");await publishMarker(join(control,"stop.json"),JSON.stringify({pid:s.pid,id:s.id,action:"stop"}))
result.exitProgress.markerPublished=true;await checkpoint()
await until("native-shutdown",async()=>{const r=await records();return r.at(-1)?.type==="shutdown-complete"&&r.at(-1)?.n===2},35000)
result.exitProgress.shutdownObserved=true;await checkpoint()
await until("native-child-exit",async()=>windows?!(await exactRows(cli)).some(row=>row.pid===s.pid):await linuxOriginalGone(lineage[0]),20000)
result.exitProgress.childAbsent=true;await checkpoint()
const observed=await records(),lifecycle=observed.filter(r=>r.type!=="state").map(r=>[r.type,r.n,r.command??r.message??null])
const shutdownEvents=observed.filter(r=>r.type==="shutdown-complete"||r.type==="reload-suspend").map(r=>({type:r.type,registration:r.n,reason:r.shutdownReason,reasonPresent:r.shutdownReasonPresent}))
assert.deepEqual(lifecycle,[["start",1,null],["human-input",1,1],["human-input",1,2],["reload-command",1,"/reload keep"],["reload-suspend",1,null],["start",2,null],["stop-requested",2,null],["shutdown-complete",2,null]])
assert.deepEqual(shutdownEvents,[{type:"reload-suspend",registration:1,reason:"reload",reasonPresent:true},{type:"shutdown-complete",registration:2,reason:"shutdown",reasonPresent:true}])
result.lifecycle=lifecycle;result.shutdownEvents=shutdownEvents
assert.deepEqual(await Promise.all([configFile,modelsFile,observerFile].map(x=>readFile(x))),profiles)
assert.deepEqual(await readFile(settingsFile),baselineSettings)
result.exitProgress.profileCompared=true
await assertOrdinaryProtectedPathsAbsent();if(windows)await assertOwnedWindowsDirectory(appDir,false)
provider.assertHealthy();checked(provider.summary().phase==="done"&&active().length===3,"provider-final")
result.profileUnchanged=true;result.normalExit=true;result.runtimeProvenance=true;result.guiRoute="guard-only-passed";result.status="passed"
}catch(e){result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(e?.message)?e.message:["EACCES","EPERM","ENOENT","ESRCH","ETIMEDOUT","ENOSPC","EINVAL","EOPNOTSUPP"].includes(e?.code)?e.code:e?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native GUI stopped:",phase,result.code)}
finally{
 result.cleanup=await finishOwnedCleanup(host?async()=>{const proof=await host.stop();if(!windows)result.linuxHostStop=proof}:null,daemonPre?report=>finishCleanup(daemonFixture,daemonPre,launched,report):null)
 if(result.cleanup.status!=="complete"){
  result.status="failed";process.exitCode=1
  if(egress)Object.assign(result.egress,finishEgress(egress,result.cleanup))
  await checkpoint()
 }
 result.finalIsolation={ordinaryProtectedPathsAbsent:false,providerClosed:false}
 try{await assertOrdinaryProtectedPathsAbsent();result.finalIsolation.ordinaryProtectedPathsAbsent=true}catch{result.status="failed";result.profileUnchanged=false;process.exitCode=1}
 try{provider.assertHealthy()}catch{result.status="failed";process.exitCode=1}
 try{await provider.close();result.finalIsolation.providerClosed=true}catch{result.status="failed";process.exitCode=1}
 result.provider=provider.summary()
 if(egress&&result.cleanup.status==="complete"){
  let cleanup
  if(!result.finalIsolation.providerClosed||!result.finalIsolation.ordinaryProtectedPathsAbsent)cleanup={cleanupStatus:"retained-fixture-cleanup-unverified",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}
  else{
   try{egress.verify();result.egress.reverified=true;cleanup=finishEgress(egress,result.cleanup)}
   catch{cleanup={cleanupStatus:"retained-egress-reverify-unverified",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}}
  }
  Object.assign(result.egress,cleanup)
  if(!cleanup.cleaned){result.status="failed";process.exitCode=1}
 }else if(!windows){
  try{checked(result.cleanup.status==="complete"&&result.finalIsolation.providerClosed&&result.finalIsolation.ordinaryProtectedPathsAbsent,"linux-cleanup")
   checked(await assertLoopbackNamespace(env.OMP_WITNESS_OUTER_NETNS)===ns&&await readlink("/proc/self/ns/pid")===pidNs,"linux-namespace")
   checked(Array.isArray(knownLinuxLineage)&&knownLinuxLineage.length>=2,"linux-owned-lineage")
   await exactLinuxAbsent([exe,cli],ns,knownLinuxLineage);Object.assign(result.egress,{reverified:true,cleanupStatus:"namespace-scoped-processes-absent",cleanupAttempted:false,cleaned:true,finalProcessesAbsent:true,knownLineageAbsent:true})
  }catch{Object.assign(result.egress,{cleanupStatus:"namespace-retained-cleanup-unverified",cleaned:false,finalProcessesAbsent:false});result.status="failed";process.exitCode=1}
 }
 await checkpoint()
}
