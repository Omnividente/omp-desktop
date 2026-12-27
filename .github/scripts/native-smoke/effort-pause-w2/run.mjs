// Direct authenticated sideband + real packaged TUI. Deliberate user input
// goes only through the owned synthetic PTY driver. No Desktop WebView claim.
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { spawn, spawnSync, execFileSync } from "node:child_process"
import { createReadStream, realpathSync } from "node:fs"
import { mkdir, mkdtemp, readFile, lstat, realpath, rename, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { createServer as createProvider } from "node:http"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { join, relative, isAbsolute, sep, resolve } from "node:path"
import { attestWindows, countWindowsCli, isPid, summarizeStartup, summarizeRecord, startupPassed, startupAdmitted } from "./startup.mjs"
import { setTimeout as delay } from "node:timers/promises"

const H = "27de5994477ec0b28c0285f5edc1ef94a921b30b"
const T = "a3b88cd684ff53a1196a3abd2fd73ff1084d169f"
const REF = "refs/heads/dot/proof-c2-effort-pause-stock-w2-once"
const bridgeHash = "4dcbb515a3a463fe2cc7ea2626ad79e16ffaccb4fd7accdc402997245b9ce6ab"
const e = process.env, windows = process.platform === "win32"
const ok = (condition, code) => { if (!condition) throw Error(code) }
const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim()
const hash = async file => { const h = createHash("sha256"); for await (const chunk of createReadStream(file)) h.update(chunk); return h.digest("hex") }
const sha = windows ? "39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872" : "91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a"
const size = windows ? 388811008 : 388647440
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
const inside = (root,p) => { const r = relative(root,p); return r !== "" && r !== ".." && !r.startsWith(".."+sep) && !isAbsolute(r) }
const absent = async p => { try { await lstat(p); throw Error("ordinary-profile-present") } catch (x) { if (x.code !== "ENOENT") throw x } }
const until = async (label, probe, ms=15000) => {
  const end = Date.now()+ms
  do { const value=await probe(); if (value) return value; await delay(80) } while (Date.now()<end)
  throw Error(label)
}
ok(e.GITHUB_ACTIONS==="true" && e.RUNNER_ENVIRONMENT==="github-hosted" && e.RUNNER_ARCH==="X64" &&
  e.GITHUB_REPOSITORY==="Omnividente/omp-desktop" && e.GITHUB_EVENT_NAME==="push" &&
  e.GITHUB_REF===REF && e.GITHUB_RUN_ATTEMPT==="1" && windows&&e.RUNNER_OS==="Windows", "hosted-only")
ok(git("rev-parse","HEAD")===e.GITHUB_SHA && git("show","-s","--format=%P","HEAD")===H &&
  git("rev-parse",H+"^{tree}")===T && !git("status","--porcelain","--untracked-files=no"), "revision")
const root = await mkdtemp(join(await realpath(e.RUNNER_TEMP),"pause-")), p=n=>join(root,n)
const resultFile = join(e.RUNNER_TEMP,"native-evidence","pause-result.json")
const cli = await realpath(join(e.RUNNER_TEMP,windows?"omp.exe":"omp"))
const driver = await realpath(join(e.RUNNER_TEMP,"pause-driver","debug",windows?"omp-effort-pause-native-proof.exe":"omp-effort-pause-native-proof"))
const bridge = await realpath("src-tauri/resources/session-effort.ts")
let stage="verified-files", proc, pipe, socket, provider, providerConnections=0, providerRequests=0, exitRecord, pending=null
let ordinaryPaths=[],driverPid,runtimeOwner,launchAt,fixture,control,driverExit,readStartup,readObserver,inputAcks=0
const closedFailures=new Set([ "bridge-binding", "bridge-connected", "bridge-mutated", "bridge-not-connected", "bridge-paused", "bridge-ready", "cleanup", "clear-consumed", "clear-generation", "clear-pending", "cli-still-running", "driver-exit", "driver-exit-timeout", "effort-journal", "effort-receipt", "enter-receipt", "file-digest", "fixture-drive", "frame-cap", "fresh-after-thaw", "hosted-only", "initial", "native-driver", "native-operation", "native-readback", "observer-cap", "observer-error", "observer-json", "observer-owner-mismatch", "observer-pid-invalid", "observer-sequence", "observer-template", "one-effort-record", "ordinary-home", "ordinary-profile-present", "owned-draft", "pause-binding", "pause-held", "pause-late-state", "pause-released", "paused-after-reject", "pending-clear-model-refusal", "persisted-boundary", "preexisting-cli", "protocol-provider-input", "provider-call", "pty-child", "reply", "reply-timeout", "revision", "runtime-version", "shutdown", "sideband-frame", "startup-admission", "startup-cap", "startup-identity", "startup-json", "startup-ownership", "startup-record", "startup-record-missing", "stock-ready", "type-receipt", "unchanged-effort-journal", "unexpected-setter-receipt", "unix-socket-path", "unsolicited-frame", "veto-complete"])
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:1,os:e.RUNNER_OS,
  runtimeRelease:495641735,runtimeSha:sha,bridgeSha:bridgeHash,scope:"packaged-stock-tui-direct-protocol-synthetic-process-pause-not-project-move",
  status:"running",stages:[],checks:{},providerConnections:0,providerRequests:0,
  diagnostic:{priorWitness:"ab49d85e269e285c9a53616f0a5e0c1fdb7e6bc2",startup:null,ownership:null,observer:null,preflight:false,cleanup:{}}}
const checkpt=async()=>{const tmp=resultFile+".new";await writeFile(tmp,JSON.stringify({...result,stage,providerConnections,providerRequests},null,2)+"\n");await rename(tmp,resultFile)}
const mark=async name=>{stage=name;result.stages.push(name);await checkpt()}
const write=(f,v)=>writeFile(f,v,{flag:"wx",mode:0o600})
const token=randomUUID().replaceAll("-","")
const endpoint=windows?'\\\\.\\pipe\\omp-pause-'+randomUUID():p("effort.sock")
try {
  ok(await hash(cli)===sha && (await stat(cli)).size===size && await hash(bridge)===bridgeHash, "file-digest")
  result.ptyDriverSha=await hash(driver)
  await checkpt()
  await mark("synthetic-profile")
  const ordinaryHomes=windows?[e.USERPROFILE,e.HOME].filter(Boolean):[e.HOME]
  ok(ordinaryHomes.length>0&&ordinaryHomes.every(x=>isAbsolute(x)&&!inside(root,x)), "ordinary-home")
  ordinaryPaths=[...new Set(ordinaryHomes.flatMap(x=>[join(x,".omp"),join(x,".codex")]))]
  for (const q of ordinaryPaths) await absent(q)
  for(const n of ["workspace","daemon","home","tmp","config","data","cache","codex","control"])await mkdir(p(n),{mode:0o700})
  const home=await realpath(p("home")),workspace=await realpath(p("workspace"))
  control=await realpath(p("control"))
  const allow=windows?["SystemRoot","WINDIR","COMSPEC","SYSTEMDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432","PATHEXT","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","USERNAME"]:["USER","LOGNAME"]
  const childEnv={...Object.fromEntries(allow.filter(k=>e[k]).map(k=>[k,e[k]])),
    PATH:windows?join(e.SystemRoot,"System32")+";"+e.SystemRoot:"/usr/bin:/bin",
    HOME:home,USERPROFILE:home,TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),
    PI_CODING_AGENT_DIR:join(home,".omp","agent"),CODEX_HOME:p("codex"),OMP_DAEMON_DIR:p("daemon"),
    HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",
    OMP_OFFLINE:"1",OMP_SKIP_SETUP:"1",OMP_DAEMON_IDLE_GRACE_MS:"1000",PI_NO_TITLE:"1",
    OTEL_SDK_DISABLED:"true",AWS_EC2_METADATA_DISABLED:"true",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",
    NO_UPDATE_NOTIFIER:"1",TERM:"xterm-256color",COLORTERM:"truecolor",LANG:"C.UTF-8"}
  if(windows){
    const drive=/^([A-Za-z]:)(\\.*)$/.exec(home)
    ok(drive,"fixture-drive")
    for(const n of ["home/AppData","home/AppData/Roaming","home/AppData/Local"])
      await mkdir(p(n),{mode:0o700})
    Object.assign(childEnv,{HOMEDRIVE:drive[1],HOMEPATH:drive[2],APPDATA:p("home/AppData/Roaming"),LOCALAPPDATA:p("home/AppData/Local")})
  }else{
    Object.assign(childEnv,{XDG_CONFIG_HOME:p("config"),XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp")})
  }
  const agent=childEnv.PI_CODING_AGENT_DIR,sessions=join(agent,"sessions")
  await mkdir(sessions,{recursive:true,mode:0o700})
  provider=createProvider((req,res)=>{providerRequests++;res.writeHead(503,{"Content-Type":"text/plain"});res.end("Offline witness: forbidden provider request")})
  provider.on("connection",()=>providerConnections++)
  provider.listen(0,"127.0.0.1");await once(provider,"listening");provider.unref()
  const providerId="fixture-local",modelId="gpt-5.3-codex",model=providerId+"/"+modelId,secondId="fixture-second",second=providerId+"/"+secondId
  // Exact synthetic vllm provider shape reused from prior real OMP 19.8.14 proof.
  const yaml=["providers:","  fixture-local:","    type: vllm","    api: openai-completions",
    "    baseUrl: http://127.0.0.1:"+provider.address().port+"/v1","    apiKey: synthetic-only-not-a-credential","    models:",
    "      - id: "+modelId,"        name: "+modelId,"        reasoning: true","        input: [text]",
    "        contextWindow: 1000000","        maxTokens: 4096","        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}",
    "        thinking:","          mode: effort","          efforts: [low, medium, high, xhigh]","          defaultLevel: high",
    "      - id: "+secondId,"        name: "+secondId,"        reasoning: true","        input: [text]",
    "        contextWindow: 1000000","        maxTokens: 4096","        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}",
    "        thinking:","          mode: effort","          efforts: [low, medium, high, xhigh]","          defaultLevel: high"].join("\n")+"\n"
  const line=x=>JSON.stringify(x)+"\n"
  const config=line({enabledModels:[model,second],modelRoles:{default:model},defaultThinkingLevel:"high",models:{offline:true},
    startup:{checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:"off"},compaction:{enabled:false},autoResume:false})
  const modelsFile=join(agent,"models.yml"),configFile=join(agent,"config.yml")
  await write(modelsFile,yaml);await write(configFile,config)
  const id="019b2467-5e00-7000-8000-000000000549", timestamp="2026-12-15T19:09:00.000Z",
    title="Isolated pause witness",file=join(sessions,timestamp.replace(/[:.]/g,"-")+"_"+id+".jsonl")
  const rows=[],header={type:"session",version:3,id,timestamp,cwd:workspace,title,titleSource:"user"}
  const add=(type,data)=>rows.push({type,id:(rows.length+1).toString(16).padStart(8,"0"),parentId:rows.at(-1)?.id??null,timestamp,...data})
  add("model_change",{model,role:"default"});add("thinking_level_change",{thinkingLevel:"high",configured:"high"})
  const msg=(role,text)=>({role,timestamp:Date.parse(timestamp),content:[{type:"text",text}]})
  add("message",{message:msg("user","saved synthetic question")})
  add("message",{message:{...msg("assistant","saved synthetic answer"),provider:providerId,model:modelId,api:"openai-completions",stopReason:"stop",
    usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}})
  const slot={type:"title",v:1,title,source:"user",updatedAt:timestamp,pad:""}
  slot.pad=" ".repeat(256-Buffer.byteLength(line(slot)))
  await write(file,line(slot)+line(header)+rows.map(line).join(""))
  fixture={home,workspace,control,id,file:await realpath(file)}
  const observerTemplate=await readFile(new URL("./observer.ts",import.meta.url),"utf8")
  ok(observerTemplate.split("__PAUSE_FIXTURE__").length===2,"observer-template")
  const observer=p("observer.ts"),observerSource=observerTemplate.replace("__PAUSE_FIXTURE__",JSON.stringify(fixture))
  await write(observer,observerSource)
  const version=spawnSync(cli,["--version"],{cwd:workspace,env:childEnv,stdio:["ignore","pipe","pipe"],timeout:10000,maxBuffer:256,windowsHide:true})
  ok(version.status===0&&!version.error&&/^omp\/19\.8\.14\r?\n$/.test(version.stdout.toString("utf8")),"runtime-version")
  result.runtimeVersion="19.8.14"
  for (const q of ordinaryPaths) await absent(q)
  await mark("launch-packaged-tui")
  if(!windows)ok(Buffer.byteLength(endpoint)<=100,"unix-socket-path")
  let connections=0,wire="",connected=false,driverError=false
  pipe=createServer(s=>{
    if(++connections!==1){s.destroy();return}
    socket=s;connected=true;socket.setEncoding("utf8")
    socket.on("data",chunk=>{
      try {
        wire+=chunk;ok(Buffer.byteLength(wire)<=16*1024,"frame-cap")
        if(!wire.includes("\n"))return
        const lines=wire.split("\n");wire=lines.pop()
        ok(lines.length===1&&pending,"unsolicited-frame")
        const v=JSON.parse(lines[0])
        ok(v.id===pending.id&&typeof v.ok==="boolean"&&(v.state===null||typeof v.state==="object"),"reply")
        const r=pending;pending=null;r.resolve(v)
      }catch{const r=pending;pending=null;r?.reject(Error("sideband-frame"));driverError=true;s.destroy()}
    })
    socket.on("error",()=>{if(stage!=="shutdown-and-persistence")driverError=true})
  })
  pipe.listen(endpoint);await once(pipe,"listening")
  result.diagnostic.preexisting=countWindowsCli(cli)
  ok(result.diagnostic.preexisting.status==="observed"&&result.diagnostic.preexisting.count===0,"preexisting-cli")
  launchAt=Date.now()
  proc=spawn(driver,[cli,"--offline","--no-extensions","--no-skills","--no-rules","--no-lsp","--no-title",
    "--extension",bridge,"--extension",observer,"--session-dir",sessions,"--session",fixture.file],{
    cwd:workspace,env:{...childEnv,OMP_DESKTOP_EFFORT_ENDPOINT:endpoint,OMP_DESKTOP_EFFORT_TOKEN:token},
    windowsHide:true,stdio:["pipe","pipe","ignore"]})
  driverExit=once(proc,"exit");driverExit.catch(()=>{})
  proc.on("error",()=>{driverError=true})
  const stdout=createInterface({input:proc.stdout})
  stdout.on("line",text=>{
    let m
    if((m=/^pid:(\d{1,10})$/.exec(text))&&!driverPid){driverPid=Number(m[1]);return}
    if((m=/^input:([1-4])$/.exec(text))&&Number(m[1])===inputAcks+1){inputAcks++;return}
    if((m=/^exit:(true|false):([0-4]):(\d{1,9}):(true|false)$/.exec(text))&&!exitRecord){
      exitRecord={success:m[1]==="true",inputCount:Number(m[2]),outputBytes:Number(m[3]),drained:m[4]==="true"};return
    }
    driverError=true
  })
  const alive=()=>ok(!driverError&&proc.exitCode===null,"native-driver")
  let seq=0
  async function send(op="get",target){
    alive();ok(connected&&socket&&!socket.destroyed&&!pending,"bridge-connected")
    let timer
    try {
      return await new Promise((resolve,reject)=>{
        const id=++seq
        pending={id,resolve,reject}
        timer=setTimeout(()=>{pending=null;reject(Error("reply-timeout"))},1600)
        socket.write(JSON.stringify({id,op,target,token,deadline:Date.now()+1000})+"\n")
      })
    } finally {clearTimeout(timer)}
  }
  const journal=p("control/observer.jsonl")
  async function jsonRows(path,limit,code){
    let text
    try{text=await readFile(path,"utf8")}catch(x){if(x.code==="ENOENT")return [];throw x}
    ok(Buffer.byteLength(text)<limit,code+"-cap")
    const lines=text.split("\n");lines.pop() // only complete rows
    return lines.map(l=>{try{return JSON.parse(l)}catch{throw Error(code+"-json")}})
  }
  readStartup=async()=>{
    const summary=summarizeStartup(await jsonRows(p("control/startup.jsonl"),4096,"startup"),driverPid)
    result.diagnostic.startup=summary.report
    return summary.pid
  }
  async function readRows(){
    const entries=await jsonRows(journal,256*1024,"observer")
    for(const [i,r] of entries.entries()){
      const report=summarizeRecord(r,i,driverPid,runtimeOwner)
      if(!result.diagnostic.observer||report.reason)result.diagnostic.observer=report
      if(report.reason){
        if(report.pidValid&&!report.ownerEqual)result.diagnostic.unexpectedOwner=attestWindows(driverPid,r.pid,proc.pid,cli,driver,launchAt)
        throw Error(report.reason)
      }
    }
    return entries
  }
  async function observe(label,predicate,ms=15000){
    return until(label,async()=>{alive();const r=(await readRows()).at(-1);return r&&predicate(r)?r:false},ms)
  }
  readObserver=readRows
  function quiet(r){
    return r.ownerClass&&r.namespaceIdentity&&r.gateClass&&r.mode==="tui"&&r.version==="19.8.14"&&
      r.id===id&&r.model===model&&!r.streaming&&!r.transitioning&&!r.compacting&&!r.retrying&&!r.aborting&&
      !r.approvals&&!r.plan&&!r.pending&&!r.turns&&!r.tools&&!r.providers&&!r.clearEvents&&!r.switchEvents&&
      r.idleAgentPaused===false&&r.draft==="empty"
  }
  function binding(s){
    ok(s.sessionId===id && typeof s.sessionPath==="string" && isAbsolute(s.sessionPath) &&
      inside(sessions,resolve(s.sessionPath)) && realpathSync(s.sessionPath)===fixture.file && s.provider===providerId && s.modelId===modelId &&
      Number.isSafeInteger(s.runtimeGeneration)&&s.runtimeGeneration>0 &&
      Array.isArray(s.supportedLevels)&&["low","medium","high"].every(x=>s.supportedLevels.includes(x)), "bridge-binding")
    return {runtimeGeneration:s.runtimeGeneration,sessionId:s.sessionId,sessionPath:s.sessionPath,provider:s.provider,modelId:s.modelId}
  }
  async function snapshot(label,predicate,ms=15000){
    return until(label,async()=>{const r=await send();if(!r.ok||!r.state)return false;binding(r.state);return predicate(r.state)?r.state:false},ms)
  }
  async function reject(s,level){
    const r=await send("set",{...binding(s),level});ok(!r.ok&&r.state===null,"unexpected-setter-receipt")
  }
  async function pick(s,level){
    const r=await send("set",{...binding(s),level})
    ok(r.ok&&r.state&&same(binding(r.state),binding(s))&&r.state.effectiveLevel===level&&r.state.configuredLevel===level,"effort-receipt")
    return r.state
  }
  async function type(command,draft){
    const before=inputAcks
    proc.stdin.write(command+"\n")
    await until("type-receipt",()=>{alive();return inputAcks===before+1})
    await observe("owned-draft",r=>r.draft===draft)
    proc.stdin.write("enter\n")
    await until("enter-receipt",()=>{alive();return inputAcks===before+2})
  }
  async function marker(n,action){
    const target=join(control,"request-"+n+".json"),tmp=target+"."+randomUUID()+".tmp"
    await absent(target);await write(tmp,JSON.stringify({pid:runtimeOwner,id,action}));await rename(tmp,target)
  }
  await until("pty-child",()=>{alive();return isPid(driverPid)},25000)
  await until("startup-record-missing",async()=>{
    alive();runtimeOwner=await readStartup()
    return runtimeOwner&&result.diagnostic.startup.phases.length>=3||
      result.diagnostic.startup.phases.some(p=>p.phase.endsWith("error")||p.phase==="import-failed"||Object.values(p).includes(false))
  },25000)
  result.diagnostic.ownership=attestWindows(driverPid,runtimeOwner,proc.pid,cli,driver,launchAt)
  await checkpt()
  ok(result.diagnostic.ownership.status==="owned","startup-ownership")
  ok(startupPassed(result.diagnostic.startup),"startup-identity")
  await until("bridge-not-connected",()=>{alive();return connected},15000)
  const original=await observe("stock-ready",r=>quiet(r)&&!r.paused&&r.configured==="high"&&r.effective==="high",35000)
  const old=await snapshot("bridge-ready",s=>s.canSet&&s.canSetModel&&!s.clearPending&&s.configuredLevel==="high")
  ok(original.inputCount===0&&original.messageCount===2&&original.cleared===0&&!original.op&&original.veto==="not-requested","initial")
  const diskRows=async()=> (await readFile(file,"utf8")).split("\n").filter(l=>l.trim()).map(l=>JSON.parse(l))
  const initialDiskMessages=(await diskRows()).filter(r=>r.type==="message").map(r=>r.message)
  assert.deepEqual(initialDiskMessages.map(({role,content})=>({role,content})),
    rows.filter(r=>r.type==="message").map(({message:{role,content}})=>({role,content})))
  ok(startupAdmitted(result.diagnostic.startup,result.diagnostic.ownership,result.diagnostic.observer),"startup-admission")
  result.diagnostic.preflight=true
  result.checks.hostIdentity=true
  await mark("startup-preflight-passed")
  const proof=(s,r)=>({runtimeGeneration:s.runtimeGeneration,canSet:s.canSet,canSetModel:s.canSetModel,
    clearPending:s.clearPending,configured:s.configuredLevel,effective:s.effectiveLevel,
    effortRows:r.effort.length,processPaused:r.paused,idleAgentPaused:r.idleAgentPaused,transitioning:r.transitioning})
  result.evidence={original:proof(old,original)}
  let last=original
  function unchanged(r,before){
    ok(quiet(r)&&r.otherDigest===before.otherDigest&&r.messageCount===before.messageCount&&
      r.configured===before.configured&&r.effective===before.effective&&same(r.effort,before.effort),"unchanged-effort-journal")
  }
  async function freshRecord(level){
    const r=await observe("one-effort-record",v=>quiet(v)&&v.configured===level&&v.effective===level&&v.effort.length>=last.effort.length+1)
    ok(r.otherDigest===last.otherDigest&&r.messageCount===last.messageCount&&r.effort.length===last.effort.length+1&&
      same(r.effort.slice(0,-1),last.effort)&&r.effort.at(-1).level===level&&r.effort.at(-1).configured===level,"effort-journal")
    last=r
    return r
  }
  await mark("intercepted-clear")
  await type("type-clear","clear")
  const intercepted=await observe("clear-consumed",r=>quiet(r)&&r.cleared===1&&r.inputCount===1)
  unchanged(intercepted,last)
  const clear=await snapshot("clear-pending",s=>s.clearPending&&s.canSet&&!s.canSetModel)
  ok(clear.runtimeGeneration>old.runtimeGeneration,"clear-generation")
  await reject(old,"low")
  const modelRefusal=await send("model",{...binding(clear),nextProvider:providerId,nextModelId:secondId})
  ok(!modelRefusal.ok&&modelRefusal.state===null,"pending-clear-model-refusal")
  const selectedClear=await pick(clear,"medium")
  const clearRow=await freshRecord("medium")
  result.evidence.consumedClear=proof(clear,intercepted)
  result.evidence.effortAfterConsumedClear=proof(selectedClear,clearRow)
  result.checks.interceptedClear=true
  result.checks.freshEffortWhileClearPending=true
  result.checks.asyncModelStillFenced=true
  result.checks.oldBindingRefused=true
  await mark("shared-gate-hold")
  await marker(1,"hold")
  const held=await observe("pause-held",r=>quiet(r)&&r.op===1&&r.paused===true)
  unchanged(held,last)
  const paused=await snapshot("bridge-paused",s=>s.clearPending&&!s.canSet&&!s.canSetModel)
  ok(same(binding(paused),binding(clear))&&paused.configuredLevel==="medium","pause-binding")
  await reject(paused,"high")
  // The actual stock companion reports the same live/in-memory journal state
  // after the refusal; no getter or setter from the companion changes it.
  const afterReject=await snapshot("paused-after-reject",s=>s.clearPending&&!s.canSet&&!s.canSetModel)
  ok(afterReject.effectiveLevel==="medium"&&afterReject.configuredLevel==="medium","pause-late-state")
  const heldAfter=(await readRows()).at(-1)
  unchanged(heldAfter,held)
  result.evidence.held=proof(paused,held)
  result.evidence.heldAfterRefusal=proof(afterReject,heldAfter)
  result.checks.sharedSingletonHold=true;result.checks.noMutationDuringHold=true
  await marker(2,"thaw")
  const thaw=await observe("pause-released",r=>quiet(r)&&r.op===2&&!r.paused)
  unchanged(thaw,held)
  const fresh=await snapshot("fresh-after-thaw",s=>s.clearPending&&s.canSet&&!s.canSetModel)
  const selectedThaw=await pick(fresh,"low")
  const thawRow=await freshRecord("low")
  result.evidence.freshAfterThaw=proof(fresh,thaw)
  result.evidence.effortAfterThaw=proof(selectedThaw,thawRow)
  result.checks.freshAfterRelease=true
  await mark("same-file-native-veto")
  await type("type-veto","veto")
  const vetoed=await observe("veto-complete",r=>quiet(r)&&r.veto==="complete"&&r.vetoEvents===1&&r.inputCount===2)
  unchanged(vetoed,last)
  const recovered=await snapshot("native-readback",s=>s.runtimeGeneration>fresh.runtimeGeneration&&s.clearPending&&s.canSet&&!s.canSetModel)
  await reject(fresh,"medium")
  const selectedVeto=await pick(recovered,"high")
  const vetoRow=await freshRecord("high")
  result.evidence.recoveredVeto=proof(recovered,vetoed)
  result.evidence.effortAfterVeto=proof(selectedVeto,vetoRow)
  result.evidence.vetoEvents=vetoed.vetoEvents
  result.checks.actualSameFileVetoRecoveredWithoutPrompt=true
  result.checks.stalePreVetoRefused=true
  ok(connections===1&&providerConnections===0&&providerRequests===0&&inputAcks===4,"protocol-provider-input")
  await mark("shutdown-and-persistence")
  await marker(3,"stop")
  const [code,signal]=await Promise.race([driverExit,delay(18000,undefined,{ref:false}).then(()=>{throw Error("driver-exit-timeout")})])
  ok(code===0&&signal===null&&!driverError&&exitRecord?.success&&exitRecord.drained&&exitRecord.inputCount===4&&exitRecord.outputBytes>0,"driver-exit")
  const observations=await readRows()
  ok(observations.at(-1)?.shutdown==="complete"&&observations.filter(r=>r.shutdown==="complete").length===1,"shutdown")
  const persisted=await diskRows()
  const durableEffort=persisted.filter(r=>r.type==="thinking_level_change").map(r=>({id:r.id,level:r.thinkingLevel,configured:r.configured??null}))
  assert.deepEqual(durableEffort,last.effort)
  assert.deepEqual(persisted.filter(r=>r.type==="message").map(r=>r.message),initialDiskMessages)
  ok(!persisted.some(r=>r.type==="reset_boundary")&&persisted.filter(r=>r.type==="session").length===1,"persisted-boundary")
  assert.equal(await readFile(modelsFile,"utf8"),yaml);assert.equal(await readFile(configFile,"utf8"),config)
  assert.equal(await readFile(observer,"utf8"),observerSource);ok(await hash(bridge)===bridgeHash,"bridge-mutated")
  for(const q of ordinaryPaths)await absent(q)
  await new Promise(resolve=>provider.close(resolve));provider=null
  socket.destroy();await new Promise(resolve=>pipe.close(resolve));pipe=null
  ok(providerConnections===0&&providerRequests===0,"provider-call")
  result.checks.persistence=true;result.checks.ordinaryProfileOmpCodexAbsent=true;result.checks.noTurns=true
  result.receipt={inputAcks,ptyOutputBytes:exitRecord.outputBytes,effortChanges:durableEffort.slice(-3).map(r=>r.level),observations:observations.length}
  result.status="passed"
} catch (error) {
  result.status="failed"
  result.failure=closedFailures.has(error?.message)?error.message:"native-operation"
  process.exitCode=1;await checkpt();console.error("Packaged-stock pause witness:",stage,result.failure)
 } finally {
  // Preserve partial diagnostics even if the bridge never connected. Only a
  // live, attested exact fixture context is asked to shut down gracefully.
  const cleanup=result.diagnostic.cleanup
  cleanup.gracefulRequested=false;cleanup.gracefulComplete=false;cleanup.forced=false
  try {
    if(proc?.exitCode===null&&readStartup&&!result.diagnostic.preflight&&inputAcks===0){
      runtimeOwner=await readStartup()
      if(runtimeOwner&&isPid(driverPid)){
        result.diagnostic.ownership??=attestWindows(driverPid,runtimeOwner,proc.pid,cli,driver,launchAt)
        try{await readObserver?.()}catch{}
        const ctx=result.diagnostic.startup.phases.find(p=>p.phase==="context")
        if(result.diagnostic.ownership.status==="owned"&&ctx&&Object.values(ctx).every(x=>x===true||x==="context")){
          const target=join(control,"startup-stop.json"),tmp=target+".tmp"
          await write(tmp,JSON.stringify({pid:runtimeOwner,id:fixture.id,action:"startup-stop"}));await rename(tmp,target)
          cleanup.gracefulRequested=true
          await Promise.race([driverExit,delay(8000)])
          await readStartup()
          cleanup.gracefulComplete=result.diagnostic.startup.phases.some(x=>x.phase==="stop-complete")&&proc.exitCode!==null&&exitRecord?.success===true&&exitRecord.inputCount===0&&exitRecord.drained===true
        }
      }
    }
  }catch{cleanup.gracefulError=true}
  if(proc&&proc.exitCode===null&&proc.signalCode===null){
    cleanup.forced=true;proc.stdin.on("error",()=>{});proc.stdin.write("stop\n");proc.stdin.end();await Promise.race([driverExit,delay(12000)])
  }
  cleanup.driverExited=!proc||proc.exitCode!==null||proc.signalCode!==null
  socket?.destroy()
  if(pipe)pipe.close()
  if(provider)provider.close()
  cleanup.ordinaryProfileAbsent=true
  try{for(const q of ordinaryPaths)await absent(q)}catch{cleanup.ordinaryProfileAbsent=false}
  cleanup.providerConnections=providerConnections;cleanup.providerRequests=providerRequests
  // Wait only on the unique temporary executable from this run. An orphan is
  // a cleanup failure, not authority to terminate arbitrary processes.
  if(launchAt){
    try{cleanup.cli=await until("cli-still-running",()=>{const r=countWindowsCli(cli);cleanup.cli=r;return r.status==="observed"&&r.count===0?r:false},12000)}catch{}
  }
  if(result.status==="passed"&&(!cleanup.driverExited||cleanup.forced||!cleanup.ordinaryProfileAbsent||
      cleanup.cli?.status!=="observed"||cleanup.cli.count!==0||providerConnections!==0||providerRequests!==0)){
    result.status="failed";result.failure="cleanup";process.exitCode=1
  }
  await checkpt()
  if(result.status==="passed")console.log("Packaged-stock Windows pause native gate and veto: PASS")
}
