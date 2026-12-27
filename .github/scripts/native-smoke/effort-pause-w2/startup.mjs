// A closed diagnostic vocabulary. Never publish raw extension data or paths.
import { spawnSync } from "node:child_process"
export const isPid = n => Number.isSafeInteger(n)&&n>0&&n<=0xffffffff
const errorCodes = new Set(["entry-cap","model-identity","effort","row-cap","marker-precondition","marker","hold","thaw","stop","unexpected-input","unexpected-clear","unexpected-switch","unexpected-switch-commit","unexpected-turn","unexpected-agent","unexpected-tool","unexpected-provider","veto-precondition","veto-result","veto","unexpected-shutdown","diagnostic-stop-marker",...['owner','entries','model','effort','editor','state','encode','append','import'].map(s=>"observer-"+s)])
const phases = {
  import:["version","sameAgent","sameGateClass","sameGate","gateInstance","pauseBoolean"],
  "import-failed":["version"], context:["main","tui","cwd","home","id","file"],
  owner:["registrySession","notDisposed","manager","ownerClass"],
  "context-error":[],"owner-error":[],"timer-error":[],"observer-write-error":[],"stop-requested":[],"stop-complete":[]
}
export function summarizeStartup(rows,rootPid) {
  let pid=null
  const phasesSeen=[]
  for(const [i,row] of rows.entries()) {
    if(!row||!isPid(row.pid)||row.seq!==i+1||(pid!==null&&row.pid!==pid)||!Object.hasOwn(phases,row.phase)) throw Error("startup-record")
    const keys=phases[row.phase]
    if(Object.keys(row).length!==3+keys.length||keys.some(k=>typeof row[k]!=="boolean")) throw Error("startup-record")
    pid=row.pid
    phasesSeen.push({phase:row.phase,...Object.fromEntries(keys.map(k=>[k,row[k]]))})
  }
  return {pid,report:{rows:rows.length,pidEqual:pid===null||!isPid(rootPid)?null:pid===rootPid,phases:phasesSeen}}
}
export function summarizeRecord(row,index,rootPid,ownerPid) {
  const pidValid=isPid(row?.pid),seqEqual=row?.seq===index+1
  const pidEqual=pidValid&&row.pid===rootPid,ownerEqual=pidValid&&row.pid===ownerPid
  const observerError=row?.error==null?null:errorCodes.has(row.error)?row.error:"unknown-observer-error"
  return {seqExpected:index+1,seqEqual,pidValid,pidEqual,ownerEqual,observerError,
    reason:!seqEqual?"observer-sequence":!pidValid?"observer-pid-invalid":!ownerEqual?"observer-owner-mismatch":observerError?"observer-error":null}
}
const phasesFor=p=>phases[p]
export function startupPassed(report) {
  const phases=report?.phases
  return phases?.length===3&&phases.every((p,i)=>p.phase===["import","context","owner"][i]&&
    Object.keys(p).length===1+phasesFor(p.phase).length&&phasesFor(p.phase).every(k=>p[k]===true))
}
// Adapted from prior #620's Win32_Process attestation. The script emits no
// executable path, PID, command line, environment, or creation timestamp.
// A mismatch is admissible ONLY if the entire live lineage consists of the
// exact digest-pinned CLI executable and terminates in the PTY child/root.
export function attestWindows(root,owner,driver,cli,driverExe,launchedAt) {
  if(![root,owner,driver].every(isPid)||!Number.isSafeInteger(launchedAt)) return {status:"invalid-pid",depth:0}
  const args=Buffer.from(JSON.stringify({root,owner,driver,cli,driverExe,launchedAt}),"utf8").toString("base64")
  const script=String.raw`$ErrorActionPreference='Stop'
$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${args}')) | ConvertFrom-Json
function Get-Owned($n) { Get-CimInstance Win32_Process -Filter ('ProcessId='+$n) -Property ProcessId,ParentProcessId,ExecutablePath,CreationDate }
$r=@{status='query-failed';depth=0}
try {
 $d=Get-Owned $a.driver
 if(!$d -or $d.ExecutablePath -ine $a.driverExe -or !$d.CreationDate){$r.status='driver-missing';throw 'stop'}
 $birth=$d.CreationDate.ToUniversalTime().Ticks
 $lower=[DateTimeOffset]::FromUnixTimeMilliseconds($a.launchedAt-2000).UtcDateTime.Ticks
 if($birth -lt $lower){$r.status='birth-order';throw 'stop'}
 $n=[int64]$a.owner;$seen=@{};$newer=[long]::MaxValue
 for($i=0;$i -lt 12;$i++){
  if($n -le 0 -or $seen.ContainsKey($n)){$r.status='ancestry';throw 'stop'}
  $seen[$n]=1;$p=Get-Owned $n
  if(!$p -or !$p.ExecutablePath -or !$p.CreationDate){$r.status='runtime-missing';throw 'stop'}
  $r.depth++
  if($p.ExecutablePath -ine $a.cli){$r.status='runtime-executable';throw 'stop'}
  $born=$p.CreationDate.ToUniversalTime().Ticks
  if($born -lt $birth -or $born -gt $newer){$r.status='birth-order';throw 'stop'}
  $newer=$born
  if($n -eq $a.root){
   if($p.ParentProcessId -ne $a.driver){$r.status='root-parent';throw 'stop'}
   $r.status='owned';break
  }
  $n=[int64]$p.ParentProcessId
 }
 if($r.status -eq 'query-failed'){$r.status='ancestry'}
}catch{}
$r|ConvertTo-Json -Compress`
  return runProbe(script,["invalid-pid","query-failed","driver-missing","birth-order","ancestry","runtime-missing","runtime-executable","root-parent","owned"],true)
}
function runProbe(script,statuses,depth=false) {
  const p=spawnSync("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(script,"utf16le").toString("base64")],{windowsHide:true,stdio:["ignore","pipe","ignore"],encoding:"utf8",timeout:12000,maxBuffer:1024})
  if(p.error||p.status!==0)return depth?{status:"query-failed",depth:0}:{status:"query-failed",count:null}
  try {
    const x=JSON.parse(p.stdout.replace(/^\uFEFF/,""));const key=depth?"depth":"count"
    if(Object.keys(x).length!==2||!statuses.includes(x.status)||!Number.isSafeInteger(x[key])||x[key]<0||x[key]>12)throw Error()
    return x
  }catch{return depth?{status:"query-failed",depth:0}:{status:"query-failed",count:null}}
}
// Observe only the exact temporary standalone executable. No process-kill
// fallback here; the owned driver is responsible for normal/forced exit.
export function countWindowsCli(cli) {
  const args=Buffer.from(cli,"utf8").toString("base64")
  return runProbe(String.raw`$ErrorActionPreference='Stop'
$cli=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${args}'))
try {
 $r=@(Get-CimInstance Win32_Process -Filter "Name = 'omp.exe'" -Property ExecutablePath | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $cli })
 @{status='observed';count=$r.Count}|ConvertTo-Json -Compress
}catch{ @{status='query-failed';count=0}|ConvertTo-Json -Compress }`,["observed","query-failed"])
}
// No PID equality relaxation without exact same-executable ancestry.
export function startupAdmitted(report,ownership,record) {
  return startupPassed(report)&&ownership?.status==="owned"&&Number.isInteger(ownership.depth)&&ownership.depth>0&&ownership.depth<=12&&
    (report.pidEqual?ownership.depth===1:report.pidEqual===false&&ownership.depth>=2)&&
    record?.reason===null&&record.seqEqual===true&&record.pidValid===true&&record.seqExpected===1&&record.observerError===null&&record.ownerEqual===true&&record.pidEqual===report.pidEqual
}
