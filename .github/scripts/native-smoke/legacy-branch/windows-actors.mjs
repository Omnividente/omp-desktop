// Proof-only Windows process teardown. One CIM snapshot per observation; no kill,
// reconnect, socket close, or path/text in the receipt. The 15s natural-exit
// acceptance is unchanged; additional observations after it are diagnostic only.
import {isDeepStrictEqual} from "node:util"
import {setTimeout as delay} from "node:timers/promises"
import {win32} from "node:path"

export const ACCEPT_MS=15000, DIAGNOSTIC_MS=60000
const MAX_ACTORS=128, MAX_SAMPLES=121, POLL_MS=500
const ok=(b,c="owned-actor-evidence")=>{if(!b)throw Error(c)}
const keys=(v,k)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("|")===k.slice().sort().join("|")
const uint=(n,min=0)=>Number.isInteger(n)&&n>=min&&n<=0xffffffff
const tick=s=>typeof s==="string"&&/^[1-9]\d{0,18}$/.test(s)&&BigInt(s)<=3155378975999999999n
const id=v=>v.pid+":"+v.start
const actor=v=>keys(v,["pid","parent","start","category","scope"])&&uint(v.pid,1)&&uint(v.parent)&&v.pid!==v.parent&&tick(v.start)&&["desktop","engine","runtime-other","other-owned"].includes(v.category)&&["tree","runtime"].includes(v.scope)&&(v.scope!=="runtime"||["engine","runtime-other"].includes(v.category))
const identity=v=>keys(v,["pid","start"])&&uint(v.pid,1)&&tick(v.start)
const list=(v,check,key=id)=>Array.isArray(v)&&v.length<=MAX_ACTORS&&v.every(check)&&new Set(v.map(key)).size===v.length
const b64=v=>Buffer.from(v).toString("base64")
const decoded=v=>"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+b64(v)+"'))"
const validPath=x=>typeof x==="string"&&win32.isAbsolute(x)&&!/[\0\r\n]/.test(x)
const runtimeNamesValid=names=>Array.isArray(names)&&names.length>=1&&names.length<=128&&names.every(n=>typeof n==="string"&&n.length<=128&&n===n.toLowerCase()&&/\.exe$/.test(n)&&!/[\\/:\0\r\n]/.test(n))&&new Set(names).size===names.length&&names.includes("msedgewebview2.exe")
function common(browser,names){
 ok(validPath(browser)&&win32.basename(browser).toLowerCase()==="msedgewebview2.exe"&&runtimeNamesValid(names),"owned-actor-input")
 // The private runtime was copied into a fresh non-reparse directory by
 // the witness workflow. Only that exact directory can prove ownership
 // of a newly seen process without a live, captured ancestry.
 return `
$browser=${decoded(browser)}
$runtime=[IO.Path]::GetDirectoryName($browser)+'\\'
$runtimeNames=ConvertFrom-Json (${decoded(JSON.stringify(names))})
$rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath -ErrorAction Stop)
if ($rows.Count -lt 2 -or $rows.Count -gt 4096 -or @($rows|Where-Object ProcessId -eq $PID).Count -ne 1){throw 'owned-snapshot'}
$byId=@{}
foreach($r in $rows){$k=[uint32]$r.ProcessId;if($byId.ContainsKey($k)){throw 'owned-snapshot-duplicate'};$byId[$k]=$r}
function Start-Ticks($p){if(!$p.CreationDate){throw 'owned-actor-start'};return [string]$p.CreationDate.ToUniversalTime().Ticks}
function Kind($p){
 if($p.ExecutablePath -and $p.ExecutablePath -ieq $browser){
  if($p.Name -ine 'msedgewebview2.exe'){throw 'owned-engine-name'}
  return 'engine'
 }
 if($p.ExecutablePath -and $p.ExecutablePath.StartsWith($runtime,[StringComparison]::OrdinalIgnoreCase) -and ([IO.Path]::GetFullPath($p.ExecutablePath)).StartsWith($runtime,[StringComparison]::OrdinalIgnoreCase)){return 'runtime-other'}
 return 'other-owned'
}
function Record($p,[string]$scope,[string]$category){
 return [pscustomobject]@{pid=[uint32]$p.ProcessId;parent=[uint32]$p.ParentProcessId;start=(Start-Ticks $p);category=$category;scope=$scope}
}
# A copied executable basename without a fully qualified image path cannot
# disambiguate this case from another runtime. A process older than the
# exact Desktop root is not a new candidate; unknown age fails closed.
function Assert-CandidatePaths([long]$rootStart){
 foreach($p in $rows){
  if($p.Name -in $runtimeNames -and (!$p.ExecutablePath -or ![IO.Path]::IsPathFullyQualified([string]$p.ExecutablePath))){
   if([long](Start-Ticks $p) -ge $rootStart){throw 'owned-runtime-path-unknown'}
  }
 }
}
# Same snapshot only. A child of a still-live, exact owned parent must be
# in the current roster/discovery set, or no actor-zero verdict is possible.
# Historical parent PIDs and children older than that parent do not qualify.
function Assert-ClosedAncestry($live){
 $liveKeys=@{}
 foreach($v in $live){$liveKeys[([string]$v.pid)+':'+$v.start]=$true}
 foreach($v in $live){
  $parent=$byId[[uint32]$v.pid]
  if(!$parent -or (Start-Ticks $parent) -cne $v.start){throw 'owned-actor-changed'}
  foreach($p in @($rows|Where-Object {$_.ParentProcessId -eq $v.pid})){
   $start=Start-Ticks $p
   if([long]$start -lt [long]$v.start){continue}
   $k=([string]$p.ProcessId)+':'+$start
   if(!$liveKeys.ContainsKey($k)){throw 'owned-new-descendant'}
  }
 }
}
`
}
const queryCodes=["owned-snapshot","owned-snapshot-duplicate","owned-actor-start","owned-engine-name","owned-desktop-path","owned-tree-cycle","owned-engine-path","owned-tree-bound","owned-known-duplicate","owned-actor-changed","owned-runtime-path-unknown","owned-new-descendant","owned-actor-query"]
function run(shell,script,timeout){
 let raw,v
 // Expose only fixed diagnosis codes. Never echo CIM errors, paths,
 // PowerShell invocation text, or unrelated process properties.
 const wrapped=`try { ${script} } catch { $code=[string]$_.Exception.Message;if($code -notin @(${queryCodes.map(x=>"'"+x+"'").join(",")})){$code='owned-actor-query'};ConvertTo-Json -Compress -InputObject ([pscustomobject]@{error=$code}) }`
 try{raw=shell(wrapped,timeout)}catch{throw Error("owned-actor-query")}
 ok(typeof raw==="string"&&raw.length>0&&raw.length<=256*1024,"owned-actor-query")
 try{v=JSON.parse(raw)}catch{throw Error("owned-actor-query")}
 if(keys(v,["error"]))throw Error(queryCodes.includes(v.error)?v.error:"owned-actor-query")
 return v
}
export function validateWindowsActorRoster(v,pid){
 ok(keys(v,["snapshot","ownershipChecked","actors","staleParentEdges"])&&v.snapshot===true&&v.ownershipChecked===true&&list(v.actors,actor,x=>x.pid)&&v.actors.length>=2&&uint(v.staleParentEdges)&&v.staleParentEdges<=4096)
 const [root,...rest]=v.actors,byPid=new Map(v.actors.map(x=>[x.pid,x]))
 ok(root.pid===pid&&root.scope==="tree"&&root.category==="desktop"&&rest.some(x=>x.scope==="tree"&&x.category==="engine")&&rest.every(x=>x.category!=="desktop"))
 for(const v of rest.filter(x=>x.scope==="tree")){
  let current=v
  const seen=new Set()
  while(current.pid!==root.pid){
   ok(!seen.has(current.pid));seen.add(current.pid)
   const parent=byPid.get(current.parent)
   ok(parent?.scope==="tree"&&BigInt(parent.start)<=BigInt(current.start))
   current=parent
  }
 }
 return true
}
export function captureWindowsActors(pid,exe,browser,names,shell){
 ok(uint(pid,1)&&validPath(exe)&&win32.basename(exe).toLowerCase()==="omp-desktop.exe","owned-actor-input")
 const r=run(shell,common(browser,names)+`
$desktop=[uint32]${pid};$exe=${decoded(exe)}
$root=$byId[$desktop]
if(!$root -or $root.ExecutablePath -ine $exe){throw 'owned-desktop-path'}
Assert-CandidatePaths ([long](Start-Ticks $root))
$ids=[Collections.Generic.List[uint32]]::new();$ids.Add($desktop)
$actors=[Collections.Generic.List[object]]::new();$actors.Add((Record $root 'tree' 'desktop'))
$stale=0
for($i=0;$i -lt $ids.Count;$i++){
 $parent=$byId[$ids[$i]]
 foreach($p in @($rows|Where-Object {$_.ParentProcessId -eq $ids[$i]})){
  $child=[uint32]$p.ProcessId
  # Windows PIDs can be reused. An older process cannot be a child of
  # this newer parent, even if its historical ParentProcessId matches.
  if([long](Start-Ticks $p) -lt [long](Start-Ticks $parent)){$stale++;continue}
  if($ids.Contains($child)){throw 'owned-tree-cycle'}
  $cat=Kind $p
  if($p.Name -ieq 'msedgewebview2.exe' -and $cat -ne 'engine'){throw 'owned-engine-path'}
  $ids.Add($child);$actors.Add((Record $p 'tree' $cat))
  if($ids.Count -gt ${MAX_ACTORS}){throw 'owned-tree-bound'}
 }
}
# Include only processes whose *actual executable* is in the unique private
# runtime, even if they outlived their original ancestor. No other orphan
# or unrelated process is added or printed.
foreach($p in $rows){
 if(!$ids.Contains([uint32]$p.ProcessId)){
  $cat=Kind $p
  if($cat -in @('engine','runtime-other')){$actors.Add((Record $p 'runtime' $cat))}
 }
}
if($actors.Count -gt ${MAX_ACTORS}){throw 'owned-tree-bound'}
Assert-ClosedAncestry $actors
ConvertTo-Json -Compress -Depth 6 -InputObject ([pscustomobject]@{snapshot=$true;ownershipChecked=$true;actors=@($actors.ToArray());staleParentEdges=$stale})
`,12000)
 ok(validateWindowsActorRoster(r,pid))
 return r
}
function validateBatch(r,known){
 ok(keys(r,["snapshot","ownershipChecked","remaining","reused","discovered"])&&r.snapshot===true&&r.ownershipChecked===true&&list(r.remaining,actor,x=>x.pid)&&list(r.reused,identity)&&list(r.discovered,actor,x=>x.pid))
 const old=new Map(known.map(v=>[id(v),v])),now=new Map(r.remaining.map(v=>[id(v),v])),fresh=new Map(r.discovered.map(v=>[id(v),v]))
 for(const v of r.remaining){
  const was=old.get(id(v))
  if(was)ok(isDeepStrictEqual(was,v)&&!fresh.has(id(v)))
  else ok(v.scope==="runtime"&&isDeepStrictEqual(fresh.get(id(v)),v))
 }
 for(const v of r.discovered)ok(!old.has(id(v))&&isDeepStrictEqual(now.get(id(v)),v)&&v.scope==="runtime")
 for(const v of r.reused)ok(old.has(id(v))&&!now.has(id(v)))
 ok(known.length+r.discovered.length<=MAX_ACTORS)
 return true
}
export function sampleWindowsActors(known,browser,names,shell,timeout){
 ok(list(known,actor)&&known.length>=2&&known[0].category==="desktop"&&known[0].scope==="tree"&&uint(timeout,1)&&timeout<=12000,"owned-actor-input")
 const r=run(shell,common(browser,names)+`
$known=ConvertFrom-Json (${decoded(JSON.stringify(known))})
Assert-CandidatePaths ([long]$known[0].start)
$knownKeys=@{};$remaining=[Collections.Generic.List[object]]::new();$reused=[Collections.Generic.List[object]]::new();$discovered=[Collections.Generic.List[object]]::new()
foreach($v in $known){
 $k=([string]$v.pid)+':'+$v.start
 if($knownKeys.ContainsKey($k)){throw 'owned-known-duplicate'};$knownKeys[$k]=$true
 $p=$byId[[uint32]$v.pid]
 if(!$p){continue}
 if((Start-Ticks $p) -cne $v.start){$reused.Add([pscustomobject]@{pid=[uint32]$v.pid;start=[string]$v.start});continue}
 # Same kernel identity must not change its historical parent or category.
 $cat=if($v.category -eq 'desktop'){'desktop'}else{Kind $p}
 if($p.Name -ieq 'msedgewebview2.exe' -and $cat -ne 'engine'){throw 'owned-engine-path'}
 if([uint32]$p.ParentProcessId -ne [uint32]$v.parent -or $cat -cne $v.category){throw 'owned-actor-changed'}
 $remaining.Add((Record $p $v.scope $cat))
}
foreach($p in $rows){
 $cat=Kind $p
 if($cat -notin @('engine','runtime-other')){continue}
 $k=([string]$p.ProcessId)+':'+(Start-Ticks $p)
 if(!$knownKeys.ContainsKey($k)){
  $v=Record $p 'runtime' $cat
  $discovered.Add($v);$remaining.Add($v)
 }
}
if($remaining.Count -gt ${MAX_ACTORS} -or $known.Count+$discovered.Count -gt ${MAX_ACTORS}){throw 'owned-tree-bound'}
Assert-ClosedAncestry $remaining
ConvertTo-Json -Compress -Depth 6 -InputObject ([pscustomobject]@{snapshot=$true;ownershipChecked=$true;remaining=@($remaining.ToArray());reused=@($reused.ToArray());discovered=@($discovered.ToArray())})
`,timeout)
 ok(validateBatch(r,known))
 return r
}
export function newWindowsCloseProof(roster,pid){
 ok(validateWindowsActorRoster(roster,pid))
 return {schema:2,acceptMs:ACCEPT_MS,diagnosticMs:DIAGNOSTIC_MS,roster,rootExit:null,samples:[],outcome:"awaiting-root-exit"}
}
const rootExitValid=(v,root)=>keys(v,["pid","start","exitCode","signalCode","observedAtMs"])&&v.pid===root.pid&&v.start===root.start&&v.exitCode===0&&v.signalCode===null&&Number.isSafeInteger(v.observedAtMs)&&v.observedAtMs>0
const track=(r,known,gone)=>{
 validateBatch(r,known)
 const present=new Set(r.remaining.map(id))
 // An exited exact PID/start identity cannot reappear. A reused PID is
 // not the old actor and is never treated as such.
 for(const v of r.remaining)ok(!gone.has(id(v)))
 for(const v of known)if(!present.has(id(v)))gone.add(id(v))
 known.push(...r.discovered)
}
export async function observeWindowsActorExit(proof,exit,started,browser,names,shell,socketState,{now=()=>performance.now(),sleep=delay}={}){
 ok(proof.outcome==="awaiting-root-exit"&&rootExitValid(exit,proof.roster.actors[0])&&Number.isFinite(started)&&typeof socketState==="function")
 proof.rootExit=exit;proof.outcome="observing"
 const known=[...proof.roster.actors],gone=new Set()
 const elapsed=()=>Math.max(0,Math.ceil(now()-started))
 try{
  while(proof.samples.length<MAX_SAMPLES&&elapsed()<DIAGNOSTIC_MS){
   const startedMs=elapsed(),timeout=Math.max(1,Math.min(12000,DIAGNOSTIC_MS-startedMs)),r=sampleWindowsActors(known,browser,names,shell,timeout),elapsedMs=elapsed(),state=socketState()
   ok(uint(state)&&state<=3&&elapsedMs>=startedMs)
   track(r,known,gone)
   proof.samples.push({startedMs,elapsedMs,socketState:state,...r})
   if(!r.remaining.length){
    if(elapsedMs<=ACCEPT_MS){proof.outcome="natural-zero";ok(validateWindowsActorClose(proof,exit.pid));return true}
    proof.outcome="deadline-late-zero";break
   }
   if(elapsedMs>=DIAGNOSTIC_MS)break
   await sleep(Math.min(POLL_MS,DIAGNOSTIC_MS-elapsedMs))
  }
 }catch(error){proof.outcome="query-or-evidence-failed";throw error}
 if(proof.outcome==="observing")proof.outcome="deadline-survivors"
 throw Error("owned-actors-gone")
}
// Independent readback: success is only a complete natural zero <=15s after
// observed normal root exit, with strict roster/snapshot/identity chronology.
export function validateWindowsActorClose(proof,pid){
 ok(keys(proof,["schema","acceptMs","diagnosticMs","roster","rootExit","samples","outcome"])&&proof.schema===2&&proof.acceptMs===ACCEPT_MS&&proof.diagnosticMs===DIAGNOSTIC_MS&&proof.outcome==="natural-zero")
 validateWindowsActorRoster(proof.roster,pid)
 ok(rootExitValid(proof.rootExit,proof.roster.actors[0])&&Array.isArray(proof.samples)&&proof.samples.length>=1&&proof.samples.length<=MAX_SAMPLES)
 const known=[...proof.roster.actors],gone=new Set()
 let last=0
 for(let i=0;i<proof.samples.length;i++){
  const s=proof.samples[i]
  ok(keys(s,["startedMs","elapsedMs","socketState","snapshot","ownershipChecked","remaining","reused","discovered"])&&uint(s.startedMs)&&uint(s.elapsedMs)&&s.startedMs>=last&&s.elapsedMs>=s.startedMs&&s.elapsedMs<=ACCEPT_MS&&uint(s.socketState)&&s.socketState<=3)
  if(!i)ok(s.startedMs<=POLL_MS)
  track({snapshot:s.snapshot,ownershipChecked:s.ownershipChecked,remaining:s.remaining,reused:s.reused,discovered:s.discovered},known,gone)
  ok((s.remaining.length===0)===(i===proof.samples.length-1))
  last=s.elapsedMs
 }
 return true
}
