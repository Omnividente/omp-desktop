// Unarmed witness. Bind exact H/tree/PR/ref only after independent source acceptance.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync,spawnSync} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {mkdir,mkdtemp,lstat,readFile,readdir,realpath,rename,writeFile} from 'node:fs/promises'
import {join,relative,isAbsolute,sep,basename} from 'node:path'
import {launch,ps,until,windows} from './delegated-host.mjs'
import {makeFixture,expected,locale,title} from './delegated-fixture.mjs'
const H='d7cc4939c91fb5c6847b2fc927eff3655ad3bb6a',T='87818803af8ee36190c34813a8aa2ba9a23fc880',BR='refs/heads/dot/proof-saved-delegated-history-native-r3-once',e=process.env
const checked=(b,c)=>{if(!b)throw Error(c)},sha=b=>createHash('sha256').update(b).digest('hex')
const git=(cwd,...a)=>execFileSync('git',['-C',cwd,...a],{encoding:'utf8'}).trim()
checked(e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_ACTIONS==='true'&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_REF===BR&&e.GITHUB_RUN_ATTEMPT==='1'&&e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_ARCH==='X64'&&/^[a-f0-9]{40}$/.test(H)&&/^[a-f0-9]{40}$/.test(T)&&(windows?e.RUNNER_OS==='Windows':e.RUNNER_OS==='Linux'&&/^:\d+$/.test(e.DISPLAY||'')),'hosted-only')
const temp=await realpath(e.RUNNER_TEMP),out=join(temp,'native-evidence')
const result={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,status:'running',fixtureFormat:'native-v19.8.14-synthetic',receiver:'metadata-only-compat-19.8.13',locales:[],screenshots:[]}
let phase='identity',host,root,ctl,receiver,exe,settings,settingsBaseline,settingsBytes,appEnv,ordinaryProtectedPaths=[],current,f
const p=n=>join(root,n),write=(path,v)=>writeFile(path,v,{flag:'wx',mode:0o600})
const hashFile=async path=>{const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex')}
const checkpoint=async()=>{const dest=join(out,'delegated-history.json'),tmp=dest+'.new';await writeFile(tmp,JSON.stringify({...result,phase},null,2));await rename(tmp,dest)}
async function partition(s){phase=current?current.lang+':'+s:s;await checkpoint()}
const absent=async q=>{try{await lstat(q)}catch(x){if(x.code==='ENOENT')return;throw x}throw Error('unexpected-file')}
const keyPath=s=>windows?s.replaceAll('\\','/').toLowerCase():s
const q=s=>'document.querySelector('+JSON.stringify(s)+')',count=s=>'document.querySelectorAll('+JSON.stringify(s)+').length',visible=s=>q(s)+'?.getClientRects().length>0',wait=(n,x)=>until(n,()=>host.evaluate(x)),one=s=>count(s)+'===1 && '+visible(s),focused=s=>'document.hasFocus() && document.activeElement==='+q(s)
async function click(s){await wait('action-ready',one(s)+' && !'+q(s)+'.disabled');await host.click(s)}
const ownedInside=(parent,path)=>{const r=relative(parent,path);return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)}
async function ownDir(path){
 checked(ownedInside(root,path),"fixture-dir-scope");const st=await lstat(path)
 checked(st.isDirectory()&&!st.isSymbolicLink()&&keyPath(await realpath(path))===keyPath(path),"fixture-dir-identity")
 const value=Buffer.from(path).toString("base64")
 checked(ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){'link'}else{'plain'}")==="plain","fixture-dir-reparse")
}
async function checkOrdinary(){for(const path of ordinaryProtectedPaths)await absent(path)}
function boundedChild(file,args,env){
 const max=4096,x=spawnSync(file,args,{cwd:root,env,stdio:["ignore","pipe","pipe"],windowsHide:true,maxBuffer:max,timeout:30000})
 const outcome=x.error?(x.error.code==="ETIMEDOUT"?"timeout":x.error.code==="ENOBUFS"?"output-limit":"spawn-error"):x.signal!==null?"signaled":x.status===0?"exited":"nonzero"
 return {x,receipt:{outcome,exitCode:Number.isSafeInteger(x.status)&&x.status>=0&&x.status<=255?x.status:null,stdoutBytes:Buffer.isBuffer(x.stdout)?Math.min(x.stdout.length,max+1):null,stderrBytes:Buffer.isBuffer(x.stderr)?Math.min(x.stderr.length,max+1):null}}
}
function validateKnownFolders(value){
 const keys=(obj,expected)=>obj!==null&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).sort().join("|")===expected.slice().sort().join("|")
 const fixture={hresult:0,pathClass:"fixture-expected",exists:true,reparse:false},ordinary={hresult:0,pathClass:"ordinary-host",exists:true,reparse:null}
 checked(keys(value,["roaming","local","profile"]),"known-folder-shape")
 const out={}
 for(const name of ["roaming","local","profile"]){
  const pair=value[name];checked(keys(pair,["verified","dontVerify"]),"known-folder-shape")
  for(const sample of [pair.verified,pair.dontVerify]){
   checked(keys(sample,Object.keys(fixture)),"known-folder-shape")
   if(name==="profile"&&sample.pathClass==="ordinary-host")assert.deepEqual(sample,ordinary)
   else assert.deepEqual(sample,fixture)
  }
  assert.deepEqual(pair.verified,pair.dontVerify);out[name]={verified:{...pair.verified},dontVerify:{...pair.dontVerify}}
 }
 return out
}
async function windowsFixtureConfig(f){
 ordinaryProtectedPaths=[join(f.Roaming,"com.ompdesk.desktop"),join(f.Local,"com.ompdesk.desktop"),join(f.Home,".omp"),join(f.Home,".codex")]
 await checkOrdinary()
 const home=p("home"),match=home.match(/^([A-Za-z]:)(\\.*)$/);checked(match,"fixture-home")
 const appData=join(home,"AppData"),roaming=join(appData,"Roaming"),local=join(appData,"Local")
 await ownDir(home);await absent(appData)
 await mkdir(appData,{mode:0o700});await ownDir(appData)
 for(const dir of [roaming,local]){await absent(dir);await mkdir(dir,{mode:0o700});await ownDir(dir)}
 Object.assign(appEnv,{HOME:home,USERPROFILE:home,HOMEDRIVE:match[1],HOMEPATH:match[2],APPDATA:roaming,LOCALAPPDATA:local})
 // Byte-identical W1a C# resolver; compile under separate disposable HOME
 // so neither ordinary host nor the actual fixture profile receives compiler files.
 await partition("windows-folder-compiler");current.knownFolders={}
 const compilerHome=p("compiler-home"),cm=compilerHome.match(/^([A-Za-z]:)(\\.*)$/);checked(cm,"compiler-home")
 const compilerRoaming=join(compilerHome,"AppData","Roaming"),compilerLocal=join(compilerHome,"AppData","Local")
 await absent(compilerHome);await mkdir(compilerRoaming,{recursive:true,mode:0o700});await mkdir(compilerLocal,{mode:0o700})
 for(const dir of [compilerHome,join(compilerHome,"AppData"),compilerRoaming,compilerLocal])await ownDir(dir)
 const csc=join(e.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),probe=p("delegated-known-folder-probe.exe"),source=await realpath(".github/scripts/native-smoke/delegated-known-folder-probe.cs")
 checked((await lstat(csc)).isFile(),"known-folder-compiler");await absent(probe)
 const compilerEnv={...appEnv,HOME:compilerHome,USERPROFILE:compilerHome,HOMEDRIVE:cm[1],HOMEPATH:cm[2],APPDATA:compilerRoaming,LOCALAPPDATA:compilerLocal}
 const compile=boundedChild(csc,["/nologo","/target:exe","/platform:x64","/out:"+probe,source],compilerEnv)
 current.knownFolders.compiler=compile.receipt;await checkpoint()
 checked(compile.receipt.outcome==="exited"&&compile.receipt.exitCode===0&&compile.receipt.stderrBytes===0&&(await lstat(probe)).isFile(),"known-folder-compiler")
 for(const dir of [home,appData,roaming,local])await ownDir(dir)
 await checkOrdinary()
 // Only use our locally constructed Roaming path IF this fresh child under
 // the exact Desktop launch environment proves both flags0 and DONT_VERIFY.
 // Profile KnownFolder may remain ordinary host: no global redirect claim.
 await partition("windows-folder-resolver")
 const resolver=boundedChild(probe,[root,home,f.Roaming,f.Local,f.Home],appEnv)
 current.knownFolders.resolver=resolver.receipt;await checkpoint()
 checked(resolver.receipt.outcome==="exited"&&resolver.receipt.exitCode===0&&resolver.receipt.stderrBytes===0,"known-folder-resolver")
 current.knownFolders.folders=validateKnownFolders(JSON.parse(resolver.x.stdout.toString("utf8")));await checkpoint()
 await checkOrdinary();return roaming
}
async function seed(lang,theme){
 root=await realpath(await mkdtemp(join(temp,'delegated-history-')));ctl=p('control');f=await makeFixture(root);current.fixtureBefore=f.baseline
 for(const n of ['agent','home','tmp','config','data','cache','codex','control'])await mkdir(p(n),{mode:0o700})
 const keys=windows?'SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH':'DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME'
 appEnv={...Object.fromEntries(keys.split(' ').filter(k=>e[k]).map(k=>[k,e[k]])),PATH:windows?e.SystemRoot+'\\System32;'+e.SystemRoot:'/usr/bin:/bin',HOME:p('home'),TEMP:p('tmp'),TMP:p('tmp'),TMPDIR:p('tmp'),PI_CODING_AGENT_DIR:p('agent'),CODEX_HOME:p('codex'),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost'}
 let config=p('config')
 if(windows){
  const known=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'not interactive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData'); Home=[Environment]::GetFolderPath('UserProfile'); Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"))
  checked(Object.keys(known).sort().join('|')==='Home|Local|Roaming'&&['Home','Local','Roaming'].every(k=>typeof known[k]==='string'&&isAbsolute(known[k]))&&known.Home===e.USERPROFILE&&known.Local===e.LOCALAPPDATA&&known.Roaming===e.APPDATA,'known-folders')
  config=await windowsFixtureConfig(known)
 }else{checked(typeof e.HOME==='string'&&isAbsolute(e.HOME),'host-home');ordinaryProtectedPaths=[join(e.HOME,'.omp'),join(e.HOME,'.codex'),join(e.XDG_CONFIG_HOME||join(e.HOME,'.config'),'com.ompdesk.desktop')];Object.assign(appEnv,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p('data'),XDG_CACHE_HOME:p('cache'),XDG_RUNTIME_DIR:p('tmp'),GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'})}
 await checkOrdinary();await partition('fixture-settings')
 const app=join(config,'com.ompdesk.desktop');await absent(app);await mkdir(app,{mode:0o700});if(windows)await ownDir(app);settings=join(app,'settings.json')
 // AppSettings exact persisted fields at prospective T, no legacy secrets or pin migration.
 settingsBaseline={ompExecutable:receiver,sessionRoot:f.sessions,lastWorkspace:f.workspace,recentWorkspaces:[f.workspace],favoriteWorkspaces:[],workspaceNames:{},workspaceGroups:{},hiddenWorkspaces:[f.hidden],sessionTitlePins:{},primaryProviderPins:[],proxyProviders:[],railMode:'expanded',desktopTheme:theme,desktopUpdatePrereleases:false,completedAnswersExpandFill:false,language:lang,appFontFamily:'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',appFontSize:16,terminalFontFamily:'"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace',terminalFontSize:17,providerEnvKeys:[]}
 settingsBytes=null;await write(settings,JSON.stringify(settingsBaseline)+'\n')
}
async function checkFixture(){const v=await f.verify();assert.deepEqual(await readdir(f.workspace),[]);assert.deepEqual(await readdir(f.hidden),[]);if(windows){const foreign=p('foreign'),nested=join(f.artifacts,'Agent16'),paths=[root,f.workspace,f.hidden,f.sessions,f.parent,f.artifacts,foreign,join(foreign,basename(f.parent)),join(foreign,'ZAlias.jsonl'),nested,join(nested,'Nested.jsonl'),...expected.agents.map(n=>join(f.artifacts,n+'.jsonl')),...['ZHidden.jsonl','ZForeign.jsonl','ZAlias.jsonl','__advisor.jsonl','Archived.jsonl.gz'].map(n=>join(f.artifacts,n))];const enc=Buffer.from(JSON.stringify(paths)).toString('base64');checked(ps("$paths=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+enc+"'))); foreach($path in $paths){if(([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'reparse'}}; 'plain'")=== 'plain','fixture-reparse')}return v}
async function checkSettings(){const bytes=await readFile(settings);assert.deepEqual(JSON.parse(bytes.toString('utf8')),settingsBaseline);if(settingsBytes)assert.deepEqual(bytes,settingsBytes);else settingsBytes=bytes;return sha(bytes)}
const permitted=['version','config','config-path','config-text','model-refresh','models','usage','update','agents-unpack'],required=permitted.filter(n=>n!=='models')
async function metadata(partial=false){
 const names=await readdir(ctl),denied=names.filter(x=>x.startsWith('denied-'))
 if(denied.length){const kinds=['unknown-metadata','config-path','config-text-env','unpack-target','pty-forbidden'],reasons={};for(const n of denied.slice(0,16)){const path=join(ctl,n),s=await lstat(path);const reason=s.isFile()&&s.size<=64?await readFile(path,'utf8'):'';const tag=kinds.includes(reason)?reason:'unclassified';reasons[tag]=(reasons[tag]??0)+1}current.denials={total:denied.length,reasons};throw Error('receiver-denied')}
 checked(names.every(n=>n==='metadata'),'receiver-extra-marker')
 if(!names.length&&partial)return false
 const raw=await readFile(join(ctl,'metadata'),'utf8');if(partial&&!raw.endsWith('\n'))return false
 checked(raw.length<=4096&&raw.endsWith('\n'),'metadata-format');const calls=raw.slice(0,-1).split('\n');checked(calls.every(n=>permitted.includes(n)),'metadata-kind')
 return Object.fromEntries([...new Set(calls)].sort().map(k=>[k,calls.filter(n=>n===k).length]))
}
async function noTerminal(){checked(await host.evaluate(count('.terminal-tab')+'===0 && '+count('.terminal-pane')+'===0'),'unexpected-terminal');await metadata(true)}
async function ownedReceiverCount(){
 if(windows){const value=Buffer.from(receiver).toString('base64'),n=ps("$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+value+"')); @(Get-CimInstance Win32_Process -Filter \"Name = 'receiver.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $p }).Count");checked(/^\d+$/.test(n),'receiver-process-count');return Number(n)}
 let n=0;for(const name of await readdir('/proc'))if(/^\d+$/.test(name)){try{if(await realpath('/proc/'+name+'/exe')===receiver)n++}catch(x){if(!['ENOENT','EACCES','EPERM'].includes(x.code))throw x}}return n
}
async function installObserve(){await host.evaluate(`(()=>{window.__delegatedKeys=[];document.addEventListener('keydown',ev=>{window.__delegatedKeys.push({key:['Tab','Enter','Escape','PageDown'].includes(ev.key)?ev.key:'other',trusted:ev.isTrusted,repeat:ev.repeat,shift:ev.shiftKey,ctrl:ev.ctrlKey,alt:ev.altKey,meta:ev.metaKey,focused:document.hasFocus()&&document.activeElement===ev.target})},true);return true})()`)}
async function key(k){
 const before=await host.evaluate('window.__delegatedKeys.length');await host.key(k)
 const events=await until('trusted-key-event',async()=>{const list=await host.evaluate('window.__delegatedKeys.slice('+before+')');return list.length?list:false})
 assert.deepEqual(events,[{key:k,trusted:true,repeat:false,shift:false,ctrl:false,alt:false,meta:false,focused:true}]);current.keys[k]=(current.keys[k]??0)+1
}
async function tabTo(selector,max=24){for(let i=0;i<max;i++){if(await host.evaluate(focused(selector)))return i;await key('Tab')}checked(await host.evaluate(focused(selector)),'tab-focus');return max}
const panel='.delegated-history-panel',list=panel+' .recorded-files-content:not(.delegated-history-detail)',detail=panel+' .delegated-history-detail',row=i=>list+' .delegated-history-list > li:nth-child('+i+') > button',last=row(16),back=detail+' .delegated-history-toolbar button',heading=detail+' h3',parent='.transcript-panel',parentScroll=parent+' .transcript-scroll',parentTitle=parent+' #transcript-title'
const triggerFor=l=>parent+' .transcript-header-actions button[aria-label='+JSON.stringify(l.title)+']'
const refreshFor=l=>list+' .delegated-history-toolbar button[aria-label='+JSON.stringify(l.refresh)+']'
const scrollOf=s=>q(s)+'.scrollTop'
async function stableParent(){let before;return until('parent-scroll-settled',async()=>{const v=await host.evaluate(`(()=>{const e=document.querySelector('${parentScroll}');return {top:e.scrollTop,height:e.clientHeight,width:e.clientWidth}})()`);const same=before&&v.top===before.top&&v.height===before.height&&v.width===before.width;before=v;return same?{...v}:false})}
async function checkParent(stage,baseline){const top=await host.evaluate(scrollOf(parentScroll));current.parentChecks[stage]=top;checked(top===baseline,'parent-scroll-changed')}
async function assertList(l){
 await wait('saved-subagents-list',one(panel)+' && '+count(list+' .delegated-history-list button')+'===16')
 const value=await host.evaluate(`(()=>{const p=document.querySelector('${panel}'),r=p.querySelector('${list.replace(panel+' ','')}');const b=[...r.querySelectorAll('.delegated-history-list button')];return {modal:p.getAttribute('aria-modal'),role:p.getAttribute('role'),heading:p.querySelector('h2').textContent,region:r.getAttribute('aria-label'),roleRegion:r.getAttribute('role'),names:b.map(n=>n.querySelector('.side-question-heading').textContent),labels:b.map(n=>n.getAttribute('aria-label')),statuses:[...r.querySelectorAll('[role=status]')].map(n=>n.textContent),forbidden:/DENY_|ZHidden|ZForeign|ZAlias|__advisor|Archived|Nested|Synthetic sibling|Проверка/.test(r.textContent)}})()`)
 assert.deepEqual(value,{modal:'true',role:'dialog',heading:l.title,region:l.list,roleRegion:'region',names:expected.agents,labels:expected.agents.map(n=>l.read.replace('Agent16',n)),statuses:[l.skipped],forbidden:false});await noTerminal();return {count:value.names.length,skipped:Number(value.statuses[0].match(/\d+/)[0])}
}
async function openList(l){await click(triggerFor(l));const v=await assertList(l);await wait('list-panel-focus',focused(panel));return v}
async function rowGeometry(){return host.evaluate(`(()=>{const e=document.querySelector('${last}'),p=document.querySelector('${list}');if(!e||!p)return null;const r=e.getBoundingClientRect(),q=p.getBoundingClientRect(),t=q.top+p.clientTop,b=t+p.clientHeight,left=q.left+p.clientLeft,s=getComputedStyle(e);return {active:document.hasFocus()&&document.activeElement===e,scrollTop:p.scrollTop,clientHeight:p.clientHeight,scrollHeight:p.scrollHeight,visible:r.left>=left-1&&r.right<=left+p.clientWidth+1&&r.top>=t-1&&r.bottom<=b+1,top:r.top-t,bottom:b-r.bottom,width:s.outlineWidth,style:s.outlineStyle,offset:s.outlineOffset,horizontal:p.scrollWidth<=p.clientWidth+1,hit:e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}})()`)}
function validateRow(v){checked(v&&v.active&&v.scrollTop>0&&v.scrollHeight>v.clientHeight&&v.visible&&v.horizontal&&v.hit&&v.width==='2px'&&v.style==='solid'&&v.offset==='-2px','row-focus-geometry')}
async function details(l,name,messages,statuses=[],save='detail'){
 await wait('saved-dialogue',one(detail)+' && '+q(heading)+'.textContent==='+JSON.stringify(name)+' && '+count(detail+' .delegated-history-message')+'==='+messages.length)
 const v=await host.evaluate(`(()=>{const p=document.querySelector('${panel}'),d=p.querySelector('.delegated-history-detail');return {heading:d.querySelector('h3').textContent,focused:document.hasFocus()&&document.activeElement===d.querySelector('h3'),messages:[...d.querySelectorAll('.delegated-history-message')].map(a=>({role:a.querySelector('h4').textContent,text:a.querySelector('.side-question-text').textContent})),statuses:[...d.querySelectorAll('[role=status]')].map(n=>n.textContent),alerts:d.querySelectorAll('[role=alert]').length,forbidden:/DENY_|Synthetic sibling/.test(d.textContent),activeContent:!!d.querySelector('a,img,b,iframe,input,textarea'),buttons:p.querySelectorAll('button').length,rendered:[...d.querySelectorAll('.side-question-text')].every(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),b=d.getBoundingClientRect();return e.getClientRects().length>0&&s.visibility==='visible'&&s.display!=='none'&&r.width>0&&r.height>0&&r.bottom>b.top&&r.top<b.bottom&&r.right>b.left&&r.left<b.right})}})()`)
 const expectedValue={heading:name,focused:true,messages,statuses,alerts:0,forbidden:false,activeContent:false,buttons:2,rendered:true}
 current[save]={count:v.messages.length,exact:false,digest:sha(JSON.stringify(v.messages.map(m=>({role:m.role,text:m.text})))),focused:v.focused,privateAbsent:!v.forbidden,inert:!v.activeContent,rendered:v.rendered}
 assert.deepEqual(v,expectedValue);current[save].exact=true;await noTerminal()
}
async function backTo(l,selector){checked(await tabTo(back,3)>0,'back-traversal');await wait('back-focus',focused(back));await key('Enter');await assertList(l);await wait('restored-row',focused(selector))}
async function denied(l){await wait('stale-dialogue',one(detail+' [role=alert]')+' && '+q(detail+' [role=alert]')+'.textContent==='+JSON.stringify(l.unavailable)+' && '+count(detail+' .delegated-history-message')+'===0');await noTerminal()}
async function beginStaleWatch(){await host.evaluate(`(()=>{const selector='${panel} .delegated-history-message';window.__staleSeen=false;const mark=n=>{if(n instanceof Element&&(n.matches(selector)||n.matches('.delegated-history-message')||n.querySelector('.delegated-history-message')))window.__staleSeen=true};window.__staleObserver=new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)mark(n);if(document.querySelector(selector))window.__staleSeen=true});window.__staleObserver.observe(document.body,{childList:true,subtree:true});return true})()`)}
async function finishStaleWatch(){checked(await host.evaluate(`(()=>{window.__staleObserver.disconnect();return !window.__staleSeen && !document.querySelector('${panel} .delegated-history-message')})()`),'stale-data-visible')}
async function capture(tag){await wait('owned-frame','document.querySelector(".app-shell")!==null && location.hostname==='+(windows?'"tauri.localhost"':'"localhost"'));const b=await host.screenshot();checked(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a','screenshot');const name=current.lang+'-'+tag+'.png';await write(join(out,name),b);result.screenshots.push(name)}
const startupLabels={en:['Loading OMP configuration…','Could not load OMP configuration'],ru:['Загружаем конфигурацию OMP…','Не удалось загрузить конфигурацию OMP'],zh:['正在加载 OMP 配置…','无法加载 OMP 配置']}
async function route(lang,theme){
 current={lang,theme,keys:{},parentChecks:{},status:'running'};result.locales.push(current);ordinaryProtectedPaths=[];settingsBytes=null
 await partition('fixture');await seed(lang,theme);await partition('native-launch');host=await launch(root,appEnv,exe);Object.assign(current,{engine:host.engine,engineVersion:host.version,desktopPid:host.pid});await host.resize(1180,820)
 const l=locale[lang],sessionRow='.session-item:has(.session-select[aria-label='+JSON.stringify(title)+'])';await partition('startup-metadata');await wait('native-ready',one(sessionRow+' .session-select')+' && '+one('.runtime-pill.is-ready')+' && document.documentElement.dataset.desktopTheme==='+ (theme==='system'?"(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')":JSON.stringify(theme)));current.metadataBefore=await until('startup-metadata',async()=>{const m=await metadata(true);if(!m||!required.every(k=>(m[k]??0)>=1))return false;return await host.evaluate('!Array.from(document.querySelectorAll(".app-notices .app-notice-text strong")).some(n=>'+JSON.stringify(startupLabels[lang])+'.includes(n.textContent.trim()))')&&m},25000)
 current.appliedTheme=await host.evaluate('document.documentElement.dataset.desktopTheme');await noTerminal();await partition('startup-settings');current.settingsBefore=await checkSettings();assert.deepEqual(await checkFixture(),current.fixtureBefore);await installObserve()
 await partition('parent-history');checked(await host.evaluate(count('.session-select')+'===1'),'ordinary-session-count');await click(sessionRow+' .session-transcript');await wait('parent-history',one(parentTitle)+' && '+q(parentTitle)+'.textContent==='+JSON.stringify(title)+' && '+one(parentScroll)+' && '+visible(parent+' .transcript-entry')+' && '+one(triggerFor(l)));await noTerminal()
 if(await host.evaluate(scrollOf(parentScroll))===0){await tabTo(parentScroll,48);await key('PageDown');await wait('parent-scroll',scrollOf(parentScroll)+'>0')}
 current.parentScroll=(await stableParent()).top;checked(current.parentScroll>0,'parent-scroll');await partition('list');current.list=await openList(l);await checkParent('list',current.parentScroll)
 await partition('row16-keyboard');current.rowTabs=await tabTo(last);checked(current.rowTabs>=16,'row16-traversal');current.before=await rowGeometry();validateRow(current.before);await checkParent('row',current.parentScroll)
 const normal=[{role:l.user,text:expected.user},{role:l.assistant,text:expected.assistant}];await partition('detail');await key('Enter');await details(l,'Agent16',normal);await capture('detail');await checkParent('detail',current.parentScroll)
 await partition('back-row16');await backTo(l,last);current.afterBack=await rowGeometry();validateRow(current.afterBack);checked(current.afterBack.scrollTop===current.before.scrollTop&&current.afterBack.clientHeight===current.before.clientHeight ,'back-scroll-restoration');await checkParent('back',current.parentScroll)
 await partition('resize-escape');await key('Enter');await details(l,'Agent16',normal,[],'detailAgain');const size=current.windowBeforeResize=await host.evaluate('({width:innerWidth,height:innerHeight})');await host.resize(1180,700);current.resized=await until('actual-resize',async()=>{const v=await host.evaluate('({width:innerWidth,height:innerHeight})');return v.width===size.width&&v.height<=size.height-60?v:false});current.parentAfterResize=(await stableParent()).top;await key('Escape');await assertList(l);await wait('escape-row-focus',focused(last));current.afterEscape=await rowGeometry();validateRow(current.afterEscape);checked(current.afterEscape.clientHeight<current.afterBack.clientHeight ,'escape-scroll-restoration');await checkParent('escape',current.parentAfterResize);await capture('row16');await key('Escape');await wait('outer-trigger-focus',count(panel)+'===0 && '+focused(triggerFor(l)));await checkParent('outer',current.parentAfterResize);current.outerFocus=true;await noTerminal()
 if(lang==='en'){
  await partition('bounded-tail');await openList(l);await click(row(1));await details(l,'Agent01',[{role:l.assistant,text:expected.bounded}],[l.earlier,l.partial],'bounded');await backTo(l,row(1))
  await partition('stale-child');await beginStaleWatch();await f.appendChild();await assertList(l);await click(last);await denied(l);await finishStaleWatch();current.staleChild=true;await backTo(l,last)
  await partition('refresh-child');await click(refreshFor(l));await assertList(l);await click(last);await details(l,'Agent16',[...normal,{role:l.assistant,text:expected.newer}],[],'refreshed');await backTo(l,last)
  await partition('stale-parent');await beginStaleWatch();await f.appendParent();const oldStillVisible=await host.evaluate(one(last));if(oldStillVisible){
   // A parent watcher may safely close the old panel before the click arrives.
   try{await host.click(last)}catch(err){if(await host.evaluate(count(panel)+'!==0'))throw err}
   current.staleParent=await until('stale-parent-refused',async()=>{if(await host.evaluate(count(panel)+'===0'))return 'ui-invalidated';const a=await host.evaluate(one(detail+' [role=alert]')+' && '+q(detail+' [role=alert]')+'.textContent==='+JSON.stringify(l.unavailable)+' && '+count(detail+' .delegated-history-message')+'===0');return a?'unavailable':false})
   }else{checked(await host.evaluate(count(panel)+'===0'),'stale-parent-state');current.staleParent='ui-invalidated'}
  await finishStaleWatch();current.staleParentNoData=true;await noTerminal()
 }
 await partition('settings-files');current.fixtureAfter=await checkFixture();assert.equal(current.fixtureAfter.files,current.fixtureBefore.files);checked(current.fixtureAfter.childAppend===(lang==='en')&&current.fixtureAfter.parentAppend===(lang==='en'),'fixture-mutations');if(lang!=='en')assert.deepEqual(current.fixtureBefore,current.fixtureAfter);current.settingsAfter=await checkSettings();assert.equal(current.settingsBefore,current.settingsAfter);await noTerminal()
 await partition('cleanup');await host.stop();host=null;await until('metadata-exit',async()=>await ownedReceiverCount()===0);current.metadataAfter=await metadata();checked(required.every(k=>current.metadataAfter[k]>=current.metadataBefore[k]),'metadata-completion');assert.deepEqual(await checkFixture(),current.fixtureAfter);assert.equal(await checkSettings(),current.settingsBefore);await checkOrdinary();current.ordinaryPathsAbsent=true;current.cleanup=true;current.status='passed';await partition('complete')
}
try{
 await checkpoint();checked(e.SOURCE_SHA===H&&git('.','rev-parse','HEAD')===e.GITHUB_SHA&&git('.','show','-s','--format=%P','HEAD')===H&&git('product','rev-parse','HEAD')===H&&git('product','rev-parse','HEAD^{tree}')===T&&!git('product','status','--porcelain','--untracked-files=no'),'revision')
 receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'));exe=await realpath(join('product','src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop'));result.desktop=await hashFile(exe);result.receiverDigest=await hashFile(receiver)
 for(const [lang,theme] of [['en','dark'],['ru','light'],['zh','system']])await route(lang,theme)
 result.status='passed';phase='complete';await checkpoint()
}catch(err){result.status='failed';if(current)current.status='failed';result.failure=phase;result.code=/^[a-z-]+$/.test(err?.message)?err.message:err?.name==='AssertionError'?'assertion':'native-operation';process.exitCode=1;console.error('Native saved delegated history stopped:',phase,result.code);try{await metadata(true)}catch{}await checkpoint()}
finally{try{await host?.stop()}catch{result.status='failed';result.cleanup='failed';process.exitCode=1;await checkpoint()}
 if(ordinaryProtectedPaths.length){try{await checkOrdinary()}catch{result.status='failed';result.cleanup='ordinary-profile-path';process.exitCode=1;await checkpoint()}}}
