// Independent final receipt/asset verifier for the exact one-shot witness.
// No arbitrary artifact discovery, profile read, driver log or mutation.
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { admittedPush, splitPlans as plans, models, keySteps } from './fixtures.mjs'

const env=process.env,windows=process.platform==='win32'
const here=dirname(fileURLToPath(import.meta.url))
const fail=code=>{throw Error(code)}
const requireThat=(value,code)=>{if(!value)fail(code)}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:12000}).trim()
async function exactFile(path,max) {
  const info=await lstat(path)
  requireThat(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=max&&await realpath(path)===path,'unsafe-evidence')
  const bytes=await readFile(path)
  requireThat(bytes.length===info.size,'evidence-size')
  return bytes
}
const binding=JSON.parse(await readFile(join(here,'binding.json'),'utf8'))
const event=JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'))
requireThat(admittedPush(env,event,binding,windows),'admission')
const temp=await realpath(env.RUNNER_TEMP)
const product=await realpath(join(process.cwd(),'product'))
requireThat(git(product,'rev-parse','HEAD')===binding.source&&git(product,'rev-parse','HEAD^{tree}')===binding.tree&&
  git(product,'status','--porcelain','--untracked-files=no')==='','source-binding')
for(const [path,blob] of Object.entries(binding.productBlobs))requireThat(git(product,'rev-parse','HEAD:'+path)===blob,'product-blob')
const evidence=join(temp,'stencil-native-evidence')
requireThat(await realpath(evidence)===evidence&&(await lstat(evidence)).isDirectory(),'evidence-directory')
const files=['result.json',...plans.flatMap(p=>[p.id+'-account.png',p.id+'-picker.png'])].sort()
requireThat(JSON.stringify((await readdir(evidence)).sort())===JSON.stringify(files),'evidence-inventory')
const raw=(await exactFile(join(evidence,'result.json'),65536)).toString('utf8')
const result=JSON.parse(raw)
requireThat(JSON.stringify(result,null,2)===raw,'receipt-canonical')
requireThat(result.schema===1&&result.source===binding.source&&result.tree===binding.tree&&result.witness===env.GITHUB_SHA&&
  result.run===env.GITHUB_RUN_ID&&result.attempt==='1'&&result.platform===env.RUNNER_OS&&result.status==='passed'&&
  result.processesAbsent===true&&result.failure===undefined&&result.cleanupFailure===undefined&&result.driver===undefined&&result.cleanupDriver===undefined&&
  JSON.stringify(result.failedCases)==='[]'&&JSON.stringify(result.missingCases)==='[]'&&result.surface==='actual Desktop Tauri Stencil Settings and ModelPicker; synthetic offline CLI','receipt-identity')
const exe=join(product,'src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')
const cli=join(temp,windows?'credit-fixture.exe':'credit-fixture')
requireThat(result.binarySha256===sha(await exactFile(exe,256*1024*1024))&&result.fixtureBinarySha256===sha(await exactFile(cli,64*1024*1024))&&
  result.hostSha256===binding.hostSha256&&result.hostSha256===sha(await readFile(join(here,'host.mjs')))&&
  result.fixtureSourceSha256===sha(await readFile(join(here,'fixture.rs')))&&
  result.fixtureMatrixSha256===sha(await readFile(join(here,'fixtures.mjs'))),'binary-hash')
requireThat(Array.isArray(result.cases)&&result.cases.length===plans.length,'receipt-cases')
for(const [i,p] of plans.entries()) {
  const c=result.cases[i]
  requireThat(c?.id===p.id&&c.version===p.version&&c.language===p.lang&&c.theme===p.theme&&c.status==='passed'&&
    c.beforeProcessesAbsent===true&&c.processesAbsent===true&&c.trustedHostStopped===true&&c.engine===(windows?'WebView2':'WebKitGTK')&&
    typeof c.engineVersion==='string'&&/^[0-9][A-Za-z0-9.+:~_-]{0,80}$/.test(c.engineVersion),'case-identity')
  requireThat(c.stage==='complete'&&c.ledgerAfterCleanup===true&&c.prefix?.accounts===p.checks.length&&
    c.prefix?.models===models.models.length&&c.prefix?.pickerArrowFocus===true&&c.prefix?.imagePickerVerified===true&&
    c.prefix?.chatSelected===p.selectChat&&c.prefix?.stencilAccounts===p.checks.filter(row=>row.stencil).length&&
    c.prefix?.unreportedAccounts===p.checks.filter(row=>row.unreported).length&&c.prefix?.creditCanaries===1&&c.failure===undefined&&c.cleanupFailure===undefined&&c.driver===undefined&&c.cleanupDriver===undefined&&
    Array.isArray(c.keyEvidence)&&c.keyEvidence.length===keySteps(p).length&&c.keyEvidence.every((k,j)=>k.step===keySteps(p)[j]&&
      (k.representation==='standard'||(!windows&&k.step==='modal-shift-tab'&&k.representation==='linux-iso-left-tab'))),'case-prefix-key-evidence')
  if(!windows)requireThat(c.ownedAppIdentityVerified===true&&c.ownedProcessIdentitiesAbsent===true&&
    Number.isSafeInteger(c.fixtureProcessIdentities)&&c.fixtureProcessIdentities>=1&&c.fixtureProcessIdentities<=100,'case-owned-identities')
  const {width,height}=c.viewport??{}
  requireThat(Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&Math.abs(width-p.size[0])<=50&&Math.abs(height-p.size[1])<=90,'case-viewport')
  requireThat(JSON.stringify(Object.keys(c.fixtureHashes??{}).sort())===JSON.stringify(['config.json','config.txt','models.json','usage.json','version.txt'])&&
    Object.values(c.fixtureHashes).every(hex),'fixture-hashes')
  const k=c.checks
  requireThat(k?.accounts===p.checks.length&&k.models===models.models.length&&Number.isSafeInteger(k.usageCalls)&&k.usageCalls>=1&&
    k.usageCallsDuringBrowse===0&&Number.isSafeInteger(k.trustedClicks)&&k.trustedClicks>=p.checks.length*2+5&&
    Number.isSafeInteger(k.trustedKeyDowns)&&k.trustedKeyDowns>=keySteps(p).length&&k.settingsUnchanged===true&&k.fixtureUnchanged===true&&
    k.rawMeters===true&&k.keyboardFocus===true&&k.ledgerAfterCleanup===true,'case-checks')
  requireThat(Array.isArray(c.screenshots)&&c.screenshots.length===2,'case-screenshots')
  for(const [index,suffix] of ['account','picker'].entries()) {
    const shot=c.screenshots[index],name=p.id+'-'+suffix+'.png'
    requireThat(shot?.file===name&&hex(shot.sha256)&&Number.isSafeInteger(shot.bytes)&&shot.bytes>1024,'png-receipt')
    const bytes=await exactFile(join(evidence,name),8*1024*1024)
    requireThat(bytes.length===shot.bytes&&sha(bytes)===shot.sha256&&bytes.length>=45&&
      bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.readUInt32BE(8)===13&&bytes.toString('ascii',12,16)==='IHDR','png-integrity')
    const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20)
    requireThat(w>=900&&w<=1800&&h>=500&&h<=1100&&Math.abs(w-width)<=50&&Math.abs(h-height)<=90&&bytes[24]===8&&[2,6].includes(bytes[25]),'png-frame')
  }
}
console.log('Exact Linux split-only Stencil native receipt and two app PNGs verified.')
