// Disabled template: exact reviewed product H/T and one-shot branch required.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile,appendFile} from "node:fs/promises"
import {basename,join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows} from "./copy-host.mjs"
const H="e3c99ba25f8bf8e506f641147bbbdd30b834e23e",T="c05ef9355966a756a9482a17951fef7da13b518f",BR="refs/heads/dot/proof-terminal-copy-native-r5-once",e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},sha=b=>createHash("sha256").update(b).digest("hex")
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&/^[a-f0-9]{40}$/.test(H)&&/^[a-f0-9]{40}$/.test(T)&&(windows?e.RUNNER_OS==="Windows":e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"terminal-copy-")),p=n=>join(root,n),ctl=p("control")
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"synthetic-offline-pty-compat-19.8.13",stages:[],paint:[],clipboard:[],preactivation:[],screenshots:[]}
let phase="identity",host,receiver,exe,settings,settingsBaseline,settingsBytes,session,seedBytes,appendBytes,appEnv,ordinaryHome,ordinaryProtectedPaths=[],terminalId,receiverPid,currentGrid
const BODY_A="  Привет 世界 λ\n\nline two\n",BODY_B="new body\nстрока β\n"
const source=(caption,body)=>"## Native synthetic answer "+caption+"\n\n```txt\n"+body+"```\n"
const title="Native copy fixture",id="019b2467-5e00-7000-8000-000000000650",stamp="2026-12-15T19:00:00.000Z",later="2026-12-15T19:01:00.000Z"
const line=v=>JSON.stringify(v)+"\n",hashFile=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const dest=join(out,"terminal-copy.json"),tmp=dest+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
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
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),probe=p("copy-known-folder-probe.exe"),source=await realpath(".github/scripts/native-smoke/copy-known-folder-probe.cs")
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
 const workspace=await realpath(p("workspace")),sessions=await realpath(p("sessions"))
 const app=join(config,"com.ompdesk.desktop");await absent(app);await mkdir(app,{mode:0o700});if(windows)await ownDir(app);settings=join(app,"settings.json");session=join(sessions,"copy-a.jsonl")
 const header={type:"session",version:3,id,timestamp:stamp,cwd:workspace,title,titleSource:"user"}
 const msg=(id,parentId,role,text,time)=>({type:"message",id,parentId,timestamp:time,message:{role,...(role==="assistant"?{stopReason:"stop"}:{}),content:[{type:"text",text}],timestamp:Date.parse(time)}})
 seedBytes=line(header)+line(msg("a1000001",null,"user","Offline synthetic fixture",stamp))+line(msg("a1000002","a1000001","assistant",source("A",BODY_A),stamp))
 appendBytes=line(msg("a1000003","a1000002","assistant",source("B",BODY_B),later));await write(session,seedBytes)
 const noncanonical=sessions+"/../sessions/"+basename(session);checked(await realpath(noncanonical)===await realpath(session),"fixture-normalization")
 settingsBaseline={ompExecutable:receiver,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{[keyPath(await realpath(session))]:title},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:17,providerEnvKeys:[]}
 await write(settings,line({...settingsBaseline,providerEnv:{},sessionTitlePins:{[noncanonical]:title}}))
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
function clipboardBody(value,expected){const format=value===expected?"LF":windows&&value===expected.replaceAll("\n","\r\n")?"CRLF":null;checked(format,"clipboard-body");return {format,digest:sha(value)}}
function unchangedClipboard(value){checked(readClipboard()===value,"unexpected-clipboard-write")}
async function snap(stage){
 await wait("owned-frame",'document.querySelector(".app-shell")!==null && location.hostname==='+(windows?'"tauri.localhost"':'"localhost"'))
 const b=await host.screenshot();checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString("hex")==="89504e470d0a1a0a","screenshot");await write(join(out,stage+".png"),b);result.screenshots.push(stage+".png")
}
async function installObserve(){await host.evaluate(`(()=>{const a={move:null,downs:[],ups:[],clicks:[],keys:[]};window.__copyNative=a;
 document.addEventListener('pointermove',ev=>{a.move={trusted:ev.isTrusted,type:ev.pointerType,buttons:ev.buttons,x:ev.clientX,y:ev.clientY,screen:!!ev.target.closest('.terminal-pane.is-active .xterm-screen')}},true)
 for(const [name,list] of [['pointerdown',a.downs],['pointerup',a.ups]])document.addEventListener(name,ev=>{list.push({trusted:ev.isTrusted,type:ev.pointerType,button:ev.button,copy:!!ev.target.closest('.terminal-pane.is-active .terminal-visible-block-copy')})},true)
 document.addEventListener('click',ev=>{if(ev.target.closest('.terminal-pane.is-active .terminal-visible-block-copy'))a.clicks.push({trusted:ev.isTrusted})},true)
 document.addEventListener('keydown',ev=>{if(['Enter','Tab'].includes(ev.key))a.keys.push({key:ev.key,trusted:ev.isTrusted,repeat:ev.repeat,shift:ev.shiftKey,copy:!!ev.target.closest('.terminal-visible-block-copy'),group:ev.target.matches('.terminal-output-mark')})},true);return true})()`)}
const observe=()=>host.evaluate("JSON.parse(JSON.stringify(window.__copyNative))")
async function signal(name){await write(join(ctl,name+"-"+terminalId),"ok")}
async function paint(stage){
 await signal("paint-"+stage)
 const value=await until("native-paint",async()=>{await checkNoDenied();try{return await readFile(join(ctl,"painted-"+stage+"-"+terminalId),"utf8")}catch(x){if(x.code==="ENOENT")return false;throw x}})
 const m=/^(\d{1,3}) (\d{1,3})$/.exec(value);checked(m,"pty-grid");currentGrid={cols:Number(m[1]),rows:Number(m[2])};checked(currentGrid.cols>=60&&currentGrid.cols<=240&&currentGrid.rows>=15&&currentGrid.rows<=100,"pty-grid");result.paint.push({stage,...currentGrid});return currentGrid
}
const tags={alpha:"copyprobealpha",hidden:"copyprobehidden",again:"copyprobeagain",beta:"copyprobebeta"}
async function findPaint(stage){
 await click(active+" .terminal-buffer-find-trigger");await wait("find-focus",focused(findInput));await host.text(tags[stage])
 await wait("find-query",q(findInput)+".value==="+JSON.stringify(tags[stage]));await host.key("Enter")
 await wait("actual-pty-marker",q(findStatus)+"?.textContent==='Match selected.'");await host.key("Escape")
 await wait("find-closed",q(find)+".hidden && "+focused(textarea));await checkNoDenied()
}
async function geom(){
 const r=await host.evaluate(`(()=>{const s=document.querySelector('${screen}'),r=s?.getBoundingClientRect();return r&&{x:r.x,y:r.y,w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,dpr:devicePixelRatio}})()`)
 checked(r&&r.dpr===1&&r.w/currentGrid.cols>=4&&r.w/currentGrid.cols<=30&&r.h/currentGrid.rows>=14&&r.h/currentGrid.rows<=45&&r.x>=0&&r.y>=0&&r.x+r.w<=r.vw+1&&r.y+r.h<=r.vh+1,"screen-geometry")
 return r
}
async function hover(){
 await wait("hover-focus","document.hasFocus()");const r=await geom(),x=Math.round(r.x+5.5*r.w/currentGrid.cols),y=Math.round(r.y+5.5*r.h/currentGrid.rows)
 // Force a real move from another owned row, not a stale hover coordinate.
 await host.move(x,Math.round(r.y+0.5*r.h/currentGrid.rows));await host.move(x,y)
 await until("trusted-hover",async()=>{const a=(await observe()).move;return a&&a.trusted&&a.type==="mouse"&&a.buttons===0&&a.screen&&Math.abs(a.x-x)<=1&&Math.abs(a.y-y)<=1})
 assert.deepEqual(await geom(),r);return r
}
async function copyReady(){
 const r=await hover();await wait("direct-copy",one(copy)+" && "+q(copy)+".getAttribute('aria-label')==='Copy visible block'")
 const b=await host.evaluate(`(()=>{const b=document.querySelector('${copy}'),r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {x:r.x,y:r.y,w:r.width,h:r.height,cx:x,cy:y,hit:b.contains(document.elementFromPoint(x,y))}})()`)
 checked(b.hit&&b.h>=14&&b.w===30&&Math.abs(b.y-(r.y+4*r.h/currentGrid.rows))<=1&&b.x>=r.x+8*r.w/currentGrid.cols&&b.x+b.w<=r.x+r.w&&b.y+b.h<=r.y+r.h,"copy-geometry");return b
}
async function actualCopy(label,body,shot,sentinelValue){
 const prior=(await observe()).clicks.length,b=await copyReady();unchangedClipboard(sentinelValue);let down=false
 try{await host.move(b.cx,b.cy);down=true;await host.pointerDown(b.cx,b.cy);unchangedClipboard(sentinelValue);await delay(200);unchangedClipboard(sentinelValue);result.preactivation.push({stage:label,hoverUnchanged:true,pressedUnchanged:true});await host.pointerUp(b.cx,b.cy);down=false}finally{if(down)await host.pointerUp(b.cx,b.cy)}
 await wait("copied-ack",q(copy)+"?.title==='Copied'")
 const trace=await observe();assert.deepEqual(trace.clicks.slice(prior),[{trusted:true}]);await wait("terminal-focus-unchanged",focused(textarea))
 const r=clipboardBody(readClipboard(),body);result.clipboard.push({stage:label,...r});await checkNoDenied();await snap(shot)
}
async function deniedHover(value){await hover();await delay(500);checked(await host.evaluate(count(copy)+"===0"),"unsafe-copy-offered");unchangedClipboard(value);await checkNoDenied()}
async function checkJournal(expected){
 const folder=p("sessions"),st=await lstat(folder);checked(st.isDirectory()&&!st.isSymbolicLink()&&keyPath(await realpath(folder))===keyPath(folder),"session-root")
 if(windows){for(const path of [folder,session]){const value=Buffer.from(path).toString("base64");checked(ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==="plain","session-reparse")}}
 assert.deepEqual(await readdir(folder),["copy-a.jsonl"]);const file=await lstat(session);checked(file.isFile()&&!file.isSymbolicLink()&&file.nlink===1&&keyPath(await realpath(session))===keyPath(session),"session-file")
 assert.equal(await readFile(session,"utf8"),expected)
}
async function ownedReceiverCount(){
 if(windows){const value=Buffer.from(receiver).toString("base64"),count=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); @(Get-CimInstance Win32_Process -Filter \"Name = 'receiver.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $p }).Count");checked(/^\d+$/.test(count),"receiver-process-count");return Number(count)}
 let count=0;for(const name of await readdir("/proc"))if(/^\d+$/.test(name)){try{if(await realpath("/proc/"+name+"/exe")===receiver)count++}catch(x){if(!["ENOENT","EACCES","EPERM"].includes(x.code))throw x}}
 return count
}
async function stopped(){
 await until("receiver-exit",async()=>{if(windows)return ps("if (Get-Process -Id "+receiverPid+" -ErrorAction SilentlyContinue) {'running'}else{'gone'}")==="gone";try{await realpath("/proc/"+receiverPid+"/exe");return false}catch(x){if(x.code==="ENOENT")return true;throw x}})
}
try{
 await checkpoint()
 checked(e.SOURCE_SHA===H&&git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&!git("product","status","--porcelain","--untracked-files=no"),"revision")
 receiver=await realpath(join(temp,windows?"receiver.exe":"receiver"));exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"))
 result.desktop=await hashFile(exe);result.receiver=await hashFile(receiver)
 await mark("fixture");await seed()
 await mark("startup");await partition("native-launch");host=await launch(root,appEnv,exe);result.engine=host.engine;result.engineVersion=host.version;result.desktopPid=host.pid;await host.resize(1400,880);await installObserve()
 const row='.session-item:has(.session-select[aria-label="Native copy fixture"])'
 await wait("ready",one(".runtime-pill.is-ready")+" && "+one(row+" .session-select"))
 await partition("startup-config");result.metadataStartup=await until("startup-config",async()=>{await checkNoDenied();const v=await metadata(true);if(!v||!requiredMetadata.every(k=>(v[k]??0)>=1))return false;return await host.evaluate('!Array.from(document.querySelectorAll(".app-notices .app-notice-text strong")).some(n=>["Loading OMP configuration…","Could not load OMP configuration"].includes(n.textContent.trim()))')&&v},25000)
 await partition("startup-settings");result.settingsBaseline=await checkSettings()
 await mark("resume");await click(row+" .session-select");await wait("selected-resume",one(row+' .session-play[title="Resume session"]')+" && Number(getComputedStyle("+q(row+' .session-play[title="Resume session"]')+").opacity)>=0.99");await click(row+' .session-play[title="Resume session"]')
 await partition("resume-receiver");const ready=await until("resume-pty",async()=>{const names=(await checkNoDenied()).filter(n=>n.startsWith("ready-terminal-"+host.pid+"-"));if(names.length!==1)return false;const m=/^copy-a\.jsonl\n([1-9]\d*)\n$/.exec(await readFile(join(ctl,names[0]),"utf8"));return m?{name:names[0],pid:Number(m[1])}:false})
 terminalId=ready.name.slice(6);receiverPid=ready.pid;result.terminalId=terminalId;result.receiverPid=receiverPid;const lineage=await attest()
 checked(terminalId.startsWith("terminal-"+host.pid+"-")&&receiverPid!==host.pid,"actual-pty-owner")
 await partition("saved-answer-source");await wait("saved-answer-source",count(".terminal-tab")+"===1 && "+one(ans+" .completed-answer-toggle")+" && "+q(ans+" .completed-answer-toggle")+".getAttribute('aria-expanded')==='false' && "+q(ans+" nav span")+"?.textContent.trim()==='1 / 1' && "+one(ans+" .completed-answer-copy-code")+" && "+count(ans+" .completed-answer-warning")+"===0")
 await mark("calibrate");await click(screen);await wait("raw-focus",focused(textarea))
 for(const [name,act] of [["z",()=>host.text("z")],["enter",()=>host.key("Enter")]]){
   await partition("raw-calibration-"+name);await signal("calibrate-"+name);await act();await until("raw-calibration",async()=>{await checkNoDenied();try{return (await readFile(join(ctl,"calibrated-"+name+"-"+terminalId),"utf8"))==="1"}catch(x){if(x.code==="ENOENT")return false;throw x}})
 }
 result.calibrated=["z","enter"]
 await mark("positive-a");await partition("alpha-output");await paint("alpha");await findPaint("alpha");await partition("alpha-clipboard");const sentinelA=sentinel("positive-a");await actualCopy("A",BODY_A,"positive-a",sentinelA)
 await mark("stale-concealed");await partition("stale-press-redraw");const oldSentinel=sentinel("stale");const b=await copyReady();unchangedClipboard(oldSentinel);const traceBefore=await observe(),clicks=traceBefore.clicks.length
 let pressed=false
 try{await host.move(b.cx,b.cy);pressed=true;await host.pointerDown(b.cx,b.cy);await until("trusted-stale-press",async()=>{const v=await observe(),delta=v.downs.slice(traceBefore.downs.length);return delta.length===1&&delta[0].trusted&&delta[0].type==="mouse"&&delta[0].button===0&&delta[0].copy&&await host.evaluate(count(copy)+"===1")});unchangedClipboard(oldSentinel);await delay(200);unchangedClipboard(oldSentinel);result.preactivation.push({stage:"stale",hoverUnchanged:true,pressedUnchanged:true});await paint("hidden");await wait("stale-button-gone",count(copy)+"===0")}finally{if(pressed)await host.pointerUp(b.cx,b.cy)}
 unchangedClipboard(oldSentinel);const released=await observe();checked(released.clicks.length===clicks&&released.ups.slice(traceBefore.ups.length).length===1&&released.ups.at(-1).trusted&&released.ups.at(-1).type==="mouse"&&released.ups.at(-1).button===0&&!released.ups.at(-1).copy,"stale-click");await partition("concealed-hover");await findPaint("hidden");await deniedHover(oldSentinel);await snap("concealed");result.staleOutputRefused=true
 await mark("source-focus");await partition("restore-alpha-output");await paint("again");await findPaint("again");await partition("physical-keyboard-focus");const focusSentinel=sentinel("source")
 await click(markButton);await wait("toolbar-focus",focused(markButton));await copyReady();await wait("toolbar-focus-retained",focused(markButton));unchangedClipboard(focusSentinel)
 const beforeKeys=(await observe()).keys.length;await host.key("Shift+Tab");await wait("keyboard-copy-focus",focused(copy));unchangedClipboard(focusSentinel)
 checked((await observe()).keys.slice(beforeKeys).some(x=>x.trusted&&x.key==="Tab"&&x.shift),"trusted-traversal")
 checked(await host.evaluate("(()=>{window.__oldNativeCopy=document.querySelector("+JSON.stringify(copy)+");return document.activeElement===window.__oldNativeCopy})()"),"focus-owner")
 await partition("actual-source-commit");await checkJournal(seedBytes);await appendFile(session,appendBytes);await wait("native-new-saved-answer",q(ans+" nav span")+"?.textContent.trim()==='2 / 2' && "+q(ans+" .completed-answer-toggle")+".getAttribute('aria-expanded')==='false'")
 await wait("keyboard-commit-handoff",count(copy)+"===0 && !window.__oldNativeCopy.isConnected && "+focused(outputGroup)+" && "+q(outputGroup)+".getAttribute('role')==='group'")
 await partition("focus-repeat");unchangedClipboard(focusSentinel);const beforeRepeat=(await observe()).keys.length;await host.heldEnter(async()=>{const k=(await observe()).keys.slice(beforeRepeat);return k.some(x=>x.trusted&&x.key==="Enter"&&x.group&&x.repeat)})
 const held=(await observe()).keys.slice(beforeRepeat);checked(held.length>=2&&held.every(x=>x.trusted&&x.key==="Enter"&&x.group)&&held.some(x=>x.repeat),"held-enter-group")
 await wait("group-focus-retained",focused(outputGroup));unchangedClipboard(focusSentinel);await checkNoDenied();await snap("source-focus");await deniedHover(focusSentinel);result.sourceFocus={handoff:true,repeats:held.filter(x=>x.repeat).length}
 await mark("recovery-b");await partition("beta-output");await paint("beta");await findPaint("beta");await partition("beta-clipboard");const sentinelB=sentinel("positive-b");await actualCopy("B",BODY_B,"recovery-b",sentinelB);assert.deepEqual(await attest(),lineage)
 await mark("final");await partition("final-journal-settings");await checkJournal(seedBytes+appendBytes);result.settingsFinal=await checkSettings();assert.equal(result.settingsFinal,result.settingsBaseline)
 await partition("native-exit");await signal("paint-finish")
 await wait("actual-successful-exit",count(".terminal-tab")+"===1 && "+one('.terminal-tab.is-exited > button[aria-label$=" — Process completed successfully"]')+" && "+count(copy)+"===0")
 await stopped();await host.stop();host=null;await stopped();await until("receiver-cleanup",async()=>await ownedReceiverCount()===0)
 await partition("final-ledger");const names=(await checkNoDenied()).sort(),expected=["metadata","ready-"+terminalId,"done-"+terminalId,"calibrated-z-"+terminalId,"calibrated-enter-"+terminalId,...["alpha","hidden","again","beta"].map(s=>"painted-"+s+"-"+terminalId)].sort()
 assert.deepEqual(names,expected);checked((await readFile(join(ctl,"done-"+terminalId),"utf8"))==="ok","receiver-finished")
 result.metadataFinal=await metadata();checked(requiredMetadata.every(k=>result.metadataFinal[k]>=1),"metadata-completion")
 await checkJournal(seedBytes+appendBytes);assert.equal(await checkSettings(),result.settingsBaseline)
 await checkOrdinary();result.ordinaryProtectedPathsAbsent=true;const calibrated=await Promise.all(["z","enter"].map(async n=>await readFile(join(ctl,"calibrated-"+n+"-"+terminalId),"utf8")))
 assert.deepEqual(calibrated,["1","1"]);result.verifiedInput={calibrated:calibrated.map(Number).reduce((a,b)=>a+b,0),unexpected:names.filter(n=>n.startsWith("denied-")).length};result.successfulExit=true;result.journalExact=true;result.noUnrelatedSettings=true
 result.status="passed";await mark("complete")
}catch(err){
 result.status="failed";result.failure=phase;result.code=/^[a-z-]+$/.test(err?.message)?err.message:err?.name==="AssertionError"?"assertion":"native-operation";process.exitCode=1;console.error("Native terminal copy stopped:",phase,result.code)
 try{await checkNoDenied()}catch{}await checkpoint()
 }finally{
 try{await host?.stop()}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}
 if(ordinaryProtectedPaths.length){try{await checkOrdinary();result.ordinaryProtectedPathsAbsent=true}catch{result.ordinaryProtectedPathsAbsent=false;result.status="failed";result.cleanup="ordinary-profile-path";process.exitCode=1}await checkpoint()}
}
