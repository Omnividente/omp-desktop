import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { plans,payload,accountId,models,roles,labels,admittedPush,admittedGuiPush,windowsProcessAbsenceScript } from './fixtures.mjs'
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
  const binding={source:'a'.repeat(40)},sha='b'.repeat(40),ref='refs/heads/dot/proof-codex-credit-native-once'
  const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_ARCH:'X64',GITHUB_REPOSITORY:'Omnividente/omp-desktop',
    GITHUB_EVENT_NAME:'push',GITHUB_REF:ref,GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha,RUNNER_OS:'Windows'}
  const event={ref,before:binding.source,after:sha,created:false,deleted:false,forced:false}
  assert(admittedPush(env,event,binding,true))
  assert(admittedGuiPush(env,event,binding,true))
  const linux={...env,RUNNER_OS:'Linux'}
  assert(admittedPush(linux,event,binding,false))
  assert(!admittedGuiPush(linux,event,binding,false))
  assert(admittedGuiPush({...linux,DISPLAY:':99'},event,binding,false))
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
