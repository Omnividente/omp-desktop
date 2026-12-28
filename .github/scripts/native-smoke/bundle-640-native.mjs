// Hosted-only proof of the unchanged production bundle built with corrected
// dev dependencies. No CLI/PTY, product overlay, external link or store writes
// from the driver. All UI actions use the retained actual native host adapters.
import assert from "node:assert/strict"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {createHash} from "node:crypto"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile} from "node:fs/promises"
import {isAbsolute,join,relative,sep} from "node:path"
import {launch,ps,until,windows} from "./bundle-640-host.mjs"
import {sha,TITLE,ID,CREATED,NOTE,STORAGE_KEY,HEADING,CODE,HTML,LINKS,expectedJournal,expectedRecord,clipboardReceipt,readIndexAssets,validateAssets} from "./bundle-640-fixture.mjs"
const H="dc20b35531f35fb090be19383355e4b1f5009fe8",T="c722ef2b64621336c178c090719b7961bed23464",BR="refs/heads/dot/proof-bundle-640-once",e=process.env
const PACKAGE_SHA="7650e16e4984754c414fa3f48503afe7124b0e92e4886d5214cbf0f3747addb7",LOCK_SHA="d851efcb91388f997b3864f6a8395ff1c29110e51ea002328f7d4796b2b98738"
const checked=(b,c)=>{if(!b)throw Error(c)}
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&/^[a-f0-9]{40}$/.test(H)&&/^[a-f0-9]{40}$/.test(T)&&(windows?e.RUNNER_OS==="Windows":e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"bundle-640-native-")),p=n=>join(root,n)
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"configured-missing",stages:[],screenshots:[]}
let phase="identity",host,exe,settings,appEnv,ordinaryHome,ordinaryProtectedPaths=[],workspace,sessions,session,marker,baseline={},settingsBaseline,missing
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const f=join(out,"bundle-640-native.json"),tmp=f+".new";await write(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,f)}
async function mark(s){phase=s;result.stages.push(s);await checkpoint()}
async function partition(s){phase=s;await checkpoint()}
const absent=async q=>{try{await lstat(q)}catch(x){if(x.code==="ENOENT")return;throw x}throw Error("unexpected-file")}
const keyPath=s=>windows?s.replaceAll("\\","/").replace(/^\/\/\?\//,"").toLowerCase():s
const hashFile=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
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
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),probe=p("bundle-640-known-folder-probe.exe"),source=await realpath(".github/scripts/native-smoke/bundle-640-known-folder-probe.cs")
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
 workspace=await realpath(p("workspace"));sessions=await realpath(p("sessions"));session=join(sessions,"bundle-640.jsonl");marker=join(workspace,"fixture-marker.txt")
 missing=p(windows?"missing-omp.exe":"missing-omp");await absent(missing)
 await write(session,expectedJournal(workspace));await write(marker,"Synthetic workspace marker.\n")
 baseline={journal:await hashFile(session),workspace:await hashFile(marker)}
 const keys=windows?"SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH":"DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME"
 appEnv={...Object.fromEntries(keys.split(" ").filter(k=>e[k]).map(k=>[k,e[k]])),PATH:windows?e.SystemRoot+"\\System32;"+e.SystemRoot:"/usr/bin:/bin",HOME:p("home"),TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),PI_CODING_AGENT_DIR:p("agent"),CODEX_HOME:p("codex"),OMP_EXECUTABLE:missing,OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost"}
 let config=p("config")
 if(windows){
  const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"))
  checked(Object.keys(f).sort().join("|")==="Home|Local|Roaming"&&["Home","Local","Roaming"].every(k=>typeof f[k]==="string"&&isAbsolute(f[k]))&&f.Home===e.USERPROFILE&&f.Local===e.LOCALAPPDATA&&f.Roaming===e.APPDATA,"known-folders")
  config=await windowsFixtureConfig(f)
 }else{
  ordinaryHome=e.HOME;checked(!!ordinaryHome,"host-home");ordinaryProtectedPaths=[join(ordinaryHome,".omp"),join(ordinaryHome,".codex"),join(e.XDG_CONFIG_HOME||join(ordinaryHome,".config"),"com.ompdesk.desktop"),join(e.XDG_DATA_HOME||join(ordinaryHome,".local","share"),"com.ompdesk.desktop")]
  Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp"),GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LANG:"C.UTF-8",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})
 }
 await checkOrdinary()
 const app=join(config,"com.ompdesk.desktop");await absent(app);await mkdir(app,{mode:0o700});if(windows)await ownDir(app);settings=join(app,"settings.json")
 const v={ompExecutable:missing,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontSize:16,terminalFontSize:14,providerEnvKeys:[]}
 await write(settings,JSON.stringify(v,null,2))
 result.fixture={journal:baseline.journal,workspace:baseline.workspace,path:sha(session),cwd:sha(workspace),id:ID,createdAt:CREATED}
}
async function fixtureUnchanged(){
 await checkOrdinary();await absent(missing);assert.deepEqual(await readdir(sessions),["bundle-640.jsonl"]);assert.deepEqual(await readdir(workspace),["fixture-marker.txt"])
 for(const [k,path] of [["journal",session],["workspace",marker]]){const s=await lstat(path);checked(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1,"fixture-file");assert.equal(await hashFile(path),baseline[k])}
}
async function settingsDigest(){
 const b=await readFile(settings),v=JSON.parse(b.toString("utf8"))
 assert.equal(v.ompExecutable,missing);assert.equal(v.sessionRoot,sessions);assert.equal(v.lastWorkspace,workspace);assert.equal(v.language,"en")
 assert.deepEqual(v.providerEnvKeys,[]);assert.deepEqual(v.proxyProviders,[])
 return sha(b)
}
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",visible=s=>q(s)+"?.getClientRects().length>0",one=s=>count(s)+"===1 && "+visible(s)
const E=s=>host.evaluate(s),wait=(n,x)=>until(n,()=>E(x)),focused=s=>"document.hasFocus() && document.activeElement==="+q(s)
const panel=".transcript-panel",header=".transcript-header",md=panel+" .transcript-entry .markdown-content",copy=md+" .markdown-code-block .markdown-copy-button",trigger=panel+" .next-step-trigger",editor=panel+" .next-step-form textarea",save=panel+" .next-step-form .primary",preview=panel+" .next-step-preview",close=header+' button[title="Close"]',disclosure=".session-next-steps > summary",row=".next-steps-list .next-step-row",readback=row+" .next-step-actions > button:first-child",initialRead=".workspace-continuation button[aria-label]"
async function click(s){await wait("action-ready",one(s)+" && !"+q(s)+".disabled");await host.click(s)}
const raw=()=>E("localStorage.getItem("+JSON.stringify(STORAGE_KEY)+")")
async function noTerminal(){checked(await E(count(".terminal-tab")+"===0"),"unexpected-terminal");await fixtureUnchanged()}
async function exactReader(){
 await wait("exact-reader",one(panel)+" && "+q(header+" h2")+".textContent==="+JSON.stringify(TITLE)+" && "+q(header+" small")+".textContent==="+JSON.stringify(session)+" && "+one(md)+" && "+one(trigger))
 await noTerminal()
}
const command=(file,args,opts={})=>execFileSync(file,args,{timeout:10000,maxBuffer:65536,encoding:"utf8",stdio:["ignore","pipe","ignore"],...opts})
function readClipboard(){
 try{return windows?command("pwsh.exe",["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Write([string](Get-Clipboard -Raw))"]):command("/usr/bin/xclip",["-selection","clipboard","-out","-target","UTF8_STRING"])}catch{throw Error("clipboard-read")}
}
function sentinel(){
 const value="omp-bundle-640-native-sentinel"
 if(windows)ps("Set-Clipboard -Value '"+value+"' -ErrorAction Stop");else command("/usr/bin/xclip",["-selection","clipboard","-in","-target","UTF8_STRING"],{input:value,stdio:["pipe","ignore","ignore"]})
 assert.equal(readClipboard(),value);return value
}
async function snap(stage){
 await wait("owned-frame",'document.querySelector(".app-shell")!==null && location.hostname==='+(windows?'"tauri.localhost"':'"localhost"'))
 const b=await host.screenshot();checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot")
 await write(join(out,stage+".png"),b);result.screenshots.push(stage+".png")
}
async function bundleIdentity(){
 const index=await readFile("product/dist/index.html","utf8"),entries=readIndexAssets(index),assets=[]
 for(const x of entries){
  const path=join("product","dist",x.path.slice(1)),s=await lstat(path);checked(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&s.size<=8*1024*1024,"asset-file")
  assets.push({...x,bytes:s.size,digest:await hashFile(path)})
 }
 const loaded=await E(`[...document.querySelectorAll('script[type="module"][src],link[rel="modulepreload"],link[rel="stylesheet"]')].map(e=>({kind:e.tagName==='SCRIPT'?'module':e.rel,path:e.getAttribute(e.tagName==='SCRIPT'?'src':'href')}))`)
 assert.deepEqual(validateAssets(loaded),entries)
 return {index:sha(index),assets,browserEntries:entries}
}
async function installObserve(){
 const selectors={initialRead,copy,trigger,save,close,disclosure,readback}
 await E(`(()=>{const selectors=${JSON.stringify(selectors)},seen={};for(const k of Object.keys(selectors))seen[k]=[];seen.input=[];window.__bundle640Proof=seen;document.addEventListener('click',ev=>{for(const [k,s] of Object.entries(selectors))if(ev.target.closest(s))seen[k].push(ev.isTrusted)},true);document.addEventListener('input',ev=>{if(ev.target.matches(${JSON.stringify(editor)}))seen.input.push(ev.isTrusted)},true);return true})()`)
}
const observed=()=>E("JSON.parse(JSON.stringify(window.__bundle640Proof))")
async function markdownProbe(){
 const projection=await wait("native-markdown",`(()=>{const x=${q(md)};if(!x||x.querySelector('h2')?.textContent!==${JSON.stringify(HEADING)}||x.querySelector('strong')?.textContent!=='Compiled reader')return false;
 const codes=[...x.querySelectorAll('.markdown-code-block pre code')],links=[...x.querySelectorAll('a')].map(e=>[e.textContent,e.getAttribute('href'),e.classList.contains('markdown-image-caption')]);
 const inert=x.querySelector('.markdown-literal-html')?.textContent===${JSON.stringify(HTML)}&&!x.querySelector('img,script,iframe,object,embed,[onerror],[onload],a[href^="javascript:"],a[href^="data:"]')&&typeof window.ompMarkedHostileProbe==='undefined'&&x.textContent.includes('[unsafe](javascript:alert(1))')&&x.textContent.includes('[data](data:text/html;base64,QQ==)')&&!performance.getEntriesByType('resource').some(e=>e.name.includes('example.invalid'));
 return codes.length===1&&codes[0].textContent===${JSON.stringify(CODE)}&&inert&&JSON.stringify(links)===${JSON.stringify(JSON.stringify(LINKS))}&&{heading:true,formattedStrong:true,exactCode:true,balancedHref:true,imageCaptionOnly:true,hostileInert:true,exampleInvalidResourceEntries:0,links:links.length}
 })()`)
 const before=sentinel();assert.equal(readClipboard(),before);await click(copy);await wait("copied",q(copy+" [role=status]")+".textContent==='Copied'")
 const body=clipboardReceipt(readClipboard(),windows);assert.deepEqual((await observed()).copy,[true]);result.markdown={...projection,clipboard:body,trustedCopyClicks:1}
 await snap("markdown");assert.equal(await raw(),null);await noTerminal()
}
async function noteProbe(){
 const expected=expectedRecord(session,workspace,windows)
 await wait("note-add",q(trigger)+".textContent.trim()==='Note a next step'");await click(trigger);await wait("note-editor",one(editor)+" && "+q(editor)+".value==='' && "+q(save)+".disabled")
 await click(editor);await wait("note-focus",focused(editor));await host.text(NOTE)
 await wait("note-input",q(editor)+".value==="+JSON.stringify(NOTE)+" && !"+q(save)+".disabled")
 assert.equal(await raw(),null);await click(save)
 await wait("note-saved",one(preview)+" && "+q(preview)+".textContent==="+JSON.stringify(NOTE)+" && "+q(trigger)+".textContent.trim()==='Edit next step' && "+count(editor)+"===0")
 const afterSave=await raw();assert.equal(afterSave,expected)
 await click(close);await wait("reader-closed",count(panel)+"===0 && "+one(disclosure)+" && "+q(disclosure+" .muted-count")+".textContent==='1'")
 const afterClose=await raw();assert.equal(afterClose,expected);await click(disclosure)
 await wait("exact-home-note",one(row)+" && "+q(row+" strong")+".textContent==="+JSON.stringify(NOTE)+" && "+q(row+" .recent-copy small:first-of-type")+".textContent.includes("+JSON.stringify(TITLE)+") && JSON.stringify([...document.querySelectorAll("+JSON.stringify(row+" .next-step-path bdi")+")].map(x=>x.textContent))==="+JSON.stringify(JSON.stringify([workspace,session]))+" && "+one(readback)+" && !"+q(readback)+".disabled")
 await click(readback);await exactReader();await wait("reopened-note",one(preview)+" && "+q(preview)+".textContent==="+JSON.stringify(NOTE)+" && "+q(trigger)+".textContent.trim()==='Edit next step'")
 const afterReadBack=await raw();assert.equal(afterReadBack,expected);await noTerminal()
 const proof=await observed();const {input,...clicks}=proof;assert.deepEqual(clicks,{initialRead:[true],copy:[true],trigger:[true],save:[true],close:[true],disclosure:[true],readback:[true]});checked(input.length>0&&input.length<=256&&input.every(x=>x===true),"note-trusted-input")
 result.note={generation:1,count:1,identityAndTextExact:true,expectedRawDigest:sha(expected),savedRawDigest:sha(afterSave),closedRawDigest:sha(afterClose),readBackRawDigest:sha(afterReadBack),rawBytes:Buffer.byteLength(afterSave),noteDigest:sha(NOTE),expectedHomePaths:true,clicks,inputEvents:input.length}
 await snap("note")
}
try{
 await checkpoint()
 checked(e.SOURCE_SHA===H&&git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
 assert.equal(await hashFile("product/package.json"),PACKAGE_SHA);assert.equal(await hashFile("product/package-lock.json"),LOCK_SHA)
 exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"));result.desktop=await hashFile(exe);result.packageSha=PACKAGE_SHA;result.lockSha=LOCK_SHA
 await mark("fixture");await seed();await fixtureUnchanged()
 await mark("startup");host=await launch(root,appEnv,exe);result.engine=host.engine;result.engineVersion=host.version;result.desktopPid=host.pid;await host.resize(1400,880)
 await wait("startup-ui",one(".app-shell")+" && "+one(initialRead)+" && "+q(".runtime-pill.is-error")+"!==null && document.documentElement.lang.startsWith('en') && document.documentElement.dataset.desktopTheme==='dark' && getComputedStyle(document.documentElement).fontSize==='16px' && "+count(".terminal-tab")+"===0 && "+q(".workspace-continuation p")+".textContent==="+JSON.stringify(TITLE)+" && "+q(".workspace-resume")+".disabled")
 result.bundle=await bundleIdentity();settingsBaseline=await settingsDigest();result.settingsBaseline=settingsBaseline;await noTerminal();assert.equal(await raw(),null);await installObserve()
 await mark("reader");await click(initialRead);await exactReader();await mark("markdown");await markdownProbe()
 await mark("note");await noteProbe()
 await mark("final");await fixtureUnchanged();result.settingsFinal=await settingsDigest();assert.equal(result.settingsFinal,settingsBaseline)
 result.journalFinal=await hashFile(session);result.workspaceFinal=await hashFile(marker);result.terminalTabs=await E(count(".terminal-tab"));assert.equal(result.terminalTabs,0)
 await host.stop();host=null;await fixtureUnchanged();result.ordinaryProtectedPathsAbsent=true;result.status="passed";await mark("complete")
}catch(error){result.status="failed";result.failure=phase;result.code=/^[a-z0-9-]{1,70}$/.test(error?.message)?error.message:error?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native bundle proof stopped:",phase,result.code);await checkpoint()}
finally{try{await host?.stop()}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}if(ordinaryProtectedPaths.length){try{await checkOrdinary();result.ordinaryProtectedPathsAbsent=true}catch{result.ordinaryProtectedPathsAbsent=false;result.status="failed";result.cleanup="ordinary-profile-path";process.exitCode=1}await checkpoint()}}
