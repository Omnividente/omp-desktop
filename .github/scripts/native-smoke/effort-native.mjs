// Prepared template. Bind reviewed exact product SHA/tree and fresh one-shot ref before publication.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,open,readFile,readdir,realpath,rename,stat,writeFile} from "node:fs/promises"
import {createServer} from "node:http"
import {once} from "node:events"
import {basename,dirname,join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./effort-host.mjs"
import {builtCprSites,makeCprScanner,cprStackFrames,installCprTrace,matchCprAttribution} from "./effort-cpr-trace.mjs"
const H="6f5220c8e13e5cbf0059417c350d8bb72bb5079b",T="a3df1366c82421c611a12472688a9bb536875365",BR="refs/heads/dot/proof-live-effort-native-h5-lease-lifecycle-r2-once"
const env=process.env, checked=(b,code)=>{if(!b)throw Error(code)}, git=(d,...a)=>execFileSync("git",["-C",d,...a],{encoding:"utf8"}).trim()
checked(env.GITHUB_ACTIONS==="true"&&env.RUNNER_ENVIRONMENT==="github-hosted"&&env.RUNNER_ARCH==="X64"&&env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&env.GITHUB_EVENT_NAME==="push"&&env.GITHUB_REF===BR&&env.GITHUB_RUN_ATTEMPT==="1"&&/^[a-f0-9]{40}$/.test(H)&&/^[a-f0-9]{40}$/.test(T),"hosted-only")
checked(git(".","rev-parse","HEAD")===env.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
const root=await mkdtemp(join(await realpath(env.RUNNER_TEMP),"effort-native-")),p=n=>join(root,n),out=join(env.RUNNER_TEMP,"native-evidence")
const exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop")),cli=await realpath(join(env.RUNNER_TEMP,windows?"omp.exe":"omp"))
const digest=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
const runtimeSha=windows?"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872":"91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a"
checked(await digest(cli)===runtimeSha&&(await stat(cli)).size===(windows?388811008:388647440),"official-binary")
const result={source:H,tree:T,witness:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,os:env.RUNNER_OS,desktop:await digest(exe),runtimeVersion:null,runtimeExpectedVersion:"19.8.14",runtimeSha,releaseId:495641735,scope:"saved-session-lease-persistence-lifecycle",priorFunctionalRun:"51945299938",status:"running",stages:[],actions:[],screenshots:[],intentionalInput:[]}
const witnessStarted=Date.now()
let host,phase="fixture",providerConnections=0,providerRequests=0,appEnv,configFile,modelsFile,settingsFile,settingsExpected,ordinaryHome,ordinaryProtectedPaths=[]
const server=createServer((req,res)=>{providerRequests++;res.writeHead(503,{"Content-Type":"text/plain"});res.end("Offline witness: forbidden provider request")})
server.on("connection",()=>providerConnections++)
server.listen(0,"127.0.0.1");await once(server,"listening");server.unref()
const port=server.address().port
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const dest=join(out,"effort-result.json"),tmp=dest+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
await checkpoint() // preserve bounded preflight evidence even before Desktop launch
async function mark(n){phase=n;if(settingsExpected)await assertSettings(n);result.stages.push(n);await checkpoint()}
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
  const source=await realpath(".github/scripts/native-smoke/known-folder-probe.cs")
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
const first="fixture-local/gpt-5.3-codex",second="fixture-local/fixture-second",plain="fixture-local/fixture-plain"
const line=x=>JSON.stringify(x)+"\n"
const fields=[["gpt-5.3-codex",true,"xhigh"],["fixture-second",true,"high"],["fixture-plain",false,null]]
const yaml=["providers:","  fixture-local:","    type: vllm","    api: openai-completions","    baseUrl: http://127.0.0.1:"+port+"/v1","    apiKey: synthetic-only-not-a-credential","    models:"]
for(const [id,reasoning,level] of fields){yaml.push("      - id: "+id,"        name: "+id,"        reasoning: "+reasoning,"        input: [text]","        contextWindow: 1000000","        maxTokens: 4096","        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}");if(reasoning)yaml.push("        thinking:","          mode: effort","          efforts: [low, medium, high, xhigh]","          defaultLevel: "+level)}
modelsFile=join(agent,"models.yml");configFile=join(agent,"config.yml");settingsFile=join(appDir,"settings.json")
await write(modelsFile,yaml.join("\n")+"\n")
await write(configFile,line({enabledModels:[first,second,plain],modelRoles:{default:first},defaultThinkingLevel:"xhigh",models:{offline:true},startup:{checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:"off"},compaction:{enabled:false},autoResume:false,statusLine:{compactThinkingLevel:false}}))

async function seedHistory(index,title,model,level,configured){
 const id="019b2467-5e00-7000-8000-00000000054"+index,timestamp="2026-12-15T19:0"+index+":00.000Z",entries=[],header={type:"session",version:3,id,timestamp,cwd:workspace,title,titleSource:"user"}
 const add=(type,data)=>entries.push({type,id:(entries.length+1).toString(16).padStart(8,"0"),parentId:entries.at(-1)?.id??null,timestamp,...data})
 add("model_change",{model,role:"default"});if(level!==null)add("thinking_level_change",{thinkingLevel:level,configured})
 const msg=(role,text)=>({role,timestamp:Date.parse(timestamp),content:[{type:"text",text}]})
 add("message",{message:msg("user","saved synthetic question "+index)})
 const [provider,modelId]=model.split("/")
 add("message",{message:{...msg("assistant","saved synthetic answer "+index),provider,model:modelId,api:"openai-completions",stopReason:"stop",usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}})
 const slot={type:"title",v:1,title,source:"user",updatedAt:timestamp,pad:""};slot.pad=" ".repeat(256-Buffer.byteLength(line(slot)))
 const path=join(sessions,timestamp.replace(/[:.]/g,"-")+"_"+id+".jsonl")
 await write(path,line(slot)+line(header)+entries.map(line).join(""))
 return {id,title,model,level,configured,path,realPath:await realpath(path),seed:[slot,header,...entries],messages:entries.filter(e=>e.type==="message"),expected:[]}
}
const A=await seedHistory(1,"Effort resume A",first,"xhigh","auto"),B=await seedHistory(2,"Effort sibling B",second,"low","low"),C=await seedHistory(3,"Unsupported effort C",plain,null,null)
const keyPath=s=>windows?s.replaceAll("\\","/").toLowerCase():s
const sessionRootCanonical=await realpath(sessions)
const seededSettings={ompExecutable:cli,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{[keyPath(C.realPath)]:C.title},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:true,language:"en",appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:17,providerEnvKeys:[]}
const noncanonicalC=sessions+"/../sessions/"+basename(C.path);checked(await realpath(noncanonicalC)===C.realPath&&noncanonicalC!==keyPath(C.realPath),"seed-title-normalization")
await write(settingsFile,line({...seededSettings,providerEnv:{},sessionTitlePins:{[noncanonicalC]:C.title}}))
const ordered=v=>Array.isArray(v)?v.map(ordered):v!==null&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])])):v
const settingsHash=v=>createHash("sha256").update(JSON.stringify(ordered(v))).digest("hex")
const readSettings=async()=>JSON.parse(await readFile(settingsFile,"utf8"))
async function establishSettings(){if(windows){await assertOwnedWindowsDirectory(appDir);await assertOrdinaryProtectedPathsAbsent()}const v=await readSettings();assert.deepEqual(v,seededSettings);settingsExpected=v;result.settingsBaseline=settingsHash(v);result.settingsChecks=[];await assertSettings("startup-normalized")}
async function assertSettings(stage){const v=await readSettings();assert.deepEqual(v,settingsExpected);result.settingsChecks.push({stage,digest:settingsHash(v)});return v}
async function expectedHandoff(){
 const old=settingsExpected,next={...old,sessionTitlePins:{...old.sessionTitlePins,[keyPath(A.realPath)]:A.title+" · archive",[keyPath(B.realPath)]:A.title}}
 await until("handoff-settings",async()=>{const v=await readSettings();if(JSON.stringify(ordered(v))===JSON.stringify(ordered(old)))return false;assert.deepEqual(v,next);return true},15000)
 settingsExpected=next;result.settingsHandoff=settingsHash(next);await assertSettings("handoff-exact-title-pair")
}
const freshDraft="syntheticunsubmittedfreshdraft",resumeDraft="syntheticunsubmittedresumedraft"
const fixture={workspace,home:p("home"),sessions,control,A:{id:A.id,path:A.path,realPath:A.realPath},B:{id:B.id,path:B.path,realPath:B.realPath},freshDraft,resumeDraft}
const observerSource=await readFile(new URL("./effort-observer.ts",import.meta.url),"utf8")
checked(observerSource.split("__NATIVE_EFFORT_FIXTURE__").length===2,"observer-template")
const observerFile=join(agent,"extensions/effort-observer.ts")
await write(observerFile,observerSource.replace("__NATIVE_EFFORT_FIXTURE__",JSON.stringify(fixture)))
const configBefore=await readFile(configFile),modelsBefore=await readFile(modelsFile),observerBefore=await readFile(observerFile)
const initialFiles=await Promise.all([A,B,C].map(x=>readFile(x.path)))
// Official v19.8.14 utils/cli.ts prints exactly `${bin}/${version}\n`.
// Accept that single exact line only (LF or platform CRLF framing), not a
// substring, bare/space form, banner or arbitrary stdout/stderr contents.
function versionReceipt(probe){
 const out=Buffer.isBuffer(probe.stdout)?probe.stdout:null,err=Buffer.isBuffer(probe.stderr)?probe.stderr:null
 const lineEnding=out?.equals(Buffer.from("omp/19.8.14\n"))?"LF":out?.equals(Buffer.from("omp/19.8.14\r\n"))?"CRLF":null
 const outcome=probe.error?(probe.error.code==="ETIMEDOUT"?"timeout":probe.error.code==="ENOBUFS"?"output-limit":"spawn-error"):probe.signal!==null?"signaled":probe.status===0?"exited":"nonzero"
 const exitCode=Number.isSafeInteger(probe.status)&&probe.status>=0&&probe.status<=255?probe.status:null
 const stdoutBytes=out===null?null:Math.min(out.length,257),stderrBytes=err===null?null:Math.min(err.length,257)
 return {outcome,exitCode,stdoutBytes,stderrBytes,stdoutForm:lineEnding?"omp/19.8.14":"unrecognized",lineEnding,accepted:outcome==="exited"&&exitCode===0&&lineEnding!==null&&stderrBytes!==null&&stderrBytes<=256}
}
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",visible=s=>q(s)+"?.getClientRects().length>0",wait=(n,e)=>until(n,()=>host.evaluate(e))
const thinking=".terminal-meta .session-thinking-select",model=".terminal-meta .session-model-select",xterm=".terminal-pane.is-active .xterm-screen",textarea=".terminal-pane.is-active .xterm-helper-textarea"
const one=s=>count(s)+"===1 && "+visible(s)
const focus=s=>"document.hasFocus() && document.activeElement==="+q(s)
async function click(s){await wait("action-ready",one(s)+" && !"+q(s)+".disabled");await host.click(s)}
// Read the actual active native select and independent opaque caption in one
// DOM sample. The official root PID visible in terminal-meta, exact native
// header/pane/controls nodes and prior remembered runtime identities anchor it.
function captionFrame(expected,arm){
 const all=s=>[...document.querySelectorAll(s)],one=s=>{const a=all(s);return a.length===1?a[0]:null}
 const tabs=all(".terminal-tab"),tab=one(".terminal-tab.is-active"),panes=all(".terminal-pane"),pane=one(".terminal-pane.is-active")
 const t=one(".terminal-meta .session-thinking-select"),m=one(".terminal-meta .session-model-select"),h=one(".terminal-meta .session-live-effort-hint"),c=one(".terminal-meta .session-live-effort-value"),meta=one(".terminal-meta"),label=c?.querySelector(":scope > span"),arrow=c?.querySelector(":scope > svg")
 if(!tab||!pane||!t||!m||!h||!c||!meta||!label||!arrow||t.selectedOptions.length!==1)return null
 const title=tab.querySelector(".terminal-tab-label")?.textContent
 const pidMatch=[...meta.children].filter(e=>e.tagName==="SPAN"&&e.textContent?.trim()==="PID "+expected.rootPid).length===1
 const identity=tabs.length===expected.tabCount&&tabs.indexOf(tab)===expected.tabIndex&&panes.length===expected.tabCount&&panes.indexOf(pane)===expected.tabIndex&&title===(expected.name==="fresh"?window.__nativeFreshLabel:expected.title)&&!tab.classList.contains("is-exited")&&pidMatch
 const remembered=window.__nativeWitnessTabs?.find(x=>x.label===expected.remembered)
 const binding=expected.remembered===null||!!remembered&&remembered.el===tab&&remembered.id===expected.id&&remembered.pid===expected.pid&&remembered.text===title
 const refs=window.__nativeCaptionWitness??(window.__nativeCaptionWitness={})
 if(arm&&identity&&binding&&!refs[expected.name])refs[expected.name]={tab,pane,t,c}
 const ref=refs[expected.name],resumed=refs.resumed
 const sameNode=!!ref&&ref.tab===tab&&ref.pane===pane&&ref.t===t&&ref.c===c
 const handoff=expected.name!=="handoff"||!!resumed&&resumed.tab===tab&&resumed.pane===pane
 const rect=el=>{const b=el.getBoundingClientRect(),v=[b.x,b.y,b.width,b.height].map(Math.round);return v.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=4000)&&v[2]>0&&v[3]>0&&b.right<=innerWidth+.5&&b.bottom<=innerHeight+.5?v:null}
 const a=t.getBoundingClientRect(),b=c.getBoundingClientRect(),cs=getComputedStyle(c),ts=getComputedStyle(t),ws=getComputedStyle(t.parentElement)
 const hit=el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===t}
 const rgb=v=>{const m=/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*(1|0(?:\.\d+)?))?\)$/.exec(v);return m&&(!m[4]||m[4]==="1")?m.slice(1,4).map(Number):null}
 const contrast=(a,b)=>{a=rgb(a);b=rgb(b);if(!a||!b)return 0;const lum=rgb=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);const x=lum(a),y=lum(b);return Math.round((Math.max(x,y)+.05)/(Math.min(x,y)+.05)*100)/100}
 const known=v=>["","off","minimal","low","medium","high","xhigh","max","persistent","auto"].includes(v)?v:"unknown"
 return {model:m.value===expected.model?m.value:"unknown",effort:known(t.value),effortText:t.selectedOptions[0].textContent?.trim()===expected.caption?expected.caption:"unknown",
  caption:label.textContent?.trim()===expected.caption?expected.caption:"unknown",hint:h.textContent?.trim()===expected.hint?expected.hint:"unknown",disabled:t.disabled,busy:t.getAttribute("aria-disabled")==="true",options:[...t.options].filter(o=>!o.disabled).map(o=>known(o.value)),
  tabCount:tabs.length,tabIndex:tabs.indexOf(tab),pidMatch,identity,binding,sameNode,handoff,
  aria:c.getAttribute("aria-hidden")==="true"&&!c.hasAttribute("tabindex")&&c===t.nextElementSibling&&t.getAttribute("aria-label")==="Current session reasoning"&&t.getAttribute("aria-describedby")===h.id,
  opaque:!!rgb(cs.backgroundColor)&&cs.visibility==="visible"&&Number(cs.opacity)===1&&Number(ts.opacity)===1&&Number(ws.opacity)===(expected.unsupported?0.55:1),
  hit:cs.pointerEvents==="none"&&hit(label)&&hit(arrow),inset:[b.x-a.x,b.y-a.y,a.right-b.right,a.bottom-b.bottom].every(v=>v>.49&&v<1.51),
  fits:label.scrollWidth<=label.clientWidth+1&&label.scrollHeight<=label.clientHeight+1,contrast:contrast(cs.color,cs.backgroundColor),
  geometry:{select:rect(t),caption:rect(c),text:rect(label),arrow:rect(arrow),hint:rect(h)}}
}
const visualFrameMatches=(v,s,expected)=>!!v&&displayMatches(v,s,[expected.target])&&v.caption===expected.caption&&v.tabCount===expected.tabCount&&v.tabIndex===expected.tabIndex&&["pidMatch","identity","binding","sameNode","handoff","aria","opaque","hit","inset","fits"].every(k=>v[k]===true)&&v.contrast>=4.5&&v.contrast<=21&&Object.values(v.geometry).every(x=>Array.isArray(x)&&x.length===4)
async function snapshot(name,s,lineage){
 await wait("owned-frame","document.querySelector('.app-shell')!==null && location.hostname==="+(windows?'"tauri.localhost"':'"localhost"'))
 const route={fresh:{tabCount:1,tabIndex:0,title:null,remembered:"F"},resumed:{tabCount:2,tabIndex:1,title:A.title,remembered:null},handoff:{tabCount:2,tabIndex:1,title:A.title,remembered:"B"},unsupported:{tabCount:3,tabIndex:2,title:C.title,remembered:"C"}}[name]
 checked(route&&Array.isArray(lineage)&&lineage.length>=2&&lineage[0].pid===s.pid&&lineage.at(-1).pid===host.pid&&Number.isSafeInteger(lineage.at(-2).pid),"caption-identity")
 const target=name==="unsupported"?"":s.effective,caption=name==="unsupported"?"Not supported":LABEL[target]
 checked(!!caption&&((name==="unsupported")===!s.reasoning),"caption-expected")
 const expected={name,id:s.id,pid:s.pid,rootPid:lineage.at(-2).pid,model:s.model,target,caption,hint:name==="unsupported"?"Not supported":"Effective: "+LABEL[s.effective]+". Auto: /effort in the terminal.",unsupported:name==="unsupported",...route}
 const sample=arm=>host.evaluate("("+captionFrame.toString()+")("+JSON.stringify(expected)+","+arm+")")
 const before=await sample(true);await host.paintFrame();const painted=await sample(false)
 const b=await host.screenshot();checked(b.length>1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot")
 const after=await sample(false)
 await write(join(out,name+".png"),b);result.screenshots.push(name+".png")
 const stable=!!before&&!!painted&&!!after&&["select","caption","text","arrow","hint"].every(k=>JSON.stringify(before.geometry[k])===JSON.stringify(painted.geometry[k])&&JSON.stringify(painted.geometry[k])===JSON.stringify(after.geometry[k]))
 const accepted=stable&&[before,painted,after].every(v=>visualFrameMatches(v,s,expected))
 ;(result.visualFrames??=[]).push({name,pid:s.pid,id:s.id,rootPid:expected.rootPid,target,model:s.model,caption,tabCount:route.tabCount,tabIndex:route.tabIndex,before,painted,after,stable,accepted,sha256:createHash("sha256").update(b).digest("hex")})
 await checkpoint();checked(accepted,"visible-live-effort-caption")
}

// Witness-only Windows startup discriminator. No changed readiness predicate,
// no acceptance retry; a late-ready observation still fails the original route.
const startupElapsed=start=>Math.min(300000,Math.max(0,Math.round(performance.now()-start)))
const startupOwned=()=>location.origin==="http://tauri.localhost"&&["/","/index.html"].includes(location.pathname)&&!location.search&&!location.hash
const startupStages=["initialize","transaction","path","read","secure_read","secrets","migration_save","secure_invalid","backup_read","backup_path","backup_write","backup_secure","defaults_serialize","defaults_write","unknown","absent"]
const startupSources={configured:"Configured executable",environment:"OMP_EXECUTABLE environment variable",localInstall:"Standard installation",userLocalBin:"User .local/bin folder",userNpmBin:"User .npm-global/bin folder",systemLocalBin:"System /usr/local/bin folder",searchPath:"PATH search",unknown:"Search source"}
const startupReasons={pathUnavailable:"The path is unavailable or is not a file.",launchFailed:"The probe command could not be started.",timeout:"The version probe timed out.",outputLimit:"The command response exceeded its size limit.",ioFailed:"Communication with the probe process failed.",unsuccessfulExit:"The probe command exited unsuccessfully.",emptyVersion:"The command succeeded but returned no version.",unknown:"The unavailability reason was not reported."}
const startupRecoveryReasons=["known-folder","mkdir","acl","unknown","absent"]
function startupPageState(owned,stages){
 if(!owned())return {owned:false}
 const n=s=>Math.min(2,document.querySelectorAll(s).length),has=s=>!!document.querySelector(s)
 const control=s=>{
  const count=n(s),el=count===1?document.querySelector(s):null
  return {count,rect:!!el&&el.getClientRects().length>0,enabled:!!el&&!el.disabled}
 }
 const ready=control(".runtime-pill.is-ready"),error=control(".runtime-pill.is-error"),newSession=control(".new-session-button")
 const errorEl=error.count===1?document.querySelector(".runtime-pill.is-error"):null
 const r=errorEl?.getBoundingClientRect()
 const errorHit=!!r&&r.width>0&&r.height>0&&errorEl.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
 const recovery=has(".settings-recovery-screen")
 let recoveryStage="absent",recoveryReason="absent"
 if(recovery){
  const labels=["Failure stage","Этап сбоя","失败阶段"]
  const rows=[...document.querySelectorAll(".settings-recovery-details > div")].filter(row=>labels.includes(row.querySelector("dt")?.textContent))
  const stage=rows.length===1?rows[0].querySelector("dd code")?.textContent:null
  recoveryStage=stages.slice(0,-2).includes(stage)?stage:"unknown"
  const reasons=[...document.querySelectorAll(".settings-recovery-details > div")].filter(row=>["Reason","Причина","原因"].includes(row.querySelector("dt")?.textContent))
  const reason=reasons.length===1?reasons[0].querySelector("dd")?.textContent:null
  recoveryReason=typeof reason!=="string"?"absent":reason.startsWith("Не удалось определить папку настроек:")?"known-folder":reason.startsWith("Не удалось создать ")?"mkdir":reason.startsWith("Не удалось ограничить права ")?"acl":"unknown"
 }
 const workbench=document.querySelector(".workbench"),modes=["expanded","collapsed","auto-hide"].filter(mode=>workbench?.classList.contains("rail-"+mode))
 const pill=document.querySelector(".runtime-pill.is-ready strong")
 const runtimeVersion=pill?.textContent==="omp/19.8.14"?"expected":pill?"other":"absent"
 return {owned:true,shell:n(".app-shell"),recovery,recoveryStage,recoveryReason,splashLoading:has(".splash-screen [role=status]"),splashError:has(".splash-screen .splash-error"),ready,error,newSession,rail:modes.length===1?modes[0]:workbench?"unknown":"absent",runtimeVersion,errorHit,modal:n('[aria-modal="true"]'),terminal:n(".terminal-tab")}
}
function startupProbeState(owned,sources,reasons){
 if(!owned())return {owned:false}
 const cards=document.querySelectorAll(".runtime-card.is-error")
 if(cards.length!==1)return {owned:true,card:cards.length===0?"absent":"ambiguous",rows:[]}
 const lists=cards[0].querySelectorAll('ul[aria-label="OMP probe failures"]')
 if(lists.length!==1)return {owned:true,card:lists.length===0?"no-reasons":"ambiguous",rows:[]}
 const items=lists[0].querySelectorAll("li")
 if(items.length>5)return {owned:true,card:"overflow",rows:[]}
 const rows=[...items].map(li=>{
  for(const [source,sourceLabel] of Object.entries(sources))for(const [reason,reasonLabel] of Object.entries(reasons)){
   if(li.textContent===sourceLabel+": "+reasonLabel)return {source,reason}
  }
  return {source:"unknown",reason:"unknown"}
 })
 return {owned:true,card:"reasons",rows}
}
const startupPageExpression="("+startupPageState.toString()+")("+startupOwned.toString()+","+JSON.stringify(startupStages)+")"
const startupProbeExpression="("+startupProbeState.toString()+")("+startupOwned.toString()+","+JSON.stringify(startupSources)+","+JSON.stringify(startupReasons)+")"
function validateStartupPage(s){
 if(s?.owned===false)return {owned:false}
 checked(s?.owned===true,"startup-diagnostic-shape")
 const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=2
 const b=v=>typeof v==="boolean"
 const control=v=>v&&count(v.count)&&b(v.rect)&&b(v.enabled)
 checked(count(s.shell)&&count(s.modal)&&count(s.terminal)&&["recovery","splashLoading","splashError","errorHit"].every(k=>b(s[k]))&&["ready","error","newSession"].every(k=>control(s[k]))&&startupStages.includes(s.recoveryStage)&&startupRecoveryReasons.includes(s.recoveryReason)&&["expanded","collapsed","auto-hide","unknown","absent"].includes(s.rail)&&["expected","other","absent"].includes(s.runtimeVersion),"startup-diagnostic-shape")
 const cleanControl=v=>({count:v.count,rect:v.rect,enabled:v.enabled})
 return {owned:true,shell:s.shell,recovery:s.recovery,recoveryStage:s.recoveryStage,recoveryReason:s.recoveryReason,splashLoading:s.splashLoading,splashError:s.splashError,ready:cleanControl(s.ready),error:cleanControl(s.error),newSession:cleanControl(s.newSession),rail:s.rail,runtimeVersion:s.runtimeVersion,errorHit:s.errorHit,modal:s.modal,terminal:s.terminal}
}
function validateStartupProbe(s){
 if(s?.owned===false)return {owned:false}
 checked(s?.owned===true&&["absent","ambiguous","no-reasons","overflow","reasons"].includes(s.card)&&Array.isArray(s.rows)&&s.rows.length<=5&&s.rows.every(v=>v&&typeof v.source==='string'&&typeof v.reason==='string'&&Object.hasOwn(startupSources,v.source)&&Object.hasOwn(startupReasons,v.reason)),"startup-probe-diagnostic-shape")
 checked(s.card==="reasons"||s.rows.length===0,"startup-probe-diagnostic-shape")
 return {owned:true,card:s.card,rows:s.rows.map(v=>({source:v.source,reason:v.reason}))}
}
function safeStartupSettings(s){
 return s.owned===true&&s.shell===1&&!s.recovery&&!s.splashLoading&&!s.splashError&&s.modal===0&&s.terminal===0&&s.ready.count===0&&s.error.count===1&&s.error.rect&&s.error.enabled&&s.errorHit
}
async function captureWindowsStartupFailure(){
 const d={status:"capture-failed",settings:"not-attempted"}
 result.windowsStartupDiagnostic=d
 try{
  d.page=validateStartupPage(await host.evaluate(startupPageExpression))
  d.status=d.page.owned?"captured":"not-owned"
  if(!safeStartupSettings(d.page)){d.settings="not-safe";return}
  // Recheck the exact owned failure immediately before the existing physical
  // Settings click. Never click Retry, Save, repair/defaults or a terminal.
  const current=validateStartupPage(await host.evaluate(startupPageExpression))
  if(!safeStartupSettings(current)){d.settings="changed-before-click";return}
  d.settings="capture-failed"
  await host.click(".runtime-pill.is-error")
  await until("startup-probe-diagnostic",async()=>{
   const probe=validateStartupProbe(await host.evaluate(startupProbeExpression))
   if(probe.owned===false){d.probe=probe;return true}
   d.probe=probe
   return ["reasons","overflow","ambiguous","no-reasons"].includes(probe.card)
  },2000)
  d.settings=d.probe.owned?"captured":"not-owned"
 }catch{/* Preserve the original workspace-ready failure and bounded partial receipt. */}
}
async function waitWorkspaceReady(){
 const start=performance.now()
 try{
  await wait("workspace-ready",one(".runtime-pill.is-ready")+" && "+one(".new-session-button"))
 }catch(original){
  if(windows){result.windowsStartupTimings.readyWaitMs=startupElapsed(start);await captureWindowsStartupFailure()}
  throw original
 }
 if(windows)result.windowsStartupTimings.readyWaitMs=startupElapsed(start)
}

// Only actual owned history files and narrowly named official empty artifact/launch
// directories may exist. Never descend into an unknown name or any link/reparse point.
// Narrow lifecycle witness: bounded per-operation metadata, never raw paths,
// stack, arguments, owner tokens or unknown file contents in retained result.
const leaseProgressLimit=768
function leaseProgress(){
 return result.leaseProgress??={entries:[],firstError:null}
}
function leaseErrorClass(e){
 const names=["Error","TypeError","ReferenceError","RangeError","AssertionError","AbortError","SystemError"],codes=["ENOENT","EACCES","EPERM","ENOTDIR","EISDIR","EIO","ELOOP","EBUSY","EINVAL","ETIMEDOUT","ENOBUFS","EEXIST","EROFS","ENOSPC","ESRCH","ERR_ASSERTION","ERR_INVALID_ARG_TYPE","ERR_INVALID_ARG_VALUE","ERR_OUT_OF_RANGE","ERR_STREAM_PREMATURE_CLOSE"]
 return {name:names.includes(e?.name)?e.name:"other",code:codes.includes(e?.code)?e.code:null,reason:typeof e?.message==="string"&&/^[a-z-]{1,96}$/.test(e.message)?e.message:null}
}
async function leaseStep(step,fn,label=null){
 const d=leaseProgress();checked(typeof step==="string"&&/^[a-z-]{1,64}$/.test(step)&&(label===null||["A","B","C","root","home","omp","agent","sessions","journal","directory","unknown"].includes(label))&&d.entries.length<leaseProgressLimit,"lease-progress-bound")
 const row={seq:d.entries.length+1,step,label,outcome:"running"};d.entries.push(row)
 try{const x=await fn();row.outcome="ok";return x}
 catch(e){row.outcome="failed";if(!d.firstError)d.firstError={seq:row.seq,step,label,...leaseErrorClass(e)};throw e}
}
async function safeSessionNode(path,label=null){
 const st=await leaseStep("node-lstat",()=>lstat(path),label);checked(!st.isSymbolicLink()&&(st.isDirectory()||(st.isFile()&&st.nlink===1)),"session-tree-link-or-type")
 if(windows){
  const encoded=Buffer.from(path,"utf8").toString("base64")
  const verdict=await leaseStep("node-reparse",()=>ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+encoded+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}"),label)
  checked(verdict==="plain","session-tree-reparse")
 }
 checked(keyPath(await leaseStep("node-realpath",()=>realpath(path),label))===keyPath(path),"session-tree-canonical")
 return st
}
// SessionLease intentionally keeps the same empty .omp-desktop.lock inode
// after clean release. Only these three exact real saved journal siblings
// qualify; a fresh reserved path, unknown name, journal or artifact file never
// receives this exception. Active identity reads reuse the #621 contract.
const leaseSuffix=".omp-desktop.lock",leaseMax=64*1024,leaseLabels=["A","B","C"]
const leaseEmptyDigest=createHash("sha256").update(Buffer.alloc(0)).digest("hex")
const leaseIdentities=new Map(),releasedLeaseStamps=new Map()
function leaseSpec(label){
 const h={A,B,C}[label];checked(leaseLabels.includes(label)&&h&&fixturePath(h.path)&&keyPath(dirname(h.path))===keyPath(sessions),"session-lease-path")
 return {label,h,path:h.path+leaseSuffix,purpose:label==="B"?"runtime_discovered":"resume"}
}
function leaseStatIdentity(a,b){return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs}
async function leaseStat(spec){
 checked(fixturePath(spec.path)&&keyPath(dirname(spec.path))===keyPath(sessions)&&spec.path===spec.h.path+leaseSuffix,"session-lease-path")
 await leaseStep("lease-ordinary-node",()=>safeSessionNode(spec.path,spec.label),spec.label)
 const s=await leaseStep("lease-lstat",()=>lstat(spec.path,{bigint:true}),spec.label)
 checked(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.ino>0n&&s.size>=0n&&s.size<=BigInt(leaseMax),"session-lease-file")
 return s
}
function leaseMetadataOwner(value,desktopPid,expectedPath,purpose,isWindows,started,now){
 checked(exactKeys(value,["ownerToken","desktopPid","desktopStartedAt","acquiredAt","sessionPath","purpose"]),"session-lease-owner-shape")
 checked(value.desktopPid===desktopPid&&Number.isSafeInteger(desktopPid)&&desktopPid>0&&desktopPid<=0xffffffff&&value.purpose===purpose,"session-lease-owner-purpose")
 checked(typeof value.desktopStartedAt==="string"&&/^\d{13}$/.test(value.desktopStartedAt)&&typeof value.acquiredAt==="string"&&/^\d{13}$/.test(value.acquiredAt),"session-lease-owner-time")
 const birth=Number(value.desktopStartedAt),acquired=Number(value.acquiredAt)
 checked(birth>=started-1000&&birth<=acquired&&acquired<=now+1000,"session-lease-owner-time")
 checked(typeof value.ownerToken==="string"&&new RegExp("^"+desktopPid+"-"+value.desktopStartedAt+"-[0-9a-f]{32}$").test(value.ownerToken),"session-lease-owner-shape")
 checked(typeof value.sessionPath==="string","session-lease-owner-path")
 let ownerPath=value.sessionPath
 if(isWindows&&ownerPath.startsWith("\\\\?\\"))ownerPath=ownerPath.slice(4)
 const pathKey=x=>isWindows?x.replaceAll("\\","/").toLowerCase():x
 checked((!isWindows||/^[A-Za-z]:[\\/]/.test(ownerPath))&&pathKey(ownerPath)===pathKey(expectedPath),"session-lease-owner-path")
 return {metadataRead:"verified",ownerPid:desktopPid,sessionPathMatches:true,purpose}
}
async function leaseBoundedBytes(path,s){
 const f=await leaseStep("lease-open-read",()=>open(path,"r"))
 try{
  const before=await leaseStep("lease-fstat-before",()=>f.stat({bigint:true}));checked(leaseStatIdentity(s,before),"session-lease-file-changed")
  const data=Buffer.alloc(Number(before.size));let offset=0
  while(offset<data.length){const {bytesRead}=await leaseStep("lease-read",()=>f.read(data,offset,data.length-offset,offset));checked(bytesRead>0,"session-lease-short-read");offset+=bytesRead}
  const trailer=await leaseStep("lease-read-eof",()=>f.read(Buffer.alloc(1),0,1,data.length));checked(trailer.bytesRead===0&&leaseStatIdentity(before,await leaseStep("lease-fstat-after",()=>f.stat({bigint:true}))),"session-lease-file-changed")
  return data
 }finally{await leaseStep("lease-close-read",()=>f.close())}
}
async function leaseActiveBytes(path,s){
 if(!windows)return {data:await leaseBoundedBytes(path,s)}
 // Read exact known active sidecar without writing/locking. Reuse #621's
 // precise sharing/lock violation only; all unrelated errors fail closed.
 const value=Buffer.from(path).toString("base64"),expectedSize=Number(s.size)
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
 if(failure){const hresult=Number(failure[1]);checked(Number.isInteger(hresult)&&hresult>=-2147483648&&hresult<=2147483647,"session-lease-read-format");return {failed:"read-error",hresult}}
 checked(reply.startsWith("data:"),"session-lease-read")
 const encoded=reply.slice(5);checked(encoded.length<=Math.ceil(leaseMax/3)*4,"session-lease-read-bound")
 const data=Buffer.from(encoded,"base64");checked(data.length===expectedSize&&data.toString("base64")===encoded,"session-lease-read-format");return {data}
}
function leaseRecord(row){
 const a=result.sessionLeaseChecks??=[]
 checked(a.length<6,"session-lease-check-bound");a.push(row)
}
async function observeActiveLease(label){
 const spec=leaseSpec(label),row={label,state:"active",size:null,sameFile:null,metadataRead:"pending",ownerPid:null,sessionPathMatches:null,purpose:null}
 try{
  const desktopPid=host.pid;checked(Number.isSafeInteger(desktopPid)&&desktopPid>0&&!leaseIdentities.has(label),"session-lease-owner")
  if(result.sessionLeaseDesktopPid===undefined)result.sessionLeaseDesktopPid=desktopPid
  checked(result.sessionLeaseDesktopPid===desktopPid,"session-lease-owner")
  const s=await leaseStep("active-lease-stat",()=>leaseStat(spec),label);row.size=Number(s.size);checked(s.size>0n,"session-lease-active-empty")
  if(!windows)checked(s.uid===BigInt(process.getuid())&&(s.mode&0o777n)===0o600n,"session-lease-private-owner")
  const read=await leaseStep("active-lease-read",()=>leaseActiveBytes(spec.path,s),label)
  if(read.failed){row.metadataRead=read.failed;if(Number.isInteger(read.hresult))row.readHresult=read.hresult;throw Error("session-lease-read")}
  if(read.blocked)row.metadataRead=read.blocked
  else{
   row.metadataRead="readable-unverified"
   let value;try{value=JSON.parse(read.data.toString("utf8"))}catch{throw Error("session-lease-owner-shape")}
   Object.assign(row,leaseMetadataOwner(value,desktopPid,spec.h.realPath,spec.purpose,windows,witnessStarted,Date.now()))
  }
  checked(leaseStatIdentity(s,await leaseStep("lease-restat",()=>leaseStat(spec),label)),"session-lease-file-changed")
  leaseIdentities.set(label,{dev:s.dev,ino:s.ino});leaseRecord(row)
 }catch(e){result.sessionLeaseFailure=row;throw e}
}
async function leasePrivateOwner(spec,s){
 if(!windows)return s.uid===BigInt(process.getuid())&&(s.mode&0o777n)===0o600n
 // H4 harden_private_file sets protected DACL with current user, SYSTEM and
 // Administrators full access, not an owner rewrite. Compare owner to our
 // pre-seeded journal/current token; verify exact protected ACL, no raw SIDs.
 const path=Buffer.from(spec.path).toString("base64"),journal=Buffer.from(spec.h.path).toString("base64")
 return ps(`$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${path}'));$j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${journal}'));
 $sidType=[System.Security.Principal.SecurityIdentifier];$current=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $a=Get-Acl -LiteralPath $p;$b=Get-Acl -LiteralPath $j
 $owner=$a.GetOwner($sidType).Value;$journalOwner=$b.GetOwner($sidType).Value
 $expected=@(@($current,'S-1-5-18','S-1-5-32-544') | Sort-Object -Unique)
 $rules=@($a.GetAccessRules($true,$true,$sidType));$actual=@($rules | ForEach-Object {$_.IdentityReference.Value} | Sort-Object -Unique)
 $differences=@(Compare-Object -ReferenceObject $expected -DifferenceObject $actual)
 $full=[int64][System.Security.AccessControl.FileSystemRights]::FullControl
 $bad=@($rules | Where-Object { $_.IsInherited -or $_.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or (([int64]$_.FileSystemRights -band $full) -ne $full) })
 if(($owner -eq $current -or $owner -eq $journalOwner) -and $a.AreAccessRulesProtected -and $bad.Count -eq 0 -and $actual.Count -eq $expected.Count -and $differences.Count -eq 0){'owned-private'}else{'wrong-owner-or-acl'}`)==="owned-private"
}
const releasedLeaseProbeSource=`use fs2::FileExt;
use std::{env,fs::File,io::Read,process};
fn probe() -> i32 {
    let args: Vec<_> = env::args_os().collect();
    if args.len() != 2 { return 2; }
    // Existing file only. No create, write, truncate, rename or delete.
    let mut f = match File::open(&args[1]) { Ok(v) => v, Err(_) => return 3 };
    match f.metadata() { Ok(m) if m.is_file() && m.len() == 0 => (), _ => return 4 }
    if FileExt::try_lock_exclusive(&f).is_err() { return 5; }
    let mut byte = [0u8; 1];
    let empty = matches!(f.read(&mut byte), Ok(0)) &&
        matches!(f.metadata(), Ok(m) if m.is_file() && m.len() == 0);
    if FileExt::unlock(&f).is_err() { return 6; }
    if !empty { return 7; }
    0
}
fn main() {
    let code = probe();
    if code == 0 { println!("lease-probe:ok"); }
    process::exit(code);
}
`
let releasedLeaseProbe
async function compileReleasedLeaseProbe(){
 checked(host===null&&result.officialCleanup?.complete===true&&result.officialCleanup.rootsGoneAfter===true&&result.officialCleanup.exactCountAfterHost===0,"session-lease-probe-before-cleanup")
 const fs2Checksum="9564fc758e15025b46aa6643b1b77d047d1a56a1aea6e01002ac0c7026876213"
 const d=result.sessionLeaseProbe={compilerExitCode:null,sourceSha256:createHash("sha256").update(releasedLeaseProbeSource).digest("hex"),fs2Version:"0.4.3",fs2RegistryChecksum:fs2Checksum,fs2RlibSha256:null,executableSha256:null,compiled:false}
 const lock=await leaseStep("probe-cargo-lock-read",()=>readFile(join("product","src-tauri","Cargo.lock"),"utf8"))
 const fs2Block=lock.split("[[package]]").filter(b=>/^\s*name = "fs2"$/m.test(b))
 checked(fs2Block.length===1&&/^version = "0\.4\.3"$/m.test(fs2Block[0])&&fs2Block[0].includes('checksum = "'+fs2Checksum+'"'),"session-lease-probe-library")
 const deps=await leaseStep("probe-deps-realpath",()=>realpath(join("product","src-tauri","target","debug","deps")))
 const libs=(await leaseStep("probe-deps-list",()=>readdir(deps))).filter(n=>/^libfs2-[0-9a-f]{16}\.rlib$/.test(n))
 checked(libs.length===1,"session-lease-probe-library")
 const lib=join(deps,libs[0]),s=await leaseStep("probe-library-lstat",()=>lstat(lib))
 checked(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&cleanupPathEq(await leaseStep("probe-library-realpath",()=>realpath(lib)),lib),"session-lease-probe-library")
 const fs2Hash=await leaseStep("probe-library-hash",()=>digest(lib)),path=p(windows?"lease-readonly-probe.exe":"lease-readonly-probe")
 d.fs2RlibSha256=fs2Hash
 await leaseStep("probe-path-absent",()=>absent(path))
 const r=await leaseStep("probe-compiler-spawn",()=>spawnSync(windows?"rustc.exe":"rustc",["+stable","--edition=2021","--crate-name","effort_lease_readonly_probe","--extern","fs2="+lib,"-L","dependency="+deps,"-","-o",path],{cwd:root,env,stdio:["pipe","pipe","pipe"],input:Buffer.from(releasedLeaseProbeSource),windowsHide:true,timeout:30000,maxBuffer:16384}))
 d.compilerExitCode=Number.isSafeInteger(r.status)?r.status:null
 if(r.error){result.leaseCompilerFailure=leaseErrorClass(r.error);throw Error("session-lease-probe-compile")}
 checked(r.signal===null&&r.status===0&&Buffer.isBuffer(r.stdout)&&Buffer.isBuffer(r.stderr)&&await leaseStep("probe-library-rehash",()=>digest(lib))===fs2Hash,"session-lease-probe-compile")
 const f=await leaseStep("probe-executable-lstat",()=>lstat(path));checked(f.isFile()&&!f.isSymbolicLink()&&f.size>0&&cleanupPathEq(await leaseStep("probe-executable-realpath",()=>realpath(path)),path),"session-lease-probe-executable")
 d.executableSha256=await leaseStep("probe-executable-hash",()=>digest(path));d.compiled=true;releasedLeaseProbe=path
}
async function verifyReleasedLease(label){
 const spec=leaseSpec(label),row={label,state:"released",size:null,sameFile:false,privateOwner:false,sha256:null,probeExitCode:null,lockAvailable:false,stableBytes:false}
 try{
  const s=await leaseStep("released-lease-stat",()=>leaseStat(spec),label),old=leaseIdentities.get(label);row.size=Number(s.size)
  checked(old&&old.dev===s.dev&&old.ino===s.ino,"session-lease-identity");row.sameFile=true
  checked(s.size===0n,"session-lease-not-empty")
  checked(await leaseStep("released-owner",()=>leasePrivateOwner(spec,s),label),"session-lease-private-owner");row.privateOwner=true
  const data=await leaseStep("released-bytes",()=>leaseBoundedBytes(spec.path,s),label);row.sha256=createHash("sha256").update(data).digest("hex")
  checked(data.length===0&&row.sha256===leaseEmptyDigest,"session-lease-not-empty")
  checked(releasedLeaseProbe&&result.sessionLeaseProbe.compiled&&await leaseStep("released-probe-hash",()=>digest(releasedLeaseProbe),label)===result.sessionLeaseProbe.executableSha256,"session-lease-probe-executable")
  const r=await leaseStep("released-probe-spawn",()=>spawnSync(releasedLeaseProbe,[spec.path],{cwd:root,env:appEnv,stdio:["ignore","pipe","pipe"],windowsHide:true,timeout:10000,maxBuffer:256}),label);if(r.error)result.leaseProbeFailure={label,...leaseErrorClass(r.error)}
  row.probeExitCode=Number.isSafeInteger(r.status)?r.status:null
  checked(!r.error&&r.signal===null&&r.status===0&&Buffer.isBuffer(r.stdout)&&(r.stdout.equals(Buffer.from("lease-probe:ok\n"))||r.stdout.equals(Buffer.from("lease-probe:ok\r\n")))&&Buffer.isBuffer(r.stderr)&&r.stderr.length===0,"session-lease-lock-probe");row.lockAvailable=true
  const after=await leaseStep("released-after-stat",()=>leaseStat(spec),label);checked(leaseStatIdentity(s,after)&&await leaseStep("released-after-owner",()=>leasePrivateOwner(spec,after),label),"session-lease-file-changed")
  const finalBytes=await leaseStep("released-after-bytes",()=>leaseBoundedBytes(spec.path,after),label);checked(finalBytes.length===0&&createHash("sha256").update(finalBytes).digest("hex")===row.sha256,"session-lease-file-changed")
  checked(leaseStatIdentity(s,await leaseStep("lease-restat",()=>leaseStat(spec),label)),"session-lease-file-changed");row.stableBytes=true;releasedLeaseStamps.set(label,s);leaseRecord(row)
 }catch(e){result.sessionLeaseFailure=row;throw e}
}
async function unexpectedTreeEntry(file){
 // Bounded metadata only. Never read or traverse unlisted contents, tokens
 // or arbitrary paths. Hash the fixture-relative name, not unknown content.
 const r=relative(sessions,file)
 const d={relativeNameSha256:createHash("sha256").update(r).digest("hex"),depth:Math.min(r.split(sep).length,8),type:"unreadable",size:null,links:null,reparse:null,ownerMatch:null}
 try{
  const s=await lstat(file,{bigint:true});d.type=s.isSymbolicLink()?"link":s.isDirectory()?"directory":s.isFile()?"file":"other";d.size=Number(s.size>BigInt(leaseMax)?BigInt(leaseMax+1):s.size);d.links=Number(s.nlink>33n?33n:s.nlink)
  if(!windows)d.ownerMatch=s.uid===BigInt(process.getuid())
  else if(d.type!=="link"){
   const val=Buffer.from(file).toString("base64")
   const reply=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+val+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}");d.reparse=reply==="link"?true:reply==="plain"?false:null
   if(d.reparse===false&&["file","directory"].includes(d.type)){
    const o=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+val+"'));$a=Get-Acl -LiteralPath $p; if($a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value){'same'}else{'other'}")
    d.ownerMatch=o==="same"?true:o==="other"?false:null
   }
  }
 }catch{/* The original unexpected-entry rejection remains mandatory. */}
 result.sessionTreeFault=d
}
async function checkSessionTree(freshPath=null){
 // The owned mkdtemp root and each ancestor must still be ordinary directories.
 for(const [label,path] of [["root",root],["home",join(root,"home")],["omp",join(root,"home",".omp")],["agent",agent],["sessions",sessions]])checked((await leaseStep("tree-ancestor",()=>safeSessionNode(path,label),label)).isDirectory(),"session-root-directory")
 checked(keyPath(await leaseStep("tree-root-realpath",()=>realpath(sessions),"sessions"))===keyPath(sessionRootCanonical),"session-root-changed")
 const expected=new Map([["A",A],["B",B],["C",C]].map(([label,h])=>[keyPath(h.path),{label,canonical:h.realPath}]))
 const allowedDirectories=new Set(),allowedLeases=new Map()
 if(freshPath!==null){
  checked(fixturePath(freshPath)&&freshPath.endsWith(".jsonl"),"session-tree-fresh-path")
  const parent=dirname(freshPath),r=relative(sessions,parent)
  // Desktop passes precisely the one immediate cwd-derived --session-dir child.
  checked(r!==""&&!r.includes(sep)&&r!==".."&&!isAbsolute(r),"session-tree-fresh-dir")
  allowedDirectories.add(keyPath(parent))
  // OMP session-manager.ts artifactsDirectoryFor() removes exactly the .jsonl suffix.
  // Empty such dirs may be created by normal runtime bookkeeping; no artifact
  // sidecar file is allowed (drafts cleared; no inference/tool calls).
  for(const path of [A.path,B.path,C.path,freshPath])allowedDirectories.add(keyPath(path.slice(0,-6)))
  // Desktop SessionLease::release_cleanly deliberately retains empty lock files
  // on the exact resumed/discovered saved journals, never on a reserved fresh path.
  for(const label of leaseLabels){const spec=leaseSpec(label);allowedLeases.set(keyPath(spec.path),label)}
  checked(allowedLeases.size===3&&leaseIdentities.size===3,"session-lease-expected-set")
 }
 const found=[],dirs=[],leases=[]
 // Only the exact expected entries can pass. More expected ordinary lease
 // sidecars increase this finite count by three, never a generic allowance.
 const bound=expected.size+allowedDirectories.size+allowedLeases.size
 checked(bound<=11,"session-tree-bound")
 async function walk(path){
  const names=(await leaseStep("tree-directory-list",()=>readdir(path),"directory")).sort()
  if(names.length>bound){
   result.sessionTreeBound={expectedMax:bound,observedCount:Math.min(names.length,33)}
   const unfamiliar=names.find(n=>{const key=keyPath(join(path,n));return !expected.has(key)&&!allowedDirectories.has(key)&&!allowedLeases.has(key)})
   if(unfamiliar)await leaseStep("tree-unknown",()=>unexpectedTreeEntry(join(path,unfamiliar)),"unknown")
   throw Error("session-tree-bound")
  }
  for(const name of names){
   const file=join(path,name),key=keyPath(file),known=expected.get(key),isAllowedDir=allowedDirectories.has(key),lease=allowedLeases.get(key)
   if(!known&&!isAllowedDir&&!lease){await leaseStep("tree-unknown",()=>unexpectedTreeEntry(file),"unknown");throw Error("unexpected-session-tree-entry")}
   if(lease){
    // No directory or new journal is excused by the name.
    const s=await leaseStep("tree-retained-lease",()=>leaseStat(leaseSpec(lease)),lease),old=leaseIdentities.get(lease),released=releasedLeaseStamps.get(lease)
    checked(old&&old.dev===s.dev&&old.ino===s.ino&&(!released||leaseStatIdentity(released,s)),"session-lease-identity")
    checked(s.size===0n,"session-lease-not-empty");leases.push(lease);continue
   }
   const st=await leaseStep("tree-known-node",()=>safeSessionNode(file,known?"journal":"directory"),known?"journal":"directory")
   if(known){
    checked(st.isFile()&&keyPath(await leaseStep("tree-journal-canonical",()=>realpath(file),"journal"))===keyPath(known.canonical),"session-tree-journal")
    found.push(known.label)
   }else{
    checked(st.isDirectory(),"session-tree-sidecar-type");dirs.push(key);await leaseStep("tree-child-walk",()=>walk(file),"directory")
   }
  }
 }
 await leaseStep("tree-first-walk",()=>walk(sessions),"sessions");assert.deepEqual(found.sort(),["A","B","C"])
 if(freshPath!==null){
  checked(dirs.includes(keyPath(dirname(freshPath))),"session-tree-launch-dir-missing");await leaseStep("fresh-reserved-absent",()=>absent(freshPath))
  assert.deepEqual(leases.sort(),leaseLabels)
  // Preserve actual final tree and released file identity/empty-byte evidence
  // even if the separate nonmutating compiler/OS-lock transport later fails.
  result.sessionTreeObserved={journals:found.slice().sort(),ordinaryEntries:true,allowedEmptyOrLaunchDirectories:dirs.length,cleanLeaseLabels:leases.slice().sort(),released:[]}
  for(const label of leaseLabels){
   const spec=leaseSpec(label),s=await leaseStep("preprobe-retained-stat",()=>leaseStat(spec),label),old=leaseIdentities.get(label)
   checked(old&&old.dev===s.dev&&old.ino===s.ino&&s.size===0n,"session-lease-identity")
   checked(await leaseStep("preprobe-private-owner",()=>leasePrivateOwner(spec,s),label),"session-lease-private-owner")
   const data=await leaseStep("preprobe-empty-bytes",()=>leaseBoundedBytes(spec.path,s),label),sha=createHash("sha256").update(data).digest("hex")
   checked(data.length===0&&sha===leaseEmptyDigest&&leaseStatIdentity(s,await leaseStep("preprobe-retained-restat",()=>leaseStat(spec),label)),"session-lease-file-changed")
   result.sessionTreeObserved.released.push({label,sameFile:true,privateOwner:true,size:0,sha256:sha,stableBytes:true})
  }
  await leaseStep("compile-readonly-probe",()=>compileReleasedLeaseProbe())
  for(const label of leaseLabels)await leaseStep("verify-released-lease",()=>verifyReleasedLease(label),label)
  // Rewalk and check exact ordinary entry set after all read-only lock probes,
  // using the same validators, to catch any unexpected new/removed files.
  const finalFound=found.slice().sort(),finalDirs=dirs.slice().sort(),finalLeases=leases.slice().sort()
  found.length=0;dirs.length=0;leases.length=0;await leaseStep("tree-second-walk",()=>walk(sessions),"sessions")
  assert.deepEqual(found.sort(),finalFound);assert.deepEqual(dirs.sort(),finalDirs);assert.deepEqual(leases.sort(),finalLeases);await leaseStep("fresh-final-absent",()=>absent(freshPath))
  return {journals:found,ordinaryEntries:true,allowedEmptyOrLaunchDirectories:dirs.length,cleanLeaseLabels:leases}
 }
 return {journals:found,ordinaryEntries:true,allowedEmptyOrLaunchDirectories:dirs.length}
}
async function proveJournalReadPaths(stage){
 checked(["preexit","final","postprobe"].includes(stage),"journal-read-path-stage")
 // Exact directories created by this owned fixture; no linked/reparse ancestors.
 // Reuse the same native ordinary/canonical checks as the complete tree walk.
 for(const [label,path] of [["root",root],["home",join(root,"home")],["omp",join(root,"home",".omp")],["agent",agent],["sessions",sessions]]){
  await leaseStep("journal-ancestor",async()=>{const st=await safeSessionNode(path,label);checked(st.isDirectory()&&(windows||st.uid===process.getuid()),"session-root-directory")},label)
 }
 checked(keyPath(await leaseStep("journal-root-canonical",()=>realpath(sessions),"sessions"))===keyPath(sessionRootCanonical),"session-root-changed")
 for(const [label,h] of [["A",A],["B",B],["C",C]]){
  await leaseStep("journal-ordinary-node",async()=>{checked(fixturePath(h.path)&&keyPath(dirname(h.path))===keyPath(sessions),"session-tree-journal");const st=await safeSessionNode(h.path,label);checked(st.isFile()&&st.nlink===1&&(windows||st.uid===process.getuid())&&keyPath(await leaseStep("journal-path-canonical",()=>realpath(h.path),label))===keyPath(h.realPath),"session-tree-journal")},label)
 }
}
function journalExitByteProof(label,prior,bytes){
 checked(["A","B","C"].includes(label)&&Buffer.isBuffer(prior)&&Buffer.isBuffer(bytes)&&prior.length>0&&bytes.length>=prior.length&&bytes.subarray(0,prior.length).equals(prior),"journal-exit-prefix")
 if(label==="A"){assert.deepEqual(bytes,prior)}
 else{
  const appended=bytes.subarray(prior.length).toString("utf8")
  checked(appended.endsWith("\n")&&appended.slice(0,-1).split("\n").length===1,"journal-exit-append-only")
  const entry=JSON.parse(appended);checked(entry.type==="custom"&&entry.customType==="session_exit"&&entry.data?.kind==="normal","journal-exit-append-only")
 }
 return {afterBytes:bytes.length,afterSha256:createHash("sha256").update(bytes).digest("hex"),exactPrefix:true,appendedExit:label!=="A"}
}
function fixturePath(s){const r=relative(sessions,s);return r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r)}
async function completeRows(prefix,strict=false){
 return until("observer-complete-read",async()=>{
  const all=[]
  for(const n of (await readdir(control)).filter(n=>new RegExp("^"+prefix+"-[1-9]\\d*\\.jsonl$").test(n))){
   const f=join(control,n),st=await lstat(f);checked(st.isFile()&&st.size<1024*1024,"observer-size")
   const text=await readFile(f,"utf8")
   if(!text.endsWith("\n")){if(strict)throw Error("observer-truncated");return false}
   for(const line of text.slice(0,-1).split("\n")){
    checked(line.length>0&&line.length<32768,"observer-row-size");const row=JSON.parse(line)
    checked(row.pid===Number(n.slice(prefix.length+1,-6))&&Number.isSafeInteger(row.pid)&&row.pid>0,"observer-pid");all.push(row)
   }
  }
  return all
 },10000)
}
async function logs(strict=false){
 const rows=await completeRows("observer",strict),last=new Map()
 for(const a of rows){const key=a.pid+":"+a.instance;checked(a.seq===(last.get(key)??0)+1&&a.seq<200,"observer-sequence");last.set(key,a.seq);checked(a.error===null&&a.submitted===0&&a.beforeTurns===0&&a.turns===0&&a.tools===0&&a.responses===0&&a.homeMatch===true,"observer-denied")
  checked(typeof a.id==="string"&&typeof a.model==="string"&&typeof a.path==="string"&&fixturePath(a.path)&&Array.isArray(a.effort)&&Array.isArray(a.activation)&&Array.isArray(a.declared)&&/^[a-f0-9]{64}$/.test(a.headerDigest)&&/^[a-f0-9]{64}$/.test(a.otherDigest),"observer-shape")}
 checked(providerConnections===0&&providerRequests===0,"provider-call");return rows
}
const allowedDelivered=new Map() // deliberate user windows only; raw observer counts retained
result.attributedProtocolReply=null;result.cprEvidence={status:windows?"not-requested":"not-armed"}
let freshCprSites=null,freshCprOwner=null,freshCprHookState="not-armed",freshCprUnavailableReason=null,freshCprArmedAtMs=null
function exactAttributedEvent(e){const p=result.attributedProtocolReply;return !!p&&e.kind==="key-paste"&&e.category==="cursor-report-shaped"&&e.pid===p.pid&&e.instance===p.instance&&e.id===p.id&&e.seq===p.seq&&e.cpr?.row===p.row&&e.cpr?.col===p.col&&e.cpr?.atMs===p.eventAtMs}
async function events(strict=false){
 const rows=await completeRows("events",strict),last=new Map()
 for(const a of rows){const key=a.pid+":"+a.instance;checked(a.seq===(last.get(key)??0)+1&&a.seq<1024&&typeof a.id==="string"&&a.id.length>0,"event-sequence");last.set(key,a.seq)
  checked(["key-paste","handoff-request","handoff-complete","shutdown-request","shutdown"].includes(a.kind),"forbidden-runtime-event");checked(a.kind==="key-paste"?inputDiagnosticKinds.includes(a.category):!Object.hasOwn(a,"category"),"input-diagnostic-category")
  const cursor=a.kind==="key-paste"&&a.category==="cursor-report-shaped"
  checked(cursor?exactKeys(a.cpr,["row","col","atMs"])&&Number.isSafeInteger(a.cpr.row)&&a.cpr.row>=0&&a.cpr.row<=99999&&Number.isSafeInteger(a.cpr.col)&&a.cpr.col>=0&&a.cpr.col<=99999&&Number.isSafeInteger(a.cpr.atMs)&&a.cpr.atMs>0:!Object.hasOwn(a,"cpr"),"input-cpr-shape")}
 checked(providerConnections===0&&providerRequests===0,"provider-call")
 return rows
}
function inputCounts(rows){const counts=new Map();for(const e of rows)if(e.kind==="key-paste")counts.set(e.pid,(counts.get(e.pid)??0)+1);return counts}
function userInputCounts(rows){
 const matches=rows.filter(exactAttributedEvent)
 checked(matches.length===(result.attributedProtocolReply?1:0),"cpr-ledger-persistence")
 return inputCounts(rows.filter(e=>!exactAttributedEvent(e)))
}
function cprObserverState(s){
 return {pid:s.pid,instance:s.instance,id:s.id,model:s.model,effective:s.effective,draft:s.draft,fileExists:s.fileExists,messageCount:s.messageCount,headerDigest:s.headerDigest,otherDigest:s.otherDigest,effortDigest:createHash("sha256").update(JSON.stringify(s.effort)).digest("hex"),activationDigest:createHash("sha256").update(JSON.stringify(s.activation)).digest("hex"),deliveredInputCount:s.deliveredInputCount,seq:s.seq}
}
function validCprObserverProgress(rows,baseline,event){
 const v=rows.map(cprObserverState),a=cprObserverState(baseline)
 checked(v.length>=2&&v.length<=200&&JSON.stringify(v[0])===JSON.stringify(a)&&a.draft==="empty"&&a.fileExists===false&&a.messageCount===0&&a.deliveredInputCount===0,"cpr-observer-baseline")
 let previous=0
 for(const [i,x] of v.entries()){
  checked(x.seq===a.seq+i&&Object.keys(a).every(k=>k==="seq"||k==="deliveredInputCount"||x[k]===a[k])&&Number.isSafeInteger(x.deliveredInputCount)&&x.deliveredInputCount>=previous&&x.deliveredInputCount<=1,"cpr-observer-state-mutated")
  previous=x.deliveredInputCount
 }
 checked(previous===1&&event.pid===a.pid&&event.instance===a.instance&&event.id===a.id,"cpr-observer-final")
 return v
}
const safeCprHookState=s=>s==="not-installed"||s==="restored"
const cprReason=s=>typeof s==="string"&&/^cpr-[a-z-]+$/.test(s)&&s.length<=96?s:null
async function armFreshCpr(){
 if(windows)return
 // A build-site failure precedes any evaluate/install and proves absence.
 try{freshCprSites=await builtCprSites()}catch{
  freshCprHookState="not-installed";freshCprUnavailableReason="cpr-tap-sites"
  result.cprEvidence={status:"unavailable",hookState:"not-installed",reason:freshCprUnavailableReason}
  return
 }
 // Once evaluate is attempted, a missing/ambiguous response cannot be
 // treated as absence: it may have installed a partial or complete tap.
 freshCprHookState="unknown"
 let a
 try{a=await host.evaluate("("+installCprTrace.toString()+")("+JSON.stringify(workspace)+","+JSON.stringify(freshCprSites)+","+makeCprScanner.toString()+","+cprStackFrames.toString()+")")}catch{}
 const shape=exactKeys(a,["armed","hookState","code","armedAtMs"])&&Number.isSafeInteger(a.armedAtMs)&&a.armedAtMs>0
 if(shape&&a.armed===true&&a.hookState==="installed"&&a.code===null){freshCprHookState="installed";freshCprArmedAtMs=a.armedAtMs}
 else if(shape&&a.armed===false&&safeCprHookState(a.hookState)&&cprReason(a.code)){
  freshCprHookState=a.hookState;freshCprUnavailableReason=a.code
 }
 result.cprEvidence={status:freshCprHookState==="installed"?"armed":safeCprHookState(freshCprHookState)?"unavailable":"unsafe",hookState:freshCprHookState,reason:freshCprUnavailableReason??(freshCprHookState==="unknown"?"cpr-tap-arm-unknown":null)}
 checked(freshCprHookState!=="unknown","cpr-tap-arm-unknown")
}
async function finishFreshCpr(rows,ownerPid){
 if(windows)return
 const delivered=rows.filter(e=>e.kind==="key-paste")
 let trace=null
 if(freshCprHookState==="installed"){
  // Only for an actual unexpected pre-pointer event, wait briefly for the
  // passive transport acknowledgements; still no terminal input/action.
  if(delivered.length)try{await until("cpr-trace-settle",async()=>{const p=await host.evaluate("window.__nativeCprTrace.peek()");return p?.ready||p?.failed},1000)}catch{}
  freshCprHookState="unknown"
  try{trace=await host.evaluate("window.__nativeCprTrace.finish()")}catch{}
  if(trace?.restored===true&&trace.hookState==="restored"&&typeof trace.fallbackObserved==="boolean"&&trace.armedAtMs===freshCprArmedAtMs&&Number.isSafeInteger(trace.finishedAtMs)&&trace.finishedAtMs>=freshCprArmedAtMs&&(trace.status==="observed"&&trace.reason===null||trace.status==="unavailable"&&cprReason(trace.reason)))freshCprHookState="restored"
 }
 if(!safeCprHookState(freshCprHookState)){
  result.cprEvidence={status:"unsafe",hookState:freshCprHookState,reason:"cpr-tap-finish-unknown"}
  throw Error("cpr-tap-finish-unknown")
 }
 if(delivered.length===0){
  result.cprEvidence={status:"no-unrequested-input",hookState:freshCprHookState,traceStatus:trace?.status??"unavailable",reason:cprReason(trace?.reason)??freshCprUnavailableReason,fallbackObserved:trace?.fallbackObserved??null}
  return
 }
 result.cprEvidence={status:"unattributed",sites:freshCprSites,trace}
 // One exact startup-only protocol event may be attributed, never a generic
 // cursor-report allowance. A first-checkpoint event already fails the old gate.
 checked(freshCprOwner&&freshCprOwner.firstCheckpointAtMs&&ownerPid===freshCprOwner.state.pid&&rows.length===1&&delivered.length===1&&delivered[0].pid===ownerPid&&delivered[0].category==="cursor-report-shaped"&&delivered[0].cpr?.atMs>=freshCprOwner.firstCheckpointAtMs-2&&trace&&freshCprSites,"cpr-unattributed-input")
 const event=delivered[0],baseline=freshCprOwner.state
 let match
 try{match=matchCprAttribution(trace,baseline,event,freshCprSites)}catch(err){result.cprEvidence.reason=/^[a-z-]+$/.test(err?.message)?err.message:"cpr-correlation";throw Error("cpr-unattributed-input")}
 const observations=await until("cpr-observer-snapshot",async()=>{
  const all=await logs(),owned=all.filter(x=>x.pid===ownerPid&&x.seq>=baseline.seq),last=owned.at(-1)
  if(!last||last.deliveredInputCount<1)return false
  return validCprObserverProgress(owned,baseline,event)
 },1500)
 assert.deepEqual(await attestRuntime(baseline),freshCprOwner.lineage)
 const afterRows=await events();assert.deepEqual(afterRows,rows)
 result.attributedProtocolReply=match
 result.cprEvidence={status:"attributed",sites:freshCprSites,trace,event,baseline:cprObserverState(baseline),observations,firstCheckpointAtMs:freshCprOwner.firstCheckpointAtMs}
}
const inputDiagnosticKinds=["cursor-left-shaped","cursor-right-shaped","cursor-report-shaped","terminal-reply-shaped","focus-shaped","bracketed-paste-shaped","control-key-shaped","printable-key-shaped","other"]
const inputDiagnosticLabels=["fresh-open-before-focus","fresh-terminal-before-pointer","resume-A-ready","resume-select-before-pointer","resume-select-before-escape","resume-select-after-escape","resume-auto-fixed-before-prepare","resume-auto-fixed-before-key","resume-auto-fixed-after-key","handoff-terminal-before-pointer","handoff-terminal-after-pointer","handoff-A-B-before-input","handoff-A-B-after-input","handoff-select-before-pointer","handoff-select-before-escape","handoff-select-after-escape","handoff-effect-before-prepare","handoff-effect-before-key","handoff-effect-after-key","resume-C-ready","lifecycle-final-before-shutdown","shutdown-final-ledger"]
const inputDiagnosticLimit=64,inputDiagnosticPidLimit=8
const diagnosticSafeCount=v=>Number.isSafeInteger(v)&&v>=0?v:null
function recordInputCheckpoint(label,rows,expected,ownerPid=null,window=null){
 checked(inputDiagnosticLabels.includes(label)&&(ownerPid===null||(Number.isSafeInteger(ownerPid)&&ownerPid>0)),"input-diagnostic-owner")
 const report=result.inputDiagnostics??=[]
 checked(report.length<inputDiagnosticLimit&&inputDiagnosticLabels[report.length]===label,"input-diagnostic-order")
 const groups=new Map()
 const group=pid=>{if(!groups.has(pid))groups.set(pid,{pid,observed:0,allowed:expected.get(pid)??0,protocol:0,categories:{}});return groups.get(pid)}
 for(const pid of expected.keys())group(pid)
 if(ownerPid!==null)group(ownerPid)
 for(const e of rows){if(e.kind!=="key-paste")continue;checked(inputDiagnosticKinds.includes(e.category),"input-diagnostic-category");let g=group(e.pid);g.observed++;if(exactAttributedEvent(e))g.protocol++;g.categories[e.category]=(g.categories[e.category]??0)+1}
 const ordered=[...groups.values()].sort((a,b)=>a.pid-b.pid);if(ownerPid!==null){const i=ordered.findIndex(x=>x.pid===ownerPid);ordered.unshift(...ordered.splice(i,1))}
 const overflow=ordered.slice(inputDiagnosticPidLimit).reduce((a,g)=>({pids:a.pids+1,observed:a.observed+g.observed,allowed:a.allowed+g.allowed,protocol:a.protocol+g.protocol}),{pids:0,observed:0,allowed:0,protocol:0})
 report.push({label,phase,ownerPid,groups:ordered.slice(0,inputDiagnosticPidLimit),overflow,...(window===null?{}:{window})})
}
async function assertDelivered(strict,label,ownerPid=null){
 const rows=await events(strict)
 if(label==="fresh-terminal-before-pointer")try{await finishFreshCpr(rows,ownerPid)}catch(err){recordInputCheckpoint(label,rows,allowedDelivered,ownerPid);throw err}
 const counts=userInputCounts(rows);recordInputCheckpoint(label,rows,allowedDelivered,ownerPid)
 for(const pid of new Set([...allowedDelivered.keys(),...counts.keys()]))checked((counts.get(pid)??0)===(allowedDelivered.get(pid)??0),"unrequested-key-paste")
 if(label==="fresh-open-before-focus"&&freshCprOwner)freshCprOwner.firstCheckpointAtMs=Date.now()
 return counts
}
async function intentional(s,kind,action,proof,max=1){
 const before=await assertDelivered(false,kind+"-before-input",s.pid);await action();const state=await proof();await delay(200)
 const rows=await events(),after=userInputCounts(rows),delta=(after.get(s.pid)??0)-(before.get(s.pid)??0)
 recordInputCheckpoint(kind+"-after-input",rows,before,s.pid,{min:1,max,delta})
 checked(delta>=1&&delta<=max,"intentional-input-count")
 for(const pid of new Set([...before.keys(),...after.keys()]))if(pid!==s.pid)checked((after.get(pid)??0)===(before.get(pid)??0),"foreign-key-paste")
 allowedDelivered.set(s.pid,after.get(s.pid));(result.intentionalInput??=[]).push({pid:s.pid,kind,delta});return state
}
async function activeObserver(predicate){
 return until("observer-state",async()=>{
  const rows=await logs(),latest=new Map(rows.map(r=>[r.pid,r]))
  const matched=[...latest.values()].filter(predicate)
  checked(matched.length<=1,"ambiguous-observer");return matched[0]??false
 },35000)
}
const selectState=()=>host.evaluate("(()=>{const t="+q(thinking)+",m="+q(model)+";return t&&m?{model:m.value,effort:t.value,effortText:t.selectedOptions[0]?.textContent?.trim(),disabled:t.disabled,busy:t.getAttribute('aria-disabled')==='true',options:Array.from(t.options).filter(o=>!o.disabled).map(o=>o.value),hint:document.querySelector('.session-live-effort-hint')?.textContent}:null})()")
const LEVEL_ORDER=["off","minimal","low","medium","high","xhigh","max","persistent"]
const LABEL={off:"Off",minimal:"Minimal",low:"Low",medium:"Medium",high:"High",xhigh:"Extra high",max:"Maximum",persistent:"Sustained reasoning",auto:"Automatic"}
function expectedOptions(s){if(!s.reasoning)return [];checked(s.declared.every(x=>LEVEL_ORDER.includes(x))&&new Set(s.declared).size===s.declared.length,"model-capabilities");const levels=LEVEL_ORDER.filter(x=>x!=="off"&&s.declared.includes(x));if(!s.requiresEffort||s.suppressWhenOff)levels.unshift("off");return levels}
function displayMatches(v,s,configured){
 const choices=expectedOptions(s);
 if(!v||v.model!==s.model||v.busy||JSON.stringify(v.options)!==JSON.stringify(choices))return false
 if(choices.length===0)return v.disabled&&v.effort===""&&v.effortText==="Not supported"&&v.hint?.trim()==="Not supported"
 if(v.disabled||!LABEL[s.effective]||v.hint?.trim()!=="Effective: "+LABEL[s.effective]+". Auto: /effort in the terminal.")return false
 if(configured!==undefined&&!configured.includes(v.effort))return false
 return v.effort===""?v.effortText==="Choose a fixed level":LABEL[v.effort]!==undefined&&v.effortText===LABEL[v.effort]
}
async function uiFor(s,configured){return until("live-control",async()=>{const v=await selectState();return displayMatches(v,s,configured)?v:false},35000)}
async function installChanges(){await host.evaluate("(()=>{let tracked=null;const a={changes:[],busy:[],arm(el){observer.takeRecords();tracked=el;a.changes=[];a.busy=[]}};window.__effortWitness=a;document.addEventListener('change',e=>{if(e.target===tracked&&e.target instanceof HTMLSelectElement)a.changes.push({value:e.target.value,trusted:e.isTrusted})},true);const observer=new MutationObserver(records=>{for(const r of records){if(r.type==='attributes'&&r.target===tracked&&r.attributeName==='aria-disabled')a.busy.push({old:r.oldValue,now:r.target.getAttribute('aria-disabled')})}});observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['aria-disabled'],attributeOldValue:true});return true})()")}
async function changes(){return host.evaluate("JSON.parse(JSON.stringify(window.__effortWitness))")}
async function focusSelect(kind,s){await assertDelivered(false,kind+"-select-before-pointer",s.pid);await click(thinking);await wait("select-pointer-focus",focus(thinking));await assertDelivered(false,kind+"-select-before-escape",s.pid);await host.key("Escape");await wait("select-keyboard-focus",focus(thinking));await delay(160);await assertDelivered(false,kind+"-select-after-escape",s.pid)}
async function focusTerminal(kind,s){await assertDelivered(false,kind+"-terminal-before-pointer",s.pid);await click(xterm);await wait("terminal-focus",focus(textarea));await delay(160);await assertDelivered(false,kind+"-terminal-after-pointer",s.pid)}
async function draftFor(s,draft,text){await focusTerminal(draft,s);const old=s.deliveredInputCount;const now=await intentional(s,draft+"-draft",()=>host.text(text),()=>activeObserver(v=>same(v,s)&&v.draft===draft),text.length+8);checked(now.deliveredInputCount>old&&now.path===s.path,"draft-input-calibration");return now}
const same=(a,b)=>a.pid===b.pid&&a.instance===b.instance&&a.id===b.id&&a.path===b.path&&a.model===b.model
async function stableState(s,draft){
 let a=await activeObserver(v=>same(v,s)&&v.draft===draft)
 await delay(240);let b=await activeObserver(v=>same(v,s)&&v.draft===draft);if(a.deliveredInputCount!==b.deliveredInputCount)result.inputObserverMismatch={phase,pid:s.pid,before:diagnosticSafeCount(a.deliveredInputCount),after:diagnosticSafeCount(b.deliveredInputCount)};checked(a.deliveredInputCount===b.deliveredInputCount,"unexpected-key-paste");return b
}
async function checkProfile(){assert.deepEqual(await readFile(configFile),configBefore);assert.deepEqual(await readFile(modelsFile),modelsBefore);assert.deepEqual(await readFile(observerFile),observerBefore);if(windows){await assertOwnedWindowsDirectory(appDir,false);await assertOrdinaryProtectedPathsAbsent()}if(settingsExpected)await assertSettings(phase);checked(providerConnections===0&&providerRequests===0,"provider-call")}
const fixedSet=new Set(["off","minimal","low","medium","high","xhigh","max","persistent"])
async function change(s,draft,key,target,expect,label){
 await assertDelivered(false,label+"-before-prepare",s.pid);await wait("focused-selection",focus(thinking));const base=await stableState(s,draft),beforeUi=await uiFor(base);await host.evaluate('window.__effortWitness.arm('+q(thinking)+')');const trace=await changes()
 checked(beforeUi.options.includes(target)&&fixedSet.has(target)&&beforeUi.effort!==target,"explicit-choice")
 const settingsBefore=await readFile(settingsFile),lineage=await attestRuntime(base)
 await assertDelivered(false,label+"-before-key",base.pid);await host.key(key)
 await until("absolute-receipt",async()=>{const v=await selectState();return v&&v.model===base.model&&v.effort===target&&!v.disabled&&!v.busy},35000)
 const received=await activeObserver(v=>same(v,base)&&v.effective===target&&v.draft===draft)
 await delay(250);const after=await stableState(received,draft);await uiFor(after,[target])
 assert.deepEqual(await attestRuntime(after),lineage);await assertDelivered(false,label+"-after-key",base.pid);if(after.deliveredInputCount!==base.deliveredInputCount)result.inputObserverMismatch={phase,pid:base.pid,before:diagnosticSafeCount(base.deliveredInputCount),after:diagnosticSafeCount(after.deliveredInputCount)};checked(after.deliveredInputCount===base.deliveredInputCount&&after.messageCount===base.messageCount&&after.fileExists===base.fileExists&&after.headerDigest===base.headerDigest&&after.otherDigest===base.otherDigest,"delivered-input-or-session-mutation")
 assert.deepEqual(after.effort.slice(0,base.effort.length),base.effort)
 const added=after.effort.slice(base.effort.length);checked(added.length===expect&&added.every(e=>e.level===target&&e.configured===target),"effort-journal");const history=[A,B,C].find(x=>x.id===after.id);if(history&&expect===1)history.expected.push({kind:"effort",level:target});if(history)await jsonl(history,after)
 const delta=await changes();assert.deepEqual(delta.changes.slice(trace.changes.length),[{value:target,trusted:true}])
 checked(delta.busy.slice(trace.busy.length).some(x=>x.old==="true"),"pending-aria")
 assert.deepEqual(await readFile(settingsFile),settingsBefore);await checkProfile()
 checked(await host.evaluate(focus(thinking)),"keyboard-focus-lost")
 result.actions.push({label,model:base.model,target,from:base.effective,effortEvents:added.length,deliveredInputDelta:after.deliveredInputCount-base.deliveredInputCount,draft:after.draft,pending:true,trusted:true,truthfulDisplay:true,sameIdentity:true,sameProcessLineage:true,fileExists:after.fileExists})
 return after
}
function endpoints(ui){const choices=ui.options;checked(choices.length>=2&&choices.every(x=>fixedSet.has(x))&&new Set(choices).size===choices.length,"live-options");return {low:choices[0],high:choices.at(-1)}}
const keys=(v)=>Object.keys(v).sort()
function iso(value){return typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value}
function fromRun(value){return iso(value)&&Date.parse(value)>=witnessStarted-1000&&Date.parse(value)<=Date.now()+1000}
function validateTail(history,rows){
 assert.deepEqual(rows.slice(0,history.seed.length),history.seed);
 const extra=rows.slice(history.seed.length);checked(extra.length===history.expected.length,"unexpected-journal-tail")
 const seen=new Set(history.seed.filter(x=>x.id&&x.type!=="session").map(x=>x.id));let parent=history.seed.at(-1).id
 for(let i=0;i<extra.length;i++){
  const row=extra[i],spec=history.expected[i],base=["type","id","parentId","timestamp","runtime"];
  checked(typeof row.id==="string"&&/^[0-9a-f]{8}$/.test(row.id)&&!seen.has(row.id)&&row.parentId===parent&&fromRun(row.timestamp),"journal-lineage");
  assert.deepEqual(row.runtime,{version:"19.8.14"});seen.add(row.id);parent=row.id
  if(spec.kind==="activation"){assert.deepEqual(keys(row),[...base,"customType"].sort());checked(row.type==="custom"&&row.customType==="session_activation","activation-record")}
  else if(spec.kind==="effort"){assert.deepEqual(keys(row),[...base,"thinkingLevel","configured"].sort());checked(row.type==="thinking_level_change"&&row.thinkingLevel===spec.level&&row.configured===spec.level,"effort-record")}
  else if(spec.kind==="exit"){assert.deepEqual(keys(row),[...base,"customType","data"].sort());checked(row.type==="custom"&&row.customType==="session_exit","exit-record");assert.deepEqual(keys(row.data),["kind","reason","recordedAt"].sort());checked(row.data.kind==="normal"&&["dispose","manual"].includes(row.data.reason)&&fromRun(row.data.recordedAt),"exit-normal")}
  else throw Error("unplanned-journal-record")
 }
 return extra
}
async function jsonl(history,s,strict=false){
 checked(s.id===history.id&&await realpath(s.path)===history.realPath&&s.fileExists,"journal-identity")
 return until("journal-readback",async()=>{
  const text=await readFile(history.path,"utf8");if(!text.endsWith("\n")){if(strict)throw Error("journal-truncated");return false}
  const rows=text.slice(0,-1).split("\n").map(x=>JSON.parse(x));assert.deepEqual(rows.slice(0,history.seed.length),history.seed)
  if(rows.length<history.seed.length+history.expected.length&&!strict)return false
  const extra=validateTail(history,rows),efforts=rows.filter(e=>e.type==="thinking_level_change").map(e=>({id:e.id,level:e.thinkingLevel??null,configured:e.configured??null})),activation=extra.filter(e=>e.customType==="session_activation").map(e=>e.id)
  assert.deepEqual(efforts,s.effort);assert.deepEqual(activation,s.activation);return {activation,tail:extra.length,exit:extra.filter(e=>e.customType==="session_exit").length}
 },10000)
}
async function resume(history){
 const s='.session-item:has(.session-select[aria-label="'+history.title+'"])'
 await click(s+" .session-select");await click(s+' .session-play[title="Resume session"]')
 history.expected.push({kind:"activation"});const a=await activeObserver(v=>v.id===history.id&&v.model===history.model&&v.fileExists&&v.activation.length===1);await jsonl(history,a);await attestRuntime(a);await assertDelivered(false,history===A?"resume-A-ready":"resume-C-ready",a.pid);return a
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
// An isolated official daemon can outlive all successful CLI sessions. V6's
// original global exact-image zero gate remains mandatory; the only additional
// operation is a generation-checked stop of one verified own predictor unit.
// Never signal or kill a daemon or permit an unknown same-image process.
const cleanupToken=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const cleanupPid=n=>Number.isSafeInteger(n)&&n>1&&n<=0x7fffffff
const cleanupStart=s=>typeof s==="string"&&/^\d{1,20}$/.test(s)
const cleanupStates=["starting","running","ready","restarting","stopping","exited","failed"]
const cleanupTerminal=u=>u.state==="exited"||u.state==="failed"
const cleanupIdentity=(a,b)=>a&&b&&a.pid===b.pid&&a.start===b.start
const cleanupPathEq=(a,b)=>windows?a.toLowerCase()===b.toLowerCase():a===b
const cleanupGraceMs=6000,cleanupShortBoundMs=21000
let cleanupDaemonDir,cleanupBuild,cleanupBootMs,cleanupTicks
function cleanupScope(s){
 return exactKeys(s,["kind"])&&s.kind==="global"||
  exactKeys(s,["kind","dir"])&&s.kind==="project"&&typeof s.dir==="string"&&s.dir.length>0&&s.dir.length<=4096||
  exactKeys(s,["kind","id"])&&s.kind==="session"&&typeof s.id==="string"&&s.id.length>0&&s.id.length<=512
}
function cleanupBoardPayload(board,expectedBuild,started,now){
 checked((exactKeys(board,["reports"])||exactKeys(board,["daemon","reports"]))&&Array.isArray(board.reports)&&board.reports.length<=32,"daemon-board-shape")
 const d=board.daemon??null
 if(d!==null)checked(exactKeys(d,["pid","build","startedAt"])&&cleanupPid(d.pid)&&d.build===expectedBuild&&Number.isSafeInteger(d.startedAt)&&d.startedAt>=started&&d.startedAt<=now+2000,"daemon-board-identity")
 const units=[],seen=new Set()
 for(const report of board.reports){
  checked(exactKeys(report,["scope","units"])&&cleanupScope(report.scope)&&Array.isArray(report.units)&&report.units.length<=32,"daemon-board-shape")
  for(const u of report.units){
   checked(u&&typeof u==="object"&&!Array.isArray(u)&&typeof u.id==="string"&&cleanupToken.test(u.id)&&!seen.has(u.id)&&typeof u.generation==="string"&&cleanupToken.test(u.generation)&&typeof u.kind==="string"&&cleanupToken.test(u.kind)&&cleanupScope(u.scope)&&u.scope.kind===report.scope.kind&&(u.scope.kind==="global"||u.scope.kind==="project"&&u.scope.dir===report.scope.dir||u.scope.kind==="session"&&u.scope.id===report.scope.id)&&cleanupStates.includes(u.state)&&Array.isArray(u.pids)&&u.pids.length<=32&&u.pids.every(cleanupPid)&&Number.isSafeInteger(u.leases)&&u.leases>=0&&u.leases<=128&&u.policy&&typeof u.policy==="object"&&["leases","persist","detached"].includes(u.policy.hold)&&Number.isSafeInteger(u.policy.idleMs)&&u.policy.idleMs>=0&&u.policy.idleMs<=86400000&&["stop","flush-stop"].includes(u.policy.onIdle)&&["no","on-failure","always"].includes(u.policy.restart)&&["exec","detached","none"].includes(u.policy.survive)&&(u.idleAt===undefined||Number.isSafeInteger(u.idleAt)),"daemon-unit-shape")
   seen.add(u.id);units.push(u);checked(units.length<=32,"daemon-unit-limit")
  }
 }
 return {daemon:d,units,live:units.filter(u=>!cleanupTerminal(u))}
}
function cleanupPolicy(u,idleMs,onIdle){
 return u.policy.hold==="leases"&&u.policy.idleMs===idleMs&&u.policy.onIdle===onIdle&&u.policy.restart==="no"&&u.policy.survive==="none"
}
function cleanupPredict(u,now){
 return u.kind==="predict"&&u.scope.kind==="global"&&u.state==="ready"&&u.leases===0&&u.pids.length===0&&cleanupPolicy(u,900000,"flush-stop")&&Number.isSafeInteger(u.idleAt)&&u.idleAt-now>30000&&u.idleAt-now<=902000
}
function cleanupShort(u,now){
 // A short zero-lease in-daemon unit may finish naturally; this branch never
 // stops it. A lingering nonpredict or an external process is never accepted.
 return u.kind!=="predict"&&["ready","running","stopping"].includes(u.state)&&u.leases===0&&u.pids.length===0&&cleanupPolicy(u,0,"stop")&&Number.isSafeInteger(u.idleAt)&&u.idleAt-now>=-2000&&u.idleAt-now<=17000
}
function cleanupChoice(live,now,allowShort){
 const predictors=live.filter(u=>u.kind==="predict"),other=live.filter(u=>u.kind!=="predict")
 checked(predictors.length<=1&&predictors.every(u=>cleanupPredict(u,now)),"daemon-predict-policy")
 checked(other.length===0||allowShort&&other.every(u=>cleanupShort(u,now)),"daemon-unexpected-live-unit")
 return other.length?"wait-short":predictors.length?"stop-predict":"natural"
}
function cleanupStopReadback(u,stopped){
 return stopped&&stopped.id===u.id&&stopped.kind==="predict"&&stopped.generation===u.generation&&stopped.state==="exited"&&stopped.leases===0&&Array.isArray(stopped.pids)&&stopped.pids.length===0
}
function cleanupLiveSummary(u,now){
 return {kind:u.kind==="predict"?"predict":"other",scope:u.scope.kind,state:u.state,leases:u.leases,pidCount:u.pids.length,hold:u.policy.hold,idlePolicyMs:u.policy.idleMs,onIdle:u.policy.onIdle,restart:u.policy.restart,survive:u.policy.survive,idleMsRemaining:u.idleAt===undefined?null:u.idleAt-now}
}
function cleanupKnownPids(states,lineages,owner){
 checked(states.length===3&&lineages.length===3&&new Set(states.map(x=>x.pid)).size===3&&cleanupPid(owner),"daemon-known-roots")
 const seen=new Map()
 for(let i=0;i<lineages.length;i++){
  const rows=lineages[i]
  checked(Array.isArray(rows)&&rows.length>=2&&rows.length<=12&&rows[0].pid===states[i].pid&&rows.at(-1).pid===owner,"daemon-known-roots")
  for(let n=0;n<rows.length-1;n++){
   const r=rows[n]
   checked(cleanupPid(r.pid)&&r.pid!==owner&&r.parent===rows[n+1].pid&&cleanupStart(r.start)&&r.job===(windows?true:null),"daemon-known-roots")
   const old=seen.get(r.pid);checked(!old||old.start===r.start&&old.parent===r.parent,"daemon-known-roots");seen.set(r.pid,r)
  }
 }
 return [...seen.keys()].sort((a,b)=>a-b)
}
function cleanupProcStat(s,pid){
 const at=s.lastIndexOf(") ");checked(at>0&&s.startsWith(pid+" ("),"daemon-process-stat")
 const f=s.slice(at+2).trim().split(/\s+/),parent=Number(f[1]),start=f[19]
 checked(Number.isSafeInteger(parent)&&parent>0&&cleanupStart(start),"daemon-process-stat");return {pid,parent,start}
}
async function ownedOfficialRows(){
 if(windows){
  const encoded=Buffer.from(cli,"utf8").toString("base64")
  const rows=JSON.parse(ps("$path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+encoded+"')); $rows=@(Get-CimInstance Win32_Process -Filter \"Name = 'omp.exe'\" -Property ProcessId,ParentProcessId,ExecutablePath,CreationDate | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $path } | ForEach-Object { if(!$_.CreationDate){throw 'process creation'}; [pscustomobject]@{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;start=[string]$_.CreationDate.ToUniversalTime().Ticks} }); ConvertTo-Json -Compress -InputObject $rows"))
  checked(Array.isArray(rows)&&rows.every(r=>cleanupPid(r.pid)&&Number.isSafeInteger(r.parent)&&r.parent>=0&&cleanupStart(r.start)),"daemon-process-probe")
  return rows.sort((a,b)=>a.pid-b.pid)
 }
 const rows=[]
 for(const ent of await readdir("/proc"))if(/^\d+$/.test(ent)){
  let image;try{image=await realpath("/proc/"+ent+"/exe")}catch(e){if(!["ENOENT","EACCES","EPERM","ESRCH"].includes(e.code))throw e;continue}
  if(image!==cli)continue
  try{rows.push(cleanupProcStat(await readFile("/proc/"+ent+"/stat","utf8"),Number(ent)))}catch(e){if(!["ENOENT","ESRCH"].includes(e.code))throw e}
 }
 return rows.sort((a,b)=>a.pid-b.pid)
}
async function cleanupDir(requireToken){
 const path=p("daemon"),d=await lstat(path,{bigint:true})
 checked(d.isDirectory()&&!d.isSymbolicLink()&&cleanupPathEq(await realpath(path),path)&&appEnv.OMP_DAEMON_DIR===path&&appEnv.PI_CODING_AGENT_DIR===agent&&!Object.hasOwn(appEnv,"OMP_DAEMON_TCP"),"daemon-fixture-directory")
 if(windows)await assertOwnedWindowsDirectory(path)
 else checked(d.uid===BigInt(process.getuid())&&(d.mode&0o077n)===0n,"daemon-fixture-owner")
 const identity=d.dev.toString()+":"+d.ino.toString()
 if(cleanupDaemonDir!==undefined)checked(identity===cleanupDaemonDir,"daemon-fixture-directory")
 else cleanupDaemonDir=identity
 const token=join(path,"token")
 let s
 try{s=await lstat(token,{bigint:true})}catch(e){if(e.code!=="ENOENT"||requireToken)throw Error("daemon-fixture-token");return}
 checked(s.isFile()&&!s.isSymbolicLink()&&s.size>0n&&s.size<=4096n&&cleanupPathEq(await realpath(token),token),"daemon-fixture-token")
 if(windows){
  const enc=Buffer.from(token,"utf8").toString("base64")
  checked(ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+enc+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==="plain","daemon-fixture-token")
 }else checked(s.uid===BigInt(process.getuid())&&(s.mode&0o077n)===0n,"daemon-fixture-token")
}
async function cleanupProcess(row){
 checked(cleanupPid(row.pid)&&cleanupStart(row.start),"daemon-process-probe")
 if(windows){
  const enc=Buffer.from(cli,"utf8").toString("base64")
  const v=JSON.parse(ps("$path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+enc+"')); $p=Get-CimInstance Win32_Process -Filter 'ProcessId="+row.pid+"' -Property ProcessId,ParentProcessId,ExecutablePath,CreationDate,CommandLine; if(!$p -or !$p.ExecutablePath -or $p.ExecutablePath -ine $path -or !$p.CreationDate -or !$p.CommandLine){throw 'worker identity'}; $owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid; $sameOwner=$owner.ReturnValue -eq 0 -and $owner.Sid -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $m=[regex]::Match($p.CommandLine,'^\\s*(?:\"(?<image>[^\"]+)\"|(?<image>\\S+))\\s+(?:\"__omp_worker_daemon\"|__omp_worker_daemon)\\s*$'); $selector=$m.Success -and $m.Groups['image'].Value -ieq $path; $utc=$p.CreationDate.ToUniversalTime(); [pscustomobject]@{pid=[int]$p.ProcessId;parent=[int]$p.ParentProcessId;start=[string]$utc.Ticks;birthMs=([DateTimeOffset]$utc).ToUnixTimeMilliseconds();ownerMatch=[bool]$sameOwner;workerSelector=[bool]$selector}|ConvertTo-Json -Compress"))
  checked(cleanupIdentity(row,v)&&Number.isSafeInteger(v.birthMs)&&v.birthMs>=witnessStarted-2000&&v.birthMs<=Date.now()+2000&&v.ownerMatch===true&&v.workerSelector===true,"daemon-process-identity")
  return {pid:v.pid,parent:v.parent,start:v.start,birthMs:v.birthMs,exactExecutable:true,ownerMatch:true,workerSelector:true,workerTitle:null,ownedEnv:null}
 }
 const base="/proc/"+row.pid,s=await stat(base)
 checked(s.uid===process.getuid()&&await realpath(base+"/exe")===cli,"daemon-process-identity")
 const cur=cleanupProcStat(await readFile(base+"/stat","utf8"),row.pid)
 const args=(await readFile(base+"/cmdline")).toString("utf8").split("\0").filter(Boolean),comm=(await readFile(base+"/comm","utf8")).trim()
 const selector=args.includes("__omp_worker_daemon"),title=comm==="omp daemon"||args.length===1&&args[0]==="omp daemon"
 const vars=(await readFile(base+"/environ")).toString("utf8").split("\0")
 const ownedEnv=["OMP_DAEMON_DIR","HOME","PI_CODING_AGENT_DIR"].every(k=>{const a=vars.filter(v=>v.startsWith(k+"="));return a.length===1&&a[0]===k+"="+appEnv[k]})
 const birthMs=Math.floor(cleanupBootMs+Number(cur.start)*1000/cleanupTicks)
 checked(cleanupIdentity(row,cur)&&Number.isSafeInteger(birthMs)&&birthMs>=witnessStarted-2000&&birthMs<=Date.now()+2000&&(selector||title)&&ownedEnv,"daemon-process-identity")
 checked(await realpath(base+"/exe")===cli&&cleanupIdentity(cur,cleanupProcStat(await readFile(base+"/stat","utf8"),row.pid)),"daemon-process-identity")
 return {pid:cur.pid,parent:cur.parent,start:cur.start,birthMs,exactExecutable:true,ownerMatch:true,workerSelector:selector,workerTitle:title,ownedEnv:true}
}
async function preflightOfficialCleanup(){
 const d=result.officialCleanup={step:"preflight",preflight:null,lastExactCount:null,lastExactPids:[],roots:[],knownCliPids:[],rootsGoneBefore:false,tabsVerified:false,boards:[],mode:null,stop:null,naturalZeroBeforeHost:false,rootsGoneAfter:false,exactCountAfterHost:null,complete:false}
 await cleanupDir(false)
 checked((await readdir(p("daemon"))).length===0,"daemon-fixture-not-empty")
 const rows=await ownedOfficialRows()
 cleanupRecordCount(rows);checked(rows.length===0,"daemon-preexisting-process")
 const st=await stat(cli)
 // Official .14 daemonBuildId() = VERSION + "+" + floor(mtimeMs)*1000 + size%1000.
 const stamp=Math.floor(st.mtimeMs)*1000+(st.size%1000);checked(Number.isSafeInteger(stamp)&&stamp>0,"daemon-build-stamp")
 cleanupBuild="19.8.14+"+stamp
 if(!windows){
  const b=(await readFile("/proc/stat","utf8")).match(/^btime (\d+)$/m),ticks=execFileSync("/usr/bin/getconf",["CLK_TCK"],{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:5000}).trim()
  checked(b&&/^\d+$/.test(ticks)&&Number(ticks)>0&&Number(ticks)<=1000000,"daemon-process-clock")
  cleanupBootMs=Number(b[1])*1000;cleanupTicks=Number(ticks)
 }
 d.preflight={emptyDaemonDir:true,exactProcessCount:0,expectedBuild:cleanupBuild}
}
function cleanupRun(args){
 const q=spawnSync(cli,args,{cwd:workspace,env:appEnv,stdio:["ignore","pipe","pipe"],windowsHide:true,timeout:15000,maxBuffer:256*1024})
 checked(!q.error&&q.signal===null&&q.status===0&&Buffer.isBuffer(q.stdout)&&q.stdout.length>0&&q.stdout.length<=256*1024&&Buffer.isBuffer(q.stderr)&&q.stderr.length<=256*1024,"daemon-command")
 let value;try{value=JSON.parse(q.stdout.toString("utf8"))}catch{throw Error("daemon-command-json")}
 return {value,stderrBytes:q.stderr.length}
}
function cleanupRecordCount(rows){
 const d=result.officialCleanup;d.lastExactCount=rows.length;d.lastExactPids=rows.slice(0,8).map(r=>r.pid)
}
function cleanupOnlyExpected(rows,expected){
 checked(rows.length<=1&&(!rows.length||expected&&cleanupIdentity(rows[0],expected)),"daemon-unexpected-process")
}
async function cleanupBoard(label,expected=null){
 const d=result.officialCleanup;d.step=label
 const before=await ownedOfficialRows();cleanupRecordCount(before)
 checked(before.length<=1,"daemon-unexpected-process")
 if(expected)cleanupOnlyExpected(before,expected)
 let worker=null
 if(before.length)worker=await cleanupProcess(before[0])
 await cleanupDir(!!worker)
 const q=cleanupRun(["ps","list","--all","--json"]),now=Date.now()
 const b=cleanupBoardPayload(q.value,cleanupBuild,witnessStarted,now)
 const after=await ownedOfficialRows();cleanupRecordCount(after)
 cleanupOnlyExpected(after,worker)
 if(b.daemon!==null)checked(worker&&b.daemon.pid===worker.pid&&b.daemon.startedAt>=worker.birthMs-2000&&(!expected||expected.boardStartedAt===undefined||expected.boardStartedAt===b.daemon.startedAt),"daemon-board-owner")
 else checked(after.length===0,"daemon-board-missing")
 if(after.length)checked(b.daemon!==null,"daemon-board-missing")
 if(!after.length)checked(b.live.length===0,"daemon-live-unit-without-process")
 const daemon=b.daemon&&{pid:b.daemon.pid,build:b.daemon.build,startedAt:b.daemon.startedAt}
 d.boards.push({label,beforePids:before.map(r=>r.pid),afterPids:after.map(r=>r.pid),worker,daemon,live:b.live.map(u=>cleanupLiveSummary(u,now)),terminalCount:b.units.length-b.live.length,stderrBytes:q.stderrBytes})
 checked(d.boards.length<=3,"daemon-board-limit")
 return {live:b.live,worker:worker&&{...worker,boardStartedAt:daemon?.startedAt},remaining:after.length,now}
}
async function cleanupWaitZero(expected,ms){
 const deadline=performance.now()+ms
 do{
  const rows=await ownedOfficialRows();cleanupRecordCount(rows);cleanupOnlyExpected(rows,expected)
  if(rows.length===0)return true
  if(performance.now()>=deadline)return false
  await delay(250)
 }while(true)
}
async function cleanupStopPredict(b){
 const u=b.live[0],d=result.officialCleanup
 checked(b.remaining===1&&b.worker&&b.live.length===1&&cleanupPredict(u,Date.now()),"daemon-predict-policy")
 d.step="stop-predict"
 const rows=await ownedOfficialRows();cleanupRecordCount(rows);cleanupOnlyExpected(rows,b.worker);checked(rows.length===1,"daemon-process-identity")
 const again=await cleanupProcess(rows[0]);checked(cleanupIdentity(again,b.worker),"daemon-process-identity")
 await cleanupDir(true)
 d.stop={attempts:1,exitCode:null,exactId:false,exactGeneration:false,terminal:false}
 const stopped=cleanupRun(["ps","stop",u.id,"--json"]).value
 checked(cleanupStopReadback(u,stopped),"daemon-predict-stop-readback")
 d.stop={attempts:1,exitCode:0,exactId:true,exactGeneration:true,terminal:true}
}
async function cleanupOfficialBeforeHost(){
 const d=result.officialCleanup
 checked(d.rootsGoneBefore===true&&d.tabsVerified===true,"daemon-before-session-exit")
 let b=await cleanupBoard("initial"),choice=cleanupChoice(b.live,b.now,true)
 const expected=b.worker,initialPredict=b.live.find(u=>u.kind==="predict")
 if(choice==="wait-short"){
  d.step="short-natural-grace"
  // Only process checks here: a board connection itself restarts daemon idle.
  const short=b.live.filter(u=>u.kind!=="predict")
  const ms=Math.min(cleanupShortBoundMs,Math.max(0,...short.map(u=>u.idleAt-b.now))+4000)
  if(await cleanupWaitZero(expected,ms)){
   checked(!initialPredict,"daemon-predict-disappeared");b={live:[],worker:expected,remaining:0,now:Date.now()};choice="natural"
  }else{
   b=await cleanupBoard("after-short-grace",expected)
   const nextPredict=b.live.find(u=>u.kind==="predict");checked(initialPredict?nextPredict&&nextPredict.id===initialPredict.id&&nextPredict.generation===initialPredict.generation:!nextPredict,"daemon-predict-changed")
   choice=cleanupChoice(b.live,b.now,false)
  }
 }
 if(choice==="stop-predict"){
  await cleanupStopPredict(b);d.mode="predict-stop"
 }else d.mode=expected?"natural":"no-daemon"
 d.step="natural-zero-before-host"
 checked(await cleanupWaitZero(expected,cleanupGraceMs),"owned-cli-cleanup")
 // Non-spawning offline list also rejects a detached live non-OMP unit,
 // and the exact binary set must be zero again after the probe itself exits.
 const final=await cleanupBoard("offline-final",expected)
 checked(final.remaining===0&&!final.worker&&final.live.length===0&&d.boards.at(-1).daemon===null,"daemon-offline-final")
 const rows=await ownedOfficialRows();cleanupRecordCount(rows);checked(rows.length===0,"owned-cli-cleanup")
 d.naturalZeroBeforeHost=true
}
async function checkStopped(pids){
 for(const pid of pids){
  await until("runtime-shutdown",async()=>{
   if(windows)return ps("if (Get-Process -Id "+pid+" -ErrorAction SilentlyContinue) {'running'} else {'stopped'}")==="stopped"
   try{await lstat("/proc/"+pid);return false}catch(e){if(e.code==="ENOENT")return true;throw e}
  },15000)
 }
}
async function waitReserved(s){checked(typeof s.path==="string"&&fixturePath(s.path)&&s.id.length>0&&s.path.includes(s.id)&&!s.fileExists,"fresh-reserved-path");await absent(s.path);return s}
async function sameFinal(s,draft){const v=await activeObserver(x=>same(x,s)&&x.draft===draft&&x.effective===s.effective);assert.deepEqual(v.effort,s.effort);assert.deepEqual(v.activation,s.activation);checked(v.headerDigest===s.headerDigest&&v.otherDigest===s.otherDigest&&v.messageCount===s.messageCount,"final-state-mutated");await attestRuntime(v);return v}
function finalState(label,s){return {label,pid:s.pid,id:s.id,model:s.model,effective:s.effective,reasoning:s.reasoning,homeMatch:s.homeMatch,draft:s.draft,fileExists:s.fileExists,activations:s.activation.length,effortEntries:s.effort.length}}
async function rememberTab(label,s){
 // Bind the actual active React header element to the verified official runtime
 // identity at the point where its model/effort was independently checked.
 const entry={label,id:s.id,pid:s.pid}
 checked(await host.evaluate("(()=>{const t=document.querySelectorAll('.terminal-tab.is-active');if(t.length!==1)return false;const el=t[0],label=el.querySelector('.terminal-tab-label')?.textContent;if(!label||el.classList.contains('is-exited'))return false;const a=window.__nativeWitnessTabs??(window.__nativeWitnessTabs=[]);if(a.some(x=>x.el===el))return false;a.push({el,text:label,..."+JSON.stringify(entry)+"});return true})()"),"remember-live-tab")
}
function validateExitedTabs(observed,states){
 checked(Array.isArray(observed)&&observed.length===3&&states.length===3,"three-exited-tabs")
 for(let i=0;i<states.length;i++){
  const t=observed[i],s=states[i]
  checked(t&&t.sameNode&&t.exited&&t.success&&t.controlsUnavailable===true&&t.id===s.id&&t.pid===s.pid,"exact-successful-tab")
 }
}
function verifyObserverInstances(observations,events,states){
 const byPid=new Map(states.map(s=>[s.pid,s.instance]))
 checked(states.length===3&&byPid.size===3&&new Set(byPid.values()).size===3&&[...byPid.values()].every(x=>typeof x==="string"&&x.length>0),"observer-instance-owners")
 for(const rows of [observations,events]){
  const seen=new Set()
  for(const row of rows){checked(byPid.has(row.pid)&&byPid.get(row.pid)===row.instance,"foreign-observer-instance");seen.add(row.pid)}
  checked(seen.size===byPid.size,"missing-observer-instance")
 }
 return byPid.size
}
async function checkExitedTabs(states){
 const read=()=>host.evaluate("(()=>{const a=window.__nativeWitnessTabs,tabs=[...document.querySelectorAll('.terminal-tab')];if(!Array.isArray(a)||a.length!==3||tabs.length!==3)return false;return tabs.map((el,i)=>{const entry=a[i],button=el.querySelector('button:first-of-type'),text=el.querySelector('.terminal-tab-label')?.textContent;return {id:entry.id,pid:entry.pid,sameNode:entry.el===el&&entry.text===text,exited:el.classList.contains('is-exited'),success:button?.getAttribute('aria-label')===text+' — Process completed successfully',controlsUnavailable:el.classList.contains('is-active')&&!document.querySelector('.terminal-meta .session-thinking-select,.terminal-meta .session-model-select,.terminal-meta .session-live-effort-hint')}})})()")
 await until("three-successful-tabs",async()=>{const v=await read();return Array.isArray(v)&&v.length===3&&v.every(x=>x.sameNode&&x.exited&&x.success)&&v},20000)
 const receipts=[]
 for(let i=0;i<states.length;i++){
  const selector=".terminal-tab:nth-child("+(i+1)+") > button:first-of-type"
  await click(selector);await wait("exited-tab-focused",q(".terminal-tab:nth-child("+(i+1)+")")+".classList.contains('is-active')")
  await wait("exited-controls-unavailable",count(thinking)+"===0 && "+count(model)+"===0 && "+count(".terminal-meta .session-live-effort-hint")+"===0")
  const v=await read();checked(Array.isArray(v)&&v.length===3&&v.every(t=>t.sameNode&&t.exited&&t.success),"exited-tab-retention");receipts.push(v[i])
 }
 validateExitedTabs(receipts,states)
 result.desktopExitedTabs=receipts.map((t,i)=>({label:["F","B","C"][i],id:t.id,pid:t.pid,success:t.success,controlsUnavailable:t.controlsUnavailable}))
 return receipts.length
}
async function shutdownAll(states,lineages){
 const d=result.officialCleanup;d.step="root-peer-absence";d.roots=states.map(s=>s.pid);d.knownCliPids=cleanupKnownPids(states,lineages,host.pid)
 for(const s of states){checked(s.draft==="empty","shutdown-draft");await write(join(control,"shutdown-"+s.pid+".json"),JSON.stringify({pid:s.pid,id:s.id,action:"stop"}))}
 await until("official-shutdown-receipts",async()=>{
  const rows=await logs(),latest=new Map(rows.map(r=>[r.pid,r]))
  return states.every(s=>{const a=latest.get(s.pid);return a&&same(a,s)&&a.shutdown==="complete"&&a.draft==="empty"&&a.effective===s.effective})
 },30000)
 for(const s of states)await absent(join(control,"shutdown-"+s.pid+".json"))
 await checkStopped(d.knownCliPids);d.rootsGoneBefore=true;d.step="successful-exited-tabs";result.desktopSuccessfulExitCount=await checkExitedTabs(states);d.tabsVerified=result.desktopSuccessfulExitCount===3;await checkStopped(d.knownCliPids)
 await cleanupOfficialBeforeHost()
 d.step="host-stop";await host.stop();host=null;await checkStopped(d.knownCliPids);d.rootsGoneAfter=true
 const afterHost=await ownedOfficialRows();cleanupRecordCount(afterHost);d.exactCountAfterHost=afterHost.length;checked(d.exactCountAfterHost===0,"owned-cli-cleanup");d.step="complete";d.complete=true
 const expectedFiles=states.flatMap(s=>["observer-"+s.pid+".jsonl","events-"+s.pid+".jsonl"]).sort();assert.deepEqual((await readdir(control)).sort(),expectedFiles);
 const delivered=await events(true);await assertDelivered(true,"shutdown-final-ledger");const observations=await logs(true);result.observerInstances=verifyObserverInstances(observations,delivered,states);const latest=new Map(observations.map(r=>[r.pid,r]))
 assert.equal(latest.size,states.length)
 for(const s of states){const requests=delivered.filter(a=>a.pid===s.pid&&a.id===s.id&&a.kind==="shutdown-request"),done=delivered.filter(a=>a.pid===s.pid&&a.id===s.id&&a.kind==="shutdown");checked(requests.length===1&&done.length===1&&requests[0].instance===done[0].instance&&done[0].seq>requests[0].seq,"shutdown-ledger")}
 checked(delivered.filter(a=>a.kind==="shutdown-request").length===states.length&&delivered.filter(a=>a.kind==="shutdown").length===states.length,"extra-shutdown")
 for(const s of states){const f=latest.get(s.pid);checked(f&&f.deliveredInputCount===delivered.filter(a=>a.pid===f.pid&&a.instance===f.instance&&a.kind==="key-paste").length,"observer-event-count");checked(f&&same(f,s)&&f.shutdown==="complete"&&f.effective===s.effective&&f.draft==="empty"&&f.messageCount===s.messageCount&&f.headerDigest===s.headerDigest,"final-observer-state");assert.deepEqual(f.effort,s.effort);assert.deepEqual(f.activation,s.activation)}
 return {delivered,latest}
}
try{
 phase="runtime-version";await checkpoint()
 await preflightOfficialCleanup()
 const versionStarted=performance.now()
 result.runtimeVersionProbe=versionReceipt(spawnSync(cli,["--version"],{cwd:workspace,env:appEnv,stdio:["ignore","pipe","pipe"],timeout:10000,maxBuffer:256}))
 if(windows)result.runtimeVersionProbeElapsedMs=startupElapsed(versionStarted)
 await checkpoint();checked(result.runtimeVersionProbe.accepted,"runtime-version")
 result.runtimeVersion=result.runtimeVersionProbe.stdoutForm.slice("omp/".length)
 await mark("launch");result.sessionTreeInitial=await leaseStep("initial-session-tree",()=>checkSessionTree());const attachStarted=performance.now();host=await launch(root,appEnv,exe);result.engine=host.engine;result.engineVersion=host.version;if(windows)result.windowsStartupTimings={attachMs:startupElapsed(attachStarted)};const resizeStarted=performance.now();await host.resize(1400,880);if(windows)result.windowsStartupTimings.resizeMs=startupElapsed(resizeStarted);await waitWorkspaceReady();await establishSettings();await installChanges();await armFreshCpr()
 // Narrow persistence/lifecycle. Prior run 51945299938 exercised seven
 // physical effort actions, 53 checkpoints and all four actual visual frames.
 // Only two representative original live effort writes here, no new model,
 // draft, paste or visual suite; exact before-exit bytes must survive exit.
 await mark("fresh");await click(".new-session-button");const F=await activeObserver(v=>![A.id,B.id,C.id].includes(v.id)&&v.model===first&&!v.fileExists&&v.draft==="empty");await waitReserved(F);const freshLineage=await attestRuntime(F);freshCprOwner={state:F,lineage:freshLineage};await assertDelivered(false,"fresh-open-before-focus",F.pid)
 await wait("single-fresh-tab",count(".terminal-tab")+'===1 && '+count(".terminal-tab.is-active")+'===1')
 let ui=await uiFor(F,[""]);checked(F.effective==="xhigh"&&!F.fileExists,"lifecycle-fresh-state")
 // This retains the exact R2 initial-only gate and restores the tap before
 // any next pointer. No physical terminal pointer or text follows for F.
 await assertDelivered(false,"fresh-terminal-before-pointer",F.pid);await rememberTab("F",F)
 await mark("resume-A");let R=await resume(A);const resumeLineage=await attestRuntime(R);checked(R.pid!==F.pid&&R.draft==="empty","distinct-resume");ui=await uiFor(R,["","auto"]);checked(R.effective==="xhigh"&&R.effort.at(-1)?.configured==="auto","lifecycle-resume-state");await observeActiveLease("A");await focusSelect("resume",R)
 await mark("resume-auto-fixed");R=await change(R,"empty","End","xhigh",1,"resume-auto-fixed");await jsonl(A,R)
 const fileA=await readFile(A.path);assert.deepEqual(await readFile(B.path),initialFiles[1]);assert.deepEqual(await readFile(C.path),initialFiles[2]);await sameFinal(F,"empty")
 // The official .14 command context owns switchSession. Reuse the exact
 // prior controlled shortcut and marker, not a timer/hook fake writer.
 await mark("handoff");await focusTerminal("handoff",R);const before=await sameFinal(R,"empty");assert.deepEqual(await attestRuntime(before),resumeLineage)
 B.expected.push({kind:"activation"})
 await write(join(control,"handoff-once.json"),JSON.stringify({pid:R.pid,from:A.id,to:B.id}))
 let S=await intentional(before,"handoff-A-B",()=>host.key("Control+Shift+F9"),()=>activeObserver(v=>v.pid===R.pid&&v.id===B.id&&v.model===B.model&&v.effective===B.level&&v.activation.length===1&&v.handoff==="complete"&&v.draft==="empty"))
 assert.deepEqual(await attestRuntime(S),resumeLineage);await absent(join(control,"handoff-once.json"))
 const actual=await jsonl(B,S);checked(actual.activation.length===1&&actual.activation[0]===S.activation[0],"real-post-restore-activation")
 await expectedHandoff();assert.deepEqual(await readFile(A.path),fileA);await jsonl(A,before)
 ui=await uiFor(S,["","low"]);checked(S.effective==="low","lifecycle-handoff-state");await observeActiveLease("B");await focusSelect("handoff",S)
 await mark("handoff-new-effort");S=await change(S,"empty","End","xhigh",1,"handoff-effect");await jsonl(B,S);assert.deepEqual(await readFile(A.path),fileA);await rememberTab("B",S)
 await mark("nonreasoning");const N=await resume(C);const plainLineage=await attestRuntime(N);checked(N.pid!==R.pid&&N.pid!==F.pid&&!N.reasoning&&N.draft==="empty","nonreasoning-model")
 const disabled=await uiFor(N,[""]);checked(disabled.options.length===0,"unsupported-effort-available");assert.deepEqual(await readFile(A.path),fileA);await jsonl(C,N);await observeActiveLease("C");await rememberTab("C",N)
 await mark("final");await checkProfile();await assertDelivered(false,"lifecycle-final-before-shutdown");await sameFinal(F,"empty");await sameFinal(S,"empty");await sameFinal(N,"empty");await leaseStep("preexit-journal-paths",()=>proveJournalReadPaths("preexit"));await jsonl(A,before,true);await jsonl(B,S,true);await jsonl(C,N,true);await waitReserved(F)
 const preExitBytes=new Map();for(const [label,h] of [["A",A],["B",B],["C",C]])preExitBytes.set(label,await leaseStep("preexit-journal-bytes",()=>readFile(h.path),label))
 assert.deepEqual(preExitBytes.get("A"),fileA);result.journalExitDigests=[...preExitBytes].map(([label,bytes])=>({label,preBytes:bytes.length,preSha256:createHash("sha256").update(bytes).digest("hex"),afterBytes:null,afterSha256:null,exactPrefix:false,appendedExit:false}))
 checked(result.actions.length===2&&result.actions[0].label==="resume-auto-fixed"&&result.actions[1].label==="handoff-effect","lifecycle-effort-writes")
 checked(result.intentionalInput.length===1&&result.intentionalInput[0].kind==="handoff-A-B"&&result.intentionalInput[0].pid===R.pid&&result.intentionalInput[0].delta===1,"lifecycle-handoff-input")
 await mark("shutdown");B.expected.push({kind:"exit"});C.expected.push({kind:"exit"})
 const states=[F,S,N],pids=states.map(x=>x.pid);assert.equal(new Set(pids).size,3)
 assert.deepEqual(await attestRuntime(F),freshLineage);assert.deepEqual(await attestRuntime(S),resumeLineage);assert.deepEqual(await attestRuntime(N),plainLineage)
 const done=await shutdownAll(states,[freshLineage,resumeLineage,plainLineage]);const Fend=done.latest.get(F.pid),Bend=done.latest.get(S.pid),Cend=done.latest.get(N.pid)
 // Record final journal/profile/observer gates before the independent readonly
 // lease probe so any probe transport failure cannot hide this evidence.
 await leaseStep("final-journal-paths",()=>proveJournalReadPaths("final"));await leaseStep("final-reserved-path",()=>waitReserved(Fend));checked(Fend.otherDigest===F.otherDigest&&Fend.headerDigest===F.headerDigest,"fresh-shutdown-metadata");assert.deepEqual(await leaseStep("final-archive-bytes",()=>readFile(A.path),"A"),fileA)
 const endA=await leaseStep("final-journal",()=>jsonl(A,before,true),"A"),endB=await leaseStep("final-journal",()=>jsonl(B,Bend,true),"B"),endC=await leaseStep("final-journal",()=>jsonl(C,Cend,true),"C")
 checked(endA.exit===0&&endB.exit===1&&endC.exit===1&&endB.activation[0]===actual.activation[0],"final-exit-and-activation")
 const finalJournalBytes=new Map();for(const [label,h] of [["A",A],["B",B],["C",C]])finalJournalBytes.set(label,await leaseStep("final-journal-bytes",()=>readFile(h.path),label))
 result.finalJournalDigests=[...finalJournalBytes].map(([label,bytes])=>({label,bytes:bytes.length,before:createHash("sha256").update(bytes).digest("hex"),after:null}))
 for(const [label,bytes] of finalJournalBytes){const prior=preExitBytes.get(label),row=result.journalExitDigests.find(x=>x.label===label);Object.assign(row,await leaseStep("journal-exit-byte-proof",()=>journalExitByteProof(label,prior,bytes),label))}
 const handoffEvents=done.delivered.filter(e=>e.kind==="handoff-request"||e.kind==="handoff-complete");assert.equal(handoffEvents.length,2);checked(handoffEvents[0].kind==="handoff-request"&&handoffEvents[0].pid===R.pid&&handoffEvents[0].id===A.id&&handoffEvents[1].kind==="handoff-complete"&&handoffEvents[1].pid===R.pid&&handoffEvents[1].id===B.id,"handoff-event-ledger")
 await leaseStep("final-ordinary-profile",()=>assertOrdinaryProtectedPathsAbsent());if(windows)result.windowsOrdinaryProtectedPathsAbsent=true
 await leaseStep("final-profile",()=>checkProfile());result.settingsFinal=settingsHash(await leaseStep("final-settings",()=>readSettings()));assert.equal(result.settingsFinal,result.settingsHandoff)
 result.runtimePids=pids;result.runtimeProvenance={executableAncestry:true,stablePids:true,windowsJobMembership:windows?true:null};result.handoff={samePid:S.pid===R.pid,oldFile:A.id,newFile:B.id,activation:actual.activation.length,activationId:actual.activation[0],complete:S.handoff==="complete",exactTitlePair:true}
 result.finalStates=[finalState("fresh-reserved",Fend),finalState("A-before-explicit-switch",before),finalState("B-normal-exit",Bend),finalState("C-normal-exit",Cend)]
 result.finalJournalTails={A:endA.tail,B:endB.tail,C:endC.tail};result.observerShutdowns=done.delivered.filter(e=>e.kind==="shutdown").length
 result.providerConnections=providerConnections;result.providerRequests=providerRequests;result.submitted=done.delivered.filter(e=>e.kind==="submitted").length;result.beforeTurns=done.delivered.filter(e=>e.kind==="before-agent").length;result.turns=done.delivered.filter(e=>e.kind==="agent").length;result.tools=done.delivered.filter(e=>e.kind==="tool").length;result.providerResponses=done.delivered.filter(e=>e.kind==="provider").length
 result.deliveredInputFinal=[...inputCounts(done.delivered)].map(([pid,count])=>({pid,count}));result.deliveredUserInputFinal=[...userInputCounts(done.delivered)].map(([pid,count])=>({pid,count}));result.inputObservation="official-decoded-key-paste-hook";result.preservedConfig=true;result.ordinaryHomeAbsent=true;result.completeLogs=true
 result.sessionTreeFinal=await leaseStep("final-session-tree",()=>checkSessionTree(Fend.path))
 // The same exact durable journal bytes, config, title settings, reserved path,
 // zero processes and zero provider state must remain after readonly lock work.
 await leaseStep("postprobe-journal-paths",()=>proveJournalReadPaths("postprobe"));assert.deepEqual(await leaseStep("postprobe-archive-bytes",()=>readFile(A.path),"A"),fileA)
 assert.deepEqual(await leaseStep("postprobe-journal",()=>jsonl(A,before,true),"A"),endA)
 assert.deepEqual(await leaseStep("postprobe-journal",()=>jsonl(B,Bend,true),"B"),endB)
 assert.deepEqual(await leaseStep("postprobe-journal",()=>jsonl(C,Cend,true),"C"),endC)
 for(const [label,h] of [["A",A],["B",B],["C",C]]){const data=await leaseStep("postprobe-journal-bytes",()=>readFile(h.path),label);assert.deepEqual(data,finalJournalBytes.get(label));result.finalJournalDigests.find(x=>x.label===label).after=createHash("sha256").update(data).digest("hex")}
 await leaseStep("postprobe-fresh-absent",()=>waitReserved(Fend));await leaseStep("postprobe-profile",()=>checkProfile())
 checked(settingsHash(await leaseStep("postprobe-settings",()=>readSettings()))===result.settingsFinal,"session-lease-postprobe-settings")
 await leaseStep("postprobe-ordinary-profile",()=>assertOrdinaryProtectedPathsAbsent())
 checked((await leaseStep("postprobe-exact-process-zero",()=>ownedOfficialRows())).length===0,"owned-cli-cleanup");await leaseStep("postprobe-roots-gone",()=>checkStopped(result.officialCleanup.knownCliPids))
 await new Promise(resolve=>server.close(resolve));checked(providerConnections===0&&providerRequests===0,"provider-call")
 result.postProbePreserved=true;result.status="passed";await mark("complete")
}catch(e){result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(e?.message)?e.message:e?.name==="AssertionError"?"assertion":"native-operation";result.failureClass=leaseErrorClass(e);result.providerConnections=providerConnections;result.providerRequests=providerRequests;process.exitCode=1;console.error("Native live effort stopped:",phase,result.code);await checkpoint()}
finally{try{await host?.stop()}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}if(windows&&ordinaryProtectedPaths.length){try{await assertOrdinaryProtectedPathsAbsent();result.windowsOrdinaryProtectedPathsAbsent=true}catch{result.status="failed";result.windowsOrdinaryProtectedPathsAbsent=false;if(!result.failure){result.failure="ordinary-profile";result.code="ordinary-profile"}process.exitCode=1}await checkpoint()}if(server.listening){server.closeAllConnections();server.close()}}
