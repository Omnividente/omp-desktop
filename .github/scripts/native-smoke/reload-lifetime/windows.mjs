import { spawnSync } from "node:child_process"
const isPid = n => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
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
