// Targeted exact H4 native popup Off/WD Escape proof, two fresh isolated Xvfb cases.
import {spawn,execFileSync} from "node:child_process"
import {createServer} from "node:http"
import {once} from "node:events"
import {mkdtemp,mkdir,readFile,readdir,readlink,realpath,writeFile,stat} from "node:fs/promises"
import {join} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {createHash} from "node:crypto"
import {build} from "vite"
const H="5b963a984170f121a95684aff09e6544f63ebd3f",T="006dea845b578fcd6acf2d0865edf3e8edf535c6",BR="refs/heads/dot/proof-live-effort-popup-f4-r2-once"
const BASE="5cca5f6160aa26d03a8c750e53d467b29487b01e",BASE_TREE="05515f057da5f52923d2d0cae09348bf8bd39b74"
const e=process.env,checked=(b,c)=>{if(!b)throw Error(c)}
class NativeStepFailure extends Error {
 constructor(operation,error){
  super(operation);this.operation=operation
  this.outcome=error?.code==="ETIMEDOUT"?"timeout":error?.code==="ENOENT"?"missing":Number.isSafeInteger(error?.status)?"exit":error?.signal?"signal":"other"
  this.exit=Number.isSafeInteger(error?.status)&&error.status>=0&&error.status<=255?error.status:null
 }
 receipt(){return {operation:this.operation,outcome:this.outcome,exit:this.exit}}
}
const cmd=(file,args,opts={})=>execFileSync(file,args,{timeout:10000,encoding:"utf8",stdio:["ignore","pipe","ignore"],...opts}).trim()
function nativeCmd(operation,file,args){
 try{return cmd(file,args)}catch(error){throw new NativeStepFailure(operation,error)}
}
const git=(...args)=>cmd("git",args)
checked(process.platform==="linux"&&e.GITHUB_ACTIONS==="true"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.RUNNER_OS==="Linux"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1","hosted-only")
// Git's pretty %P traverses the shallow boundary, which can hide the actual
// parent header even when the exact parent object was fetched. Check immutable
// commit headers without relying on shallow traversal.
function oneRawParent(sha,parent){
 if(!/^[a-f0-9]{40}$/.test(sha)||!(/^[a-f0-9]{40}$/).test(parent))return false
 const raw=execFileSync("git",["--no-replace-objects","cat-file","-p",sha],{encoding:"utf8",timeout:10000,maxBuffer:1024*1024,stdio:["ignore","pipe","ignore"]})
 const end=raw.indexOf("\n\n");if(end<0)return false
 const parents=raw.slice(0,end).split("\n").filter(line=>line.startsWith("parent "))
 return parents.length===1&&parents[0]==="parent "+parent
}
const revisionProbe=f=>{try{return f()===true}catch{return false}}
const caseName=e.OMP_POPUP_CASE
checked(["overlay-text","overlay-webdriver"].includes(caseName),"popup-case")
const root=await mkdtemp(join(await realpath(e.RUNNER_TEMP),"effort-paint-")),out=join(e.RUNNER_TEMP,"effort-select-paint-"+caseName)
await mkdir(out,{mode:0o700})
const r={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,scope:"standalone-webkit-f4-popup-focus-r2-proof",case:caseName,baseline:BASE,baselineTree:BASE_TREE,status:"running",scenarios:[],captures:[]}
const checkpoint=()=>writeFile(join(out,"paint-result.json"),JSON.stringify(r,null,2))
await checkpoint()
const scenarios=[caseName]
const labels={choose:"Choose a fixed level",off:"Off",low:"Low",medium:"Medium",high:"High",xhigh:"Extra high"}
const fixed=["off","low","medium","high","xhigh"],eventKinds=["pointerdown","mousedown","pointerup","mouseup","click","focusin","focusout","focus","blur","change"],eventTargets=["native","overlay","body","window","other"]
let scenario,variant,part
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
function domExpression(variant,part){
 const t=document.querySelector(".session-thinking-select"),h=document.querySelector(".session-live-effort-hint"),f=window.paintFixture,marker=document.querySelector("#paint-origin"),c=document.querySelector(".session-live-effort-value"),text=c?.querySelector(":scope > span"),arrow=c?.querySelector(":scope > svg")
 if(!t||!h||!f||!marker||!c||!text||!arrow||!t.selectedOptions[0])return null
 const labels={choose:"Choose a fixed level",off:"Off",low:"Low",medium:"Medium",high:"High",xhigh:"Extra high"}
 const labelKey=v=>Object.keys(labels).find(k=>labels[k]===v)||"unknown",known=v=>["","off","low","medium","high","xhigh"].includes(v)?v:"unknown"
 const rect=el=>{const b=el.getBoundingClientRect();return [Math.round(b.x),Math.round(b.y),Math.round(b.width),Math.round(b.height)]}
 const b=t.getBoundingClientRect(),point=[Math.round(b.x+(part==="arrow"?b.width-13:part==="webdriver"?b.width*.5:b.width*.35)),Math.round(b.y+b.height/2)]
 const isIn=el=>{if(!el)return false;const r=el.getBoundingClientRect();return point[0]>=r.x&&point[0]<=r.right&&point[1]>=r.y&&point[1]<=r.bottom}
 const target=el=>el===t?"native":el===document.body?"body":el===window?"window":el instanceof Element&&el.closest(".session-live-effort-value")?"overlay":"other"
 const hint=h.textContent?.trim()
 return {value:known(t.value),selectedLabel:labelKey(t.selectedOptions[0].textContent?.trim()),caption:labelKey(text.textContent?.trim()),
  disabled:t.disabled,busy:t.getAttribute("aria-disabled")==="true",effective:["off","xhigh"].find(k=>hint==="Effective: "+labels[k]+". Auto: /effort in the terminal.")||"unknown",
  options:[...t.options].map(o=>({value:known(o.value),label:labelKey(o.textContent?.trim()),disabled:o.disabled})),
  aria:t.getAttribute("aria-label")==="Current session reasoning"&&t.getAttribute("aria-describedby")===h.id&&c.getAttribute("aria-hidden")==="true"&&t.nextElementSibling===c,
  nativeHit:document.elementFromPoint(...point)===t,partHit:part==="webdriver"||isIn(part==="arrow"?arrow:text),sameNode:f.native===t,selectRect:rect(t),hintRect:rect(h),marker:rect(marker),point,dpr:window.devicePixelRatio,
  focus:target(document.activeElement),documentFocus:document.hasFocus(),focusVisible:t.matches(":focus-visible"),
  eventOverflow:f.overflow,events:f.events,ipcOverflow:f.ipcOverflow,ipc:f.ipc,reads:f.reads,writes:f.writes.map(known),changes:f.changes.map(x=>({value:known(x.value),trusted:x.trusted===true})),pending:f.pending,forbidden:f.forbidden,
  draft:document.querySelector('[aria-label="Synthetic draft"]')?.value==="unsent synthetic draft"}
}
async function readDom(){
 const s=await evalDom("("+domExpression.toString()+")("+JSON.stringify(variant)+","+JSON.stringify(part)+")")
 if(!s)return null
 checked(["value","selectedLabel","caption","effective","focus"].every(k=>typeof s[k]==="string")&&["disabled","busy","aria","nativeHit","partHit","sameNode","documentFocus","focusVisible","eventOverflow","ipcOverflow","pending","draft"].every(k=>typeof s[k]==="boolean")&&Number.isSafeInteger(s.reads)&&s.reads>=0&&s.reads<=100&&Array.isArray(s.writes)&&s.writes.length<=2&&Array.isArray(s.changes)&&s.changes.length<=2&&Array.isArray(s.options)&&s.options.length<=6&&[s.marker,s.selectRect,s.hintRect].every(v=>Array.isArray(v)&&v.length===4&&v.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2000))&&Array.isArray(s.point)&&s.point.length===2&&s.point.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2000)&&s.dpr===1,"dom-shape")
 checked(s.marker.join("|")==="0|0|6|6"&&s.forbidden===0&&s.draft===true&&s.aria&&eventTargets.includes(s.focus)&&Array.isArray(s.events)&&s.events.length<=40&&!s.eventOverflow&&!s.ipcOverflow&&Array.isArray(s.ipc)&&s.ipc.length<=40,"fixture-state")
 for(const x of s.events)checked(eventKinds.includes(x.kind)&&eventTargets.includes(x.target)&&eventTargets.includes(x.active)&&typeof x.trusted==="boolean"&&typeof x.documentFocus==="boolean"&&[x.x,x.y].every(n=>n===null||Number.isSafeInteger(n)&&n>=-2000&&n<=2000)&&(x.button===null||Number.isSafeInteger(x.button)&&x.button>=-1&&x.button<=4),"event-shape")
 for(const [i,x] of s.ipc.entries()){
  checked(["get","guard","set"].includes(x.kind)&&x.seq===i+1&&["events","reads","writes"].every(k=>Number.isSafeInteger(x[k])&&x[k]>=0&&x[k]<=100)&&["focus","hidden","native"].every(k=>typeof x[k]==="boolean")&&(x.level===null||fixed.includes(x.level))&&(x.allowed===null||typeof x.allowed==="boolean"),"fixture-ipc-shape")
  checked(x.kind==="get"?x.level===null&&x.allowed===null:x.kind==="guard"?x.level===null&&x.allowed===true:x.allowed===null&&fixed.includes(x.level),"fixture-ipc-kind")
 }
 checked(s.ipc.filter(x=>x.kind==="set").length===s.writes.length&&s.ipc.filter(x=>x.kind==="get").length===s.reads,"fixture-ipc-count")
 return s
}
const expectedOptions=target=>target==="choose"?[{value:"",label:"choose",disabled:true},...fixed.map(v=>({value:v,label:v,disabled:false}))]:fixed.map(v=>({value:v,label:v,disabled:false}))
const exact=(s,target)=>s&&s.value===(target==="choose"?"":target)&&s.selectedLabel===target&&s.caption===target&&s.effective===(target==="choose"?"xhigh":target)&&!s.disabled&&!s.busy&&!s.pending&&s.nativeHit&&(target!=="choose"||s.partHit)&&s.aria&&s.draft&&s.options.length===expectedOptions(target).length&&expectedOptions(target).every((o,i)=>s.options[i]?.value===o.value&&s.options[i]?.label===o.label&&s.options[i]?.disabled===o.disabled)
const x=(...args)=>nativeCmd("xdotool-"+args[0],"/usr/bin/xdotool",args.map(String))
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
async function ownedWindow(){
 checked(Number(x("getwindowpid",windowId))===pid&&await realpath("/proc/"+pid+"/exe")===browserBin,"capture-owner")
}
function pngSnapshot(id){
 const png=execFileSync("/usr/bin/import",["-silent","-window",id,"-strip","png24:-"],{timeout:10000,maxBuffer:8*1024*1024,stdio:["ignore","pipe","ignore"]})
 checked(png.length>1024&&png.subarray(0,8).toString("hex")==="89504e470d0a1a0a","capture-png")
 return png
}
async function ownedCrop(label){
 const before=await readDom();await waitFrame();const painted=await readDom();await ownedWindow()
 const raw=join(root,scenario+"-"+label+"-raw.png"),crop=join(out,scenario+"-"+label+".png"),ocrImage=join(root,scenario+"-"+label+"-ocr.png")
 await writeFile(raw,pngSnapshot(windowId),{flag:"wx",mode:0o600})
 const after=await readDom()
 execFileSync("python3",["-c",pythonCrop,raw,crop,ocrImage,...painted.selectRect.map(String),...painted.hintRect.map(String)],{timeout:10000,stdio:"ignore"})
 const bytes=await readFile(crop);checked(bytes.length>100&&bytes.length<1024*1024,"capture-crop")
 const observation={scenario,label,before,painted,after,crop:scenario+"-"+label+".png",sha256:hash(bytes)}
 r.captures.push(observation);await checkpoint();return observation
}
const pythonPopup=String.raw`import sys,json
from PIL import Image,ImageChops
def marker(im,geom):
 p=im.load();xs=[];gx,gy,gw,gh=geom
 def magenta(a,b):
  r,g,k=p[a,b];return r>=250 and g<=5 and k>=249
 # Window-relative bounded search, not root screen's global top-left.
 for y in range(max(0,gy-40),min(im.height-6,gy+min(gh,260)+40)):
  for x in range(max(0,gx-40),min(im.width-6,gx+min(gw,180)+40)):
   if magenta(x,y) and magenta(x+5,y+5) and (x==0 or not magenta(x-1,y)) and (y==0 or not magenta(x,y-1)) and sum(magenta(x+i,y+j) for i in range(6) for j in range(6))>=35:xs.append((x,y))
 if len(xs)==1:return {"status":"unique","point":xs[0]}
 return {"status":"missing" if not xs else "ambiguous","point":None}
if sys.argv[1]=="origin":
 im=Image.open(sys.argv[2]).convert("RGB")
 geom=tuple(map(int,sys.argv[3:7]))
 print(json.dumps({"screen":im.size,"marker":marker(im,geom)}));raise SystemExit
prior=Image.open(sys.argv[2]).convert("RGB")
after=Image.open(sys.argv[3]).convert("RGB")
assert prior.size==after.size
geom=tuple(map(int,sys.argv[6:10]))
ox,oy=map(int,sys.argv[10:12])
sx,sy,sw,sh=map(int,sys.argv[12:])
first=marker(prior,geom);last=marker(after,geom)
assert first["status"]=="unique" and tuple(first["point"])==(ox,oy)
region=(max(0,ox+sx-18),max(0,oy+sy-70),min(after.width,ox+sx+max(sw,320)+18),min(after.height,oy+sy+sh+260))
a,b=prior.crop(region),after.crop(region)
diff=ImageChops.difference(a,b)
changed=sum(max(p)>24 for p in diff.getdata())
# Even a failed marker-after or paint threshold retains this bounded crop,
# derived only from the verified before origin and unchanged owned geometry.
b.save(sys.argv[4])
b.resize((b.width*3,b.height*3)).save(sys.argv[5])
status=last["status"]
if status=="unique":status="same" if tuple(last["point"])==(ox,oy) else "moved"
elif status=="missing":
 md=ImageChops.difference(prior.crop((ox,oy,ox+6,oy+6)),after.crop((ox,oy,ox+6,oy+6)))
 if sum(max(p)>24 for p in md.getdata())>=35:status="covered"
print(json.dumps({"region":region,"changed":changed,"markerAfter":status}))
`
const popupRowChanged=String.raw`import sys
from PIL import Image,ImageChops
a,b=map(lambda p:Image.open(p).convert("RGB"),sys.argv[1:3])
x,y,w,h=map(int,sys.argv[3:])
assert 0<=x<x+w<=a.width and 0<=y<y+h<=a.height
d=ImageChops.difference(a.crop((x,y,x+w,y+h)),b.crop((x,y,x+w,y+h)))
assert sum(max(p)>24 for p in d.getdata())>=max(8,int(w*h*.12))
`
function ownedGeometry(){
 const raw=x("getwindowgeometry","--shell",windowId),rows=raw.split("\n").map(v=>/^([A-Z]+)=(-?\d+)$/.exec(v))
 checked(rows.length===6&&rows.every(Boolean),"popup-window-geometry")
 const m=Object.fromEntries(rows.map(v=>[v[1],Number(v[2])]))
 checked(Object.keys(m).sort().join("|")==="HEIGHT|SCREEN|WIDTH|WINDOW|X|Y"&&m.WINDOW===Number(windowId)&&m.SCREEN===0&&[m.X,m.Y,m.WIDTH,m.HEIGHT].every(Number.isSafeInteger)&&m.X>=-40&&m.Y>=-40&&m.X<1680&&m.Y<1050&&m.WIDTH>0&&m.HEIGHT>0&&m.WIDTH<=1680&&m.HEIGHT<=1050,"popup-window-geometry")
 return [m.X,m.Y,m.WIDTH,m.HEIGHT]
}
let rootId=null
function x11Id(v){const id=typeof v==="number"?v:/^0x[0-9a-f]+$/i.test(v)?parseInt(v,16):/^\d+$/.test(v)?Number(v):null;checked(Number.isSafeInteger(id)&&id>0&&id<=0xffffffff,"x11-id");return id}
function parentChain(id){
 const found=[]
 for(let i=0;i<8;i++){
  checked(!found.includes(id),"x11-parent-cycle");found.push(id)
  if(id===rootId)return found
  const p=/^\s*Parent window id:\s*(0x[0-9a-f]+)/mi.exec(nativeCmd("xwininfo-parent","/usr/bin/xwininfo",["-id",String(id),"-tree"]))
  checked(p,"x11-parent");id=x11Id(p[1])
 }
 throw Error("x11-parent-depth")
}
function relation(id,allowPopup){
 const owner=Number(windowId),owned=parentChain(owner),actual=parentChain(id)
 if(id===owner)return "client"
 if(actual.includes(owner))return "child"
 if(id!==rootId&&owned.includes(id))return "frame"
 if(allowPopup)for(const candidate of actual){
  if(candidate===rootId)continue
  const props=nativeCmd("xprop-popup","/usr/bin/xprop",["-id",String(candidate),"WM_TRANSIENT_FOR","_NET_WM_WINDOW_TYPE","_NET_WM_PID"])
  const transient=/WM_TRANSIENT_FOR.*window id # (0x[0-9a-f]+)/i.exec(props),popupType=/\b_NET_WM_WINDOW_TYPE_COMBO\b/.test(props),process=/\b_NET_WM_PID\(CARDINAL\)\s*=\s*(\d+)/.exec(props)
  if(transient&&owned.includes(x11Id(transient[1]))&&x11Id(transient[1])!==rootId)return "transient"
  if(popupType&&process&&Number(process[1])===pid)return "owned-combo"
 }
 return "foreign"
}
function pointerLocation(expected,allowPopup=false){
 const rows=x("getmouselocation","--shell").split("\n").map(v=>/^([A-Z]+)=(-?\d+)$/.exec(v))
 checked(rows.length===4&&rows.every(Boolean),"pointer-location")
 const m=Object.fromEntries(rows.map(v=>[v[1],Number(v[2])]))
 checked(Object.keys(m).sort().join("|")==="SCREEN|WINDOW|X|Y"&&m.SCREEN===0&&[m.X,m.Y,m.WINDOW].every(Number.isSafeInteger)&&m.X===expected[0]&&m.Y===expected[1],"pointer-coordinate")
 const kind=relation(x11Id(m.WINDOW),allowPopup)
 return {x:m.X,y:m.Y,window:m.WINDOW,relation:kind}
}
function requirePointer(expected,allowPopup=false){
 const p=pointerLocation(expected,allowPopup);checked(p.relation!=="foreign","pointer-window-owner");return p
}
function focusedOwned(allowPopup=false){return relation(x11Id(x("getwindowfocus")),allowPopup)!=="foreign"}
// Native GTK menus can be root-level override-redirect windows without
// WM_TRANSIENT_FOR/_NET_WM_PID. XRes identifies the actual X11 client from the
// server rather than its advertised properties. The pointer gate below never
// uses the legacy xdotool/xprop relation for authorization.
const xresRelations=["client","child","frame","xres-client","xres-pid","foreign"]
const xresStages=["arguments","load-libraries","open-display","xres-version","xres-clients","browser-client","focus-chain","query-pointer","pointer-client","sync","complete"]
function validXresRelation(v){
 return !!v&&Number.isSafeInteger(v.window)&&v.window>=0&&v.window<=0xffffffff&&xresRelations.includes(v.relation)&&Array.isArray(v.chain)&&v.chain.length<=16&&v.chain.every(n=>Number.isSafeInteger(n.id)&&n.id>0&&n.id<=0xffffffff&&typeof n.sameClient==="boolean"&&["root","browser","foreign","unknown"].includes(n.localPid))&&(!v.chain.length||v.chain[0].id===v.window&&v.chain.at(-1).id===rootId)
}
function xresProbe(mode,point=[]){
 const raw=nativeCmd("xres-"+mode,"/usr/bin/python3",[".github/scripts/native-smoke/effort-select-xres.py",mode,String(rootId),windowId,String(pid),...point.map(String)])
 checked(raw.length<=8192,"xres-receipt-size")
 let v;try{v=JSON.parse(raw)}catch{throw Error("xres-receipt-json")}
 checked(v&&["failed","observed"].includes(v.status)&&xresStages.includes(v.stage)&&(!v.code||/^[a-z-]+$/.test(v.code)),"xres-receipt-shape")
 if(v.status==="observed"){
  checked(v.root===rootId&&v.owner===Number(windowId)&&v.mode===mode&&v.stage==="complete"&&v.ownerPidMatches===true&&Array.isArray(v.version)&&v.version.length===2&&v.version.every(Number.isSafeInteger)&&v.version[0]>=1&&(v.version[0]>1||v.version[1]>=2)&&Array.isArray(v.ownerChain)&&v.ownerChain.length>=2&&v.ownerChain.length<=16&&v.ownerChain[0]===Number(windowId)&&v.ownerChain.at(-1)===rootId&&validXresRelation(v.focus),"xres-identity")
  if(mode==="pointer")checked(v.point?.join("|")===point.join("|")&&v.actualPoint?.join("|")===point.join("|")&&validXresRelation(v.pointer)&&v.pointer.chain.length>=2,"xres-pointer-identity")
 }
 return v
}
const xresFocusOwned=v=>v?.status==="observed"&&v.ownerPidMatches===true&&["client","child","frame","xres-client","xres-pid"].includes(v.focus?.relation)
// For physical Off, a WM frame alone never authorizes pointer input. The
// deepest window at that exact point must be the same resource client or have
// the same server-authenticated local MiniBrowser PID.
const xresPointerOwned=v=>xresFocusOwned(v)&&["client","child","xres-client","xres-pid"].includes(v.pointer?.relation)&&v.pointer.chain[0]?.localPid==="browser"
function legacyPointerDiagnostic(point){
 try{return {outcome:"observed",...pointerLocation(point,true)}}catch(error){
  if(error instanceof NativeStepFailure)return error.receipt()
  return {outcome:"rejected",code:/^[a-z-]+$/.test(error?.message)?error.message:"native-diagnostic"}
 }
}
async function rootSnapshot(path,geometry){
 await ownedWindow();checked(ownedGeometry().join("|")===geometry.join("|"),"popup-window-moved")
 const png=pngSnapshot("root");checked(png.readUInt32BE(16)===1680&&png.readUInt32BE(20)===1050,"popup-screen")
 await writeFile(path,png,{flag:"wx",mode:0o600})
}
function rowCandidates(ocrPath){
 const raw=cmd("tesseract",[ocrPath,"stdout","--psm","11","-l","eng","tsv"]),groups=new Map()
 for(const line of raw.split("\n").slice(1)){
  const a=line.split("\t");if(a.length!==12||Number(a[10])<30||!a[11].trim())continue
  const key=a.slice(1,5).join("|"),nums=a.slice(6,10).map(Number)
  if(!nums.every(Number.isSafeInteger)||nums[2]<=0||nums[3]<=0)continue
  const [x,y,w,h]=nums,row=groups.get(key)??{words:[],x,y,right:x+w,bottom:y+h}
  row.words.push(a[11].trim());row.x=Math.min(row.x,x);row.y=Math.min(row.y,y);row.right=Math.max(row.right,x+w);row.bottom=Math.max(row.bottom,y+h);groups.set(key,row)
 }
 return [...groups.values()].map(v=>({text:v.words.join(" ").toLowerCase(),x:v.x,y:v.y,w:v.right-v.x,h:v.bottom-v.y}))
}
function visibleMenu(frame,beforePath,framePath){
 if(frame.changedPixels<500||!["same","covered"].includes(frame.markerAfter))return null
 const [x,y,right,bottom]=frame.region,rows=rowCandidates(frame.ocrPath),matched=[]
 for(const key of fixed){
  const found=[]
  for(const row of rows.filter(v=>v.text===labels[key].toLowerCase())){
   const bx=x+Math.floor(row.x/3),by=y+Math.floor(row.y/3),bw=Math.ceil(row.w/3)+1,bh=Math.ceil(row.h/3)+1
   if(bx<x||by<y||bx+bw>right||by+bh>bottom)continue
   try{cmd("python3",["-c",popupRowChanged,beforePath,framePath,String(bx),String(by),String(bw),String(bh)])}catch{continue}
   found.push({key,box:[bx,by,bw,bh]})
  }
  if(found.length!==1)return null
  matched.push(found[0])
 }
 if(matched.some((m,i)=>i>0&&(m.box[1]-matched[i-1].box[1]<7||m.box[1]-matched[i-1].box[1]>80))||Math.max(...matched.map(m=>m.box[0]))-Math.min(...matched.map(m=>m.box[0]))>35)return null
 return matched
}
async function rootCrop(label,geometry,origin,start,priorPath,framePath){
 const crop=join(out,scenario+"-"+label+".png"),ocrPath=join(root,scenario+"-"+label+"-ocr.png")
 const {region,changed,markerAfter}=JSON.parse(cmd("python3",["-c",pythonPopup,"popup",priorPath,framePath,crop,ocrPath,...geometry.map(String),...origin.map(String),...start.selectRect.map(String)]))
 checked(Array.isArray(region)&&region.length===4&&region.every(n=>Number.isSafeInteger(n)&&n>=0&&n<2000)&&Number.isSafeInteger(changed)&&changed>=0&&["same","moved","missing","ambiguous","covered"].includes(markerAfter),"popup-pixel-shape")
 const bytes=await readFile(crop);checked(bytes.length>100&&bytes.length<1024*1024,"popup-crop")
 const observation={scenario,label,changedPixels:changed,markerAfter,region,crop:scenario+"-"+label+".png",sha256:hash(bytes)}
 r.captures.push(observation);await checkpoint()
 let menu=null
 if(label!=="before")try{menu=visibleMenu({...observation,ocrPath},priorPath,framePath)}catch{/* actual crops remain for manual diagnostic */}
 observation.menuRows=menu
 await checkpoint();return observation
}
const offPoint=menu=>{const box=menu?.find(x=>x.key==="off")?.box;checked(box,"popup-off-row");return [box[0]+Math.floor(box[2]/2),box[1]+Math.floor(box[3]/2)]}
function offIpcProof(v){
 const sets=v.ipc.filter(x=>x.kind==="set"),set=sets[0]
 const blur=v.events.findIndex(x=>x.kind==="blur"&&x.target==="window"&&!x.documentFocus&&x.active==="native")
 const focus=v.events.findIndex((x,i)=>i>blur&&x.kind==="focus"&&x.target==="window"&&x.documentFocus)
 const change=v.events.findIndex(x=>x.kind==="change"&&x.target==="native"&&x.trusted)
 const fresh=v.ipc.filter(x=>x.kind==="get"&&set&&x.seq<set.seq&&x.events>focus&&x.reads>=2).at(-1)
 const guard=v.ipc.filter(x=>x.kind==="guard"&&fresh&&set&&x.seq>fresh.seq&&x.seq<set.seq&&x.allowed===true).at(-1)
 const one=sets.length===1&&set.level==="off"&&set.writes===1&&set.focus&&set.native&&!set.hidden&&set.events>change&&v.events.filter(x=>x.kind==="change"&&x.target==="native"&&x.trusted).length===1
 const focusRevalidation=!!one&&blur>=0&&focus>blur&&change>blur&&!!fresh&&fresh.focus&&fresh.native&&!fresh.hidden&&!!guard&&guard.focus&&guard.native&&!guard.hidden
 return {one:!!one,blur,focus,change,freshGetSeq:fresh?.seq??null,guardSeq:guard?.seq??null,setSeq:set?.seq??null,focusRevalidation:!!focusRevalidation}
}
async function exactPendingOff(data){
 const pending=await until("mouse-off-pending",async()=>{const v=await readDom();return v?.sameNode&&v.pending&&v.busy&&v.writes.join("|")==="off"&&v.changes.length===1&&v.changes[0].value==="off"&&v.changes[0].trusted?v:false})
 data.offIpc=offIpcProof(pending);data.pendingReceipt=pending;await checkpoint()
 checked(data.offIpc.one&&(variant!=="overlay"||data.offIpc.focusRevalidation)&&pending.sameNode&&pending.draft&&await evalDom("window.paintFixture.ack()")===true,"mouse-off-fresh-ack")
 const after=await until("mouse-off-receipt",async()=>{const v=await readDom();return exact(v,"off")&&v.sameNode&&v.writes.join("|")==="off"&&v.changes.length===1&&v.focus==="native"&&v.documentFocus?v:false})
 return after
}
function delivery(data,start){
 const ledgers=data.final.events
 data.delivery=Object.fromEntries(eventKinds.map(kind=>[kind,{native:ledgers.filter(x=>x.kind===kind&&x.target==="native"&&x.trusted).length,other:ledgers.filter(x=>x.kind===kind&&x.target!=="native"&&x.trusted).length,untrusted:ledgers.filter(x=>x.kind===kind&&!x.trusted).length}]))
 data.delivered=ledgers.some(x=>x.kind==="pointerdown"&&x.target==="native"&&x.trusted&&Math.abs(x.x-start.point[0])<=1&&Math.abs(x.y-start.point[1])<=1)&&ledgers.some(x=>x.kind==="mousedown"&&x.target==="native"&&x.trusted&&Math.abs(x.x-start.point[0])<=1&&Math.abs(x.y-start.point[1])<=1)
 checked(data.final.ipc.every(x=>(x.kind==="guard"||x.focus&&!x.hidden)),"fixture-no-unfocused-ipc")
}
async function safeRemount(data,start,stage){
 const v=data.afterRelease
 checked(v&&!v.sameNode&&exact(v,"choose")&&v.documentFocus&&focusedOwned()&&!v.pending&&v.writes.length===0&&v.changes.length===0&&!data.menuOnUp,"remount-not-safe")
 // The stale native node is never clicked again. Reopening a separate
 // fresh synthetic document for the other case is safe only after this gate.
 data.remounted=true;data.cancelProof=false;data.final=v
 delivery(data,start)
 await stage("remounted-final-crop");await ownedCrop("final")
 await stage("complete")
}
async function ownedEscape(data,stage){
 await stage("cancel-owned");await ownedWindow()
 const proof=xresProbe("focus")
 data.escapeFocus=proof;await checkpoint()
 checked(xresFocusOwned(proof),"popup-owner-focus")
 data.escapeOwner=proof.focus.relation;checked(!data.escapeCount,"popup-escape-once")
 x("key","Escape");data.escapeCount=1;await checkpoint()
}
async function cancelReadback(data,start,stage){
 const cancelled=await until("popup-cancel-ready",async()=>{
  const v=await readDom()
  return v&&exact(v,"choose")&&v.documentFocus&&(v.focus==="native"||!v.sameNode)?v:false
 })
 checked(cancelled.writes.length===0&&cancelled.changes.length===0,"popup-cancel-no-write")
 if(!cancelled.sameNode){
  data.afterRelease=cancelled;data.menuOnUp=false
  await safeRemount(data,start,stage);return false
 }
 const sawBlur=cancelled.events.some(x=>x.kind==="blur"&&x.target==="window"&&!x.documentFocus)
 checked(!sawBlur||cancelled.reads>start.reads,"popup-cancel-refresh")
 data.final=cancelled;data.cancelProof=true;data.cancelFreshRead=sawBlur?cancelled.reads>start.reads:null
 return true
}
async function cancelPopup(data,start,stage){
 await ownedEscape(data,stage)
 return cancelReadback(data,start,stage)
}
async function diagnosticCase(){
 const data={scenario,variant,part,steps:[],mouseOff:false}
 r.scenarios.push(data)
 const stage=async label=>{phase=scenario+"-"+label;data.steps.push(label);await checkpoint()}
 await stage("initial");const start=await readDom();checked(exact(start,"choose")&&start.sameNode&&start.writes.length===0&&start.changes.length===0,"popup-state");data.initial=start
 await stage("owner");await ownedWindow();checked(focusedOwned(),"popup-owner-focus");const geometry=ownedGeometry();data.geometry=geometry
 const calibration=join(root,scenario+"-calibration-root.png")
 await stage("calibrate");await rootSnapshot(calibration,geometry)
 const located=JSON.parse(cmd("python3",["-c",pythonPopup,"origin",calibration,...geometry.map(String)]))
 checked(located.screen?.join("|")==="1680|1050"&&located.marker?.status==="unique"&&Array.isArray(located.marker.point)&&located.marker.point.length===2,"popup-origin")
 const origin=located.marker.point,point=[origin[0]+start.point[0],origin[1]+start.point[1]]
 checked(origin.every(Number.isSafeInteger)&&point.every(Number.isSafeInteger)&&point[0]>=Math.max(0,geometry[0]-40)&&point[1]>=Math.max(0,geometry[1]-40)&&point[0]<Math.min(1680,geometry[0]+geometry[2]+40)&&point[1]<Math.min(1050,geometry[1]+geometry[3]+40),"popup-pointer")
 data.origin=origin;data.point=point
 await stage("pointer-hover");x("mousemove",...point);data.pointerBefore=requirePointer(point);await delay(120)
 const prior=join(root,scenario+"-before-root.png"),held=join(root,scenario+"-held-root.png"),released=join(root,scenario+"-released-root.png")
 await stage("capture-before");await rootSnapshot(prior,geometry)
 const beforeMarker=JSON.parse(cmd("python3",["-c",pythonPopup,"origin",prior,...geometry.map(String)]))
 checked(beforeMarker.marker?.status==="unique"&&beforeMarker.marker.point?.join("|")===origin.join("|"),"popup-origin-moved-before-press")
 const before=await readDom();checked(exact(before,"choose")&&before.sameNode&&before.point.join("|")===start.point.join("|"),"popup-before-state");data.before=before
 let down=false,downFrame,menuOnDown=null
 try{
  await stage("press-owner");await ownedWindow();checked(focusedOwned()&&ownedGeometry().join("|")===geometry.join("|"),"popup-owner-focus");data.pointerPress=requirePointer(point)
  await stage("press");down=true;x("mousedown",1);await delay(220)
  await stage("capture-held");await rootSnapshot(held,geometry);downFrame=await rootCrop("held",geometry,origin,start,prior,held);menuOnDown=downFrame.menuRows

 }finally{
  if(down){phase=scenario+"-release";data.steps.push("release");x("mouseup",1);down=false;data.released=true;await checkpoint()}
 }
 await delay(220)
 await stage("capture-released");await rootSnapshot(released,geometry)
 await rootCrop("before",geometry,origin,start,prior,prior)
 const upFrame=await rootCrop("released",geometry,origin,start,prior,released),menuOnUp=upFrame.menuRows
 await stage("readback-released");data.afterRelease=await readDom();checked(data.afterRelease?.draft,"popup-readback")
 data.menuOnDown=!!menuOnDown;data.menuOnUp=!!menuOnUp;data.dragOff=false
 data.menuObserved=!!(menuOnDown||menuOnUp)
 if(!data.afterRelease.sameNode){await safeRemount(data,start,stage);return}
 checked(part==="text"&&menuOnUp&&data.afterRelease.sameNode&&!data.afterRelease.disabled&&!data.afterRelease.busy&&data.afterRelease.value===""&&data.afterRelease.caption==="choose"&&data.afterRelease.focus==="native"&&!data.afterRelease.documentFocus&&data.afterRelease.writes.length===0&&data.afterRelease.changes.length===0&&!data.afterRelease.pending,"released-menu-native")
 const row=offPoint(menuOnUp);data.offPoint=row
 await stage("off-geometry");checked(ownedGeometry().join("|")===geometry.join("|"),"popup-window-moved")
 await stage("off-browser");await ownedWindow()
 await stage("off-focus");data.offFocus=xresProbe("focus");await checkpoint();checked(xresFocusOwned(data.offFocus),"popup-off-focus")
 await stage("off-move");x("mousemove",...row)
 // Reproduce the old *read-only* relation diagnostic with a bounded outcome;
 // it is not allowed to grant input authority even if it succeeds.
 await stage("off-legacy-pointer");data.legacyPointer=legacyPointerDiagnostic(row);await checkpoint()
 await stage("off-xres-pointer");data.pointerOff=xresProbe("pointer",row);await checkpoint();checked(xresPointerOwned(data.pointerOff),"popup-off-xres-owner")
 const hovered=join(root,scenario+"-hovered-root.png")
 await stage("off-hover-capture");await rootSnapshot(hovered,geometry)
 const hoverFrame=await rootCrop("off-hovered",geometry,origin,start,prior,hovered)
 await stage("off-hover-row")
 const hoverBox=hoverFrame.menuRows?.find(x=>x.key==="off")?.box
 checked(hoverBox&&row[0]>=hoverBox[0]&&row[0]<hoverBox[0]+hoverBox[2]&&row[1]>=hoverBox[1]&&row[1]<hoverBox[1]+hoverBox[3],"popup-off-row-moved")
 data.hoverOffBox=hoverBox
 await stage("off-native-revalidate")
 const native=await readDom()
 checked(native?.sameNode&&native.value===""&&native.caption==="choose"&&native.focus==="native"&&!native.documentFocus&&!native.disabled&&!native.busy&&!native.pending&&native.writes.length===0&&native.changes.length===0,"popup-off-native-node")
 await stage("off-owner-revalidate");await ownedWindow();checked(ownedGeometry().join("|")===geometry.join("|"),"popup-window-moved")
 data.pointerOffBeforePress=xresProbe("pointer",row);await checkpoint()
 checked(xresPointerOwned(data.pointerOffBeforePress)&&data.pointerOffBeforePress.pointer.window===data.pointerOff.pointer.window&&data.pointerOffBeforePress.pointer.chain.map(x=>x.id).join("|")===data.pointerOff.pointer.chain.map(x=>x.id).join("|"),"popup-off-owner-changed")
 let pressed=false
 try{await stage("off-press");pressed=true;x("mousedown",1);await delay(30)}
 finally{if(pressed){x("mouseup",1);data.offReleased=true}}
 await stage("off-receipt");data.final=await exactPendingOff(data);data.mouseOff=true

 delivery(data,start)
 await stage("final-crop");await ownedCrop("final")
 await stage("complete")
}
async function webdriverCase(){
 const data={scenario,variant,part,steps:[],mouseOff:false}
 r.scenarios.push(data)
 const stage=async label=>{phase=scenario+"-"+label;data.steps.push(label);await checkpoint()}
 await stage("initial");const start=await readDom();checked(exact(start,"choose")&&start.sameNode&&start.writes.length===0&&start.changes.length===0,"webdriver-popup-state");data.initial=start
 await stage("owner");await ownedWindow();checked(focusedOwned(),"popup-owner-focus")
 const geometry=ownedGeometry();data.geometry=geometry;data.beforeFocusRelation=relation(x11Id(x("getwindowfocus")),false)
 const prior=join(root,scenario+"-before-root.png"),clicked=join(root,scenario+"-clicked-root.png")
 await stage("capture-before");await rootSnapshot(prior,geometry)
 const located=JSON.parse(cmd("python3",["-c",pythonPopup,"origin",prior,...geometry.map(String)]))
 checked(located.screen?.join("|")==="1680|1050"&&located.marker?.status==="unique"&&Array.isArray(located.marker.point)&&located.marker.point.length===2,"popup-origin")
 const origin=located.marker.point;data.origin=origin
 await rootCrop("before",geometry,origin,start,prior,prior)
 const element=(await evalDom("document.querySelector('.session-thinking-select')"))?.["element-6066-11e4-a52e-4f735466cecf"]
 checked(typeof element==="string"&&/^[\w.:-]+$/.test(element),"select-element")
 await stage("webdriver-click")
 let clickState="pending"
 const flight=post("/element/"+element+"/click",{}).then(()=>{clickState="returned";return true},()=>{clickState="failed";return false})
 // This is the exact full-witness WebDriver click. A native popup might
 // hold the automation command open until canceled; observe without
 // issuing another click or an unowned key in that case.
 await Promise.race([flight,delay(250)])
 data.clickStateAtCapture=clickState
 await stage("capture-clicked");await rootSnapshot(clicked,geometry)
 const frame=await rootCrop("clicked",geometry,origin,start,prior,clicked);data.menuObserved=!!frame.menuRows;data.menuOnUp=data.menuObserved
 if(clickState==="pending"&&!data.menuObserved)await flight
 checked(clickState!=="failed","webdriver-click-failed")
 data.clickReturnedBeforeEscape=clickState==="returned"
 if(data.clickReturnedBeforeEscape){
  await stage("pre-escape-readback");data.afterRelease=await readDom()
  checked(data.afterRelease?.draft&&data.afterRelease.writes.length===0&&data.afterRelease.changes.length===0,"webdriver-popup-readback")
  data.afterClickFocus=xresProbe("focus");await checkpoint();checked(xresFocusOwned(data.afterClickFocus),"webdriver-popup-owner");data.afterClickFocusRelation=data.afterClickFocus.focus.relation
  data.originalPreEscapeFocusPredicate=data.afterRelease.documentFocus&&data.afterRelease.focus==="native"
  if(!data.afterRelease.sameNode){await safeRemount(data,start,stage);return}
 }else{
  checked(data.menuObserved,"webdriver-menu-not-proven")
  data.originalPreEscapeFocusPredicate=null
  data.afterClickFocus=xresProbe("focus");await checkpoint();checked(xresFocusOwned(data.afterClickFocus),"webdriver-popup-owner");data.afterClickFocusRelation=data.afterClickFocus.focus.relation
 }
 checked(data.afterClickFocusRelation!=="foreign","webdriver-popup-owner")
 await ownedEscape(data,stage)
 checked(await flight&&clickState==="returned","webdriver-click-release")
 if(!await cancelReadback(data,start,stage))return
 delivery(data,start)
 await stage("final-crop");await ownedCrop("final")
 await stage("complete")
}
try{
 phase="revision"
 const checks={
  head:revisionProbe(()=>git("rev-parse","HEAD")===e.GITHUB_SHA),
  witnessRawParent:revisionProbe(()=>oneRawParent(e.GITHUB_SHA,H)),
  productTree:revisionProbe(()=>git("rev-parse",H+"^{tree}")===T),
  productRawParent:revisionProbe(()=>oneRawParent(H,BASE)),
  baselineTree:revisionProbe(()=>git("rev-parse",BASE+"^{tree}")===BASE_TREE),
  currentPr:revisionProbe(()=>git("rev-parse","FETCH_HEAD^{commit}")===H),
  baselineComposition:revisionProbe(()=>git("diff","--no-renames","--name-status",BASE,H)==="M\tDESIGN.md\nM\tsrc/SessionControls.tsx\nA\tsrc/useSessionEffort.native-pick.test.tsx\nM\tsrc/useSessionEffort.ts")
 }
 const productPrettyParent=revisionProbe(()=>git("show","-s","--format=%P",H)===BASE)
 let productShallowBoundary=null
 try{
  const path=git("rev-parse","--git-path","shallow"),contents=await readFile(path,"utf8").catch(error=>{if(error.code==="ENOENT")return "";throw error})
  productShallowBoundary=contents.split(/\r?\n/).includes(H)
 }catch{/* diagnostic only; immutable raw parent has its own gate */}
 const accepted=Object.values(checks).every(Boolean)
 r.revision={...checks,productPrettyParent,productShallowBoundary,accepted}
 await checkpoint();checked(accepted,"revision")
 phase="engine"
 r.engineVersion=packageVersion("libwebkit2gtk-4.1-0")
 checked(r.engineVersion==="2.52.6-0ubuntu0.24.04.2"&&packageVersion("webkit2gtk-driver")===r.engineVersion,"stock-engine-match")
 checked(await realpath(browserBin)===browserBin,"stock-browser")
 for(const path of ["home","config","data","cache","tmp"])await mkdir(join(root,path),{mode:0o700})
 const childEnv={...Object.fromEntries(["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","USER","LOGNAME"].filter(k=>e[k]).map(k=>[k,e[k]])),HOME:join(root,"home"),XDG_CONFIG_HOME:join(root,"config"),XDG_DATA_HOME:join(root,"data"),XDG_CACHE_HOME:join(root,"cache"),TMPDIR:join(root,"tmp"),XDG_RUNTIME_DIR:join(root,"tmp"),PATH:"/usr/bin:/bin",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",LANG:"C.UTF-8",GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"}
 phase="compile-fixture"
 const captured={
  "src/SessionControls.tsx":{old:"662b948e973845b7ac1cf0272ba9b9a5b3f07428b97faee8fd465973d0ae8ff5",next:"a242b540bd067bb78bc2f7cc2c6eaaa512c19338aa86aebfb59407fcc88d93e2"},
  "src/useSessionEffort.ts":{old:"0076e59768d43fc7614f42dc800d56c5e1e2637eb3142c27b7a279ca5d1f6011",next:"3f484fa733980decaf5987817ac17dde0f318be15613f57da1ad7b90ebb9e609"}
 }
 const cssHash="e8474b3c5e22aee631c49ef3b6835dc36e43dd09ac4151f136234aa2bff1e445"
 checked(hash(await readFile("src/App.css"))===cssHash&&hash(execFileSync("git",["show",BASE+":src/App.css"],{maxBuffer:1024*1024}))===cssHash,"same-overlay-css")
 for(const [name,sha] of Object.entries(captured)){
  const material=execFileSync("git",["show",BASE+":"+name],{maxBuffer:1024*1024})
  checked(hash(material)===sha.old&&hash(await readFile(name))===sha.next,"baseline-exact-source")
 }
 const pages=new Map()
 for(const variant of ["overlay"]){
  const built=await build({configFile:false,logLevel:"error",define:{"process.env.NODE_ENV":'"production"'},build:{write:false,minify:false,lib:{entry:".github/scripts/native-smoke/effort-select-paint-fixture.tsx",formats:["iife"],name:"Fixture"}}})
  const entries=Array.isArray(built)?built.flatMap(x=>x.output):built.output
  const js=entries.filter(x=>x.type==="chunk"),css=entries.filter(x=>x.fileName.endsWith(".css"))
  checked(js.length===1&&css.length===1&&js[0].imports.length===0,"fixture-bundle")
  const html='<!doctype html><html><head><meta charset="utf-8"><title>OMP Effort Paint Probe</title><style>'+css[0].source+'</style></head><body><div id="paint-origin" style="position:fixed;top:0;left:0;width:6px;height:6px;background:#ff00fe;z-index:2147483647;pointer-events:none"></div><div id="root"></div><script>'+js[0].code.replaceAll("</script","<\\/script")+'</script></body></html>'
  pages.set("/"+caseName,html)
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
 const rootMatch=/^xwininfo: Window id:\s*(0x[0-9a-f]+)/mi.exec(cmd("/usr/bin/xwininfo",["-root"]))
 checked(rootMatch,"x11-root");rootId=x11Id(rootMatch[1])
 await post("/window/rect",{x:30,y:30,width:1400,height:880})
 for(const name of scenarios){
  scenario=name;[variant,part]=scenario.split("-")
  phase="open-"+scenario
  await post("/url",{url:baseUrl+"/"+scenario})
  await until("fixture-origin",()=>evalDom("location.href==="+JSON.stringify(baseUrl+"/"+scenario)+" && document.title==='OMP Effort Paint Probe'"))
  await findWindow()
  const initial=await until("initial-state",async()=>{const v=await readDom();return exact(v,"choose")?v:false})
  checked(initial.writes.length===0&&initial.changes.length===0,"initial-options")
  checked(await evalDom("window.paintFixture.arm(document.querySelector('.session-thinking-select'))")===true,"native-node")
  if(part==="webdriver")await webdriverCase()
  else await diagnosticCase()
 }
 const data=r.scenarios[0]
 checked(r.scenarios.length===1&&data.scenario===caseName&&data.steps.at(-1)==="complete","scenario-count")
 const textPassed=caseName==="overlay-text"&&data.menuObserved&&data.menuOnUp&&data.delivered&&data.mouseOff&&data.offIpc?.focusRevalidation===true&&xresPointerOwned(data.pointerOffBeforePress)
 const webdriverMenu=caseName==="overlay-webdriver"&&data.menuObserved&&data.cancelProof===true&&data.escapeCount===1&&data.cancelFreshRead===true
 const webdriverFocus=caseName==="overlay-webdriver"&&!data.menuObserved&&data.clickReturnedBeforeEscape===true&&data.originalPreEscapeFocusPredicate===true&&data.afterRelease?.sameNode===true&&data.cancelProof===true&&data.escapeCount===1
 const passed=textPassed||webdriverMenu||webdriverFocus
 r.outcome=textPassed?"f4-native-popup-off-proven":webdriverMenu?"f4-webdriver-native-popup-cancel-proven":webdriverFocus?"f4-webdriver-focus-route-proven-crop-review-required":"inconclusive"
 r.status=passed?"diagnostic-completed":"diagnostic-no-go"
 if(!passed)process.exitCode=1
}catch(error){r.status="diagnostic-failed";r.phase=phase;r.code=/^[a-z-]+$/.test(error?.message)?error.message:"native-diagnostic";if(error instanceof NativeStepFailure)r.command=error.receipt();process.exitCode=1}
finally{
 try{if(endpoint)await request(endpoint,"DELETE")}catch{r.status="diagnostic-failed";r.cleanup="session";process.exitCode=1}
 try{if(driver){if(driver.exitCode===null&&driver.signalCode===null)process.kill(-driver.pid,"SIGKILL");await until("driver-stopped",()=>driver.exitCode!==null||driver.signalCode!==null);if(pid)await until("browser-stopped",async()=>await realpath("/proc/"+pid+"/exe").catch(()=>null)!==browserBin)}}catch{r.status="diagnostic-failed";r.cleanup="browser";process.exitCode=1}
 if(server){server.closeAllConnections();server.close()}
 await checkpoint();console.log("WebKitGTK paint diagnostic: "+r.status+(r.outcome?" "+r.outcome:""))
}
