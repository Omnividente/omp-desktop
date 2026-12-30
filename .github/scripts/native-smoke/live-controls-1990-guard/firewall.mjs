// Hosted proof only; never alter profile settings, only exact owned executable rules.
// Microsoft NetSecurity New-NetFirewallRule supports IPv4/IPv6 ranges and Program;
// ActiveStore provides effective policy. Fail closed if policy cannot be verified.
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {realpath,stat} from "node:fs/promises"
import {isAbsolute,relative,sep} from "node:path"
import {spawnSync} from "node:child_process"
import {windows} from "./host.mjs"
function ps(script){const r=spawnSync("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from("$ErrorActionPreference=\u0027Stop\u0027;"+script,"utf16le").toString("base64")],{windowsHide:true,stdio:["ignore","pipe","ignore"],encoding:"utf8",timeout:30000,maxBuffer:16384});assert(!r.error&&r.status===0,"egress-powershell");return r.stdout.replace(/^\uFEFF/,"").trim()}
const enc=s=>Buffer.from(s,"utf8").toString("base64")
const pathExpr=p=>"[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+enc(p)+"'))"
const v4="0.0.0.0-126.255.255.255",v4b="128.0.0.0-255.255.255.255",v6="::/128",v6b="::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"
const policyCheck=`
if((Get-Service MpsSvc).Status -ne 'Running' -or (Get-Service BFE).Status -ne 'Running'){throw 'services'}
$profiles=@(Get-NetFirewallProfile -PolicyStore ActiveStore)
if($profiles.Count -ne 3 -or @($profiles|Where-Object {$_.Enabled -ne 'True' -or $_.AllowLocalFirewallRules -eq 'False'}).Count){throw 'profiles'}
$secure=@(Get-NetFirewallSecurityFilter -PolicyStore ActiveStore |Where-Object {$_.OverrideBlockRules -eq 'True'})
foreach($s in $secure){$b=@($s|Get-NetFirewallRule);if(@($b|Where-Object {$_.Enabled -eq 'True' -and $_.Direction -eq 'Outbound'}).Count){throw 'outbound authenticated bypass'}}
`
const identityCheck=(name,exe)=>`
$name='${name}'; $program=${pathExpr(exe)}
$r=@(Get-NetFirewallRule -PolicyStore ActiveStore -Name $name)
if($r.Count -ne 1 -or $r[0].Enabled -ne 'True' -or $r[0].Direction -ne 'Outbound' -or $r[0].Action -ne 'Block' -or $r[0].Profile -ne 'Any' -or $r[0].PolicyStoreSourceType -ne 'Local'){throw 'rule'}
$app=@($r|Get-NetFirewallApplicationFilter)
if($app.Count -ne 1 -or $app[0].Program -ine $program -or ($app[0].Package -and $app[0].Package -ne 'Any')){throw 'program'}
$a=@($r|Get-NetFirewallAddressFilter)
if($a.Count -ne 1 -or @($a[0].LocalAddress).Count -ne 1 -or @($a[0].LocalAddress)[0] -ne 'Any'){throw 'local-address'}
function Canon([string]$s){if($s.Contains('-')){ $i=$s.Split('-');if($i.Count -ne 2){throw 'range'};return ([Net.IPAddress]::Parse($i[0]).ToString()+'-'+[Net.IPAddress]::Parse($i[1]).ToString()) };if($s -eq '::/128'){return '::'};return [Net.IPAddress]::Parse($s).ToString()}
$actual=@($a[0].RemoteAddress|ForEach-Object {Canon $_}|Sort-Object)
$wanted=@('${v4}','${v4b}','${v6}','${v6b}'|ForEach-Object {Canon $_}|Sort-Object)
if($actual.Count -ne 4 -or (Compare-Object $actual $wanted)){throw 'addresses'}
$p=@($r|Get-NetFirewallPortFilter)
if($p.Count -ne 1 -or $p[0].Protocol -ne 'Any' -or $p[0].LocalPort -ne 'Any' -or $p[0].RemotePort -ne 'Any'){throw 'ports'}
$svc=@($r|Get-NetFirewallServiceFilter)
$itype=@($r|Get-NetFirewallInterfaceTypeFilter)
$iface=@($r|Get-NetFirewallInterfaceFilter)
$security=@($r|Get-NetFirewallSecurityFilter)
if($svc.Count -ne 1 -or $svc[0].Service -ne 'Any' -or $itype.Count -ne 1 -or @($itype[0].InterfaceType).Count -ne 1 -or @($itype[0].InterfaceType)[0] -ne 'Any' -or $iface.Count -ne 1 -or @($iface[0].InterfaceAlias).Count -ne 1 -or @($iface[0].InterfaceAlias)[0] -ne 'Any'){throw 'scope'}
if($security.Count -ne 1 -or $security[0].Authentication -ne 'NotRequired' -or $security[0].Encryption -ne 'NotRequired' -or $security[0].OverrideBlockRules -eq 'True'){throw 'security scope'}
`
export const hosted=(env,isWindows)=>isWindows===true&&env.GITHUB_ACTIONS==="true"&&env.RUNNER_ENVIRONMENT==="github-hosted"&&env.RUNNER_OS==="Windows"&&env.RUNNER_ARCH==="X64"&&env.GITHUB_REPOSITORY==="Omnividente/omp-desktop"&&env.GITHUB_REF==="refs/heads/dot/proof-live-controls-1990-guard-w4-windows-once"&&env.GITHUB_RUN_ATTEMPT==="1"
const inDir=(a,b)=>{const d=relative(a,b);return d!==""&&d!==".."&&!d.startsWith(".."+sep)&&!isAbsolute(d)}
export async function restrict(exe,cli) {
  assert(hosted(process.env,windows),"hosted-only")
  const dir=await realpath(process.env.RUNNER_TEMP),product=await realpath("product")
  assert(inDir(dir,cli)&&inDir(product,exe)&&(await stat(exe)).isFile()&&(await stat(cli)).isFile()&&await realpath(exe)===exe&&await realpath(cli)===cli,"egress-executables")
  const items=[exe,cli].map(path=>({path,name:"OMP651-"+randomUUID()}));let installed=[]
  const assertNone=()=>{
    assert.equal(ps(`$exe=${pathExpr(exe)}; $cli=${pathExpr(cli)}
    $rows=@(Get-CimInstance Win32_Process -Filter "Name = 'omp.exe' OR Name = 'omp-desktop.exe'" -Property Name,ExecutablePath)
    if(@($rows|Where-Object {!$_.ExecutablePath -or $_.ExecutablePath -ieq $exe -or $_.ExecutablePath -ieq $cli}).Count){throw 'process remains'}
    'absent'`),"absent","egress-process-remains")
  }
  assertNone()
  const verify=()=>{assert.equal(ps(policyCheck+items.map(x=>identityCheck(x.name,x.path)).join("\n")+";'verified'"),"verified","egress-policy")}
  const cleanup=()=>{
    // Never unrestrict an executable with an unconfirmed live process. On an
    // uncertain cleanup, fail closed and retain the rule on this disposable VM.
    assertNone()
    for(const x of installed){
      // Random exact names, initially absent, never wildcard. Revalidate exact path
      // before deleting even our own rule. No global firewall settings.
      assert.equal(ps(`$n='${x.name}'; $program=${pathExpr(x.path)}
      $r=@(Get-NetFirewallRule -PolicyStore PersistentStore -Name $n -ErrorAction SilentlyContinue)
      if($r.Count -ne 1){throw 'rule ownership'}
      $a=@($r|Get-NetFirewallApplicationFilter);if($a.Count -ne 1 -or $a[0].Program -ine $program){throw 'rule ownership'}
      Remove-NetFirewallRule -PolicyStore PersistentStore -Name $n
      if(Get-NetFirewallRule -PolicyStore PersistentStore -Name $n -ErrorAction SilentlyContinue){throw 'remove'}
      'removed'`),"removed","egress-cleanup")
    } installed=[]
  }
  // Incomplete admission never starts the runtime and never removes a possibly
  // installed block. The hosted disposable VM is discarded on any failure.
  assert.equal(ps(policyCheck+";'ready'"),"ready","egress-policy")
  for(const x of items){
      assert.equal(ps(`$n='${x.name}';if(Get-NetFirewallRule -PolicyStore PersistentStore -Name $n -ErrorAction SilentlyContinue){throw 'occupied'};'absent'`),"absent","egress-rule-name")
      installed.push(x)
      assert.equal(ps(`$n='${x.name}';$p=${pathExpr(x.path)}
        New-NetFirewallRule -PolicyStore PersistentStore -Name $n -DisplayName $n -Direction Outbound -Action Block -Enabled True -Profile Any -Program $p -Protocol Any -RemoteAddress @('${v4}','${v4b}','${v6}','${v6b}')|Out-Null
        'created'`),"created","egress-rule-create")
  }
  verify();return {verify,cleanup}
}

// Use the same positive cleanup fence in the actual runner and synthetic tests.
// Missing host (including failed attach) is uncertainty, not successful stop.
export async function finishOwnedCleanup(stopHost,stopDaemon) {
  let hostStopped=false,daemonClean=false,failureStage=typeof stopHost==="function"?null:"host-unverified",stage="host"
  const daemon={}
  try{
    if(typeof stopHost==="function"){await stopHost();hostStopped=true}
    stage="daemon"
    if(typeof stopDaemon==="function"){await stopDaemon(daemon);daemonClean=daemon.remaining===0}
    if(!daemonClean&&!failureStage)failureStage="daemon-unverified"
  }catch{failureStage=stage}
  return {...daemon,status:hostStopped&&daemonClean?"complete":"incomplete",hostStopped,daemonClean,failureStage}
}
export function finishEgress(egress,owned) {
  if(owned?.status!=="complete"||owned.hostStopped!==true||owned.daemonClean!==true||owned.remaining!==0||owned.failureStage!==null){
    // No removal attempt at all, even if an executable probe would say absent.
    return {cleanupStatus:"retained-owned-cleanup-incomplete",cleanupAttempted:false,cleaned:false,finalProcessesAbsent:false}
  }
  try{
    // cleanup() itself checks exact protected process absence before deletion.
    egress.cleanup()
    return {cleanupStatus:"removed",cleanupAttempted:true,cleaned:true,finalProcessesAbsent:true}
  }catch{
    return {cleanupStatus:"removal-unverified",cleanupAttempted:true,cleaned:false,finalProcessesAbsent:false,cleanupFailed:true}
  }
}
