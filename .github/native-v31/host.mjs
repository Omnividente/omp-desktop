// Owned native I/O only; failure to observe expected preconditions is not a pass.
import {spawn,execFileSync} from "node:child_process"
import {readFile,readlink,readdir,realpath} from "node:fs/promises"
import {createServer} from "node:net"
import {basename,isAbsolute,join} from "node:path"
import {installProbe} from "./observe.mjs"

export const windows=process.platform==="win32"
export const pause=ms=>new Promise(r=>setTimeout(r,ms))
export function ensure(ok, code){if(!ok)throw new Error(code)}
const localhost="127.0.0.1"
const commands={end:"End",enter:"Return",tab:"Tab",space:"space","shift-tab":"shift+Tab","ctrl-n":"ctrl+n"}
export const bounded=async (name,fn,ms=8000)=>{
  const limit=Date.now()+ms
  do{
    const v=await fn()
    if(v)return v
    await pause(70)
  }while(Date.now()<limit)
  throw new Error("Unmet-"+name)
}
export const guardReason=(args,rc,stderr)=>args[0]==="--control"&&rc===31?
  /^Owned guard: ([-A-Za-z0-9 ]{2,64})$/.exec(stderr?.trim()??"")?.[1]:undefined
function ownedCmd(file,args,env,limit=8000){
  try{return execFileSync(file,args,
    {stdio:["ignore","pipe","pipe"],encoding:"utf8",timeout:limit,windowsHide:true,env}).trim()}
  catch(error){
    const reason=guardReason(args,error.status,error.stderr)
    if(reason)throw new Error(reason)
    throw error
  }
}
export function PS(script,env){
  const pwsh=process.env.OMP_PROOF_WINDOWS_PWSH
  ensure(windows&&isAbsolute(pwsh??"")&&basename(pwsh).toLowerCase()==="pwsh.exe","missing verified Windows shell")
  return ownedCmd(pwsh,["-NoLogo","-NoProfile","-NonInteractive","-Command",
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"+script],
    env,15000)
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
function ownedPage(href){
  const u=new URL(href)
  return u.origin==="http://tauri.localhost" && ["/","/index.html"].includes(u.pathname)&&!u.search&&!u.hash
}
function track(child) {child.once("error",()=>{});return child}
function alive(child){return child?.pid && child.exitCode===null && child.signalCode===null}
export function stop(child){
  if(alive(child)){try{child.kill()}catch{}}
}
export async function ownedSink(child,root){
  return bounded("Windows-owned-focus-sink",async()=>{
    ensure(alive(child),"inert window quit")
    const row=await readFile(join(root,"inert-ready"),"ascii").catch(()=>null)
    const m=/^([1-9][0-9]{0,9}):([1-9][0-9]{0,18})$/.exec(row??"")
    if(!m)return false
    ensure(m[1]===String(child.pid),"wrong owned sink receipt")
    return {row,args:action=>{
      ensure(alive(child),"inert window quit")
      return ["--control",m[1],action,m[2]]
    }}
  })
}
export async function requireEmptySink(root){
  const fresh=await readFile(join(root,"inert-release")).then(()=>false,e=>e.code==="ENOENT")
  ensure(fresh,"unexpected stale release receipt")
}
export async function confirmRelease(child,root,expected){
  return bounded("owned-received-main-Return-up",async()=>{
    ensure(alive(child),"inert window quit before release")
    return await readFile(join(root,"inert-release"),"ascii").catch(()=>null)===expected
  },2500)
}
function downBit(state){
  ensure(state==="up"||state==="down","invalid native Return state")
  return state==="down"
}
export async function winHost(root,env,exe){
  const port=await freePort()
  const url="http://"+localhost+":"+port
  let child,socket,inert
  let id=0
  const queue=new Map()
  try{
    child=track(spawn(exe,[],{cwd:root,env:{...env,WEBVIEW2_USER_DATA_FOLDER:join(root,"wv-data"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--disable-background-networking --disable-component-update --force-device-scale-factor=1 --remote-debugging-port="+port},
      stdio:"ignore"}))
    const pid=child.pid
    ensure(Number.isSafeInteger(pid)&&pid>0,"no owned Windows client")
    await bounded("Windows-CDP-listener-ownership",()=>{
      ensure(alive(child),"Windows-app-exited-before-CDP")
      return PS(
        "$c=@(Get-NetTCPConnection -State Listen -LocalPort "+port+" -ErrorAction SilentlyContinue);"+
        "if (!$c) {return}; foreach ($row in $c) {"+
        "if ($row.LocalAddress -notin @('127.0.0.1','::1')){throw 'Wrong CDP binding'};"+
        "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$row.OwningProcess);"+
        "if ($p.Name -ine 'msedgewebview2.exe') {throw 'Not WebView2'};"+
        "for($n=0;$p -and $p.ProcessId -ne "+pid+" -and $n -lt 20;$n++){"+
        "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.ParentProcessId) };"+
        "if (!$p -or $p.ProcessId -ne "+pid+") {throw 'Unowned CDP'} }; 'owned'",env)==="owned"
    },90000)
    const page=await bounded("Windows-CDP-bundled-page",async()=>{
      const rows=await tryFetch(url+"/json/list")
      if(!Array.isArray(rows))return false
      const matches=rows.filter(x=>x.type==="page"&&x.title==="OMP Desktop"&&ownedPage(x.url))
      ensure(matches.length<=1,"multiple CDP targets")
      return matches[0]
    },35000)
    const ws=new URL(page.webSocketDebuggerUrl)
    ensure(ws.protocol==="ws:"&&[localhost,"localhost","[::1]"].includes(ws.hostname)&&
      Number(ws.port)===port&&/^\/devtools\/page\/[-\w]+$/.test(ws.pathname),"unowned CDP socket")
    socket=new WebSocket(ws)
    socket.addEventListener("message",e=>{
      const x=JSON.parse(String(e.data)), row=queue.get(x.id)
      if(!row)return
      queue.delete(x.id);clearTimeout(row.timer)
      if(x.error)row.fail(new Error("Native-observation-CDP-"+row.method))
      else row.ok(x.result)
    })
    await new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(new Error("CDP did not open")),5000)
      socket.addEventListener("open",()=>{clearTimeout(timer);ok()},{once:true})
      socket.addEventListener("error",()=>{clearTimeout(timer);fail(new Error("No owned CDP"))},{once:true})
    })
    function send(method,params={}){
      return new Promise((ok,fail)=>{
        const n=++id
        const timer=setTimeout(()=>{queue.delete(n);fail(new Error("CDP timeout "+method))},6000)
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
    const engine=(await send("Browser.getVersion")).product
    ensure(/^Edg\//.test(engine) || /^Chrome\//.test(engine),"unexpected WebView2 version label")
    ensure(await eval_(()=>location.protocol==="http:"&&location.hostname==="tauri.localhost"),"unexpected WebView origin")
    console.log("NATIVE_V31_WINDOWS_CDP_READY",JSON.stringify({engine,ownedLoopback:true}))
    inert=track(spawn(join(root,"omp-receiver.exe"),["--inert"],{env,cwd:root,stdio:"ignore"}))
    const control=(...args)=>ownedCmd(join(root,"omp-receiver.exe"),
      ["--control",String(pid),...args.map(String)],env)
    const sink=await ownedSink(inert,root)
    const inertControl=action=>ownedCmd(join(root,"omp-receiver.exe"),sink.args(action),env)
    return {pid,engine:"WebView2 "+engine,apply:eval_,
      activate:(modal=false)=>control(modal?"activate-modal":"activate-app"),
      returnDown:()=>downBit(control("return-state")),
      away:()=>inertControl("activate-inert"),
      releaseAway:async()=>{
        await requireEmptySink(root)
        inertControl("release-inert")
        return confirmRelease(inert,root,sink.row)
      },
      rect:(w,h)=>control("size",w,h),
      click:pt=>control("click",...pt.physical),wheel:pt=>control("wheel",...pt.physical),
      key:k=>control(k==="shift-tab"||k==="ctrl-n"?k:"press",k),down:()=>control("down","enter"),
      up:()=>control("up","enter"),draft:()=>control("draft"),
      close:()=>{socket.close();stop(inert);stop(child)}}
  } catch (e){if(socket?.readyState===WebSocket.OPEN)socket.close();stop(inert);stop(child);throw e}
}

export async function linuxHost(root,env,exe,inertScript) {
  const xProof=(...args)=>ownedCmd("/usr/bin/python3",[inertScript,...args.map(String)],env,4000)
  ensure(xProof("--check-display")==="owned","unowned Linux proof display")
  const port=await freePort()
  const wd="http://"+localhost+":"+port
  const driver=track(spawn("/usr/bin/WebKitWebDriver",
    ["--host=127.0.0.1","--port="+port],{cwd:root,env:{...env,TAURI_AUTOMATION:"true",TAURI_WEBVIEW_AUTOMATION:"true"},stdio:"ignore"}))
  let session,inert,appPid,wid
  const x=(...args)=>ownedCmd("/usr/bin/xdotool",args.map(String),env)
  try {
    // Refuse to drive a listener that did not come from this launch.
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
    const response=await tryFetch(wd+"/session",{capabilities:{alwaysMatch:{
      "webkitgtk:browserOptions":{binary:exe,args:[]}
    }}},"POST")
    session=response?.value?.sessionId
    ensure(typeof session==="string"&&/^[\w-]{4,80}$/.test(session),"No genuine WebKitGTK session")
    const prefix=wd+"/session/"+session
    const apply=async(fn,arg)=>{
      const p=await tryFetch(prefix+"/execute/sync",
        {script:"return ("+fn.toString()+")(arguments[0]);",args:[arg??null]},"POST")
      ensure(p && "value" in p,"WebKitGTK execute contract unavailable")
      return p.value
    }
    const cap=response.value.capabilities
    ensure(cap?.browserName==="wry"&&cap.browserVersion==="0.58.2","wrong WebKitGTK capabilities")
    await bounded("Linux-native-page",async()=>{
      return await apply(()=>document.title==="OMP Desktop"&&location.protocol==="tauri:"&&location.hostname==="localhost")
    },12000)
    const top=await bounded("Linux-owned-client-pid",async()=>{
      const ps=ownedCmd("/bin/ps",["-eo","pid=,ppid="],env).split("\n").map(x=>x.trim().split(/\s+/).map(Number))
      for(const [pid,p] of ps){
        if(p===driver.pid && await realpath("/proc/"+pid+"/exe").catch(()=>null)===exe)return pid
      }
      return false
    },5000)
    appPid=top
    const maps=await readFile("/proc/"+top+"/maps","utf8")
    ensure(/libwebkit2gtk-4\.1\.so\./.test(maps),"owned executable did not load WebKitGTK")
    const gtkVersion=ownedCmd("/usr/bin/dpkg-query",["-W","-f=${Version}","libwebkit2gtk-4.1-0"],env)
    ensure(gtkVersion==="2.52.6-0ubuntu0.24.04.2","different WebKitGTK engine")
    const candidates=x("search","--all","--onlyvisible","--pid",top,"--name","^OMP Desktop$").split(/\r?\n/).filter(Boolean)
    ensure(candidates.length===1&&/^\d+$/.test(candidates[0])&&x("getwindowpid",candidates[0])===String(top),"unowned Linux client window")
    wid=candidates[0]
    inert=track(spawn("/usr/bin/python3",[inertScript],{env,cwd:root,stdio:"ignore"}))
    const inertWindow=await bounded("Linux-owned-focus-sink",async()=>{
      ensure(alive(inert),"inert window quit")
      const n=await readFile(join(root,"inert-ready"),"ascii").catch(()=>null)
      return /^\d+$/.test(n??"")&&x("getwindowpid",n)===String(inert.pid)&&n
    })
    const guard=()=>ensure(x("getactivewindow")===wid,"Linux input foreground changed")
    const pick=(pt,wheel)=>{
      guard()
      const a=ownedCmd("/usr/bin/xwininfo",["-id",wid],env)
      const xy=["X","Y"].map(axis=>Number(a.match(new RegExp("Absolute upper-left "+axis+":\\s+(-?\\d+)"))?.[1]))
      ensure(xy.every(Number.isSafeInteger),"Linux native coordinates")
      x("mousemove",xy[0]+pt.physical[0],xy[1]+pt.physical[1])
      guard()
      if(wheel)x("click","--repeat","10","4")
      else x("click","1")
    }
    const owned={app:{xid:wid,pid:appPid},sink:{xid:inertWindow,pid:inert.pid}}
    const focusStateOrNull=role=>{
      const target=owned[role]
      ensure(target&&(role==="app"?alive(driver):alive(inert)),"unowned X11 witness client")
      const {xid,pid}=target
      if(x("getactivewindow")!==xid)return null
      ensure(x("getwindowpid",xid)===String(pid),"X11 foreground client PID changed")
      const state=xProof("--input-state",xid)
      if(state==="other"||x("getactivewindow")!==xid)return null
      const info=/^([0-9]{1,3}):(down|up)$/.exec(state)
      ensure(info&&Number(info[1])>=8&&Number(info[1])<=255,"invalid X11 Return state")
      ensure(x("getwindowpid",xid)===String(pid),"X11 input client PID changed")
      return {role,xid:Number(xid),pid,keycode:Number(info[1]),returnDown:downBit(info[2])}
    }
    const focusState=role=>{
      const snapshot=focusStateOrNull(role)
      ensure(snapshot,"X11 active window and input owner disagree")
      return snapshot
    }
    const settledOwner=role=>bounded("actual Linux input owner",()=>focusStateOrNull(role),2500)
    const sinkGuard=()=>ensure(alive(inert)&&x("getactivewindow")===inertWindow&&x("getwindowpid",inertWindow)===String(inert.pid),
      "Linux outside release lost its owned foreground")
    return {pid:appPid,engine:"WebKitGTK "+gtkVersion+" via wry "+cap.browserVersion,apply,focusState,
      activate:async()=>{
        ensure(x("getwindowpid",wid)===String(appPid),"unowned Linux activation target")
        x("windowactivate","--sync",wid);guard();await settledOwner("app")
      },
      away:async()=>{
        ensure(alive(inert)&&x("getwindowpid",inertWindow)===String(inert.pid),"unowned inert window")
        x("windowactivate","--sync",inertWindow);sinkGuard();await settledOwner("sink")
      },
      returnDown:()=>focusState("app").returnDown,
      releaseAway:async()=>{
        await requireEmptySink(root)
        const before=focusState("sink")
        ensure(before.returnDown,"missing Linux held Return")
        sinkGuard();x("keyup","Return")
        await confirmRelease(inert,root,before.pid+":"+before.xid+":"+before.keycode)
        const after=focusState("sink")
        ensure(after.keycode===before.keycode&&!after.returnDown,"Linux Return release not confirmed")
        console.log("NATIVE_V31_X11_SINK_KEYUP",JSON.stringify({
          pid:before.pid,xid:before.xid,keycode:before.keycode,beforeDown:true,afterDown:false
        }))
        return true
      },
      rect:async(w,h)=>{const a=await tryFetch(prefix+"/window/rect",{width:w,height:h,x:30,y:85},"POST");ensure(a?.value,"Linux native resize")},
      click:pt=>pick(pt,false),wheel:pt=>pick(pt,true),
      key:k=>{guard();x("key",commands[k]??k)},
      down:()=>{guard();x("keydown","Return")},up:()=>{guard();x("keyup","Return")},
      draft:()=>{guard();x("type","--","v3-draft")},
      filterText:()=>{
        ensure(!focusState("app").returnDown,"not safe to type while Return is held")
        guard();x("type","--","gammaunique")
      },
      chooserPng:async()=>{
        const before=focusState("app")
        ensure(!before.returnDown,"capture called while Return is held")
        const found=await tryFetch(prefix+"/element",{using:"css selector",value:".project-switcher"},"POST")
        const eid=found?.value?.["element-6066-11e4-a52e-4f735466cecf"]
        if(typeof eid!=="string"||!/^[-\w]{1,120}$/.test(eid))return null
        const packet=(await tryFetch(prefix+"/element/"+eid+"/screenshot"))?.value
        if(typeof packet!=="string"||packet.length>180000)return null
        const png=Buffer.from(packet,"base64")
        ensure(png.length>24&&png.toString("base64")===packet&&
          png.subarray(0,8).toString("hex")==="89504e470d0a1a0a"&&
          png.subarray(12,16).toString()==="IHDR"&&png.readUInt32BE(16)>=100&&
          png.readUInt32BE(16)<=1100&&png.readUInt32BE(20)>=64&&png.readUInt32BE(20)<=750,
          "unexpected owned chooser crop")
        const after=focusState("app")
        ensure(JSON.stringify(before)===JSON.stringify(after),"owned chooser changed during capture")
        return png
      },
      close:async()=>{
        if(session)await tryFetch(prefix,undefined,"DELETE")
        stop(inert);stop(driver)
      }}
  } catch (e){
    if(session)await tryFetch(wd+"/session/"+session,undefined,"DELETE")
    stop(inert);stop(driver);throw e
  }
}
export async function observe(host){
  ensure(await host.apply(installProbe)===true,"Unable to bind passive app observer")
  return {
    snapshot:()=>host.apply(()=>window.__ompNative31.snapshot()),
    events:()=>host.apply(()=>window.__ompNative31.events),
    grid:()=>host.apply(()=>window.__ompNative31.grid),
    bind:()=>host.apply(()=>window.__ompNative31.bind()),
    hit:(s,path)=>host.apply(([selector,p])=>window.__ompNative31.hit(selector,p),[s,path])
  }
}
