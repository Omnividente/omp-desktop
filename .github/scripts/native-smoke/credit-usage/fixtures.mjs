// Synthetic normalized wire reports based on official upstream .15/.16
// openai-codex.ts / tests. The reported version is a compatibility fixture,
// not a stock OMP executable or evidence of live provider behavior.
import * as procFs from 'node:fs/promises'
const provider = 'openai-codex', otherProvider = 'sub2api'
// Admission is a second, local check of the reviewed one-shot workflow's
// GitHub push event, never a substitute for its job guard.
export function admittedPush(env,event,binding,windows) {
  const ref='refs/heads/dot/proof-codex-credit-native-once-r5'
  return env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'&&env.RUNNER_ARCH==='X64'&&
    env.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_REF===ref&&
    env.GITHUB_RUN_ATTEMPT==='1'&&/^[0-9a-f]{40}$/.test(env.GITHUB_SHA??'')&&
    event?.ref===ref&&event.before===binding.source&&event.after===env.GITHUB_SHA&&
    event.created===false&&event.deleted===false&&event.forced===false&&
    (windows?env.RUNNER_OS==='Windows':env.RUNNER_OS==='Linux')
}
// Only the live GUI exercise needs Xvfb's actual display; the independent
// receipt validator runs after Xvfb has exited. All other admission is shared.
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
export const keySteps=['summary-enter-close','summary-enter-open','picker-arrow-down','picker-escape','modal-tab','modal-shift-tab','modal-escape']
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
const ids = {
  ordinary: 'gpt-fixture-ordinary', spark: 'gpt-fixture-spark',
  unknown: 'opaque-fixture', other: 'gpt-fixture-other',
}
export const models = {
  models: Object.entries(ids).map(([key,id]) => {
    const p = key === 'other' ? otherProvider : provider
    return { provider:p, id, selector:p+'/'+id, name:'Fixture '+key, kind:'chat', thinking:[] }
  }),
}
export const roles = { default:'ordinary', smol:'spark', slow:'unknown', plan:'other' }
const modelRoles = Object.fromEntries(Object.entries(roles).map(([role,key]) =>
  [role, models.models.find(x=>x.id===ids[key]).selector]))
const entry = (type,value) => ({ type, value, description:'Synthetic fixture' })
function config(active) {
  return {
    'modelRoles':entry('record',modelRoles),
    'retry.usageAwareFallback':entry('boolean',active),
    'retry.usageReservePolicy':entry('enum',active?'fail-closed':'confirm'),
    'retry.usageReservePct':entry('number',active?0:10),
    'retry.modelFallback':entry('boolean',true),
    'advisor.enabled':entry('boolean',false),
    'disabledProviders':entry('array',[]),
  }
}
function plan(used=1,status='warning') {
  return {id:'openai-codex:primary',label:'Fixture plan',scope:{provider,shared:true,windowId:'5h'},
    window:{id:'5h',label:'5 hours'},amount:{unit:'percent',usedFraction:used},status}
}
function spark(used=1,status='exhausted') {
  return {id:'openai-codex:spark:primary',label:'Spark',scope:{provider,shared:true,windowId:'5h',tier:'spark',modelId:'fixture/spark'},
    window:{id:'5h',label:'5 hours'},amount:{unit:'percent',usedFraction:used},status}
}
function cap(accountId,used=1,status='exhausted') {
  return {id:'openai-codex:spend-cap',label:'Spend cap',scope:{provider,accountId,shared:true,tier:'credits',windowId:'spend-cap'},
    window:{id:'spend-cap',label:'Spend cap'},amount:{unit:'credits',usedFraction:used},status}
}
const funded = balance => ({unit:'credits',balance,funding:'credits',hasCredits:true,unlimited:false,
  overageLimitReached:false,spendCapReached:false,includedUsageAllowed:false})
const blocked = balance => ({unit:'credits',balance,funding:'blocked',hasCredits:false,includedUsageAllowed:false})
function report(name,now,{allowed=true,reached=false,limits=[plan(),spark()],credits=funded('62170.7214510000'),age=10000,extra={}}={}) {
  const accountId='native-credit-'+name
  return { provider, fetchedAt:now-age, metadata:{accountId,email:name+'@example.invalid',allowed,limitReached:reached,
    meterStates:{chat:{allowed,limitReached:reached},
      spark:{allowed:limits.some(l=>l.id.includes('spark')&&l.status==='ok'),limitReached:!limits.some(l=>l.id.includes('spark')&&l.status==='ok')}},
    ...extra}, limits, ...(credits===null?{}:{credits}) }
}
function other(now) {
  return {provider:otherProvider,fetchedAt:now-10000,metadata:{accountId:'native-credit-other',email:'other@example.invalid'},
    limits:[{id:'sub2api:ordinary',label:'OpenAI',scope:{provider:otherProvider,shared:true},
      amount:{unit:'percent',usedFraction:1},status:'exhausted'}],credits:funded('98765.4321')}
}
// Match the product's exact public account test-id without exposing any raw identity.
export function accountId(name,p=provider) {
  let hash=0xcbf29ce484222325n
  for(const byte of Buffer.from(p+'\0accountId:native-credit-'+name,'utf8'))
    hash=BigInt.asUintN(64,(hash^BigInt(byte))*0x100000001b3n)
  return 'usage-'+hash.toString(16).padStart(16,'0')
}
const expect = (name,status,ordinary,credits,extra={}) => ({
  name,id:accountId(name),status,ordinary,credits,...extra,
})
const credit = (balance,funding,extra={}) => ({balance,funding,...extra})
const otherExpect = {name:'other',id:accountId('other',otherProvider),status:'exhausted',
  ordinary:'exhausted',credits:null,spark:null}
export const plans = [
  {id:'funded16',version:'19.8.16',lang:'en',theme:'dark',active:false,size:[1040,710],capture:'stale',
    modelStatus:{ordinary:'limited',spark:'exhausted',unknown:'exhausted',other:'exhausted'},
    build(now) {
      return [
        report('funded',now), report('zero',now,{allowed:false,reached:true,limits:[plan(1,'exhausted'),spark()],credits:blocked('0')}),
        report('unlimited',now,{credits:{...funded('0.00123000'),hasCredits:false,unlimited:true}}),
        report('stale',now,{age:700001,credits:funded('9'.repeat(128))}),
        report('merged',now,{extra:{credentialId:41,credentialIds:[41,42]}}), other(now),
      ]
    },
    checks:[
      expect('funded','limited','limited',credit('62170.7214510000','credits',{held:true}),{spark:'exhausted',used:100}),
      expect('zero','exhausted','exhausted',credit('0','blocked',{held:false}),{spark:'exhausted',used:100}),
      expect('unlimited','limited','limited',credit('0.00123000','credits',{held:false,unlimited:true}),{spark:'exhausted',used:100}),
      expect('stale','exhausted','exhausted',credit('9'.repeat(128),'credits',{age:'old'}),{spark:'exhausted',used:100,windowAge:'old'}),
      expect('merged','exhausted','exhausted',credit('62170.7214510000','unknown',{age:'unknown'}),{spark:'exhausted',used:100,windowAge:'recent'}),
      otherExpect,
    ],
  },
  {id:'denied16',version:'19.8.16',lang:'ru',theme:'light',active:false,size:[1040,710],capture:'refused-only',
    modelStatus:{ordinary:'unavailable',spark:'ok',unknown:'limited',other:'exhausted'},
    build(now) {
      return [
        report('refused',now,{allowed:false,reached:false,limits:[plan(.9995,'warning'),spark(.17,'ok')],
          credits:{...funded('12'),funding:'blocked'}}),
        report('refused-only',now,{allowed:false,reached:false,limits:[plan(.9990000000000001,'warning'),spark()],
          credits:{...funded('12'),funding:'blocked'}}),
        report('seat-cap',now,{allowed:false,reached:true,limits:[cap('native-credit-seat-cap',.9)],
          credits:{unit:'credits',balance:null,funding:'blocked',hasCredits:true,spendCapReached:true}}),
        report('conflict-cap',now,{limits:[plan(),spark(),cap('native-credit-conflict-cap')],
          credits:funded('12')}),
        other(now),
      ]
    },
    checks:[
      expect('refused','limited','unavailable',credit('12','blocked',{held:true}),{spark:'ready',used:99.95,partial:true}),
      expect('refused-only','unavailable','unavailable',credit('12','blocked',{held:true}),{spark:'exhausted',used:99.9}),
      expect('seat-cap','exhausted','exhausted',credit(null,'blocked',{held:true,spendCap:true}),{spark:null,used:90}),
      expect('conflict-cap','exhausted','exhausted',credit('12','unknown'),{spark:'exhausted',used:100,capExhausted:true}),
      otherExpect,
    ],
  },
  {id:'reserve16',version:'19.8.16',lang:'zh',theme:'dark',active:true,size:[1040,710],capture:'reserve',
    modelStatus:{ordinary:'exhausted',spark:'exhausted',unknown:'exhausted',other:'exhausted'},
    build(now) {return [report('reserve',now),other(now)]},
    checks:[expect('reserve','exhausted','exhausted',credit('62170.7214510000','credits'),{spark:'exhausted',used:100}),otherExpect],
  },
  {id:'legacy15',version:'19.8.15',lang:'en',theme:'system',active:false,size:[1040,710],capture:'legacy',
    modelStatus:{ordinary:'limited',spark:'exhausted',unknown:'exhausted',other:'exhausted'},
    build(now) {return [report('legacy',now,{credits:null}),other(now)]},
    checks:[expect('legacy','limited','limited',null,{spark:'exhausted',used:100}),otherExpect],
  },
]
export function payload(p,now) {
  if(!Number.isSafeInteger(now)||now<1000000||!plans.includes(p)) throw Error('fixture-input')
  return {
    'version.txt':p.version+'\n',
    'config.json':JSON.stringify(config(p.active)),
    'config.txt':[
      'retry.usageReservePolicy = '+(p.active?'fail-closed':'confirm')+' (confirm|auto|fail-closed)',
      'retry.usageAwareFallback = '+p.active+' (boolean)',
      'retry.usageReservePct = '+(p.active?0:10)+' (number)',
    ].join('\n')+'\n',
    'models.json':JSON.stringify(models),
    'usage.json':JSON.stringify({generatedAt:now,reports:p.build(now)}),
  }
}
export const labels = {
  en:{title:'Purchased credits',balance:'Credit balance',unknownBalance:'Balance not reported',
    held:'Credit possession in report',yes:'Present',no:'Absent',unlimited:'Reported as unlimited credits',
    funding:'Ordinary request funding in report',credits:'Purchased credits',included:'Included allowance',
    blocked:'Request not allowed',unknown:'Funding unconfirmed',oldAge:'Credit data older than 10 min',unknownAge:'Credit data age unknown',
    spendCap:'Spend cap reached',routeUnavailable:'routing unavailable in report',unavailableHelp:'The OMP report marks the route unavailable; this does not establish quota exhaustion.',partial:'some routes unavailable',remaining:'remaining',
    route:{ready:'available',limited:'near limit',exhausted:'limit exhausted',unavailable:'unavailable in report'},
    model:{ok:'available',limited:'near limit',exhausted:'limit exhausted',unavailable:'unavailable in report'}},
  ru:{title:'Купленные кредиты',balance:'Баланс кредитов',unknownBalance:'Баланс не сообщён',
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
