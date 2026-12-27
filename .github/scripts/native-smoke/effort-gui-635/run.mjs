// One-shot actual Desktop GUI: exact source, real stock .15, no provider.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,stat,writeFile} from "node:fs/promises"
import {createServer} from "node:http"
import {once} from "node:events"
import {join,dirname,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./host.mjs"
import {cleanupPreflight,finishCleanup,exactRows} from "./daemon-cleanup.mjs"
import {publishMarker,assertFocusPreserved} from "./marker.mjs"
import {installExpression,observerProjection,focusReadiness,baselineGeneration,naturalFocusRemount} from "./diagnostic.mjs"
const H="afb69928af8003cdc748967febc8265869f219ea",T="ea2da6f5429809682ff36dde7feaefada3dc10a6",BR="refs/heads/dot/proof-635-f3-native-gui-once",env=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},git=(d,...a)=>execFileSync("git",["-C",d,...a],{encoding:"utf8"}).trim()
checked((windows?env.RUNNER_OS==="Windows":env.RUNNER_OS==="Linux")&&env.GITHUB_ACTIONS==="true"&&env.RUNNER_ENVIRONMENT==="github-hosted"&&env.RUNNER_ARCH==="X64"&&env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&env.GITHUB_EVENT_NAME==="push"&&env.GITHUB_REF===BR&&env.GITHUB_RUN_ATTEMPT==="1","hosted-only")
checked(git(".","rev-parse","HEAD")===env.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
const root=await mkdtemp(join(await realpath(env.RUNNER_TEMP),"gui-effort-")),p=n=>join(root,n),out=join(env.RUNNER_TEMP,"native-evidence")
const exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop")),cli=await realpath(join(env.RUNNER_TEMP,windows?"omp.exe":"omp"))
const digest=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
const runtimeSha=windows?"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723":"22128f20eaf1b28b6970877548485120ce33061d40ef842622f4d532785d0b4e"
checked(await digest(cli)===runtimeSha&&(await stat(cli)).size===(windows?390257408:390085136),"official-binary")
const result={source:H,tree:T,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,os:env.RUNNER_OS,desktop:await digest(exe),runtimeVersion:null,runtimeSha,releaseId:499746911,status:"running",stages:[],actions:[],frames:[],realStreaming:"not-tested",nativePolicyDeniedHint:"not-tested"}
let host,phase="fixture",providerConnections=0,providerRequests=0,appEnv,ordinaryHome,ordinaryProtectedPaths=[],daemonFixture,daemonPre,launched
const server=createServer((_req,res)=>{providerRequests++;res.writeHead(503,{"Content-Type":"text/plain"});res.end("Offline witness: forbidden provider request")})
server.on("connection",()=>providerConnections++);server.listen(0,"127.0.0.1");await once(server,"listening");server.unref();const port=server.address().port
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const dest=join(out,"gui-result.json"),tmp=dest+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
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
  const source=await realpath(".github/scripts/native-smoke/effort-gui-635/known-folder-probe.cs")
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
 if(windows){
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
 let current=pid,rows=[],seen=new Set()
 for(let n=0;n<12;n++){
  checked(!seen.has(current)&&current>0,"runtime-ancestry");seen.add(current)
  const target=await realpath("/proc/"+current+"/exe"),data=await readFile("/proc/"+current+"/stat","utf8");
  const stop=data.lastIndexOf(") ");checked(stop>=0,"process-stat");const fields=data.slice(stop+2).trim().split(/\s+/),parent=Number(fields[1]),start=fields[19];
  checked(/^\d+$/.test(start)&&Number.isSafeInteger(parent)&&parent>0,"process-stat")
  checked(target===(current===host.pid?exe:cli),"runtime-executable");rows.push({pid:current,parent,start,job:null})
  if(current===host.pid)return rows
  current=parent
 }
 throw Error("runtime-ancestry")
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
const first="fixture-local/gpt-5.3-codex",second="fixture-local/fixture-second",models=[first,second]
const modelYaml=["providers:","  fixture-local:","    type: vllm","    api: openai-completions","    baseUrl: http://127.0.0.1:"+port+"/v1","    apiKey: synthetic-only-not-a-credential","    models:"]
for(const id of ["gpt-5.3-codex","fixture-second"])modelYaml.push("      - id: "+id,"        name: "+id,"        reasoning: true","        input: [text]","        contextWindow: 1000000","        maxTokens: 4096","        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}","        thinking:","          mode: effort","          efforts: [low, medium, high, xhigh]","          defaultLevel: high")
const modelsFile=join(agent,"models.yml"),configFile=join(agent,"config.yml"),settingsFile=join(appDir,"settings.json")
await write(modelsFile,modelYaml.join("\n")+"\n")
await write(configFile,JSON.stringify({enabledModels:models,modelRoles:{default:first},defaultThinkingLevel:"high",models:{offline:true},retry:{modelFallback:false,usageAwareFallback:false,fallbackChains:{}},startup:{checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:"off"},autoResume:false,compaction:{enabled:false},statusLine:{compactThinkingLevel:false}})+"\n")
await write(settingsFile,JSON.stringify({ompExecutable:cli,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],language:"en",railMode:"expanded",desktopTheme:"dark",providerEnv:{}})+"\n")
const observerFile=join(agent,"extensions/effort-gui-observer.ts")
const template=await readFile(new URL("./observer.ts",import.meta.url),"utf8")
checked(template.split("__NATIVE_GUI_FIXTURE__").length===2,"observer-template")
await write(observerFile,template.replace("__NATIVE_GUI_FIXTURE__",JSON.stringify({workspace,home:p("home"),sessions,control,models})))
const profiles=await Promise.all([configFile,modelsFile,observerFile].map(x=>readFile(x)))
daemonFixture={cli,root,version:"19.8.15",home:p("home"),dir:p("daemon"),workspace,env:appEnv}
daemonPre=await cleanupPreflight(daemonFixture);launched=Date.now()
const probe=spawnSync(cli,["--version"],{cwd:workspace,env:appEnv,stdio:["ignore","pipe","pipe"],timeout:10000,maxBuffer:256,windowsHide:true})
checked(!probe.error&&probe.status===0&&probe.signal===null&&["omp/19.8.15\n","omp/19.8.15\r\n"].includes(probe.stdout?.toString("utf8"))&&probe.stderr.length<=256,"runtime-version")
result.runtimeVersion="19.8.15";await mark("launch")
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
 checked(rows.length<=180&&rows.every((r,i)=>r.seq===i+1&&Number.isSafeInteger(r.pid)&&r.pid>0&&[1,2].includes(r.n)&&["start","state","reload-command","reload-suspend","stop-requested","shutdown-complete"].includes(r.type)),"observer-sequence")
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
const sample=(diagnostic=false)=>host.evaluate("(()=>{const v=("+domState.toString()+")();"+(diagnostic?"if(v)v.diagnostic=window.__gui635Diagnostic.sample();":"")+"return v})()")
const uiMatches=(v,s)=>v&&!v.modelDisabled&&!v.effortDisabled&&v.model===s.model&&(!s.configured||v.effort===s.configured)&&v.caption===v.option&&v.effortHint.includes("Effective: "+label[s.effective])&&v.oneTab&&v.modelOptions.includes(first)&&v.modelOptions.includes(second)
async function ui(s){return until("live-control",async()=>{const v=await sample();return uiMatches(v,s)?v:false},35000)}
let preReload=null
async function latestDiagnostic(base){
 const raw=await readFile(recordsFile,"utf8");checked(Buffer.byteLength(raw)<=256*1024,"observer-cap")
 const end=raw.lastIndexOf("\n");const rows=end<0?[]:raw.slice(0,end).split("\n").filter(Boolean).map(line=>JSON.parse(line))
 return observerProjection(rows,base)
}
async function focusReady(s){
 // R2 observed both selects enabled, but during GTK focus-return refresh
 // they deliberately remain enabled while keys other than Escape are
 // suppressed. Do not retry the key: wait for actual non-busy focus once.
 return until("focus-current-ready",async()=>{
  const v=await sample(true),verdict=focusReadiness(v?.diagnostic,baselineGeneration(preReload),s.model)
  if(!uiMatches(v,s))return false
  checked(verdict!=="owner-mismatch","diagnostic-owner-changed")
  return verdict==="wait"?false:v
 },35000)
}
async function frame(name,s,size){
 await host.resize(...size);await host.paintFrame();const v=await ui(s);await host.paintFrame();const after=await sample()
 for(const k of ["visible","nonOverlap","a11y","captionHidden","captionOpaque","captionHit","captionFit","focused"])checked(v[k]===true&&after[k]===true,"native-caption")
 for(const k of ["modelRect","effortRect","captionRect"])assert.deepEqual(v[k],after[k])
 checked(v.model===after.model&&v.caption===after.caption,"native-caption")
 const png=await host.screenshot();checked(png.length>1024&&png.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot")
 await write(join(out,name+".png"),png);result.frames.push({name,model:v.model,caption:v.caption,size,geometry:true,a11y:true,hit:true,sha256:createHash("sha256").update(png).digest("hex")})
}
async function focusSelect(s){await click(s);await wait("select-pointer-focus",focus(s));await host.key("Escape");await wait("select-keyboard-focus",focus(s));await delay(200)}
function keyboard(options,current,target){const i=options.indexOf(current),j=options.indexOf(target);checked(j>=0&&i!==j,"choice");if(j===0)return "Home";if(j===options.length-1)return "End";if(j===i+1)return "ArrowDown";if(j===i-1)return "ArrowUp";throw Error("nonadjacent-choice")}
const events=()=>host.evaluate("window.__guiSelections")
async function choose(n,kind,target){
 const diagnostic=n===2&&kind==="model"
 const d=diagnostic?{previousRun:52150818614,previousFailure:"reloaded-model observer-state",priorDiagnostic:"R4 natural remount lost focus before key",gate:"non-busy same-owner focus; no retry",target,stage:"before-state",preReload}:null
 if(d)result.diagnostic=d
 const step=name=>{if(d)d.stage=name}
 let before=null
 try{
 const selector=kind==="model"?model:thinking
 before=await state(n);const lineage=await attestRuntime(before)
 if(d)d.baseline=observerProjection([before],before)
 step("before-ui");await ui(before);await host.evaluate(d?"(window.__guiSelections=[],window.__gui635Diagnostic.begin())":"window.__guiSelections=[]")
 step("focus-gesture");await focusSelect(selector)
 step("focus-state");const focused=await state(n);assertFocusPreserved(before,focused)
 assert.deepEqual(await events(),[]);assert.deepEqual(await attestRuntime(focused),lineage)
 step("focus-ready");const v=d?await focusReady(focused):await ui(focused),options=kind==="model"?v.modelOptions:v.effortOptions,input=kind==="model"?v.model:v.effort
 if(d){
  assertFocusPreserved(before,await state(n));assert.deepEqual(await events(),[])
  d.preKey=v.diagnostic
  d.freshness=focusReadiness(d.preKey,baselineGeneration(preReload),focused.model)
 }
 const key=keyboard(options,input,target);if(d)d.key=key
 step("send-key");await host.key(key)
 step("post-key-state");const after=await state(n,r=>same(r,before)&&(kind==="model"?r.model===target&&r.models.length===before.models.length+1:r.configured===target&&r.effective===target&&r.effort.length===before.effort.length+1))
 step("post-key-ui");await ui(after);await delay(180)
 step("post-key-settle");const settled=await state(n,r=>same(r,after)&&r.model===after.model&&r.configured===after.configured)
 step("receipt-check")
 checked(settled.inputCount===before.inputCount&&settled.messageCount===before.messageCount&&settled.messages===before.messages&&settled.editor==="empty","unexpected-terminal-input")
 assert.deepEqual(settled.models.slice(0,before.models.length),before.models);assert.deepEqual(settled.effort.slice(0,before.effort.length),before.effort)
 if(kind==="model"){const add=settled.models.slice(before.models.length);checked(add.length===1&&add[0].model===target&&add[0].role==="temporary"&&add[0].fallback===false,"model-receipt")}
 else{const add=settled.effort.slice(before.effort.length);checked(settled.models.length===before.models.length&&add.length===1&&add[0].level===target&&add[0].configured===target,"effort-receipt")}
 assert.deepEqual(await events(),[{kind,value:target,trusted:true}]);assert.deepEqual(await attestRuntime(settled),lineage)
 checked(await host.evaluate(focus(selector)),"keyboard-focus-lost");result.actions.push({kind,target,registration:n,trusted:true,focus:true,actualReceipt:true,decodedInputDelta:0,focusGestureInputDelta:0});await checkpoint();step("complete");return settled
 }finally{
  if(d){
   try{d.observer=await latestDiagnostic(before)}catch{d.observer="unavailable"}
   try{d.trace=await host.evaluate("window.__gui635Diagnostic.collect()")}catch{d.trace="unavailable"}
   d.focusRemount=naturalFocusRemount(d)
   await checkpoint()
  }
 }
}
await host.resize(1400,880);await wait("workspace-ready",one(".new-session-button")+"&&document.querySelector('.app-shell')!==null")
await host.evaluate("(()=>{window.__guiSelections=[];document.addEventListener('change',e=>{const k=e.target.matches?.('.session-model-select')?'model':e.target.matches?.('.session-thinking-select')?'effort':null;if(k)window.__guiSelections.push({kind:k,value:e.target.value,trusted:e.isTrusted})},true);return true})()")
checked(await host.evaluate(installExpression()),"diagnostic-install")
await mark("fresh");await click(".new-session-button");let s=await state(1),lineage=await attestRuntime(s);await ui(s)
checked(s.model===first&&s.messageCount===0&&s.editor==="empty","fresh-binding")
const baselineSettings=await readFile(settingsFile)
await mark("first-model");s=await choose(1,"model",second)
const levels1=(await ui(s)).effortOptions,target1=s.effective===levels1.at(-1)?levels1[0]:levels1.at(-1);await mark("first-effort");s=await choose(1,"effort",target1)
await frame("before-reload",s,[1400,880])
preReload=await host.evaluate("window.__gui635Diagnostic.beforeReload()")
await mark("ordinary-reload");await click(xterm);await wait("terminal-focus",focus(textarea));await host.text("/reload")
await state(1,r=>same(r,s)&&r.editor==="reload");await host.key("Enter")
const post=await state(2,r=>same(r,s)&&r.editor==="empty")
checked(post.model===s.model&&post.configured===s.configured&&post.effective===s.effective&&post.messages===s.messages,"reload-state")
assert.deepEqual(post.models,s.models);assert.deepEqual(post.effort,s.effort);assert.deepEqual(await attestRuntime(post),lineage)
const stages=(await records()).filter(r=>r.type!=="state").map(r=>[r.type,r.n]);assert.deepEqual(stages,[["start",1],["reload-command",1],["reload-suspend",1],["start",2]]);await ui(post);result.reload={actualCommand:true,oldShutdown:true,newStart:true,sameSession:true,sameProcess:true,recovered:true};await checkpoint()
await mark("reloaded-model");s=await choose(2,"model",first);const levels2=(await ui(s)).effortOptions,target2=s.effective===levels2.at(-1)?levels2[0]:levels2.at(-1);await mark("reloaded-effort");s=await choose(2,"effort",target2)
await frame("after-reload",s,[1100,720])
checked(s.messageCount===0&&providerConnections===0&&providerRequests===0,"provider-call")
await mark("normal-exit");await click(xterm);await wait("terminal-focus",focus(textarea));s=await state(2,r=>same(r,s)&&r.editor==="empty");await publishMarker(join(control,"stop.json"),JSON.stringify({pid:s.pid,id:s.id,action:"stop"}))
await until("native-shutdown",async()=>{const r=await records();return r.at(-1)?.type==="shutdown-complete"&&r.at(-1)?.n===2},35000)
await until("native-child-exit",async()=>!(await exactRows(cli)).some(row=>row.pid===s.pid),20000)
assert.deepEqual((await records()).filter(r=>r.type!=="state").map(r=>[r.type,r.n]),[["start",1],["reload-command",1],["reload-suspend",1],["start",2],["stop-requested",2],["shutdown-complete",2]])
assert.deepEqual(await Promise.all([configFile,modelsFile,observerFile].map(x=>readFile(x))),profiles)
assert.deepEqual(await readFile(settingsFile),baselineSettings)
await assertOrdinaryProtectedPathsAbsent();if(windows)await assertOwnedWindowsDirectory(appDir,false)
result.profileUnchanged=true;result.normalExit=true;result.runtimeProvenance=true;result.guiRoute="passed"
 // Windows requires the original full GUI route. Linux additionally must
 // exercise the natural focused-remount repro, not just an already-fresh UI.
 if(windows||result.diagnostic?.focusRemount?.status==="verified")result.status="passed"
 else {result.status="unverified";result.code="natural-focus-remount-not-exercised";process.exitCode=1;console.error("Native GUI timing unverified:",result.diagnostic?.focusRemount?.reason??"missing-proof")}
}catch(e){result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(e?.message)?e.message:e?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native GUI stopped:",phase,result.code)}
finally{
 try{await host?.stop();if(daemonPre){result.cleanup={};await finishCleanup(daemonFixture,daemonPre,launched,result.cleanup);checked(result.cleanup.remaining===0,"daemon-remains")}}catch{result.status="failed";result.cleanup={status:"failed"};process.exitCode=1}
 try{await assertOrdinaryProtectedPathsAbsent()}catch{result.status="failed";result.profileUnchanged=false;process.exitCode=1}
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}
 result.providerConnections=providerConnections;result.providerRequests=providerRequests
 if(providerConnections!==0||providerRequests!==0){result.status="failed";process.exitCode=1}
 await checkpoint()
}
