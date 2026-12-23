// Private UNARMED compatibility leg. Not the causal race oracle or a CI workflow.
// Launch only from a separately admitted GitHub-hosted private loopback netns, Xvfb,
// private DBus and reviewed source build. No accounts, network provisioning or installs.
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { lstat, mkdtemp, mkdir, writeFile, readFile, realpath, readlink, readdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { indexBytes, assertPreserved, corroborate } from './journal.mjs'
import { checkBuild, netPair, preAction, postAction, outcome, UID } from './guards.mjs'
const run = promisify(execFile), E=process.env, state={ status:'not-run', scope:'Linux direct fixed compatibility only; no prepaint proof' }
const check=(x,s)=>{if(!x)throw Error(s)}
const safe=async(step, f)=>{state.step=step;return await f()}
const sha=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p)) h.update(b);return h.digest('hex')}
let host, canary, contacts=0
async function imageProcesses(pid, cli) {
  const found = []
  const children=new Set()
  for (const t of await readdir('/proc/'+pid+'/task')) {
    const list=await readFile('/proc/'+pid+'/task/'+t+'/children','utf8').catch(()=> '')
    for (const n of list.split(/\s+/).filter(Boolean)) children.add(n)
  }
  for(const n of children) {
    if(await realpath('/proc/'+n+'/exe').catch(()=>null)!==cli)continue
    const a=(await readFile('/proc/'+n+'/cmdline','utf8').catch(()=> '')).split('\0').filter(Boolean)
    const tty=await readlink('/proc/'+n+'/fd/0').catch(()=>null)
    if(!/^\/dev\/pts\/\d+$/.test(tty??''))continue
    const stat=await readFile('/proc/'+n+'/stat','utf8')
    found.push({pid:Number(n),a,tty,start:stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]})
  }
  return found
}
async function main() {
  await safe('host-admission',async()=>{
    const allowed=new Set(['PATH','HOME','TMPDIR','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','GITHUB_RUN_ID','GITHUB_SHA','MAIN_NETNS','LANG','XDG_RUNTIME_DIR'])
    check(process.platform==='linux' && process.getuid()===UID && process.getgid()===UID &&
      Object.keys(E).every(k=>allowed.has(k)) && E.HOME==='/tmp/private-home' &&
      E.XDG_RUNTIME_DIR==='/tmp/user-runtime' && /^:\d+$/.test(E.DISPLAY??'') &&
      E.DBUS_SESSION_BUS_ADDRESS?.startsWith('unix:path=/tmp/user-runtime/session') &&
      E.XAUTHORITY?.startsWith('/tmp/'),'not admitted private GUI')
    const auth=await realpath(E.XAUTHORITY), as=await lstat(auth)
    check(auth.startsWith('/tmp/') && as.isFile() && as.uid===UID && !(as.mode&0o077),'nonprivate Xauthority')
    netPair(E.MAIN_NETNS,await readlink('/proc/self/ns/net'))
    const names=(await readFile('/proc/net/dev','utf8')).split('\n').slice(2).filter(s=>s.trim()).map(s=>s.split(':')[0].trim())
    const mount=(await readFile('/proc/self/mountinfo','utf8')).split('\n').map(l=>l.split(' '))
    const caseMount=mount.find(a=>a[4]==='/case'), fm=await lstat('/case/build.json')
    const procStatus=await readFile('/proc/self/status','utf8')
    check(caseMount?.[5]?.split(',').includes('ro') && fm.isFile() && fm.uid===0 && !(fm.mode&0o022) &&
      names.length===1 && names[0]==='lo' && /NoNewPrivs:\s+1\b/.test(await readFile('/proc/self/status','utf8')) &&
      ['CapEff','CapPrm','CapAmb','CapInh','CapBnd'].every(k=>new RegExp(k+':\\s+0+\\b').test(procStatus)),'namespace or sealed build missing')
    for(const notMounted of ['/var/run/dbus/system_bus_socket','/run/dbus/system_bus_socket','/home/runner','/github','/run/docker.sock']){
      try{await lstat(notMounted);throw Error('host resource mounted')}catch(e){if(e.code!=='ENOENT')throw e}
    }
  })
  const temp='/tmp',cli='/case/official-omp-v19.8.11',exe='/case/desktop',hostPath='/case/host.mjs'
  await safe('source-assets',async()=>{
    const receipt=JSON.parse(await readFile('/case/build.json','utf8'))
    const actual={cli:await sha(cli),host:await sha(hostPath),desktop:await sha(exe),node:await sha('/case/node')}
    checkBuild(receipt,actual,{run:E.GITHUB_RUN_ID,witness:E.GITHUB_SHA})
    check((await lstat(cli)).size===388119056,'CLI size')
    state.source=receipt.sha;state.tree=receipt.tree;state.cli=actual.cli;state.desktop=actual.desktop
  })
  const {launch,until}=await import(pathToFileURL(hostPath).href)
  const root=await mkdtemp(join(temp,'resume-native-'))
  const home=join(root,'home'), agent=join(home,'.omp/agent'), work=join(home,'workspace'), sessions=join(agent,'sessions')
  const settingsDir=join(root,'config/com.ompdesk.desktop'), sessionDir=join(sessions,'-workspace')
  for(const d of [agent,work,sessionDir,settingsDir,join(root,'run'),join(root,'data'),join(root,'cache'),join(root,'tmp')])await mkdir(d,{recursive:true,mode:0o700})
  canary=createServer(s=>{contacts++;s.destroy()}).listen(0,'127.0.0.1');await once(canary,'listening')
  const models=(await readFile(new URL('./models.yml',import.meta.url),'utf8')).replace('127.0.0.1:1/v1','127.0.0.1:'+canary.address().port+'/v1')
  await writeFile(join(agent,'models.yml'),models,{flag:'wx',mode:0o600})
  const env={PATH:'/usr/bin:/bin',HOME:home,PI_CODING_AGENT_DIR:agent,OMP_EXECUTABLE:cli,OMP_OFFLINE:'1',
    NO_UPDATE_NOTIFIER:'1',XDG_CONFIG_HOME:join(root,'config'),XDG_RUNTIME_DIR:join(root,'run'),
    XDG_CACHE_HOME:join(root,'cache'),XDG_DATA_HOME:join(root,'data'),TMPDIR:join(root,'tmp'),CODEX_HOME:join(root,'codex'),
    DISPLAY:E.DISPLAY,XAUTHORITY:E.XAUTHORITY,DBUS_SESSION_BUS_ADDRESS:E.DBUS_SESSION_BUS_ADDRESS,
    GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'}
  const probe=(args)=>run(cli,args,{cwd:work,env,timeout:30000,maxBuffer:32*1024*1024})
  await safe('official-catalog',async()=>{
    const version=(await probe(['--version'])).stdout.trim()
    check(/\b19\.8\.11\b/.test(version),'unexpected version')
    const found=JSON.parse((await probe(['models','--json','--kind','all'])).stdout).models.filter(x=>x.provider==='dot-witness')
    check(found.length===2 && ['alpha','beta'].every(id=>found.some(x=>x.id===id&&x.selector==='dot-witness/'+id&&x.kind==='chat'&&x.reasoning===true&&JSON.stringify(x.thinking)==='["low","medium","high"]')) && contacts===0,'official catalog/no-contact')
  })
  const id=randomUUID(), timestamp='2026-01-02T03:04:05.000Z', f=join(sessionDir,'2026-01-02T03-04-05-000Z_'+id+'.jsonl')
  const rows=[{type:'session',version:3,id,timestamp,cwd:work,title:'Local direct witness',titleSource:'user'},
    {type:'model_change',id:'ab000001',parentId:null,timestamp,model:'dot-witness/beta',role:'default'},
    {type:'thinking_level_change',id:'ab000002',parentId:'ab000001',timestamp,thinkingLevel:'high',configured:'high'},
    {type:'message',id:'ab000003',parentId:'ab000002',timestamp,message:{role:'user',content:[{type:'text',text:'Saved local marker'}],timestamp:Date.parse(timestamp)}},
    {type:'message',id:'ab000004',parentId:'ab000003',timestamp,message:{role:'assistant',content:[{type:'text',text:'Archived only'}],provider:'dot-witness',model:'beta',api:'openai-completions',stopReason:'stop',timestamp:Date.parse(timestamp),usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}}]
  const bytes=Buffer.from(rows.map(r=>JSON.stringify(r)).join('\n')+'\n'), initial=indexBytes(bytes)
  await writeFile(f,bytes,{flag:'wx',mode:0o600})
  await writeFile(join(settingsDir,'settings.json'),JSON.stringify({ompExecutable:cli,sessionRoot:sessions,lastWorkspace:work,recentWorkspaces:[work],language:'en',railMode:'expanded',desktopTheme:'dark',providerEnv:{}}),{flag:'wx',mode:0o600})
  host=await safe('open-webkit',()=>launch(root,env,exe))
  state.engine=host.engine;state.version=host.version
  const q=s=>'document.querySelector('+JSON.stringify(s)+')'
  const wait=(name,expr)=>until(name,()=>host.evaluate(expr),25000)
  const click=async selector=>{await wait('visible-control',q(selector)+'?.getClientRects().length > 0 && !'+q(selector)+'.disabled');await host.click(selector)}
  const choose=async(selector,value,beforeClick)=>{
    const option=selector+' option[value="'+value+'"]'
    await wait('selectable-value',q(option)+' != null && !'+q(option)+'.disabled && !'+q(selector)+'.disabled')
    if(beforeClick)await beforeClick()
    await host.click(option) // W3C Element Click on a native option; no JS dispatch or direct invoke.
    await wait('selected-value',q(selector)+'.value === '+JSON.stringify(value))
  }
  await safe('transcript-explicit-resume',async()=>{
    await click('.session-item .session-transcript')
    await click('details.transcript-resume-model summary')
    await choose('.transcript-resume-model-content > label:first-of-type select','dot-witness/alpha')
    await choose('.transcript-resume-effort select','medium')
    // Read-only event listeners on the official event plugin; never trigger a product operation.
    // This supplementary listener does not prove ordering relative to App's own handler.
    check(await host.evaluate(`(async()=>{const t=window.__TAURI_INTERNALS__; if(!t?.transformCallback||window.__ownedResumeRows)return false;
      const rows=[];Object.defineProperty(window,'__ownedResumeRows',{value:rows});
      const handler=t.transformCallback(({payload:e})=>{if(!['modelChange','thinkingLevelChange'].includes(e?.kind))return;
        if(rows.length>=64){rows[63]={overflow:true};return}
        rows.push({kind:e.kind,terminalId:e.terminalId,toolApprovalScope:e.toolApprovalScope,selectorThrough:e.selectorThrough,
          selectorGeneration:e.selectorGeneration??0,model:e.model,modelRole:e.modelRole,thinkingLevel:e.thinkingLevel,configuredThinkingLevel:e.configuredThinkingLevel})});
      await t.invoke('plugin:event|listen',{event:'pty-runtime',target:{kind:'Any'},handler});return true})()`),'passive-listen')
    await click('.transcript-resume-model-content button')
  })
  const exact=['--cwd',work,'--resume',f,'--model','dot-witness/alpha','--thinking','medium']
  const own=await safe('owned-live-pty',()=>until('owned-pty',async()=>{
    const a=await imageProcesses(host.pid,cli);if(!a.length)return false
    check(a.length===1 && JSON.stringify(a[0].a.slice(1))===JSON.stringify(exact),'unexpected PTY argv');return a[0]
  },30000))
  const termId=await safe('bind-linux-tty',async()=>{
    // Read only the fixture-owned, PID-verified child; never read host/user environments.
    const raw=await readFile('/proc/'+own.pid+'/environ')
    const name=raw.toString('utf8').split('\0').find(v=>v.startsWith('TERM_SESSION_ID='))?.slice(16)
    check(/^terminal-[0-9]+-[0-9]+$/.test(name??'')&&name.startsWith('terminal-'+host.pid+'-'),'PTY-to-tab identity');return name
  })
  const pair=(m,e)=>q('.session-model-select')+'?.value === '+JSON.stringify(m)+' && '+q('.session-thinking-select')+'?.value === '+JSON.stringify(e)+' && !'+q('.session-thinking-select')+'.disabled'
  const checkPid=async()=>{const now=await imageProcesses(host.pid,cli);check(now.length===1 && now[0].pid===own.pid && now[0].start===own.start && now[0].tty===own.tty,'unexpected interactive process')}
  let baseline
  await safe('fresh-official-pair',async()=>{
    // Never submit an inference prompt; the instrument accepts only these local slash commands.
    await wait('owned-single-tab',"document.querySelectorAll('.terminal-tab').length===1")
    await click('.terminal-pane.is-active .xterm-screen')
    await wait('actual-terminal-focus',"document.hasFocus() && document.activeElement?.classList.contains('xterm-helper-textarea')")
    const snap=await readFile(f);baseline={...indexBytes(snap),bytes:snap};assertPreserved(initial,baseline)
    check(baseline.header.id===id,'unexpected bound header')
    await host.text('/model dot-witness/alpha:low');await host.key('Enter')
    await wait('actual-alpha-low',pair('dot-witness/alpha','low'));await checkPid()
  })
  const trace=await host.evaluate('window.__ownedResumeRows.slice()'), before=await readFile(f), idx=indexBytes(before)
  const rm=trace.find(x=>x.terminalId===termId&&x.kind==='modelChange'&&x.model==='dot-witness/alpha'&&x.selectorThrough>baseline.end)
  const re=trace.find(x=>x.terminalId===termId&&x.kind==='thinkingLevelChange'&&x.thinkingLevel==='low'&&x.selectorThrough>rm?.selectorThrough)
  check(rm&&re && !trace.some(x=>x.overflow),'missing real selector receipts')
  const bound={terminalId:termId,journalId:id,generation:0,scope:rm.toolApprovalScope,after:baseline.end}
  check(idx.header.id===id && before.subarray(0,baseline.end).equals(baseline.bytes),'journal rewrite')
  state.freshModel=corroborate(idx,rm,bound);state.freshEffort=corroborate(idx,re,{...bound,after:rm.selectorThrough});assertPreserved(initial,idx)
  await safe('current-relative-effort',async()=>{
    let preBytes, floor
    await choose('.session-thinking-select','medium',async()=>{
      await wait('pre-input-rendered-low',pair('dot-witness/alpha','low'))
      preBytes=await readFile(f);floor=preAction(preBytes,before,re,rm,bound)
    })
    const later=await until('native-relative-effect',async()=>{
      const rows=await host.evaluate('window.__ownedResumeRows.slice()')
      check(!rows.some(x=>x.overflow),'overflow')
      const matches=rows.filter(x=>x.kind==='thinkingLevelChange'&&x.terminalId===termId&&x.selectorThrough>floor&&x.thinkingLevel==='medium')
      if(!matches.length)return false;check(matches.length===1,'duplicate effort receipt');return matches[0]
    },25000)
    await wait('confirmed-result',pair('dot-witness/alpha','medium'))
    const finalBytes=await readFile(f);const final=indexBytes(finalBytes);const receipt=postAction(finalBytes,preBytes,later,bound)
    assertPreserved(initial,final);await checkPid()
    check(await host.evaluate("document.querySelectorAll('.terminal-tab').length===1")&&contacts===0,'UI/canary')
    state.finalEffort=receipt
  })
  state.note='Direct A/PID/tty sampled; file bytes and agreeing watcher scopes; no independent start scope ACK, causal IPC, transient PID, B, pin, or prepaint proof'
}
let done=false, stopped=true, closed=true
async function deadline(action,ms){
  let timer
  try{return await Promise.race([action(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('cleanup deadline')),ms);timer.unref()})])}
  finally{clearTimeout(timer)}
}
try{await main();done=true}catch{done=false}
finally{
  if(host)try{
    await deadline(()=>host.stop(),12000)
    const p=await realpath('/proc/'+host.pid+'/exe').catch(e=>{if(e.code==='ENOENT')return null;throw e})
    check(p!=='/case/desktop','desktop survived stop')
  }catch{stopped=false}
  if(canary)try{
    await deadline(async()=>{await delay(200);const ended=once(canary,'close');canary.close();await ended},3000)
  }catch{closed=false}
  // Outer must independently check the whole isolated service cgroup before publishing this result.
  state.status=outcome(done,stopped,closed,contacts)
  if(!stopped||!closed)state.cleanup='failed'
  state.fixtureProviderConnections=contacts;process.exitCode=state.status==='direct-compatibility-observed'?0:1
  process.stdout.write(JSON.stringify(state)+'\n')
}
