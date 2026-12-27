// Proof-only, hosted disposable process. Prints no terminal stream or private paths.
import {spawn,spawnSync,execFileSync} from "node:child_process"
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,realpath,readdir,readlink,lstat,stat,readFile,writeFile,rename,copyFile} from "node:fs/promises"
import {once} from "node:events"
import {createServer as createProvider} from "node:http"
import {createInterface} from "node:readline"
import {join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {attestWindows,countWindowsCli} from "./windows.mjs"
import {expected,validateRows,negative} from "./checks.mjs"
const e=process.env,windows=process.platform==="win32",H="27de5994477ec0b28c0285f5edc1ef94a921b30b",T="a3b88cd684ff53a1196a3abd2fd73ff1084d169f"
const sha=windows?"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723":"22128f20eaf1b28b6970877548485120ce33061d40ef842622f4d532785d0b4e",size=windows?390257408:390085136
const ok=(x,c)=>{if(!x)throw Error(c)}
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:5000}).trim()
const hash=async q=>{const h=createHash("sha256");for await(const s of createReadStream(q))h.update(s);return h.digest("hex")}
const inside=(root,p)=>{const r=relative(root,p);return r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r)}
const absent=async q=>{try{await lstat(q);throw Error("profile")}catch(x){if(x.code!=="ENOENT")throw x}}
ok(e.GITHUB_ACTIONS==="true"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.GITHUB_RUN_ATTEMPT==="1"&&e.GITHUB_REF==="refs/heads/dot/proof-c2-reload-lifetime-19815-once"&&e.RUNNER_OS===(windows?"Windows":"Linux"),"host")
ok(git("rev-parse","HEAD")===e.GITHUB_SHA&&git("show","-s","--format=%P","HEAD")===H&&git("rev-parse",H+"^{tree}")===T&&!git("status","--porcelain","--untracked-files=no"),"source")
const temp=await realpath(e.RUNNER_TEMP),root=await mkdtemp(join(temp,"life-")),p=n=>join(root,n)
const resultFile=join(temp,"native-evidence","reload-result.json")
const cli=await realpath(join(temp,windows?"omp.exe":"omp")),driver=await realpath(join(temp,"reload-driver","debug",windows?"omp-effort-pause-native-proof.exe":"omp-effort-pause-native-proof"))
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:1,os:e.RUNNER_OS,release:499746911,stockSha256:sha,assetId:windows?953179558:953179572,scope:"isolated-stock-tui-module-lifetime-only",stage:"verify",nativePassed:false,closed:false,observed:[]}
const report=async()=>{const q=resultFile+".new";await writeFile(q,JSON.stringify(result,null,2)+"\n");await rename(q,resultFile)}
const write=(file,v)=>writeFile(file,v,{flag:"wx",mode:0o600})
const until=async(label,check,ms=20000)=>{const end=Date.now()+ms;do{const x=await check();if(x)return x;await delay(60)}while(Date.now()<end);throw Error(label)}
const countCli=async()=>{if(windows)return countWindowsCli(cli);let count=0;for(const name of (await readdir("/proc")).filter(x=>/^\d+$/.test(x))){try{if(await readlink("/proc/"+name+"/exe")===cli)count++}catch(x){if(!["EACCES","EPERM","ENOENT","ESRCH"].includes(x.code))throw x}}return {status:"observed",count}}
let ordinaryPaths=[],provider,providerConnections=0,providerRequests=0,fixture,proc,driverExit,launchAt,rootPid,ownerPid,acks=0,exitRecord,driverError=false
try{
  await report()
  ok(await hash(cli)===sha&&(await stat(cli)).size===size,"digest")
  result.stage="synthetic-profile";result.driverSha256=await hash(driver)
  const ordinaryHomes=windows?[e.USERPROFILE,e.HOME].filter(Boolean):[e.HOME]
  ok(ordinaryHomes.length>0&&ordinaryHomes.every(x=>isAbsolute(x)&&!inside(root,x)), "ordinary-home")
  ordinaryPaths=[...new Set(ordinaryHomes.flatMap(x=>[join(x,".omp"),join(x,".codex")]))]
  for (const q of ordinaryPaths) await absent(q)
  for(const n of ["workspace","daemon","home","tmp","config","data","cache","codex","control"])await mkdir(p(n),{mode:0o700})
  const home=await realpath(p("home")),workspace=await realpath(p("workspace"))
  const control=await realpath(p("control"))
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
  const rowsOriginal=[],header={type:"session",version:3,id,timestamp,cwd:workspace,title,titleSource:"user"}
  const add=(type,data)=>rowsOriginal.push({type,id:(rowsOriginal.length+1).toString(16).padStart(8,"0"),parentId:rowsOriginal.at(-1)?.id??null,timestamp,...data})
  add("model_change",{model,role:"default"});add("thinking_level_change",{thinkingLevel:"high",configured:"high"})
  const msg=(role,text)=>({role,timestamp:Date.parse(timestamp),content:[{type:"text",text}]})
  add("message",{message:msg("user","saved synthetic question")})
  add("message",{message:{...msg("assistant","saved synthetic answer"),provider:providerId,model:modelId,api:"openai-completions",stopReason:"stop",
    usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}})
  const slot={type:"title",v:1,title,source:"user",updatedAt:timestamp,pad:""}
  slot.pad=" ".repeat(256-Buffer.byteLength(line(slot)))
  await write(file,line(slot)+line(header)+rowsOriginal.map(line).join(""))
  fixture={home,workspace,control,id,file:await realpath(file)}
  const source=await readFile(new URL("./registration.ts",import.meta.url),"utf8")
  ok(source.split("__RELOAD_FIXTURE__").length===2,"template")
  const wrapper=p("registration.ts"),coreFile=p("lifetime-v1.mjs")
  await write(wrapper,source.replace("__RELOAD_FIXTURE__",JSON.stringify(fixture)))
  await copyFile(new URL("./lifetime-v1.mjs",import.meta.url),coreFile)
  const version=spawnSync(cli,["--version"],{cwd:workspace,env:childEnv,stdio:["ignore","pipe","pipe"],timeout:10000,maxBuffer:256,windowsHide:true})
  ok(version.status===0&&!version.error&&/^omp\/19\.8\.15\r?\n$/.test(version.stdout.toString("utf8")),"version")
  result.version="19.8.15"
  const prior=await countCli();ok(prior.status==="observed"&&prior.count===0,"preexisting")
  const journal=join(control,"records");let latest=[]
  async function rows(){
    let s;try{s=await readFile(journal,"utf8")}catch(x){if(x.code==="ENOENT")return [];throw x}
    ok(Buffer.byteLength(s)<8192,"record-cap")
    const a=s.split("\n");a.pop()
    latest=a.map(l=>JSON.parse(l));validateRows(latest,ownerPid)
    result.observed=latest.map(({type,n,epoch})=>({type,n,epoch}));return latest
  }
  async function seen(name,n){return until("wait-"+name,async()=>{const a=await rows();const found=a.find(x=>x.type===name&&x.n===n);if(found)return found;ok(!driverError&&proc.exitCode===null&&proc.signalCode===null,"early-exit")})}
  result.stage="launch";await report();launchAt=Date.now()
  proc=spawn(driver,[cli,"--offline","--no-extensions","--no-skills","--no-rules","--no-lsp","--no-title","--extension",wrapper,"--session-dir",sessions,"--session",fixture.file],{cwd:workspace,env:childEnv,windowsHide:true,stdio:["pipe","pipe","ignore"]})
  proc.stdin.on("error",()=>{driverError=true})
  driverExit=once(proc,"close");driverExit.catch(()=>{});proc.on("error",()=>{driverError=true})
  createInterface({input:proc.stdout}).on("line",l=>{let m
    if(!rootPid&&(m=/^pid:(\d{1,10})$/.exec(l))){rootPid=Number(m[1]);return}
    if((m=/^input:([1-4])$/.exec(l))&&Number(m[1])===acks+1){acks++;return}
    if(!exitRecord&&(m=/^exit:(true|false):([0-4]):(\d{1,9}):(true|false)$/.exec(l))){exitRecord={ok:m[1]==="true",acks:Number(m[2]),bytes:Number(m[3]),drained:m[4]==="true"};return}
    driverError=true
  })
  const start=await seen("ready",1);ownerPid=start.pid;await until("root-pid",()=>rootPid)
  if(windows){const a=attestWindows(rootPid,ownerPid,proc.pid,cli,driver,launchAt);ok(a.status==="owned"&&((rootPid===ownerPid&&a.depth===1)||(rootPid!==ownerPid&&a.depth>=2)),"ownership");result.ownedDepth=a.depth}
  else {ok(rootPid===ownerPid&&await readlink("/proc/"+ownerPid+"/exe")===cli&&Number(/^PPid:\s*(\d+)$/m.exec(await readFile("/proc/"+ownerPid+"/status","utf8"))?.[1])===proc.pid,"ownership");result.ownedDepth=1}
  for(const [n,cmd] of [[1,"type-reload"],[2,"type-reload-keep"]]){
    result.stage=cmd;await report();proc.stdin.write(cmd+"\n");await seen("draft",n);ok(acks===n*2-1,"ack");proc.stdin.write("enter\n");await seen("ready",n+1);ok(acks===n*2,"ack")
  }
  result.stage="closing";await report();await write(join(control,"stop"),"stop\n")
  await seen("closed",3)
  const [code,sig]=await Promise.race([driverExit,delay(18000,null,{ref:false}).then(()=>{throw Error("driver-exit")})])
  ok(code===0&&!sig&&!driverError&&acks===4&&exitRecord?.ok&&exitRecord.acks===4&&exitRecord.bytes>0&&exitRecord.drained,"driver-exit")
  validateRows(await rows(),ownerPid,true)
  const disk=(await readFile(file,"utf8")).trimEnd().split("\n").map(x=>JSON.parse(x))
  ok(JSON.stringify(disk.filter(r=>r.type==="message").map(r=>r.message))===JSON.stringify(rowsOriginal.filter(r=>r.type==="message").map(r=>r.message))&&!disk.some(r=>r.type==="reset_boundary")&&disk.filter(r=>r.type==="session").length===1,"journal")
  ok(providerConnections===0&&providerRequests===0,"provider-call")
  result.nativePassed=true;result.closed=true;result.acks=acks;result.ptyBytes=exitRecord.bytes;result.stage="cleanup"
}catch(x){const c=x?.message??"";const codes=new Set(["digest","profile","template","version","preexisting","record-cap","record-shape","record-order","record-owner","record-length","early-exit","root-pid","ownership","ack","driver-exit","journal","provider-call",...negative,...expected.map(([v])=>"wait-"+v)])
  result.failure=codes.has(c)?c:"native-operation";process.exitCode=1
}finally{
  result.cleanup={forced:false}
  if(proc&&proc.exitCode===null&&proc.signalCode===null){result.cleanup.forced=true;proc.stdin.write("stop\n");proc.stdin.end();try{await Promise.race([driverExit,delay(12000,null,{ref:false})])}catch{}}
  result.cleanup.driverExited=!proc||proc.exitCode!==null||proc.signalCode!==null
  provider?.close();result.providerConnections=providerConnections;result.providerRequests=providerRequests
  let absentOk=ordinaryPaths.length>0;for(const q of ordinaryPaths){try{await absent(q)}catch{absentOk=false}}result.cleanup.ordinaryProfilesAbsent=absentOk
  if(launchAt){try{await until("cli-remains",async()=>{result.cleanup.cli=await countCli();return result.cleanup.cli.status==="observed"&&result.cleanup.cli.count===0},20000)}catch{}}
  result.passed=result.nativePassed&&result.cleanup.cli?.status==="observed"&&result.cleanup.cli.count===0&&result.cleanup.driverExited&&!result.cleanup.forced&&absentOk&&providerConnections===0&&providerRequests===0
  if(!result.passed){process.exitCode=1;result.failure??="cleanup"}
  await report();console.log(result.passed?"Native module-lifetime witness PASS":("Native module-lifetime witness HOLD: "+result.stage+" / "+result.failure))
}
