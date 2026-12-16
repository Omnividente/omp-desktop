// Production Vite output in real custom-protocol Tauri. Synthetic CLI, not an installer or updater.
import {readFile,readdir,realpath,mkdir,mkdtemp,writeFile,copyFile,chmod,lstat} from "node:fs/promises"
import {constants} from "node:fs"
import {join,dirname} from "node:path"
import {fileURLToPath} from "node:url"
import {windows,ensure,bounded,pause,PS,winHost,linuxHost} from "./host.mjs"
import {stage,checkSource,checkDist,head,tree,digest,dist} from "./gate.mjs"
const dir=dirname(fileURLToPath(import.meta.url))
const absent=p=>lstat(p).then(()=>false,e=>{if(e.code==="ENOENT")return true;throw e})
const normalize=p=>p?.replaceAll("\\","/")
const keep=windows?["SystemRoot","WINDIR","SystemDrive","ComSpec","APPDATA","LOCALAPPDATA","USERPROFILE",
 "HOMEPATH","HOMEDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432","ProgramData","USERDOMAIN",
 "USERNAME","COMPUTERNAME","OS","PATHEXT","PROCESSOR_ARCHITECTURE","PATH"]:
 ["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","LANG","LC_ALL","LOGNAME","USER"]
function cleanEnv(){
 const env=Object.fromEntries(keep.filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
 return {...env,PATH:windows?env.PATH:"/usr/bin:/bin",GITHUB_ACTIONS:process.env.GITHUB_ACTIONS,
  RUNNER_ENVIRONMENT:process.env.RUNNER_ENVIRONMENT,RUNNER_TEMP:process.env.RUNNER_TEMP,
  SMOKE538_MODE:"hosted",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",
  ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"localhost,127.0.0.1,::1",OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1"}
}
async function windowsConfig(env){
 const f=JSON.parse(PS(
  "[pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData');"+
  "Home=[Environment]::GetFolderPath('UserProfile');Local=[Environment]::GetFolderPath('LocalApplicationData');"+
  "Interactive=[Environment]::UserInteractive;Session=(Get-Process -Id $PID).SessionId}|ConvertTo-Json -Compress",env))
 ensure(f.Interactive&&f.Session>0&&f.Roaming&&f.Home&&f.Local,"interactive hosted profile required")
 const cfg=join(f.Roaming,"com.ompdesk.desktop")
 for(const path of [cfg,join(f.Local,"com.ompdesk.desktop"),join(f.Home,".omp"),join(f.Local,"omp")])
   ensure(await absent(path),"existing profile not admitted")
 return cfg
}
export function ready(project){
 const $=s=>document.querySelector(s)
 const path=$(".workspace-path > span")?.textContent?.replaceAll("\\","/")
 const link=el=>new URL(el.src||el.href,location.href).pathname
 if(!document.hasFocus()||path!==project||document.title!=="OMP Desktop"||
    $(".runtime-pill.is-ready strong")?.textContent!=="19.7.0-fixture"||
    $(".new-session-button:enabled")?.textContent.trim()!=="New session"||
    !$(".topbar-settings")||!$("#workspace-main")?.getBoundingClientRect().width||
    $(".terminal-tab,.xterm,[aria-modal=true]"))return null
 return {entry:link($("script[type=module][src]")),
   assets:[...document.querySelectorAll('script[type=module][src],link[rel=modulepreload],link[rel=stylesheet]')].map(link).sort()}
}
export function point({selector,prime}){
 const all=document.querySelectorAll(selector), el=all[0]
 if(all.length!==1||!document.hasFocus()||el.disabled||el.closest("[hidden],[inert]"))return null
 const box=el.getBoundingClientRect(), x=box.x+box.width/2,y=box.y+box.height/2
 if(!box.width||!box.height||!el.contains(document.elementFromPoint(x,y)))return null
 if(prime){el.focus({preventScroll:true});if(document.activeElement!==el)return null}
 window.__proof538Clicks=[]
 const seen=e=>window.__proof538Clicks.push(e.isTrusted&&el.contains(e.target))
 window.addEventListener("click",seen,{once:true,capture:true})
 return {x,y}
}
async function click(host,selector,prime=false){
 const pt=await bounded("visible-"+selector,()=>host.apply(point,{selector,prime}))
 await host.click(selector,pt)
 await bounded("trusted-click-"+selector,()=>host.apply(()=>window.__proof538Clicks?.length===1&&window.__proof538Clicks[0]))
}
export function frame(pid){
 const $=s=>document.querySelector(s), el=$(".terminal-pane.is-active .xterm")
 if(!el||document.querySelectorAll(".terminal-tab").length!==1||!$(".terminal-tab.is-active .status-dot.is-running")||
    !document.hasFocus()||!$(".terminal-pane.is-active .xterm-screen")?.getBoundingClientRect().width)return null
 const hold=el.parentElement
 const key=Object.keys(hold).find(k=>k.startsWith("__reactFiber$"))
 let matches=new Set()
 for(let n=0,f=hold[key];f&&n<32;n++,f=f.return){
   if(typeof f.type!=="function")continue
   for(let i=0,h=f.memoizedState;h&&i<128;i++,h=h.next){
     const t=h.memoizedState?.current
     if(t?.element===el&&t?.buffer?.active&&typeof t.onResize==="function")matches.add(t)
   }
 }
 if(matches.size!==1)return null
 const [t]=matches,b=t.buffer.active
 const marker="Привет, Ёж "+pid+" "+t.cols+"x"+t.rows
 for(let r=0;r<t.rows;r++){
   if(b.getLine(b.viewportY+r)?.translateToString(true)===marker)
     return {cols:t.cols,rows:t.rows,width:innerWidth,height:innerHeight}
 }
 return null
}
export function readGrid(log,owner){
 ensure(log.length<8192,"unexpected PTY data volume")
 const lines=log.split(/\r?\n/);lines.pop()
 if(!lines.length)return null
 let first,cols,rows
 for(const line of lines){
   const parts=/^(terminal-\d+-\d+) ([1-9]\d{0,3}) ([1-9]\d{0,3})$/.exec(line)
   ensure(parts&&parts[1].split("-")[1]===String(owner),"bad terminal owner or dimensions")
   if(!first)first=parts[1]
   ensure(first===parts[1],"terminal identity changed")
   cols=Number(parts[2]);rows=Number(parts[3])
 }
 return {id:first,cols,rows,count:lines.length}
}
export function resized(a,b){
 return !!b&&a.id===b.id&&b.count>a.count&&Math.abs(b.width-a.width)>=80&&
   Math.abs(b.cols-a.cols)>=5&&(b.cols-a.cols)*(b.width-a.width)>0
}
async function run(){
 const app=stage()
 ensure((windows?"Windows":"Linux")===process.env.RUNNER_OS&&["linux","win32"].includes(process.platform),"wrong platform")
 checkSource(app);checkDist(app)
 const exe=join(app,"src-tauri","target","debug",windows?"omp-desktop.exe":"omp-desktop")
 const sha=digest(exe)
 ensure(sha===process.env.OMP538_BINARY_SHA256,"binary digest changed")
 const env=cleanEnv()
 if(!windows)ensure(env.DISPLAY?.startsWith(":")&&env.XAUTHORITY&&env.DBUS_SESSION_BUS_ADDRESS,"private Xvfb required")
 const temp=await realpath(env.RUNNER_TEMP),root=await realpath(await mkdtemp(join(temp,"dist538-")))
 const cli=join(root,windows?"receiver.exe":"receiver.py")
 const project=join(root,"project"),history=join(root,"history"),log=join(root,"log"),tmp=join(root,"tmp")
 const binary=join(root,"app",windows?"omp-desktop.exe":"omp-desktop")
 const cfg=windows?await windowsConfig(env):join(root,"config","com.ompdesk.desktop")
 for(const p of [project,history,log,tmp,dirname(binary),join(root,"home"),join(root,"agent"),join(root,"config")])
   await mkdir(p,{mode:0o700})
 await mkdir(cfg,{mode:0o700})
 await copyFile(exe,binary,constants.COPYFILE_EXCL)
 await copyFile(windows?join(dirname(app),"receiver.exe"):join(dir,"receiver.py"),cli,constants.COPYFILE_EXCL)
 ensure(digest(binary)===sha,"binary copy mismatch")
 if(!windows){
   await chmod(binary,0o700);await chmod(cli,0o700)
   Object.assign(env,{HOME:join(root,"home"),XDG_CONFIG_HOME:join(root,"config"),
     XDG_CACHE_HOME:join(root,"cache"),XDG_DATA_HOME:join(root,"data"),XDG_RUNTIME_DIR:tmp,
     GDK_BACKEND:"x11",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})
 }
 Object.assign(env,{OMP_EXECUTABLE:cli,PI_CODING_AGENT_DIR:join(root,"agent"),CODEX_HOME:join(root,"no-codex"),
   TEMP:tmp,TMP:tmp,TMPDIR:tmp,OMP538_ROOT:root})
 await writeFile(join(cfg,"settings.json"),JSON.stringify({ompExecutable:cli,sessionRoot:history,language:"en",
   desktopTheme:"dark",railMode:"expanded",recentWorkspaces:[project],lastWorkspace:project}),{flag:"wx"})
 let host,phase="attach",receipt
 try{
   host=windows?await winHost(root,env,binary):await linuxHost(root,env,binary)
   const wait=(tag,fn)=>bounded(tag,()=>host.apply(fn),12000)
   phase="render"
   const startup=await bounded("bootstrap",()=>host.apply(ready,normalize(project)),18000)
   const paths=Object.keys(dist).slice(1).map(s=>"/"+s).sort()
   ensure(startup.entry==="/assets/index-CRU9Em-2.js"&&JSON.stringify(startup.assets)===JSON.stringify(paths),"wrong production assets")
   phase="settings"
   await click(host,".topbar-settings",true)
   await wait("settings-focus",()=>document.hasFocus()&&document.querySelector(".settings-panel[role=dialog]")?.contains(document.activeElement)&&
     document.querySelector("#settings-title")?.textContent==="Settings"&&!!document.querySelector("#settings-tab-general[aria-selected=true]"))
   await click(host,".settings-header button")
   await wait("focus-restored",()=>document.hasFocus()&&!document.querySelector("[aria-modal=true],.terminal-tab")&&document.activeElement?.matches(".topbar-settings"))
   ensure(!(await readdir(log)).length,"premature terminal")
   phase="start"
   await click(host,".new-session-button")
   const pid=await bounded("one-PTY",async()=>{
     const all=await readdir(log)
     if(!all.length)return null
     ensure(all.length===1&&/^[1-9]\d{0,8}$/.test(all[0]),"unexpected PTY count")
     return Number(all[0])
   },15000)
   const single=async()=>ensure((await readdir(log)).join(",")===String(pid),"duplicate PTY attempt")
   const owner=async()=>{
     await single()
     if(windows)ensure(PS("$p=Get-CimInstance Win32_Process -Filter 'ProcessId="+pid+
       "'; if ($p -and $p.ParentProcessId -eq "+host.pid+
       " -and $p.ExecutablePath -ieq [IO.Path]::Combine($env:OMP538_ROOT,'receiver.exe')){'owned'}",env)==="owned","unowned ConPTY")
     else ensure(await realpath("/proc/"+pid+"/cwd")===project&&
       (await readFile("/proc/"+pid+"/status","utf8")).match(/^PPid:\s+(\d+)/m)?.[1]===String(host.pid),"unowned Unix PTY")
   }
   const sample=async()=>{
     await single()
     const s=readGrid(await readFile(join(log,String(pid)),"ascii"),host.pid)
     if(!s)return null
     const f=await host.apply(frame,pid)
     return f&&s.cols===f.cols&&s.rows===f.rows?{...s,...f}:null
   }
   const settle=(tag,accept)=>bounded(tag,async()=>{
     const a=await sample()
     if(!a||!accept(a))return null
     await pause(280)
     const b=await sample()
     return JSON.stringify(a)===JSON.stringify(b)?b:null
   },16000)
   const first=await settle("UTF8-output",()=>true)
   await owner()
   phase="resize"
   await host.resize(...(first.width>1210?[1070,710]:[1430,865]))
   const second=await settle("same-PTY-resize",b=>resized(first,b))
   await owner()
   phase="exit"
   await writeFile(join(root,"end"),"",{flag:"wx"})
   await wait("successful-exit",()=>document.querySelector(".terminal-tab.is-exited > button:first-child")
     ?.getAttribute("aria-label")?.includes("Process completed successfully"))
   if(windows)ensure(PS("if (!(Get-CimInstance Win32_Process -Filter 'ProcessId="+pid+"')){'gone'}",env)==="gone","ConPTY still alive")
   else await bounded("Unix-child-gone",()=>absent("/proc/"+pid))
   phase="close"
   await click(host,".terminal-tab.is-exited .tab-close")
   await bounded("overview-return",()=>host.apply(ready,normalize(project)))
   await pause(350)
   ensure(await host.apply(ready,normalize(project)),"overview did not settle")
   await single()
   const dimensions=q=>[q.width,q.height,q.cols,q.rows]
   receipt={head,tree,sha,engine:host.engine,entry:startup.entry,focusRestored:true,utf8:true,
     first:dimensions(first),second:dimensions(second),sameChild:true,exited:true,closed:true,syntheticCli:true}
 }catch(e){
   console.error("INCOMPLETE_538",phase,/^[-\w .]+$/.test(e?.message??"")?e.message.slice(0,100):"guard failed")
   throw new Error("native route incomplete")
 }finally{
   await writeFile(join(root,"end"),"",{flag:"wx"}).catch(()=>{})
   if(host)await host.close()
 }
 ensure(receipt,"missing result")
 console.log("NATIVE_DIST_538_PASS",JSON.stringify(receipt))
}
if(import.meta.main)
 run().catch(()=>{console.error("NATIVE_DIST_538_NOT_ACCEPTED");process.exitCode=1})
