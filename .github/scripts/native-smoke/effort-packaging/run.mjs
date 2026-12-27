// Hosted proof-only wrapper. Builds no mock peer; Rust lib test owns the
// original product channel and real PTY. No raw child output is published.
import {createHash} from "node:crypto"
import {createReadStream} from "node:fs"
import {mkdir,mkdtemp,realpath,lstat,stat,readFile,writeFile,rename} from "node:fs/promises"
import {spawn,spawnSync,execFileSync} from "node:child_process"
import {once} from "node:events"
import {createServer} from "node:http"
import {join,relative,isAbsolute,sep} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import {cleanupPreflight,finishCleanup,exactRows} from "./daemon-cleanup.mjs"
import {verifyNative,sanitizeNative} from "./receipt.mjs"
const e=process.env,windows=process.platform==="win32",ok=(x,c)=>{if(!x)throw Error(c)}
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:8000}).trim()
const hash=async q=>{const h=createHash("sha256");for await(const s of createReadStream(q))h.update(s);return h.digest("hex")}
const inside=(root,p)=>{const r=relative(root,p);return r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r)}
const absent=async q=>{try{await lstat(q);throw Error("ordinary-profile")}catch(x){if(x.code!=="ENOENT")throw x}}
const exactSha=s=>/^[0-9a-f]{40}$/.test(s??"")
// Deliberate late bind: no source SHA is inferred or a test-triggering
// workflow installed with this kit. Coordinator pins these in a new reviewed
// proof-only workflow; verify the exact parent/tree and both resource hashes.
const H=e.NATIVE_SOURCE_SHA,T=e.NATIVE_SOURCE_TREE
const C5_REGISTRAR="6f597f36f18f3a73ba3213c1ad6e285f5f51d62cfcef9d20319e0686fa4bc855",C5_CORE="7f4a3959e933ca04650c887b156e11ca8034e8290916876e2730b1809f055476"
ok(e.NATIVE_REGISTRAR_SHA===C5_REGISTRAR&&e.NATIVE_CORE_SHA===C5_CORE,"c5-resource-bind")
ok(e.GITHUB_ACTIONS==="true"&&e.RUNNER_ENVIRONMENT==="github-hosted"&&e.RUNNER_ARCH==="X64"&&e.GITHUB_RUN_ATTEMPT==="1"&&e.GITHUB_EVENT_NAME==="push"&&e.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&e.GITHUB_REF===e.NATIVE_PROOF_REF&&/^refs\/heads\/dot\/proof-635-.*-once$/.test(e.GITHUB_REF??"")&&e.RUNNER_OS===(windows?"Windows":"Linux")&&exactSha(H)&&exactSha(T),"host")
ok(git("rev-parse","HEAD")===e.GITHUB_SHA&&git("show","-s","--format=%P","HEAD")===H&&git("rev-parse",H+"^{tree}")===T&&!git("status","--porcelain","--untracked-files=no"),"source")
for(const [file,expected] of [["src-tauri/resources/session-effort.ts",e.NATIVE_REGISTRAR_SHA],["src-tauri/resources/session-effort-core.mjs",e.NATIVE_CORE_SHA]])ok(/^[0-9a-f]{64}$/.test(expected??"")&&await hash(file)===expected,"resource")
const temp=await realpath(e.RUNNER_TEMP),build=join(temp,"native-rust-build.jsonl")
// Read Cargo's actual test artifact identity, not a guessed executable name.
const buildLines=(await readFile(build,"utf8")).trim().split("\n");ok(buildLines.length<20000,"build-log")
const artifacts=buildLines.map(line=>JSON.parse(line)).filter(x=>x.reason==="compiler-artifact"&&x.target?.name==="omp_desktop_lib"&&x.profile?.test===true&&typeof x.executable==="string")
ok(artifacts.length===1,"test-artifact")
const testExe=await realpath(artifacts[0].executable),target=await realpath(join(temp,"native-rust-target"));ok(inside(target,testExe),"test-artifact")
const outdir=join(temp,"native-evidence"),write=(p,v)=>writeFile(p,v,{flag:"wx",mode:0o600})
const pin={"19.8.14":{release:495641735,sha:windows?"39960c219654fc6f524d97d54120c58e21710af6ce16b7c6066ef4edb5fa8872":"91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a",size:windows?388811008:388647440},"19.8.15":{release:499746911,sha:windows?"4103503674124de00921c4c003d446497a62d29d1c918a4d4cdb55012ae43723":"22128f20eaf1b28b6970877548485120ce33061d40ef842622f4d532785d0b4e",size:windows?390257408:390085136}}
const codes=new Set(["digest","ordinary-profile","fixture-drive","fixture-template","version","test-exit","receipt","test-timeout","provider","config","daemon-env","daemon-dir","daemon-token","daemon-preexisting","daemon-process-probe","daemon-owner","daemon-clock","daemon-board","daemon-board-owner","daemon-missing","daemon-command","daemon-command-json","daemon-unexpected-process","daemon-not-idle","daemon-unexpected-unit","daemon-unit-changed","daemon-stop-receipt","daemon-remains","daemon-final"])
const reportError=x=>codes.has(x?.message)?x.message:"native-operation"
const driverSha=await hash(testExe)
const ordinaryHomes=windows?[e.USERPROFILE,e.HOME].filter(Boolean):[e.HOME];ok(ordinaryHomes.length>0&&ordinaryHomes.every(isAbsolute),"ordinary-home")
const ordinary=[...new Set(ordinaryHomes.flatMap(x=>[join(x,".omp"),join(x,".codex")]))]
const line=x=>JSON.stringify(x)+"\n"
async function test(version){
 const r={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:1,os:e.RUNNER_OS,version,release:pin[version].release,stockSha256:pin[version].sha,driverSha256:driverSha,registrarSha256:e.NATIVE_REGISTRAR_SHA,coreSha256:e.NATIVE_CORE_SHA,scope:"actual-product-rust-bootstrap-peer-ipc-owned-stock-tui",stage:"verify",nativePassed:false,cleanup:{remaining:null},providerConnections:0,providerRequests:0,passed:false}
 const report=async()=>{const dest=join(outdir,`ipc-${version}.json`),tmp=dest+".new";await writeFile(tmp,line(r));await rename(tmp,dest)}
 let provider,proc,closed,launched,pre,cleanupEnv,configFile,modelsFile,configText,yaml,ordinaryOk=false
 try{
  await report();const cli=await realpath(join(temp,"native-stocks",version,windows?"omp.exe":"omp"));ok(inside(temp,cli)&&await hash(cli)===pin[version].sha&&(await stat(cli)).size===pin[version].size,"digest")
  for(const path of ordinary)await absent(path)
  const root=await mkdtemp(join(temp,"ipc-")),p=n=>join(root,n);for(const n of ["workspace","daemon","home","tmp","config","data","cache","codex","control"])await mkdir(p(n),{mode:0o700})
  const home=await realpath(p("home")),workspace=await realpath(p("workspace")),control=await realpath(p("control"))
  const allow=windows?["SystemRoot","WINDIR","COMSPEC","SYSTEMDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432","PATHEXT","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","USERNAME"]:["USER","LOGNAME"]
  const childEnv={...Object.fromEntries(allow.filter(k=>e[k]).map(k=>[k,e[k]])),PATH:windows?join(e.SystemRoot,"System32")+";"+e.SystemRoot:"/usr/bin:/bin",HOME:home,USERPROFILE:home,TEMP:p("tmp"),TMP:p("tmp"),TMPDIR:p("tmp"),PI_CODING_AGENT_DIR:join(home,".omp","agent"),CODEX_HOME:p("codex"),OMP_DAEMON_DIR:p("daemon"),HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost",OMP_OFFLINE:"1",OMP_SKIP_SETUP:"1",OMP_DAEMON_IDLE_GRACE_MS:"1000",PI_NO_TITLE:"1",OTEL_SDK_DISABLED:"true",AWS_EC2_METADATA_DISABLED:"true",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",NO_UPDATE_NOTIFIER:"1",TERM:"xterm-256color",COLORTERM:"truecolor",LANG:"C.UTF-8"}
  if(windows){const drive=/^([A-Za-z]:)(\\.*)$/.exec(home);ok(drive,"fixture-drive");for(const n of ["home/AppData","home/AppData/Roaming","home/AppData/Local"])await mkdir(p(n),{mode:0o700});Object.assign(childEnv,{HOMEDRIVE:drive[1],HOMEPATH:drive[2],APPDATA:p("home/AppData/Roaming"),LOCALAPPDATA:p("home/AppData/Local")})}
  else Object.assign(childEnv,{XDG_CONFIG_HOME:p("config"),XDG_DATA_HOME:p("data"),XDG_CACHE_HOME:p("cache"),XDG_RUNTIME_DIR:p("tmp")})
  const agent=childEnv.PI_CODING_AGENT_DIR,sessions=join(agent,"sessions");await mkdir(sessions,{recursive:true,mode:0o700})
  provider=createServer((req,res)=>{r.providerRequests++;res.writeHead(503);res.end("forbidden synthetic provider request")});provider.on("connection",()=>r.providerConnections++);provider.listen(0,"127.0.0.1");await once(provider,"listening");provider.unref()
  const first="gpt-5.3-codex",second="fixture-second",model="fixture-local/"+first
  const models=[first,second].flatMap(id=>["      - id: "+id,"        name: "+id,"        reasoning: true","        input: [text]","        contextWindow: 1000000","        maxTokens: 4096","        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}","        thinking:","          mode: effort","          efforts: [low, medium, high, xhigh]","          defaultLevel: high"])
  yaml=["providers:","  fixture-local:","    type: vllm","    api: openai-completions","    baseUrl: http://127.0.0.1:"+provider.address().port+"/v1","    apiKey: synthetic-only-not-a-credential","    models:",...models].join("\n")+"\n"
  configText=line({enabledModels:[model,"fixture-local/"+second],modelRoles:{default:model},defaultThinkingLevel:"high",models:{offline:true},retry:{modelFallback:false,usageAwareFallback:false,fallbackChains:{}},startup:{checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:"off"},compaction:{enabled:false},autoResume:false})
  modelsFile=join(agent,"models.yml");configFile=join(agent,"config.yml");await write(modelsFile,yaml);await write(configFile,configText)
  const ts="2026-12-15T19:09:00.000Z",id="019b2467-5e00-7000-8000-000000000549",sid="019b2467-5e00-7000-8000-000000000550"
  async function seed(sessionId,label){const file=join(sessions,ts.replace(/[:.]/g,"-")+"_"+sessionId+".jsonl"),rows=[];const add=(type,data)=>rows.push({type,id:(rows.length+1).toString(16).padStart(8,"0"),parentId:rows.at(-1)?.id??null,timestamp:ts,...data});add("model_change",{model,role:"default"});add("thinking_level_change",{thinkingLevel:"high",configured:"high"});const msg=(role,text)=>({role,timestamp:Date.parse(ts),content:[{type:"text",text}]});add("message",{message:msg("user","saved synthetic question")});add("message",{message:{...msg("assistant","saved synthetic answer"),provider:"fixture-local",model:first,api:"openai-completions",stopReason:"stop",usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}});const slot={type:"title",v:1,title:label,source:"user",updatedAt:ts,pad:""};slot.pad=" ".repeat(256-Buffer.byteLength(line(slot)));await write(file,line(slot)+line({type:"session",version:3,id:sessionId,timestamp:ts,cwd:workspace,title:label,titleSource:"user"})+rows.map(line).join(""));return realpath(file)}
  const file=await seed(id,"Native owned fixture"),sibling=await seed(sid,"Untouched sibling fixture"),observer=p("observer.ts"),fixture={root,cli,workspace,home,control,sessions,file,sibling,observer,id,version,expectedModel:version==="19.8.14"||e.NATIVE_EXPECT_MODEL15==="true"}
  ok(["true","false"].includes(e.NATIVE_EXPECT_MODEL15),"fixture-template");const text=await readFile(new URL("./observer.ts",import.meta.url),"utf8");ok(text.split("__NATIVE_PACKAGING_FIXTURE__").length===2,"fixture-template");await write(observer,text.replace("__NATIVE_PACKAGING_FIXTURE__",JSON.stringify({home,workspace,control,id,version,file})))
  const fp=p("fixture.json");await write(fp,line(fixture));cleanupEnv={root,cli,workspace,home,dir:p("daemon"),version,env:childEnv};pre=await cleanupPreflight(cleanupEnv)
  const v=spawnSync(cli,["--version"],{cwd:workspace,env:childEnv,stdio:["ignore","pipe","ignore"],windowsHide:true,timeout:10000,maxBuffer:256});ok(v.status===0&&!v.error&&v.stdout.toString("utf8").trim()===`omp/${version}`&&(await exactRows(cli)).length===0,"version")
  r.stage="native-rust-test";await report();launched=Date.now();proc=spawn(testExe,["--ignored","--exact","terminal::tests::native_effort_packaging::native_packaged_stock_ipc","--test-threads=1"],{cwd:workspace,env:{...childEnv,GITHUB_ACTIONS:"true",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_TEMP:temp,OMP_NATIVE_WITNESS_FIXTURE:fp},windowsHide:true,stdio:"ignore"});closed=once(proc,"close");closed.catch(()=>{});proc.on("error",()=>{})
  const [code,signal]=await Promise.race([closed,delay(180000,null,{ref:false}).then(()=>{throw Error("test-timeout")})]);
  const raw=JSON.parse(await readFile(join(control,"rust-result.json"),"utf8"));r.native=sanitizeNative(raw);ok(code===0&&signal===null&&verifyNative(r.native,version,fixture.expectedModel)&&(windows||r.native.peerDepth===1),"test-exit");r.nativePassed=true
 }catch(x){r.failure=reportError(x);if(cleanupEnv&&r.native===undefined){try{const p=join(cleanupEnv.root,"control","rust-result.json");r.native=sanitizeNative(JSON.parse(await readFile(p,"utf8")))}catch{}}}
 finally{
  // Only the spawned test process handle, never kill by discovered PID. An
  // unexpected timeout leaves native HOLD; normal Rust RAII owns the PTY.
  if(proc&&proc.exitCode===null&&proc.signalCode===null){r.cleanup.forced=true;proc.kill();try{await Promise.race([closed,delay(10000,null,{ref:false})])}catch{}}else r.cleanup.forced=false
  r.cleanup.testExited=!proc||proc.exitCode!==null||proc.signalCode!==null
  if(launched&&cleanupEnv&&pre){try{await finishCleanup(cleanupEnv,pre,launched,r.cleanup)}catch(x){r.cleanup.failure=reportError(x)}}
  try{for(const path of ordinary)await absent(path);ordinaryOk=true}catch{}r.cleanup.ordinaryProfilesAbsent=ordinaryOk
  try{r.cleanup.configUnchanged=!!configFile&&await readFile(configFile,"utf8")===configText&&await readFile(modelsFile,"utf8")===yaml}catch{r.cleanup.configUnchanged=false}
  if(provider)await new Promise(resolve=>provider.close(resolve))
  r.passed=r.nativePassed&&r.cleanup.testExited&&!r.cleanup.forced&&r.cleanup.remaining===0&&!r.cleanup.failure&&ordinaryOk&&r.cleanup.configUnchanged&&r.providerConnections===0&&r.providerRequests===0
  if(!r.passed)r.failure??="cleanup";await report()
 }
 console.log(`${version} actual Rust IPC: ${r.passed?"PASS":"HOLD "+r.stage+" / "+r.failure}`);return {passed:r.passed,safeNext:r.cleanup.testExited&&!r.cleanup.forced&&r.cleanup.remaining===0&&!r.cleanup.failure&&ordinaryOk&&r.providerConnections===0&&r.providerRequests===0}
}
// Two exact stock runtimes per OS. A functional failure does not hide the
// other version if clean exit/profile/no-provider are verified; unsafe cleanup
// stops further launches. Same compiled real library, no second build.
for(const version of ["19.8.14","19.8.15"]){const r=await test(version);if(!r.passed)process.exitCode=1;if(!r.safeNext)break}
