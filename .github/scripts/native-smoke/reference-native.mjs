// Hosted-only isolated product proof. Normal UI creates fixture pins and reads
// real saved histories. No injected Tauri event, bridge call or product overlay.
import assert from "node:assert/strict"
import {execFileSync,spawn,spawnSync} from "node:child_process"
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile} from "node:fs/promises"
import {basename,dirname,isAbsolute,join,relative,sep} from "node:path"
import {launch,ps,until,windows,stopWindowsTree} from "./reference-native-host.mjs"
import {installReferenceObserver} from "./reference-native-observer.mjs"
import {ID,TITLE,CREATED,TARGET,PIN_KEY,LEGACY_KEY,NEXT_KEY,names,entryText,pin,pinKey,sha,journal,projectKey,verifyRead,geometryVisible,geometryPart,neutralShelf,captureProfileOwners,postCloseProfileSafety} from "./reference-native-fixture.mjs"
const H="4db73714bde4c36450974f46cac2b237ffd894c8",T="3c8398ad55cd2aee22a41957998bc1febe51d22f",BR="refs/heads/dot/proof-reference-native-once",e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)}
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&/^[a-f0-9]{40}$/.test(H)&&/^[a-f0-9]{40}$/.test(T)&&(windows?e.RUNNER_OS==="Windows"&&typeof e.NATIVE_REFERENCE_WV2==="string":e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")&&e.REFERENCE_LOOPBACK==="1"),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"reference-native-")),p=n=>join(root,n)
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"configured-missing",stages:[],screenshots:[],profileSafetyChecks:[]}
let phase="identity",host,exe,settings,appEnv,ordinaryHome,ordinaryProtectedPaths=[],missing,browser,sessionsRoot,workspaceRoot,records,fixtureBaseline,settingsSeed,expectedRaw
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const f=join(out,"reference-native.json"),tmp=f+".new";await write(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,f)}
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
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),probe=p("reference-native-known-folder-probe.exe"),source=await realpath(".github/scripts/native-smoke/reference-native-known-folder-probe.cs")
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
async function inventory(parent,base=parent,depth=0){
 checked(depth<=5,"fixture-depth");const rows=[]
 for(const n of (await readdir(parent)).sort()){
  const path=join(parent,n),r=relative(base,path),st=await lstat(path,{bigint:true});checked(!st.isSymbolicLink()&&st.ino>0n,"fixture-link")
  const id={path:r,dev:String(st.dev),ino:String(st.ino)}
  if(st.isDirectory()){rows.push({...id,kind:"dir"});rows.push(...await inventory(path,base,depth+1))}
  else{checked(st.isFile()&&st.nlink===1n&&st.size>=0n&&st.size<65536n,"fixture-file");rows.push({...id,kind:"file",size:String(st.size),mtime:String(st.mtimeNs),digest:await hashFile(path)})}
 }
 checked(rows.length<=32,"fixture-inventory-bound");return rows
}
async function seed(){
 for(const n of ["workspace","sessions","agent","home","tmp","config","data","cache","codex"])await mkdir(p(n),{mode:0o700})
 const longParent=async(parent,suffix)=>{
  const path=join(parent,"owned-"+suffix+"-"+suffix[0].repeat(Math.max(28,Math.min(110,184-parent.length-suffix.length-9))))
  await mkdir(path,{mode:0o700});return await realpath(path)
 }
 workspaceRoot=await realpath(p("workspace"));sessionsRoot=await realpath(p("sessions"))
 const ws=await longParent(workspaceRoot,"projects"),ss=await longParent(sessionsRoot,"histories")
 records=[];for(const [i,name] of names.entries()){
  const cwd=join(ws,name);await mkdir(cwd,{mode:0o700});const rec={name,cwd:await realpath(cwd),filePath:join(ss,i===0?"Alpha-history.jsonl":"Beta-history.jsonl")}
  checked(rec.cwd.length>=135&&rec.cwd.length<=245&&rec.filePath.length>=135&&rec.filePath.length<=245,"owned-long-path-budget")
  await write(rec.filePath,journal(rec));await write(join(rec.cwd,"workspace-marker.txt"),"Owned synthetic "+name+" marker.\n");records.push(rec)
 }
 fixtureBaseline={sessions:await inventory(sessionsRoot),workspaces:await inventory(workspaceRoot)}
 expectedRaw=JSON.stringify(records.map(pin))
 result.fixture={sessionInventory:sha(JSON.stringify(fixtureBaseline.sessions)),workspaceInventory:sha(JSON.stringify(fixtureBaseline.workspaces)),pathDigests:records.map(r=>sha(r.filePath)),cwdDigests:records.map(r=>sha(r.cwd)),pinDigest:sha(expectedRaw),pinBytes:Buffer.byteLength(expectedRaw),id:ID,createdAt:CREATED,target:TARGET}
 missing=p(windows?"missing-omp.exe":"missing-omp");await absent(missing)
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
 settingsSeed={ompExecutable:missing,sessionRoot:sessionsRoot,lastWorkspace:records[0].cwd,recentWorkspaces:records.map(r=>r.cwd),favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontSize:20,terminalFontSize:14,providerEnvKeys:[]}
 await write(settings,JSON.stringify(settingsSeed,null,2))
}
async function unchanged(){
 await checkOrdinary();await absent(missing)
 assert.deepEqual(await inventory(sessionsRoot),fixtureBaseline.sessions);assert.deepEqual(await inventory(workspaceRoot),fixtureBaseline.workspaces)
}
const q=s=>"document.querySelector("+JSON.stringify(s)+")",count=s=>"document.querySelectorAll("+JSON.stringify(s)+").length",visible=s=>q(s)+"?.getClientRects().length>0",one=s=>count(s)+"===1 && "+visible(s)
const E=s=>host.evaluate(s),wait=(n,x,ms)=>until(n,()=>E(x),ms),focused=s=>"document.activeElement==="+q(s)
const panel=".transcript-panel",header=".transcript-header",reader=panel+" .transcript-scroll",target=reader+' article[data-virtual-index="'+TARGET+'"]',pinButton=target+" .transcript-reference-pin",close=header+' button[title="Close"]',ordinary=".workspace-continuation button[aria-label]",shelf=".reference-session-shelf",disclosure=shelf+" > button",row=shelf+" .reference-session-list li",chooser=panel+" .transcript-reference-bar select",jump=panel+' .transcript-reference-bar > button.button.secondary:first-of-type',refresh='.topbar button[title="Refresh list"]'
const raw=k=>E("localStorage.getItem("+JSON.stringify(k)+")")
const activeProject=r=>q(".project-item.is-active")+"?.title.split('\\n').includes("+JSON.stringify(r.cwd)+")"
const rail=r=>'.project-item[aria-label^='+JSON.stringify(r.name+",")+']'
async function click(s){await wait("action-ready",one(s)+" && !"+q(s)+".disabled");await host.click(s)}
async function noTerminal(){checked(await E(count(".terminal-tab")+"===0"),"unexpected-terminal");await unchanged()}
async function noPinDrift(expected){assert.equal(await raw(PIN_KEY),expected);assert.equal(await raw(LEGACY_KEY),null);assert.equal(await raw(NEXT_KEY),null)}
async function exactReader(r){await wait("exact-reader",one(panel)+" && "+q(header+" h2")+".textContent==="+JSON.stringify(TITLE)+" && "+q(header+" small")+".textContent==="+JSON.stringify(r.filePath)+" && "+one(reader)+" && !"+q(panel)+"?.querySelector('.transcript-state.is-error')");await noTerminal()}
const ledger=()=>E("window.__referenceNativeProof.read()")
async function stableLedger(){
 const v=await until("observer-idle",async()=>{const x=await ledger();checked(x.installed&&!x.bad&&!x.overflow&&!x.fallback&&!x.external,"observer-invalid");return x.pending===0?x:false})
 checked(!v.calls.some(x=>/^(?:start_terminal|resume_terminal|write_terminal|resize_terminal|close_terminal|restart_terminal|delete_session|rename_session|plugin:opener\||plugin:clipboard)/.test(x.cmd)),"unexpected-action")
 checked(v.gestures.every(x=>x.trusted===true),"untrusted-gesture")
 return v
}
const reads=v=>v.calls.filter(x=>["read_session_transcript","read_scoped_session_transcript","read_transcript_page"].includes(x.cmd))
async function verifyReads(expected){
 const v=await stableLedger(),a=reads(v);assert.equal(a.length,expected.length)
 return expected.map(([r,restricted],i)=>verifyRead(a[i],r,restricted,windows))
}
async function expectedWrites(expected){
 const v=await stableLedger();assert.equal(v.writes.length,expected.length)
 for(let i=0;i<expected.length;i++){assert.equal(v.writes[i].kind,"set");assert.equal(v.writes[i].key,PIN_KEY);assert.equal(v.writes[i].value,expected[i])}
 return v
}
async function snap(stage){
 await wait("owned-frame",'document.querySelector(".app-shell")!==null && location.hostname==='+(windows?'"tauri.localhost"':'"localhost"'))
 const b=await host.screenshot();checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot");await write(join(out,stage+".png"),b);result.screenshots.push(stage+".png")
}
function geometryExpr(s,hit=true){return `(()=>{const e=${q(s)};if(!e)return null;const r=e.getBoundingClientRect();let clip={left:0,top:0,right:innerWidth,bottom:innerHeight};for(let p=e.parentElement;p;p=p.parentElement){const cs=getComputedStyle(p);if(/auto|scroll|hidden|clip/.test(cs.overflowX)||/auto|scroll|hidden|clip/.test(cs.overflowY)){const a=p.getBoundingClientRect();clip={left:Math.max(clip.left,a.left),right:Math.min(clip.right,a.right),top:Math.max(clip.top,a.top),bottom:Math.min(clip.bottom,a.bottom)}}}const x=(Math.max(r.left,clip.left)+Math.min(r.right,clip.right))/2,y=(Math.max(r.top,clip.top)+Math.min(r.bottom,clip.bottom))/2;return {width:r.width,height:r.height,left:r.left,top:r.top,right:r.right,bottom:r.bottom,clipLeft:clip.left,clipRight:clip.right,clipTop:clip.top,clipBottom:clip.bottom,hit:${hit?'e.contains(document.elementFromPoint(x,y))':'null'},focused:document.activeElement===e}})()`}
const geom=(s,hit=true)=>E(geometryExpr(s,hit))
const actualVisible=async(s,hit=true)=>{const a=await geom(s,hit);return geometryVisible(a)&&(!hit||a.hit===true)?a:false}
async function scrollPoint(){
 const x=await wait("reader-owned-center",`(()=>{const e=${q(reader)};if(!e)return false;const r=e.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return e.contains(document.elementFromPoint(x,y))&&{x,y}})()`)
 return x
}
const scrollTop=()=>E(q(reader)+".scrollTop")
async function revealTarget(){
 let steps=0
 while(!(await actualVisible(pinButton))&&steps<8){
  const point=await scrollPoint(),g=await geom(pinButton,false)
  if(g&&g.top<g.clipTop-1)await host.wheelUp(point.x,point.y,1)
  else if(!g||g.bottom>g.clipBottom+1)await host.wheelDown(point.x,point.y,g?2:16)
  else throw Error("pin-visible-but-unhittable")
  await new Promise(r=>setTimeout(r,180));steps++
 }
 await until("verified-pin-visible",()=>actualVisible(pinButton))
 checked(await E(q(target)+".textContent.includes("+JSON.stringify(entryText(records[0].name,TARGET).slice(0,44))+") || "+q(target)+".textContent.includes("+JSON.stringify(entryText(records[1].name,TARGET).slice(0,44))+")"),"visible-pin-target")
}
async function pinOrdinary(r,expectedReads,expectedPriorRaw){
 await wait("ordinary-project",activeProject(r));await click(ordinary);await exactReader(r);await verifyReads(expectedReads)
 await revealTarget();checked(await E(q(target)+".textContent.includes("+JSON.stringify(entryText(r.name,TARGET).slice(0,50))+") && "+q(pinButton)+".getAttribute('aria-pressed')==='false'"),"pin-target-identity")
 await noPinDrift(expectedPriorRaw);await click(pinButton);await wait("pin-confirmed",q(pinButton)+"?.getAttribute('aria-pressed')==='true'")
 const previous=expectedPriorRaw===null?[]:JSON.parse(expectedPriorRaw),expected=JSON.stringify([...previous,pin(r)])
 await noPinDrift(expected);await click(close);await wait("closed-reader",count(panel)+"===0");await noPinDrift(expected);return expected
}
async function shelfRows(){
 return E(`[...document.querySelectorAll(${JSON.stringify(row)})].map(x=>({title:x.querySelector('strong')?.textContent,paths:[...x.querySelectorAll('.reference-session-path bdi')].map(e=>e.textContent),label:x.querySelector('button')?.getAttribute('aria-label'),meta:x.querySelector('small')?.textContent}))`)
}
async function chooseAndJump(r){
 const expect=pinKey(r)
 await wait("one-pin-chooser",one(chooser)+" && "+q(chooser)+".options.length===2 && "+q(chooser)+".options[1].value==="+JSON.stringify(expect)+" && "+q(chooser)+".options[1].textContent.includes("+JSON.stringify(entryText(r.name,TARGET).slice(0,60))+") && "+q(jump)+".disabled")
 // Move away from the target with real wheel input, not a scripted scroll.
 for(let i=0;i<3;i++){if(!geometryPart(await geom(target,false))&&(await scrollTop())<=25)break;const point=await scrollPoint();await host.wheelUp(point.x,point.y,20);await new Promise(r=>setTimeout(r,180))}
 const before=await scrollTop();checked(!geometryPart(await geom(target,false))&&before<=25,"jump-target-not-away")
 // Native Tab reaches the real select without opening an OS menu or assigning its value.
 for(let i=0;i<32&&!(await E(focused(chooser)));i++){checked(await E(q(panel)+".contains(document.activeElement)"),"focus-left-reader");await host.key("Tab")}
 await wait("chooser-focused",focused(chooser));await host.key("ArrowDown")
 // If the platform requires the select's physical confirmation, use Enter
 // only while that same select still owns focus and has not accepted the pin.
 if(await E(q(chooser)+".value!=="+JSON.stringify(expect))){checked(await E(focused(chooser)),"chooser-focus-changed");await host.key("Enter")}
 if(await E(q(chooser)+".value==="+JSON.stringify(expect)+" && "+q(jump)+".disabled")&&await E(focused(chooser)))await host.key("Tab")
 await wait("exact-selected-pin",q(chooser)+".value==="+JSON.stringify(expect)+" && !"+q(jump)+".disabled")
 await click(jump)
 const after=await until("actual-jump-scroll-focus",async()=>{const g=await geom(target);if(!g||!g.focused||!g.hit||!geometryPart(g))return false;const top=await scrollTop();return top-before>100&&await E(q(target)+".textContent.includes("+JSON.stringify(entryText(r.name,TARGET).slice(0,50))+")")?{top,geometry:g}:false},15000)
 result.jump={target:TARGET,before,after:after.top,visible:after.geometry,selectionExact:true,focusedExactArticle:true,expectedText:true}
 await snap("jump")
}
async function primaryIdentity(pid){
 if(windows){const encoded=Buffer.from(exe).toString("base64"),value=ps(`$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';$x=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));if(!$p -or $p.ExecutablePath -ine $x -or !$p.CreationDate){throw 'owned-primary'};[string]$p.CreationDate.ToUniversalTime().Ticks`);checked(/^\d+$/.test(value),"owned-primary");return value}
 const path=await realpath("/proc/"+pid+"/exe"),s=await readFile("/proc/"+pid+"/stat","utf8"),fields=s.slice(s.lastIndexOf(") ")+2).trim().split(/\s+/);checked(path===exe&&/^\d+$/.test(fields[19]),"owned-primary");return fields[19]
}
async function desktopPids(){
 if(windows){
  const encoded=Buffer.from(exe).toString("base64"),v=JSON.parse(ps(`$x=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));$r=@(Get-CimInstance Win32_Process -Filter "Name = 'omp-desktop.exe'");if(@($r|Where-Object {!$_.ExecutablePath -or $_.ExecutablePath -ine $x}).Count){throw 'other desktop'};ConvertTo-Json -Compress -InputObject @($r|ForEach-Object {[int]$_.ProcessId})`))
  checked(Array.isArray(v)&&v.every(n=>Number.isSafeInteger(n)&&n>0),"desktop-process-list");return v.sort((a,b)=>a-b)
 }
 const found=[];for(const n of await readdir("/proc"))if(/^\d+$/.test(n)){try{const path=await realpath("/proc/"+n+"/exe");if(basename(path)==="omp-desktop"){checked(path===exe,"other desktop");found.push(Number(n))}}catch(error){if(!["ENOENT","EACCES","EPERM","ESRCH"].includes(error.code))throw error}}
 return found.sort((a,b)=>a-b)
}
async function secondarySelect(r){
 const pid=host.pid,stamp=await primaryIdentity(pid);assert.deepEqual(await desktopPids(),[pid])
 const env=windows?{...appEnv,WEBVIEW2_USER_DATA_FOLDER:p("secondary-wv-data"),WEBVIEW2_BROWSER_EXECUTABLE_FOLDER:dirname(browser),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--disable-background-networking --disable-component-update"}:appEnv
 await absent(p("secondary-wv-data"));const child=spawn(exe,["--project",r.cwd],{env,cwd:root,stdio:"ignore",windowsHide:true,detached:!windows})
 let error=null;child.on("error",x=>{error=x});try{
  await until("secondary-exit",()=>{if(error)throw Error("secondary-spawn");return child.exitCode!==null||child.signalCode!==null},15000)
  checked(child.pid&&child.pid!==pid&&child.exitCode===0&&child.signalCode===null,"secondary-not-forwarded")
  assert.deepEqual(await desktopPids(),[pid]);assert.equal(await primaryIdentity(pid),stamp);await absent(p("secondary-wv-data"))
  await wait("external-selected",activeProject(r),20000)
  const v=await stableLedger(),adds=v.calls.filter(x=>x.cmd==="add_workspace");assert.equal(adds.length,1);assert.deepEqual(adds[0].args,{path:r.cwd});assert.equal(adds[0].ok,true);assert.equal(adds[0].finished,true)
  result.secondary={primary:pid,secondary:child.pid,exitCode:0,samePrimary:true,oneAddWorkspace:true,selected:sha(r.cwd),exactExecutable:true}
 }finally{
  if(child.pid&&child.exitCode===null&&child.signalCode===null){if(windows)stopWindowsTree(child.pid,exe);else{checked(await realpath("/proc/"+child.pid+"/exe")===exe,"secondary-cleanup-owner");process.kill(-child.pid,"SIGKILL")}}
 }
}
async function profileRows(){
 const b=Buffer.from(browser).toString("base64"),path=Buffer.from(p("wv-data")).toString("base64")
 // Do not filter by potentially unreadable ExecutablePath or CommandLine
 // before preserving PID/start. Emit only classifications, never raw values.
 try{
  return JSON.parse(ps(`
    function NormalPath([string]$v) {
      $s=$v.Replace('/','\\')
      if ($s.StartsWith('\\\\?\\',[StringComparison]::Ordinal)) { return $s.Substring(4) }
      return $s
    }
    $browser=NormalPath ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b}')))
    $target=NormalPath ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${path}')))
    $privateDir=[IO.Path]::GetDirectoryName($browser).TrimEnd('\\')+'\\'
    $pattern='(?i)(?:^|[\\s="])'+[regex]::Escape($target)+'(?:[\\\\/]|["\\s]|$)'
    $rows=@(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" -Property ProcessId,CreationDate,ExecutablePath,CommandLine)
    $out=@(foreach($row in $rows) {
      $stamp=$null
      if($row.CreationDate){try{$stamp=[string]$row.CreationDate.ToUniversalTime().Ticks}catch{}}
      $pathClass='unknown'
      if(![string]::IsNullOrWhiteSpace($row.ExecutablePath)){
        $image=NormalPath ([string]$row.ExecutablePath)
        if($image -ieq $browser){$pathClass='copied'}
        elseif($image.StartsWith($privateDir,[StringComparison]::OrdinalIgnoreCase)){$pathClass='potential'}
        elseif([IO.Path]::IsPathFullyQualified($image)){$pathClass='other'}
      }
      $profileClass='unknown'
      if(![string]::IsNullOrWhiteSpace($row.CommandLine)){
        $cmd=([string]$row.CommandLine).Replace('/','\\').Replace('\\\\?\\','')
        $profileClass=if($cmd -match $pattern){'owned'}else{'not-mentioned'}
      }
      [pscustomobject]@{pid=[int]$row.ProcessId;start=$stamp;pathClass=$pathClass;profileClass=$profileClass}
    })
    ConvertTo-Json -Compress -InputObject $out
  `))
 }catch{throw Error("profile-owner-query")}
}
async function closeOwned(){
 const pid=host.pid,stamp=await primaryIdentity(pid);assert.deepEqual(await desktopPids(),[pid])
 const safety=windows?{primaryPid:pid,primaryStart:stamp,owners:captureProfileOwners(await profileRows(),stamp)}:null
 if(safety){result.profileSafetyChecks.push(safety);await checkpoint()}
 const proof=await host.closeNormally(async()=>await until("owned-profile-safe",async()=>{
  if((await desktopPids()).length!==0)return false
  if(!windows)return true
  const verdict=postCloseProfileSafety(safety.owners,await profileRows(),stamp)
  if(!verdict.safe)return false
  safety.postClose=verdict
  return true
 },15000),stamp)
 host=null;assert.deepEqual(await desktopPids(),[]);await unchanged();return proof
}
async function openPass(hidden){
 assert.deepEqual(await desktopPids(),[]);await unchanged()
 host=await launch(root,appEnv,exe,browser);checked(host.engine===(windows?"WebView2":"WebKitGTK")&&host.version,"actual-engine");await host.resize(1040,650)
 await wait("actual-compact-startup",one(".app-shell")+" && "+q(".runtime-pill.is-error")+"!==null && document.documentElement.lang.startsWith('en') && document.documentElement.dataset.desktopTheme==='dark' && getComputedStyle(document.documentElement).fontSize==='20px' && Math.abs(innerWidth-1040)<=60 && Math.abs(innerHeight-650)<=95 && "+count(".terminal-tab")+"===0 && "+(hidden?one(".empty-workspace")+" && "+count(".project-item")+"===0":activeProject(records[0])+" && "+one(ordinary)))
 checked(await E("("+installReferenceObserver.toString()+")()"),"observer-install")
 await noTerminal()
 return {pid:host.pid,engine:host.engine,version:host.version,viewport:await E("({width:innerWidth,height:innerHeight,font:getComputedStyle(document.documentElement).fontSize})")}
}
async function visiblePass(){
 const [A,B]=records;result.visible=await openPass(false);await noPinDrift(null);checked(await E(count(shelf)+"===0"),"empty-pin-shelf")
 const first=await pinOrdinary(A,[[A,false]],null);await expectedWrites([first])
 await click(rail(B));await wait("selected-B",activeProject(B))
 const second=await pinOrdinary(B,[[A,false],[B,false]],first);assert.equal(second,expectedRaw);await expectedWrites([first,second])
 await wait("collapsed-shelf",one(disclosure)+" && "+q(disclosure)+".getAttribute('aria-expanded')==='false' && "+count(row)+"===0")
 const before=await verifyReads([[A,false],[B,false]]);await click(disclosure)
 await wait("two-pin-rows",count(row)+"===2 && "+q(disclosure)+".getAttribute('aria-expanded')==='true'")
 const rows=await shelfRows();assert.deepEqual(rows,[B,A].map(r=>({title:TITLE,paths:[r.cwd,r.filePath],label:"Read: "+TITLE+" · "+r.filePath,meta:r.name+" · Pins: 1"})))
 checked(await E("!"+q(shelf)+".textContent.includes("+JSON.stringify(entryText(A.name,TARGET).slice(0,28))+") && !"+q(shelf)+".textContent.includes("+JSON.stringify(entryText(B.name,TARGET).slice(0,28))+")"),"shelf-content-leak");result.visible.shelf={rows:rows.map(x=>({paths:x.paths.map(sha),titleSame:x.title===TITLE,onePin:x.meta.endsWith("Pins: 1")})),noTranscriptPreview:true}
 assert.deepEqual(await verifyReads([[A,false],[B,false]]),before);await noPinDrift(expectedRaw)
 const shelfRead=shelf+" .reference-session-list li:nth-child(2) button"
 // Preserve test-only references solely to verify actual React node identity.
 await E(`(()=>{window.__referenceOrigin={shelf:${q(shelf)},disclosure:${q(disclosure)},read:${q(shelfRead)}};return true})()`)
 await click(shelfRead);await exactReader(A);checked(await E(activeProject(B)),"cross-read-selected-project")
 const preSwitchHome=await E(q(".workspace-home")+".scrollTop");checked(preSwitchHome>=0&&Number.isFinite(preSwitchHome),"home-scroll")
 await verifyReads([[A,false],[B,false],[A,true]])
 await chooseAndJump(A)
 await mark("external-switch");await secondarySelect(A);await exactReader(A)
 const same=()=>E("window.__referenceOrigin.shelf==="+q(shelf)+" && window.__referenceOrigin.disclosure==="+q(disclosure)+" && window.__referenceOrigin.read==="+q(shelfRead)+" && window.__referenceOrigin.read.isConnected")
 checked(await same(),"remounted-global-shelf");checked(await E(q(disclosure)+".getAttribute('aria-expanded')==='true'"),"shelf-disclosure-lost")
 const reset=await wait("home-reset",`(()=>{const s=${q(".workspace-home")}.scrollTop;return s<=1&&{scroll:s,list:${q(shelf+" .reference-session-list")}.scrollTop}})()`)
 const covered=await geom(shelfRead,false)
 result.visible.homeBeforeSwitch=preSwitchHome;result.visible.homeReset=reset.scroll;result.visible.listReset=reset.list;result.visible.originVisibleAtReset=geometryVisible(covered)
 const beforeClose=await verifyReads([[A,false],[B,false],[A,true]])
 await mark("restore");await click(close);await wait("closed-cross-reader",count(panel)+"===0")
 const restored=await until("visible-restored-read",async()=>{const info=await geom(shelfRead);return await same()&&info?.focused&&info.hit&&geometryVisible(info)?info:false},15000)
 checked(await E(activeProject(A)),"restored-project-selection");const after=await E(q(".workspace-home")+".scrollTop"),afterList=await E(q(shelf+" .reference-session-list")+".scrollTop")
 if(!result.visible.originVisibleAtReset)checked(after>reset.scroll+1||Math.abs(afterList-reset.list)>1,"failed-visible-scroll");result.visible.scrollRestorationExercised=!result.visible.originVisibleAtReset
 result.visible.restore={sameNode:true,focused:true,geometry:restored,homeAfter:after,listAfter:afterList}
 assert.deepEqual(await verifyReads([[A,false],[B,false],[A,true]]),beforeClose);await noPinDrift(expectedRaw)
 const v=await expectedWrites([first,second]);const counts={};for(const g of v.gestures)counts[g.kind]=(counts[g.kind]??0)+1
 assert.deepEqual(counts,{ordinary:2,pin:2,close:3,project:1,disclosure:1,shelfRead:1,choose:1,jump:1})
 result.visible.receipt={reads:beforeClose,writes:v.writes.map(x=>({key:x.key,digest:sha(x.value)})),gestures:counts,noAutomaticReadOnDisclosure:true,unchangedAfterSwitchClose:true}
 await snap("restore");await noTerminal()
}
async function setHidden(){
 const s=await lstat(settings);checked(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&ownedInside(root,settings),"fixture-settings-identity")
 const current=JSON.parse(await readFile(settings,"utf8"));assert.equal(current.ompExecutable,missing);assert.equal(current.sessionRoot,sessionsRoot)
 const next={...current,lastWorkspace:null,recentWorkspaces:[],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:records.map(r=>projectKey(r.cwd,windows))}
 const bytes=JSON.stringify(next,null,2);await writeFile(settings,bytes,{flag:"w",mode:0o600});assert.equal(await hashFile(settings),sha(bytes))
 result.offlineFixtureSettings={beforeLast:typeof current.lastWorkspace==="string"?sha(current.lastWorkspace):null,hiddenPathDigests:next.hiddenWorkspaces.map(sha),digest:sha(bytes),ownedOnly:true}
}
async function hiddenPass(){
 result.hidden=await openPass(true);await noPinDrift(expectedRaw)
 await wait("collapsed-neutral-shelf",one(disclosure)+" && "+q(disclosure)+".getAttribute('aria-expanded')==='false' && "+q(disclosure+" .muted-count")+".textContent==='2' && "+count(row)+"===0")
 // One intentional actual refresh establishes that this WebView still uses the
 // observed IPC transport; the following disclosure must not issue a read.
 await click(refresh);await until("observed-refresh",async()=>{const v=await stableLedger(),a=v.calls.filter(x=>x.cmd==="bootstrap");return a.some(x=>x.finished&&x.ok)?v:false})
 await stableLedger();assert.deepEqual(await verifyReads([]),[]);await noPinDrift(expectedRaw)
 await click(disclosure);await wait("neutral-unavailable",q(disclosure)+".getAttribute('aria-expanded')==='true' && "+q(shelf)+".textContent.includes('Unavailable pins: 2.')")
 const observed=await E(`(()=>{const s=${q(shelf)},d=${q(disclosure)};return {count:Number(d.querySelector('.muted-count').textContent),expanded:d.getAttribute('aria-expanded')==='true',rows:s.querySelectorAll('.reference-session-list li').length,readButtons:s.querySelectorAll('.reference-session-list button').length,text:s.textContent,html:s.outerHTML}})()`)
 checked(neutralShelf(observed,records),"neutral-hidden-shelf")
 assert.deepEqual(await verifyReads([]),[]);await noPinDrift(expectedRaw);const v=await expectedWrites([]);assert.deepEqual(v.gestures.map(g=>g.kind),["refresh","disclosure"])
 result.hidden.receipt={count:observed.count,expanded:observed.expanded,rows:observed.rows,readButtons:observed.readButtons,neutralOnly:true,noHiddenMetadata:true,observedReadCount:0,observedWrites:0,transportRefresh:true,gestures:["refresh","disclosure"],pinsDigest:sha(await raw(PIN_KEY))}
 checked(await E(count(panel)+"===0 && "+count(".project-item")+"===0"),"hidden-automatic-reader");await snap("neutral");await noTerminal()
}
try{
 await checkpoint()
 checked(e.SOURCE_SHA===H&&git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
 exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"));result.desktop=await hashFile(exe);if(windows){browser=await realpath(e.NATIVE_REFERENCE_WV2);checked(keyPath(browser)===keyPath(e.NATIVE_REFERENCE_WV2),"webview-browser-path")}
 await mark("fixture");await seed();await unchanged()
 await mark("visible");await visiblePass()
 await mark("close-visible");result.visible.closed=await closeOwned()
 await mark("offline-hidden-fixture");await setHidden()
 await mark("hidden");await hiddenPass()
 await mark("close-hidden");result.hidden.closed=await closeOwned();await unchanged()
 result.final={sessionInventory:sha(JSON.stringify(await inventory(sessionsRoot))),workspaceInventory:sha(JSON.stringify(await inventory(workspaceRoot))),ordinaryProtectedPathsAbsent:true}
 result.status="passed";await mark("complete")
}catch(error){result.status="failed";result.failure=phase;result.code=/^[a-z0-9-]{1,70}$/.test(error?.message)?error.message:error?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native reference proof stopped:",phase,result.code);await checkpoint()}
finally{try{await host?.stop()}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}if(ordinaryProtectedPaths.length){try{await checkOrdinary();result.ordinaryProtectedPathsAbsent=true}catch{result.ordinaryProtectedPathsAbsent=false;result.status="failed";result.cleanup="ordinary-profile-path";process.exitCode=1}await checkpoint()}}
