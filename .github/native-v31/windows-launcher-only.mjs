// Private Windows-host capability probe only. No OMP app, Rust or network.
import {spawn,spawnSync} from "node:child_process"
import {createServer} from "node:net"
import {copyFile,mkdir,mkdtemp,readFile,realpath} from "node:fs/promises"
import {createHash} from "node:crypto"
import {basename,isAbsolute,join,relative} from "node:path"
const started=performance.now()
const ensure=(value,what)=>{if(!value)throw new Error(what)}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const say=(label,payload)=>console.log(label,JSON.stringify(payload))
const vars=["SystemRoot","WINDIR","SystemDrive","ComSpec","PATH","APPDATA","LOCALAPPDATA",
  "USERPROFILE","HOMEPATH","HOMEDRIVE","ProgramFiles","ProgramFiles(x86)","ProgramW6432",
  "ProgramData","USERDOMAIN","USERNAME","COMPUTERNAME","OS","PATHEXT","PROCESSOR_ARCHITECTURE"]
const env={...Object.fromEntries(vars.filter(key=>process.env[key]).map(key=>[key,process.env[key]])),
  GITHUB_ACTIONS:"true",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_TEMP:process.env.RUNNER_TEMP,
  HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",ALL_PROXY:"http://127.0.0.1:1",
  NO_PROXY:"localhost,127.0.0.1,::1",OMP_OFFLINE:"1",NO_UPDATE_NOTIFIER:"1"}
function invoke(label,file,args,options,timeout){
  const t=performance.now()
  const z=spawnSync(file,args,{windowsHide:true,encoding:"utf8",stdio:["ignore","pipe","pipe"],
    maxBuffer:8192,timeout,...options})
  say("WINDOWS_LAUNCHER_STAGE",{label,elapsedMs:Math.round(performance.now()-t),status:z.status,
    timeout:z.error?.code==="ETIMEDOUT",spawnFailed:!!z.error&&z.error.code!=="ETIMEDOUT"})
  return z.status===0&&!z.error?z.stdout.trim():null
}
const prefix=["-NoLogo","-NoProfile","-NonInteractive","-Command"]
const native="$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
const folders="[pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData');"+
  "Home=[Environment]::GetFolderPath('UserProfile');Local=[Environment]::GetFolderPath('LocalApplicationData');"+
  "Interactive=[Environment]::UserInteractive;Session=(Get-Process -Id $PID).SessionId}|ConvertTo-Json -Compress"
const owned=[]
function launch(exe,where,profile){
  const child=spawn(exe,["--inert"],{cwd:where,env:profile,stdio:"ignore"})
  child.on("error",()=>{})
  const w={pid:child.pid,child,exe,where,profile}
  ensure(Number.isSafeInteger(w.pid)&&w.pid>0,"owned inert window did not launch")
  owned.push(w)
  return w
}
async function shown({pid,child,where}){
  const limit=performance.now()+7000
  do{
    ensure(child.exitCode===null&&child.signalCode===null,"owned inert window quit")
    if(Number(await readFile(join(where,"inert-ready"),"ascii").catch(()=>null))===pid)return
    await sleep(75)
  }while(performance.now()<limit)
  throw new Error("owned inert window did not report shown")
}
try{
  ensure(process.platform==="win32"&&process.env.GITHUB_ACTIONS==="true"&&
    process.env.RUNNER_ENVIRONMENT==="github-hosted","Requires disposable hosted Windows only")
  const [receiverArg,pwshArg]=process.argv.slice(2)
  ensure(isAbsolute(receiverArg??"")&&isAbsolute(pwshArg??"")&&
    basename(receiverArg).toLowerCase()==="omp-receiver.exe"&&basename(pwshArg).toLowerCase()==="pwsh.exe",
    "Expected absolute compiled receiver and proven host PowerShell executable")
  const tmp=await realpath(process.env.RUNNER_TEMP)
  const receiver=await realpath(receiverArg), pwsh=await realpath(pwshArg)
  const rel=relative(tmp,receiver)
  ensure(rel&&!rel.startsWith("..")&&!isAbsolute(rel),"receiver outside disposable runner temp")
  const sourceDigest=createHash("sha256").update(await readFile(receiver)).digest("hex")
  // Bare legacy shell startup and the old exact pre-app lookup are separate.
  const legacy=invoke("legacy-noop","powershell.exe",[...prefix,native+"[Console]::WriteLine('ready')"],{env},12000)
  const legacyFolders=legacy==="ready"?invoke("legacy-exact-known-folders","powershell.exe",
    [...prefix,native+folders],{env},12000):null
  const modernFolders=invoke("known-pwsh-folders",pwsh,[...prefix,native+folders],{env},15000)
  function valid(raw){
    try{
      const info=JSON.parse(raw??"null")
      return info?.Interactive===true&&info.Session>0&&[info.Roaming,info.Home,info.Local].every(p=>typeof p==="string"&&isAbsolute(p))
    }catch{return false}
  }
  ensure(valid(modernFolders),"verified installed pwsh lacks Windows known-folder capability")
  // The actual CDP check will use these same CIM/TCP commands. Detect a
  // missing/inoperable Windows provider before building the Rust app.
  const ownerProbe=createServer()
  await new Promise((ok,fail)=>{ownerProbe.once("error",fail);ownerProbe.listen(0,"127.0.0.1",ok)})
  try{
    const port=ownerProbe.address().port
    const script="$row=@(Get-NetTCPConnection -State Listen -LocalPort "+port+");"+
      "if($row.Count -ne 1 -or $row[0].LocalAddress -ne '127.0.0.1' -or "+
      "$row[0].OwningProcess -ne "+process.pid+"){throw 'Wrong loopback owner'};"+
      "$p=Get-CimInstance Win32_Process -Filter 'ProcessId="+process.pid+"';"+
      "if($p.ProcessId -ne "+process.pid+"){throw 'CIM could not verify the owner'}; 'owned'"
    ensure(invoke("known-pwsh-owned-loopback",pwsh,[...prefix,native+script],{env},15000)==="owned",
      "verified shell cannot inspect owned loopback listener")
  }finally{await new Promise(ok=>ownerProbe.close(ok))}

  const root=await mkdtemp(join(tmp,"omp-v31-launcher-only-"))
  const where=join(root,"inert")
  await mkdir(where)
  const exe=join(where,"omp-receiver.exe")
  await copyFile(receiver,exe)
  ensure(createHash("sha256").update(await readFile(exe)).digest("hex")===sourceDigest,"receiver copy digest changed")
  const item=launch(exe,where,{...env,OMP_PROOF_ROOT:where,OMP_PROOF_MODE:"hosted",TEMP:where,TMP:where,TMPDIR:where})
  await shown(item)
  ensure(invoke("owned-foreground",item.exe,["--control",String(item.pid),"activate-inert"],
    {cwd:item.where,env:item.profile},7000)!==null,"owned native window was not foreground")
  ensure(invoke("owned-sink-keyup",item.exe,["--control",String(item.pid),"release-inert"],
    {cwd:item.where,env:item.profile},7000)!==null,"owned synthetic foreground keyup control failed")
  say("NATIVE_V31_WINDOWS_LAUNCHER_ONLY",{legacyFolders:valid(legacyFolders),modernFolders:valid(modernFolders),
    windowsShown:1,foregroundChecks:1,ownedSinkKeyup:true,ownedLoopbackProvider:true,elapsedMs:Math.round(performance.now()-started),
    app:false,webview:false,conpty:false})
}catch(e){
  const reason=e?.message??""
  say("WINDOWS_LAUNCHER_ONLY_INCOMPLETE",{reason:/^[- \w]{2,100}$/.test(reason)?reason:"launcher control unavailable"})
  process.exitCode=1
}finally{
  for(const {child} of owned)
    if(child.exitCode===null&&child.signalCode===null){try{child.kill()}catch{}}
}
