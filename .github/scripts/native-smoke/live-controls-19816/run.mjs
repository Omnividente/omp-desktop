// One-shot actual unmodified Desktop GUI with digest-pinned stock OMP. Synthetic loopback only.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,stat,writeFile} from "node:fs/promises"
import {join,dirname,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./host.mjs"
import {cleanupPreflight,finishCleanup,exactRows} from "./daemon-cleanup.mjs"
import {publishMarker} from "./marker.mjs"
import {makeProvider} from "./provider.mjs"
import {restrict,finishOwnedCleanup,finishEgress} from "./firewall.mjs"
import {mayDefer,physicalFacts,assertPrefix,readOwnedJournal} from "./journal-receipt.mjs"
import {inspectObserverRows} from "./lifecycle.mjs"
const H="781682f1a7638d3fefbd47f6ba9877fec3962d06",T="dde4ea5ffc8add97f1aa1123423ac00c58882c2b",BR="refs/heads/dot/proof-live-controls-19816-r4-once",env=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},git=(d,...a)=>execFileSync("git",["-C",d,...a],{encoding:"utf8"}).trim()
checked(windows&&env.RUNNER_OS==="Windows"&&env.GITHUB_ACTIONS==="true"&&env.RUNNER_ENVIRONMENT==="github-hosted"&&env.RUNNER_ARCH==="X64"&&env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&env.GITHUB_EVENT_NAME==="push"&&env.GITHUB_REF===BR&&env.GITHUB_RUN_ATTEMPT==="1","hosted-only")
checked(git(".","rev-parse","HEAD")===env.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
const cases={"legacyExit":{version:"19.8.14",releaseId:495641735,sha:"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872",size:388811008,registrations:1,streaming:true,exitOnly:true},
 "reload15":{version:"19.8.15",releaseId:499746911,sha:"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723",size:390257408,registrations:2,streaming:true},
 "narrow16":{version:"19.8.16",releaseId:501815505,sha:"b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",size:391130880,registrations:3,streaming:true},
 "explicit16":{version:"19.8.16",releaseId:501815505,sha:"b00daea05be7396289ef213bd9fdfa77184dec96d9e41739ecde3899efb9ce83",size:391130880,registrations:3,streaming:true}}
const name=process.argv[2],f=cases[name];checked(Object.hasOwn(cases,name)&&process.argv.length===3,"case")
const root=await mkdtemp(join(await realpath(env.RUNNER_TEMP),"gui-effort-")),p=n=>join(root,n),out=join(env.RUNNER_TEMP,"native-evidence")
const exe=await realpath(join("product","src-tauri","target","debug","omp-desktop.exe")),cli=await realpath(join(env.RUNNER_TEMP,"omp-stock-"+f.version,"omp.exe"))
const digest=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
const runtimeSha=f.sha
checked(await digest(cli)===runtimeSha&&(await stat(cli)).size===f.size,"official-binary")
const coreSha=await digest("product/src-tauri/resources/session-effort-core.mjs")
checked(coreSha==="03bf6cf30638525e944dd9e2357371b7ad3cec830ef5ee6206bcb93ef52dd210","exact-core")
const registrationSha=await digest("product/src-tauri/resources/session-effort.ts");checked(registrationSha==="c2dbbb74f610021a2142ca60fe725dce999daf55508a45706484f87115cfd4d0","exact-registration")
const result={source:H,tree:T,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,os:env.RUNNER_OS,desktop:await digest(exe),coreSha,registrationSha,runtimeVersion:null,runtimeSha,releaseId:f.releaseId,status:"running",case:name,stages:[],actions:[],reloads:[],transportPeer:"not-directly-observed; product source requires original PID",runtimeGeneration:"not-directly-observed"}
let host,phase="fixture",appEnv,ordinaryHome,ordinaryProtectedPaths=[],daemonFixture,daemonPre,launched,egress;
const provider=await makeProvider(f.streaming,!f.exitOnly),port=provider.port
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const dest=join(out,name+".json"),tmp=dest+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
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
  const source=await realpath(".github/scripts/native-smoke/live-controls-19816/known-folder-probe.cs")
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
}else {ordinaryHome=env.HOME;checked(!!ordinaryHome,"host-home");ordinaryProtectedPaths=[join(ordinaryHome,".omp"),join(ordinaryHome,".codex")];await assertOrdinaryProtectedPathsAbsent();Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp"),GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LANG:"C.UTF-8",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})}
const workspace=await realpath(p("workspace")),agent=p("home/.omp/agent"),sessions=join(agent,"sessions"),control=p("control"),appDir=join(config,"com.ompdesk.desktop")
await mkdir(appDir,{mode:0o700});await mkdir(sessions,{recursive:true,mode:0o700});await mkdir(join(agent,"extensions"),{mode:0o700});await mkdir(join(agent,"terminal-sessions"),{mode:0o700})
if(windows)await assertOwnedWindowsDirectory(appDir)
const first="fixture-local/alpha",second="fixture-local/beta",models=[first,second]
const modelRows=["alpha","beta"].map(id=>({id,name:id,reasoning:true,input:["text"],contextWindow:100000,maxTokens:4000,cost:{input:0,output:0,cacheRead:0,cacheWrite:0},thinking:{mode:"effort",efforts:id==="alpha"?["low","medium","high"]:name==="narrow16"?["low"]:["low","high"],defaultLevel:id==="alpha"?"high":"low"},...(id==="beta"&&name==="explicit16"?{compat:{reasoningDisableMode:"none-effort"}}:{})}))
await write(join(workspace,"fixture"),"matrix\n")
const modelsFile=join(agent,"models.yml"),configFile=join(agent,"config.yml"),settingsFile=join(appDir,"settings.json")
await write(modelsFile,JSON.stringify({providers:{"fixture-local":{api:"openai-completions",baseUrl:"http://127.0.0.1:"+port+"/v1",apiKey:"synthetic-only-not-a-credential",models:modelRows}}})+"\n")
await write(configFile,JSON.stringify({composer:{predictions:false},telemetry:{otlpExportEnabled:false},enabledModels:models,modelRoles:{default:first},defaultThinkingLevel:"high",models:{offline:true},retry:{enabled:false,modelFallback:false,usageAwareFallback:false,fallbackChains:{}},startup:{setupWizard:false,checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:"off"},autoResume:false,compaction:{enabled:false},statusLine:{compactThinkingLevel:false}})+"\n")
await write(settingsFile,JSON.stringify({ompExecutable:cli,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],language:"en",railMode:"expanded",desktopTheme:"dark",providerEnv:{}})+"\n")
const observerFile=join(agent,"extensions/effort-gui-observer.ts")
const template=await readFile(new URL("./observer.ts",import.meta.url),"utf8")
checked(template.split("__NATIVE_GUI_FIXTURE__").length===2,"observer-template")
await write(observerFile,template.replace("__NATIVE_GUI_FIXTURE__",JSON.stringify({workspace,home:p("home"),sessions,control,models,version:f.version,registrations:f.registrations,streaming:f.streaming,exitOnly:!!f.exitOnly})))
const profiles=await Promise.all([configFile,modelsFile,observerFile].map(x=>readFile(x)))
daemonFixture={cli,root,version:f.version,home:p("home"),dir:p("daemon"),workspace,env:appEnv}
daemonPre=await cleanupPreflight(daemonFixture)
result.egress={effectivePolicy:false,scope:"exact desktop and stock executable; non-loopback block",externalProbe:false,initialProcessesAbsent:false,cleanupStatus:"setup-unverified-no-removal-attempt",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}
await mark("egress");egress=await restrict(exe,cli);Object.assign(result.egress,{effectivePolicy:true,initialProcessesAbsent:true,cleanupStatus:"active"});launched=Date.now()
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
const same=(a,b)=>a.pid===b.pid&&a.id===b.id&&a.path===b.path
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
 modelRect:a,effortRect:b,captionRect:metrics(c),oneTab:document.querySelectorAll(".terminal-tab").length===1&&document.querySelectorAll(".terminal-pane.is-active").length===1,focused:document.hasFocus()}
}
const sample=()=>host.evaluate("("+domState.toString()+")()")
const uiMatches=(v,s)=>v&&!v.modelDisabled&&!v.effortDisabled&&v.model===s.model&&(!s.configured||v.effort===s.configured)&&v.caption===v.option&&v.effortHint.includes("Effective: "+label[s.effective])&&v.oneTab&&v.modelOptions.includes(first)&&v.modelOptions.includes(second)
async function ui(s){return until("live-control",async()=>{const v=await sample();return uiMatches(v,s)?v:false},35000)}

const hash=v=>createHash("sha256").update(typeof v==="string"?v:JSON.stringify(v)).digest("hex")
const identity=s=>hash(s.id+"\0"+s.path)
// The allocated session path may legitimately not exist before the first
// completed assistant message. Never force it onto disk. Check the exact
// fixture path/ancestors even when the file is absent; only the first-held
// stock receipt gate can defer a physical read, never a later missing file.
let freshLazy=false,materialized=false
const pendingPhysical=[]

const userFacts=async s=>{
 checked(s.onDisk===true,"journal-not-materialized")
 const facts=await until("physical-journal",async()=>physicalFacts(await readOwnedJournal(sessions,s.path),s),15000)
 materialized=true;return facts
}
async function recordPhysical(action,s,n){
 const data=await readOwnedJournal(sessions,s.path)
 if(mayDefer(s,{freshLazy,materialized,absent:data===null,registration:n,held:provider.held(),activeCount:provider.active().length})){
  checked(pendingPhysical.length<3,"journal-deferred-cap")
  action.physical={status:"deferred-first-held",onDisk:false,pathAbsent:true,assistantCount:0}
  pendingPhysical.push(action);return
 }
 const facts=await userFacts(s);assertPrefix(action.expectedPrefix,facts)
 action.physical={status:"verified",facts}
}
async function reconcileFirstJournal(s){
 checked(s.onDisk===true&&s.assistantCount>0&&s.users.length===1&&s.reads===1,"first-journal-materialization")
 const facts=await userFacts(s)
 for(const action of pendingPhysical){
  assertPrefix(action.expectedPrefix,facts)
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
async function choose(n,kind,target,matcher=()=>true){
 const selector=kind==="model"?model:thinking,before=await state(n,matcher),lineage=await attestRuntime(before)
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
 const action={kind,target,registration:n,trusted:true,actualReceipt:true,decodedInputDelta:0,activeProviderDelta:0,auxProviderDelta:provider.rows.length-http,session:identity(settled),pid:settled.pid,model:settled.model,configured:settled.configured,effective:settled.effective,receipt,expectedPrefix:settled.journalRows,physical:{status:"pending"}}
 // Persist the actual trusted UI and stock row receipt before touching disk;
 // a failed later materialization cannot erase this evidence or claim success.
 result.actions.push(action);await checkpoint()
 await recordPhysical(action,settled,n);await checkpoint();return settled
}
async function submit(n,text,old,type){
 checked(pendingPhysical.length===0,"journal-pending-before-input")
 const count=(await records()).filter(x=>x.type===type).length;await click(xterm);await wait("terminal-focus",focus(textarea));await host.text(text);await host.paintFrame()
 await state(n,r=>same(r,old)&&r.editor===text)
 await host.key("Enter")
 await until("actual-input",async()=>{const rows=await records();return rows.filter(r=>r.type===type).length===count+1},35000)
}
const active=()=>provider.active()
const idle=r=>r.idle===true&&r.run===false&&r.stream===false&&r.agentStreaming===false&&r.editor==="empty"
const streaming=r=>r.run===true&&r.stream===true&&r.agentStreaming===true&&r.editor==="empty"
async function settle(n,s,count,users){
 const next=await state(n,r=>same(r,s)&&idle(r)&&r.users.length===users&&active().length===count)
 await ui(next);provider.assertHealthy();if(count===2)await reconcileFirstJournal(next);return next
}
async function reload(n,s,command,lineage){
 const old=await state(n,r=>same(r,s)&&idle(r));await ui(old)
 const saved=await userFacts(old),http=provider.rows.length,activeCount=active().length
 await host.paintFrame();await submit(n,command,old,"reload-command")
 const fresh=await state(n+1,r=>same(r,old)&&idle(r));await ui(fresh)
 checked(fresh.model===old.model&&fresh.configured===old.configured&&fresh.effective===old.effective&&fresh.messages===old.messages,"reload-state")
 assert.deepEqual(fresh.users,old.users);assert.deepEqual(fresh.models,old.models);assert.deepEqual(fresh.effort,old.effort);assert.deepEqual(fresh.journalRows,old.journalRows);assert.deepEqual(await attestRuntime(fresh),lineage)
 await delay(800);const after=await state(n+1,r=>same(r,fresh)&&idle(r));assert.deepEqual(await userFacts(after),saved)
 checked(provider.rows.length===http&&active().length===activeCount&&after.messages===old.messages&&after.resets===0,"reload-replay")
 const events=(await records()).filter(r=>r.n===n&&r.type.startsWith("reload"));assert.deepEqual(events.map(r=>[r.type,r.command??null]),[["reload-command",command],["reload-suspend",null]])
 result.reloads.push({command,from:n,to:n+1,sameSession:true,sameProcess:true,pid:after.pid,session:identity(after),providerDelta:0,userDigests:saved.users,model:after.model,configured:after.configured,effective:after.effective});await checkpoint();return after
}
function request(n,model,effort,users,last,toolResults){
 const x=active()[n-1];checked(x?.n===n&&x.model===model&&x.effort===effort&&x.hasEffort&&x.users===users&&x.last===last&&x.toolResults===toolResults,"actual-provider-route")
}
await host.resize(1400,880);await wait("workspace-ready",one(".new-session-button")+"&&document.querySelector('.app-shell')!==null")
await host.evaluate("(()=>{window.__guiSelections=[];document.addEventListener('change',e=>{const k=e.target.matches?.('.session-model-select')?'model':e.target.matches?.('.session-thinking-select')?'effort':null;if(k&&window.__guiSelections.length<16)window.__guiSelections.push({kind:k,value:e.target.value,trusted:e.isTrusted})},true);return true})()")
await mark("fresh");await click(".new-session-button");let s=await state(1,idle),lineage=await attestRuntime(s);await ui(s)
checked(s.model===first&&s.configured==="high"&&s.users.length===0&&s.messageCount===0&&s.resets===0&&s.editor==="empty","fresh-binding")
freshLazy=s.onDisk===false&&s.assistantCount===0
result.owner={actor:s.pid,desktop:host.pid,lineage,session:identity(s),oneTab:true};await checkpoint()
const baselineSettings=await readFile(settingsFile),legacyExitBaseline=f.exitOnly?s:null
let registration=1;
if(f.exitOnly){
 // Active .14 controls/continuation are independently witnessed in R3's
 // failed-overall receipt. This separate fresh scenario tests exit only;
 // never submit a prompt, select a model/effort, or create a session journal.
 checked(s.onDisk===false&&s.assistantCount===0&&s.users.length===0&&s.messageCount===0&&s.resets===0&&active().length===0,"legacy-exit-idle")
 checked(await readOwnedJournal(sessions,s.path)===null,"legacy-exit-allocated-path")
 provider.assertHealthy();result.exitOnly={fresh:true,userCount:0,activeRequests:0,modelEffortEdits:0,allocatedPathAbsent:true};await checkpoint()
}else if(f.version==="19.8.16"){
 await mark("held-first-turn");await submit(1,"Inspect sample",s,"human-input")
 await until("held-request",()=>provider.held()&&active().length===1,35000)
 s=await state(1,r=>same(r,s)&&streaming(r)&&r.users.length===1);request(1,"alpha","high",1,"user",0)
 await mark("active-effort");s=await choose(1,"effort","low",streaming)
 await mark("active-model");s=await choose(1,"model",second,streaming);checked(s.configured==="low"&&s.effective==="low","model-clamp")
 const compatible=name==="explicit16",opts=(await ui(s)).effortOptions;checked(opts.includes("off")===compatible,"off-active-option")
 checked(provider.held()&&active().length===1,"original-request")
 if(compatible){checked(s.disableMode==="none-effort","disable-mode");await mark("active-off");s=await choose(1,"effort","off",streaming)}
 else checked(s.disableMode!=="none-effort","generic-disable-mode")
 checked(provider.held()&&active().length===1,"original-request");result.offDuringRun={available:compatible,attempted:compatible,accepted:compatible?true:null,beforeRelease:true};await checkpoint()
 await mark("tool-continuation");provider.release();s=await settle(1,s,2,1);request(2,"beta",compatible?"none":"low",1,"tool",1);checked(s.reads===1,"read-result")
 checked((await ui(s)).effortOptions.includes("off"),"idle-off-option")
 if(!compatible){await mark("idle-off");s=await choose(1,"effort","off",idle)}
 await mark("next-explicit-turn");await submit(1,"Next turn",s,"human-input");s=await settle(1,s,3,2);checked(s.configured==="off"&&s.effective==="off","idle-off-receipt");request(3,"beta",compatible?"none":"low",2,"user",1)
 await delay(800);provider.assertHealthy();checked(active().length===3,"pre-reload-replay")
 for(const command of ["/reload","/reload keep"]){
  await mark(command==="/reload"?"reload":"reload-keep");s=await reload(registration,s,command,lineage);registration++
  if(registration===2){await mark("fresh-effort-after-reload");s=await choose(2,"effort","low",idle);checked(active().length===3,"post-reload-replay")}
 }
 await mark("post-reload-model");s=await choose(3,"model",first,idle)
 const newLevel=s.configured==="high"?"low":"high";await mark("post-reload-effort");s=await choose(3,"effort",newLevel,idle)
 await mark("post-reload-explicit-turn");await submit(3,"Post reload",s,"human-input");s=await settle(3,s,4,3);request(4,"alpha",newLevel,3,"user",1)
 checked(s.reads===1&&s.resets===0,"journal-work-count");result.finalJournal=await userFacts(s);checked(result.finalJournal.users.length===3,"journal-user-count")
}else{
 // Previous .15 audited contract: one held request, one fixed/model pair,
 // one actual read continuation, then reload. No additional inference.
 await mark("canary-held-turn");await submit(1,"Inspect sample",s,"human-input")
 await until("held-request",()=>provider.held()&&active().length===1,35000)
 s=await state(1,r=>same(r,s)&&streaming(r)&&r.users.length===1);request(1,"alpha","high",1,"user",0)
 await mark("legacy-fixed");s=await choose(1,"effort","low",streaming)
 await mark("legacy-model");s=await choose(1,"model",second,streaming)
 checked(s.configured==="low"&&s.effective==="low"&&provider.held()&&active().length===1,"canary-clamp")
 await mark("canary-continuation");provider.release();s=await settle(1,s,2,1);request(2,"beta","low",1,"tool",1);checked(s.reads===1,"read-result")
 await delay(800);provider.assertHealthy();checked(active().length===2,"canary-replay")
 if(f.registrations===2){await mark("reload");s=await reload(1,s,"/reload",lineage);registration=2;await mark("reloaded-model");s=await choose(2,"model",first,idle);await mark("reloaded-effort");s=await choose(2,"effort",s.configured==="high"?"low":"high",idle)}
 checked(s.users.length===1&&s.reads===1&&active().length===2,"canary-provider");result.finalJournal=await userFacts(s)
}
checked(pendingPhysical.length===0&&(f.exitOnly?result.actions.length===0&&!!result.exitOnly:!!result.firstJournal&&result.actions.every(a=>["verified","verified-after-first-assistant"].includes(a.physical.status))),"journal-pending-final")
assert.deepEqual(await attestRuntime(s),lineage);checked((await ui(s)).oneTab,"one-tab")
const starts=(await records()).filter(x=>x.type==="start");checked(starts.length===f.registrations&&starts.every(x=>same(x,s)),"registrations")
result.exitProgress={markerPublished:false,shutdownObserved:false,childAbsent:false,profileCompared:false}
await mark("normal-exit");await click(xterm);await wait("terminal-focus",focus(textarea));s=await state(registration,r=>same(r,s)&&idle(r))
if(f.exitOnly){
 checked(s.users.length===0&&s.messageCount===0&&s.assistantCount===0&&s.onDisk===false&&active().length===0&&s.model===legacyExitBaseline.model&&s.configured===legacyExitBaseline.configured&&s.effective===legacyExitBaseline.effective,"legacy-exit-idle-before-stop")
 assert.deepEqual(s.journalRows,legacyExitBaseline.journalRows);assert.deepEqual(s.models,legacyExitBaseline.models);assert.deepEqual(s.effort,legacyExitBaseline.effort);assert.deepEqual(await events(),[])
}
await publishMarker(join(control,"stop.json"),JSON.stringify({pid:s.pid,id:s.id,action:"stop"}))
result.exitProgress.markerPublished=true;await checkpoint()
await until("native-shutdown",async()=>{const r=await records();return r.at(-1)?.type==="shutdown-complete"&&r.at(-1)?.n===registration},35000)
result.exitProgress.shutdownObserved=true;await checkpoint()
await until("native-child-exit",async()=>!(await exactRows(cli)).some(row=>row.pid===s.pid),20000)
result.exitProgress.childAbsent=true;await checkpoint()
const observed=await records(),lifecycle=observed.filter(r=>r.type!=="state").map(r=>[r.type,r.n,r.command??r.message??null])
const shutdownEvents=observed.filter(r=>r.type==="shutdown-complete"||r.type==="reload-suspend").map(r=>({type:r.type,registration:r.n,reason:r.shutdownReason,reasonPresent:r.shutdownReasonPresent}))
const expected=f.version==="19.8.16"?[["start",1,null],["human-input",1,1],["human-input",1,2],["reload-command",1,"/reload"],["reload-suspend",1,null],["start",2,null],["reload-command",2,"/reload keep"],["reload-suspend",2,null],["start",3,null],["human-input",3,3],["stop-requested",3,null],["shutdown-complete",3,null]]:f.registrations===2?[["start",1,null],["human-input",1,1],["reload-command",1,"/reload"],["reload-suspend",1,null],["start",2,null],["stop-requested",2,null],["shutdown-complete",2,null]]:[["start",1,null],["stop-requested",1,null],["shutdown-complete",1,null]]
assert.deepEqual(lifecycle,expected);result.lifecycle=lifecycle;result.shutdownEvents=shutdownEvents
const expectedShutdown=f.exitOnly?[{type:"shutdown-complete",registration:1,reason:null,reasonPresent:false}]:[...Array.from({length:registration-1},(_,i)=>({type:"reload-suspend",registration:i+1,reason:"reload",reasonPresent:true})),{type:"shutdown-complete",registration,reason:"shutdown",reasonPresent:true}];assert.deepEqual(shutdownEvents,expectedShutdown)
assert.deepEqual(await Promise.all([configFile,modelsFile,observerFile].map(x=>readFile(x))),profiles)
assert.deepEqual(await readFile(settingsFile),baselineSettings)
result.exitProgress.profileCompared=true
await assertOrdinaryProtectedPathsAbsent();await assertOwnedWindowsDirectory(appDir,false)
provider.assertHealthy();if(f.exitOnly){checked(active().length===0&&await readOwnedJournal(sessions,s.path)===null,"legacy-exit-no-inference");result.exitOnly.pathAbsentAfterExit=true}
result.profileUnchanged=true;result.normalExit=true;result.runtimeProvenance=true;result.guiRoute="passed";result.status="passed"
}catch(e){result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(e?.message)?e.message:e?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native GUI stopped:",phase,result.code)}
finally{
 result.cleanup=await finishOwnedCleanup(host?()=>host.stop():null,daemonPre?report=>finishCleanup(daemonFixture,daemonPre,launched,report):null)
 if(result.cleanup.status!=="complete"){
  result.status="failed";process.exitCode=1
  if(egress)Object.assign(result.egress,finishEgress(egress,result.cleanup))
  // Retain the failed containment receipt even if later fixture cleanup hangs.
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
   // Positive containment readback is required before removing any rule, even
   // after a *failed* GUI case. This is the independent-case continuation gate.
   try{egress.verify();result.egress.reverified=true;cleanup=finishEgress(egress,result.cleanup)}
   catch{cleanup={cleanupStatus:"retained-egress-reverify-unverified",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}}
  }
  Object.assign(result.egress,cleanup)
  if(!cleanup.cleaned){result.status="failed";process.exitCode=1}
 }
 await checkpoint()
}
