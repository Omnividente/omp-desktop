import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync,spawnSync} from "node:child_process"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile,utimes} from "node:fs/promises"
import {basename,join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {launch,ps,until,windows,confirmButton} from "./next-steps-host.mjs"
const H="b903849d0c99eeabd03a00f76bc990d5b4c97e3c",T="3c627486fae8e0b839fb44ec97ddd68e30d233b7",BR="refs/heads/dot/proof-next-steps-native-w7-once",e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},sha=b=>createHash("sha256").update(b).digest("hex")
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
checked(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&(windows?e.RUNNER_OS==="Windows":process.platform==="linux"&&e.RUNNER_OS==="Linux"&&/^:\d+$/.test(e.DISPLAY||"")),"hosted-only")
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,"native-evidence"),root=await mkdtemp(join(temp,"next-steps-")),p=n=>join(root,n)
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:"running",terminalProgram:"configured-missing",pty:false,stages:[],passes:[],screenshots:[]}
const keyPath=s=>windows?s.replaceAll("\\","/").replace(/^\/\/\?\//,"").toLowerCase():s
const hashFile=async f=>{const h=createHash("sha256");for await(const b of createReadStream(f))h.update(b);return h.digest("hex")}
let phase="identity",host,exe,settings,appEnv,ordinaryHome,ordinaryProtectedPaths=[]
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const checkpoint=async()=>{const f=join(out,"next-steps-native.json"),tmp=f+".new";await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,f)}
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
const literal=s=>"'"+s.replaceAll("'","''")+"'"
export async function foreground(host,exe){
 if(windows)try{ps(`Add-Type -Name Window -Namespace Clock593 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
'@
$p=Get-Process -Id ${host.pid}; $h=$p.MainWindowHandle; [uint32]$owner=0;
if ($p.Path -ine ${literal(exe)} -or !$h -or ![Clock593.Window]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -ne $p.Id) { throw 'not owned' }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { [void][Clock593.Window]::SetForegroundWindow($h); Start-Sleep -Milliseconds 180; }
if ([Clock593.Window]::GetForegroundWindow() -ne $h) { throw 'no foreground' }`)}catch{throw Error('other-history-foreground')}
}

const ID="next-step-shared-id",TITLE="Shared history witness Q779",CREATED="2026-12-01T08:30:00Z"
const A_NOTE=Array.from("Alpha Русский 中文 0123456789".repeat(20)).slice(0,240).join("").replace(/\s$/, "界")
const B_NOTE="Bravo 下一步 Проверить output"
const UNSAVED="Private unsaved Alpha draft after refresh 中文"
checked([...A_NOTE].length===240 && A_NOTE.trim()===A_NOTE,"note-budget")
const A={name:"Alpha",cwd:p("workspace/Alpha"),id:ID,createdAt:CREATED}, B={name:"Bravo",cwd:p("workspace/Bravo"),id:ID,createdAt:CREATED}
let settingsObject, baselineHashes, baselineMtime, expectedBrowser, activePass
const passes=[{lang:"en",theme:"dark",font:16,width:1400,height:850,hidden:false},{lang:"ru",theme:"light",font:24,width:1040,height:650,hidden:true},{lang:"zh",theme:"dark",font:32,width:1400,height:850,hidden:false}]
const i18n={en:{read:"Read",add:"Note a next step",edit:"Edit next step",done:"Done",save:"Save",cancel:"Cancel",close:"Close",refresh:"Refresh list",reread:"Reread file",title:"Back to work",hidden:"Unavailable entry #2",branch:"Saved branch",ordinary:"Dialogue + service",prompt:"Use text as project draft",discard:"Close without saving",failed:"Could not verify the same complete history. Your next step is retained.",remove:"Remove note"},ru:{read:"Читать",add:"Записать следующий шаг",edit:"Изменить следующий шаг",done:"Готово",save:"Сохранить",cancel:"Отмена",close:"Закрыть",refresh:"Обновить список",reread:"Перечитать файл",title:"Вернуться к работе",hidden:"Недоступная запись №2",remove:"Удалить запись",noteLabel:"Что нужно сделать дальше?",noteHelp:"До 240 символов. Хранится только в этом профиле Desktop, не отправляется в OMP. Не сохраняйте секреты.",noteInvalid:"Проверьте текст: не более 240 символов, без управляющих символов."},zh:{read:"阅读",add:"记录下一步",edit:"编辑下一步",done:"完成",save:"保存",cancel:"取消",close:"关闭",refresh:"刷新列表",reread:"重新读取文件",title:"继续工作",hidden:"不可用的记录 #2",remove:"删除备注",noteLabel:"接下来要做什么？",noteHelp:"最多 240 个字符。仅保存在当前 Desktop 配置中，不会发送给 OMP。请勿保存敏感信息。",noteInvalid:"请检查文本：最多 240 个字符，不含控制字符。"}}
function journal(r,id=r.id){
 const messages=[{type:"session",version:3,id,timestamp:CREATED,cwd:r.cwd,title:TITLE,titleSource:"user"}]
 let parent=null
 for(let n=0;n<16;n++){
   const entryId=`${r.name.toLowerCase()}-m${n.toString().padStart(2,"0")}`
   const text=n===0?`${r.name} original user prompt`:`${r.name} active saved message ${n}. `+"Synthetic readable paragraph. ".repeat(12)
   messages.push({type:"message",id:entryId,parentId:parent,timestamp:CREATED,message:{role:"user",content:[{type:"text",text}],timestamp:Date.parse(CREATED)}})
   if(n===0)messages.push({type:"message",id:`${r.name.toLowerCase()}-off`,parentId:entryId,timestamp:CREATED,message:{role:"user",content:[{type:"text",text:`${r.name} abandoned branch sentinel`}],timestamp:Date.parse(CREATED)}})
   parent=entryId
 }
 return messages.map(row=>JSON.stringify(row)).join("\n")+"\n"
}
async function seed(){
 for(const n of ["workspace","sessions","agent","home","tmp","config","data","cache","codex"])await mkdir(p(n),{mode:0o700})
 for(const r of [A,B]){
  await mkdir(r.cwd,{mode:0o700});r.cwd=await realpath(r.cwd)
  const name=`${r.name}-long-${"a".repeat(Math.min(132,Math.max(30,214-p("sessions").length-r.name.length)))}`
  const dir=p("sessions/"+name);await mkdir(dir,{mode:0o700});r.filePath=join(await realpath(dir),r.name+"-history.jsonl")
  checked(r.filePath.length>150&&r.filePath.length<=245&&keyPath(await realpath(r.cwd))===keyPath(r.cwd),"fixture-path-budget")
  r.bytes=journal(r);await write(r.filePath,r.bytes)
  const time=new Date(Date.UTC(2026,11,r===A?2:1,12));await utimes(r.filePath,time,time)
 }
 const marker=p("workspace/canary.txt");await write(marker,"Synthetic workspace bytes must remain intact\n")
 baselineHashes={A:await hashFile(A.filePath),B:await hashFile(B.filePath),workspace:await hashFile(marker)}
 baselineMtime=(await lstat(B.filePath)).mtime
 const keys=windows?"SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH":"DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME"
 const missing=p(windows?"missing-omp.exe":"missing-omp");await absent(missing)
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
 settingsObject={ompExecutable:missing,sessionRoot:await realpath(p("sessions")),lastWorkspace:A.cwd,recentWorkspaces:[A.cwd,B.cwd],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[],sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:"expanded",desktopTheme:"dark",desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:"en",appFontSize:16,terminalFontSize:14,providerEnvKeys:[]}
 await write(settings,JSON.stringify(settingsObject,null,2))
 result.fixture={A:{path:sha(A.filePath),cwd:sha(A.cwd),id:ID,createdAt:CREATED},B:{path:sha(B.filePath),cwd:sha(B.cwd),id:ID,createdAt:CREATED},title:TITLE,hashes:baselineHashes,noteHashes:[sha(A_NOTE),sha(B_NOTE)]}
}
const same=(a,b)=>{try{assert.deepEqual(a,b);return true}catch{return false}}
const q=s=>`document.querySelector(${JSON.stringify(s)})`,count=s=>`document.querySelectorAll(${JSON.stringify(s)}).length`,focus=s=>`document.hasFocus() && document.activeElement===${q(s)}`
const E=s=>host.evaluate(s),wait=(tag,pred,ms=12000)=>until(tag,()=>E(pred),ms)
const probe=()=>E("window.__nextStepsNativeProof.read()")
const readCalls=v=>v.calls.filter(c=>["read_session_transcript","read_scoped_session_transcript"].includes(c.cmd))
const writes=v=>v.writes.length
const row=(index)=>`.next-steps-list .next-step-row:nth-child(${index})`
const readButton=index=>row(index)+" .next-step-actions > button:first-child",doneButton=index=>row(index)+" .next-step-actions > button[aria-expanded]"
const editor=".next-step-form textarea",trigger=".next-step-trigger",saveButton=".next-step-form .primary",cancelButton=".next-step-form .secondary"
const noteRoot=".session-next-step-editor.is-open",noteLabel=".next-step-label",noteHelp=".next-step-form-messages > small:first-child",noteError=".next-step-form-messages > small[role=status]"
const reader=".transcript-scroll",toolbar=".transcript-toolbar",searchField=".transcript-search-field input",searchCount=".transcript-find-navigation span[role=status]",toolbarTail=".transcript-copy-action > button:last-of-type"
const discl=".session-next-steps summary",close=()=>`.transcript-header button[title=${JSON.stringify(i18n[activePass.lang].close)}]`
const rawNote=v=>v.raw===null?null:JSON.parse(v.raw)
const noteIdentity=r=>({filePath:r.filePath,id:r.id,cwd:r.cwd,createdAt:r.createdAt})
function assertNote(note,r,text){checked(note&&same({filePath:note.identity.filePath,id:note.identity.id,cwd:note.identity.cwd,createdAt:note.identity.createdAt},noteIdentity(r))&&note.identity.projectKey===r.projectKey&&note.text===text,"saved-note-identity")}
async function clean(tag,expectedReads,expectedWrites){
 const v=await until("transport-settle",async()=>{const observed=await probe();return observed.pending===0&&observed},5000)
 checked(v.installed&&v.bad===0&&v.otherWrites===0&&v.untrusted===0&&!v.overflow&&readCalls(v).length===expectedReads&&writes(v)===expectedWrites,"transport-or-count-"+tag)
 checked(v.calls.every(c=>c.finished&&Number.isInteger(c.done)&&c.category!=="unexpected"&&(!["load_omp_config","refresh_omp_config"].includes(c.cmd))),"transport-unexpected")
 checked(v.calls.some(c=>c.cmd==="bootstrap"&&c.ok&&c.result?.ompAvailable===false&&c.result.sessionRoot===settingsObject.sessionRoot),"runtime-unavailable")
 checked(await E(`${count(".terminal-tab")}===0 && ${q(".runtime-pill.is-error")}!==null`),"no-terminal")
 checked(await hashFile(settings)===activePass.settingsHash,"settings-changed")
 activePass.steps.push({tag,reads:expectedReads,writes:expectedWrites,raw:v.raw===null?null:sha(v.raw),commandCount:v.calls.length})
 await checkpoint();return v
}
async function paint(){await E('(()=>{window.__proofPaint=0;requestAnimationFrame(()=>requestAnimationFrame(()=>window.__proofPaint=2));return true})()');await wait("native-paint","window.__proofPaint===2")}
async function visible(sel){return E(`(()=>{const e=${q(sel)};if(!e||!e.getClientRects().length)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&e.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))})()`)}
async function show(sel){
 await wait("single-control",`${count(sel)}===1 && !${q(sel)}.disabled`)
 checked(await E(`(()=>{${q(sel)}.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()`),"control-scroll")
 await paint();checked(await visible(sel),"control-visible")
}
async function click(sel){await show(sel);await host.click(sel)}
async function tabTo(sel,max=100){for(let i=0;i<max;i++){if(await E(focus(sel)))return;await host.key("Tab")}throw Error("tab-focus")}
async function press(sel){await tabTo(sel);checked(await visible(sel),"keyboard-control-visible");await host.key("Enter")}
async function setText(text){checked(await E(focus(editor)),"editor-focus");await host.key("Control+a");await host.text(text);await wait("editor-exact",`${q(editor)}?.value===${JSON.stringify(text)}`)}
async function expectedRead(label,command,args,r,mode,action,shouldPass=true){
 const before=(await probe());const n=readCalls(before).length,w=writes(before)
 await action()
 const after=await until("exact-read",async()=>{const v=await probe(),list=readCalls(v);return list.length===n+1&&list[n].finished&&v.pending===0&&v},12000)
 const call=readCalls(after)[n];checked(call.cmd===command&&same(call.args,args)&&call.ok===shouldPass,"read-route-"+label)
 if(shouldPass){const x=call.result;checked(x&&same({filePath:x.session.filePath,id:x.session.id,cwd:x.session.cwd,createdAt:x.session.createdAt},noteIdentity(r))&&x.session.projectKey===r.projectKey&&x.session.title===TITLE&&x.session.source==="omp"&&x.session.hasMessages&&x.truncated===false&&x.malformed===0&&x.incomplete===false,"read-identity-"+label)
  const expected=JSON.parse("["+r.bytes.trimEnd().split("\n").slice(1).join(",")+"]").filter(e=>mode!=="savedBranch"||e.id!==r.name.toLowerCase()+"-off").map(e=>[e.id,e.message.content[0].text])
  checked(same(x.entryIds,expected.map(e=>e[0]))&&same(x.dialogue,expected.map(e=>e[1]))&&(mode==="savedBranch"||x.verified===true),"read-projection-"+label)
 }else checked(!call.result&&same(call.error,{code:"transcript_read_failed",details:"Не удалось подтвердить выбранную сессию"}),"failed-read-exact-identity-error")
 activePass.reads.push({label,cmd:command,path:sha(r.filePath),cwd:sha(r.cwd),expectedIdentity:!!args.expectedIdentity,view:mode,ok:shouldPass,verified:call.result?.verified??null,entries:call.result?.entryIds?.length??0,entryIds:call.result?.entryIds??[],dialogueDigest:shouldPass?sha(JSON.stringify(call.result.entryIds.map((id,i)=>[id,call.result.dialogue[i]]))):null,error:call.error??null,seq:call.seq})
 checked(writes(after)===w,"read-wrote-note");await clean(label,n+1,w)
}
async function currentRaw(expected){const v=await probe();checked(v.raw===expected,"note-bytes");return v}
async function enterEditor(value){await press(trigger);await wait("editor-open",`${count(editor)}===1`);await tabTo(editor);await setText(value)}
async function disclose(){await click(discl);await wait("list-open",`${q(".session-next-steps")}?.open===true && ${count(".next-step-row")}>0`)}
async function verifyRows(hidden=false){
 checked(await E(`${count(".next-step-row")}===2`),"two-note-rows")
 const v=await E(`(()=>[...document.querySelectorAll('.next-step-row')].map(r=>({text:r.textContent,attributes:[r,...r.querySelectorAll('*')].flatMap(e=>[...e.attributes].map(a=>a.value)),read:r.querySelector('.next-step-actions > button:first-child').getAttribute('aria-label'),disabled:r.querySelector('.next-step-actions > button:first-child').disabled})))()`)
 checked(await E(`Array.from(document.querySelectorAll('.next-step-row,.next-step-row .recent-copy,.next-step-path')).every(x=>x.scrollWidth<=x.clientWidth+2)`),"note-path-horizontal-overflow")
 checked(v[0].text.includes(A_NOTE)&&v[0].text.includes(TITLE)&&v[0].text.includes(A.filePath)&&v[0].text.includes(A.cwd)&&!v[0].disabled,"alpha-row")
 if(hidden){checked(v[1].disabled&&v[1].read===i18n[activePass.lang].read&&[v[1].text,...v[1].attributes].every(value=>![B_NOTE,TITLE,B.filePath,B.cwd].some(secret=>value.includes(secret)))&&v[1].text.includes(i18n[activePass.lang].hidden),"hidden-redaction")}
 else checked(v[1].text.includes(B_NOTE)&&v[1].text.includes(TITLE)&&v[1].text.includes(B.filePath)&&v[1].text.includes(B.cwd)&&!v[1].disabled,"bravo-row")
}
async function tryDisabledRead(tag,expectedReads,expectedWrites,raw){
 const sel=readButton(2)
 checked(await E(`${q(sel)}?.disabled===true && ${count(".transcript-panel")}===0`),"disabled-read-initial")
 checked(await E(`(()=>{${q(sel)}.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()`),"disabled-control-scroll")
 await paint();checked(await visible(sel),"disabled-read-hit")
 const point=await E(`(()=>{const r=${q(sel)}.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
 let proof
 if(windows){
  try{proof=await host.pointerDown(point.x,point.y)}catch(error){try{await host.pointerUp(point.x,point.y)}catch{};throw error}finally{if(proof)await host.pointerUp(point.x,point.y)}
 }else{
  const domPoint=await E(`(()=>{const e=${q(sel)},r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return{x,y,width:innerWidth,height:innerHeight,dpr:devicePixelRatio,hit:e.disabled&&e.contains(document.elementFromPoint(Math.round(x),Math.round(y)))}})()`)
  checked(domPoint.dpr===1&&domPoint.hit===true,"disabled-dom-point")
  proof=await host.disabledPress(domPoint)
  proof.domPoint=domPoint
 }
 checked(proof?.ownedClient===true&&proof.transport===(windows?"webview2-cdp":"x11-owned-xtest")&&proof.rootMatch===(windows?null:true),"disabled-read-pointer")
 await paint();await delay(100)
 checked(await E(`${q(sel)}?.disabled===true && ${count(".transcript-panel")}===0 && ${count(trigger)}===0`),"disabled-read-no-dialog")
 const v=await clean(tag,expectedReads,expectedWrites);checked(v.raw===raw,"disabled-read-no-write")
 activePass.disabledAttempts.push({tag,...proof,reads:expectedReads,writes:expectedWrites,disabled:true,noDialog:true})
}
async function geometry(kind,selectors){
 const seen=await E(`(()=>{const all=${JSON.stringify(selectors)};const info=all.map(s=>{const el=document.querySelector(s);if(!el)return null;const r=el.getBoundingClientRect(),c=getComputedStyle(el);return{selector:s,x:r.x,y:r.y,w:r.width,h:r.height,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,overflowX:c.overflowX,hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}});return{width:innerWidth,height:innerHeight,font:getComputedStyle(document.documentElement).fontSize,dpr:devicePixelRatio,info}})()`)
 activePass.geometry.push({kind,...seen})
 checked(seen.info.every(v=>v&&v.w>0&&v.h>0&&v.x>=-1&&v.y>=-1&&v.x+v.w<=seen.width+1&&v.y+v.h<=seen.height+1&&v.scrollWidth<=v.clientWidth+2),"layout-overflow-"+kind)
 if(kind.includes("editor")){
  const info=s=>seen.info.find(x=>x.selector===s)
  checked([editor,saveButton,cancelButton,searchField,noteLabel,noteHelp].every(s=>info(s)?.hit===true)&&info(reader)?.clientHeight>=64&&info(reader)?.scrollHeight>info(reader)?.clientHeight&&info(toolbar)?.clientHeight>=50,"editor-controls-reader-space")
  const root=info(noteRoot),help=info(noteHelp),label=info(noteLabel)
  checked(root&&[help,label].every(x=>x.y>=root.y-1&&x.y+x.h<=root.y+root.h+1),"editor-help-visible")
 }
 if(kind.includes("narrow-done"))checked(seen.info.length===2&&seen.info.every(x=>x.hit),"done-controls-hit")
 return seen
}
async function capture(name,kind,selectors){await paint();const before=await geometry(kind,selectors);const png=await host.screenshot();const after=await geometry(kind+"-after",selectors);checked(same({...before,info:before.info},{...after,info:after.info})&&png.length>1024&&png.length<8*1024*1024&&png.subarray(0,8).toString("hex")==="89504e470d0a1a0a"&&png.readUInt32BE(16)===before.width&&png.readUInt32BE(20)===before.height&&before.dpr===1,"screenshot-stable");await write(join(out,name+".png"),png);result.screenshots.push({name:name+".png",sha256:sha(png),bytes:png.length,width:png.readUInt32BE(16),height:png.readUInt32BE(20)});await checkpoint()}
async function verifyFixture(){const after={A:await hashFile(A.filePath),B:await hashFile(B.filePath),workspace:await hashFile(p("workspace/canary.txt"))};checked(same(after,baselineHashes),"fixture-bytes");await checkOrdinary();return after}
function reportLedger(v){
 // Only hashed synthetic paths and note bytes, bounded command names and counts.
 return {bad:v.bad,otherWrites:v.otherWrites,untrusted:v.untrusted,noopRemovals:v.noopRemovals,assetFetches:v.assetFetches,pending:v.pending,overflow:v.overflow,
  calls:v.calls.map(c=>({seq:c.seq,done:c.done,cmd:c.cmd,category:c.category,ok:c.ok,finished:c.finished})),
  noteWrites:v.writes.map(w=>({seq:w.seq,digest:sha(w.raw),generation:JSON.parse(w.raw).generation,count:JSON.parse(w.raw).notes.length})),
  trustedGestures:v.gestures.reduce((counts,g)=>{const key=g.type+(g.key==="Enter"||g.key==="Tab"?":"+g.key:"");counts[key]=(counts[key]??0)+1;return counts},{})}
}
async function openPass(pass,expectedRaw){
 stagePass(pass);phase="startup-"+pass.lang
 const next={...settingsObject,language:pass.lang,desktopTheme:pass.theme,appFontSize:pass.font,hiddenWorkspaces:pass.hidden?[B.cwd]:[]}
 await writeFile(settings,JSON.stringify(next,null,2),{flag:"w",mode:0o600});activePass.settingsHash=await hashFile(settings)
 await verifyFixture();host=await launch(root,appEnv,exe,expectedBrowser);checked(host.engine===(windows?"WebView2":"WebKitGTK")&&host.version,"actual-engine")
 activePass.engine=host.engine;activePass.engineVersion=host.version;activePass.desktopPid=host.pid
 await foreground(host,exe);await host.resize(pass.width,pass.height)
 await wait("startup-ui",`${q(".app-shell")}!==null && ${q(".workspace-continuation")}!==null && ${q(".runtime-pill.is-error")}!==null && document.documentElement.lang.startsWith(${JSON.stringify(pass.lang)}) && getComputedStyle(document.documentElement).fontSize===${JSON.stringify(pass.font+"px")} && document.documentElement.dataset.desktopTheme===${JSON.stringify(pass.theme)} && Math.abs(innerWidth-${pass.width})<=60 && Math.abs(innerHeight-${pass.height})<=95`)
 const v=await clean("startup",0,0);checked(v.raw===expectedRaw,"restart-note-bytes")
 const boot=v.calls.find(c=>c.cmd==="bootstrap"&&c.ok).result
 for(const r of [A,B]){
  const found=boot.sessions.filter(s=>same({filePath:s.filePath,id:s.id,cwd:s.cwd,createdAt:s.createdAt},noteIdentity(r)))
  checked(found.length===1&&found[0].title===TITLE&&found[0].source==="omp"&&found[0].hasMessages&&typeof found[0].projectKey==="string","same-title-id-catalogue")
  if(r.projectKey===undefined)r.projectKey=found[0].projectKey
  checked(found[0].projectKey===r.projectKey,"catalogue-project-key")
  if(!pass.hidden||r===A)checked(boot.workspaces.some(w=>w.path===r.cwd&&w.key===r.projectKey),"visible-project-key")
  result.fixture[r===A?"A":"B"].projectKey=sha(r.projectKey)
 }
 const identities=boot.sessions.map(s=>({filePath:s.filePath,id:s.id,cwd:s.cwd,createdAt:s.createdAt}))
 checked(identities.some(id=>same(id,noteIdentity(A)))&&identities.some(id=>same(id,noteIdentity(B)))&&boot.ompAvailable===false&&boot.workspaces.some(w=>w.path===A.cwd)&&(pass.hidden?!boot.workspaces.some(w=>w.path===B.cwd):boot.workspaces.some(w=>w.path===B.cwd)),"native-catalogue")
 activePass.catalogue={sessions:[sha(A.filePath),sha(B.filePath)],visibleProjects:pass.hidden?[sha(A.cwd)]:[sha(A.cwd),sha(B.cwd)]};await checkpoint()
}
function stagePass(pass){activePass={...pass,steps:[],reads:[],geometry:[],disabledAttempts:[]};result.passes.push(activePass)}
async function closePass(reads,writesCount){
 const v=await clean("final-before-close",reads,writesCount);activePass.ledger=reportLedger(v);activePass.finalRaw=v.raw===null?null:sha(v.raw);activePass.fixtureFinal=await verifyFixture()
 const actors=await ownedTree(host.pid);const exited=await host.closeNormally(async()=>await until("owned-actors-gone",async()=>await sameActorsRemain(actors)===0,15000));host=undefined
 activePass.closed={...exited,actors:actors.length,engineActors:actors.filter(x=>x.engine).length};await verifyFixture();await checkpoint();return v.raw
}
async function failureImage(){
 if(!host)return
 try{if(!await E(`window.__nextStepsNativeProof?.read().installed===true && !!${q(".app-shell")} && ${count(".terminal-tab")}===0`))return;const bytes=await host.screenshot();if(bytes.length>1024&&bytes.length<8*1024*1024&&bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a"){await write(join(out,"failure-fixture.png"),bytes);result.failureScreenshot={name:"failure-fixture.png",sha256:sha(bytes),bytes:bytes.length}}}catch{}
}
const ordinaryArgs=r=>({path:r.filePath}),restrictedArgs=r=>({path:r.filePath,expectedIdentity:{id:r.id,cwd:r.cwd,createdAt:r.createdAt}}),scopedArgs=(r,view)=>({expected:noteIdentity(r),view})
const labelText=(s,value)=>`${q(s)}?.textContent.trim()===${JSON.stringify(value)}`
async function ordinaryA(){
 phase="en-ordinary-a"
 const readA='.workspace-continuation button[aria-label]'
 await click('.session-list .session-select')
 await clean("select-without-read",0,0)
 await expectedRead("ordinary-A","read_session_transcript",ordinaryArgs(A),A,"ordinary",()=>click(readA))
 await wait("a-editor-control",labelText(trigger,i18n.en.add))
 await enterEditor(A_NOTE)
 await host.text("x")
 await wait("241-rejected",`${q(editor)}?.value===${JSON.stringify(A_NOTE+"x")} && ${q(saveButton)}.disabled && ${q(editor)}.getAttribute('aria-invalid')==='true'`)
 await clean("length-refusal",1,0)
 await setText(A_NOTE)
 await press(saveButton)
 await wait("a-saved-focus",`${focus(trigger)} && ${labelText(trigger,i18n.en.edit)} && ${q(".next-step-preview")}?.textContent===${JSON.stringify(A_NOTE)}`)
 let v=await clean("A-saved",1,1);const firstRaw=v.raw;assertNote(rawNote(v).notes[0],A,A_NOTE);checked(rawNote(v).notes.length===1&&rawNote(v).generation===1,"a-count")
 await enterEditor(UNSAVED);await currentRaw(firstRaw)
 await expectedRead("refresh-A","read_session_transcript",ordinaryArgs(A),A,"ordinary",()=>click(`.transcript-header button[title=${JSON.stringify(i18n.en.reread)}]`))
 await wait("refresh-draft",`${q(editor)}?.value===${JSON.stringify(UNSAVED)}`);await currentRaw(firstRaw)
 const branch='.transcript-mode-row .transcript-filter:first-child > button:nth-child(3)',all='.transcript-mode-row .transcript-filter:first-child > button:nth-child(2)'
 await wait("branch-available",labelText(branch,i18n.en.branch))
 await expectedRead("branch-A","read_scoped_session_transcript",scopedArgs(A,"savedBranch"),A,"savedBranch",()=>click(branch))
 await wait("branch-note-hidden",`${count(editor)}===0 && ${count(trigger)}===0 && ${q(branch)}?.getAttribute('aria-pressed')==='true'`);await currentRaw(firstRaw)
 await expectedRead("ordinary-branch-A","read_scoped_session_transcript",scopedArgs(A,"ordinary"),A,"ordinary",()=>click(all))
 await wait("branch-return-draft",`${q(editor)}?.value===${JSON.stringify(UNSAVED)}`)
 // Same actual reader, separate prompt draft overlay, no storage or clipboard action.
 const sourceIndex=await E(`(()=>{const a=[...document.querySelectorAll('.transcript-entry[data-role="user"]')].find(x=>x.querySelector('[aria-label="Use text as project draft"]'));return a?.dataset.virtualIndex||null})()`)
 checked(/^\d+$/.test(sourceIndex??""),"prompt-source")
 await click(`.transcript-entry[data-virtual-index="${sourceIndex}"] [aria-label="Use text as project draft"]`)
 await wait("prompt-suspended",`${count(".project-prompt-draft")}===1 && ${count(editor)}===0 && ${q(".transcript-panel")}?.closest('[inert]')!==null`)
 await click('.project-prompt-draft [aria-label="Close"]')
 const discard='.project-prompt-draft-actions > button:nth-child(2)'
 await wait("discard-prompt",labelText(discard,i18n.en.discard));await click(discard)
 await wait("suspend-return-draft",`${q(editor)}?.value===${JSON.stringify(UNSAVED)} && ${count(".project-prompt-draft")}===0`);await currentRaw(firstRaw)
 await click(cancelButton);await wait("cancel-focus",`${focus(trigger)} && ${q(".next-step-preview")}?.textContent===${JSON.stringify(A_NOTE)}`)
 await capture("en-reader","wide-reader",[trigger,".transcript-scroll"])
 await click(close());await wait("ordinary-close-focus",focus(readA));await clean("draft-preservation",4,1)
 return firstRaw
}
async function bravoAndStale(firstRaw){
 phase="en-bravo"
 const other='.other-project-history > summary',otherRow='.other-project-history-list > li > button.recent-resume'
 await click(other);await wait("other-one",`${count(otherRow)}===1 && ${q(otherRow)}?.title===${JSON.stringify(B.cwd)}`);await clean("other-disclosure",4,1)
 await expectedRead("restricted-B","read_session_transcript",restrictedArgs(B),B,"restricted",()=>press(otherRow))
 await enterEditor(B_NOTE);await press(saveButton);await wait("B-saved",`${focus(trigger)} && ${q(".next-step-preview")}?.textContent===${JSON.stringify(B_NOTE)}`)
 let v=await clean("B-saved",5,2);const bothRaw=v.raw;assertNote(rawNote(v).notes[0],A,A_NOTE);assertNote(rawNote(v).notes[1],B,B_NOTE);checked(rawNote(v).notes.length===2&&rawNote(v).generation===2&&bothRaw!==firstRaw,"both-count")
 await click(close());await wait("other-close-focus",focus(otherRow));await disclose();await verifyRows();await clean("next-disclosure",5,2)
 await show(doneButton(2));await capture("en-notes","wide-notes",[".next-steps-list",readButton(2),doneButton(2)])
 phase="stale-b-substitution"
 checked(await hashFile(B.filePath)===baselineHashes.B,"before-substitution")
 try{
  await writeFile(B.filePath,journal(B,"different-substitute-id"),{flag:"w"})
  checked(await hashFile(B.filePath)!==baselineHashes.B,"substitution")
  await expectedRead("stale-restricted-B","read_session_transcript",restrictedArgs(B),B,"restricted",()=>click(readButton(2)),false)
  await wait("stale-error",`${q(".transcript-state.is-error")}?.textContent.includes(${JSON.stringify(i18n.en.failed)}) && ${count(trigger)}===0 && ${count(".transcript-entry")}===0`)
  await currentRaw(bothRaw);await click(close());await wait("stale-close-focus",focus(readButton(2)))
 }finally{await writeFile(B.filePath,B.bytes,{flag:"w"});await utimes(B.filePath,baselineMtime,baselineMtime)}
 await verifyFixture()
 // Temporarily remove only the synthetic file, refresh actual discovery, then restore it.
 phase="missing-b"
 const parked=p("parked-bravo.jsonl");await absent(parked);await rename(B.filePath,parked)
 try{
  await click(`.topbar button[title=${JSON.stringify(i18n.en.refresh)}]`)
  await until("missing-redacted",async()=>{try{await verifyRows(true);return true}catch{return false}},12000)
  await clean("missing-redaction",6,2);await currentRaw(bothRaw)
  await tryDisabledRead("missing-disabled-press",6,2,bothRaw)
 }finally{await rename(parked,B.filePath)}
 await click(`.topbar button[title=${JSON.stringify(i18n.en.refresh)}]`)
 await until("restored-row",async()=>{try{await verifyRows();return true}catch{return false}},12000);await clean("missing-restoration",6,2);await verifyFixture()
 return bothRaw
}
const editorSelectors=[noteRoot,noteLabel,noteHelp,editor,saveButton,cancelButton,toolbar,searchField,reader]
const scrollState=sel=>E(`(()=>{const s=${q(sel)};return{top:s.scrollTop,height:s.clientHeight,total:s.scrollHeight}})()`)
async function verifyNoteFields(expectedText,invalid=false){
 const words=i18n[activePass.lang],expected={label:words.noteLabel,help:words.noteHelp+" · "+[...expectedText.trim()].length+"/240",error:invalid?words.noteInvalid:null,linked:true,expanded:true,described:true,invalid,disabled:invalid,value:true}
 let observed
 try{return await until("note-linked-label-help-error",async()=>{
  observed=await E(`(()=>{const f=${q(editor)},l=${q(noteLabel)},h=${q(noteHelp)},e=${q(noteError)},t=${q(trigger)},form=${q(".next-step-form")};if(!f||!l||!h||!t||!form)return null;return{label:l.textContent,help:h.textContent,error:e?.textContent??null,linked:l.control===f && f.labels.length===1 && f.labels[0]===l && t.nextElementSibling===l,expanded:t.getAttribute('aria-expanded')==='true' && t.getAttribute('aria-controls')===form.id,described:f.getAttribute('aria-describedby')===(${invalid?'e?h.id+" "+e.id:null':'h.id'}),invalid:f.getAttribute('aria-invalid')==='true',disabled:${q(saveButton)}.disabled,value:f.value===${JSON.stringify(expectedText)}}})()`)
  return same(observed,expected)&&observed
 },12000)}catch(error){activePass.editorFieldDiagnostic={observed,expected};throw error}
}
async function checkReaderScroll(){
 await tabTo(reader);await host.key("Home");await wait("reader-scroll-home",`${q(reader)}?.scrollTop<=1`)
 const start=await scrollState(reader);await host.key("End")
 await wait("reader-scroll-end",`(()=>{const s=${q(reader)};return s.scrollTop>0 && s.clientHeight>=64 && s.scrollHeight-s.clientHeight-s.scrollTop<=2})()`)
 const end=await scrollState(reader);checked(end.top>start.top+1,"reader-end-movement");return {start,end}
}
// Trace only fixed categories and numeric focus metadata, never text, aria
// values, paths or arbitrary classes. Keep actual input in the owned host.
async function postCancelPreviewFocus(bothRaw){
 const preview=".next-step-preview",summary=".transcript-panel .session-details > summary"
 const trace=[];const proof={trace};activePass.postCancelFocus=proof
 await E('(()=>{window.__proofFocusTokens={ids:new WeakMap(),next:0};return true})()')
 const sample=target=>E(`(()=>{
  const e=document.activeElement,p=${q(".transcript-panel")},target=${q(target)}
  if(!(e instanceof HTMLElement))return{zone:"none",hasFocus:document.hasFocus(),inPanel:false,target:false}
  const tokens=window.__proofFocusTokens;if(!tokens.ids.has(e))tokens.ids.set(e,++tokens.next)
  const token=tokens.ids.get(e)
  const zones=[["trigger",${JSON.stringify(trigger)},false],["preview",${JSON.stringify(preview)},false],["summary",${JSON.stringify(summary)},false],["reader",${JSON.stringify(reader)},false],["header",".transcript-header",true],["toolbar",${JSON.stringify(toolbar)},true],["details",".session-details,.history-read-report",true],["reader-content",${JSON.stringify(reader)},true],["editor",".session-next-step-editor",true]]
  const zone=zones.find(([,s,ancestor])=>ancestor?e.closest(s):e.matches(s))?.[0]??"other"
  const roles=["group","region","search","button","textbox","status","dialog"]
  const tag=e.tagName.toLowerCase(),role=e.getAttribute("role")
  return{token,zone,elementTag:["button","span","div","input","textarea","summary","select","a","section","body","article"].includes(tag)?tag:"other",role:roles.includes(role)?role:(role===null?null:"other"),tabIndex:e.tabIndex,explicit:e.hasAttribute("tabindex"),control:e.matches("button, input, select, textarea, a[href], summary, [tabindex], [contenteditable='true']"),scrollable:["auto","scroll"].includes(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight+1,hasFocus:document.hasFocus(),inPanel:!!p&&p.contains(e),target:e===target}
 })()`)
 const step=async(tag,key,target)=>{
  if(key)await host.key(key)
  await paint();const observed=await sample(target);trace.push({tag,key,...observed})
  checked(observed.hasFocus&&observed.inPanel&&observed.target,"post-cancel-focus-"+tag)
 }
 await step("cancel-trigger",null,trigger)
 await step("preview-forward","Tab",preview)
 proof.preview=await E(`(()=>{const e=${q(preview)};return{tabIndex:e.tabIndex,role:e.getAttribute("role"),label:e.getAttribute("aria-label"),textMatches:e.textContent===${JSON.stringify(A_NOTE)}}})()`)
 checked(same(proof.preview,{tabIndex:0,role:"group",label:i18n.ru.noteLabel,textMatches:true})&&await visible(preview),"post-cancel-preview-semantics")
 const start=await scrollState(preview),overflow=start.total>start.height+1
 let end=start,downKeys=0
 if(overflow){
  // Native keyboard scroll need not use the same Home/End conventions across
  // engines; a genuinely scrollable note must respond to its arrow keys.
  for(let n=0;n<3&&end.top<=start.top+1;n++){
   checked(await E(focus(preview)),"preview-scroll-focus");await host.key("ArrowDown");downKeys++;await paint();await delay(120);end=await scrollState(preview)
  }
  proof.previewScroll={overflow,start,end,downKeys}
  checked(end.top>start.top+1&&await E(focus(preview)),"post-cancel-preview-scroll")
  // Restore toward the original position without requiring platform-specific
  // exact Home semantics or issuing input once the target has been reached.
  let restored=end,upKeys=0;for(let n=0;n<downKeys&&restored.top>start.top+1;n++){
   await host.key("ArrowUp");upKeys++;await paint();await delay(120);restored=await scrollState(preview)
  }
  proof.previewScroll={...proof.previewScroll,restored,upKeys}
 }else proof.previewScroll={overflow,start,end,downKeys:0,restored:start,upKeys:0}
 await step("preview-reverse","Shift+Tab",trigger)
 await step("preview-again","Tab",preview)
 await step("onward-summary","Tab",summary)
 // The old post-cancel loop could cycle back to the first modal boundary.
 // Observe every actual Tab up to the same 100-press bound, no bypass/click.
 const visited=new Set(trace.map(x=>x.token))
 for(let i=0;i<100;i++){
  await host.key("Tab");await paint();const observed=await sample(reader);trace.push({tag:"reader-traversal",key:"Tab",...observed})
  checked(observed.hasFocus&&observed.inPanel,"post-cancel-reader-focus-escaped")
  if(observed.target){proof.readerReached=true;await E('delete window.__proofFocusTokens');const v=await clean("post-cancel-preview-keyboard",1,0);checked(v.raw===bothRaw,"post-cancel-preview-no-write");return}
  checked(!visited.has(observed.token)&&observed.zone!=="header","post-cancel-reader-focus-cycle");visited.add(observed.token)
 }
 throw Error("post-cancel-reader-tab-focus")
}
async function openEditorChecks(bothRaw,saved,query,name,kind,tag){
 // The compact layout must preserve the Tab order and all existing help,
 // counter, error and privacy text. All edits below are deliberately unsaved.
 await host.key("Tab");await wait("editor-tab",focus(editor))
 const checks={};activePass.editorChecks=checks
 checks.before=await verifyNoteFields(saved)
 if(saved!==A_NOTE)await setText(A_NOTE)
 checks.valid=await verifyNoteFields(A_NOTE)
 await setText(A_NOTE+"x");checks.invalid=await verifyNoteFields(A_NOTE+"x",true)
 await E(`(()=>{${q(noteError)}.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()`);await paint();checked(await visible(noteError),"editor-invalid-reason-visible");checks.invalidVisible=true
 await setText(A_NOTE);checks.restored=await verifyNoteFields(A_NOTE)
 await host.key("Tab");await wait("editor-save-tab",focus(saveButton));checked(await visible(saveButton),"editor-save-hit")
 await host.key("Tab");await wait("editor-cancel-tab",focus(cancelButton));checked(await visible(cancelButton),"editor-cancel-hit")
 await tabTo(searchField);await paint();checked(await visible(searchField),"editor-search-hit")
 await capture(name,kind,editorSelectors)
 const toolbarStart=await scrollState(toolbar)
 await host.text(query)
 await wait("editor-search-exact",`${focus(searchField)} && ${q(searchField)}?.value===${JSON.stringify(query)} && ${labelText(searchCount,"1 / 1")}`)
 await host.key("Enter");await wait("editor-search-enter",`${focus(searchField)} && ${labelText(searchCount,"1 / 1")}`)
 await host.key("Escape");await wait("editor-search-cleared",`${focus(searchField)} && ${q(searchField)}?.value==='' && ${labelText(searchCount,"0 / 0")}`)
 // The last real toolbar action must be reachable by keyboard, without
 // activating copy/save or intentionally changing the history view.
 await wait("toolbar-tail-unique",`${count(toolbarTail)}===1`)
 await tabTo(toolbarTail);await paint();checked(await visible(toolbarTail),"editor-toolbar-tail-hit")
 let toolbarEnd=await scrollState(toolbar)
 const overflow=toolbarStart.total>toolbarStart.height+1
 let method=overflow?"keyboard-focus":"fits"
 // When the last focusable control is already entirely visible, help below it
 // can still overflow. Prove that the actual toolbar (not its reader) scrolls.
 if(overflow&&toolbarEnd.top<=toolbarStart.top+1){
  const point=await E(`(()=>{const e=${q(toolbar)},r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return{x,y,hit:e.contains(document.elementFromPoint(x,y))}})()`)
  checked(point.hit===true,"editor-toolbar-wheel-hit");method="owned-wheel"
  await host.wheelDown(point.x,point.y)
  await wait("editor-toolbar-wheel-scroll",`${q(toolbar)}?.scrollTop>${toolbarStart.top+1}`)
  toolbarEnd=await scrollState(toolbar)
 }
 checks.toolbarScroll={start:toolbarStart,end:toolbarEnd,overflow,method,tailHit:true}
 checked(toolbarStart.height>=50&&toolbarEnd.height>=50&&(overflow?toolbarEnd.top>toolbarStart.top+1:toolbarEnd.total<=toolbarEnd.height+1),"editor-toolbar-scroll")
 checks.openReaderScroll=await checkReaderScroll()
 checked(await E(`${q(editor)}?.value===${JSON.stringify(A_NOTE)}`),"editor-search-scroll-retains-note")
 const v=await clean(tag,1,0);checked(v.raw===bothRaw,"editor-search-no-write")
 checks.tabOrder=["textarea","save","cancel","search"];checks.search={matched:"1 / 1",cleared:"0 / 0",hit:true}
}
async function russianHidden(bothRaw){
 phase="ru-hidden-narrow"
 await disclose();await verifyRows(true);await clean("hidden-redaction",0,0);await currentRaw(bothRaw)
 await tryDisabledRead("hidden-disabled-press",0,0,bothRaw)
 await show(doneButton(2));await capture("ru-hidden","narrow-hidden",[readButton(2),doneButton(2)])
 // Anchor the list in the actual pane. A disabled hidden row is shown, but its text/path is absent.
 await click(doneButton(1));await wait("ru-confirm",`${count(row(1)+" .next-step-confirm")}===1`)
 const remove=confirmButton(row(1),1),cancel=confirmButton(row(1),2)
 await wait("ru-confirm-labels",`${count(remove)}===1 && ${count(cancel)}===1 && ${labelText(remove,i18n.ru.remove)} && ${labelText(cancel,i18n.ru.cancel)}`)
 await E(`(()=>{${q(cancel)}.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});return true})()`)
 await capture("ru-narrow-done","narrow-done",[remove,cancel])
 await click(cancel);await currentRaw(bothRaw)
 await expectedRead("restricted-A-narrow","read_session_transcript",restrictedArgs(A),A,"restricted",()=>click(readButton(1)))
 await wait("read-narrow",labelText(trigger,i18n.ru.edit));await press(trigger);await wait("long-note-editor",`${q(editor)}?.value===${JSON.stringify(A_NOTE)}`)
 await openEditorChecks(bothRaw,A_NOTE,"Alpha active saved message 15.","ru-narrow-editor","narrow-editor","narrow-open-editor-search-scroll")
 await click(cancelButton);await wait("narrow-cancel-focus",focus(trigger));await currentRaw(bothRaw)
 // Verify the actual new explicit preview stop and continuation in both
 // directions, then retain the original reader scroll check after cancel.
 await postCancelPreviewFocus(bothRaw)
 activePass.readerScroll=await checkReaderScroll()
 await click(close());await wait("narrow-close-focus",focus(readButton(1)));await clean("hidden-and-narrow",1,0)
}
async function chineseDone(bothRaw){
 phase="zh-restored"
 await disclose();await verifyRows();await currentRaw(bothRaw);await clean("hidden-restoration",0,0)
 await expectedRead("restricted-B-restored","read_session_transcript",restrictedArgs(B),B,"restricted",()=>click(readButton(2)))
 await wait("zh-exact-note",`${labelText(trigger,i18n.zh.edit)} && ${q(".next-step-preview")}?.textContent===${JSON.stringify(B_NOTE)}`)
 await press(trigger);await wait("zh-original-editor",`${q(editor)}?.value===${JSON.stringify(B_NOTE)}`)
 await openEditorChecks(bothRaw,B_NOTE,"Bravo active saved message 15.","zh-wide-editor","wide-editor-32","wide32-open-editor-search-scroll")
 await click(cancelButton);await wait("zh-wide32-cancel-focus",`${focus(trigger)} && ${q(".next-step-preview")}?.textContent===${JSON.stringify(B_NOTE)}`);await currentRaw(bothRaw)
 await click(close());await wait("zh-read-focus",focus(readButton(2)))
 await click(doneButton(2));await wait("done-confirm",`${count(row(2)+" .next-step-confirm")}===1`)
 const remove=confirmButton(row(2),1),cancel=confirmButton(row(2),2)
 await wait("zh-confirm-labels",`${count(remove)}===1 && ${count(cancel)}===1 && ${labelText(remove,i18n.zh.remove)} && ${labelText(cancel,i18n.zh.cancel)}`)
 await click(cancel);await currentRaw(bothRaw);await verifyRows();await clean("done-cancel",1,0)
 await click(doneButton(2));await wait("done-confirm-again",`${count(row(2)+" .next-step-confirm")}===1`)
 await wait("zh-confirm-again-labels",`${count(remove)}===1 && ${count(cancel)}===1 && ${labelText(remove,i18n.zh.remove)} && ${labelText(cancel,i18n.zh.cancel)}`)
 await press(remove);await wait("done-focus",`${focus(discl)} && ${count(".next-step-row")}===1`)
 const v=await clean("done-confirm",1,1);const record=rawNote(v);checked(record.notes.length===1&&record.generation===3,"done-count");assertNote(record.notes[0],A,A_NOTE)
 await E(`(()=>{${q(".next-steps-list")}.scrollIntoView({block:"start",inline:"nearest",behavior:"instant"});return true})()`)
 await show(doneButton(1));await capture("zh-after-done","wide-after-done",[".next-steps-list",readButton(1),doneButton(1)])
 await verifyFixture();return v.raw
}
try{
 await checkpoint()
 checked(git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H&&git("product","rev-parse","HEAD")===H&&git("product","rev-parse","HEAD^{tree}")===T&&git("product","show","-s","--format=%P","HEAD")==="23af6ff836cc5a873d1830535a375b73c3af8868","revision")
 // Revalidate the actual narrowed ACL and exact generated build artifacts before
 // launching any app process, using the same fail-closed post-build admission.
 checked(execFileSync(process.execPath,[join(process.cwd(),".github/scripts/native-smoke/next-steps-prepare.mjs"),"--verify-built"],{cwd:"product",encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:10000}).trim()==="Exact generated app and core ACL permission allowlist verified","overlay-scope")
 exe=await realpath(join("product","src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop"))
 result.binary=await hashFile(exe);result.overlay={build:await hashFile(join("product","src-tauri","build.rs")),capability:await hashFile(join("product","src-tauri","capabilities/default.json")),main:await hashFile(join("product","src/main.tsx")),observer:await hashFile(join("product","src/nextStepsNativeObserver.ts"))}
 if(windows){expectedBrowser=await realpath(e.NATIVE_NEXT_STEPS_WV2);checked(keyPath(expectedBrowser)===keyPath(e.NATIVE_NEXT_STEPS_WV2),"webview-browser-path")}
 await mark("fixture");await seed()
 await openPass(passes[0],null);const first=await ordinaryA(),both=await bravoAndStale(first);checked(await closePass(6,2)===both,"english-close-storage")
 await openPass(passes[1],both);await russianHidden(both);checked(await closePass(1,0)===both,"russian-close-storage")
 await openPass(passes[2],both);const final=await chineseDone(both);checked(await closePass(1,1)===final,"chinese-close-storage")
 result.fixtureFinal=await verifyFixture();result.ordinaryProtectedPathsAbsent=true;result.status="passed";await mark("complete")
}catch(error){
 if(error?.pointerDiagnostic)result.pointerDiagnostic=error.pointerDiagnostic
 result.status="failed";result.failure=phase;result.code=typeof error?.message==="string"&&/^[a-z0-9-]{1,90}$/.test(error.message)?error.message:"native-or-fixture-failure"
 await failureImage();try{if(host)await host.stop();host=undefined;result.failureTransportStopped=true}catch{result.failureTransportStopped=false}
 await checkpoint();throw Error("native next steps failed: "+result.code)
}
console.log("Native next steps witness passed on actual engine; independent PNG inspection remains required")
