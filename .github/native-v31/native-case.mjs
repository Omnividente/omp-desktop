// Real debug Tauri app + system WebView + synthetic OS PTY. Never run this on a user's profile.
import {createHash} from "node:crypto"
import {isDeepStrictEqual} from "node:util"
import {readFile,readdir,realpath,mkdir,mkdtemp,writeFile,copyFile,chmod,lstat} from "node:fs/promises"
import {dirname,join,relative,resolve,isAbsolute} from "node:path"
import {fileURLToPath} from "node:url"
import {constants} from "node:fs"
import {windows,ensure,bounded,pause,PS,winHost,linuxHost,observe} from "./host.mjs"

const expectedBase="75a734a2b41b06fa4285b868795459386a96d1cc"
const expectedTree="d2f584552bd6f2ad5706933db12be1cf587e2771"
const optionalMode=process.env.OMP_PROOF_PHASE || "native"
const fixtureDir=dirname(fileURLToPath(import.meta.url))
const cleanKeys=(windows?["SystemRoot","WINDIR","SystemDrive","ComSpec","PATH","APPDATA","LOCALAPPDATA",
  "USERPROFILE","HOMEPATH","HOMEDRIVE","SystemDrive","ProgramFiles","ProgramFiles(x86)","ProgramW6432",
  "ProgramData","USERDOMAIN","USERNAME","COMPUTERNAME","OS","PATHEXT","PROCESSOR_ARCHITECTURE"]
 :["DISPLAY","XAUTHORITY","DBUS_SESSION_BUS_ADDRESS","LANG","LC_ALL","LOGNAME","USER"])
const clone=(obj)=>JSON.parse(JSON.stringify(obj))
const makeActual=bytes=>createHash("sha256").update(bytes).digest("hex")
const hash=async p=>makeActual(await readFile(p))
const fold=p=>String(p??"").replaceAll("\\","/")
const same=(a,b)=>a!=null&&b!=null&&fold(a)===fold(b)
// Object order is not state: Rust HashMap serialization can reorder fields.
// Unlike object properties, array order is meaningful.
export const checkJson=(actual,expected,code)=>ensure(isDeepStrictEqual(actual,expected),code)
const proofKeyCodes={"ctrl-n":"KeyN",enter:"Enter",tab:"Tab","shift-tab":"Tab"}
export function isProofKey(e,input,focus){
  const code=proofKeyCodes[input]
  return typeof code==="string"&&e.type==="keydown"&&e.code===code&&e.focus===focus&&
    e.trusted===true&&!e.repeat&&!e.composing&&!e.alt&&!e.meta&&
    e.shift===(input==="shift-tab")&&e.ctrl===(input==="ctrl-n")&&
    (input!=="enter"||e.k==="Enter")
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
  let root=await mkdtemp(join(tmp,"omp-v31-native-long-project-"))
  root=await realpath(root)
  let host,held=false,phase="fixture"
  const expectedDraft=Buffer.from("v3-draft")
  const positive=Buffer.concat([expectedDraft,Buffer.from("\r")])
  try {
    const paths=[join(root,"Alpha"),join(root,"B","Twin"),join(root,"C","Twin")]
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
      workspaceNames:{[workspaceKey(paths[1])]:actualName,[workspaceKey(paths[2])]:actualName},
      appFontSize:32,terminalFontSize:12}
    await writeFile(settings,JSON.stringify(seededSettings),{flag:"wx"})
    phase="native-client"
    host=windows?await winHost(root,env,exe):await linuxHost(root,env,exe,join(fixtureDir,"inert-gtk.py"))
    const o=await observe(host)
    const snap=()=>o.snapshot()
    const sample=cursor=>host.apply(v=>window.__ompNative31.keyboardEvidence(v),cursor??null)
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
    await wait("exact-1000x650-32px",q=>q.client[0]===1000&&q.client[1]===650&&q.dpi===1&&q.scale==="32px")
    await click(".project-rail-resize.is-width [role=separator]")
    await wait("native-separator-focus",q=>q.focus==="separator")
    await host.key("end")
    await wait("native-max-rail",q=>q.rail?.[0]===560&&q.rail?.[1]===560)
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
    await host.draft()
    await bounded("raw-draft-count",()=>matchInput(expectedDraft))
    await wait("real-draft-displayed",q=>q.rows?.draft)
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

    async function showOriginal(){
      await click(tab)
      const q=await wait("real-pty-reattached",q=>q.rows?.visible&&q.rows.draft)
      ensure(q.rows.domRetained&&await o.bind(),"original xterm instance replaced")
      checkJson(readShape(q.rows),readShape(reading),"reading anchor or grid changed")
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
    phase="exact-narrow-geometry"
    const shapes=geometry(await openChooser(),paths[1],actualName,paths,language)
    const domFitOffset=(await o.grid()).length
    const ptyFitBefore=await sizeLog()
    const ptyGrid=ptyFitBefore.trim().split(/\r?\n/).at(-1)?.split(" ").map(Number)
    checkJson(ptyGrid,[reading.cols,reading.rows],"native PTY and WebView grids disagree")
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
    checkJson((await o.grid()).slice(domFitOffset),[],"navigation causes WebView terminal resize")
    ensure(await sizeLog()===ptyFitBefore,"navigation causes native PTY resize")
    if(optionalMode==="geometry"){
      console.log("NATIVE_V31_GEOMETRY_NAVIGATION_ONLY",JSON.stringify({
        engine:host.engine,language,shapes,grid:ptyGrid,anchor:reading.anchor,oneChild:true,heldAcrossBlur:"not run"
      }))
      return
    }

    phase="held-Enter-with-OS-blur"
    await select(paths[0])
    await waitPersist(paths[0])
    await showOriginal()
    await openChooser()
    await host.key("shift-tab")
    await wait("action-before-held-Enter",q=>q.focus==="action")
    const start=(await o.events()).length
    held=true
    await host.down()
    await expectOverview()
    await waitPersist(paths[1])
    await host.away()
    await wait("observed-Desktop-blur",q=>!q.documentFocus)
    await host.activate()
    await wait("observed-Desktop-return",q=>q.documentFocus)
    await showOriginal()
    await click(inputScreen)
    await wait("mouse-reentered-original-PTY",q=>q.focus==="pty")
    const resumed=(await o.events()).length
    // Do not release/repress; repeating the same scan down is admissible only
    // if the renderer itself reports the trusted repeat sequence below.
    for(let i=0;i<3;i++){await host.down();await pause(75)}
    await pause(125)
    const preKey=await o.events()
    const boundary=preKey.slice(start)
    const repeats=preKey.slice(resumed).filter(e=>e.type==="keydown"&&e.k==="Enter"&&e.focus==="pty"&&e.trusted&&e.repeat)
    const accidental=(await ledger()).subarray(expectedDraft.length)
    const meta={engine:host.engine,language,shapes,grid:ptyGrid,anchor:reading.anchor,
      samePid:true,trustedPtyRepeats:repeats.length,unexpectedBytes:accidental.length,
      unexpectedCR:accidental.filter(x=>x===13).length}
    ensure(boundary.some(e=>e.type==="keydown"&&e.k==="Enter"&&e.focus==="action"&&e.trusted&&!e.repeat),
      "missing trusted initial held key")
    ensure(boundary.some(e=>e.type==="blur"&&e.trusted)&&boundary.some(e=>e.type==="focus"&&e.trusted),
      "missing trusted native blur or return")
    ensure(!boundary.some(e=>e.type==="keyup"&&e.k==="Enter"),"OS produced early Enter keyup")
    if(accidental.length){
      console.log("NATIVE_V31_HELD_INPUT_REJECTED",JSON.stringify(meta))
      throw new Error("Unintended input before deliberate key release")
    }
    ensure(repeats.length>=2,"need trusted actual post-blur repeat before acceptance")
    await host.up()
    held=false
    await bounded("real-keyup-after-hold",async()=>(await o.events()).slice(resumed).some(e=>e.type==="keyup"&&e.k==="Enter"&&e.trusted))
    await pause(180)
    ensure(await matchInput(expectedDraft),"key release itself emitted a byte")
    const deliberateAt=(await o.events()).length
    await host.key("enter")
    await bounded("deliberate-CR-positive-control",()=>matchInput(positive))
    const deliberate=(await o.events()).slice(deliberateAt).filter(e=>e.type==="keydown"&&e.k==="Enter")
    ensure(deliberate.length===1&&deliberate[0].trusted&&!deliberate[0].repeat&&deliberate[0].focus==="pty",
      "missing exactly one intentional trusted PTY Enter")
    await pause(200)
    ensure(await matchInput(positive),"exact deliberate 0d was not the only added byte")
    await verifyOwner()
    await afterNoProfile()
    await waitPersist(paths[1])
    ensure((await snap()).findings.length===0,"observer limit reached")
    console.log("NATIVE_V31_EXACT_ACCEPTANCE",JSON.stringify({...meta,deliberateCR:1,historyUnchanged:true,nonNavigationPreferencesUnchanged:true}))
  } catch(e) {
    console.error("Native V3.1 evidence incomplete at phase "+phase+": "+safeErr(e))
    throw new Error("Owned native V3.1 scenario did not complete")
  } finally{
    if(held&&host){try{await host.activate();await host.up()}catch{}}
    await writeFile(join(root,"receiver","stop"),"",{flag:"wx"}).catch(()=>{})
    if(host)try{await host.close()}catch{}
  }
}

async function main(){
  ensure(process.env.GITHUB_ACTIONS==="true"&&process.env.RUNNER_ENVIRONMENT==="github-hosted"&&
    process.env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&
    process.env.GITHUB_REF==="refs/heads/dot/proof-v31-native"&&process.env.GITHUB_EVENT_NAME==="push",
    "Only admitted isolated hosted proof branch")
  ensure(process.env.OMP_PROOF_BASE===expectedBase&&process.env.OMP_PROOF_APP_TREE===expectedTree,
    "wrong exact source admission")
  ensure(["geometry","native"].includes(optionalMode),"unsupported proof phase")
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
