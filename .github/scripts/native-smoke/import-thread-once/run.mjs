// One synthetic import route; the unchanged repository host handles actual WebViews.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { launch, ps, until, windows } from '../host.mjs'
import { H, T, admitted, check, sha, fnv, stem, importedRows, summary, detail, notice, validSuccess } from './contract.mjs'
import * as input from './native-input.mjs'

const env = process.env
check(admitted(env) && (windows ? env.RUNNER_OS === 'Windows' : env.RUNNER_OS === 'Linux' &&
  /^:\d+$/.test(env.DISPLAY ?? '') && env.GTK_USE_PORTAL === '0'), 'admission')
const temp = await realpath(env.RUNNER_TEMP)
const evidence = join(temp, 'native-import-evidence')
check(await realpath(evidence) === evidence, 'evidence')
const receipt = join(evidence, 'result.json')
const r = { schema: 1, product: H, tree: T, witness: env.GITHUB_SHA, run: env.GITHUB_RUN_ID,
  attempt: '1', job: env.GITHUB_JOB, platform: env.RUNNER_OS, engine: null, version: null, binary: null,
  status: 'failed', failure: 'interrupted', stages: [], pickers: 0, stops: 0,
  noPty: false, cleaned: false, cleanupFailure: false, digests: {} }
let root, exe, receiver, appEnv, workspace, source, sourceAttachment, sourceBytes, sourceData, anchor
let roaming, local, home, profile, claimedProfile = false, admittedFolders = false
let host, bound, uncertain = false, current = 'seed', primary, projectDir
const sourceId = randomUUID(), sourceThread = randomUUID(), destThread = randomUUID()
const title = 'ACP import witness'
const modal = 'section[role="dialog"][aria-labelledby="omp-import-title"]'
const trigger = '.project-sessions button[title="Import Codex/OMP"]'
const select = modal + ' select'
const submit = modal + ' button.primary'
const q = s => 'document.querySelector(' + JSON.stringify(s) + ')'
const visible = s => '(' + q(s) + '?.getClientRects().length > 0)'
const noPty = '!document.querySelector(".terminal-tab")'
const d = r.digests
const exists = async p => { try { return await lstat(p) } catch (e) { if (e.code === 'ENOENT') return null; throw e } }
const absent = async p => check(!await exists(p), 'unexpected-file')
const file = name => join(root, name)
async function persist() {
  const stage = join(evidence, 'receipt-' + randomUUID())
  await writeFile(stage, JSON.stringify(r), { flag: 'wx', mode: 0o600 })
  await rename(stage, receipt)
}
async function done(name) { r.stages.push(name); await persist() }
async function regular(p) {
  const meta = await lstat(p)
  check(meta.isFile() && !meta.isSymbolicLink() && meta.size <= 65536 && await realpath(p) === p, 'fixture-file')
  return readFile(p)
}
async function children(p) {
  const meta = await lstat(p)
  check(meta.isDirectory() && !meta.isSymbolicLink() && await realpath(p) === p, 'fixture-directory')
  return (await readdir(p)).sort()
}
const hash = async p => sha(await regular(p))
const attachmentPath = journal => join(journal.slice(0, -6), 'attachment.log')
async function attachmentHash(journal) {
  check(JSON.stringify(await children(dirname(attachmentPath(journal)))) === '["attachment.log"]', 'attachments')
  return hash(attachmentPath(journal))
}
async function sameSource() {
  d.sourceAfter = await hash(source)
  d.sourceAttachmentAfter = await attachmentHash(source)
  d.anchorAfter = await hash(anchor)
  check(d.sourceAfter === d.source && d.sourceAttachmentAfter === d.sourceAttachment && d.anchorAfter === d.anchor, 'source-preserved')
}
async function seed() {
  root = await mkdtemp(join(temp, 'native-import-'))
  check(await realpath(root) === root && dirname(root) === temp, 'fixture-directory')
  exe = await realpath(join('product/src-tauri/target/debug', windows ? 'omp-desktop.exe' : 'omp-desktop'))
  receiver = await realpath(join(temp, windows ? 'receiver.exe' : 'receiver'))
  const binary = createHash('sha256')
  for await (const chunk of createReadStream(exe)) binary.update(chunk)
  r.binary = binary.digest('hex')
  for (const dir of ['workspace','source-workspace','sessions','agent','home','tmp','config','source']) await mkdir(file(dir), { mode: 0o700 })
  workspace = await realpath(file('workspace'))
  source = file('source.jsonl')
  sourceAttachment = attachmentPath(source)
  const keys = windows ? ['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)',
    'ProgramW6432','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERPROFILE',
    'APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH'] : ['DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','USER','LOGNAME']
  const proxy = 'http://127.0.0.1:1'
  appEnv = { ...Object.fromEntries(keys.filter(k => env[k]).map(k => [k,env[k]])),
    PATH: windows ? env.SystemRoot + '\\System32;' + env.SystemRoot : '/usr/bin:/bin',
    HOME: file('home'), TEMP: file('tmp'), TMP: file('tmp'), TMPDIR: file('tmp'),
    OMP_EXECUTABLE: receiver, NATIVE_FIXTURE: root, PI_CODING_AGENT_DIR: file('agent'), CODEX_HOME: file('codex'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost',
    OMP_OFFLINE: '1', NO_UPDATE_NOTIFIER: '1' }
  if (windows) {
    const folders = JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) { throw 'not interactive' }; " +
      "[pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')} | ConvertTo-Json -Compress"))
    check(folders.Home === env.USERPROFILE && folders.Local === env.LOCALAPPDATA && folders.Roaming === env.APPDATA, 'known-folders')
    roaming = await realpath(folders.Roaming); local = await realpath(folders.Local); home = await realpath(folders.Home)
    check(roaming === folders.Roaming && local === folders.Local && home === folders.Home, 'known-folders')
    for (const p of [join(roaming,'com.ompdesk.desktop'),join(local,'com.ompdesk.desktop'),join(home,'.omp'),join(home,'.codex')]) await absent(p)
    admittedFolders = true
    profile = join(roaming, 'com.ompdesk.desktop')
  } else {
    Object.assign(appEnv, { XDG_CONFIG_HOME: file('config'), XDG_DATA_HOME: file('data'), XDG_CACHE_HOME: file('cache'),
      XDG_RUNTIME_DIR: file('tmp'), GDK_BACKEND: 'x11', GTK_USE_PORTAL: '0', GDK_SCALE: '1', GDK_DPI_SCALE: '1',
      LANG: 'C.UTF-8', LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1' })
    profile = file('config/com.ompdesk.desktop')
  }
  await mkdir(profile, { mode: 0o700 }); claimedProfile = true
  await writeFile(join(profile,'settings.json'),JSON.stringify({ ompExecutable: receiver, sessionRoot: file('sessions'),
    lastWorkspace: workspace, recentWorkspaces: [workspace], language: 'en', railMode: 'expanded',
    desktopTheme: 'dark', completedAnswersExpandFill: false, providerEnv: {} }),{ flag:'wx',mode:0o600 })
  const timestamp = new Date().toISOString()
  const msg = { type:'message', id:'a6530001', parentId:null, timestamp,
    message:{ role:'user', content:[{type:'text',text:'Synthetic import canary'}], timestamp:Date.parse(timestamp) } }
  const header = { type:'session',version:3,id:sourceId,timestamp,cwd:file('source-workspace'),title,titleSource:'user',threadId:sourceThread }
  sourceBytes = Buffer.from([header,msg].map(row=>JSON.stringify(row)).join('\n')+'\n')
  await writeFile(source,sourceBytes,{ flag:'wx',mode:0o600 })
  await writeFile(sourceAttachment,'source attachment 653\n',{ flag:'wx',mode:0o600 })
  sourceData = { cwd:workspace, timestamp, sourceId, source, message:msg, fingerprint:fnv(sourceBytes) }
  const anchorId = randomUUID()
  anchor = file('sessions/' + timestamp.replace(/[:.]/g,'-') + '_' + anchorId + '.jsonl')
  await writeFile(anchor,JSON.stringify({type:'session',version:3,id:anchorId,timestamp,cwd:workspace,title:'Import anchor',titleSource:'user'})+'\n'+JSON.stringify(msg)+'\n',{ flag:'wx',mode:0o600 })
  d.source = await hash(source); d.sourceAttachment = await attachmentHash(source); d.anchor = await hash(anchor)
  check(JSON.stringify(await children(file('sessions'))) === JSON.stringify([basename(anchor)]), 'fixture-directory')
}
const wait = (code, expression, ms = 15000) => until(code, () => host.evaluate(expression), ms)
async function open() {
  uncertain = true
  host = await launch(root,appEnv,exe)
  bound = await input.bind(host.pid,exe)
  if (r.engine) check(r.engine===host.engine && r.version===host.version, 'engine')
  else { r.engine=host.engine; r.version=host.version }
  await wait('surface', 'document.title === "OMP Desktop" && '+visible(trigger)+' && '+
    visible('.session-select[aria-label="Import anchor"]')+' && '+visible('.runtime-pill.is-ready')+' && '+noPty)
}
async function stop() {
  const original=host, actor=bound
  host=undefined; bound=undefined
  check(original, 'shutdown')
  await original.stop()
  check(actor, 'shutdown')
  await input.gone(actor)
  uncertain=false; r.stops++
}
async function click(selector) {
  await wait('action', 'document.querySelectorAll('+JSON.stringify(selector)+').length===1 && '+visible(selector)+' && !'+q(selector)+'.disabled && (()=>{const e='+q(selector)+',r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()')
  await host.click(selector)
}
const selected = mode => visible(modal)+' && '+q(select)+'?.value === '+JSON.stringify(mode)+' && '+
  q(modal+' .import-project-path')+'?.textContent === '+JSON.stringify(workspace)+' && '+
  q(modal+' .settings-scroll > p.field-help:not(.import-project)')+'?.textContent === '+JSON.stringify(source)
async function picker() {
  await wait('action',visible(trigger)+' && !'+q(modal))
  // The WebDriver element click may wait for a native dialog. Both promises
  // finish (or fail) before issuing any later action or teardown.
  const outcomes = await Promise.allSettled([click(trigger),input.pick(bound,source)])
  check(outcomes.every(row=>row.status==='fulfilled'),'native-window-guard')
  await wait('picker-path',selected('skip')+' && '+q('#omp-import-title')+'?.textContent === "Import OMP session" && !'+q(submit)+'.disabled')
  r.pickers++
}
async function change(from,to) {
  await wait('mode',selected(from)+' && !'+q(select)+'.disabled')
  for (let i=0;i<4;i++) {
    if (await host.evaluate('document.activeElement === '+q(select))) break
    check(await host.evaluate('!!'+q(modal)+'?.contains(document.activeElement)'), 'mode-focus')
    await input.key(bound,'Tab')
  }
  check(await host.evaluate('document.activeElement === '+q(select)), 'mode-focus')
  await input.key(bound,'Down')
  await wait('mode',selected(to)+' && !'+q(submit)+'.disabled')
}
const toast = (kind,msg) => 'Array.from(document.querySelectorAll(".'+kind+'-toast .toast-message")).some(e=>(e.title||e.textContent)==='+JSON.stringify(msg)+' && e.textContent.startsWith('+JSON.stringify(msg.split('\n')[0])+') && e.getClientRects().length>0)'
async function importOk(mode,expected) {
  await wait('mode',selected(mode))
  await click(submit)
  await wait('success', '!'+q(modal)+' && '+toast('notice',expected)+' && '+noPty)
}
async function locate() {
  const dirs=(await children(file('sessions'))).filter(name=>name!==basename(anchor))
  check(dirs.length===1,'destination-directory')
  projectDir=join(file('sessions'),dirs[0])
  primary=join(projectDir,stem(sourceId)+'.jsonl')
  check((await children(projectDir)).includes(basename(primary)), 'destination-directory')
}
async function inventory(copied,lease) {
  const name=stem(sourceId)
  const expected=[name,name+'.jsonl',...(copied?[name+'-copy-1',name+'-copy-1.jsonl']:[]),
    ...(lease?[name+'.jsonl.omp-desktop.lock']:[])].sort()
  check(JSON.stringify(await children(projectDir))===JSON.stringify(expected),'destination-inventory')
  if (lease) check((await regular(primary+'.omp-desktop.lock')).length===0,'lease-cleanup')
  check(JSON.stringify(await children(file('sessions')))===JSON.stringify([basename(anchor),basename(projectDir)].sort()),'destination-inventory')
}
async function checkImported(path,id) {
  const bytes=await regular(path)
  importedRows(bytes,{...sourceData,id})
  const artifact=await attachmentHash(path)
  check(artifact===d.sourceAttachment,'attachments')
  return [sha(bytes),artifact]
}
async function noTerminal() {
  check(!(await children(root)).some(name=>name.startsWith('terminal-')||name.startsWith('resumed-')),'unexpected-pty')
  r.noPty=true
}
async function removeOwned(p,parent) {
  const meta=await exists(p)
  if (!meta) return
  check(meta.isDirectory() && !meta.isSymbolicLink() && await realpath(p)===p && dirname(p)===parent,'cleanup')
  await rm(p,{recursive:true})
  await absent(p)
}
await absent(receipt)
await persist()
try {
  await seed(); await done('seed')
  current='first-picker'; await open(); await picker(); await done(current)
  current='new'; await importOk('skip',notice(1,0,0)); await locate(); await inventory(false,false)
  ;[d.newJournal,d.newAttachment]=await checkImported(primary,stem(sourceId))
  await sameSource(); await noTerminal(); await done(current)
  current='first-stop'; await stop(); await inventory(false,false)
  check(await hash(primary)===d.newJournal && await attachmentHash(primary)===d.newAttachment,'destination-preserved')
  await done(current)
  // Simulate an existing ACP association only after the original Desktop is gone.
  current='bound-fixture'
  const lines=(await regular(primary)).toString('utf8').split('\n')
  const h=JSON.parse(lines[1]); check(h.id===stem(sourceId)&&!Object.hasOwn(h,'threadId'),'fixture-header')
  h.threadId=destThread; lines[1]=JSON.stringify(h)
  await writeFile(primary,lines.join('\n'),{flag:'w'})
  await writeFile(attachmentPath(primary),'bound destination attachment 653\n',{flag:'w'})
  d.bound=await hash(primary); d.boundAttachment=await attachmentHash(primary)
  check(d.bound!==d.newJournal && d.boundAttachment!==d.sourceAttachment,'fixture-header')
  await sameSource(); await done(current)
  current='second-picker'; await open(); await picker(); await done(current)
  current='update-refused'; await change('skip','update'); await click(submit)
  await wait('refusal',selected('update')+' && !'+q(submit)+'.disabled && '+toast('notice',notice(0,0,1))+' && '+
    toast('error',summary+'\n'+detail)+' && '+noPty)
  await inventory(false,true); d.boundAfterUpdate=await hash(primary); d.boundAttachmentAfterUpdate=await attachmentHash(primary)
  check(d.boundAfterUpdate===d.bound && d.boundAttachmentAfterUpdate===d.boundAttachment,'destination-preserved')
  await sameSource(); await noTerminal(); await done(current)
  current='copy'; await change('update','copy')
  // The actual error is above the modal footer; wait for its normal dismissal
  // rather than send a blocked/duplicate click through the WebView driver.
  await wait('toast-dismissed','!'+toast('notice',notice(0,0,1))+' && !'+toast('error',summary+'\n'+detail))
  await importOk('copy',notice(0,1,0)); await inventory(true,true)
  const copy=join(projectDir,stem(sourceId)+'-copy-1.jsonl')
  ;[d.copyJournal,d.copyAttachment]=await checkImported(copy,stem(sourceId)+'-copy-1')
  d.boundAfterCopy=await hash(primary); d.boundAttachmentAfterCopy=await attachmentHash(primary)
  check(d.boundAfterCopy===d.bound && d.boundAttachmentAfterCopy===d.boundAttachment,'destination-preserved')
  await sameSource(); await noTerminal(); await done(current)
  current='final-stop'; await stop(); await noTerminal(); await sameSource(); await inventory(true,true)
  check(await hash(primary)===d.bound && await attachmentHash(primary)===d.boundAttachment &&
    await hash(copy)===d.copyJournal && await attachmentHash(copy)===d.copyAttachment,'destination-preserved')
  await done(current)
  r.failure=null
} catch {
  r.failure=current
} finally {
  if (host) { try { await stop() } catch { r.cleanupFailure=true } }
  try {
    check(!uncertain,'cleanup')
    if (windows && admittedFolders) {
      await absent(join(home,'.omp')); await absent(join(home,'.codex'))
      if (claimedProfile) await removeOwned(profile,roaming)
      // Local Known Folder was verified absent before any launch; only this
      // exact test app directory is eligible for cleanup.
      if (r.stops>0) await removeOwned(join(local,'com.ompdesk.desktop'),local)
      else await absent(join(local,'com.ompdesk.desktop'))
    }
    if (root) await removeOwned(root,temp)
    r.cleaned=true
  } catch { r.cleanupFailure=true }
  if (r.cleanupFailure || !r.cleaned) r.failure??='cleanup'
  if (r.failure===null) {
    r.stages.push('cleanup'); r.status='passed'
    if (!validSuccess(r,env)) { r.failure='receipt'; r.status='failed' }
  }
  await persist()
  if (r.status!=='passed') process.exitCode=1
  console.log(r.status==='passed'?'Import witness passed.':'Import witness failed; see closed receipt.')
}
