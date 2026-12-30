// Synthetic normalized wire reports based on official upstream 19.9.0
// Stencil usage and prior Codex credit contract. The version is a fixture,
// not a stock OMP executable or evidence of live provider behavior.
import * as procFs from 'node:fs/promises'
const provider = 'openai-codex', stencilProvider = 'stencil'
// Admission is a second, local check of the reviewed one-shot workflow's
// GitHub push event, never a substitute for its job guard.
export function admittedPush(env,event,binding,windows) {
  const ref='refs/heads/dot/proof-stencil-chat-native-once-r3-linux-split'
  return env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&env.RUNNER_ARCH==='X64'&&
    env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_REF===ref&&
    env.GITHUB_RUN_ATTEMPT==='1'&&/^[0-9a-f]{40}$/.test(env.GITHUB_SHA??'')&&
    event?.ref===ref&&event.before===binding.source&&event.after===env.GITHUB_SHA&&
    event.created===false&&event.deleted===false&&event.forced===false&&
    windows===false&&env.RUNNER_OS==='Linux'
}
// This single missing case is Linux-only. GUI admission requires the real
// Xvfb display; validator may run after Xvfb exits.
export function admittedGuiPush(env,event,binding,windows) {
  return admittedPush(env,event,binding,windows)&&(windows||/^:\d+$/.test(env.DISPLAY??''))
}
// Construct the Win32 extended-path prefix inside PowerShell, not a cooked
// JavaScript string. Normalize both expected and observed exact paths; the
// case-insensitive comparison otherwise stays strict and read-only.
export function windowsProcessAbsenceScript(exe,cli) {
  const expected=Buffer.from(JSON.stringify([exe,cli]),'utf8').toString('base64')
  return `
      $prefix=([string][char]92)+[char]92+'?'+[char]92
      function Normalize-NativeCreditPath([string]$path) {
        if($path.StartsWith($prefix,[StringComparison]::Ordinal)) { $path.Substring($prefix.Length) } else { $path }
      }
      $expectedRaw=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${expected}')) | ConvertFrom-Json
      $expected=@($expectedRaw | ForEach-Object { Normalize-NativeCreditPath $_ })
      $rows=@(Get-CimInstance Win32_Process -Filter "Name='omp-desktop.exe' OR Name='credit-fixture.exe'" -Property Name,ExecutablePath)
      foreach($row in $rows) {
        if(!$row.ExecutablePath) { return 'unverified' }
        $actual=Normalize-NativeCreditPath $row.ExecutablePath
        if($expected -icontains $actual) { return 'present' }
      }
      'absent'`
}
// The two controlled executables are direct regular-file launches on a fresh
// hosted runner; their source does not set a process name or UID. Keep every
// readable exact exe match authoritative (even if comm differs). Only an
// EACCES/EPERM on an explicitly unrelated valid kernel comm can be skipped.
// This is an owned test scope, not an arbitrary/hostile process search.
const vanished = error => ['ENOENT','ESRCH'].includes(error?.code)
const permission = error => ['EACCES','EPERM'].includes(error?.code)
const linuxNames = ['omp-desktop','credit-fixture']
export const cliCallCodes = ['version','update-check','config-json','config-text','config-path','models-refresh','models','usage','agents-unpack']
const rejectedCallCodes = ['unexpected-pty','unexpected-update','unexpected-config','unexpected-models','unexpected-usage','unexpected-agents','unexpected-other']
export function callCode(code) {
  if(cliCallCodes.includes(code)) return code
  throw Error(rejectedCallCodes.includes(code)?code:'unexpected-cli')
}
export function countCallCodes(codes) {
  const counts={}
  for(const raw of codes) {
    const code=callCode(raw.trim())
    counts[code]=(counts[code]??0)+1
  }
  return counts
}
export function requireUnchangedCleanupCalls(after,final) {
  // Read every closed code, then check no usage/update query appeared after
  // the last browsing ledger. A shutdown-triggered unknown/PTY is rejected
  // by countCallCodes, irrespective of how quickly that process exited.
  for(const code of ['usage','update-check'])
    if((after[code]??0)!==(final[code]??0))throw Error('cleanup-extra-cli')
}
export function callIdentity(name,windows) {
  const match=windows?/^(\d+)-(\d+)\.txt$/.exec(name):/^(\d+)-(\d+)-(\d+)\.txt$/.exec(name)
  const pid=Number(match?.[1])
  if(!match||!Number.isSafeInteger(pid)||pid<=0||(!windows&&!/^[1-9]\d*$/.test(match[3]))) throw Error('call-receipts')
  return {pid,start:match[3]}
}
function linuxIdentityFromStat(pid,raw) {
  const end=raw.lastIndexOf(') '),fields=raw.slice(end+2).trim().split(/\s+/)
  const start=fields[19],state=fields[0]
  if(!raw.startsWith(pid+' (')||end<0||!start||!/^[1-9]\d*$/.test(start)||!/^[A-Za-z]$/.test(state))throw Error('process-start-identity')
  return {start,state}
}
export function linuxStartFromStat(pid,raw) {return linuxIdentityFromStat(pid,raw).start}
export async function linuxProcessStart(pid,io=procFs) {
  try {return linuxStartFromStat(pid,await io.readFile('/proc/'+pid+'/stat','utf8'))}
  catch(error) {if(vanished(error))return null;throw Error('process-start-identity')}
}
export async function linuxOwnApp(pid,exe,io=procFs,uid=process.getuid()) {
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('process-start-identity')
  const path='/proc/'+pid
  const start=await linuxProcessStart(pid,io)
  if(!start||(await io.stat(path)).uid!==uid||await io.readlink(path+'/exe')!==exe||await linuxProcessStart(pid,io)!==start)throw Error('process-start-identity')
  return {pid,start}
}
async function linuxStatGoneOrExited(pid,path,io) {
  try {
    const {state}=linuxIdentityFromStat(pid,await io.readFile(path+'/stat','utf8'))
    return ['Z','X','x'].includes(state)
  } catch(error) {if(vanished(error))return true;throw Error('process-probe-unknown')}
}
export async function linuxBinariesAbsent(exe,cli,owned=[],io=procFs,uid=process.getuid()) {
  const paths=[exe,cli,exe+' (deleted)',cli+' (deleted)']
  if(!exe.endsWith('/'+linuxNames[0])||!cli.endsWith('/'+linuxNames[1]))throw Error('process-probe-path')
  // PID reuse is not the same owned process; inability to confirm start is
  // never accepted. These identities are local only, not public evidence.
  for(const item of owned)if(await linuxProcessStart(item.pid,io)===item.start)return false
  let names
  try {names=await io.readdir('/proc')}catch{throw Error('process-probe-list')}
  for(const name of names.filter(n=>/^\d+$/.test(n))) {
    const path='/proc/'+name
    try {if((await io.stat(path)).uid!==uid)continue}
    catch(error) {if(vanished(error))continue;throw Error('process-probe-owner')}
    try {if(paths.includes(await io.readlink(path+'/exe')))return false}
    catch(error) {
      if(vanished(error)) {
        // /proc/exe also lacks a target for zombies. Don't infer disappearance
        // from ENOENT alone if the same PID still has a live process record.
        if(await linuxStatGoneOrExited(Number(name),path,io))continue
        throw Error('process-probe-exe')
      }
      if(!permission(error))throw Error('process-probe-exe')
      let comm
      try {comm=await io.readFile(path+'/comm','utf8')}
      catch(commError) {
        if(vanished(commError)&&await linuxStatGoneOrExited(Number(name),path,io))continue
        throw Error('process-probe-unknown')
      }
      // Linux TASK_COMM_LEN=16 including NUL. No path, argv or process name
      // is reported. Unknown/unreadable/known candidate identities fail closed.
      if(!/^[\x20-\x7e]{1,15}\n$/.test(comm)||!comm.trim())throw Error('process-probe-unknown')
      if(linuxNames.includes(comm.slice(0,-1)))throw Error('process-probe-candidate')
    }
  }
  return true
}
// Closed representation of one trusted requested key. Exact WebKitGTK
// 2.52.6 maps shifted XKB ISO_Left_Tab to key Unidentified, physical Tab,
// VK_TAB and Shift; the actual native focus transition remains mandatory.
// This helper is serialized into the read-only browser event observer.
export function trustedKeyRepresentation(e,chord,windows) {
  if(!['Enter','ArrowDown','Escape','Tab','Shift+Tab'].includes(chord))return null
  const shift=chord==='Shift+Tab',key=shift?'Tab':chord
  if(e?.type!=='keydown'||e.trusted!==true||e.shift!==shift||e.alt!==false||e.ctrl!==false||e.meta!==false)return null
  if(e.key===key)return 'standard'
  if(!windows&&shift&&e.key==='Unidentified'&&e.code==='Tab')return 'linux-iso-left-tab'
  return null
}
export const keySteps=plan=>['summary-enter-close','summary-enter-open','image-picker-escape','picker-arrow-down',plan.selectChat?'picker-enter':'picker-escape','modal-tab','modal-shift-tab','modal-escape']
// A failed exercise may continue to the next independent synthetic case only
// after its full cleanup succeeds. Cleanup rejection is never swallowed.
export async function exerciseWithCleanup(exercise,onFailure,cleanup) {
  let passed=true
  try {await exercise()}catch(error){passed=false;onFailure(error)}
  await cleanup()
  return passed
}
// The next synthetic case may reuse the owned Windows settings location only
// after the previous live case had positive launch/stop and read baselines.
// A missing early baseline is not a successful cleanup certificate.
export function requireCaseContinuation(evidence,windows,final,settingsAfter) {
  const {beforeProcessesAbsent,hostStopped,ownedAppIdentityVerified,before,settingsBefore}=evidence
  if(beforeProcessesAbsent!==true||hostStopped!==true||(!windows&&ownedAppIdentityVerified!==true)||
    !Number.isSafeInteger(before?.usage)||before.usage<1||!Number.isSafeInteger(before?.['config-json'])||before['config-json']<1||
    typeof settingsBefore!=='string'||!/^[0-9a-f]{64}$/.test(settingsBefore))throw Error('case-containment-unverified')
  if(final.usage!==before.usage)throw Error('read-only-no-extra-usage')
  if(settingsAfter!==settingsBefore)throw Error('settings-changed-cleanup')
}
// Stencil catalog kinds are emitted by stock models-cli; missing kind is a
// separate backward-compatible input, not a reported chat kind.
export const models={models:[
  {provider:stencilProvider,id:'fixture-chat',selector:'stencil/fixture-chat',name:'Fixture chat',kind:'chat',thinking:[]},
  {provider:stencilProvider,id:'fixture-unknown',selector:'stencil/fixture-unknown',name:'Fixture unknown',thinking:[]},
  {provider:stencilProvider,id:'fixture-image',selector:'stencil/fixture-image',name:'Fixture image',kind:'image',thinking:[]},
]}
export const roles={default:'chat',smol:'unknown',image:'image'}
const modelRoles=Object.fromEntries(Object.entries(roles).map(([role,key])=>
  [role,models.models.find(x=>x.name==='Fixture '+key).selector]))
const entry=(type,value)=>({type,value,description:'Synthetic fixture'})
function config() {
  return {
    'modelRoles':entry('record',modelRoles),
    'retry.usageAwareFallback':entry('boolean',false),
    'retry.usageReservePolicy':entry('enum','confirm'),
    'retry.usageReservePct':entry('number',10),
    'retry.modelFallback':entry('boolean',true),
    'advisor.enabled':entry('boolean',false),
    'disabledProviders':entry('array',[]),
  }
}
// b07ddb6ca524... stencil.ts windowLimit: the shared 5h/7d budgets
// and the distinct 30d media counter (tier only, no shared=true).
function stencilWindow(id,used,now) {
  const [label,durationMs]={
    '5h':['5 Hour',5*3600000],'7d':['Weekly',7*86400000],'30d':['30 Day',30*86400000],
  }[id]
  const media=id==='30d'
  return {id:'stencil:'+id,label:media?'omp pass media':'omp pass',
    scope:{provider:stencilProvider,windowId:id,...(media?{tier:'media'}:{shared:true})},
    window:{id,label,durationMs,resetsAt:now+durationMs},
    amount:{used:used*100,limit:100,remaining:Math.max(0,100-used*100),
      usedFraction:used,remainingFraction:Math.max(0,1-used),unit:'percent'},
    status:used===1?'exhausted':'ok'}
}
function stencil(name,now,{reverse=false,extra={}}={}) {
  const accountId='native-credit-'+name
  return {provider:stencilProvider,fetchedAt:now-10000,
    metadata:{accountId,workspaceId:accountId,email:name+'@example.invalid',planStatus:'active',...extra},
    limits:[stencilWindow('5h',reverse?1:.1,now),stencilWindow('7d',.2,now),
      stencilWindow('30d',reverse ? .2 : 1,now)]}
}
function codex(name,now,legacy=false) {
  return {provider,fetchedAt:now-10000,metadata:{accountId:'native-credit-'+name,email:name+'@example.invalid',
    allowed:true,limitReached:false,meterStates:{chat:{allowed:true,limitReached:false},spark:{allowed:false,limitReached:true}}},
    limits:[
      {id:'openai-codex:primary',label:'Fixture plan',scope:{provider,shared:true,windowId:'5h'},
        window:{id:'5h',label:'5 hours'},amount:{unit:'percent',usedFraction:1},status:'warning'},
      {id:'openai-codex:spark:primary',label:'Spark',scope:{provider,shared:true,windowId:'5h',tier:'spark',modelId:'fixture/spark'},
        window:{id:'5h',label:'5 hours'},amount:{unit:'percent',usedFraction:1},status:'exhausted'},
    ],...(legacy?{}:{credits:{unit:'credits',balance:'62170.7214510000',funding:'credits',
      hasCredits:true,unlimited:false,overageLimitReached:false,spendCapReached:false,includedUsageAllowed:false}})}
}
// Match exact existing card IDs. No raw identity or profile exported.
export function accountId(name,p=provider,identity='accountId:native-credit-'+name) {
  let hash=0xcbf29ce484222325n
  for(const byte of Buffer.from(p+'\0'+identity,'utf8'))
    hash=BigInt.asUintN(64,(hash^BigInt(byte))*0x100000001b3n)
  return 'usage-'+hash.toString(16).padStart(16,'0')
}
const expectStencil=(name,split=false,reverse=false)=>({
  name,id:accountId(name,stencilProvider),stencil:true,split,status:split?'limited':'exhausted',
  meterValues:reverse?[100,20,20]:[10,20,100],
})
const expectCredit=(name,legacy=false)=>({
  name,id:accountId(name),status:'limited',ordinary:'limited',spark:'exhausted',used:100,
  credits:legacy?null:{balance:'62170.7214510000',funding:'credits',held:true},
})
const rejection={provider:stencilProvider,type:'oauth',email:'AMBIGUOUS@example.invalid',usageAuthRejected:403}
export const plans=[
  {id:'split',version:'19.9.0',lang:'ru',theme:'dark',size:[1040,710],capture:'split',selectChat:true,
    modelStatus:{chat:'ok',unknown:'exhausted',image:'exhausted'},
    build(now) {return [stencil('split',now),codex('funded-canary',now)]},
    checks:[expectStencil('split',true),expectCredit('funded-canary')]},
  {id:'negative',version:'19.9.0',lang:'en',theme:'light',size:[1040,710],capture:'ambiguous',selectChat:false,
    modelStatus:{chat:'exhausted',unknown:'exhausted',image:'exhausted'},
    build(now) {return [
      stencil('reverse',now,{reverse:true}),
      stencil('ambiguous',now),
      stencil('header-merged',now,{extra:{headersUpdatedAt:now-10000,etag:'fixture-etag'}}),
      codex('legacy-canary',now,true),
    ]},
    unreported:[rejection],
    checks:[expectStencil('reverse',false,true),expectStencil('ambiguous'),expectStencil('header-merged'),
      {name:'rejected',id:accountId('',stencilProvider,'email:'+rejection.email),status:'unknown',unreported:true},
      expectCredit('legacy-canary',true)]},
]
// Prior Windows cases and Linux negative are immutable historical evidence.
export const splitPlans=Object.freeze([plans[0]])
export function payload(p,now) {
  if(!Number.isSafeInteger(now)||now<1000000||!plans.includes(p)) throw Error('fixture-input')
  return {
    'version.txt':p.version+'\n',
    'config.json':JSON.stringify(config()),
    'config.txt':'retry.usageReservePolicy = confirm (confirm|auto|fail-closed)\nretry.usageAwareFallback = false (boolean)\nretry.usageReservePct = 10 (number)\n',
    'models.json':JSON.stringify(models),
    'usage.json':JSON.stringify({generatedAt:now,reports:p.build(now),...(p.unreported?{accountsWithoutUsage:p.unreported}:{})}),
  }
}
export const labels = {
  en:{chatEstimate:'chat estimate',chatAllowed:'usage limits allow chat requests',chat:'chat',blockedLimits:'usage limits are exhausted',unreportedStatus:'status unknown',unreportedRouting:'routing was not reported',title:'Purchased credits',balance:'Credit balance',unknownBalance:'Balance not reported',
    held:'Credit possession in report',yes:'Present',no:'Absent',unlimited:'Reported as unlimited credits',
    funding:'Ordinary request funding in report',credits:'Purchased credits',included:'Included allowance',
    blocked:'Request not allowed',unknown:'Funding unconfirmed',oldAge:'Credit data older than 10 min',unknownAge:'Credit data age unknown',
    spendCap:'Spend cap reached',routeUnavailable:'routing unavailable in report',unavailableHelp:'The OMP report marks the route unavailable; this does not establish quota exhaustion.',partial:'some routes unavailable',remaining:'remaining',
    route:{ready:'available',limited:'near limit',exhausted:'limit exhausted',unavailable:'unavailable in report'},
    model:{ok:'available',limited:'near limit',exhausted:'limit exhausted',unavailable:'unavailable in report'}},
  ru:{chatEstimate:'оценка для чата',chatAllowed:'лимиты позволяют запросы чата',chat:'чат',blockedLimits:'лимиты исчерпаны',unreportedStatus:'статус неизвестен',unreportedRouting:'маршрутизация не сообщена',title:'Купленные кредиты',balance:'Баланс кредитов',unknownBalance:'Баланс не сообщён',
    held:'Наличие кредитов по отчёту',yes:'Есть',no:'Нет',unlimited:'По отчёту: неограниченные кредиты',
    funding:'Оплата обычного запроса по отчёту',credits:'Купленные кредиты',included:'Включённый лимит',
    blocked:'Запрос не разрешён',unknown:'Источник оплаты не подтверждён',oldAge:'Данные о кредитах старше 10 мин',unknownAge:'Возраст данных о кредитах неизвестен',
    spendCap:'Достигнут лимит расходов',routeUnavailable:'маршрутизация недоступна по отчёту',unavailableHelp:'Маршрут недоступен по данным отчёта OMP; это не подтверждает исчерпание лимита.',partial:'есть недоступные маршруты',remaining:'осталось',
    route:{ready:'доступен',limited:'близко к лимиту',exhausted:'лимит исчерпан',unavailable:'недоступен по отчёту'},
    model:{ok:'доступна',limited:'близко к лимиту',exhausted:'лимит исчерпан',unavailable:'недоступна по отчёту'}},
  zh:{title:'已购买的额度',balance:'额度余额',unknownBalance:'未报告余额',
    held:'报告中的额度持有情况',yes:'有',no:'无',unlimited:'报告显示额度不限',
    funding:'报告中的普通请求付费来源',credits:'已购买的额度',included:'套餐内额度',
    blocked:'请求不被允许',unknown:'付费来源未确认',oldAge:'额度数据超过 10 分钟',unknownAge:'额度数据时间未知',
    spendCap:'支出上限已达到',routeUnavailable:'报告显示路由不可用',unavailableHelp:'OMP 报告显示路由不可用，但这不代表额度已用尽。',partial:'部分路由不可用',remaining:'剩余',
    route:{ready:'可用',limited:'接近上限',exhausted:'上限已用尽',unavailable:'报告显示不可用'},
    model:{ok:'可用',limited:'接近上限',exhausted:'上限已用尽',unavailable:'报告显示不可用'}},
}
