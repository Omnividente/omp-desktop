// Owned WebView2 CDP or WebKitGTK WebDriver. No keyboard helper, IPC mocks or dev server.
import {spawn,execFileSync} from "node:child_process"
import {readFile,readlink,readdir,realpath} from "node:fs/promises"
import {lstatSync,realpathSync} from "node:fs"
import {digest} from "./gate.mjs"
import {createServer} from "node:net"
import {join,win32} from "node:path"

export const windows=process.platform==="win32"
export const pause=ms=>new Promise(r=>setTimeout(r,ms))
class ProofGuard extends Error {
  constructor(check,kind="guard") { super(check); this.kind=kind }
}
export class ProofFailure extends Error {
  constructor(phase,cause) { super(phase,{cause}); this.phase=phase }
}
export function ensure(ok,check){if(!ok)throw new ProofGuard(check)}

const faultCodes=new Map([
  ["ETIMEDOUT","command-timeout"],["ENOENT","missing"],["ENOTDIR","missing"],
  ["EEXIST","conflict"],["EACCES","permission"],["EPERM","permission"],
  ["ENOSPC","io"],["EIO","io"],["EBUSY","io"],["EPIPE","io"],
  ["EADDRINUSE","loopback-conflict"],["ENOBUFS","command-output-limit"],
  ["ERR_INVALID_ARG_TYPE","invalid-argument"],["ERR_INVALID_ARG_VALUE","invalid-argument"],
  ["ERR_ASSERTION","assertion"],
])
// Never emit Error.message, stdout, stderr, paths, command arguments, or stack
// from external tools. Only ProofGuard messages are created by this fixture.
export function failureRows(error,phase){
  if(error instanceof AggregateError)return error.errors.flatMap(e=>failureRows(e,phase))
  if(error instanceof ProofFailure)return failureRows(error.cause,error.phase)
  if(error instanceof ProofGuard)return [{
    phase,kind:error.kind,check:/^[-\w .:#>[\]=]{1,120}$/.test(error.message)?error.message:"check"
  }]
  if(faultCodes.has(error?.code))return [{phase,kind:faultCodes.get(error.code)}]
  if(error instanceof SyntaxError)return [{phase,kind:"parse"}]
  if(Number.isInteger(error?.status)&&error.status!==0)return [{phase,kind:"command-exit",status:error.status}]
  if(["SIGTERM","SIGKILL","SIGINT"].includes(error?.signal))return [{phase,kind:"command-signal",signal:error.signal}]
  return [{phase,kind:"unexpected"}]
}
export async function finish(primary,steps){
  const errors=primary?[primary]:[]
  for(const [phase,action] of steps){
    try{await action()}catch(error){errors.push(new ProofFailure("cleanup-"+phase,error))}
  }
  if(errors.length===1)throw errors[0]
  if(errors.length)throw new AggregateError(errors)
}
const localhost="127.0.0.1"
export const bounded=async (name,fn,ms=8000)=>{
  const limit=Date.now()+ms
  do{
    const v=await fn()
    if(v)return v
    await pause(70)
  }while(Date.now()<limit)
  throw new ProofGuard(name,"wait-expired")
}
const ownedCmd=(file,args,env,limit=8000)=>execFileSync(file,args,
  {stdio:["ignore","pipe","pipe"],encoding:"utf8",timeout:limit,windowsHide:true,env}).trim()
const shellFlags=Object.freeze(["-NoLogo","-NoProfile","-NonInteractive","-Command"])
const shellPrefix="$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
const pathKey=p=>p.toLowerCase()
export function fullyQualifiedWinPath(p){
  return typeof p==="string"&&/^[a-z]:\\[^\\/]/i.test(p)&&
    !/[<>:"/|?*\x00-\x1f]/.test(p.slice(2))&&win32.normalize(p)===p
}
export function admitWindowsQuery(e,inspect={
  regular:p=>lstatSync(p).isFile(),real:p=>realpathSync.native(p),digest,
},call=ownedCmd){
  // The workflow fills these only from its own running, installed 64-bit pwsh 7.
  const path=e.OMP538_PWSH,hash=e.OMP538_PWSH_SHA256,session=e.OMP538_PWSH_SESSION
  ensure(fullyQualifiedWinPath(e.ProgramFiles)&&fullyQualifiedWinPath(path),"unverified PowerShell path")
  const expected=win32.join(e.ProgramFiles,"PowerShell","7","pwsh.exe")
  ensure(pathKey(path)===pathKey(expected),"unsupported PowerShell path")
  ensure(/^[a-f0-9]{64}$/.test(hash??"")&&/^[1-9]\d{0,8}$/.test(session??""),"missing PowerShell attestation")
  ensure(inspect.regular(path),"non regular PowerShell executable")
  const actual=inspect.real(path)
  ensure(fullyQualifiedWinPath(actual)&&pathKey(actual)===pathKey(expected),"unowned resolved PowerShell executable")
  ensure(inspect.digest(actual)===hash,"PowerShell executable digest changed")
  return {session:Number(session),query:(script,env)=>
    call(actual,[...shellFlags,shellPrefix+script],env,12000)}
}
export async function winQueryControl(query,env,session){
  ensure(Number.isSafeInteger(session)&&session>0,"missing owned Windows session")
  const server=createServer(socket=>socket.destroy())
  let primary, listening=false
  try{
    await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,localhost,ok)})
    listening=true
    const port=server.address().port
    ensure(Number.isSafeInteger(port)&&port>0&&port<=65535,"invalid owned loopback port")
    const pid=process.pid
    const cmd="$rows=@(Get-NetTCPConnection -State Listen -LocalPort "+port+");"+
      "if($rows.Count -ne 1 -or $rows[0].LocalAddress -ne '127.0.0.1' -or "+
      "$rows[0].OwningProcess -ne "+pid+"){throw 'Wrong loopback owner'};"+
      "$p=Get-CimInstance Win32_Process -Filter 'ProcessId="+pid+"';"+
      "if($p.ProcessId -ne "+pid+" -or $p.SessionId -ne "+session+"){throw 'Wrong CIM owner or session'}; 'owned'"
    ensure(query(cmd,env)==="owned","owned TCP and CIM preflight failed")
  }catch(e){primary=e}
  await finish(primary,[["win-preflight-loopback",async()=>{
    if(listening)await new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()))
  }]])
}
async function freePort(){
  const s=createServer()
  await new Promise((ok,fail)=>{s.once("error",fail);s.listen(0,localhost,ok)})
  const p=s.address().port
  await new Promise((ok,fail)=>s.close(e=>e?fail(e):ok()))
  return p
}
async function tryFetch(url,object,verb="GET"){
  try {
    const res=await fetch(url,{method:verb,redirect:"error",signal:AbortSignal.timeout(6000),
      headers:{"content-type":"application/json"},body:object===undefined?undefined:JSON.stringify(object)})
    if(!res.ok)return false
    const text=await res.text()
    ensure(text.length<200000,"observer response too large")
    return JSON.parse(text)
  } catch(e) { if(e.message==="observer response too large")throw e; return false }
}
export function ownedPage(href){
  const u=new URL(href)
  return !u.username&&!u.password&&u.origin==="http://tauri.localhost" && ["/","/index.html"].includes(u.pathname)&&!u.search&&!u.hash
}
function started(child){
  return new Promise((ok,fail)=>{child.once("spawn",ok);child.once("error",fail)})
}
function alive(child){return child?.pid && child.exitCode===null && child.signalCode===null}
async function stop(child){
  if(!alive(child))return
  ensure(child.kill()||!alive(child),"owned stop rejected")
  await bounded("owned-process-exit",()=>!alive(child),4000)
}
export async function winHost(root,env,exe,mark,query){
  mark("attach-win-loopback")
  const port=await freePort()
  const url="http://"+localhost+":"+port
  let child,socket
  let id=0
  const queue=new Map()
  const clean=[
    ["win-cdp-socket",()=>{if(socket?.readyState===WebSocket.OPEN)socket.close()}],
    ["win-client",()=>stop(child)],
  ]
  try{
    mark("attach-win-spawn")
    child=spawn(exe,[],{cwd:root,env:{...env,WEBVIEW2_USER_DATA_FOLDER:join(root,"wv-data"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--disable-background-networking --disable-component-update --force-device-scale-factor=1 --remote-debugging-port="+port},
      stdio:"ignore"})
    await started(child)
    const pid=child.pid
    ensure(Number.isSafeInteger(pid)&&pid>0,"no owned Windows client")
    mark("attach-win-listener-ownership")
    await bounded("Windows-CDP-listener-ownership",()=>{
      ensure(alive(child),"Windows-app-exited-before-CDP")
      return query(
        "$c=@(Get-NetTCPConnection -State Listen -LocalPort "+port+" -ErrorAction SilentlyContinue);"+
        "if (!$c) {return}; foreach ($row in $c) {"+
        "if ($row.LocalAddress -notin @('127.0.0.1','::1')){throw 'Wrong CDP binding'};"+
        "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$row.OwningProcess);"+
        "if ($p.Name -ine 'msedgewebview2.exe') {throw 'Not WebView2'};"+
        "for($n=0;$p -and $p.ProcessId -ne "+pid+" -and $n -lt 20;$n++){"+
        "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.ParentProcessId) };"+
        "if (!$p -or $p.ProcessId -ne "+pid+") {throw 'Unowned CDP'} }; 'owned'",env)==="owned"
    },90000)
    mark("attach-win-bundled-page")
    const page=await bounded("Windows-CDP-bundled-page",async()=>{
      const rows=await tryFetch(url+"/json/list")
      if(!Array.isArray(rows))return false
      const matches=rows.filter(x=>x.type==="page"&&x.title==="OMP Desktop"&&ownedPage(x.url))
      ensure(matches.length<=1,"multiple CDP targets")
      return matches[0]
    },35000)
    mark("attach-win-cdp-handshake")
    const ws=new URL(page.webSocketDebuggerUrl)
    ensure(ws.protocol==="ws:"&&!ws.username&&!ws.password&&!ws.search&&!ws.hash&&[localhost,"localhost","[::1]"].includes(ws.hostname)&&
      Number(ws.port)===port&&/^\/devtools\/page\/[-\w]+$/.test(ws.pathname),"unowned CDP socket")
    socket=new WebSocket(ws)
    socket.addEventListener("message",e=>{
      const x=JSON.parse(String(e.data)), row=queue.get(x.id)
      if(!row)return
      queue.delete(x.id);clearTimeout(row.timer)
      if(x.error)row.fail(new ProofGuard("Native-observation-CDP-"+row.method))
      else row.ok(x.result)
    })
    await new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(new ProofGuard("CDP did not open","wait-expired")),5000)
      socket.addEventListener("open",()=>{clearTimeout(timer);ok()},{once:true})
      socket.addEventListener("error",()=>{clearTimeout(timer);fail(new ProofGuard("No owned CDP"))},{once:true})
    })
    function send(method,params={}){
      return new Promise((ok,fail)=>{
        const n=++id
        const timer=setTimeout(()=>{queue.delete(n);fail(new ProofGuard("CDP timeout "+method,"wait-expired"))},6000)
        queue.set(n,{ok,fail,timer,method})
        socket.send(JSON.stringify({id:n,method,params}))
      })
    }
    const eval_=async (fn,arg)=>{
      const js="("+fn.toString()+")("+JSON.stringify(arg)+")"
      const result=await send("Runtime.evaluate",{expression:js,returnByValue:true})
      ensure(!result.exceptionDetails,"owned WebView evaluation failed")
      return result.result.value
    }
    mark("attach-win-engine-origin")
    const engine=(await send("Browser.getVersion")).product
    ensure(/^Edg\//.test(engine) || /^Chrome\//.test(engine),"unexpected WebView2 version label")
    ensure(await eval_(()=>location.protocol==="http:"&&location.hostname==="tauri.localhost"),"unexpected WebView origin")
    const setWindow=(w,h)=>ownedCmd(join(root,"receiver.exe"),
      ["--window",String(pid),String(w),String(h)],env)
    mark("attach-win-window")
    setWindow(0,0)
    await send("Page.bringToFront")
    return {pid,engine:"WebView2 "+engine,apply:eval_,resize:setWindow,
      click:async (_selector,{x,y})=>{
        await send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y})
        for(const type of ["mousePressed","mouseReleased"])
          await send("Input.dispatchMouseEvent",{type,x,y,button:"left",clickCount:1,
            buttons:type==="mousePressed"?1:0})
      },
      close:()=>finish(null,clean)}
  } catch(e){await finish(e,clean)}
}

export async function linuxHost(root,env,exe,mark) {
  mark("attach-linux-loopback")
  const port=await freePort()
  const wd="http://"+localhost+":"+port
  mark("attach-linux-spawn")
  const driver=spawn("/usr/bin/WebKitWebDriver",
    ["--host=127.0.0.1","--port="+port],{cwd:root,env:{...env,TAURI_AUTOMATION:"true",TAURI_WEBVIEW_AUTOMATION:"true"},stdio:"ignore"})
  let session
  const clean=[
    ["linux-webdriver-session",async()=>{
      if(session)ensure((await tryFetch(wd+"/session/"+session,undefined,"DELETE"))?.value===null,
        "WebKitGTK session deletion was not acknowledged")
    }],
    ["linux-webdriver-process",()=>stop(driver)],
  ]
  const x=(...args)=>ownedCmd("/usr/bin/xdotool",args.map(String),env)
  try {
    await started(driver)
    // Refuse to drive a listener that did not come from this launch.
    mark("attach-linux-listener-ownership")
    await bounded("Linux-WebKitWebDriver",async()=>{
      ensure(alive(driver),"WebKitWebDriver exited")
      const rows=await readFile("/proc/net/tcp","utf8")
      const addr="0100007F:"+port.toString(16).toUpperCase().padStart(4,"0")
      const listener=rows.split("\n").map(x=>x.trim().split(/\s+/)).find(r=>r[1]===addr&&r[3]==="0A")
      if(!listener)return false
      const links=await readdir("/proc/"+driver.pid+"/fd")
      for(const f of links)
        if(await readlink("/proc/"+driver.pid+"/fd/"+f).catch(()=>null)==="socket:["+listener[9]+"]")
          return Boolean((await tryFetch(wd+"/status"))?.value)
      return false
    },12000)
    mark("attach-linux-webdriver-session")
    const response=await tryFetch(wd+"/session",{capabilities:{alwaysMatch:{
      "webkitgtk:browserOptions":{binary:exe,args:[]}
    }}},"POST")
    const id=response?.value?.sessionId
    ensure(typeof id==="string"&&/^[\w-]{4,80}$/.test(id),"No genuine WebKitGTK session")
    session=id
    const prefix=wd+"/session/"+session
    const apply=async(fn,arg)=>{
      const p=await tryFetch(prefix+"/execute/sync",
        {script:"return ("+fn.toString()+")(arguments[0]);",args:[arg??null]},"POST")
      ensure(p && "value" in p&&!p.value?.error,"WebKitGTK execute contract unavailable")
      return p.value
    }
    mark("attach-linux-engine-origin")
    const cap=response.value.capabilities
    ensure(cap?.browserName==="wry"&&cap.browserVersion==="0.58.2","wrong WebKitGTK capabilities")
    await bounded("Linux-native-page",async()=>{
      return await apply(()=>document.title==="OMP Desktop"&&location.protocol==="tauri:"&&location.hostname==="localhost")
    },12000)
    mark("attach-linux-client-ownership")
    const top=await bounded("Linux-owned-client-pid",async()=>{
      const ps=ownedCmd("/bin/ps",["-eo","pid=,ppid="],env).split("\n").map(x=>x.trim().split(/\s+/).map(Number))
      for(const [pid,p] of ps){
        if(p===driver.pid && await realpath("/proc/"+pid+"/exe").catch(()=>null)===exe)return pid
      }
      return false
    },5000)
    const maps=await readFile("/proc/"+top+"/maps","utf8")
    ensure(/libwebkit2gtk-4\.1\.so\./.test(maps),"owned executable did not load WebKitGTK")
    const gtkVersion=ownedCmd("/usr/bin/dpkg-query",["-W","-f=${Version}","libwebkit2gtk-4.1-0"],env)
    ensure(/^[-+\.\w:~]{2,100}$/.test(gtkVersion),"invalid platform engine identity")
    mark("attach-linux-window")
    const candidates=x("search","--all","--onlyvisible","--pid",top,"--name","^OMP Desktop$").split(/\r?\n/).filter(Boolean)
    ensure(candidates.length===1&&/^\d+$/.test(candidates[0])&&x("getwindowpid",candidates[0])===String(top),"unowned Linux client window")
    const wid=candidates[0]
    x("windowactivate","--sync",wid)
    ensure(x("getactivewindow")===wid,"Linux app not foreground")
    return {pid:top,engine:"WebKitGTK "+gtkVersion+" wry "+cap.browserVersion,apply,
      resize:async(width,height)=>{
        const r=await tryFetch(prefix+"/window/rect",{width,height,x:12,y:42},"POST")
        ensure(Number.isFinite(r?.value?.width),"WebKit resize failed")
      },
      click:async selector=>{
        const el=await tryFetch(prefix+"/element",{using:"css selector",value:selector},"POST")
        const id=el?.value?.["element-6066-11e4-a52e-4f735466cecf"]
        ensure(typeof id==="string"&&id.length>0&&id.length<200,"WebKit element not found")
        const r=await tryFetch(prefix+"/element/"+encodeURIComponent(id)+"/click",{},"POST")
        ensure(r?.value===null,"WebKit click failed")
      },
      close:()=>finish(null,clean)}
  } catch(e){await finish(e,clean)}
}
