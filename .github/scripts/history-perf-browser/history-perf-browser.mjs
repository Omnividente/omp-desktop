import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {createServer} from "node:http"
import {spawn,execFileSync} from "node:child_process"
import {once} from "node:events"
import {mkdtemp,readFile,realpath,readdir,lstat,writeFile,rename,readlink} from "node:fs/promises"
import {join} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
const H="c808078fe01b7d18ae79ca5b9733c0620acf5651",T="be9809fdd39b307ec7a6cbca216de3e945bfce9e",B="9b0d0f28662629e04640a2fb9f840e3b92ccd7eb",BT="cdb3dec219f398170def1c6b4514cf134ac232d0",BR="refs/heads/dot/proof-home-history-perf-native-r2-once",e=process.env
const need=(b,c)=>{if(!b)throw Error(c)},sha=x=>createHash("sha256").update(x).digest("hex")
need(e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==="1"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.RUNNER_OS==="Linux"&&e.HISTORY_PERF_LOOPBACK==="1","browser-admission")
const git=(cwd,...a)=>execFileSync("git",["-C",cwd,...a],{encoding:"utf8"}).trim()
need(git(".","rev-parse","HEAD")===e.GITHUB_SHA&&git(".","show","-s","--format=%P","HEAD")===H,"witness-identity")
const plans={baseline:{dir:"browser-baseline",head:B,tree:BT},candidate:{dir:"browser-candidate",head:H,tree:T}}
const temp=await realpath(e.RUNNER_TEMP),root=await mkdtemp(join(temp,"history-browser-")),out=join(temp,"browser-evidence"),receipt=join(out,"typing.json")
const result={source:H,tree:T,baseline:B,baselineTree:BT,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:"1",status:"running",nativeDesktop:false,productionCompiledComponent:true,transport:"actual-Chromium-CDP-trusted-key-events",trials:4,query:"missing archive review",results:[],builds:{}}
const checkpoint=async()=>{const f=receipt+".new";await writeFile(f,JSON.stringify(result));await rename(f,receipt)}
const until=async(tag,f,ms=20000)=>{const end=Date.now()+ms;do{const x=await f();if(x)return x;await delay(60)}while(Date.now()<end);throw Error(tag)}
const types={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".woff2":"font/woff2"}
async function serve(name,p){
 need(git(p.dir,"rev-parse","HEAD")===p.head&&git(p.dir,"rev-parse","HEAD^{tree}")===p.tree&&!git(p.dir,"status","--porcelain","--untracked-files=no"),"browser-source")
 const dir=await realpath(join(p.dir,"dist-history-perf")),assets=(await readdir(join(dir,"assets"))).sort(),files=["history-perf.html",...assets.map(x=>"assets/"+x)]
 need(files.length>=3&&files.length<=64&&assets.every(x=>/^[A-Za-z0-9._-]+\.(?:js|css|woff2)$/.test(x)),"browser-dist")
 const bytes=new Map();for(const f of files){const path=join(dir,f),st=await lstat(path);need(st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<16*1024*1024&&await realpath(path)===path,"browser-dist-file");bytes.set("/"+f,await readFile(path))}
 result.builds[name]={head:p.head,tree:p.tree,distDigest:sha(JSON.stringify([...bytes].map(([f,b])=>[f,sha(b)]))),files:bytes.size,lock:sha(await readFile(join(p.dir,"package-lock.json")))}
 const server=createServer((req,res)=>{let url;try{url=new URL(req.url,"http://127.0.0.1")}catch{res.writeHead(400).end();return}
 const b=bytes.get(url.pathname),ext=url.pathname.slice(url.pathname.lastIndexOf("."));if(req.method!=="GET"||!b){res.writeHead(404).end();return}
 res.writeHead(200,{"Content-Type":types[ext],"Content-Length":b.length,"Cache-Control":"no-store"});res.end(b)})
 server.listen(0,"127.0.0.1");await once(server,"listening")
 return {server,url:"http://127.0.0.1:"+server.address().port+"/history-perf.html"}
}
function stats(a){need(a.length>0&&a.every(x=>Number.isFinite(x)&&x>=0),"timing");const s=[...a].sort((a,b)=>a-b),mid=Math.floor(s.length/2);return {median:s.length%2?s[mid]:(s[mid-1]+s[mid])/2,p95:s[Math.ceil(.95*s.length)-1],max:s.at(-1),n:s.length}}
const cases=[["en","windows",10000],["ru","windows",10000],["zh","windows",10000],["zh","linux",10000],["ru","windows",4000]]
let child,socket,servers=[],cdp
try{
 await checkpoint()
 const urls={};for(const [name,p] of Object.entries(plans)){const a=await serve(name,p);servers.push(a.server);urls[name]=a.url}
 need(result.builds.baseline.lock===result.builds.candidate.lock&&result.builds.baseline.lock==="b3d7dbdc4b8b40044a4e26f440770e22647ec9dc44c3d9b1bbf7e1bb07ff09b4","lock-identity")
 const chromeLauncher="/usr/bin/google-chrome",chrome=await realpath("/opt/google/chrome/chrome"),profile=join(root,"profile"),cliVersion=execFileSync(chromeLauncher,["--version"],{encoding:"utf8",timeout:10000,env:{PATH:"/usr/bin:/bin",HOME:root,TMPDIR:root,LANG:"C.UTF-8"}}).trim()
 need(/^Google Chrome \d+(?:\.\d+){3}$/.test(cliVersion),"chrome-version")
 // Pure synthetic browser-only probe inside loopback-only netns, no credentials,
 // no user's browser or production runtime. No changes to Desktop sandbox.
 child=spawn(chromeLauncher,["--headless=new","--no-sandbox","--disable-dev-shm-usage","--disable-background-networking","--disable-component-update","--disable-sync","--no-first-run","--no-default-browser-check","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{env:{PATH:"/usr/bin:/bin",HOME:root,TMPDIR:root,LANG:"C.UTF-8"},stdio:"ignore"})
 await once(child,"spawn")
 const endpoint=await until("chrome-listener",async()=>{need(child.exitCode===null,"chrome-exited");try{return await readFile(join(profile,"DevToolsActivePort"),"utf8")}catch(er){if(er.code==="ENOENT")return false;throw er}})
 const [port,path]=endpoint.trim().split("\n");need(/^\d{1,5}$/.test(port)&&+port>0&&+port<65536&&/^\/devtools\/browser\/[a-f0-9-]+$/.test(path)&&await realpath("/proc/"+child.pid+"/exe")===chrome,"chrome-owner")
 const tcp=(await readFile("/proc/net/tcp","utf8")).split("\n").map(x=>x.trim().split(/\s+/)).filter(x=>x[3]==="0A"&&x[1]?.split(":")[1]===Number(port).toString(16).toUpperCase().padStart(4,"0"))
 need(tcp.length===1&&tcp[0][1].startsWith("0100007F:"),"chrome-loopback")
 const fds=await readdir("/proc/"+child.pid+"/fd")
 need((await Promise.all(fds.map(n=>readlink("/proc/"+child.pid+"/fd/"+n).catch(()=>null)))).includes("socket:["+tcp[0][9]+"]"),"chrome-listener-owner")
 socket=new WebSocket("ws://127.0.0.1:"+port+path);await once(socket,"open",{signal:AbortSignal.timeout(6000)})
 let seq=0
 cdp=async(method,params={},sessionId)=>{
  const id=++seq,c=new AbortController();let timer
  try{return await new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(Error("cdp-timeout")),15000)
    socket.addEventListener("message",ev=>{const r=JSON.parse(ev.data);if(r.id===id){if(r.error)reject(Error("cdp-command"));else resolve(r.result)}},{signal:c.signal})
    socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))
  })}finally{clearTimeout(timer);c.abort()}
 }
 const version=await cdp("Browser.getVersion");need(/^(?:Chrome|HeadlessChrome)\/\d+(?:\.\d+){3}$/.test(version.product)&&version.product.split("/")[1]===cliVersion.split(" ").at(-1),"actual-browser-version");result.engine=version.product;result.browserExecutable=sha(await readFile(chrome));result.loopbackOnly=true
 async function trial(name,lang,platform,count,instrument){
  const ctx=await cdp("Target.createBrowserContext"),target=await cdp("Target.createTarget",{url:"about:blank",browserContextId:ctx.browserContextId}),{sessionId}=await cdp("Target.attachToTarget",{targetId:target.targetId,flatten:true})
  const send=(m,p)=>cdp(m,p,sessionId),E=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});need(!r.exceptionDetails,"browser-evaluation");return r.result.value}
  try{
   await send("Page.bringToFront",{});await send("Emulation.setDeviceMetricsOverride",{width:1400,height:880,deviceScaleFactor:1,mobile:false})
   const url=urls[name]+"?lang="+lang+"&platform="+platform+"&count="+count+"&instrument="+instrument
   await send("Page.navigate",{url});await until("browser-ready",async()=>{try{return await E("location.href==="+JSON.stringify(url)+" && !!window.__historyPerf && !!document.querySelector('.other-project-history')")}catch(error){if(error.message==="cdp-command")return false;throw error}})
   assert.deepEqual(await E("window.__historyPerf.identity"),{count,lang,platform})
   need(await E("!document.querySelector('.other-project-history').open"),"browser-initial")
   const click=async selector=>{
    const point=await E("(()=>{const e=document.querySelector("+JSON.stringify(selector)+"),r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()")
    need(point,"browser-owned-hit");for(const type of ["mousePressed","mouseReleased"])await send("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1})
   }
   const D=".other-project-history",Q=D+" input",S=D+" summary",input="document.querySelector("+JSON.stringify(Q)+")"
   await click(S);await until("browser-open",()=>E("document.querySelector('.other-project-history').open"));await E("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))")
   await click(Q);need(await E("document.hasFocus() && document.activeElement==="+input),"browser-focus")
   for(let i=0;i<result.query.length;i++){
    const k=result.query[i],code=k===" "?"Space":"Key"+k.toUpperCase(),vk=k===" "?32:k.toUpperCase().charCodeAt(0)
    for(const type of ["keyDown","keyUp"])await send("Input.dispatchKeyEvent",{type,key:k,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers:0,text:type==="keyDown"?k:""})
    await until("browser-prefix",()=>E("window.__historyPerf.samples.length==="+(i+1)))
   }
   const samples=await E("window.__historyPerf.samples")
   need(samples.length===22&&samples.every((v,i)=>v.value===result.query.slice(0,i+1)&&v.trusted===true&&v.keyTrusted===true&&v.key===result.query[i]&&Number.isFinite(v.milliseconds)&&v.milliseconds>=0&&v.rows.length<=8&&typeof v.status==="string"),"browser-input")
   const before=await E("window.__historyPerf.counts()"),snap=await E("window.__historyPerf.snapshot()")
   need(snap.rows.length===0&&snap.status.length>0,"browser-nonmatch")
   const paint=()=>E("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))")
   await click(S);await until("browser-close",()=>E("!document.querySelector('.other-project-history').open"));await paint()
   const closed=await E("window.__historyPerf.counts()")
   await click(S);await until("browser-reopen",()=>E("document.querySelector('.other-project-history').open"));await paint()
   const reopened=await E("window.__historyPerf.counts()")
   assert.deepEqual(await E("window.__historyPerf.snapshot()"),snap);assert.equal(await E(input+".value"),result.query);assert.equal(reopened.reads,0)
   if(instrument){need(before.normalizations>0&&before.localeFolds>0,"browser-instrument-live");assert.deepEqual(before,closed);assert.deepEqual(before,reopened)}
   else{assert.deepEqual(before,{normalizations:0,localeFolds:0,reads:0});assert.deepEqual(before,closed);assert.deepEqual(before,reopened)}
   return {samples,countsBefore:before,countsClosed:closed,countsReopened:reopened}
  }finally{await cdp("Target.disposeBrowserContext",{browserContextId:ctx.browserContextId})}
 }
 const semantic=a=>a.samples.map(({milliseconds,...s})=>s)
 for(const [lang,platform,count] of cases){
  const paired=[],times={baseline:[],candidate:[]},cold={baseline:[],candidate:[]},second={baseline:[],candidate:[]},warm={baseline:[],candidate:[]}
  for(let i=0;i<result.trials;i++){
   const order=i%2===0?["baseline","candidate"]:["candidate","baseline"],v={}
   for(const name of order){v[name]=await trial(name,lang,platform,count,0);const a=v[name].samples.map(x=>x.milliseconds);times[name].push(...a);cold[name].push(a[0]);second[name].push(a[1]);warm[name].push(...a.slice(2))}
   assert.deepEqual(semantic(v.baseline),semantic(v.candidate));paired.push({order,...v})
  }
  const counts={baseline:await trial("baseline",lang,platform,count,1),candidate:await trial("candidate",lang,platform,count,1)}
  assert.deepEqual(semantic(counts.baseline),semantic(counts.candidate))
  const metrics={};for(const name of ["baseline","candidate"])metrics[name]={all:stats(times[name]),firstCold:stats(cold[name]),secondWarmBuild:stats(second[name]),subsequent:stats(warm[name])}
  result.results.push({lang,platform,count,paired,counts,metrics});await checkpoint()
 }
 await cdp("Browser.close");await until("chrome-normal-exit",()=>child.exitCode!==null||child.signalCode!==null,10000);need(child.exitCode===0&&child.signalCode===null,"chrome-exit")
 result.status="passed";result.normalExit=true;await checkpoint()
}catch(error){result.status="failed";result.reason=/^[a-z-]+$/.test(error?.message)?error.message:error?.name==="AssertionError"?"assertion":"browser-operation";process.exitCode=1;await checkpoint();console.error("Browser witness stopped:",result.reason)}
finally{try{socket?.close();if(child&&child.exitCode===null&&child.signalCode===null)child.kill("SIGTERM");for(const s of servers)s.close()}catch{result.status="failed";result.cleanup="failed";process.exitCode=1;await checkpoint()}}
