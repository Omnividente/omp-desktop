import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile} from "node:fs/promises"
import {basename,join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./history-perf-host.mjs"
import {mark as receiverMark,projectPlan,makeFixture,surface,exactRows,foreground,oldId,oldText,model} from "./history-perf-fixture.mjs"
import {observe,cleanTransport,trustedTyping} from "./history-perf-observe.mjs"
const H="c808078fe01b7d18ae79ca5b9733c0620acf5651",T="be9809fdd39b307ec7a6cbca216de3e945bfce9e",BR="refs/heads/dot/proof-home-history-perf-native-r2-once",e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},sha=b=>createHash("sha256").update(b).digest("hex")
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&(windows?e.RUNNER_OS==="Windows":process.platform==="linux"&&e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"native-")),p=n=>join(root,n)
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"synthetic-offline-metadata-compat-19.8.14",pty:false,officialCliExecuted:false,stages:[],snapshots:[]}
const keyPath=s=>windows?s.replaceAll("\\","/").replace(/^\/\/\?\//,"").toLowerCase():s
const hashFile=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
let phase="identity",host,receiver,exe,settings,appEnv,ordinaryHome,ordinaryProtectedPaths=[]
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const f=join(out,"history-perf-native.json"),tmp=f+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,f)}
async function mark(s){phase=s;result.stages.push(s);await checkpoint()}
const absent=async q=>{try{await lstat(q)}catch(x){if(x.code==="ENOENT")return;throw x}throw Error("unexpected-file")}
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
 for(const n of ["workspace","sessions","agent","home","tmp","config","data","cache","codex"])await mkdir(p(n),{mode:0o700})
 const keys=windows?"SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH":"DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME"
 appEnv={...Object.fromEntries(keys.split(" ").filter(k=>e[k]).map(k=>[k,e[k]])),PATH:windows?e.SystemRoot+"\\System32;"+e.SystemRoot:"/usr/bin:/bin",HOME:p("home"),TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),PI_CODING_AGENT_DIR:p("agent"),CODEX_HOME:p("codex"),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,NATIVE_FIXTURE_PARENT:temp,OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost"}
 let config=p("config")
 if(windows){
  const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"))
  checked(Object.keys(f).sort().join("|")==="Home|Local|Roaming"&&["Home","Local","Roaming"].every(k=>typeof f[k]==="string"&&isAbsolute(f[k]))&&f.Home===e.USERPROFILE&&f.Local===e.LOCALAPPDATA&&f.Roaming===e.APPDATA,"known-folders")
  config=await windowsFixtureConfig(f)
 }else{ordinaryHome=e.HOME;checked(!!ordinaryHome,"host-home");ordinaryProtectedPaths=[join(ordinaryHome,".omp"),join(ordinaryHome,".codex"),join(e.XDG_CONFIG_HOME||join(ordinaryHome,".config"),"com.ompdesk.desktop"),join(e.XDG_DATA_HOME||join(ordinaryHome,".local","share"),"com.ompdesk.desktop")];Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp"),GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LANG:"C.UTF-8",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})}
 await checkOrdinary()
 const app=join(config,"com.ompdesk.desktop");await absent(app);await mkdir(app,{mode:0o700});if(windows)await ownDir(app);settings=join(app,"settings.json")
 const {projects,hidden}=projectPlan(root),workspace=projects[0].path,paths=projects.map(p=>p.path),sessions=await realpath(p("sessions"))
 const settingsBaseline={ompExecutable:receiver,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:paths,favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[hidden],sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:14,providerEnvKeys:[]}
 await write(settings,JSON.stringify(settingsBaseline,null,2))
 await write(p("agent/config.yml"),receiverMark);await write(p("fixture-version"),"19.8.14");await write(p("receipt.log"),"")
 }
async function partition(s){phase=s;await checkpoint()}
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
async function ownedReceiverPids(){
 if(windows){const value=Buffer.from(receiver).toString("base64"),v=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); @(Get-CimInstance Win32_Process -Filter \"Name = 'receiver.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $p })| ForEach-Object {[string]$_.ProcessId}");checked(!v||/^\d+(?:\s+\d+)*$/.test(v),"receiver-pids");return v?v.split(/\s+/).map(Number).sort((a,b)=>a-b):[]}
 const found=[];for(const name of await readdir("/proc"))if(/^\d+$/.test(name)){try{if(await realpath("/proc/"+name+"/exe")===receiver)found.push(Number(name))}catch(x){if(!["ENOENT","EACCES","EPERM"].includes(x.code))throw x}}return found.sort((a,b)=>a-b)
}
const metaKinds=["version","config-path","list","text","model-refresh","model-list","usage","update","agents-unpack"],required=["version","config-path","list","text","model-refresh","usage","agents-unpack"]
async function metadata(partial=false){
 const raw=await readFile(p("receipt.log"),"utf8");if(partial&&(!raw||!raw.endsWith("\n")))return false
 checked(raw.length<=4096&&raw.endsWith("\n"),"metadata-format");const calls=raw.slice(0,-1).split("\n");checked(calls.every(k=>metaKinds.includes(k)),"receiver-denied")
 return Object.fromEntries([...new Set(calls)].sort().map(k=>[k,calls.filter(x=>x===k).length]))
}
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",focus=s=>"document.hasFocus() && document.activeElement==="+q(s)
const D=".other-project-history",Q=D+" input",R=D+" .recent-resume",S=D+" [role=status]",C=D+' button[aria-label="Clear"]',SUM=D+" summary"
const more="Showing the first eight matches. Refine the query or paste an exact history file path.",none="No matches in the discovered history of other projects."
let fixture,initialMetadata
const E=s=>host.evaluate(s),state=(w='')=>E("("+surface+")("+JSON.stringify(w)+")"),ipc=()=>E("window.__histProof.read()")
const paint=async()=>{await E('(()=>{window.__historyFrames=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__historyFrames=2));return true})()');await until("native-paint",()=>E("window.__historyFrames===2"))}
const show=async sel=>{checked(await E('(()=>{const a=document.querySelectorAll('+JSON.stringify(sel)+');if(a.length!==1)return false;a[0].scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()'),'owned-control');await paint()}
async function click(sel){
 await show(sel);checked(await E('(()=>{const e='+q(sel)+',r=e.getBoundingClientRect();return e.isConnected&&!e.disabled&&r.width>0&&r.height>0&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()'),'owned-control');await host.click(sel)
}
const current=v=>v.shell&&v.terminalPanes===0&&v.activeProject.includes(fixture.projects[0].path)&&JSON.stringify(v.projectPaths.slice().sort())===JSON.stringify(fixture.projects.map(r=>r.path).sort())
const wait=(tag,pred,w='')=>until(tag,async()=>{const v=await state(w);return pred(v)&&v},20000)
async function clean(reads=0,canaries=1){
 await paint();const v=await until("progress-denial-settle",async()=>{const observed=await ipc();return observed.progressDenied?.pending===0&&observed},2000);checked(cleanTransport(v,reads,canaries),"ipc")
 checked(current(await state()),"ownership")
 const m=await metadata();for(const k of metaKinds)if(k!=="version"&&k!=="update")assert.equal(m[k]??0,initialMetadata[k]??0)
 await fixture.verifySettings();return v
}
async function canary(n,reads=0){checked(await E("window.__histProof.canary()"),"transport");await until("transport",async()=>cleanTransport(await ipc(),reads,n),10000)}
const digestRow=r=>({path:sha(r.filePath),id:r.id,title:r.title,model:r.model,cwd:sha(r.projectPath)})
async function readRows(stage,query,rows,status){
 const v=await wait("exact-rows",x=>current(x)&&x.open&&x.query===query&&x.queryLabel==="Title, ID, model or path"&&exactRows(x,rows,true)&&x.status===status&&!x.panel)
 result.snapshots.push({stage,queryClass:query===fixture.target.filePath?"literal-nfc":query===fixture.neighbor.filePath?"literal-nfd":query===fixture.target.filePath.replace("résumé","RÉSUMÉ")?"literal-case":query,rows:rows.map(digestRow),status:v.status,focused:v.queryFocused})
 return v
}
async function typeText(text){
 if((await state()).query)await click(C);else await click(Q)
 await wait("query-focus",v=>v.query===""&&v.queryFocused)
 await host.text(text);await wait("query-value",v=>v.query===text&&v.queryFocused)
}
async function capture(name){
 await paint();const b=await host.screenshot();checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","png");await write(join(out,name+".png"),b);result.screenshot={file:name+".png",bytes:b.length,digest:sha(b)}
}
try{
 await checkpoint()
 checked(e.SOURCE_SHA===H&&git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&git("product","diff","--name-only")==="src-tauri/build.rs\nsrc-tauri/capabilities/default.json","revision")
 receiver=await realpath(join(temp,windows?"receiver.exe":"receiver"));exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"))
 result.desktop=await hashFile(exe);result.receiver=await hashFile(receiver)
 result.buildRestriction={build:await hashFile(join("product","src-tauri","build.rs")),capability:await hashFile(join("product","src-tauri","capabilities","default.json"))}
 await mark("fixture");await seed();fixture=await makeFixture(root,settings);result.fixture={journals:fixture.rows.length,distractors:fixture.distractor.length,digest:fixture.beforeDigest,target:digestRow(fixture.target),neighbor:digestRow(fixture.neighbor),last:digestRow(fixture.last)};checked(await fixture.verify()===fixture.beforeDigest,"fixture-prelaunch")
 await mark("startup");const expectedBrowser=windows?await realpath(e.NATIVE_593_WV2):undefined;if(windows)checked(keyPath(expectedBrowser)===keyPath(e.NATIVE_593_WV2),"webview-browser-path");host=await launch(root,appEnv,exe,expectedBrowser);checked(host.engine===(windows?"WebView2":"WebKitGTK"),"engine")
 result.engine=host.engine;result.engineVersion=host.version;result.desktopPid=host.pid
 await foreground(host,exe);await host.resize(1400,880)
 const boot=await wait("home",v=>current(v)&&v.details&&!v.open&&!v.panel)
 const expectedCounts=fixture.projects.map(p=>({path:p.path,count:fixture.rows.filter(r=>r.projectPath===p.path).length}))
 checked(expectedCounts.every(p=>boot.projectCounts.some(v=>v.path===p.path&&v.label===basename(p.path)+", "+p.count+" sess.")),"catalogue-counts");result.catalogueCounts=expectedCounts.map(p=>p.count)
 initialMetadata=await until("metadata-ready",async()=>{const a=await metadata(true);if(!a||!required.every(k=>(a[k]??0)>=1))return false;return await E('!Array.from(document.querySelectorAll(".app-notices .app-notice-text strong")).some(n=>["Loading OMP configuration…","Could not load OMP configuration"].includes(n.textContent.trim()))')&&a},25000)
 result.metadataInitial=initialMetadata;checked(await fixture.verify()===fixture.beforeDigest,"startup-fixture")
 const fixtureTitles=[fixture.target,fixture.neighbor,...fixture.newer,...fixture.distractor].map(r=>r.title)
 checked(await E("("+observe+")("+JSON.stringify(fixtureTitles)+","+JSON.stringify(fixture.target)+","+JSON.stringify(fixture.projects[0].path)+",'0.11.13')"),"observer")
 await canary(1);await clean()
 await mark("physical-fuzzy");await click(SUM);await wait("expanded",v=>current(v)&&v.open&&exactRows(v,fixture.newer.slice(0,8),false))
 await click(Q);await wait("query-focus",v=>v.queryFocused&&v.query==="")
 const query="repeated review";checked(await E("window.__histProof.armKeys("+JSON.stringify(query)+")"),"typing-arm")
 for(let i=0;i<query.length;i++){await host.asciiKey(query[i]);await until("key-prefix",()=>E(q(Q)+".value==="+JSON.stringify(query.slice(0,i+1))+" && "+focus(Q)))}
 result.typing=await E("window.__histProof.endKeys()");checked(trustedTyping(result.typing,query),"typing-trust")
 await readRows("physical-fuzzy",query,fixture.newer.slice(0,8),more);const pre=await clean();checked(pre.fold>0&&pre.lower>0,"fold-counter-live")
 await mark("close-reopen");await click(SUM);await wait("collapsed",v=>current(v)&&!v.open&&v.query===query&&!v.panel)
 const closed=await clean();await click(SUM);await readRows("reopen",query,fixture.newer.slice(0,8),more)
 const reopened=await clean();assert.deepEqual([closed.fold,closed.lower,reopened.fold,reopened.lower],[pre.fold,pre.lower,pre.fold,pre.lower])
 result.foldCounts={before:[pre.fold,pre.lower],closed:[closed.fold,closed.lower],reopened:[reopened.fold,reopened.lower]}
 // Existing summary remains keyboard reachable; physical click restores input,
 // then real forward Tab reaches clear and first result as before the change.
 await click(Q);await wait("reopen-input-focus",v=>v.queryFocused&&v.query===query);await host.key("Tab");await wait("reopen-clear-focus",v=>v.clearFocused);await host.key("Tab");await wait("reopen-result-focus",v=>v.firstFocused&&v.focusVisible)
 result.reopenFocus={input:true,clear:true,first:true};await clean()
 await mark("identity");await typeText(oldId);await readRows("exact-id",oldId,[fixture.target,...fixture.newer.slice(0,7)],more);await clean()
 await typeText("shared-id");await readRows("collision","shared-id",fixture.shared,"");await host.key("Enter");await clean();checked(!(await state()).panel,"collision-automatic-read")
 // Probe far older distractor by exact ID to confirm the large catalog reaches
 // native frontend without truncating to recent rows.
 await typeText(fixture.last.id);await readRows("old-distractor",fixture.last.id,[fixture.last],"");await clean()
 await typeText(fixture.neighbor.filePath);await readRows("literal-nfd",fixture.neighbor.filePath,[fixture.neighbor],"");await clean()
 await typeText(fixture.target.filePath.replace("résumé","RÉSUMÉ"));await readRows("literal-case",fixture.target.filePath.replace("résumé","RÉSUMÉ"),[],none);await clean()
 await typeText(fixture.target.filePath);await readRows("literal-nfc",fixture.target.filePath,[fixture.target],"");await clean()
 await mark("explicit-read");await click(Q);await host.key("Tab");await wait("clear-focus",v=>v.clearFocused);await host.key("Tab");await wait("result-focus",v=>v.firstFocused&&v.focusVisible);await show(R);await wait("result-visible",v=>v.firstFocused&&v.firstVisible&&v.focusVisible)
 result.beforeRead=await clean();checked(await fixture.verify()===fixture.beforeDigest,"before-read-files")
 checked(await E("window.__histProof.armRead()"),"arm-read");await host.key("Enter");await wait("native-transcript",v=>current(v)&&v.panel&&v.witnessVisible,oldText);await clean(1)
 await capture("explicit-history-read");await host.key("Escape");await wait("transcript-close-focus",v=>current(v)&&!v.panel&&v.query===fixture.target.filePath&&v.firstFocused&&v.firstVisible&&exactRows(v,[fixture.target],true))
 await canary(2,1);result.afterRead=await clean(1,2)
 await mark("normal-exit");const nodes=await ownedTree(host.pid),transport=await host.closeNormally(async()=>{await until("owned-actors-zero-before-transport",async()=>await sameActorsRemain(nodes)===0,20000);return true});host=null
 result.closed={normal:true,actors:nodes.length,engineActors:nodes.filter(n=>n.engine).length,remaining:0,...transport};checked(transport.preTransportActorZero===true,"normal-exit")
 await until("receiver-exit",async()=>(await ownedReceiverPids()).length===0,10000)
 await mark("final");result.fixtureFinal=await fixture.verify();checked(result.fixtureFinal===fixture.beforeDigest,"fixture-final")
 result.metadataFinal=await metadata();for(const k of metaKinds)if(k!=="version"&&k!=="update")assert.equal(result.metadataFinal[k]??0,initialMetadata[k]??0)
 await checkOrdinary();result.ordinaryProtectedPathsAbsent=true;result.status="passed";await mark("complete")
}catch(error){result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(error?.message)?error.message:error?.name==="AssertionError"?"assertion":"native-operation";console.error("Native history stopped:",phase,result.code);process.exitCode=1;try{if(host)result.failureTransport=await ipc()}catch{}await checkpoint()}
finally{try{if(host){await host.stop();host=null};if(ordinaryProtectedPaths.length){await checkOrdinary();result.ordinaryProtectedPathsAbsent=true}}catch{result.status="failed";result.cleanup="failed";process.exitCode=1}await checkpoint()}
