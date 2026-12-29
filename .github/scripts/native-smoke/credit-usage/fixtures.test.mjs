import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { Session } from 'node:inspector'
import { cdpCommandError } from './host.mjs'
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { plans,payload,accountId,models,roles,labels,admittedPush,admittedGuiPush,windowsProcessAbsenceScript, linuxBinariesAbsent, linuxOwnApp, linuxStartFromStat, callIdentity, callCode, countCallCodes, requireUnchangedCleanupCalls, trustedKeyRepresentation, exerciseWithCleanup, keySteps, requireCaseContinuation } from './fixtures.mjs'
const now=1_800_000_000_000
test('exact four synthetic case identities, config, schemas and UI canaries',()=>{
  assert.deepEqual(plans.map(p=>[p.id,p.version,p.lang,p.active]),[
    ['funded16','19.8.16','en',false],['denied16','19.8.16','ru',false],
    ['reserve16','19.8.16','zh',true],['legacy15','19.8.15','en',false]])
  for(const p of plans) {
    const data=payload(p,now),wire=JSON.parse(data['usage.json']),config=JSON.parse(data['config.json'])
    assert.equal(wire.generatedAt,now)
    assert.equal(config['retry.usageAwareFallback'].value,p.active)
    assert.equal(config['retry.usageReservePolicy'].value,p.active?'fail-closed':'confirm')
    assert.equal(config['retry.usageReservePct'].value,p.active?0:10)
    assert.equal(data['version.txt'],p.version+'\n')
    assert.equal(wire.reports.length,p.checks.length)
    assert.equal(new Set(p.checks.map(c=>c.id)).size,p.checks.length)
    assert(p.checks.some(c=>c.name===p.capture))
    for(const report of wire.reports) {
      assert(report.metadata.email.endsWith('@example.invalid'))
      assert(report.metadata.accountId.startsWith('native-credit-'))
      const name=report.metadata.accountId.slice('native-credit-'.length)
      assert(p.checks.some(c=>c.id===accountId(name,report.provider)))
      for(const row of report.limits) {
        assert.equal(row.scope.provider,report.provider)
        assert(Number.isFinite(row.amount.usedFraction)&&row.amount.usedFraction>=0&&row.amount.usedFraction<=1)
        if(report.provider==='openai-codex') assert.equal(row.scope.windowId,row.window.id)
      }
    }
    assert.equal(Object.keys(config.modelRoles.value).length,4)
    for(const model of models.models) assert(Object.values(config.modelRoles.value).includes(model.selector))
    for(const status of Object.values(p.modelStatus)) assert(labels[p.lang].model[status])
    assert(!JSON.stringify(data).match(/accessToken|refreshToken|apiKey|Authorization|https?:\/\//i))
  }
  assert.equal(Object.keys(roles).length,4)
})
test('upstream-shaped .16 funded, refusal near threshold, cap, stale and merged inputs are independent',()=>{
  const funded=plans[0].build(now),denied=plans[1].build(now),reserve=plans[2].build(now),legacy=plans[3].build(now)
  assert.equal(funded[0].credits.balance,'62170.7214510000')
  assert.equal(funded[0].metadata.meterStates.chat.allowed,true)
  assert.equal(funded[0].limits[0].status,'warning')
  assert.equal(funded[0].limits[0].amount.usedFraction,1)
  assert.equal(funded[1].credits.balance,'0')
  assert.equal(funded[1].credits.funding,'blocked')
  assert.equal(funded[2].credits.unlimited,true)
  assert.equal(funded[2].credits.balance,'0.00123000')
  assert.equal(funded[3].credits.balance.length,128)
  assert(now-funded[3].fetchedAt>600000)
  assert.deepEqual(funded[4].metadata.credentialIds,[41,42])
  assert(now-funded[4].fetchedAt<600000)
  assert.equal(denied[0].metadata.limitReached,false)
  assert.equal(denied[0].metadata.allowed,false)
  assert.equal(denied[0].limits[0].amount.usedFraction,.9995)
  assert.equal(denied[0].limits[1].status,'ok')
  assert.equal(denied[1].limits[0].amount.usedFraction,.9990000000000001)
  assert.equal(denied[1].limits[0].status,'warning')
  assert.equal(denied[2].limits.length,1)
  assert.equal(denied[2].limits[0].id,'openai-codex:spend-cap')
  assert.equal(denied[2].limits[0].scope.accountId,denied[2].metadata.accountId)
  assert.equal(denied[2].credits.spendCapReached,true)
  assert.equal(denied[3].limits[2].status,'exhausted')
  assert.equal(denied[3].credits.spendCapReached,false)
  assert.equal(reserve[0].limits[0].amount.usedFraction,1)
  assert.equal(legacy[0].credits,undefined)
  assert.equal(legacy[0].metadata.meterStates.chat.allowed,true)
})

test('one-shot push guard rejects every other event, ref, parent, attempt and runner',()=>{
  const binding={source:'a'.repeat(40)},sha='b'.repeat(40),ref='refs/heads/dot/proof-codex-credit-native-once-r7-windows'
  const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_ARCH:'X64',GITHUB_REPOSITORY:'Omnividente/omp-desktop',
    GITHUB_EVENT_NAME:'push',GITHUB_REF:ref,GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha,RUNNER_OS:'Windows'}
  const event={ref,before:binding.source,after:sha,created:false,deleted:false,forced:false}
  assert(admittedPush(env,event,binding,true))
  assert(admittedGuiPush(env,event,binding,true))
  const linux={...env,RUNNER_OS:'Linux'}
  assert(!admittedPush(linux,event,binding,false))
  assert(!admittedGuiPush(linux,event,binding,false))
  assert(!admittedGuiPush({...linux,DISPLAY:':99'},event,binding,false))
  assert(!admittedPush(env,event,binding,false))
  for(const [key,value] of Object.entries({GITHUB_ACTIONS:'false',RUNNER_ENVIRONMENT:'self-hosted',RUNNER_ARCH:'ARM64',
    GITHUB_REPOSITORY:'elsewhere/omp-desktop',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',
    GITHUB_RUN_ATTEMPT:'2',GITHUB_SHA:'c'.repeat(40),RUNNER_OS:'Linux'}))
    assert(!admittedPush({...env,[key]:value},event,binding,true),key)
  for(const [key,value] of Object.entries({ref:'refs/heads/main',before:'c'.repeat(40),after:'c'.repeat(40),created:true,deleted:true,forced:true}))
    assert(!admittedPush(env,{...event,[key]:value},binding,true),key)
  for(const key of ['created','deleted','forced']){const partial={...event};delete partial[key];assert(!admittedPush(env,partial,binding,true),key)}
  assert(!admittedGuiPush({...linux,DISPLAY:'remote:99'},event,binding,false))
  assert(!admittedGuiPush({...linux,DISPLAY:':99',GITHUB_RUN_ATTEMPT:'2'},event,binding,false))
})


// Check the actual generated PS source, including its shared normalization
// call sites. On the hosted Windows preflight also execute that same prefix
// and normalization code against invented ordinary/extended path strings;
// do not substitute a fake CIM response or query running processes here.
test('Windows absence script preserves exact extended prefix and both path comparisons',()=>{
  const ordinary=String.raw`C:\native-credit\omp-desktop.exe`
  const fixture=String.raw`C:\native-credit\credit-fixture.exe`
  const extended=String.raw`\\?`+'\\'+ordinary
  assert.equal(extended.slice(0,4),String.fromCharCode(92,92,63,92))
  const script=windowsProcessAbsenceScript(extended,fixture)
  assert(script.includes("$prefix=([string][char]92)+[char]92+'?'+[char]92"))
  assert(script.includes('$path.StartsWith($prefix,[StringComparison]::Ordinal)'))
  assert(script.includes('$expectedRaw | ForEach-Object { Normalize-NativeCreditPath $_ }'))
  assert(script.includes('$actual=Normalize-NativeCreditPath $row.ExecutablePath'))
  assert(script.includes("if(!$row.ExecutablePath) { return 'unverified' }"))
  assert(script.includes("if($expected -icontains $actual) { return 'present' }"))
  const encoded=script.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)?.[1]
  assert.deepEqual(JSON.parse(Buffer.from(encoded,'base64').toString('utf8')),[extended,fixture])
})
test('actual PowerShell path normalization, both prefix directions and unrelated path',{skip:process.platform!=='win32'},()=>{
  const ordinary=String.raw`C:\native-credit\omp-desktop.exe`
  const fixture=String.raw`C:\native-credit\credit-fixture.exe`
  const prefix=String.fromCharCode(92,92,63,92)
  const extended=prefix+ordinary
  const script=windowsProcessAbsenceScript(extended,fixture)
  const beforeCim=script.split('      $rows=@(Get-CimInstance')[0]
  assert(beforeCim.length<script.length)
  const shell=code=>execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop'; ${code}`],{encoding:'utf8',timeout:12000}).trim()
  // Parse the full actual source without running the process query.
  const encoded=Buffer.from(script,'utf8').toString('base64')
  assert.equal(shell(`[void][ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))); 'parsed'`),'parsed')
  const checks=JSON.stringify([ordinary,prefix+fixture,ordinary+'.other']).replaceAll("'","''")
  const output=shell(`${beforeCim}
      $checks=ConvertFrom-Json '${checks}'
      [pscustomobject]@{Prefix=$prefix; Expected=$expected; Matches=@($checks | ForEach-Object { $expected -icontains (Normalize-NativeCreditPath $_) })} | ConvertTo-Json -Compress`)
  assert.deepEqual(JSON.parse(output),{Prefix:prefix,Expected:[ordinary,fixture],Matches:[true,true,false]})
})


// Synthetic /proc syscall contract: no inspection of real unrelated local
// processes. Exercise the exact helper used in the admitted live runner.
function mockProc(rows) {
  const error=code=>Object.assign(Error(code),{code})
  const row=path=>rows[path.split('/')[2]]??(()=>{throw error('ENOENT')})()
  return {
    readdir:async()=>Object.keys(rows),
    stat:async path=>({uid:row(path).uid??1000}),
    readlink:async path=>{const x=row(path);if(x.exeError)throw error(x.exeError);return x.exe},
    readFile:async path=>{
      const x=row(path)
      if(path.endsWith('/comm')){if(x.commError)throw error(x.commError);return x.comm}
      if(x.statError)throw error(x.statError)
      return path.split('/')[2]+' (fixture) '+(x.state??'S')+' '+Array(18).fill('0').join(' ')+' '+(x.start??'1234')+' 0 0\n'
    },
  }
}
const linuxExe='/synthetic/product/omp-desktop',linuxCli='/synthetic/runner/credit-fixture'
test('Linux process scope distinguishes denied unrelated exe, exact live candidates, vanished and unknown',async()=>{
  const check=(rows,owned=[])=>linuxBinariesAbsent(linuxExe,linuxCli,owned,mockProc(rows),1000)
  assert(await check({11:{exeError:'EACCES',comm:'runner-helper\n'},12:{exeError:'EPERM',comm:'dbus-daemon\n'}}))
  for(const name of ['omp-desktop','credit-fixture']) await assert.rejects(check({11:{exeError:'EACCES',comm:name+'\n'}}),/process-probe-candidate/)
  for(const comm of ['', 'bad\nname\n','too-long-for-the-kernel\n','bad\uFFFD\n'])await assert.rejects(check({11:{exeError:'EPERM',comm}}),/process-probe-unknown/)
  await assert.rejects(check({11:{exeError:'EACCES',commError:'EACCES'}}),/process-probe-unknown/)
  // The missing comm alone does not establish a vanished process.
  await assert.rejects(check({11:{exeError:'EACCES',commError:'ENOENT',state:'S',start:'1234'}}),/process-probe-unknown/)
  assert(await check({11:{exeError:'EACCES',commError:'ENOENT',statError:'ENOENT'}}))
  assert(await check({11:{exeError:'EPERM',commError:'ESRCH',state:'Z'}}))
  await assert.rejects(check({11:{exeError:'EPERM',commError:'ENOENT',statError:'EACCES'}}),/process-probe-unknown/)
  await assert.rejects(check({11:{exeError:'EIO',comm:'runner-helper\n'}}),/process-probe-exe/)
  assert(!await check({11:{exe:linuxExe,comm:'renamed\n'}}))
  assert(!await check({11:{exe:linuxCli+' (deleted)'}}))
  assert(await check({11:{exe:'/other/omp-desktop'},12:{exeError:'ENOENT',statError:'ENOENT'},13:{exeError:'ENOENT',state:'Z'}}))
  await assert.rejects(check({11:{exeError:'ENOENT',state:'S'}}),/process-probe-exe/)
  assert(!await check({11:{exeError:'EACCES',comm:'unrelated\n',start:'1234'}},[{pid:11,start:'1234'}]))
  assert(await check({11:{exe:'/other/helper',start:'5678'}},[{pid:11,start:'1234'}]))
  assert(await check({},[{pid:11,start:'1234'}]))
  await assert.rejects(check({11:{exe:'/other/helper',statError:'EACCES'}},[{pid:11,start:'1234'}]),/process-start-identity/)
  assert.deepEqual(await linuxOwnApp(11,linuxExe,mockProc({11:{exe:linuxExe,start:'1234'}}),1000),{pid:11,start:'1234'})
  await assert.rejects(linuxOwnApp(11,linuxExe,mockProc({11:{exe:'/other/omp-desktop'}}),1000),/process-start-identity/)
  assert.equal(linuxStartFromStat(11,'11 (a ) b) S '+Array(18).fill('0').join(' ')+' 1234 0'),'1234')
  assert.throws(()=>linuxStartFromStat(11,'12 (fixture) S 0'),/process-start-identity/)
})
test('fixture receipts retain only closed command categories and local PID/start identity',()=>{
  assert.equal(callCode('update-check'),'update-check')
  for(const code of ['unexpected-update','unexpected-pty','unexpected-other'])assert.throws(()=>callCode(code),new RegExp(code))
  assert.throws(()=>callCode('arbitrary raw command'),/unexpected-cli/)
  assert.deepEqual(callIdentity('12-345-678.txt',false),{pid:12,start:'678'})
  assert.deepEqual(callIdentity('12-345.txt',true),{pid:12,start:undefined})
  assert.throws(()=>callIdentity('12-345.txt',false),/call-receipts/)
  assert.throws(()=>callIdentity('12-345-0.txt',false),/call-receipts/)
})
test('post-cleanup ledger rejects late unknown/PTY and extra usage or update-check',()=>{
  const ledger=['config-json\n','usage\n','update-check\n'],after=countCallCodes(ledger)
  assert.doesNotThrow(()=>requireUnchangedCleanupCalls(after,countCallCodes(ledger)))
  for(const late of ['unexpected-pty','unexpected-update','arbitrary raw command'])
    assert.throws(()=>requireUnchangedCleanupCalls(after,countCallCodes([...ledger,late])),/unexpected-/)
  for(const late of ['usage','update-check'])
    assert.throws(()=>requireUnchangedCleanupCalls(after,countCallCodes([...ledger,late])),/cleanup-extra-cli/)
})
test('trusted Shift+Tab accepts only the exact Linux ISO_Left_Tab representation',()=>{
  const base={type:'keydown',trusted:true,key:'Unidentified',code:'Tab',shift:true,alt:false,ctrl:false,meta:false}
  // Old observer required key==='Tab', whereas exact WebKitGTK exposes
  // Unidentified + physical Tab + Shift for XKB ISO_Left_Tab.
  assert.notEqual(base.key,'Tab')
  assert.equal(trustedKeyRepresentation(base,'Shift+Tab',false),'linux-iso-left-tab')
  // Execute the same serializable predicate source used by the browser observer.
  const actual=Function('return ('+trustedKeyRepresentation.toString()+')')()
  assert.equal(actual(base,'Shift+Tab',false),'linux-iso-left-tab')
  assert.equal(actual({...base,key:'Tab'},'Shift+Tab',true),'standard')
  for(const delta of [{trusted:false},{type:'keyup'},{code:'KeyA'},{key:'ISO_Left_Tab'},{shift:false},{alt:true},{ctrl:true},{meta:true}])
    assert.equal(actual({...base,...delta},'Shift+Tab',false),null)
  assert.equal(actual(base,'Shift+Tab',true),null)
  assert.equal(actual(base,'Tab',false),null)
  assert.equal(actual({...base,key:'Escape',code:'Escape',shift:false},'Escape',false),'standard')
  assert.deepEqual(keySteps,['summary-enter-close','summary-enter-open','picker-arrow-down','picker-escape','modal-tab','modal-shift-tab','modal-escape'])
})
test('CDP failure retains only bounded method phase code and category',()=>{
  const e=cdpCommandError('Input.dispatchKeyEvent',{code:-32602,message:'private raw diagnostic',data:{path:'private raw args'}},'keyUp')
  assert.equal(e.message,'cdp-command')
  assert.deepEqual(e.cdp,{method:'Input.dispatchKeyEvent',code:-32602,category:'invalid-params',phase:'keyUp'})
  assert(!JSON.stringify(e).includes('private'))
  assert.deepEqual(cdpCommandError('Runtime.evaluate',{code:-32000},'anything').cdp,{method:'Runtime.evaluate',code:-32000,category:'server'})
  assert.deepEqual(cdpCommandError('arbitrary method',{code:'private'},'private').cdp,{method:'other',code:null,category:'unknown'})
})
test('independent cases continue only after successful full cleanup; containment failure aborts',async()=>{
  const events=[],results=[]
  for(const id of ['funded16','denied16','reserve16','legacy15']){
    results.push(await exerciseWithCleanup(async()=>{events.push('exercise:'+id);if(id==='funded16')throw Error('trusted-key')},
      error=>events.push('failure:'+error.message),async()=>{events.push('cleanup:'+id)}))
  }
  assert.deepEqual(results,[false,true,true,true])
  assert.deepEqual(events,['exercise:funded16','failure:trusted-key','cleanup:funded16','exercise:denied16','cleanup:denied16','exercise:reserve16','cleanup:reserve16','exercise:legacy15','cleanup:legacy15'])
  const aborted=[]
  await assert.rejects(async()=>{
    for(const id of ['funded16','denied16'])await exerciseWithCleanup(async()=>{aborted.push(id);throw Error('cdp-command')},
      error=>aborted.push(error.message),async()=>{throw Error('process-absence')})
  },/process-absence/)
  assert.deepEqual(aborted,['funded16','cdp-command'])
})
test('late key failure may continue only with verified host stop and unconditionally equal baselines',async()=>{
  const hash='a'.repeat(64),before={usage:1,'config-json':1},final={usage:1,'config-json':1}
  const evidence={beforeProcessesAbsent:true,hostStopped:true,ownedAppIdentityVerified:true,before,settingsBefore:hash}
  for(const win of [true,false])assert.doesNotThrow(()=>requireCaseContinuation(evidence,win,final,hash))
  for(const delta of [{beforeProcessesAbsent:false},{hostStopped:false},{before:undefined},{before:{usage:0,'config-json':1}},{before:{usage:1}},{settingsBefore:undefined},{settingsBefore:'bad'}])
    assert.throws(()=>requireCaseContinuation({...evidence,...delta},true,final,hash),/case-containment-unverified/)
  assert.throws(()=>requireCaseContinuation({...evidence,ownedAppIdentityVerified:false},false,final,hash),/case-containment-unverified/)
  assert.throws(()=>requireCaseContinuation(evidence,true,{...final,usage:2},hash),/read-only-no-extra-usage/)
  assert.throws(()=>requireCaseContinuation(evidence,true,final,'b'.repeat(64)),/settings-changed-cleanup/)
  const late=[]
  for(const id of ['funded16','denied16'])await exerciseWithCleanup(async()=>{late.push(id);if(id==='funded16')throw Error('trusted-key')},
    error=>late.push(error.message),async()=>requireCaseContinuation(evidence,true,final,hash))
  assert.deepEqual(late,['funded16','trusted-key','denied16'])
  for(const delta of [{hostStopped:false},{before:undefined},{settingsBefore:undefined},{beforeProcessesAbsent:false}]) {
    const early=[]
    await assert.rejects(async()=>{
      for(const id of ['funded16','denied16'])await exerciseWithCleanup(async()=>{early.push(id);throw Error('attach')},
        error=>early.push(error.message),async()=>requireCaseContinuation({...evidence,...delta},true,final,hash))
    },/case-containment-unverified/)
    assert.deepEqual(early,['funded16','attach'])
  }
})
// Exercise the exact live wait predicate with actual local V8 inspector
// returnByValue. The fake DOM objects contain the same sort of own React
// Fiber/stateNode cycle as a mounted Settings element, not a real WebView2.
test('picker focus restore returns primitive boolean, not cyclic DOM object',async()=>{
  const source=await readFile(new URL('./run.mjs',import.meta.url),'utf8')
  const lines=source.split('\n').filter(line=>line.includes("await wait('picker-focus-restore',`"))
  assert.equal(lines.length,1)
  const template=lines[0].match(/await wait\('picker-focus-restore',`([^`]+)`\)/)?.[1]
  assert(template)
  const trigger='[data-role="default"] .model-picker-trigger',modal='.workspace-settings[role="dialog"][aria-modal="true"]'
  const q=value=>'document.querySelector('+JSON.stringify(value)+')'
  const expression=template.replaceAll('${q(trigger)}',q(trigger)).replaceAll('${q(modal)}',q(modal))
  const old=q(trigger)+".getAttribute('aria-expanded')==='false'&&document.activeElement==="+q(trigger)+'&&'+q(modal)
  assert.equal(expression,old.replace('&&'+q(modal),'&&!!'+q(modal)))
  const session=new Session();session.connect()
  const evaluate=expression=>new Promise((resolve,reject)=>session.post('Runtime.evaluate',{expression,returnByValue:true},(error,result)=>error?reject(error):resolve(result)))
  const synthetic=(predicate,{expanded='false',focused=true,present=true}={})=>`(() => {
    const trigger={getAttribute:()=>${JSON.stringify(expanded)}};
    const modal={};modal.__reactFiber$fixture={stateNode:modal};
    const document={activeElement:${focused?'trigger':'{}'},querySelector:selector=>selector===${JSON.stringify(trigger)}?trigger:selector===${JSON.stringify(modal)}&&${present}?modal:null};
    return (${predicate});
  })()`
  try {
    await assert.rejects(evaluate(synthetic(old)),/Inspector error -32000/)
    assert.deepEqual((await evaluate(synthetic(expression))).result,{type:'boolean',value:true})
    for(const state of [{expanded:'true'},{focused:false},{present:false}])
      assert.deepEqual((await evaluate(synthetic(expression,state))).result,{type:'boolean',value:false})
  } finally {session.disconnect()}
})
// Executed only in the admitted one-shot build, immediately after compiling
// the exact dependency-free fixture and before the expensive Desktop build.
// This also exercises real Linux /proc on that disposable hosted runner.
test('compiled synthetic CLI and hosted process preflight',{skip:process.env.CREDIT_COMPILED_PREFLIGHT!=='1'},async()=>{
  const win=process.platform==='win32',env=process.env
  const binding=JSON.parse(await readFile(new URL('./binding.json',import.meta.url),'utf8'))
  const event=JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'))
  assert(admittedPush(env,event,binding,win))
  const temp=await realpath(env.RUNNER_TEMP),product=await realpath(join(process.cwd(),'product'))
  const cli=join(temp,win?'credit-fixture.exe':'credit-fixture')
  const exe=join(product,'src-tauri','target','debug',win?'omp-desktop.exe':'omp-desktop')
  assert.equal(await realpath(cli),cli)
  const info=await lstat(cli);assert(info.isFile()&&!info.isSymbolicLink())
  // Product executable has not been built or launched in this fresh job.
  await assert.rejects(lstat(exe),{code:'ENOENT'})
  const outer=await mkdtemp(join(temp,'native-credit-'))
  const dir=await mkdtemp(join(outer,'preflight-'))
  for(const name of ['calls','agent','tmp'])await mkdir(join(dir,name),{mode:0o700})
  for(const [name,value] of Object.entries(payload(plans[0],now)))await writeFile(join(dir,name),value,{flag:'wx',mode:0o600})
  const cliEnv={NATIVE_CREDIT_FIXTURE:dir,...(win?{SystemRoot:env.SystemRoot,WINDIR:env.WINDIR}:{})}
  const actual=(args,extra={})=>{
    const r=spawnSync(cli,args,{cwd:dir,env:{...cliEnv,...extra},encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']})
    assert(!r.error&&r.signal===null,'fixture process')
    return r
  }
  for(const args of [['--version'],['config','list','--json'],['config','list'],['models','refresh','--json','--kind','all'],['models','--json','--kind','all'],['usage','--json'],['config','path']])assert.equal(actual(args).status,0)
  const target=join(dir,'tmp','omp-desktop-agents-preflight');await mkdir(target)
  assert.equal(actual(['agents','unpack','--dir',target,'--json']).status,0)
  const update=actual(['update','--check']);assert.equal(update.status,0);assert.equal(update.stdout,'Current version: 19.8.16\nAlready up to date\n')
  for(const [args,extra] of [[['update'],{}],[['update','--check','--extra'],{}],[['update','--install'],{}],[['install'],{}],[['update','--check'],{TERM_SESSION_ID:'proof-only'}]]){
    const r=actual(args,extra);assert.equal(r.status,76);assert.equal(r.stdout,'')
  }
  const names=await readdir(join(dir,'calls'));assert.equal(names.length,14)
  const identities=names.map(name=>callIdentity(name,win))
  const codes=await Promise.all(names.map(async name=>(await readFile(join(dir,'calls',name),'utf8')).trim()))
  assert.equal(codes.filter(code=>code==='update-check').length,1)
  assert.equal(codes.filter(code=>code==='unexpected-update').length,3)
  assert.equal(codes.filter(code=>code==='unexpected-other').length,1)
  assert.equal(codes.filter(code=>code==='unexpected-pty').length,1)
  const legacy=await mkdtemp(join(outer,'legacy-preflight-'))
  await mkdir(join(legacy,'calls'),{mode:0o700})
  await writeFile(join(legacy,'version.txt'),plans[3].version+'\n',{flag:'wx',mode:0o600})
  const legacyUpdate=actual(['update','--check'],{NATIVE_CREDIT_FIXTURE:legacy})
  assert.equal(legacyUpdate.status,0);assert.equal(legacyUpdate.stdout,'Current version: 19.8.15\nAlready up to date\n')
  const legacyNames=await readdir(join(legacy,'calls'));assert.equal(legacyNames.length,1)
  assert.equal(callCode((await readFile(join(legacy,'calls',legacyNames[0]),'utf8')).trim()),'update-check')
  if(!win)assert(await linuxBinariesAbsent(exe,cli,[...identities,...legacyNames.map(name=>callIdentity(name,false))]),'preflight-owned-process-absence')
})
