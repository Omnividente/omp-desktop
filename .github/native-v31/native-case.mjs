// Real debug Tauri app + system WebView + synthetic OS PTY. Never run this on a user's profile.
import {createHash} from "node:crypto"
import {isDeepStrictEqual} from "node:util"
import {readFile,readdir,realpath,mkdir,mkdtemp,writeFile,copyFile,chmod,lstat} from "node:fs/promises"
import {dirname,join,relative,resolve,isAbsolute} from "node:path"
import {fileURLToPath} from "node:url"
import {constants} from "node:fs"
import {windows,ensure,bounded,pause,PS,winHost,linuxHost,observe} from "./host.mjs"

const expectedBase="5410a158e25b986e2082ed74adeeaa8877e4b858"
const expectedHead="96429db73d9868aafca92358fab9510cc9d35c51"
const expectedTree="ae1cb99170733fea4258e696a8d11794f3416452"
const expectedPatch="e1bc4ca685ce3c03c94f3449de5b910834017ccba4fcda6a88a14090c2d8603c"
const optionalMode=process.env.OMP_PROOF_PHASE || "native"
const focusContinuation=optionalMode==="linux-focus-continuation"
const retarget=optionalMode==="linux-540-retarget"
const fixtureDir=dirname(fileURLToPath(import.meta.url))
const cleanKeys=(windows?["SystemRoot","WINDIR","SystemDrive","ComSpec","PATH","APPDATA","LOCALAPPDATA",
  "USERPROFILE","HOMEPATH","HOMEDRIVE","SystemDrive","ProgramFiles","ProgramFiles(x86)","ProgramW6432",
  "ProgramData","USERDOMAIN","USERNAME","COMPUTERNAME","OS","PATHEXT","PROCESSOR_ARCHITECTURE"]
 :["DISPLAY","XAUTHORITY","OMP_PROOF_X11_DIR","DBUS_SESSION_BUS_ADDRESS","LANG","LC_ALL","LOGNAME","USER"])
const clone=(obj)=>JSON.parse(JSON.stringify(obj))
const makeActual=bytes=>createHash("sha256").update(bytes).digest("hex")
const hash=async p=>makeActual(await readFile(p))
const fold=p=>String(p??"").replaceAll("\\","/")
const same=(a,b)=>a!=null&&b!=null&&fold(a)===fold(b)
// Object order is not state: Rust HashMap serialization can reorder fields.
// Unlike object properties, array order is meaningful.
export const checkJson=(actual,expected,code)=>ensure(isDeepStrictEqual(actual,expected),code)
const proofKeyCodes={"ctrl-n":"KeyN",enter:"Enter",space:"Space",tab:"Tab","shift-tab":"Tab"}
export function isProofKey(e,input,focus){
  const code=proofKeyCodes[input]
  return typeof code==="string"&&e.type==="keydown"&&e.code===code&&e.focus===focus&&
    e.trusted===true&&!e.repeat&&!e.composing&&!e.alt&&!e.meta&&
    e.shift===(input==="shift-tab")&&e.ctrl===(input==="ctrl-n")&&
    (input!=="enter"||e.k==="Enter")&&(input!=="space"||e.k===" ")
}
const mainEvents=(events,start)=>events.slice(start).filter(e=>
  (e.type==="keydown"||e.type==="keyup")&&(e.k==="Enter"||e.code==="Enter"||e.code==="NumpadEnter"||e.keyCode===13))
const genuine=(e,focus)=>e?.trusted===true&&e.documentFocus===true&&e.focus===focus&&e.code==="Enter"&&
  e.k==="Enter"&&e.location===0&&[e.composing,e.shift,e.ctrl,e.alt,e.meta].every(value=>value===false)
const sameOwner=(a,b)=>a.role===b.role&&a.xid===b.xid&&a.pid===b.pid&&a.keycode===b.keycode
const isWindowEvent=e=>e.type==="focus"||e.type==="blur"
const ownerEvidence=q=>Number.isSafeInteger(q?.xid)&&q.xid>1&&q.xid<=0xFFFFFFFF&&
  Number.isSafeInteger(q.pid)&&q.pid>0&&Number.isInteger(q.keycode)&&q.keycode>=8&&q.keycode<=255

export function verifyLinuxFocusEpoch(events,start,mode,{before,away,awayUp,returned,finish}){
  const outside=mode==="outside"
  ensure((outside||mode==="blur")&&(outside?!!awayUp:!awayUp),"wrong Linux focus epoch mode")
  const checkpoints=outside?[before,away,awayUp,returned,finish]:[before,away,returned,finish]
  const roles=outside?["app","sink","sink","app","app"]:["app","sink","app","app"]
  const bits=outside?[true,true,false,false,false]:[true,true,true,false]
  let prior
  for(const [i,q] of checkpoints.entries()){
    ensure(ownerEvidence(q)&&q.role===roles[i]&&q.returnDown===bits[i]&&q.documentFocus===(q.role==="app")&&
      (q.role!=="app"||q.focus==="action")&&Number.isSafeInteger(q.sample)&&q.sample>0&&
      Number.isSafeInteger(q.cursor)&&q.cursor>=start&&q.cursor<=events.length&&
      Number.isFinite(q.at)&&(!prior||(q.sample>prior.sample&&q.cursor>=prior.cursor&&q.at>=prior.at)),
      "ambiguous Linux owner or focus barrier")
    prior=q
  }
  ensure(sameOwner(before,returned)&&sameOwner(before,finish)&&
    (!outside||sameOwner(away,awayUp))&&before.xid!==away.xid&&before.pid!==away.pid&&
    before.keycode===away.keycode,"unexpected Linux focus client identity")
  const sinkEnd=outside?awayUp:away
  let blurRows=0,focusRows=0
  for(let i=start;i<finish.cursor;i++){
    const row=events[i]
    if(!isWindowEvent(row))continue
    ensure(row.trusted===true&&row.target==="window","untrusted or non-window Linux focus trace")
    if(i>=before.cursor&&i<away.cursor&&row.type==="blur")blurRows++
    else if(i>=sinkEnd.cursor&&i<returned.cursor&&row.type==="focus")focusRows++
    else throw new Error("Linux focus transition outside its owned boundary")
  }
  ensure(blurRows>0&&focusRows>0,"missing trusted Linux blur or return boundary")
  const early=mainEvents(events.slice(0,returned.cursor),start)
  ensure(early.every(e=>e.type==="keydown"),"Linux Return released before owned app return")
  return {blurRows,focusRows}
}

export function provePhysicalPtyEnter(press,physical){
  const {before,down,up}=physical
  ensure([before,down,up].every(q=>ownerEvidence(q)&&q.role==="app"&&sameOwner(before,q))&&
    before.returnDown===false&&down.returnDown===true&&up.returnDown===false,
    "missing physical clear down up sequence for deliberate PTY Enter")
  ensure(press.length===2&&press[0].type==="keydown"&&press[1].type==="keyup"&&
    press.every(e=>genuine(e,"pty"))&&typeof press[0].repeat==="boolean"&&press[1].repeat===false,
    "wrong physically corroborated deliberate PTY Enter pair")
  // The trusted WebKit label can be stale after a release actually received by
  // the other window. The independent physical cycle, not that label, makes
  // this one deliberate PTY input. It never arms the chooser shortcut.
  return press[0].repeat
}

export function proveOwnedRetarget(rows,move,release){
  ensure(Number.isSafeInteger(move)&&move>=2&&move<=rows.length,"wrong retarget mark")
  const keys=mainEvents(rows,0)
  ensure(keys.length===rows.filter(e=>e.type==="keydown"||e.type==="keyup").length&&
    typeof release==="boolean","unrelated keyboard input in retarget trace")
  const before=mainEvents(rows.slice(0,move),0)
  ensure(before.length>=2&&before.every((e,i)=>
    e.type==="keydown"&&genuine(e,"action")&&e.targetActive===true&&e.repeat===(i>0)),
    "missing trusted initial or repeat at the action")
  let searchDowns=0,ups=0
  for(const e of mainEvents(rows,move)){
    if(e.type==="keyup"){
      ups++
      ensure(release&&genuine(e,"search")&&e.targetActive===true&&e.repeat===false&&
        e===keys.at(-1)&&searchDowns>0,"unexpected release in retarget trace")
    }else{
      const focus=searchDowns>0?"search":e.focus
      ensure(["action","search"].includes(focus)&&genuine(e,focus)&&e.targetActive===true&&e.repeat===true,
        "untrusted or fresh input after the held action")
      if(focus==="search")searchDowns++
    }
  }
  ensure(searchDowns>0,"INCOMPLETE no trusted repeat retargeted to search")
  ensure(ups===(release?1:0),"missing one matched release at search")
  return {actionRepeats:before.length-1,searchRepeats:searchDowns,releases:ups}
}

const safeErr=e=>/^[-\w +/.]{2,130}$/.test(e?.message??"")?e.message:"native tool returned a failure"
const env0=Object.fromEntries(cleanKeys.filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
const allowedNames={ru:"Одинаковое длинное название проекта ",en:"Identical very long project name ",zh:"同名且很长的项目名称"}
const labels={ru:"Открыть проект активной вкладки: ",en:"Open the active tab’s project: ",zh:"打开当前标签页的项目："}

async function inventory(root){
  const files={}
  async function visit(place){
    for(const entry of (await readdir(place,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      const p=join(place,entry.name)
      ensure(!entry.isSymbolicLink(),"symlink in owned fixture")
      if(entry.isDirectory())await visit(p)
      else if(entry.isFile())files[fold(relative(root,p))]=await hash(p)
      else throw new Error("Non-file in owned persistent profile")
    }
  }
  await visit(root)
  return files
}
const parse=async p=>JSON.parse(await readFile(p,"utf8"))
const absent=async p=>!await lstat(p).then(()=>true,e=>{if(e.code==="ENOENT")return false;throw e})
const readIf=(file,encoding)=>readFile(file,encoding).catch(e=>{if(e.code==="ENOENT")return null;throw e})
const prefs=(s)=>{const copy=clone(s);delete copy.lastWorkspace;return copy}
const icon=".project-switcher-tab-project"
const trigger=".project-switcher-trigger"
const result=".project-switcher-result"
const tab=".terminal-tab > button:first-child"
const inputScreen=".terminal-pane.is-active .xterm-screen"
const ownedEnv={...env0,PATH:windows?(env0.PATH??""):"/usr/bin:/bin",
  GITHUB_ACTIONS:"true",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_TEMP:process.env.RUNNER_TEMP,
  HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",
  NO_PROXY:"localhost,127.0.0.1,::1",OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1"}

function geometry(q,b,actualName,otherPaths,language){
  ensure(q.dpi===1&&q.scale==="32px","wrong native scale")
  checkJson(q.client,[1000,650],"wrong native CSS client")
  checkJson(q.rail,[560,560],"wrong maximum sidebar")
  const d=q.dialog, a=d?.cmd
  ensure(d&&a&&a.clickable&&!a.withinResults,"missing or occluded native action")
  ensure(a.label===labels[language]+actualName+" ("+a.visiblePath+")"&&a.title===a.label&&same(a.visiblePath,b),
    "truncated accessible label or wrong same-name path")
  ensure(a.box[2]>=80&&a.box[3]>=36&&d.client>=200&&d.scroll<=d.client+1&&a.scroll<=a.client+1,
    "native chooser/action advances horizontal extent")
  const [dx,dy,dw,dh]=d.box, [x,y,w,h]=a.box
  ensure(dx>=0&&dy>=0&&dx+dw<=1000.5&&dy+dh<=650.5&&x>=dx&&y>=dy&&x+w<=dx+dw+.5&&y+h<=dy+dh+.5,
    "native chooser or action outside visible bounds")
  ensure(a.head.ellipsis==="ellipsis"&&a.tail.ellipsis==="ellipsis"&&
    a.head.overflow==="hidden"&&a.tail.overflow==="hidden"&&a.head.client>0&&a.tail.client>0,
    "native action text does not constrain its width")
  ensure(d.results.length===3&&d.results.every((path,i)=>same(path,otherPaths[i])),"ordinary result order/count changed")
  ensure(same(d.current,otherPaths[0]),"ordinary current project changed")
  ensure(d.resultNames[1]===actualName&&d.resultNames[2]===actualName&&a.head.scroll>a.head.client,
    "did not actually exercise two long identical names")
  return {dialog:d.box,action:a.box,viewport:q.client,stage:q.stage,scale:q.scale,
    rail:q.rail,actionTextOverflowClipped:[a.head.scroll>a.head.client,a.tail.scroll>a.tail.client]}
}
async function runCase(language,origin,tmp,windowsPrefs){
  let root=await mkdtemp(join(tmp,retarget?"omp540-":"omp-v31-native-long-project-"))
  root=await realpath(root)
  let host,held=false,phase="fixture"
  const expectedDraft=retarget?Buffer.alloc(0):Buffer.from("v3-draft")
  try {
    const paths=[join(root,"Alpha"),join(root,"B","Twin"),join(root,retarget?"GammaUnique":"C","Twin")]
    const home=join(root,"home"),receiver=join(root,"receiver"),sessions=join(root,"history")
    const agent=join(root,"omp-agent"),profile=join(root,"config"),runtime=join(root,"run")
    for(const p of [...paths,home,receiver,sessions,agent,profile,runtime,join(root,"app")])
      await mkdir(p,{recursive:true,mode:0o700})
    const exe=join(root,"app",windows?"omp-desktop.exe":"omp-desktop")
    const cli=join(root,windows?"omp-receiver.exe":"omp-receiver.py")
    await copyFile(origin,exe,constants.COPYFILE_EXCL)
    await copyFile(windows?process.env.OMP_PROOF_WINDOWS_RECEIVER:join(fixtureDir,"omp-receiver.py"),cli,constants.COPYFILE_EXCL)
    if(!windows){await chmod(exe,0o700);await chmod(cli,0o700)}
    ensure(await hash(exe)===process.env.OMP_PROOF_BINARY_SHA256,"application binary digest mismatch")
    const env={...ownedEnv,OMP_PROOF_ROOT:root,OMP_PROOF_MODE:"hosted",OMP_EXECUTABLE:cli,
      PI_CODING_AGENT_DIR:agent,CODEX_HOME:join(root,"no-codex"),TEMP:runtime,TMP:runtime,TMPDIR:runtime}
    const cfg=windows?windowsPrefs:join(profile,"com.ompdesk.desktop")
    await mkdir(cfg,{recursive:true,mode:0o700})
    if(!windows)Object.assign(env,{HOME:home,XDG_CONFIG_HOME:profile,XDG_CACHE_HOME:join(root,"cache"),
      XDG_DATA_HOME:join(root,"data"),XDG_RUNTIME_DIR:runtime,GDK_BACKEND:"x11",GDK_SCALE:"1",
      GDK_DPI_SCALE:"1",LIBGL_ALWAYS_SOFTWARE:"1",WEBKIT_DISABLE_DMABUF_RENDERER:"1"})
    const settings=join(cfg,"settings.json")
    const actualName=allowedNames[language].repeat(12).trim()
    const workspaceKey=p=>windows?fold(p).toLowerCase():p
    const timestamp="2026-10-01T00:00:00Z"
    for(let i=0;i<paths.length;i++){
      const rows=[
        {type:"session",version:3,id:"native-fixture-"+i,timestamp,cwd:paths[i],title:"Owned synthetic history "+i},
        {type:"message",id:"u",parentId:null,timestamp,message:{role:"user",content:[{type:"text",text:"Synthetic fixed history"}]}},
        {type:"message",id:"a",parentId:"u",timestamp,message:{role:"assistant",content:[{type:"text",text:"Existing data is unchanged"}]}}
      ]
      await writeFile(join(sessions,i+".jsonl"),rows.map(r=>JSON.stringify(r)).join("\n")+"\n",{flag:"wx"})
    }
    const seededSettings={ompExecutable:cli,sessionRoot:sessions,lastWorkspace:paths[1],
      language,desktopTheme:"dark",railMode:"expanded",recentWorkspaces:paths,
      workspaceNames:{[workspaceKey(paths[1])]:retarget?"Beta":actualName,
        [workspaceKey(paths[2])]:retarget?"GammaUnique":actualName},
      appFontSize:retarget?16:32,terminalFontSize:12}
    await writeFile(settings,JSON.stringify(seededSettings),{flag:"wx"})
    phase="native-client"
    host=windows?await winHost(root,env,exe):await linuxHost(root,env,exe,join(fixtureDir,"inert-gtk.py"))
    const o=await observe(host)
    const snap=()=>o.snapshot()
    const sample=cursor=>host.apply(v=>window.__ompNative31.keyboardEvidence(v),cursor??null)
    async function focusBarrier(point,role,returnDown,from){
      const evidence=await bounded("Linux-renderer-"+point,async()=>{
        const before=host.focusState(role)
        const q=await sample()
        const after=host.focusState(role)
        checkJson(before,after,"X11 owner or physical state changed during renderer sample")
        ensure(before.returnDown===returnDown&&q.findings.length===0,"wrong physical Return at renderer barrier")
        if(q.documentFocus!==(role==="app")||(from&&q.focus!==from))return false
        return {...before,cursor:q.cursor,sample:q.sample,at:q.at,focus:q.focus,documentFocus:q.documentFocus}
      },2500)
      console.log("NATIVE_V31_X11_FOCUS_BARRIER",JSON.stringify({point,...evidence}))
      return evidence
    }
    const installed=await sample()
    ensure(Number.isSafeInteger(installed.cursor)&&Number.isFinite(installed.at),"missing passive observer barrier")
    console.log("NATIVE_V31_PASSIVE_READY",JSON.stringify({
      engine:host.engine,cursor:installed.cursor,rendererMs:Math.round(installed.at),documentFocus:installed.documentFocus
    }))
    const wait=(tag,f,t)=>bounded(tag,async()=>{const q=await snap();return f(q)&&q},t)
    async function checkedKey(stage,input,from,settle){
      // The WebDriver/CDP round trip indexes the passive renderer ledger;
      // OS ownership is checked again by host.key immediately before injection.
      const mark=await sample()
      let obs=mark, delivered, settled, inputMs, markToEventMs, firstSeenMs
      const started=performance.now()
      try {
        ensure(mark.documentFocus&&mark.focus===from&&mark.findings.length===0,"wrong focus before "+stage)
        await host.key(input)
        inputMs=Math.round(performance.now()-started)
        delivered=await bounded("trusted-key-"+stage,async()=>{
          obs=await sample(mark.cursor)
          ensure(obs.count>=0&&obs.count<=12&&obs.findings.length===0,"key trace exceeded its bound")
          const downs=obs.rows.filter(e=>e.type==="keydown"&&e.code===proofKeyCodes[input])
          if(!downs.length)return false
          ensure(downs.length===1&&isProofKey(downs[0],input,from),"wrong native key evidence for "+stage)
          firstSeenMs=Math.round(performance.now()-started)
          // Both timestamps use the renderer clock; includes bridge and OS work.
          markToEventMs=Math.round(downs[0].at-mark.at)
          return downs[0]
        },2500)
        settled=settle?await settle():null
        if(settled)ensure(settled.documentFocus,"document lost focus after "+stage)
      } finally {
        const rows=obs===mark?[]:obs.rows.map(({at,...event})=>({
          ...event,msAfterMark:Math.round(at-mark.at)
        }))
        console.log("NATIVE_V31_KEY_TRACE",JSON.stringify({
          stage,input,expectedCode:proofKeyCodes[input],from,
          focusBefore:mark.focus,focusAtObservation:obs.focus,focusAfter:settled?.focus??null,
          documentFocusBefore:mark.documentFocus,documentFocusAtObservation:obs.documentFocus,
          inputMs,firstSeenMs,rendererMarkToEventMs:markToEventMs,
          rowCount:obs===mark?0:obs.count,rows,matched:!!delivered
        }))
      }
    }
    const click=async (selector,path)=>{
      const p=await bounded("native-control-hit",()=>o.hit(selector,path))
      await host.click(p)
    }
    const select=async(path)=>{
      await click(trigger)
      await wait("initial-search-focus",q=>!!q.dialog&&q.focus==="search")
      await click(result,path)
      return wait("ordinary-project-overview",q=>!q.dialog&&same(q.overviewPath,path))
    }
    phase="minimum-window-max-sidebar"
    await wait("bootstrap-B",q=>same(q.overviewPath,paths[1])&&q.lang===(language==="zh"?"zh-CN":language),18000)
    await host.activate()
    const foreground=await sample()
    console.log("NATIVE_V31_OS_FOREGROUND_READY",JSON.stringify({
      documentFocus:foreground.documentFocus,focus:foreground.focus
    }))
    let width=1000,height=650
    for(let i=0;i<3;i++){
      await host.rect(width,height)
      await pause(320)
      const q=await snap()
      if(q.client[0]===1000&&q.client[1]===650)break
      width+=1000-q.client[0];height+=650-q.client[1]
      ensure(width>=1000&&width<=1100&&height>=650&&height<=750,"bounded native window correction")
    }
    await wait("exact-1000x650-scale",q=>q.client[0]===1000&&q.client[1]===650&&q.dpi===1&&q.scale===(retarget?"16px":"32px"))
    await click(".project-rail-resize.is-width [role=separator]")
    await wait("native-separator-focus",q=>q.focus==="separator")
    if(!retarget){
      await host.key("end")
      await wait("native-max-rail",q=>q.rail?.[0]===560&&q.rail?.[1]===560)
    }
    phase="real-PTY"
    // At 32px, the deliberately long project heading may be above a
    // scrolled-away New session button. Test the existing owned Ctrl+N route.
    await checkedKey("separator-Ctrl-N","ctrl-n","separator")
    await bounded("observed-real-xterm-ref",()=>o.bind(),15000)
    await wait("synthetic-prompt-in-native-xterm",q=>q.rows?.visible&&q.rows.seeded,15000)
    const first=await bounded("native-child-identity",async()=>{
      const f=(await readdir(receiver)).filter(p=>/^\d+\.json$/.test(p))
      ensure(f.length<=1,"multiple real fixture PTYs")
      return f.length===1&&await parse(join(receiver,f[0]))
    })
    ensure(first.project==="B"&&/^terminal-\d+-\d+$/.test(first.terminalId)&&
      first.terminalId.split("-")[1]===String(host.pid),"wrong PTY owner")
    const verifyOwner=async ()=>{
      const files=(await readdir(receiver)).filter(p=>/^\d+\.json$/.test(p))
      checkJson(files,[first.pid+".json"],"child PID changed or extra process")
      const attempts=(await readdir(receiver)).filter(p=>/^attempt-\d+$/.test(p))
      checkJson(attempts,["attempt-"+first.pid],"unexpected native terminal-start attempt")
      ensure(await readFile(join(receiver,attempts[0]),"utf8")==="B","wrong-project native launch attempt")
      if(windows)ensure(PS("$p=Get-CimInstance Win32_Process -Filter 'ProcessId="+first.pid+
        "';if ($p -and $p.ParentProcessId -eq "+host.pid+
        " -and $p.ExecutablePath -ieq [IO.Path]::Combine($env:OMP_PROOF_ROOT,'omp-receiver.exe')){'owned'}",env)==="owned","unowned ConPTY child")
      else ensure(await realpath("/proc/"+first.pid+"/cwd")===paths[1]&&first.parent===host.pid,"unowned real POSIX PTY child")
    }
    await verifyOwner()
    const ledger=()=>readFile(join(receiver,first.pid+".bin"))
    const sizeLog=async()=>String(await readIf(join(receiver,first.pid+".sizes"),"ascii")??"")
    const matchInput=async expected=>(await ledger()).equals(expected)
    ensure(await matchInput(Buffer.alloc(0)),"unintended input at launch")
    await click(inputScreen)
    await wait("initial-pty-focus",q=>q.focus==="pty")
    if(!retarget){
      await host.draft()
      await bounded("raw-draft-count",()=>matchInput(expectedDraft))
      await wait("real-draft-displayed",q=>q.rows?.draft)
    }
    const p=await bounded("wheel-hit",()=>o.hit(inputScreen))
    await host.wheel(p)
    const reading=(await wait("manual-native-reading",q=>q.rows?.manual&&q.rows.anchor>0&&q.rows.ratio[0]<q.rows.ratio[1])).rows
    const readShape=r=>[r.anchor,r.cols,r.rows,...r.ratio]
    const beforeHist=await inventory(sessions), beforeAgent=await inventory(agent)
    let initialPrefs
    const afterNoProfile=async()=>{
      checkJson(await inventory(sessions),beforeHist,"history inventory or bytes changed")
      checkJson(await inventory(agent),beforeAgent,"synthetic OMP profile changed")
      checkJson(prefs(await parse(settings)),initialPrefs,"non-navigation preference changed")
    }

    async function showOriginal(expectedReading=reading){
      await click(tab)
      const q=await wait("real-pty-reattached",q=>q.rows?.visible&&(retarget?q.rows.seeded:q.rows.draft))
      ensure(q.rows.domRetained&&await o.bind(),"original xterm instance replaced")
      checkJson(readShape(q.rows),readShape(expectedReading),"reading anchor or grid changed")
      await verifyOwner()
      return q
    }
    async function openChooser(){
      const before=await snap()
      await click(trigger)
      const q=await wait("chooser-search-focused",q=>!!q.dialog&&q.focus==="search")
      checkJson(q.toolbar,before.toolbar,"terminal toolbar relocated while modal visible")
      checkJson(q.stage,before.stage,"workspace geometry shifted while modal visible")
      return q
    }
    const expectOverview=()=>wait("exact-B-overview-focus",q=>!q.dialog&&q.focus==="overview"&&same(q.overviewPath,paths[1]))
    const waitPersist=path=>bounded("lastWorkspace-save",async()=>same((await parse(settings)).lastWorkspace,path))
    phase="ordinary-project-overview"
    await select(paths[0])
    await waitPersist(paths[0])
    // First normal save materializes defaults. Check all the seeded settings
    // survived, then compare the complete normalized settings after that save.
    initialPrefs=prefs(await parse(settings))
    for(const [k,v] of Object.entries(prefs(seededSettings)))
      checkJson(initialPrefs[k],v,"seeded persistent setting changed")
    await showOriginal()
    await click(".workspace-overview-button")
    await wait("ordinary-Overview-stays-Alpha",q=>same(q.overviewPath,paths[0]))
    await showOriginal()
    if(retarget){
      const search=".project-switcher input[type=search]"
      const seen=()=>host.apply(()=>window.__ompNative31.readProject())
      const expectProjects=async(at,next)=>{
        const pathsSeen=await seen()
        checkJson(pathsSeen.slice(at).map(p=>paths.findIndex(q=>same(q,p))),[0,next],"unexpected native selection sequence")
      }
      const justC=q=>q.dialog?.results.length===1&&same(q.dialog.results[0],paths[2])&&
        same(q.dialog?.cmd?.visiblePath,paths[1])&&q.totalTabs===1
      const stillA=async(where,focus)=>{
        const q=await snap(), saved=(await parse(settings)).lastWorkspace
        if(!justC(q)||!same(q.projectPath,paths[0])||!same(saved,paths[0])||
          !q.documentFocus||q.focus!==focus||!await matchInput(expectedDraft)){
          const project=p=>paths.findIndex(x=>same(x,p))
          console.log("NATIVE_V31_540_STATE_REJECTED",JSON.stringify({
            where,ui:project(q.projectPath),saved:project(saved),chooser:!!q.dialog,focus:q.focus,bytes:(await ledger()).length
          }))
          throw new Error("retarget changed selection, dialog, focus, or PTY")
        }
        await verifyOwner()
      }
      async function filteredAction(capture){
        await openChooser()
        await host.filterText()
        await wait("single-exact-C-in-search",q=>justC(q)&&q.focus==="search")
        await stillA("unique-C","search")
        if(capture&&process.env.OMP_PROOF_CAPTURE_DIR){
          const folder=resolve(process.env.OMP_PROOF_CAPTURE_DIR)
          ensure(dirname(folder)===tmp&&join(tmp,"omp540-owned-result")===folder,"invalid chooser screenshot directory")
          try {
            const png=await host.chooserPng()
            if(!png)throw new Error("element PNG unavailable")
            await stillA("screenshot","search")
            await mkdir(folder,{mode:0o700})
            await writeFile(join(folder,"chooser.png"),png,{flag:"wx",mode:0o600})
            console.log("NATIVE_V31_540_CHOOSER_PNG",JSON.stringify({
              viewport:[1000,650],scale:16,dialogOnly:true,synthetic:true,sha256:makeActual(png)
            }))
          } catch(e){
            console.log("NATIVE_V31_540_CHOOSER_PNG_UNAVAILABLE",safeErr(e))
          }
        }
        await checkedKey("540-Shift-Tab","shift-tab","search",()=>wait("action-B",q=>justC(q)&&q.focus==="action"))
        await stillA("shortcut-ready","action")
      }
      async function holdOwned(name){
        const at=await focusBarrier(name+"-clear","app",false,"action")
        held=true
        await host.down()
        await bounded("INCOMPLETE-trusted-action-repeat",async()=>{
          const keys=mainEvents(await o.events(),at.cursor)
          return keys.length>=2&&keys.every((e,i)=>genuine(e,"action")&&e.targetActive===true&&
            e.type==="keydown"&&e.repeat===(i>0))
        },3000)
        await stillA(name+"-held","action")
        const down=await focusBarrier(name+"-held","app",true,"action")
        return {at,down}
      }

      phase="540-positive-action-B"
      await filteredAction(false)
      const markB=(await seen()).length-1
      const b=await holdOwned("positive-B")
      await host.up()
      held=false
      await bounded("trusted-matching-B-up",async()=>{
        const keys=mainEvents(await o.events(),b.at.cursor)
        const up=keys.at(-1)
        return keys.length>=3&&up?.type==="keyup"&&genuine(up,"action")&&up.targetActive===true&&!up.repeat&&
          keys.filter(e=>e.type==="keyup").length===1
      },2500)
      await expectOverview()
      await waitPersist(paths[1])
      ensure(!await host.returnDown()&&await matchInput(expectedDraft),"B release leaked input")
      await expectProjects(markB,1)
      await verifyOwner()
      await afterNoProfile()
      console.log("NATIVE_V31_540_POSITIVE_B",JSON.stringify({transition:["A","B"],onRelease:true,bytes:0}))

      phase="540-retarget-action-to-search"
      await select(paths[0])
      await waitPersist(paths[0])
      await showOriginal()
      await filteredAction(true)
      const markC=(await seen()).length-1
      const c=await holdOwned("retarget")
      await click(search)  // Mouse only: a keyboard Tab can stop X11 Return autorepeat.
      const native=host.focusState("app")
      ensure(sameOwner(c.down,native)&&native.returnDown,"physical hold or owner changed during retarget")
      const trace=await bounded("INCOMPLETE-trusted-repeat-on-search",async()=>{
        const a=host.focusState("app"), events=await o.events(), z=host.focusState("app")
        checkJson(a,z,"X11 owner changed during retarget repeat sample")
        ensure(sameOwner(c.down,z)&&z.returnDown,"missing same held Enter")
        const keys=mainEvents(events,c.down.cursor)
        return keys.find(e=>e.type==="keydown"&&e.focus==="search"&&e.repeat===true&&
          e.targetActive===true&&genuine(e,"search"))
      },3000)
      console.log("NATIVE_V31_540_RETARGET_REPEAT",JSON.stringify({event:trace,x11:host.focusState("app")}))
      const move=c.down.cursor-c.at.cursor
      await stillA("repeat-at-search","search")
      await focusBarrier("repeat-at-search","app",true,"search")
      proveOwnedRetarget((await o.events()).slice(c.at.cursor),move,false)
      await host.up()
      held=false
      await bounded("matching-trusted-search-up",async()=>mainEvents(await o.events(),c.at.cursor).some(e=>e.type==="keyup"),2500)
      const released=await focusBarrier("released-at-search","app",false,"search")
      await pause(140)
      await stillA("release-at-search","search")
      const rows=(await o.events()).slice(c.at.cursor)
      ensure(released.cursor-c.at.cursor<=rows.length,"invalid release cursor")
      const eventProof=proveOwnedRetarget(rows,move,true)
      checkJson((await seen()).slice(markC).map(p=>paths.findIndex(q=>same(q,p))),[0],"held Enter changed project")
      await afterNoProfile()

      phase="540-fresh-search-C"
      await checkedKey("fresh-search-Enter","enter","search",()=>
        wait("only exact C selected",q=>!q.dialog&&same(q.overviewPath,paths[2])))
      await waitPersist(paths[2])
      await expectProjects(markC,2)
      ensure(await matchInput(expectedDraft),"ordinary C sent PTY input")
      await showOriginal()
      await click(inputScreen)
      await wait("same-B-pty",q=>q.documentFocus&&q.focus==="pty")
      ensure(await matchInput(expectedDraft)&&!await host.returnDown(),"unsafe deliberate CR control")
      const beforeCR=await focusBarrier("before-deliberate-CR","app",false,"pty")
      await checkedKey("deliberate-PTY-Enter","enter","pty")
      await bounded("one-PTY-CR",()=>matchInput(Buffer.from([13])),2500)
      await pause(180)
      const keys=mainEvents(await o.events(),beforeCR.cursor)
      ensure(keys.length===2&&keys[0].type==="keydown"&&keys[1].type==="keyup"&&
        keys.every(e=>genuine(e,"pty")&&e.targetActive===true&&e.repeat===false)&&
        await matchInput(Buffer.from([13]))&&!await host.returnDown()&&(await snap()).findings.length===0,
        "extra or untrusted input after deliberate CR")
      await verifyOwner()
      await expectProjects(markC,2)
      await afterNoProfile()
      console.log("NATIVE_V31_540_LINUX_PASS",JSON.stringify({
        engine:host.engine,appHead:expectedHead,appTree:expectedTree,binarySha256:process.env.OMP_PROOF_BINARY_SHA256,
        before:"A",heldAt:"B-action",retargetedTo:"search",filtered:"C",
        inference:{"beforeRelease":"A","afterRelease":"A","fresh":"C"},eventProof,
        samePid:true,unexpectedBytes:0,deliberateCR:1,historyUnchanged:true,
        runtime:"real-PTY synthetic-receiver",advertisedVersion:"19.7.0",officialCli:false,windows:false
      }))
      return
    }
    const narrow=focusContinuation?null:await openChooser()
    const domFitOffset=(await o.grid()).length
    const ptyFitBefore=await sizeLog()
    const ptyGrid=ptyFitBefore.trim().split(/\r?\n/).at(-1)?.split(" ").map(Number)
    checkJson(ptyGrid,[reading.cols,reading.rows],"native PTY and WebView grids disagree")
    let shapes
    if(!focusContinuation){
      phase="exact-narrow-geometry"
      shapes=geometry(narrow,paths[1],actualName,paths,language)
      console.log("NATIVE_V31_NARROW_MEASUREMENT",JSON.stringify({engine:host.engine,language,shapes,grid:ptyGrid}))
      await checkedKey("search-Enter","enter","search",()=>
        wait("ordinary-search-Enter-keeps-multi-result",q=>q.focus==="search"&&q.dialog?.results.length===3))
      await checkedKey("search-Shift-Tab","shift-tab","search",()=>
        wait("physical-Shift-Tab-reaches-action",q=>q.focus==="action"))
      await checkedKey("action-Tab","tab","action",()=>
        wait("physical-Tab-returns-search",q=>q.focus==="search"))
      await checkedKey("search-Shift-Tab-again","shift-tab","search",()=>
        wait("action-before-Enter",q=>q.focus==="action"))
      await checkedKey("action-Enter","enter","action",expectOverview)
      await waitPersist(paths[1])
      ensure(await matchInput(expectedDraft),"native chooser Enter leaked bytes")
      await showOriginal()
      await afterNoProfile()
    }
    checkJson((await o.grid()).slice(domFitOffset),[],"navigation causes WebView terminal resize")
    ensure(await sizeLog()===ptyFitBefore,"navigation causes native PTY resize")
    if(optionalMode==="geometry"){
      console.log("NATIVE_V31_GEOMETRY_NAVIGATION_ONLY",JSON.stringify({
        engine:host.engine,language,shapes,grid:ptyGrid,anchor:reading.anchor,oneChild:true,heldAcrossBlur:"not run"
      }))
      return
    }

    const noSwitch=q=>q.totalTabs===1&&same(q.projectPath,paths[0])&&same(q.dialog?.current,paths[0])&&
      same(q.dialog?.cmd?.visiblePath,paths[1])&&q.dialog.results.length===3&&
      q.dialog.results.every((path,i)=>same(path,paths[i]))
    async function unchanged(prior,mode,point){
      const bytes=await ledger()
      if(bytes.equals(prior))return
      const extra=bytes.subarray(prior.length)
      console.log("NATIVE_V31_HELD_INPUT_REJECTED",JSON.stringify({mode,point,
        unexpectedBytes:extra.length,unexpectedCR:extra.filter(x=>x===13).length,
        prefixPreserved:bytes.subarray(0,prior.length).equals(prior)}))
      throw new Error("Unintended input outside the deliberate Enter press")
    }
    async function stillAlpha(prior,mode,point,focused){
      const q=await snap()
      ensure(noSwitch(q)&&q.documentFocus===focused&&(!focused||q.focus==="action"),
        "held or cancelled action changed chooser or selection at "+point)
      ensure(same((await parse(settings)).lastWorkspace,paths[0]),"premature project save")
      await unchanged(prior,mode,point)
    }
    async function ordinaryChoice(){
      // The long equal names may put the third row below the visible area.
      // Use native focus traversal and Space rather than synthetic scrolling.
      await click(".project-switcher input[type=search]")
      await wait("ordinary-search-after-cancel",q=>noSwitch(q)&&q.focus==="search")
      for(let i=0;i<3;i++)
        await checkedKey("ordinary-row-"+i,"tab",i?"result":"search",()=>
          wait("native-ordinary-focus-"+i,q=>noSwitch(q)&&q.focus==="result"&&same(q.dialog.focusedResult,paths[i])))
      await checkedKey("ordinary-space-C","space","result",()=>
        wait("ordinary-duplicate-name-C",q=>!q.dialog&&same(q.overviewPath,paths[2])))
      await waitPersist(paths[2])
    }
    function proveHeld(rows,mode,complete,focusEpoch){
      const keys=mainEvents(rows,0)
      const downs=keys.filter(e=>e.type==="keydown")
      const ups=keys.filter(e=>e.type==="keyup")
      ensure(downs.length>=2&&downs.every((e,i)=>genuine(e,"action")&&e.repeat===(i>0)),
        "missing trusted initial or repeated action Enter")
      const inView=complete&&mode!=="outside"
      ensure(ups.length===(inView?1:0)&&(!inView||
        (keys.at(-1)===ups[0]&&genuine(ups[0],"action")&&!ups[0].repeat)),
        "wrong early outside or unmatched keyup")
      const transitions=rows.filter(e=>e.type==="focus"||e.type==="blur")
      if(!complete||mode==="observed"){
        ensure(!transitions.length,"unexpected focus loss before release")
      }else if(!focusEpoch){
        ensure(transitions.length===2&&transitions[0].type==="blur"&&transitions[1].type==="focus"&&
          transitions.every(e=>e.trusted)&&rows.indexOf(downs[1])<rows.indexOf(transitions[0])&&
          (!inView||rows.indexOf(ups[0])>rows.indexOf(transitions[1])),
          "missing ordered trusted blur and return")
      }
      return downs.length-1
    }
    async function heldCase(mode,prior,readingState){
      phase="action-Enter-"+mode
      await select(paths[0])
      await waitPersist(paths[0])
      await showOriginal(readingState)
      await openChooser()
      await checkedKey("focus-held-"+mode,"shift-tab","search",()=>
        wait("action-before-held-Enter",q=>noSwitch(q)&&q.focus==="action"))
      ensure(!await host.returnDown(),"unexpected physical hold before test")
      const start=(await o.events()).length
      let deliveredOutside=false,focusEpoch=null,physical=null
      const trace={}
      try{
        held=true
        await host.down()
        await bounded("action-start",async()=>mainEvents(await o.events(),start).length,2500)
        await stillAlpha(prior,mode,"first-down",true)
        if(!focusContinuation)await host.down()
        await bounded("action-repeat",async()=>mainEvents(await o.events(),start).length>=2,2500)
        ensure(await host.returnDown(),"missing actual held Return state")
        await stillAlpha(prior,mode,"repeat",true)
        proveHeld((await o.events()).slice(start),mode,false)
        if(mode!=="observed"){
          if(focusContinuation)trace.before=await focusBarrier("app-before-away","app",true,"action")
          await host.away()
          if(focusContinuation)trace.away=await focusBarrier("sink-held","sink",true)
          else await wait("observed-Desktop-blur",q=>!q.documentFocus)
          await stillAlpha(prior,mode,"blur",false)
          if(mode==="outside"){
            deliveredOutside=await host.releaseAway()
            ensure(deliveredOutside===true,"missing receipt from owned release sink")
            held=false
            if(focusContinuation)trace.awayUp=await focusBarrier("sink-released","sink",false)
            await stillAlpha(prior,mode,"outside",false)
          }
          await host.activate(true)
          if(focusContinuation)trace.returned=await focusBarrier("app-returned","app",held,"action")
          else await wait("observed-Desktop-return",q=>q.documentFocus&&q.focus==="action")
          await stillAlpha(prior,mode,"return",true)
          ensure(await host.returnDown()===held,"wrong physical Return state on return")
        }
        if(held){
          await host.up()
          held=false
          await bounded("trusted-return-release",async()=>
            mainEvents(await o.events(),start).some(e=>e.type==="keyup"),2500)
        }
        ensure(!await host.returnDown(),"Return still physically down")
        if(mode==="observed"){
          await expectOverview()
          await waitPersist(paths[1])
        }else{
          await pause(180)
          await stillAlpha(prior,mode,"cancelled",true)
        }
        if(focusContinuation)trace.finish=await focusBarrier("cancelled-"+mode,"app",false,"action")
        const resolved=await o.events()
        if(focusContinuation){
          focusEpoch=verifyLinuxFocusEpoch(resolved,start,mode,trace)
          const transitions=resolved.slice(start,trace.finish.cursor).flatMap((e,i)=>
            isWindowEvent(e)?[{cursor:start+i,...e}]:[])
          ensure(transitions.length<=32,"Linux focus evidence exceeded its bound")
          console.log("NATIVE_V31_FOCUS_EPOCH",JSON.stringify({mode,...focusEpoch,transitions}))
        }
        const repeats=proveHeld(resolved.slice(start),mode,true,focusEpoch)
        await unchanged(prior,mode,"resolved")
        if(mode!=="observed")await ordinaryChoice()
        await showOriginal(readingState)
        await click(inputScreen)
        await wait("original-PTY-after-action",q=>q.documentFocus&&q.focus==="pty")
        await pause(180)
        await unchanged(prior,mode,"before-positive")
        // A later click or tab traversal cannot stand in for the missing keyup.
        const freshOutside=focusContinuation&&mode==="outside"
        const pulseMark=freshOutside?await focusBarrier("before-first-fresh-Enter","app",false,"pty"):null
        const beforePress=await o.events()
        const at=pulseMark?.cursor??beforePress.length
        ensure(at===beforePress.length,"input arrived before deliberate press")
        if(focusEpoch)ensure(!beforePress.slice(trace.finish.cursor).some(isWindowEvent),"X11 focus changed after cancellation")
        proveHeld(beforePress.slice(start),mode,true,focusEpoch)
        ensure(!await host.returnDown(),"unexpected hold before deliberate press")
        const expected=Buffer.concat([prior,Buffer.from("\r")])
        if(freshOutside){
          physical={before:host.focusState("app")}
          ensure(sameOwner(pulseMark,physical.before)&&!physical.before.returnDown,"first fresh Return not clear")
          held=true
          await host.down()
          physical.down=host.focusState("app")
          await host.up()
          held=false
          physical.up=host.focusState("app")
          const firstFresh=await bounded("first-new-physical-Enter-observation",async()=>
            mainEvents(await o.events(),at)[0],2500)
          console.log("NATIVE_V31_FIRST_FRESH_ENTER",JSON.stringify({mode,first:firstFresh,physical}))
        }else await host.key("enter")
        const press=await bounded("deliberate-Enter-events",async()=>{
          const keys=mainEvents(await o.events(),at)
          return keys.length>=2&&keys
        },2500)
        console.log("NATIVE_V31_DELIBERATE_TRACE",JSON.stringify({mode,
          keys:press.slice(0,4),byteDelta:(await ledger()).length-prior.length}))
        let firstFreshRepeat=null
        if(freshOutside)firstFreshRepeat=provePhysicalPtyEnter(press,physical)
        else ensure(press.length===2&&press[0].type==="keydown"&&press[1].type==="keyup"&&
          press.every(e=>genuine(e,"pty")&&!e.repeat),"wrong deliberate PTY Enter pair")
        try{
          await bounded("deliberate-CR-positive-control",()=>matchInput(expected))
        }catch(error){
          const bytes=await ledger()
          if(freshOutside)console.log("NATIVE_V31_FIRST_FRESH_PTY_REJECTED",JSON.stringify({
            firstFreshRepeat,byteDelta:bytes.length-prior.length,prefixPreserved:bytes.subarray(0,prior.length).equals(prior)
          }))
          throw error
        }
        await pause(200)
        ensure((await matchInput(expected))&&mainEvents(await o.events(),at).length===2&&
          !await host.returnDown(),"expected one deliberate 0d only")
        await verifyOwner()
        await afterNoProfile()
        await waitPersist(mode==="observed"?paths[1]:paths[2])
        ensure((await snap()).findings.length===0,"observer limit reached")
        const receipt={mode,anchor:readingState.anchor,samePid:true,trustedActionRepeats:repeats,
          projectWhileHeld:"A",projectAfterRelease:mode==="observed"?"B":"A",
          ordinaryNextChoice:mode==="observed"?null:"C",outsideReceipt:deliveredOutside,
          desktopObservedKeyup:mode!=="outside",unexpectedBytes:0,unexpectedCR:0,deliberateCR:1}
        if(focusEpoch)Object.assign(receipt,{focusEpoch,firstFreshRepeat,firstFreshPhysical:freshOutside})
        console.log("NATIVE_V31_RELEASE_CASE",JSON.stringify(receipt))
        return {expected,receipt}
      }catch(error){
        const events=(await o.events().catch(()=>[])).slice(start)
        const bytes=await ledger().catch(()=>null)
        const relevant=events.filter(e=>isWindowEvent(e)||mainEvents([e],0).length)
        const focusRows=events.flatMap((e,i)=>isWindowEvent(e)?[{cursor:start+i,...e}]:[])
        console.log("NATIVE_V31_RELEASE_INCOMPLETE",JSON.stringify({mode,deliveredOutside,
          byteDelta:bytes?bytes.length-prior.length:null,eventCount:relevant.length,
          first:relevant.slice(0,3),last:relevant.slice(-5),
          ...(focusContinuation?{trace,physical,focusCount:focusRows.length,focusRows:focusRows.slice(0,32)}:{})}))
        throw error
      }
    }
    const observed=focusContinuation?null:await heldCase("observed",expectedDraft,reading)
    async function nextReading(){
      const current=(await snap()).rows
      if(current?.manual&&current.anchor>0&&current.ratio[0]<current.ratio[1])return current
      await host.wheel(await bounded("manual-reading-reset-hit",()=>o.hit(inputScreen)))
      return (await wait("manual-reading-before-cancel",q=>
        q.rows?.manual&&q.rows.anchor>0&&q.rows.ratio[0]<q.rows.ratio[1])).rows
    }
    const blur=await heldCase("blur",observed?.expected??expectedDraft,await nextReading())
    const outside=await heldCase("outside",blur.expected,await nextReading())
    checkJson((await o.grid()).slice(domFitOffset),[],"navigation causes WebView terminal resize")
    ensure(await sizeLog()===ptyFitBefore,"navigation causes native PTY resize")
    if(focusContinuation){
      console.log("NATIVE_V31_LINUX_FOCUS_CONTINUATION",JSON.stringify({
        engine:host.engine,language,appHead:expectedHead,appTree:expectedTree,
        binarySha256:process.env.OMP_PROOF_BINARY_SHA256,grid:ptyGrid,
        runtime:"synthetic-receiver",advertisedVersion:"19.7.0",officialCli:false,windows:false,
        blur:blur.receipt,outside:outside.receipt,deliberateCRTotal:2,
        historyUnchanged:true,nonNavigationPreferencesUnchanged:true
      }))
      return
    }
    console.log("NATIVE_V31_EXACT_ACCEPTANCE",JSON.stringify({
      engine:host.engine,language,appTree:expectedTree,binarySha256:process.env.OMP_PROOF_BINARY_SHA256,shapes,grid:ptyGrid,
      runtime:"synthetic-receiver",advertisedVersion:"19.7.0",officialCli:false,
      observed:observed.receipt,blur:blur.receipt,outside:outside.receipt,deliberateCRTotal:3,
      historyUnchanged:true,nonNavigationPreferencesUnchanged:true
    }))
  } catch(e) {
    console.error("Native V3.1 evidence incomplete at phase "+phase+": "+safeErr(e))
    throw new Error("Owned native V3.1 scenario did not complete")
  } finally{
    if(held&&host){try{await host.up()}catch{try{await host.releaseAway()}catch{}}}
    await writeFile(join(root,"receiver","stop"),"",{flag:"wx"}).catch(()=>{})
    if(host)try{await host.close()}catch{}
  }
}

async function main(){
  ensure(process.env.GITHUB_ACTIONS==="true"&&process.env.RUNNER_ENVIRONMENT==="github-hosted"&&
    process.env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&
    process.env.GITHUB_REF==="refs/heads/dot/proof-540-combined-linux"&&process.env.GITHUB_EVENT_NAME==="push",
    "Only admitted isolated hosted proof branch")
  ensure(process.env.OMP_PROOF_BASE===expectedBase&&process.env.OMP_PROOF_HEAD===expectedHead&&
    process.env.OMP_PROOF_APP_TREE===expectedTree&&
    process.env.OMP_PROOF_PATCH_SHA256===expectedPatch,"wrong exact source admission")
  ensure((retarget||focusContinuation)&&process.platform==="linux",
    "only Linux PR 540 retarget and focus proofs")
  const language=process.env.OMP_PROOF_LANGUAGE
  ensure(language in labels,"unsupported test locale")
  const tmp=await realpath(process.env.RUNNER_TEMP)
  const origin=await realpath(process.env.OMP_PROOF_BINARY)
  const rel=relative(tmp,origin)
  ensure(rel&&!rel.startsWith("..")&&!isAbsolute(rel),"application is not staged in owned runner temp")
  let windowsPrefs
  if(windows){
    const folders=JSON.parse(PS(
      "[pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData');"+
      "Home=[Environment]::GetFolderPath('UserProfile');Local=[Environment]::GetFolderPath('LocalApplicationData');"+
      "Interactive=[Environment]::UserInteractive;Session=(Get-Process -Id $PID).SessionId}|ConvertTo-Json -Compress",
      ownedEnv))
    ensure(folders.Interactive&&folders.Session>0,"not a genuine interactive Windows runner")
    windowsPrefs=join(folders.Roaming,"com.ompdesk.desktop")
    for(const p of [windowsPrefs,join(folders.Local,"com.ompdesk.desktop"),join(folders.Home,".omp")])
      ensure(await absent(p),"default app/OMP profile already exists")
  } else ensure(!!ownedEnv.DISPLAY&&!!ownedEnv.XAUTHORITY&&ownedEnv.DISPLAY.startsWith(":"),"not the owned Xvfb display")
  await runCase(language,origin,tmp,windowsPrefs)
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(e=>{console.error(safeErr(e));process.exitCode=1})
