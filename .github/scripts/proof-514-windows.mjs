import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const ps = (cmd, extra = {}) => execFileSync("powershell.exe", [
  "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop';" + cmd,
], { encoding: "utf8", env: { ...process.env, ...extra }, timeout: 18000 }).trim()
assert.equal(process.platform, "win32")
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
assert.equal(process.env.GITHUB_ACTIONS, "true")
const folders = JSON.parse(ps(`
[pscustomobject]@{
  roaming=[Environment]::GetFolderPath('ApplicationData')
  local=[Environment]::GetFolderPath('LocalApplicationData')
  home=[Environment]::GetFolderPath('UserProfile')
  interactive=[Environment]::UserInteractive
  session=(Get-Process -Id $PID).SessionId
} | ConvertTo-Json -Compress
`))
const same = (a,b) => a && b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
assert.ok(folders.interactive && folders.session > 0 &&
  same(folders.roaming, process.env.APPDATA) && same(folders.local, process.env.LOCALAPPDATA) &&
  same(folders.home, process.env.USERPROFILE), "KnownFolder preflight failed")
const identity = "com.ompdesk.desktop.terminalreview"
const root = await mkdtemp(path.join(process.env.RUNNER_TEMP, "omp-terminal-proof-"))
const project = path.join(root,"project")
const sessions = path.join(root,"sessions")
const agent = path.join(root,"agent")
const fixture = path.join(root,"omp-fixture.exe")
const configDir = path.join(folders.roaming,identity)
await Promise.all([project,sessions,agent,configDir].map(p=>mkdir(p)))
const source = path.join(root,"Fixture.cs")
await writeFile(source,`
using System;
using System.Threading;
public class Fixture {
 public static void Main(string[] args) {
  if (Array.IndexOf(args, "--version")>=0) { Console.WriteLine("19.5.1"); return; }
  if (Array.IndexOf(args, "--help")>=0) { Console.WriteLine("Synthetic fixture"); return; }
  if (Array.IndexOf(args, "--mode")>=0 || Array.IndexOf(args, "--list-models")>=0) { return; }
  for(int i=0;i<4200;i++) Console.WriteLine("TerminalSmoke-"+i.ToString("D4")+" abcdefghijklmnopqrstuvwxyz");
  for(int i=0;i<280;i++){ Thread.Sleep(500); Console.WriteLine("NewSyntheticLine-"+i.ToString("D3")); }
 }
}
`,{flag:"wx"})
ps("Add-Type -Path $env:SMOKE_SOURCE -OutputAssembly $env:SMOKE_FIXTURE -OutputType ConsoleApplication",{SMOKE_SOURCE:source,SMOKE_FIXTURE:fixture})
await writeFile(path.join(configDir,"settings.json"),JSON.stringify({
  ompExecutable:fixture,sessionRoot:sessions,language:"en",lastWorkspace:project,
  recentWorkspaces:[project],railMode:"expanded",
}),{flag:"wx"})
const exe = path.resolve("src-tauri/target/debug/omp-desktop.exe")
const compiled = await readFile(exe)
assert.ok(compiled.includes(Buffer.from(identity)), "Wrong executable identity")
console.log("binary-sha256",createHash("sha256").update(compiled).digest("hex"))
const port = await new Promise((ok,bad)=>{
  const s=createServer()
  s.on("error",bad)
  s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>ok(p))})
})
const child=spawn(exe,[],{cwd:root,windowsHide:false,stdio:"ignore",env:{
  ...process.env,PI_CODING_AGENT_DIR:agent,OMP_EXECUTABLE:fixture,
  WEBVIEW2_USER_DATA_FOLDER:path.join(root,"webview"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port,
}})
let ws
try {
  assert.ok(child.pid,"Application process did not start")
  let owned=false
  for(let i=0;i<14;i++){
    const check = ps(`
      $c=@(Get-NetTCPConnection -State Listen -LocalPort ([int]$env:SMOKE_PORT) -ErrorAction SilentlyContinue)
      if (!$c.Count) { 'WAIT'; exit }
      foreach ($r in $c) {
        if ($r.LocalAddress -notin @('127.0.0.1','::1')) { throw 'non-loopback listener' }
        $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.OwningProcess)
        if ($p.Name -ne 'msedgewebview2.exe') { throw 'unexpected listener executable' }
        for($n=0; $n -lt 15 -and $p -and $p.ProcessId -ne [int]$env:SMOKE_PID; $n++){
          $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p.ParentProcessId)
        }
        if (!$p -or $p.ProcessId -ne [int]$env:SMOKE_PID){ throw 'listener outside fixture tree' }
      }
      'OK'
    `,{SMOKE_PORT:String(port),SMOKE_PID:String(child.pid)})
    if(check==="OK"){owned=true;break;}
    if(child.exitCode!==null)break
    await sleep(350)
  }
  assert.ok(owned,"Isolated WebView2 listener did not start")
  let target
  for(let i=0;i<40;i++){
    const res=await fetch("http://127.0.0.1:"+port+"/json/list",{signal:AbortSignal.timeout(3000)})
    target=(await res.json()).find(t=>t.type==="page" && /tauri\.localhost|tauri:/i.test(t.url))
    if(target)break
    await sleep(250)
  }
  assert.ok(target,"No native Tauri target")
  const endpoint=new URL(target.webSocketDebuggerUrl)
  assert.equal(endpoint.hostname,"127.0.0.1")
  assert.equal(endpoint.port,String(port))
  ws=new WebSocket(endpoint)
  await new Promise((ok,bad)=>{ws.onopen=ok;ws.onerror=bad})
  let id=0
  const pending=new Map()
  ws.onmessage=e=>{
    const a=JSON.parse(e.data)
    if(!a.id||!pending.has(a.id))return
    const [ok,bad]=pending.get(a.id)
    pending.delete(a.id)
    if(a.error)bad(new Error(a.error.message));else ok(a.result)
  }
  const c=(method,params={})=>new Promise((ok,bad)=>{
    const n=++id
    pending.set(n,[ok,bad])
    ws.send(JSON.stringify({id:n,method,params}))
    setTimeout(()=>{if(pending.delete(n))bad(Error("CDP timeout "+method))},5000).unref()
  })
  const ev=async expression=>{
    const x=await c("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true})
    if(x.exceptionDetails)throw Error(x.exceptionDetails.exception?.description??x.exceptionDetails.text)
    return x.result.value
  }
  async function until(expression,message){
    for(let i=0;i<100;i++){const value=await ev(expression);if(value)return value;await sleep(220)}
    throw Error(message)
  }
  await until('!!document.querySelector(".app-shell")',"App did not bootstrap")
  const bootstrap=await ev('window.__TAURI_INTERNALS__.invoke("bootstrap",{}).then(b=>({root:b.settings?.sessionRoot,bin:b.settings?.ompExecutable,platform:b.runtime?.platform}))')
  assert.ok(same(bootstrap.root,sessions) && same(bootstrap.bin,fixture) && bootstrap.platform==="windows","Bootstrap outside synthetic fixture")
  console.log("native Windows bootstrap: OK")
  await until(`!![...document.querySelectorAll("button")].find(b=>!b.disabled&&b.getClientRects().length&&b.textContent.trim()==="New session")`,"New session control unavailable")
  await ev(`[...document.querySelectorAll("button")].find(b=>!b.disabled&&b.getClientRects().length&&b.textContent.trim()==="New session").click();true`)
  await until('!!document.querySelector(".terminal-view.is-active .xterm-screen")',"Synthetic PTY not mounted")
  await until('document.querySelector(".terminal-view.is-active .xterm-rows")?.textContent.includes("NewSyntheticLine-")',"PTY output not rendered")
  const box=await ev('document.querySelector(".terminal-view.is-active .xterm-screen").getBoundingClientRect().toJSON()')
  assert.ok(box.width>100 && box.height>120)
  const x=Math.round(box.left+110), y=Math.round(box.top+90)
  await c("Input.dispatchMouseEvent",{type:"mouseWheel",x,y,deltaX:0,deltaY:-1100})
  const count=await until('document.querySelector(".terminal-view.is-active .terminal-scroll-bottom span")?.textContent || null',"Live line counter missing")
  assert.match(count,/^\+?\d/)
  const top='document.querySelector(".terminal-view.is-active .xterm-rows > div")?.textContent?.trim()'
  const anchor=await until(top,"No top row")
  await ev(`(()=>{const b=document.createElement("button");b.disabled=true;b.id="proof-disabled-release";b.style.cssText="position:fixed;z-index:2147483647;left:${x-50}px;top:${box.top-22}px;width:100px;height:20px";document.body.appendChild(b);return true;})()`)
  const releaseY=Math.round(box.top-14)
  assert.equal(await ev(`document.elementFromPoint(${x},${releaseY})?.id`),"proof-disabled-release")
  const move=(px,py,buttons=0)=>c("Input.dispatchMouseEvent",{type:"mouseMoved",x:px,y:py,buttons})
  const button=(type,px,py)=>c("Input.dispatchMouseEvent",{type,x:px,y:py,button:"left",clickCount:1,buttons:type==="mousePressed"?1:0})
  await move(x,y);await button("mousePressed",x,y)
  for(let i=1;i<=9;i++)await move(x+i,Math.round(y+(releaseY-y)*i/9),1)
  await sleep(260)
  const held=await ev(top)
  assert.notEqual(held,anchor,"Intentional drag did not scroll")
  await button("mouseReleased",x+8,releaseY)
  const ended=await ev(top)
  await sleep(680)
  const released=await ev(top)
  await move(x,Math.round(box.bottom-4))
  await sleep(200)
  assert.equal(await ev(top),released,"Motion after release scrolled output")
  assert.equal(released,ended,"Scroll continued after button release")
  await ev('document.getElementById("proof-disabled-release").remove();document.querySelector(".terminal-view.is-active .terminal-scroll-bottom").click();true')
  await until('!document.querySelector(".terminal-view.is-active .terminal-scroll-bottom")',"Return from scrollback did not clear counter")
  console.log("native Windows: held drag, disabled release, subsequent motion, live-line counter, return to bottom: PASS",JSON.stringify({count}))
} finally {
  ws?.close()
  child.kill()
}
