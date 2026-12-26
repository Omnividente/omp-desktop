// Standalone stock WebKitGTK F3 caption proof for #620, NOT full Desktop acceptance.
import {spawn,execFileSync} from "node:child_process"
import {createServer} from "node:http"
import {once} from "node:events"
import {mkdtemp,mkdir,readFile,readdir,readlink,realpath,writeFile,stat} from "node:fs/promises"
import {join} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {createHash} from "node:crypto"
import {build} from "vite"
const H="5cca5f6160aa26d03a8c750e53d467b29487b01e",T="05515f057da5f52923d2d0cae09348bf8bd39b74",BR="refs/heads/dot/proof-live-effort-gtk-f3-r2-once"
const e=process.env,checked=(b,c)=>{if(!b)throw Error(c)}
const cmd=(file,args,opts={})=>execFileSync(file,args,{timeout:10000,encoding:"utf8",stdio:["ignore","pipe","ignore"],...opts}).trim()
const git=(...args)=>cmd("git",args)
checked(process.platform==="linux"&&e.GITHUB_ACTIONS==="true"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.RUNNER_OS==="Linux"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1","hosted-only")
checked(git("rev-parse","HEAD")===e.GITHUB_SHA&&git("show","-s","--format=%P","HEAD")===H&&git("rev-parse",H+"^{tree}")===T,"revision")
const root=await mkdtemp(join(await realpath(e.RUNNER_TEMP),"effort-paint-")),out=join(e.RUNNER_TEMP,"effort-select-paint")
await mkdir(out,{mode:0o700})
const r={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,scope:"standalone-webkit-f3-caption-proof",status:"running",captures:[],popups:[],scenarios:[],popupScenarios:[],popupDiagnostics:[]}
const checkpoint=()=>writeFile(join(out,"paint-result.json"),JSON.stringify(r,null,2))
await checkpoint()
const languages={
 en:{labels:{choose:"Choose a fixed level",off:"Off",low:"Low",medium:"Medium",high:"High",xhigh:"Extra high",auto:"Automatic",unsupported:"Not supported",unconfirmed:"Not confirmed"},name:"Current session reasoning",hint:"Effective: {level}. Auto: /effort in the terminal."},
 ru:{labels:{choose:"Выберите фиксированный уровень",off:"Без рассуждений",low:"Низкий",medium:"Средний",high:"Высокий",xhigh:"Очень высокий",auto:"Автоматически",unsupported:"Не поддерживается",unconfirmed:"Не подтверждён"},name:"Рассуждение текущей сессии",hint:"Действует: {level}. Для «Авто»: /effort в терминале."},
 zh:{labels:{choose:"选择固定级别",off:"关闭",low:"低",medium:"中",high:"高",xhigh:"极高",auto:"自动",unsupported:"不支持",unconfirmed:"尚未确认"},name:"当前会话思考",hint:"实际：{level}。自动模式请在终端中使用 /effort。"}
}
const fixed=["off","low","medium","high","xhigh"],scenarios=["dark-en","light-en","dark-ru","light-ru","dark-zh","light-zh"]
let config,scenario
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
function domExpression(config){
 const t=document.querySelector(".session-thinking-select"),h=document.querySelector(".session-live-effort-hint"),f=window.paintFixture,marker=document.querySelector("#paint-origin"),c=document.querySelector(".session-live-effort-value"),label=c?.querySelector(":scope > span"),arrow=c?.querySelector(":scope > svg")
 if(!t||!h||!f||!marker||!c||!label||!arrow||!t.selectedOptions[0])return null
 const allow=["","off","low","medium","high","xhigh","auto"],labels=config.labels
 const rect=el=>{const b=el.getBoundingClientRect();return [Math.round(b.x),Math.round(b.y),Math.round(b.width),Math.round(b.height)]}
 const known=v=>allow.includes(v)?v:"unknown"
 const labelKey=v=>Object.keys(labels).find(k=>labels[k]===v)||"unknown"
 const s=t.getBoundingClientRect(),b=c.getBoundingClientRect()
 const rgb=v=>{const m=/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*(1|0(?:\.\d+)?))?\)$/.exec(v);return m&&(!m[4]||m[4]==="1")?m.slice(1,4).map(Number):null}
 const contrast=(a,b)=>{a=rgb(a);b=rgb(b);if(!a||!b)return 0;const lum=rgb=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);const x=lum(a),y=lum(b);return Math.round((Math.max(x,y)+.05)/(Math.min(x,y)+.05)*100)/100}
 const cs=getComputedStyle(c),ts=getComputedStyle(t),ws=getComputedStyle(t.parentElement),rootStyle=getComputedStyle(document.documentElement)
 const hit=el=>{const q=el.getBoundingClientRect();return q.width>0&&q.height>0&&document.elementFromPoint(q.x+q.width/2,q.y+q.height/2)===t}
 const hint=h.textContent?.trim(),effective=["off","xhigh"].find(k=>hint===config.hint.replace("{level}",labels[k]))||(hint===labels.unsupported?"unsupported":"unknown")
 return {value:known(t.value),selectedLabel:labelKey(t.selectedOptions[0]?.textContent?.trim()),caption:labelKey(label.textContent?.trim()),selectedCount:t.selectedOptions.length,busy:t.getAttribute("aria-disabled")==="true",disabled:t.disabled,
  options:[...t.options].map(o=>({value:known(o.value),disabled:o.disabled,label:labelKey(o.textContent?.trim())})),
  effective,focus:document.hasFocus()&&document.activeElement===t,dpr:window.devicePixelRatio,marker:rect(marker),selectRect:rect(t),hintRect:rect(h),captionRect:rect(c),labelRect:rect(label),arrowRect:rect(arrow),
  sameNode:f.native===t,aria:c.getAttribute("aria-hidden")==="true"&&!c.hasAttribute("tabindex")&&t.nextElementSibling===c&&t.getAttribute("aria-label")===config.name&&t.getAttribute("aria-describedby")===h.id,
  pointerPass:cs.pointerEvents==="none"&&hit(label)&&hit(arrow),inset:[b.x-s.x,b.y-s.y,s.right-b.right,s.bottom-b.bottom].every(v=>v>.49&&v<1.51),
  fits:label.scrollWidth<=label.clientWidth+1&&label.scrollHeight<=label.clientHeight+1,captionContrast:contrast(cs.color,cs.backgroundColor),optionContrast:contrast(getComputedStyle(t.options[t.selectedIndex]).color,getComputedStyle(t.options[t.selectedIndex]).backgroundColor),
  opacity:[Number(ts.opacity),Number(cs.opacity),Number(ws.opacity)],focusVisible:t.matches(":focus-visible"),outline:ts.outlineStyle==="solid"&&parseFloat(ts.outlineWidth)>=2&&parseFloat(ts.outlineOffset)>=1&&contrast(ts.outlineColor,rootStyle.backgroundColor)>=3,
  forcedColors:matchMedia("(forced-colors: active)").matches,
  reads:f.reads,writes:f.writes.map(known),changes:f.changes.map(c=>({value:known(c.value),trusted:c.trusted===true})),pending:f.pending,forbidden:f.forbidden,remote:f.remote,
  draft:document.querySelector('[aria-label="Synthetic draft"]')?.value==="unsent synthetic draft"}
}
async function readDom(){
 const s=await evalDom("("+domExpression.toString()+")("+JSON.stringify(config)+")")
 if(!s)return null
 checked(["value","selectedLabel","caption","effective","remote"].every(k=>typeof s[k]==="string")&&["busy","disabled","focus","pending","draft","sameNode","aria","pointerPass","inset","fits","focusVisible","outline","forcedColors"].every(k=>typeof s[k]==="boolean")&&Number.isSafeInteger(s.reads)&&s.reads>=0&&s.reads<=100&&Array.isArray(s.writes)&&s.writes.length<=4&&Array.isArray(s.changes)&&s.changes.length<=4&&Array.isArray(s.options)&&s.options.length<=6&&[s.marker,s.selectRect,s.hintRect,s.captionRect,s.labelRect,s.arrowRect].every(v=>Array.isArray(v)&&v.length===4&&v.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=2000))&&s.dpr===1,"dom-shape")
 checked(s.marker[0]===0&&s.marker[1]===0&&s.marker[2]===6&&s.marker[3]===6&&s.forbidden===0&&s.draft===true&&s.aria,"fixture-state")
 checked(s.opacity?.length===3&&s.opacity.every(x=>typeof x==="number"&&x>=0&&x<=1)&&[s.captionContrast,s.optionContrast].every(x=>typeof x==="number"&&x>=0&&x<=21),"caption-style-shape")
 return s
}
const exactOptions=(s,target)=>{
 const expected=target==="choose"?[{value:"",disabled:true,label:"choose"},...fixed.map(v=>({value:v,disabled:false,label:v}))]:
  target==="unsupported"?[{value:"",disabled:true,label:"unsupported"}]:
  target==="auto"?[{value:"auto",disabled:true,label:"auto"},...fixed.map(v=>({value:v,disabled:false,label:v}))]:
  fixed.map(v=>({value:v,disabled:false,label:v}))
 return s.options.length===expected.length&&expected.every((o,i)=>s.options[i]?.value===o.value&&s.options[i]?.disabled===o.disabled&&s.options[i]?.label===o.label)
}
const exact=(s,target)=>s&&exactOptions(s,target)&&s.value===(target==="choose"||target==="unsupported"?"":target)&&s.selectedLabel===target&&s.caption===target&&s.selectedCount===1&&!s.busy&&s.disabled===(target==="unsupported")&&!s.pending&&s.effective===(target==="choose"||target==="auto"?"xhigh":target)&&s.draft&&s.pointerPass&&s.inset&&s.fits&&s.captionContrast>=4.5&&s.opacity[0]===1&&s.opacity[1]===1&&s.opacity[2]===(target==="unsupported"&&!s.forcedColors?0.55:1)
const pendingExact=(s,old,count)=>s&&s.sameNode&&s.pending&&s.busy&&!s.disabled&&s.focus&&s.value===old.value&&s.caption===old.caption&&s.selectedLabel===old.selectedLabel&&exactOptions(s,old.caption)&&s.effective==="unknown"&&s.writes.length===count&&s.changes.length===count&&s.pointerPass&&s.inset&&s.fits&&s.opacity.join("|")===(s.forcedColors?"1|1|1":"1|1|0.55")&&s.draft
const stableGeometry=(a,b,c)=>["marker","selectRect","hintRect","captionRect","labelRect","arrowRect"].every(k=>JSON.stringify(a[k])===JSON.stringify(b[k])&&JSON.stringify(b[k])===JSON.stringify(c[k]))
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
async function ownedWindow(){
 checked(Number(x("getwindowpid",windowId))===pid&&await realpath("/proc/"+pid+"/exe")===browserBin,"capture-owner")
}
function pngSnapshot(id){
 const png=execFileSync("/usr/bin/import",["-silent","-window",id,"-strip","png24:-"],{timeout:10000,maxBuffer:8*1024*1024,stdio:["ignore","pipe","ignore"]})
 checked(png.length>1024&&png.subarray(0,8).toString("hex")==="89504e470d0a1a0a","capture-png")
 return png
}
async function capture(label,target,expectPending=null){
 phase="capture-"+scenario+"-"+label
 const before=await readDom();checked(before,"capture-dom")
 await waitFrame()
 const painted=await readDom();checked(painted,"capture-dom")
 await ownedWindow()
 const png=pngSnapshot(windowId)
 const after=await readDom();checked(after,"capture-dom")
 const raw=join(root,scenario+"-"+label+"-raw.png"),crop=join(out,scenario+"-"+label+".png"),ocrImage=join(root,scenario+"-"+label+"-ocr.png")
 await writeFile(raw,png,{flag:"wx",mode:0o600})
 execFileSync("python3",["-c",pythonCrop,raw,crop,ocrImage,...painted.selectRect.map(String),...painted.hintRect.map(String)],{timeout:10000,stdio:"ignore"})
 const bytes=await readFile(crop);checked(bytes.length>100&&bytes.length<1024*1024,"capture-crop")
 let visual="manual"
 if(scenario.endsWith("-en")){
  visual="unknown"
  try{
   const ocr=cmd("tesseract",[ocrImage,"stdout","--psm","7","-l","eng"]).toLowerCase().replace(/[^a-z ]/g,"").replace(/\s+/g," ").trim()
   visual=/extra\s*high/.test(ocr)?"xhigh":/^choos/.test(ocr)?"choose":/^off$/.test(ocr)?"off":/^automatic$/.test(ocr)?"auto":/^not\s+supported$/.test(ocr)?"unsupported":"unknown"
  }catch{/* independently review the actual crop */}
 }
 const geometryStable=stableGeometry(before,painted,after)
 const stable=geometryStable&&[before,painted,after].every(s=>(expectPending?pendingExact(s,expectPending.old,expectPending.count):exact(s,target))&&s.sameNode&&(!s.focusVisible||s.outline))
 r.captures.push({scenario,label,target,pending:!!expectPending,geometryStable,expectedDomAtPaint:stable,before,painted,after,visual,crop:scenario+"-"+label+".png",sha256:hash(bytes)})
 await checkpoint()
 checked(stable,"caption-state-or-geometry")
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
async function popup(label,hitPart,mouseOff){
 const diag={scenario,label,hitPart,steps:[]}
 r.popupDiagnostics.push(diag)
 const stage=async name=>{phase="popup-"+scenario+"-"+label+"-"+name;diag.steps.push(name);await checkpoint()}
 await stage("state")
 const start=await readDom()
 checked(exact(start,"choose")&&start.sameNode&&start.pointerPass,"popup-state")
 await stage("owner-before")
 await ownedWindow()
 checked(x("getwindowfocus")===windowId,"popup-owner-focus")
 const geometry=ownedGeometry();diag.geometry=geometry
 const priorPath=join(root,scenario+"-"+label+"-before-root.png"),afterPath=join(root,scenario+"-"+label+"-after-root.png")
 await stage("capture-before")
 const priorPng=pngSnapshot("root")
 diag.screen=[priorPng.readUInt32BE(16),priorPng.readUInt32BE(20)]
 checked(diag.screen.join("|")==="1680|1050","popup-screen")
 await writeFile(priorPath,priorPng,{flag:"wx",mode:0o600})
 await stage("marker-before")
 const located=JSON.parse(cmd("python3",["-c",pythonPopup,"origin",priorPath,...geometry.map(String)]))
 checked(Array.isArray(located.screen)&&located.screen.join("|")===diag.screen.join("|")&&["unique","missing","ambiguous"].includes(located.marker?.status),"popup-origin-shape")
 diag.markerBefore=located.marker.status
 const origin=located.marker.point
 checked(located.marker.status==="unique"&&Array.isArray(origin)&&origin.length===2&&origin.every(Number.isSafeInteger)&&origin[0]>=0&&origin[1]>=0&&origin[0]<1680&&origin[1]<1050,"popup-origin")
 diag.origin=origin
 const box=hitPart==="text"?start.labelRect:start.arrowRect
 const pointer=[origin[0]+Math.round(box[0]+box[2]/2),origin[1]+Math.round(box[1]+box[3]/2)]
 checked(pointer.every(Number.isSafeInteger)&&pointer[0]>=Math.max(0,geometry[0]-40)&&pointer[1]>=Math.max(0,geometry[1]-40)&&pointer[0]<Math.min(1680,geometry[0]+geometry[2]+40)&&pointer[1]<Math.min(1050,geometry[1]+geometry[3]+40),"popup-pointer")
 await stage("owner-click")
 await ownedWindow();checked(x("getwindowfocus")===windowId&&ownedGeometry().join("|")===geometry.join("|"),"popup-owner-focus")
 await stage("click")
 x("mousemove",...pointer);x("click",1)
 await delay(220)
 await stage("owner-after")
 await ownedWindow()
 diag.geometryAfter=ownedGeometry();checked(diag.geometryAfter.join("|")===geometry.join("|"),"popup-window-moved")
 await stage("capture-after")
 const afterPng=pngSnapshot("root")
 checked(afterPng.readUInt32BE(16)===diag.screen[0]&&afterPng.readUInt32BE(20)===diag.screen[1],"popup-screen")
 await writeFile(afterPath,afterPng,{flag:"wx",mode:0o600})
 const crop=join(out,scenario+"-"+label+".png"),ocr=join(root,scenario+"-"+label+"-ocr-popup.png")
 await stage("crop")
 const {region,changed,markerAfter}=JSON.parse(cmd("python3",["-c",pythonPopup,"popup",priorPath,afterPath,crop,ocr,...geometry.map(String),...origin.map(String),...start.selectRect.map(String)]))
 checked(Array.isArray(region)&&region.length===4&&region.every(n=>Number.isSafeInteger(n)&&n>=0&&n<2000)&&Number.isSafeInteger(changed)&&changed>=0&&["same","moved","missing","ambiguous","covered"].includes(markerAfter),"popup-pixel-shape")
 diag.changedPixels=changed;diag.markerAfter=markerAfter
 const bytes=await readFile(crop);checked(bytes.length>100&&bytes.length<1024*1024,"popup-crop")
 const observation={scenario,label,hitPart,changedPixels:changed,markerAfter,geometryStable:true,sourceDom:start,crop:scenario+"-"+label+".png",sha256:hash(bytes),mouseOff:false}
 r.popups.push(observation);await stage("paint-gate")
 checked(["same","covered"].includes(markerAfter)&&changed>=500,"popup-pixels")
 if(mouseOff){
  // The initial caption and adjacent hint contain no 'Off'. Locate exactly
  // one visible native popup row by OCR, prove pixels in that row changed,
  // then click its centre on this isolated Xvfb screen, with no retry.
  await stage("ocr-row")
  const rows=cmd("tesseract",[ocr,"stdout","--psm","11","-l","eng","tsv"]).split("\n").slice(1).map(l=>l.split("\t")).filter(v=>v.length===12&&v[11].trim().toLowerCase()==="off"&&Number(v[10])>=35)
  checked(rows.length===1,"popup-off-row")
  const [rx,ry,rw,rh]=rows[0].slice(6,10).map(Number)
  checked([rx,ry,rw,rh].every(Number.isSafeInteger)&&rw>0&&rh>0,"popup-row-bounds")
  const bx=region[0]+Math.floor(rx/3),by=region[1]+Math.floor(ry/3),bw=Math.ceil(rw/3)+1,bh=Math.ceil(rh/3)+1
  checked(bx>=region[0]&&by>=region[1]&&bx+bw<=region[2]&&by+bh<=region[3],"popup-row-region")
  await stage("row-pixels")
  cmd("python3",["-c",popupRowChanged,priorPath,afterPath,String(bx),String(by),String(bw),String(bh)])
  await stage("owner-row-click")
  await ownedWindow();checked(x("getwindowfocus")===windowId&&ownedGeometry().join("|")===geometry.join("|"),"popup-owner-focus")
  await stage("row-click")
  x("mousemove",bx+Math.floor(bw/2),by+Math.floor(bh/2));x("click",1)
  await stage("mouse-receipt")
  await confirm("off",1,start,false)
  observation.mouseOff=true
 }else{
  await stage("cancel")
  physicalKey("Escape")
  const next=await until("popup-escape",async()=>{const v=await readDom();return exact(v,"choose")&&v.focus&&v.sameNode?v:false})
  checked(next.writes.length===0&&next.changes.length===0,"popup-cancel-no-write")
 }
 await stage("complete")
}
async function confirm(target,count,old,keyboard){
 const pending=await until("pending-caption",async()=>{const v=await readDom();return pendingExact(v,old,count)?v:false})
 checked(pending.writes.at(-1)===target&&pending.changes.at(-1).value===target&&pending.changes.at(-1).trusted,"pending-trusted")
 if(scenario==="dark-en"&&keyboard&&count===1){
  // The actual key press while the exact native control remains aria-disabled
  // must neither create another write nor change the already-confirmed caption.
  physicalKey("End")
  const still=await readDom();checked(pendingExact(still,old,count),"pending-no-double")
  await capture("pending-caption",old.caption,{old,count})
 }
 checked(await evalDom("window.paintFixture.ack()")===true,"fixture-ack")
 const now=await until("fixed-receipt",async()=>{const v=await readDom();return exact(v,target)&&v.writes.length===count&&v.changes.length===count?v:false})
 checked(now.focus&&now.sameNode&&now.writes.at(-1)===target&&now.changes.at(-1).value===target&&now.changes.at(-1).trusted&&now.forbidden===0,"trusted-fixed-focus")
 if(keyboard)checked(now.focusVisible&&now.outline,"keyboard-focus-outline")
}
async function choose(key,target,count){
 const old=await readDom();checked(old?.focus&&!old.busy&&old.sameNode,"focused-select")
 physicalKey(key)
 await confirm(target,count,old,true)
}
async function remote(target){
 const last=await readDom()
 checked(last?.sameNode&&!last.pending&&await evalDom("window.paintFixture.setRemote("+JSON.stringify(target)+")")===true,"remote-fixture")
 await until("remote-real-poll",async()=>{const v=await readDom();return exact(v,target)&&v.sameNode&&v.reads>last.reads?v:false},8000)
}
try{
 phase="engine"
 r.engineVersion=packageVersion("libwebkit2gtk-4.1-0")
 checked(r.engineVersion==="2.52.6-0ubuntu0.24.04.2"&&packageVersion("webkit2gtk-driver")===r.engineVersion,"stock-engine-match")
 checked(await realpath(browserBin)===browserBin,"stock-browser")
 for(const path of ["home","config","data","cache","tmp"])await mkdir(join(root,path),{mode:0o700})
 const childEnv={...Object.fromEntries(["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","USER","LOGNAME"].filter(k=>e[k]).map(k=>[k,e[k]])),HOME:join(root,"home"),XDG_CONFIG_HOME:join(root,"config"),XDG_DATA_HOME:join(root,"data"),XDG_CACHE_HOME:join(root,"cache"),TMPDIR:join(root,"tmp"),XDG_RUNTIME_DIR:join(root,"tmp"),PATH:"/usr/bin:/bin",HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",LANG:"C.UTF-8",GDK_BACKEND:"x11",GDK_SCALE:"1",GDK_DPI_SCALE:"1",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"}
 phase="compile-fixture"
 const built=await build({configFile:false,logLevel:"error",define:{"process.env.NODE_ENV":'"production"'},build:{write:false,minify:false,lib:{entry:".github/scripts/native-smoke/effort-select-paint-fixture.tsx",formats:["iife"],name:"Fixture"}}})
 const entries=Array.isArray(built)?built.flatMap(x=>x.output):built.output
 const js=entries.filter(x=>x.type==="chunk"),css=entries.filter(x=>x.fileName.endsWith(".css"))
 checked(js.length===1&&css.length===1&&js[0].imports.length===0,"fixture-bundle")
 const html='<!doctype html><html><head><meta charset="utf-8"><title>OMP Effort Paint Probe</title><style>'+css[0].source+'</style></head><body><div id="paint-origin" style="position:fixed;top:0;left:0;width:6px;height:6px;background:#ff00fe;z-index:2147483647;pointer-events:none"></div><div id="root"></div><script>'+js[0].code.replaceAll("</script","<\\/script")+'</script></body></html>'
 const pages=new Map(scenarios.map(s=>["/"+s,html]))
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
 async function openScenario(name){
  scenario=name;config=languages[scenario.split("-")[1]]
  const narrow=scenario==="light-zh"
  phase="open-"+scenario
  await post("/window/rect",{x:30,y:30,width:narrow?960:1400,height:narrow?620:880})
  // Force a new document when reopening the same synthetic route, without
  // changing its actual language, theme or product component.
  await post("/url",{url:baseUrl+"/"+scenario})
  await until("fixture-origin",()=>evalDom("location.href==="+JSON.stringify(baseUrl+"/"+scenario)+" && document.title==='OMP Effort Paint Probe'"))
  await findWindow()
  const initial=await until("initial-state",async()=>{const s=await readDom();return exact(s,"choose")&&s.writes.length===0&&s.changes.length===0?s:false})
  checked(JSON.stringify(initial.options.map(o=>o.value))===JSON.stringify(["",...fixed]),"initial-options")
  checked(await evalDom("(window.paintFixture.native=document.querySelector('.session-thinking-select')) instanceof HTMLSelectElement")===true,"native-node")
  return narrow
 }
 // Establish the original reported caption route first, independently of
 // root-screen menu capture. Both proof families are required for overall GO.
 for(const name of scenarios){
  const narrow=await openScenario(name)
  await capture("initial","choose")
  phase="focus-"+scenario
  const el=await evalDom("document.querySelector('.session-thinking-select')")
  const element=el?.["element-6066-11e4-a52e-4f735466cecf"];checked(typeof element==="string"&&/^[\w.:-]+$/.test(element),"select-element")
  await post("/element/"+element+"/click",{})
  await until("select-focus",()=>evalDom("document.hasFocus() && document.activeElement===document.querySelector('.session-thinking-select')"))
  physicalKey("Escape")
  await until("select-focus-after-escape",()=>evalDom("document.hasFocus() && document.activeElement===document.querySelector('.session-thinking-select')"))
  await choose("End","xhigh",1)
  await capture("first-fixed","xhigh")
  await choose("Home","off",2)
  await capture("keyboard-off","off")
  await choose("End","xhigh",3)
  await capture("final-fixed","xhigh")
  const previous=await readDom()
  await until("post-write-real-poll",async()=>{const v=await readDom();return exact(v,"xhigh")&&v.sameNode&&v.reads>previous.reads?v:false},8000)
  await capture("after-poll","xhigh")
  await remote("auto");await capture("remote-auto","auto")
  await remote("unsupported");await capture("unsupported","unsupported")
  const final=await readDom(),expected=["xhigh","off","xhigh"]
  checked(final.writes.join("|")===expected.join("|")&&final.changes.length===expected.length&&final.changes.every((x,i)=>x.trusted&&x.value===expected[i])&&final.forbidden===0&&final.draft&&final.sameNode,"fixture-writes")
  r.scenarios.push({scenario,reads:final.reads,writes:final.writes,forcedColors:final.forcedColors,narrow})
  await checkpoint()
 }
 for(const name of ["dark-en","light-en"]){
  await openScenario(name)
  await popup("popup-arrow","arrow",false)
  await popup("popup-text","text",true);await capture("mouse-off","off")
  const final=await readDom(),expected=["off"]
  checked(final.writes.join("|")===expected.join("|")&&final.changes.length===expected.length&&final.changes.every((x,i)=>x.trusted&&x.value===expected[i])&&final.forbidden===0&&final.draft&&final.sameNode,"popup-fixture-writes")
  r.popupScenarios.push({scenario,writes:final.writes})
  await checkpoint()
 }
 r.status="completed"
 r.outcome="manual-native-crop-review-required"
}catch(error){r.status="diagnostic-failed";r.phase=phase;r.code=/^[a-z-]+$/.test(error?.message)?error.message:"native-diagnostic";process.exitCode=1}
finally{
 try{if(endpoint)await request(endpoint,"DELETE")}catch{r.status="diagnostic-failed";r.cleanup="session";process.exitCode=1}
 try{if(driver){if(driver.exitCode===null&&driver.signalCode===null)process.kill(-driver.pid,"SIGKILL");await until("driver-stopped",()=>driver.exitCode!==null||driver.signalCode!==null);if(pid)await until("browser-stopped",async()=>await realpath("/proc/"+pid+"/exe").catch(()=>null)!==browserBin)}}catch{r.status="diagnostic-failed";r.cleanup="browser";process.exitCode=1}
 if(server){server.closeAllConnections();server.close()}
 await checkpoint();console.log("WebKitGTK paint diagnostic: "+r.status+(r.outcome?" "+r.outcome:""))
}
