// Standalone real WebKitGTK paint diagnostic for #620, NOT native acceptance.
import {spawn,execFileSync} from "node:child_process"
import {createServer} from "node:http"
import {once} from "node:events"
import {mkdtemp,mkdir,readFile,readdir,readlink,realpath,writeFile,stat} from "node:fs/promises"
import {join} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {createHash} from "node:crypto"
import {build} from "vite"
const H="274fdcd137aa1e19ae8b9d4489ebef925cf09737",T="16156fd24c99b9cb1970fead3a2fbec74051b76b",BR="refs/heads/dot/proof-live-effort-linux-diagnostics-v1-once"
const e=process.env,checked=(b,c)=>{if(!b)throw Error(c)}
const cmd=(file,args,opts={})=>execFileSync(file,args,{timeout:10000,encoding:"utf8",stdio:["ignore","pipe","ignore"],...opts}).trim()
const git=(...args)=>cmd("git",args)
checked(process.platform==="linux"&&e.GITHUB_ACTIONS==="true"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.RUNNER_OS==="Linux"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1","hosted-only")
checked(git("rev-parse","HEAD")===e.GITHUB_SHA&&git("show","-s","--format=%P","HEAD")===H&&git("rev-parse",H+"^{tree}")===T,"revision")
const root=await mkdtemp(join(await realpath(e.RUNNER_TEMP),"effort-paint-")),out=join(e.RUNNER_TEMP,"effort-select-paint")
await mkdir(out,{mode:0o700})
const r={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,scope:"standalone-webkit-paint-diagnostic",status:"running",captures:[],variants:[]}
const checkpoint=()=>writeFile(join(out,"paint-result.json"),JSON.stringify(r,null,2))
await checkpoint()
const labels={"":"Choose a fixed level",off:"Off",low:"Low",medium:"Medium",high:"High",xhigh:"Extra high"}
const fixed=["off","low","medium","high","xhigh"],variantNames=["baseline","stable-placeholder"]
let phase="fixture",server,driver,endpoint,pid,windowId,baseUrl,driverPort,driverInode=null
const hash=b=>createHash("sha256").update(b).digest("hex")
const until=async(code,probe,ms=12000)=>{
 const deadline=Date.now()+ms
 do{const v=await probe();if(v)return v;await delay(80)}while(Date.now()<deadline)
 throw Error(code)
}
const packageVersion=name=>cmd("dpkg-query",["-W","-f=${Version}",name])
const waitFrame=()=>post("/execute/async",{script:"const done=arguments[0];requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))",args:[]})
// Match the exact loopback LISTEN inode to an fd of our spawned driver
// before contacting it. Pin that inode and recheck throughout the session.
class DriverOwnershipFailure extends Error {}
const requireOwnership=(b,c)=>{if(!b)throw new DriverOwnershipFailure(c)}
function listenerInode(table,port){
 requireOwnership(Number.isInteger(port)&&port>0&&port<=65535,"webkit-listener-port")
 const hex=port.toString(16).padStart(4,"0").toUpperCase()
 const listeners=table.split("\n").map(row=>row.trim().split(/\s+/)).filter(row=>row[3]==="0A"&&row[1]?.endsWith(":"+hex))
 if(listeners.length===0)return null
 requireOwnership(listeners.length===1&&listeners[0][1]==="0100007F:"+hex,"webkit-listener-address")
 const inode=listeners[0][9]
 requireOwnership(/^[1-9]\d*$/.test(inode??""),"webkit-listener-inode")
 return inode
}
async function proveDriverListener(allowMissing=false){
 requireOwnership(driver&&Number.isSafeInteger(driver.pid)&&driver.pid>0&&driver.exitCode===null&&driver.signalCode===null,"webkit-driver-exit")
 let inode
 try{inode=listenerInode(await readFile("/proc/net/tcp","utf8"),driverPort)}
 catch(error){if(error instanceof DriverOwnershipFailure)throw error;throw new DriverOwnershipFailure("webkit-listener-unavailable")}
 if(inode===null){
  requireOwnership(allowMissing&&driverInode===null,"webkit-listener-missing")
  return false
 }
 requireOwnership(driverInode===null||driverInode===inode,"webkit-listener-changed")
 const proc="/proc/"+driver.pid+"/fd";let owned=false
 try{
  for(const fd of await readdir(proc)){
   const target=await readlink(proc+"/"+fd).catch(()=>null)
   if(target==="socket:["+inode+"]"){owned=true;break}
  }
 }catch{throw new DriverOwnershipFailure("webkit-listener-unavailable")}
 requireOwnership(owned,"webkit-listener-owner")
 requireOwnership(driver.exitCode===null&&driver.signalCode===null,"webkit-driver-exit")
 driverInode=inode
 return true
}
async function request(url,method="GET",body){
 requireOwnership(new URL(url).origin==="http://127.0.0.1:"+driverPort,"webdriver-origin")
 await proveDriverListener()
 const res=await fetch(url,{method,redirect:"error",signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)})
 await proveDriverListener()
 checked(res.ok,"webdriver-request")
 const v=await res.json();checked(v&&Object.hasOwn(v,"value"),"webdriver-response");return v.value
}
const post=(path,body)=>request(endpoint+path,"POST",body)
const evalDom=expression=>post("/execute/sync",{script:"return ("+expression+");",args:[]})
function domExpression(){
 const t=document.querySelector(".session-thinking-select"),h=document.querySelector(".session-live-effort-hint"),f=window.paintFixture,marker=document.querySelector("#paint-origin")
 if(!t||!h||!f||!marker)return null
 const allow=["","off","low","medium","high","xhigh"],labelSet=["Choose a fixed level","Off","Low","Medium","High","Extra high"]
 const rect=el=>{const b=el.getBoundingClientRect();return [Math.round(b.x),Math.round(b.y),Math.round(b.width),Math.round(b.height)]}
 const known=v=>allow.includes(v)?v:"unknown"
 const text=t.selectedOptions[0]?.textContent?.trim(),hint=h.textContent?.trim()
 return {value:known(t.value),selectedLabel:labelSet.includes(text)?text:"unknown",selectedCount:t.selectedOptions.length,busy:t.getAttribute("aria-disabled")==="true",disabled:t.disabled,
  options:[...t.options].map(o=>({value:known(o.value),disabled:o.disabled})),
  effective:["Off","Low","Medium","High","Extra high"].find(v=>hint==="Effective: "+v+". Auto: /effort in the terminal.")||"unknown",
  focus:document.hasFocus()&&document.activeElement===t,dpr:window.devicePixelRatio,marker:rect(marker),selectRect:rect(t),hintRect:rect(h),
  reads:f.reads,writes:f.writes.map(known),changes:f.changes.map(c=>({value:known(c.value),trusted:c.trusted===true})),pending:f.pending,forbidden:f.forbidden,
  draft:document.querySelector('[aria-label="Synthetic draft"]')?.value==="unsent synthetic draft"}
}
async function readDom(){
 const s=await evalDom("("+domExpression.toString()+")()")
 if(!s)return null
 checked(["value","selectedLabel","effective"].every(k=>typeof s[k]==="string")&&["busy","disabled","focus","pending","draft"].every(k=>typeof s[k]==="boolean")&&Number.isSafeInteger(s.reads)&&s.reads>=0&&s.reads<=100&&Array.isArray(s.writes)&&s.writes.length<=3&&Array.isArray(s.changes)&&s.changes.length<=4&&Array.isArray(s.options)&&s.options.length<=6&&[s.marker,s.selectRect,s.hintRect].every(v=>Array.isArray(v)&&v.length===4&&v.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2000))&&s.dpr===1,"dom-shape")
 checked(s.marker[0]===0&&s.marker[1]===0&&s.marker[2]===6&&s.marker[3]===6&&s.forbidden===0&&s.draft===true,"fixture-state")
 return s
}
const exact=(s,target)=>s&&s.value===target&&s.selectedLabel===labels[target]&&s.selectedCount===1&&!s.busy&&!s.disabled&&!s.pending&&s.effective===labels[target||"xhigh"]&&s.draft
const stableGeometry=(a,b,c)=>["marker","selectRect","hintRect"].every(k=>JSON.stringify(a[k])===JSON.stringify(b[k])&&JSON.stringify(b[k])===JSON.stringify(c[k]))
const x=(...args)=>cmd("/usr/bin/xdotool",args.map(String))
async function findWindow(){
 const name="OMP Effort Paint Probe"
 pid=await until("browser-child",async()=>{
  const children=(await readFile("/proc/"+driver.pid+"/task/"+driver.pid+"/children","utf8")).trim().split(/\s+/)
  const found=[];for(const child of children){if(!child)continue;const exe=await realpath("/proc/"+child+"/exe").catch(()=>null);if(exe===browserBin)found.push(Number(child))}
  checked(found.length<=1,"browser-owner");return found[0]
 })
 checked((await readFile("/proc/"+pid+"/maps","utf8")).includes("libwebkit2gtk-4.1.so."),"webkit-library")
 windowId=await until("browser-window",()=>{
  try{const rows=x("search","--all","--onlyvisible","--pid",pid,"--name",name).split(/\n/);checked(rows.length===1&&/^\d+$/.test(rows[0]),"browser-window");return rows[0]}catch{return false}
 })
 checked(Number(x("getwindowpid",windowId))===pid,"browser-window-owner");x("windowactivate","--sync",windowId)
}
const browserBin="/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser"
function physicalKey(key){checked(["End","Home","Escape"].includes(key)&&x("getwindowfocus")===windowId,"physical-focus");x("key",key)}
const pythonCrop=String.raw`import sys
from PIL import Image,ImageOps
im=Image.open(sys.argv[1]).convert("RGB")
p=im.load(); xs=[]
for y in range(min(240,im.height-6)):
 for x in range(min(100,im.width-6)):
  def magenta(a,b):
   r,g,k=p[a,b];return r>=250 and g<=5 and k>=249
  if magenta(x,y) and magenta(x+5,y+5) and (x==0 or not magenta(x-1,y)) and (y==0 or not magenta(x,y-1)) and sum(magenta(x+i,y+j) for i in range(6) for j in range(6))>=35: xs.append((x,y))
if len(xs)!=1: raise SystemExit(4)
ox,oy=xs[0]
sx,sy,sw,sh,hx,hy,hw,hh=map(int,sys.argv[4:])
a=(ox+sx,oy+sy,ox+sx+sw,oy+sy+sh)
b=(ox+hx,oy+hy,ox+hx+hw,oy+hy+hh)
assert all(0<=q[0]<q[2]<=im.width and 0<=q[1]<q[3]<=im.height for q in [a,b])
crop=(max(0,min(a[0],b[0])-4),max(0,min(a[1],b[1])-4),min(im.width,max(a[2],b[2])+4),min(im.height,max(a[3],b[3])+4))
im.crop(crop).save(sys.argv[2])
# OCR is auxiliary; actual native crop is retained for independent visual review.
t=ImageOps.grayscale(im.crop((a[0]+3,a[1]+2,a[2]-16,a[3]-2)))
if sum(t.getdata())/max(1,t.width*t.height)<128:t=ImageOps.invert(t)
ImageOps.autocontrast(t.resize((t.width*4,t.height*4))).save(sys.argv[3])
`
async function capture(variant,label,target){
 phase="capture-"+label
 const before=await readDom();checked(before,"capture-dom")
 await waitFrame()
 const painted=await readDom();checked(painted,"capture-dom")
 checked(Number(x("getwindowpid",windowId))===pid&&await realpath("/proc/"+pid+"/exe")===browserBin,"capture-owner")
 const png=execFileSync("/usr/bin/import",["-silent","-window",windowId,"-strip","png24:-"],{timeout:10000,maxBuffer:8*1024*1024,stdio:["ignore","pipe","ignore"]})
 checked(png.length>1024&&png.subarray(0,8).toString("hex")==="89504e470d0a1a0a","capture-png")
 const after=await readDom();checked(after,"capture-dom")
 const raw=join(root,variant+"-"+label+"-raw.png"),crop=join(out,variant+"-"+label+".png"),ocrImage=join(root,variant+"-"+label+"-ocr.png")
 await writeFile(raw,png,{flag:"wx",mode:0o600})
 execFileSync("python3",["-c",pythonCrop,raw,crop,ocrImage,...painted.selectRect.map(String),...painted.hintRect.map(String)],{timeout:10000,stdio:"ignore"})
 const bytes=await readFile(crop);checked(bytes.length>100&&bytes.length<1024*1024,"capture-crop")
 let visual="unknown"
 try{
  const ocr=cmd("tesseract",[ocrImage,"stdout","--psm","7","-l","eng"]).toLowerCase().replace(/[^a-z ]/g,"").replace(/\s+/g," ").trim()
  visual=/extra\s*high/.test(ocr)?"xhigh":/^choos/.test(ocr)?"placeholder":/^off$/.test(ocr)?"off":"unknown"
 }catch{/* independently review the actual crop; OCR never masks a mismatch */}
 const geometryStable=stableGeometry(before,painted,after)
 const stable=geometryStable&&[before,painted,after].every(s=>exact(s,target))
 r.captures.push({variant,label,target,geometryStable,expectedDomAtPaint:stable,before,painted,after,visual,crop:variant+"-"+label+".png",sha256:hash(bytes)})
 await checkpoint()
}
async function choose(key,target,count){
 const old=await readDom();checked(old?.focus&&!old.busy,"focused-select")
 physicalKey(key)
 const now=await until("fixed-receipt",async()=>{const v=await readDom();return exact(v,target)&&v.writes.length===count&&v.changes.length===count?v:false})
 checked(now.focus&&now.writes.at(-1)===target&&now.changes.at(-1).value===target&&now.changes.at(-1).trusted&&now.forbidden===0,"trusted-fixed-focus")
}
try{
 phase="engine"
 r.engineVersion=packageVersion("libwebkit2gtk-4.1-0")
 checked(r.engineVersion==="2.52.6-0ubuntu0.24.04.2"&&packageVersion("webkit2gtk-driver")===r.engineVersion,"stock-engine-match")
 checked(await realpath(browserBin)===browserBin,"stock-browser")
 for(const path of ["home","config","data","cache","tmp"])await mkdir(join(root,path),{mode:0o700})
 const childEnv={...Object.fromEntries(["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","USER","LOGNAME"].filter(k=>e[k]).map(k=>[k,e[k]])),HOME:join(root,"home"),XDG_CONFIG_HOME:join(root,"config"),XDG_DATA_HOME:join(root,"data"),XDG_CACHE_HOME:join(root,"cache"),TMPDIR:join(root,"tmp"),XDG_RUNTIME_DIR:join(root,"tmp"),PATH:"/usr/bin:/bin",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",LANG:"C.UTF-8",GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"}
 phase="compile-fixture"
 const pages=new Map()
 for(const variant of variantNames){
  let transformed=0
  const plugins=variant==="baseline"?[]:[{name:"diagnostic-stable-option-only",enforce:"pre",transform(code,id){
    if(!id.endsWith("/src/SessionControls.tsx"))return
    const needle="{!live?.configuredLevel && ("
    checked(code.split(needle).length===2,"variant-anchor");transformed++
    return code.replace(needle,"{(")
  }}]
  const built=await build({configFile:false,plugins,logLevel:"error",define:{"process.env.NODE_ENV":'"production"'},build:{write:false,minify:false,lib:{entry:".github/scripts/native-smoke/effort-select-paint-fixture.tsx",formats:["iife"],name:"Fixture"}}})
  checked(transformed===(variant==="baseline"?0:1),"variant-transform")
  const entries=(Array.isArray(built)?built.flatMap(x=>x.output):built.output)
  const js=entries.filter(x=>x.type==="chunk"),css=entries.filter(x=>x.fileName.endsWith(".css"))
  checked(js.length===1&&css.length===1&&js[0].imports.length===0,"fixture-bundle")
  const html='<!doctype html><html><head><meta charset="utf-8"><title>OMP Effort Paint Probe</title><style>'+css[0].source+'</style></head><body><div id="paint-origin" style="position:fixed;top:0;left:0;width:6px;height:6px;background:#ff00fe;z-index:2147483647;pointer-events:none"></div><div id="root"></div><script>'+js[0].code.replaceAll("</script","<\\/script")+'</script></body></html>'
  pages.set("/"+variant,html)
 }
 phase="launch-browser"
 server=createServer((req,res)=>{const page=pages.get(req.url);if(req.method==="GET"&&page){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:"});res.end(page)}else{res.writeHead(404);res.end()}})
 server.listen(0,"127.0.0.1");await once(server,"listening")
 baseUrl="http://127.0.0.1:"+server.address().port
 const portServer=createServer();portServer.listen(0,"127.0.0.1");await once(portServer,"listening");const port=portServer.address().port;driverPort=port;await new Promise(resolve=>portServer.close(resolve))
 const base="http://127.0.0.1:"+port
 driver=spawn("/usr/bin/WebKitWebDriver",["--host=127.0.0.1","--port="+port],{cwd:root,env:childEnv,stdio:"ignore",detached:true})
 await once(driver,"spawn")
 await until("driver-ready",async()=>{
  if(!await proveDriverListener(true))return false
  try{return (await request(base+"/status")).ready===true}
  catch(error){if(error instanceof DriverOwnershipFailure)throw error;return false}
 })
 const session=await request(base+"/session","POST",{capabilities:{alwaysMatch:{"webkitgtk:browserOptions":{binary:browserBin,args:["--automation"]}}}})
 checked(session&&/^[\w-]{4,128}$/.test(session.sessionId)&&session.capabilities.browserName==="MiniBrowser","stock-browser-session")
 endpoint=base+"/session/"+session.sessionId
 await post("/window/rect",{x:30,y:30,width:1400,height:880})
 for(const variant of variantNames){
  phase="open-"+variant
  await post("/url",{url:baseUrl+"/"+variant})
  await until("fixture-origin",()=>evalDom("location.href==="+JSON.stringify(baseUrl+"/"+variant)+" && document.title==='OMP Effort Paint Probe'"))
  await findWindow()
  const initial=await until("initial-state",async()=>{const s=await readDom();return exact(s,"")?s:false})
  checked(JSON.stringify(initial.options.map(o=>o.value))===JSON.stringify(["",...fixed]),"initial-options")
  await capture(variant,"initial","")
  phase="focus-"+variant
  const el=await evalDom("document.querySelector('.session-thinking-select')")
  const element=el?.["element-6066-11e4-a52e-4f735466cecf"];checked(typeof element==="string"&&/^[\w.:-]+$/.test(element),"select-element")
  await post("/element/"+element+"/click",{})
  await until("select-focus",()=>evalDom("document.hasFocus() && document.activeElement===document.querySelector('.session-thinking-select')"))
  physicalKey("Escape")
  await until("select-focus-after-escape",()=>evalDom("document.hasFocus() && document.activeElement===document.querySelector('.session-thinking-select')"))
  await choose("End","xhigh",1)
  await capture(variant,"first-fixed","xhigh")
  await choose("Home","off",2);await choose("End","xhigh",3)
  await capture(variant,"final-fixed","xhigh")
  const last=await readDom(),reads=last.reads
  await until("post-write-real-poll",async()=>{const v=await readDom();return v?.reads>reads?v:false},8000)
  await capture(variant,"after-poll","xhigh")
  const final=await readDom()
  checked(final.writes.join("|")==="xhigh|off|xhigh"&&final.changes.every(x=>x.trusted)&&final.forbidden===0&&final.draft,"fixture-writes")
  r.variants.push({variant,reads:final.reads,writes:final.writes,configured:final.value,focus:final.focus})
  await checkpoint()
 }
 r.status="completed"
 const seen=r.captures.filter(v=>v.target==="xhigh"&&v.expectedDomAtPaint)
 r.outcome=seen.some(v=>v.variant==="baseline"&&v.visual==="placeholder")?"baseline-paint-mismatch":seen.some(v=>v.visual==="unknown")?"manual-visual-review":seen.length===6&&seen.every(v=>v.visual==="xhigh")?"not-reproduced-in-fixture":"inconclusive"
}catch(error){r.status="diagnostic-failed";r.phase=phase;r.code=/^[a-z-]+$/.test(error?.message)?error.message:"native-diagnostic";process.exitCode=1}
finally{
 try{if(endpoint)await request(endpoint,"DELETE")}catch{r.status="diagnostic-failed";r.cleanup="session";process.exitCode=1}
 try{if(driver){if(driver.exitCode===null&&driver.signalCode===null)process.kill(-driver.pid,"SIGKILL");await until("driver-stopped",()=>driver.exitCode!==null||driver.signalCode!==null);if(pid)await until("browser-stopped",async()=>await realpath("/proc/"+pid+"/exe").catch(()=>null)!==browserBin)}}catch{r.status="diagnostic-failed";r.cleanup="browser";process.exitCode=1}
 if(server){server.closeAllConnections();server.close()}
 await checkpoint();console.log("WebKitGTK paint diagnostic: "+r.status+(r.outcome?" "+r.outcome:""))
}
