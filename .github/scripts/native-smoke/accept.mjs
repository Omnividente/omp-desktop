import { beginScenario, completeScenarios, failureCode, identity, save } from './report.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, ps, requireThat, until, windows } from './proof-host.mjs'
import { clipboardMatches, codeBlock, matchesCode } from './clipboard.mjs'
import { geometry } from './visual/regions.mjs'

const env = { ...process.env }
const local = false
requireThat(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' && env.GITHUB_REPOSITORY === 'Omnividente/omp-desktop' && env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/dot/proof-01111-native' && env.SCENARIO === 'focused' && /^[a-f0-9]{40}$/.test(env.SOURCE_SHA), 'hosted-only')
const temp = await realpath(env.RUNNER_TEMP)
const root = await mkdtemp(join(temp, 'native-'))
const file = name => join(root, name)
const evidence = name => join(temp, 'native-evidence', name)
const diagnostics = join(temp, 'native-diagnostics', 'steps.json')
const targetDir = local ? env.CARGO_TARGET_DIR : 'product/src-tauri/target'
const exe = await realpath(join(targetDir, 'debug', windows ? 'omp-desktop.exe' : 'omp-desktop'))
const receiver = await realpath(join(temp, windows ? 'omp.exe' : 'omp'))
const result = {
  ...identity(env, local), status: 'running', scenarios: {}, screenshots: [],
  terminalProgram: 'official standalone OMP 19.8.9 offline', updater: 'out-of-scope',
}
const started = Date.now()
const steps = []
let current, host, settings, appEnv, sessionName

function record(step) {
  steps.push({ step, elapsedMs: Date.now() - started })
  save(diagnostics, steps)
  save(evidence('result.json'), result)
}

async function missing(path) {
  try { await lstat(path) } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw new Error('nonempty-profile')
}

async function seed() {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(exe)) hash.update(chunk)
  result.binarySha256 = hash.digest('hex')
  for (const dir of ['workspace', 'daemon', 'home', 'tmp', 'config']) {
    await mkdir(file(dir), { mode: 0o700 })
  }
  const keys = windows ? ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'ProgramFiles', 'ProgramFiles(x86)',
    'ProgramW6432', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'USERPROFILE',
    'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH'] : ['DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'USER', 'LOGNAME']
  const proxy = 'http://127.0.0.1:1'
  appEnv = {
    ...Object.fromEntries(keys.filter(k => env[k]).map(k => [k, env[k]])),
    PATH: windows ? `${env.SystemRoot}\\System32;${env.SystemRoot}` : '/usr/bin:/bin',
    HOME: file('home'), TEMP: file('tmp'), TMP: file('tmp'), TMPDIR: file('tmp'),
    OMP_EXECUTABLE: receiver, NATIVE_FIXTURE: root, PI_CODING_AGENT_DIR: file('home/.omp/agent'), CODEX_HOME: file('codex'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost',
    OMP_OFFLINE: '1', OMP_SKIP_SETUP:'1', OMP_DAEMON_DIR:file('daemon'), OMP_DAEMON_IDLE_GRACE_MS:'1000', PI_NO_TITLE:'1', OTEL_SDK_DISABLED:'true', AWS_EC2_METADATA_DISABLED:'true', GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0', NO_UPDATE_NOTIFIER: '1',
  }
  let config = file('config')
  if (windows) {
    // Tauri uses Known Folders, not necessarily APPDATA overrides. Fail closed on
    // anything except a fresh disposable runner. Never read or replace a profile.
    const folders = JSON.parse(ps(`
      if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }
      [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress`))
    requireThat(folders.Home === env.USERPROFILE && folders.Local === env.LOCALAPPDATA && folders.Roaming === env.APPDATA, 'known-folders')
    for (const p of [join(folders.Local, 'com.ompdesk.desktop'), join(folders.Home, '.omp'), join(folders.Home, '.codex')]) await missing(p)
    config = folders.Roaming
  } else {
    Object.assign(appEnv, { XDG_CONFIG_HOME: config, XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'),
      XDG_RUNTIME_DIR: file('tmp'), GDK_BACKEND: 'x11', GDK_SCALE: '1', GDK_DPI_SCALE: '1', LANG: 'C.UTF-8',
      LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1' })
  }
  const configDir = join(config,'com.ompdesk.desktop'), workspace=file('workspace'), agent=file('home/.omp/agent'), sessions=join(agent,'sessions'), cli=receiver, name='override'
  await mkdir(configDir,{mode:0o700}); await mkdir(sessions,{recursive:true,mode:0o700});await mkdir(join(agent,'terminal-sessions'),{mode:0o700})
  const put=(p,body)=>writeFile(p,body,{flag:'wx',mode:0o600}), line=x=>JSON.stringify(x)+'\n'
  const A='fixture-a/model-a', B='fixture-b/model-b'
  const yaml=['providers:']
  for(const key of [A,B]){
    const [provider,id]=key.split('/')
    yaml.push(`  ${provider}:`,'    type: vllm','    api: openai-completions','    baseUrl: http://127.0.0.1:1/v1','    apiKey: synthetic-only-not-a-credential','    models:',`      - id: ${id}`,`        name: ${id}`,'        reasoning: true','        input: [text]','        contextWindow: 1000000','        maxTokens: 4096','        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}','        thinking:', '          mode: effort','          efforts: [low, medium, high, max]',`          defaultLevel: ${key===A?'max':'medium'}`)
    if(name==='context' && key===B)yaml.push('    modelOverrides:',"      'model-*': {contextWindow: 500000}")
  }
  const models=join(agent,'models.yml'),agentConfig=join(agent,'config.yml'); settings=join(configDir,'settings.json')
  await put(models,yaml.join('\n')+'\n')
  await put(agentConfig,line({enabledModels:[A,B],modelRoles:{default:A},defaultThinkingLevel:'max',models:{offline:true},startup:{checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:'off'},compaction:{enabled:false},autoResume:false,statusLine:{compactThinkingLevel:false}}))
  const presets=['Fixed','Explicit','Inherited'].map((name,i)=>({name,model:{selector:B,thinkingLevel:['high','auto',null][i]}}))
  await put(settings,line({ompExecutable:cli,sessionRoot:sessions,lastWorkspace:workspace,recentWorkspaces:[workspace],language:'en',railMode:'expanded',desktopTheme:'dark',workspaceLaunchPresets:{[windows?workspace.replaceAll('\\','/').toLowerCase():workspace]:presets},providerEnv:{}}))
  const files=[],entries=[]
  const branched=['continuation','fork'].includes(name)
  if(branched||name==='override'||name==='resume')for(let i=0;i<=(branched?1:0);i++){
    const id='019b2467-5e00-7000-8000-00000000054'+(4+i), timestamp=`2026-12-15T19:0${i}:00.000Z`,title='Cobalt report'
    const header={type:'session',version:3,id,timestamp,cwd:workspace,title,titleSource:'user'}
    if(i){header.parentSession=files[0].id;if(name==='continuation')header.continuationOf=header.parentSession;else header.forkTrigger='fork'}
    const add=(type,data)=>entries.push({type,id:(entries.length+1).toString(16).padStart(8,'0'),parentId:entries.at(-1)?.id??null,timestamp,...data})
    const selector=i?B:A,level=i?'high':'max', [provider,model]=selector.split('/')
    add('model_change',{model:selector,role:'default'})
    add('thinking_level_change',{thinkingLevel:level,configured:level})
    const msg=(role,text)=>({role,timestamp:Date.parse(timestamp),content:[{type:'text',text}]})
    add('message',{message:msg('user',i?'sibling-marker':'shared-marker')})
    add('message',{message:{...msg('assistant',i?'sibling-reply':'shared-reply'),provider,model,api:'openai-completions',stopReason:'stop',usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}})
    const slot={type:'title',v:1,title,source:'user',updatedAt:timestamp,pad:''}
    slot.pad=' '.repeat(256-Buffer.byteLength(line(slot)))
    const body=line(slot)+line(header)+entries.map(line).join(''),filePath=join(sessions,`${timestamp.replace(/[:.]/g,'-')}_${id}.jsonl`)
    await put(filePath,body); files.push({id,filePath,body})
  }
  return {models,agentConfig,files,B}
}
const query = selector => `document.querySelector(${JSON.stringify(selector)})`
const count = selector => `document.querySelectorAll(${JSON.stringify(selector)}).length`
const wait = (code, expression) => until(code, () => host.evaluate(expression))
const visible = selector => `${query(selector)}?.getClientRects().length > 0`
const search = '.project-sessions .search-box input'
const target = '.session-select[aria-label="Cobalt report"]'
const other = '.session-select[aria-label="Amber notes"]'
const active = '.terminal-pane.is-active'
const focused = `document.hasFocus() && document.activeElement === ${query(active + ' .xterm-helper-textarea')}`

async function open() {
  host = await launch(root, appEnv, exe)
  result.engine = host.engine
  result.version = host.version
  await wait('synthetic-surface', `document.title === 'OMP Desktop' && ${visible(target)} && ${visible('.runtime-pill.is-ready')}`)
}

async function click(selector) {
  await wait('action-ready', `${count(selector)} === 1 && ${visible(selector)} && !${query(selector)}.disabled`)
  await host.click(selector)
}

async function capture(name, reference) {
  // Only successful fixture states. Never dump a desktop, error page, console or DOM.
  const origin = windows ? 'http://tauri.localhost/' : 'tauri://localhost/'
  await wait('owned-frame', `location.href.startsWith('${origin}') && (document.title === 'OMP Desktop' || document.title.endsWith(' — OMP Desktop')) && ${visible('.app-shell')}`)
  let bytes
  if (env.SCENARIO === 'all') {
    result.visual ??= {}
    const expression = geometry(name)
    // WebKit can reflow after resize, between a successful DOM probe and the X11 capture.
    result.visual[name] = await until('geometry', async () => {
      const before = await host.evaluate(expression)
      if (!before || (reference && (before.width !== reference.width || before.height !== reference.height))) return false
      bytes = await host.screenshot()
      const after = await host.evaluate(expression)
      return after && after.width === before.width && after.height === before.height &&
        JSON.stringify(after.boxes) === JSON.stringify(before.boxes) && after
    })
  } else bytes = await host.screenshot()
  requireThat(bytes.length > 1024 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'png')
  save(evidence(name + '.png'), bytes)
  result.screenshots.push(name + '.png')
}


let phase='profile'
const mark=s=>{phase=s;record(s)}
const chooseByKeyboard=async(selector,value)=>{
 await wait('select-focus','document.activeElement==='+query(selector))
 const steps=await host.evaluate('(()=>{const s='+query(selector)+';const i=Array.from(s.options).findIndex(o=>o.value==='+JSON.stringify(value)+' && !o.disabled);return i>0 && s.selectedIndex===0?Array.from(s.options).slice(1,i+1).filter(o=>!o.disabled).length:0})()')
 requireThat(steps>0 && steps<12,'unexpected-options')
 for(let i=0;i<steps;i++)await host.key('ArrowDown')
 await host.key('Enter');await wait('selected',query(selector)+'.value==='+JSON.stringify(value))
}
try {
 const {models,agentConfig,files,B}=await seed()
 const configBefore=await readFile(agentConfig,'utf8'), modelsBefore=await readFile(models,'utf8')
 mark('launch');await open();await host.resize(1400,880)
 mark('history');await click('.session-item .session-transcript');await click('details.transcript-resume-model summary')
 const scope='.transcript-resume-model-content ', model=scope+'label:first-of-type select', effort=scope+'.transcript-resume-effort select'
 mark('choose-model');await host.key('Tab');await chooseByKeyboard(model,B)
 mark('choose-effort');await wait('available',visible(effort));await host.key('Tab');await chooseByKeyboard(effort,'high');await capture('request')
 mark('resume');await click(scope+'button');await wait('one-pty',count('.terminal-tab')+'===1 && '+visible('.terminal-tab.is-active:not(.is-exited)')+' && '+visible(active+' .xterm-screen'))
 const panel='(()=>{const m=document.querySelector(".terminal-meta .session-model-select"), t=document.querySelector(".terminal-meta .session-thinking-select"),pin=document.querySelector(".terminal-meta .primary-provider-pin");return m&&t&&pin?{model:m.value,effort:t.value,modelLabel:m.selectedOptions[0]?.textContent,effortLabel:t.selectedOptions[0]?.textContent,effortDisabled:t.disabled,pinDisabled:pin.disabled}:null})()'
 const verify=p=>{if(!p)return;requireThat((!p.model||p.model===B)&&(!p.effort||p.effort==='high')&&!p.modelLabel?.includes('model-a')&&!p.effortLabel?.includes('Max'),'stale-selection');if(!p.effort)requireThat(p.effortDisabled&&p.pinDisabled,'premature-controls')}
 result.first=await host.evaluate(panel);verify(result.first)
 for(const word of ['model-b','high']){
  mark('find-'+word)
  const find=active+' .terminal-buffer-find:not([hidden])',input=find+' input',status=find+' .terminal-buffer-find-status [role=status]'
  await click(active+' .terminal-buffer-find-trigger');await wait('find-empty','document.activeElement==='+query(input)+' && '+query(input)+".value===''");await host.text(word)
  await until('terminal-match',async()=>{
   requireThat(await host.evaluate('document.activeElement==='+query(input)+' && '+query(input)+'.value==='+JSON.stringify(word)),'find-lost-focus')
   verify(await host.evaluate(panel));await host.key('Enter');await new Promise(r=>setTimeout(r,200));return host.evaluate(query(status)+"?.innerText==='Match selected.'")
  },45000)
  await capture('match-'+word);await host.key('Escape');await wait('closed','!'+query(find))
 }
 mark('selection');result.panel=await until('panel',()=>host.evaluate(panel));verify(result.panel);await capture('live')
 mark('exact-history');await click('.terminal-meta > button[title^="Read the saved dialogue"]');await wait('same-file',query('.transcript-header small')+'?.title==='+JSON.stringify(files[0].filePath)+' && '+query('.transcript-panel')+"?.innerText.includes('shared-marker')")
 requireThat(configBefore===await readFile(agentConfig,'utf8') && modelsBefore===await readFile(models,'utf8'),'profile-changed')
 result.scenarios={override:'model-b/high',history:'same-file',config:'unchanged'};result.status='passed';record('complete')
} catch(err){result.status='failed';result.failure=phase;result.code=/^[a-z-]+$/.test(err.message)?err.message:'transport';process.exitCode=1;console.log(phase,result.code);if(host)await capture('diagnostic').catch(()=>{});record('failed')}finally{await host?.stop()}
