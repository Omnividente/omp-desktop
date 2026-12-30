// Standalone proof witness, not a workflow admission or production receipt.
// Native host transports only: no product IPC invocations, DOM event
// dispatch, DOM value mutation, programmatic focus or storage access.
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, ps, requireThat, until, windows } from './host.mjs'
import { splitPlans as plans, payload, labels, roles, models, admittedGuiPush, windowsProcessAbsenceScript, linuxBinariesAbsent, linuxOwnApp, callIdentity, countCallCodes, requireUnchangedCleanupCalls, trustedKeyRepresentation, exerciseWithCleanup, requireCaseContinuation } from './fixtures.mjs'

const env = process.env
const here = dirname(fileURLToPath(import.meta.url))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const git = (root,...args) => execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:12000}).trim()
const binding = JSON.parse(await readFile(join(here,'binding.json'),'utf8'))
const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'))
requireThat(admittedGuiPush(env,event,binding,windows),'hosted-only')
const temp = await realpath(env.RUNNER_TEMP)
const product = await realpath(join(process.cwd(),'product'))
requireThat(git(product,'rev-parse','HEAD')===binding.source &&
  git(product,'rev-parse','HEAD^{tree}')===binding.tree &&
  git(product,'status','--porcelain','--untracked-files=no')==='', 'source-binding')
for(const [path,blob] of Object.entries(binding.productBlobs))
  requireThat(git(product,'rev-parse','HEAD:'+path)===blob,'product-blob')
requireThat(sha(await readFile(join(here,'host.mjs')))===binding.hostSha256,'host-binding')
const exePath=join(product,'src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')
const cliPath=join(temp,windows?'credit-fixture.exe':'credit-fixture')
const exe=await realpath(exePath),cli=await realpath(cliPath)
for(const [actual,expected] of [[exe,exePath],[cli,cliPath]]) {
  const info=await lstat(expected)
  requireThat(actual===expected&&info.isFile()&&!info.isSymbolicLink(),'binary-path')
}
const root = await mkdtemp(join(temp,'native-credit-'))
const evidence = join(temp,'stencil-native-evidence')
await mkdir(evidence,{mode:0o700})
const result = {schema:1,source:binding.source,tree:binding.tree,witness:env.GITHUB_SHA,
  run:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,platform:env.RUNNER_OS,
  binarySha256:sha(await readFile(exe)),fixtureBinarySha256:sha(await readFile(cli)),
  hostSha256:binding.hostSha256,fixtureSourceSha256:sha(await readFile(join(here,'fixture.rs'))),
  fixtureMatrixSha256:sha(await readFile(join(here,'fixtures.mjs'))),
  surface:'actual Desktop Tauri Stencil Settings and ModelPicker; synthetic offline CLI',
  status:'running',cases:[]}
const resultPath=join(evidence,'result.json')
// Exact owned identities survive process-list permission failures and PID reuse.
// Names/PIDs/start ticks stay local; only bounded proof verdicts are retained.
const ownedLinux=new Map(),fixtureDirs=new Set(),completedLedgers=new Map()
function retainIdentity(identity) {ownedLinux.set(identity.pid+':'+identity.start,identity)}
async function readCallNames(dir) {
  const names=await readdir(join(dir,'calls'))
  requireThat(names.length<=100,'call-receipts')
  const identities=names.map(name=>callIdentity(name,windows))
  if(!windows)for(const item of identities)retainIdentity(item)
  return names
}
async function binariesAbsent() {
  if(windows) {
    const answer=ps(windowsProcessAbsenceScript(exe,cli))
    requireThat(['absent','present'].includes(answer),'process-probe')
    return answer==='absent'
  }
  for(const dir of fixtureDirs)await readCallNames(dir)
  return linuxBinariesAbsent(exe,cli,[...ownedLinux.values()])
}
const requireAbsent=()=>until('process-absence',binariesAbsent,12000)
async function checkpoint() {
  const part=resultPath+'.'+randomUUID()
  await writeFile(part,JSON.stringify(result,null,2),{flag:'wx',mode:0o600})
  await rename(part,resultPath)
}
async function absent(path) {
  try {await lstat(path)} catch(e){if(e.code==='ENOENT') return;throw e}
  throw Error('nonempty-profile')
}
let winSettings, priorSettingsHash, host, current
async function prepareWindows() {
  if(!windows)return
  const folders=JSON.parse(ps(`
    if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }
    [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress`))
  requireThat(folders.Home===env.USERPROFILE&&folders.Local===env.LOCALAPPDATA&&folders.Roaming===env.APPDATA,'known-folders')
  const folder=join(folders.Roaming,'com.ompdesk.desktop')
  for(const p of [folder,join(folders.Local,'com.ompdesk.desktop'),join(folders.Home,'.omp'),join(folders.Home,'.codex')]) await absent(p)
  await mkdir(folder,{mode:0o700})
  winSettings=join(folder,'settings.json')
}
async function seed(plan) {
  const dir=await mkdtemp(join(root,plan.id+'-'))
  const file=name=>join(dir,name)
  for(const name of ['calls','workspace','sessions','agent','home','tmp','config','data','cache','codex'])
    await mkdir(file(name),{mode:0o700})
  const wire=payload(plan,Date.now())
  const hashes={}
  for(const [name,value] of Object.entries(wire)) {
    await writeFile(file(name),value,{flag:'wx',mode:0o600});hashes[name]=sha(value)
  }
  const keys=windows?['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)',
    'ProgramW6432','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERPROFILE',
    'APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH']:['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','USER','LOGNAME']
  const proxy='http://127.0.0.1:1'
  const appEnv={...Object.fromEntries(keys.filter(k=>env[k]).map(k=>[k,env[k]])),
    PATH:windows?env.SystemRoot+'\\System32;'+env.SystemRoot:'/usr/bin:/bin',
    HOME:file('home'),TEMP:file('tmp'),TMP:file('tmp'),TMPDIR:file('tmp'),
    OMP_EXECUTABLE:cli,NATIVE_CREDIT_FIXTURE:dir,PI_CODING_AGENT_DIR:file('agent'),CODEX_HOME:file('codex'),
    HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost',
    OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1'}
  let settings=winSettings
  if(!windows) {
    Object.assign(appEnv,{XDG_CONFIG_HOME:file('config'),XDG_DATA_HOME:file('data'),XDG_CACHE_HOME:file('cache'),
      XDG_RUNTIME_DIR:file('tmp'),GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',
      LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'})
    await mkdir(file('config/com.ompdesk.desktop'),{mode:0o700})
    settings=file('config/com.ompdesk.desktop/settings.json')
  }
  const data=JSON.stringify({ompExecutable:cli,sessionRoot:file('sessions'),lastWorkspace:file('workspace'),
    recentWorkspaces:[file('workspace')],language:plan.lang,desktopTheme:plan.theme,railMode:'expanded',
    completedAnswersExpandFill:false,providerEnv:{}})
  if(windows&&priorSettingsHash) {
    requireThat(sha(await readFile(settings))===priorSettingsHash,'settings-between-cases')
    await writeFile(settings,data,{flag:'w',mode:0o600})
  } else await writeFile(settings,data,{flag:'wx',mode:0o600})
  return {dir,settings,appEnv,hashes}
}
const q=s=>`document.querySelector(${JSON.stringify(s)})`
const wait=(code,expr)=>until(code,()=>host.evaluate(expr))
const modal='.workspace-settings[role="dialog"][aria-modal="true"]'
const opener='.topbar-settings'
const trigger='[data-role="default"] .model-picker-trigger'
const imageTrigger='[data-role="image"] .model-picker-trigger'
const observer='__ompStencilNativeWitness'
async function observe() {
  // Read-only event observation: no event dispatch, preventDefault, state/DOM
  // edits or storage. Bounded metadata only, no text entered into the app.
  requireThat(await host.evaluate(`(() => {
    if(Object.hasOwn(window,'${observer}')) return false;
    const events=[];
    Object.defineProperty(window,'${observer}',{value:events});
    for(const type of ['click','keydown']) document.addEventListener(type,e=>{
      if(events.length<512)events.push({type,trusted:e.isTrusted,key:type==='keydown'?e.key:null,code:type==='keydown'?e.code:null,shift:!!e.shiftKey,alt:!!e.altKey,ctrl:!!e.ctrlKey,meta:!!e.metaKey});
    },{capture:true,passive:true});
    return true;
  })()`),'observer')
}
const eventCount=()=>host.evaluate(`window.${observer}.length`)
async function click(selector,phase) {
  if(phase)current.stage=phase+'-ready'
  await wait('action-ready',`document.querySelectorAll(${JSON.stringify(selector)}).length===1 && ${q(selector)}.getClientRects().length>0 && !${q(selector)}.disabled`)
  if(phase)current.stage=phase+'-observe-before'
  const n=await eventCount()
  if(phase)current.stage=phase+'-click'
  await host.click(selector)
  if(phase)current.stage=phase+'-observe-after'
  await wait('trusted-click',`window.${observer}.slice(${n}).some(e=>e.type==='click'&&e.trusted)`)
}
async function key(chord,step) {
  current.stage=step+'-observe-before'
  const n=await eventCount()
  current.stage=step+'-dispatch'
  await host.key(chord)
  current.stage=step+'-observe-after'
  const representation=await wait('trusted-key',`window.${observer}.slice(${n}).map(e=>(${trustedKeyRepresentation.toString()})(e,${JSON.stringify(chord)},${windows})).find(Boolean)`)
  current.keyEvidence.push({step,representation})
}
async function calls(dir) {
  const paths=await readCallNames(dir)
  const codes=[]
  for(const path of paths)codes.push(await readFile(join(dir,'calls',path),'utf8'))
  return countCallCodes(codes)
}
async function capture(name,selector) {
  // Existing native smoke uses scrollIntoView only for framing, not as a
  // trusted keyboard/mouse observation. All tested actions above use host.
  await host.evaluate(`${q(selector)}.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})`)
  const origin=windows?'http://tauri.localhost/':'tauri://localhost/'
  await wait('owned-frame',`location.href.startsWith(${JSON.stringify(origin)})&&document.title==='OMP Desktop'&&${q(modal)}&&
    (()=>{const e=${q(selector)},r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight})()`)
  const bytes=await host.screenshot()
  requireThat(bytes.length>1024&&bytes.length<=8*1024*1024&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a','png')
  await writeFile(join(evidence,name+'.png'),bytes,{flag:'wx',mode:0o600})
  current.screenshots.push({file:name+'.png',sha256:sha(bytes),bytes:bytes.length})
  await checkpoint()
}
function accountSelector(check){return `[data-testid="provider-account-${check.id}"]`}
async function inspectAccount(plan,check,first) {
  const selector=accountSelector(check),summary=selector+' summary',title=labels[plan.lang]
  const phase='account-'+(current.prefix.accounts+1)
  await click(summary,phase+'-summary-open')
  current.stage=phase+'-wait-open'
  await wait('account-open',`${q(selector)}.open===true`)
  if(first) {
    current.stage=phase+'-summary-focus'
    await wait('summary-focus',`document.activeElement===${q(summary)}`)
    await key('Enter','summary-enter-close')
    current.stage='summary-enter-close-confirm'
    await wait('summary-key-close',`${q(selector)}.open===false`)
    await key('Enter','summary-enter-open')
    current.stage='summary-enter-open-confirm'
    await wait('summary-key-open',`${q(selector)}.open===true`)
  }
  current.stage=phase+'-read'
  const seen=await host.evaluate(`(() => {
    const card=${q(selector)},region=card.querySelector('.provider-account-credits');
    const row=region?Object.fromEntries([...region.querySelectorAll('dl>div')].map(e=>[e.querySelector('dt').textContent,e.querySelector('dd').textContent])):null;
    const route=[...card.querySelectorAll('.provider-account-route')].map(e=>({text:e.textContent,status:[...e.classList].find(c=>c.startsWith('is-'))?.slice(3)}));
    const limit=card.querySelector('.provider-account-limit'),meter=limit?.querySelector('[role=meter]');
    const scroll=document.querySelector('.settings-scroll'),bounds=region?.getBoundingClientRect();
    const fit=!region||(region.scrollWidth<=region.clientWidth+1&&bounds.right<=scroll.getBoundingClientRect().right+1&&bounds.left>=scroll.getBoundingClientRect().left-1&&
      [...region.querySelectorAll('dd')].every(e=>e.scrollWidth<=e.clientWidth+1));
    return {accountClass:card.classList.contains('is-${check.status}'),status:card.querySelector('summary .credential-status').textContent,
      health:card.querySelector('.provider-account-health .is-ineligible,.provider-account-health .is-eligible').textContent,
      windowAge:!!card.querySelector('summary .provider-account-usage-age'),route,
      credit:region?{label:region.getAttribute('aria-label'),row,text:region.textContent,interactive:region.querySelectorAll('button,a,input,select,textarea').length}:null,
      meter:meter?{now:Number(meter.getAttribute('aria-valuenow')),min:meter.getAttribute('aria-valuemin'),max:meter.getAttribute('aria-valuemax'),text:limit.querySelector('strong').textContent}:null,
      meters:[...card.querySelectorAll('.provider-account-limit')].map(e=>{
        const m=e.querySelector('[role=meter]');
        return {label:e.querySelector('div>span').textContent,now:Number(m?.getAttribute('aria-valuenow')),
          min:m?.getAttribute('aria-valuemin'),max:m?.getAttribute('aria-valuemax'),
          status:[...e.querySelector('.provider-account-meter').classList].find(c=>c.startsWith('is-'))?.slice(3),
          text:e.querySelector('strong').textContent};
      }),
      fit,horizontal:scroll.scrollWidth<=scroll.clientWidth+1};
  })()`)
  const expectedStatus=check.split?title.chatEstimate:check.unreported?title.unreportedStatus:title.route[check.status]
  requireThat(seen.accountClass&&seen.status===expectedStatus&&seen.fit&&seen.horizontal,'account-status-layout')
  if(check.stencil) {
    const routeLabel=check.split?'omp pass · '+title.chat:'Provider'
    const routeStatus=check.split?'ready':'exhausted'
    requireThat(seen.route.length===1&&seen.route[0].status===routeStatus&&
      seen.route[0].text.trim()===routeLabel+': '+title.route[routeStatus]&&
      seen.health===(check.split?title.chatAllowed:title.blockedLimits)&&seen.credit===null,'stencil-chat-scope')
    requireThat(seen.meters.length===3,'stencil-meter-count')
    const fmt=new Intl.NumberFormat(plan.lang==='ru'?'ru':'en',{maximumFractionDigits:2})
    for(const [i,m] of seen.meters.entries()) {
      const expected=check.meterValues[i],label=['omp pass · 5 Hour','omp pass · Weekly','omp pass media · 30 Day'][i]
      requireThat(m.label===label&&Math.abs(m.now-expected)<1e-8&&m.min==='0'&&m.max==='100'&&
        m.status===(expected===100?'exhausted':'ok')&&
        m.text===fmt.format(expected)+'% · '+fmt.format(100-expected)+'% '+title.remaining,'stencil-meter')
    }
    current.prefix.stencilAccounts++
  } else if(check.unreported) {
    requireThat(seen.health===title.unreportedRouting&&seen.route.length===0&&seen.meters.length===0&&seen.credit===null,'stencil-rejected-identity')
    current.prefix.unreportedAccounts++
  } else {
    const route=seen.route.find(x=>x.text.startsWith('OpenAI:'))
    requireThat(route?.status===check.ordinary&&route.text.trim()==='OpenAI: '+title.route[check.ordinary],'ordinary-route')
    const spark=seen.route.find(x=>x.text.startsWith('OpenAI Spark:'))
    requireThat(check.spark?spark?.status===check.spark&&spark.text.trim()==='OpenAI Spark: '+title.route[check.spark]:!spark,'spark-route')
    if(check.status==='unavailable') requireThat(seen.health===title.routeUnavailable,'neutral-routing')
    if(check.used!==undefined) {
      requireThat(seen.meter&&Math.abs(seen.meter.now-check.used)<1e-8&&seen.meter.min==='0'&&seen.meter.max==='100','raw-meter')
      // Verify the visible localized fraction and remaining count, not the
      // old 99.9% availability cutoff. Number formatting is native locale.
      const locale={ru:'ru',en:'en',zh:'zh-CN'}[plan.lang]
      const fmt=new Intl.NumberFormat(locale,{maximumFractionDigits:2})
      requireThat(seen.meter.text===fmt.format(check.used)+'% · '+fmt.format(100-check.used)+'% '+title.remaining,'raw-meter-text')
    }
    if(check.windowAge) requireThat(seen.windowAge===(check.windowAge==='old'),'window-age')
    if(!check.credits) requireThat(seen.credit===null,'foreign-or-legacy-credit')
    else {
      const c=seen.credit,expected=check.credits
      requireThat(c&&c.label===title.title&&c.interactive===0&&c.row[title.balance]===(expected.balance===null?title.unknownBalance:expected.balance)&&
        c.row[title.funding]===title[expected.funding],'credit-exact')
      if(expected.held!==undefined) requireThat(c.row[title.held]===(expected.held?title.yes:title.no),'credit-possession')
      requireThat(c.text.includes(title.unlimited)===!!expected.unlimited&&c.text.includes(title.oldAge)===(expected.age==='old')&&
        c.text.includes(title.unknownAge)===(expected.age==='unknown'),'credit-age-unlimited')
      if(expected.spendCap) requireThat(c.text.includes(title.spendCap),'credit-cap')
    }
    current.prefix.creditCanaries++
  }
  if(check.name===plan.capture) {
    current.stage=phase+'-capture'
    await capture(plan.id+'-account',selector)
  }
  await click(summary,phase+'-summary-close')
  current.stage=phase+'-wait-closed'
  await wait('account-closed',`${q(selector)}.open===false`)
}
async function picker(plan) {
  const title=labels[plan.lang]
  current.stage='picker-roles'
  await click('#settings-tab-models')
  await wait('model-roles',`${q(trigger)}&&${q('#settings-tab-models')}.getAttribute('aria-selected')==='true'`)
  for(const [role,keyName] of Object.entries(roles)) {
    const status=plan.modelStatus[keyName]
    await wait('role-status',`(() => {const e=document.querySelector('[data-role="${role}"] .role-status');return e?.classList.contains('is-${status}')&&e.textContent.trim()===${JSON.stringify(title.model[status])}})()`)
  }
  // The actual image role has its own catalog. A chat-only relief must
  // not promote its image model; we do not claim the app forbids selecting
  // an exhausted model, or that a real media request is supported.
  current.stage='image-picker-open'
  await click(imageTrigger)
  await wait('image-picker-focus',`${q(imageTrigger)}.getAttribute('aria-expanded')==='true'&&document.activeElement===${q('[data-role="image"] .model-picker-search input')}`)
  const imageOptions=await host.evaluate(`[...document.querySelectorAll('[data-role="image"] .model-picker-option')].map(e=>({
    selector:e.querySelector('small').textContent,status:e.querySelector('.model-picker-option-status').textContent.trim(),
    exhausted:e.querySelector('.model-picker-option-status').classList.contains('is-exhausted')}))`)
  requireThat(imageOptions.length===1&&imageOptions[0].selector==='stencil/fixture-image'&&
    imageOptions[0].exhausted&&imageOptions[0].status===title.model.exhausted,'image-not-promoted')
  await key('Escape','image-picker-escape')
  await wait('image-picker-focus-restore',`${q(imageTrigger)}.getAttribute('aria-expanded')==='false'&&document.activeElement===${q(imageTrigger)}&&!!${q(modal)}`)
  current.prefix.imagePickerVerified=true
  current.stage='picker-open'
  await click(trigger)
  await wait('picker-open-focus',`${q(trigger)}.getAttribute('aria-expanded')==='true'&&document.activeElement===${q('[data-role="default"] .model-picker-search input')}`)
  const options=await host.evaluate(`[...document.querySelectorAll('[data-role="default"] .model-picker-option')].map(e=>({selector:e.querySelector('small').textContent,status:[...e.querySelector('.model-picker-option-status').classList].find(c=>c.startsWith('is-')).slice(3),text:e.querySelector('.model-picker-option-status').textContent.trim()}))`)
  const chatCatalog=models.models.filter(m=>m.kind!=='image')
  requireThat(options.length===chatCatalog.length,'catalog-count')
  let unavailableSeen=false
  for(const option of options) {
    const item=chatCatalog.find(x=>x.selector===option.selector),keyName=item?.name.slice('Fixture '.length),expected=plan.modelStatus[keyName]
    requireThat(expected&&option.status===expected&&option.text===title.model[expected],'picker-status')
    const eligible=['ok','limited'].includes(expected)
    requireThat(!eligible||!unavailableSeen,'picker-availability-order')
    if(!eligible) unavailableSeen=true
  }
  requireThat(new Set(options.map(o=>o.selector)).size===chatCatalog.length,'catalog-unique')
  current.prefix.models=models.models.length
  await key('ArrowDown','picker-arrow-down')
  await wait('picker-key-focus',`document.activeElement.matches('[data-role="default"] [role=option]')&&
    document.activeElement.querySelector('small')?.textContent==='stencil/fixture-chat'&&
    ${q('[data-role="default"] [role=listbox]')}.getAttribute('aria-activedescendant')===document.activeElement.id`)
  current.prefix.pickerArrowFocus=true
  current.stage='picker-capture'
  await capture(plan.id+'-picker','[data-role="default"] .model-picker-panel')
  await key(plan.selectChat?'Enter':'Escape',plan.selectChat?'picker-enter':'picker-escape')
  current.stage='picker-focus-restore'
  await wait('picker-focus-restore',`${q(trigger)}.getAttribute('aria-expanded')==='false'&&document.activeElement===${q(trigger)}&&!!${q(modal)}`)
  if(plan.selectChat) {
    await wait('chat-selected',`${q(trigger+' .model-picker-copy small')}.textContent==='stencil/fixture-chat'&&
      ${q(trigger+' .model-picker-status')}.classList.contains('is-ok')`)
    current.prefix.chatSelected=true
  }
  await key('Tab','modal-tab')
  current.stage='modal-tab-focus'
  await wait('modal-tab-focus',`${q(modal)}.contains(document.activeElement)`)
  await key('Shift+Tab','modal-shift-tab')
  current.stage='modal-shift-tab-focus'
  await wait('modal-shift-tab-focus',`document.activeElement===${q(trigger)}`)
  current.stage='draft-unchanged'
  await wait('draft-unchanged',`${q('.settings-actions .primary')}.disabled===true`)
  await key('Escape','modal-escape')
  current.stage='modal-focus-restore'
  await wait('modal-focus-restore',`!${q(modal)}&&document.activeElement===${q(opener)}`)
}
async function runCase(plan) {
  const seedData=await seed(plan)
  fixtureDirs.add(seedData.dir)
  current={id:plan.id,version:plan.version,language:plan.lang,theme:plan.theme,status:'running',fixtureHashes:seedData.hashes,screenshots:[],
    prefix:{accounts:0,models:0,stencilAccounts:0,unreportedAccounts:0,creditCanaries:0,pickerArrowFocus:false,imagePickerVerified:false,chatSelected:false},keyEvidence:[],stage:'before-processes'}
  result.cases.push(current);await checkpoint()
  let before,after,settingsBefore,hostStopped=false,attachCleanupFailed=false,passed
  try {
    passed=await exerciseWithCleanup(async()=>{
      await requireAbsent();current.beforeProcessesAbsent=true
      current.stage='launch'
      host=await launch(seedData.dir,seedData.appEnv,exe)
      if(!windows){retainIdentity(await linuxOwnApp(host.pid,exe));current.ownedAppIdentityVerified=true}
      current.engine=host.engine;current.engineVersion=host.version
      current.stage='native-ready'
      await wait('native-ready',`document.title==='OMP Desktop'&&${q(opener)}&&${q('.runtime-pill.is-ready')}&&!${q('.terminal-tab')}`)
      await host.resize(...plan.size)
      current.viewport=await wait('compact-size',`Math.abs(innerWidth-${plan.size[0]})<=50&&Math.abs(innerHeight-${plan.size[1]})<=90&&({width:innerWidth,height:innerHeight})`)
      await observe()
      current.stage='settings-open'
      await click(opener)
      await wait('settings-open',`${q(modal)}?.lang===${JSON.stringify(plan.lang)}&&${q(modal)}.getClientRects().length>0`)
      if(plan.theme!=='system') await wait('theme',`document.documentElement.dataset.desktopTheme===${JSON.stringify(plan.theme)}`)
      await click('#settings-tab-providers')
      await wait('all-accounts',`document.querySelectorAll('details.provider-account').length===${plan.checks.length}&&${JSON.stringify(plan.checks.map(accountSelector))}.every(s=>document.querySelector(s))`)
      before=await calls(seedData.dir);settingsBefore=sha(await readFile(seedData.settings))
      requireThat(before.usage>=1&&before['config-json']>=1&&!await host.evaluate(`!!${q('.settings-save-error')}`),'normal-cli-path')
      for(const [i,check] of plan.checks.entries()) {
        current.stage='account-'+(i+1)
        await inspectAccount(plan,check,i===0)
        current.prefix.accounts++
      }
      await checkpoint()
      await picker(plan)
      current.stage='post-browse'
      requireThat(!await host.evaluate(`!!${q('.terminal-tab')}`),'no-pty')
      const events=await host.evaluate(`window.${observer}`)
      requireThat(events.length<512&&events.every(e=>e.trusted===true)&&events.some(e=>e.type==='click')&&events.some(e=>trustedKeyRepresentation(e,'Shift+Tab',windows)),'trusted-evidence')
      after=await calls(seedData.dir)
      requireThat(after.usage===before.usage&&sha(await readFile(seedData.settings))===settingsBefore,'read-only-no-extra-usage')
      for(const [name,hash] of Object.entries(seedData.hashes)) requireThat(sha(await readFile(join(seedData.dir,name)))===hash,'fixture-unchanged')
      current.checks={accounts:plan.checks.length,models:models.models.length,usageCalls:after.usage,usageCallsDuringBrowse:0,
        trustedClicks:events.filter(e=>e.type==='click').length,trustedKeyDowns:events.filter(e=>e.type==='keydown').length,
        settingsUnchanged:true,fixtureUnchanged:true,rawMeters:true,keyboardFocus:true}
    },error=>{
      recordCaseFailure(error)
      attachCleanupFailed=error.cleanupFailed===true
    },async()=>{
      current.stage='cleanup'
      // Even if a key failed, take the closed ledger before stopping. Keep
      // stopping on a bad ledger; a failed ledger never authorizes continuation.
      let ledgerError
      if(!after)try{after=await calls(seedData.dir)}catch(error){ledgerError=error}
      if(host){await host.stop();host=undefined;hostStopped=true;current.trustedHostStopped=true}
      await requireAbsent();current.processesAbsent=true
      const final=await calls(seedData.dir)
      if(ledgerError)throw ledgerError
      requireUnchangedCleanupCalls(after,final)
      const settingsAfter=sha(await readFile(seedData.settings))
      for(const [name,hash] of Object.entries(seedData.hashes)) requireThat(sha(await readFile(join(seedData.dir,name)))===hash,'fixture-unchanged')
      if(attachCleanupFailed)throw Error('host-attach-cleanup')
      requireCaseContinuation({beforeProcessesAbsent:current.beforeProcessesAbsent,hostStopped,
        ownedAppIdentityVerified:current.ownedAppIdentityVerified,before,settingsBefore},windows,final,settingsAfter)
      completedLedgers.set(seedData.dir,after)
      current.ledgerAfterCleanup=true
      if(current.checks)current.checks.ledgerAfterCleanup=true
      if(!windows){current.fixtureProcessIdentities=Object.values(final).reduce((n,count)=>n+count,0);current.ownedProcessIdentitiesAbsent=true}
      if(windows)priorSettingsHash=settingsAfter
    })
  } catch(error) {
    current.status='failed';current.cleanupFailure=boundedFailure(error)
    if(error.driver)current.cleanupDriver=error.driver
    recordCaseFailure(error);cleanupFailed(error)
    throw error // Never run another case with unverified containment/ledger.
  }
  current.status=passed?'passed':'failed';current.stage=passed?'complete':'failed';current=undefined
  await checkpoint()
}
const boundedFailure=error=>/^[a-z][a-z0-9-]{0,80}$/.test(error?.message)?error.message:'native-operation'
function recordCaseFailure(error) {
  if(!current.failure) {
    current.failure=boundedFailure(error);current.failureStage=current.stage
    if(error.cdp)current.cdp=error.cdp
    if(error.driver)current.driver=error.driver
    if(error.cleanupFailed===true)current.hostCleanupFailed=true
  }
  current.status='failed';result.failure??=current.failure;result.status='failed';process.exitCode=1
}
function cleanupFailed(error) {
  result.status='failed';result.cleanupFailure??=boundedFailure(error);process.exitCode=1
  if(error.driver)result.cleanupDriver??=error.driver
  if(!result.failure)result.failure=result.cleanupFailure
}
try {
  await checkpoint()
  await prepareWindows()
  for(const plan of plans) await runCase(plan)
  requireThat(result.cases.length===plans.length,'case-contract')
  if(result.cases.every(c=>c.status==='passed'&&c.screenshots.length===2))result.status='passed'
  else {result.status='failed';result.failure??='case-contract';process.exitCode=1}
} catch(error) {
  if(current)recordCaseFailure(error)
  result.status='failed'
  // Only bounded code-like messages, not shell arguments, DOM or paths.
  result.failure??=boundedFailure(error)
  if(!current&&error.driver)result.driver??=error.driver
  process.exitCode=1
} finally {
  if(host)try{await host.stop()}catch(error){cleanupFailed(error.driver?error:Error('cleanup'))}
  try{await requireAbsent();result.processesAbsent=true}catch(error){cleanupFailed(error)}
  if(result.processesAbsent)try {
    for(const dir of fixtureDirs) {
      const final=await calls(dir),after=completedLedgers.get(dir)
      if(after)requireUnchangedCleanupCalls(after,final)
    }
  } catch(error){cleanupFailed(error)}
  result.failedCases=result.cases.filter(c=>c.status!=='passed').map(c=>c.id)
  result.missingCases=plans.filter(p=>!result.cases.some(c=>c.id===p.id)).map(p=>p.id)
  await checkpoint()
}
console.log(result.status==='passed'?'Stencil native witness passed.':'Stencil native witness failed; see bounded result.')
