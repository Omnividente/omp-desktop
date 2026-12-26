// Isolated native acceptance for the immutable product commit; no product modifications.
// Reuses the native host's owned WebView2/WebKitGTK transports.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,lstat,readFile,writeFile,appendFile,readdir,realpath,utimes,rename,stat,symlink} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {join,basename} from 'node:path';
import {launch,ps,until,windows} from './host.mjs';
const e=process.env, checked=(b,m)=>{if(!b)throw Error(m)};
const git=(where,...args)=>execFileSync('git',['-C',where,...args],{encoding:'utf8'}).trim();
const h40=x=>/^[a-f0-9]{40}$/.test(x||'');
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex')};
checked(e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_ACTIONS==='true'&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_REF==='refs/heads/dot/proof-tab-title-pin-native-w5-once'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_ARCH==='X64'&&(windows?e.RUNNER_OS==='Windows':e.RUNNER_OS==='Linux'&&/^:\d+$/.test(e.DISPLAY||'')),'hosted-only');
const H='1979fd43466d26c3e73b8ceeac366a00e6ee67ea',T='db85c544e2e453fe9c264560526cd3709a77a874';
checked(h40(H)&&h40(T)&&e.SOURCE_SHA===H&&h40(e.GITHUB_SHA)&&git('.','rev-parse','HEAD')===e.GITHUB_SHA&&git('.','show','-s','--format=%P','HEAD')===H&&git('product','rev-parse','HEAD')===H&&git('product','rev-parse','HEAD^{tree}')===T&&!git('product','status','--porcelain','--untracked-files=no'),'revision');
checked(hash(await readFile(new URL('./host.mjs',import.meta.url)))==='683dbe031298ffe35d25463f718ad44c2afcea042b2efdff3f46961543a4b11f','host-hash');
const temp=await realpath(e.RUNNER_TEMP),root=await mkdtemp(join(temp,'title-pin-')),p=n=>join(root,n);
const exe=await realpath(join('product','src-tauri','target','debug',windows?'omp-desktop.exe':'omp-desktop')), receiver=await realpath(join(temp,windows?'receiver.exe':'receiver'));
const receipt={source:H,tree:T,witness:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,os:e.RUNNER_OS,exe:await digest(exe),receiver:await digest(receiver),status:'running',stages:[],pids:[],resume:[],engine:null,version:null};
const checkfile=join(temp,'native-evidence','title-pin.json');
let phase='prepare',host=null,current=null,sessionRoot,settings;
const save=async()=>{const sub=checkfile+'.new';await writeFile(sub,JSON.stringify(receipt),{flag:'wx',mode:0o600});await rename(sub,checkfile)};
const mark=async name=>{phase=name;receipt.stages.push(name);await save()};
for(const d of ['workspace','sessions','agent','home','tmp','config','data','cache','codex','control'])await mkdir(p(d),{mode:0o700});
async function absent(q){try{await lstat(q)}catch(x){if(x.code==='ENOENT')return;throw x}throw Error('nonempty-profile')}
const copy=keys=>Object.fromEntries(keys.split(' ').map(k=>[k,e[k]]).filter(x=>x[1]!==undefined));
const env={...copy(windows?'SystemRoot WINDIR COMSPEC SYSTEMDRIVE ProgramFiles ProgramFiles(x86) ProgramW6432 PATHEXT NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE USERNAME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH':'DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS USER LOGNAME'),
 PATH:windows?e.SystemRoot+'\\System32;'+e.SystemRoot:'/usr/bin:/bin',HOME:p('home'),TEMP:p('tmp'),TMP:p('tmp'),TMPDIR:p('tmp'),PI_CODING_AGENT_DIR:p('agent'),CODEX_HOME:p('codex'),OMP_EXECUTABLE:receiver,NATIVE_FIXTURE:root,OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost'};
let config=p('config');
if(windows){
 const f=JSON.parse(ps("if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -le 0) {throw 'noninteractive'}; [pscustomobject]@{Roaming=[Environment]::GetFolderPath('ApplicationData');Home=[Environment]::GetFolderPath('UserProfile');Local=[Environment]::GetFolderPath('LocalApplicationData')}|ConvertTo-Json -Compress"));
 checked(f.Home===e.USERPROFILE&&f.Local===e.LOCALAPPDATA&&f.Roaming===e.APPDATA,'known-folders');
 for(const q of [join(f.Local,'com.ompdesk.desktop'),join(f.Home,'.omp'),join(f.Home,'.codex')])await absent(q);
 config=f.Roaming;
}else Object.assign(env,{XDG_CONFIG_HOME:config,XDG_DATA_HOME:p('data'),XDG_CACHE_HOME:p('cache'),XDG_RUNTIME_DIR:p('tmp'),GDK_BACKEND:'x11',GDK_SCALE:'1',GDK_DPI_SCALE:'1',LANG:'C.UTF-8',LIBGL_ALWAYS_SOFTWARE:'1',WEBKIT_DISABLE_DMABUF_RENDERER:'1'});
const appdir=join(config,'com.ompdesk.desktop');await mkdir(appdir,{mode:0o700});settings=join(appdir,'settings.json');const physicalSessionRoot=await realpath(p('sessions'));sessionRoot=physicalSessionRoot;if(!windows){sessionRoot=p('session-alias');await symlink(physicalSessionRoot,sessionRoot,'dir');checked(await realpath(sessionRoot)===physicalSessionRoot&&sessionRoot!==physicalSessionRoot,'fixture-owned-alias')}receipt.configuredRootAlias=!windows;const cwd=await realpath(p('workspace'));
const id='78af1100-1c70-4c62-9f4f-111111111111', did='78af1100-1c70-4c62-9f4f-444444444444',t='2026-01-03T08:00:00.000Z',tc='2026-01-04T08:00:00.000Z';
const A=join(sessionRoot,'title-a.jsonl'),B=join(sessionRoot,'title-b.jsonl'),D=join(sessionRoot,'title-d.jsonl');
const bytes=(name,who,stamp)=>[JSON.stringify({type:'session',version:3,id:who,timestamp:stamp,cwd,title:name,titleSource:'user'}),JSON.stringify({type:'title',v:1,title:name,updatedAt:stamp,source:'user',pad:''}),JSON.stringify({type:'message',id:'aa000011',parentId:null,timestamp:stamp,message:{role:'user',content:[{type:'text',text:'Offline synthetic fixture.'}],timestamp:Date.parse(stamp)}}),''].join('\n');
const ba=bytes('Alpha own',id,t),bc=bytes('Cedar own',id,tc),bb=bytes('Bravo own',id,t),bd=bytes('Delta own',did,t);
const m0=1700000000, m1=m0+100,m2=m1+100;
async function fresh(path,content,mtime){await writeFile(path,content,{flag:'wx'});await utimes(path,mtime,mtime)}
await fresh(A,ba,m1);await fresh(B,bb,m2);await fresh(D,bd,m0);
const key=s=>windows?s.replaceAll('\\','/').toLowerCase():s;
const legacy={[key(await realpath(B))]:'Bravo fixed',[key(await realpath(D))]:'Delta fixed'};
// Force real startup serialization, without a target title operation. A deliberately
// noncanonical key for D must be migrated by load_settings on both OSes.
const noncanonicalD=physicalSessionRoot+'/../sessions/title-d.jsonl';
checked(await realpath(noncanonicalD)===await realpath(D)&&noncanonicalD!==key(await realpath(D)),'seed-legacy-migration');
const seeded={ompExecutable:receiver,sessionRoot,lastWorkspace:cwd,recentWorkspaces:[cwd],language:'en',desktopTheme:'dark',railMode:'expanded',completedAnswersExpandFill:true,terminalFontSize:17};
await writeFile(settings,JSON.stringify({...seeded,providerEnv:{},sessionTitlePins:{[key(await realpath(B))]:'Bravo fixed',[noncanonicalD]:'Delta fixed'}}),{flag:'wx'});

const pins=async()=>JSON.parse(await readFile(settings,'utf8'));
const unrelated=v=>{const {sessionTabTitlePins,...rest}=v;return rest};
const ordered=v=>Array.isArray(v)?v.map(ordered):v!==null&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])])):v;
const settingsDigest=v=>hash(JSON.stringify(ordered(unrelated(v))));
function assertSettings(v,baseline,expected){
  assert.deepEqual(unrelated(v),baseline);
  if(expected.length===0)assert.equal(Object.hasOwn(v,'sessionTabTitlePins'),false);
  else assert.deepEqual(v.sessionTabTitlePins,expected);
}
const expectedScope=(on,masked=false)=>[...(on?[{path:A,id,cwd,createdAt:t,title:'Alpha own'}]:[]),...(masked?[{path:B,id,cwd,createdAt:t,title:null}]:[])];
let settingsBaseline;
async function establishSettingsBaseline(){
 const v=await pins();
 // The target pin cannot be the first settings serialization. Read and verify
 // startup's independent legacy-key normalization and complete persisted schema.
 assert.deepEqual(v.sessionTitlePins,legacy);
 for(const [k,value] of Object.entries(seeded))assert.deepEqual(v[k],value);
 assert.deepEqual(v.providerEnvKeys,[]);
 assert.equal(Object.hasOwn(v,'providerEnv'),false);
 assert.equal(Object.hasOwn(v,'sessionTabTitlePins'),false);
 for(const k of ['favoriteWorkspaces','workspaceNames','workspaceGroups','hiddenWorkspaces','primaryProviderPins','proxyProviders','desktopUpdatePrereleases','appFontFamily','appFontSize','terminalFontFamily'])assert.ok(Object.hasOwn(v,k),'normalized-settings-schema');
 settingsBaseline=unrelated(v);receipt.settingsBaseline=settingsDigest(v);receipt.settingsDeltas=[];
}
async function disk(on,masked=false){const v=await pins();checked(settingsBaseline!==undefined,'baseline-missing');assertSettings(v,settingsBaseline,expectedScope(on,masked));return v}
async function beforePin(on,masked=false){const v=await disk(on,masked);await click(pin);return v}
async function acceptedSettings(before,on,masked=false){const v=await disk(on,masked);assert.deepEqual(unrelated(v),unrelated(before));receipt.settingsDeltas.push({stage:phase,before:settingsDigest(before),after:settingsDigest(v)});}
const q=s=>'document.querySelector('+JSON.stringify(s)+')',count=s=>'document.querySelectorAll('+JSON.stringify(s)+').length',wait=(m,x)=>until(m,()=>host.evaluate(x)),row=x=>'.session-item:has(.session-select[aria-label="'+x+'"])',head='.terminal-tab.is-active .terminal-tab-label',pin='.terminal-tab.is-active .tab-pin',play=' .session-play[title="Resume session"]',refresh='button[title="Refresh list"]',blocked='Could not verify which history file belongs to this tab';
const exact=selector=>'('+count(selector)+'===1 && '+q(selector)+'.getClientRects().length>0)';
async function click(s){await wait('action-ready',exact(s)+' && !'+q(s)+'.disabled');await host.click(s)}
const as=s=>JSON.stringify(s);
async function tab(title,pressed,disabled){await wait('tab-state',[exact(head),exact(pin),q(head)+'.textContent==='+as(title),q(pin)+'.getAttribute("aria-pressed")==='+as(String(pressed)),q(pin)+'.disabled==='+String(disabled),disabled?q(pin)+'.title==='+as(blocked):'true'].join(' && '))}
async function rows(want){await wait('exact-rows','JSON.stringify(Array.from(document.querySelectorAll(".session-select"),n=>n.getAttribute("aria-label"))) === '+as(JSON.stringify(want)));for(const label of ['Bravo fixed','Delta fixed'].filter(label=>want.includes(label))){const s=row(label)+' .session-pin';await wait('legacy-row-pin',exact(s)+' && '+q(s)+'.getAttribute("aria-pressed")==="true"')}}
const rowPin=async(x,on)=>wait('row-pin-exact',exact(row(x)+' .session-pin')+' && '+q(row(x)+' .session-pin')+'.getAttribute("aria-pressed")==='+as(String(on)));
const metadataKinds=['version','config','config-path','config-text','model-refresh','models','usage','update','agents-unpack'];
const startupKinds=['version','config','config-path','config-text','model-refresh','usage','agents-unpack'];
async function metadata(partial=false,absent=false){
 let raw;
 try{raw=await readFile(join(ctl,'metadata'),'utf8')}catch(err){if(absent&&err.code==='ENOENT')return {};throw err}
 if(!raw.endsWith('\n')&&partial)return null;
 const calls=raw.trim().split('\n');checked(raw.endsWith('\n')&&calls.length>0&&calls.every(n=>metadataKinds.includes(n)),'receiver-metadata');
 return Object.fromEntries([...new Set(calls)].sort().map(n=>[n,calls.filter(v=>v===n).length]))
}
async function open(){
 const prior=await metadata(false,true);host=await launch(root,env,exe);checked(!receipt.pids.includes(host.pid),'fresh-process');receipt.pids.push(host.pid);receipt.engine=host.engine;receipt.version=host.version;await host.resize(1400,880);
 await wait('runtime-ready',exact('.runtime-pill.is-ready')+' && '+exact('.app-shell'));await wait('not-restored',count('.terminal-tab')+'===0');
 // The bundled-agent cache is process-local; a cold process must complete its
 // own config snapshot including the three explicit discovery calls.
 const delta=await until('startup-config',async()=>{
   const now=await metadata(true,true);if(!now)return false;
   const counts=Object.fromEntries(startupKinds.map(k=>[k,(now[k]??0)-(prior[k]??0)]));
   if(!Object.values(counts).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=100))return false;
   const completed=await host.evaluate('!Array.from(document.querySelectorAll(".app-notices .app-notice-text strong")).some(n=>["Loading OMP configuration…","Could not load OMP configuration"].includes(n.textContent.trim()))');
   return completed?counts:false;
 });
 (receipt.startupConfig??=[]).push({pid:host.pid,counts:delta});
}
const ctl=p('control');
const denyLabels=['unknown-metadata','config-path','config-text-env','unpack-target','pty-env','pty-args','pty-target','pty-cwd','finish-signal','pty-timeout','pty-input','unclassified'];
async function ledger(){
 const files=await readdir(ctl),expectedReady=receipt.resume.map(v=>v.name).sort(),expectedDone=expectedReady.map(n=>'done-'+n.slice(6)).sort();
 const ready=files.filter(n=>n.startsWith('ready-')).sort(),done=files.filter(n=>n.startsWith('done-')).sort(),denied=files.filter(n=>n.startsWith('denied-'));
 const reasons={};
 for(const n of denied.slice(0,64)){
  let reason='unclassified';
  if(/^denied-(?:[1-9]\d*|input-terminal-\d+-\d+)$/.test(n)){
   const f=join(ctl,n);const st=await lstat(f);
   if(st.isFile()&&st.size<=64){const value=await readFile(f,'utf8');if(denyLabels.includes(value)&&value!=='unclassified')reason=value}
  }
  reasons[reason]=(reasons[reason]??0)+1;
 }
 return {files,ready,done,expectedReady,expectedDone,diagnostic:{
   expectedReady:expectedReady.length,observedReady:ready.length,missingReady:expectedReady.filter(n=>!ready.includes(n)).length,extraReady:ready.filter(n=>!expectedReady.includes(n)).length,
   expectedDone:expectedDone.length,observedDone:done.length,missingDone:expectedDone.filter(n=>!done.includes(n)).length,extraDone:done.filter(n=>!expectedDone.includes(n)).length,
   deniedTotal:denied.length,denialReasons:reasons,denialOverflow:Math.max(0,denied.length-64)
 }}
}
async function resume(name,expected){const i=receipt.resume.length;await click(row(name)+' .session-select');await wait('selected-row',exact(row(name)+play)+' && Number(getComputedStyle('+q(row(name)+play)+').opacity)>=0.99');await click(row(name)+play);await wait('one-tab',count('.terminal-tab')+'===1');const prefix='ready-terminal-'+host.pid+'-';const r=await until('resume-receipt',async()=>{const hit=(await readdir(ctl)).filter(n=>n.startsWith(prefix)&&!receipt.resume.some(v=>v.name===n));if(hit.length!==1)return false;const val=await readFile(join(ctl,hit[0]),'utf8');return val===expected?hit[0]:false});current=r;receipt.resume.push({name:r,file:expected});checked(receipt.resume.length===i+1,'resume-count')}
async function finishTab(){if(!current)return;await writeFile(join(ctl,'finish-'+current.slice(6)),'ok',{flag:'wx'});await wait('terminal-exited',exact('.terminal-tab.is-exited .tab-close'));await click('.terminal-tab.is-exited .tab-close');await wait('closed',count('.terminal-tab')+'===0');current=null}
async function stop(){if(host){let h=host;host=null;await h.stop()}}
async function replaced(want,mtime){const stage=p('prepared-'+(want===ba?'a':'c')+'-'+mtime);await fresh(stage,want,mtime);await rename(stage,A);assert.equal(await readFile(A,'utf8'),want);assert.equal(await readFile(B,'utf8'),bb);assert.equal(await readFile(D,'utf8'),bd)}
async function snapshot(name){await wait('owned-frame','document.querySelector(".app-shell")!==null && location.hostname==='+(windows?'"tauri.localhost"':'"localhost"')+' && location.protocol==='+(windows?'"http:"':'"tauri:"'));const b=await host.screenshot();checked(b.length>1024&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a','screenshot');await writeFile(join(temp,'native-evidence','title-pin-'+name+'.png'),b,{flag:'wx'})}
try {
 await mark('fresh-first-sibling');await open();await rows(['Bravo fixed','Alpha own','Delta fixed']);await rowPin('Alpha own',false);await resume('Alpha own',basename(A));await tab('Alpha own',false,false);await establishSettingsBaseline();await disk(false);
 await mark('ordinary-pin');let before=await beforePin(false);await tab('Alpha own',true,false);await rowPin('Alpha own',true);await acceptedSettings(before,true);
 await mark('ordinary-unpin');before=await beforePin(true);await tab('Alpha own',false,false);await rowPin('Alpha own',false);await acceptedSettings(before,false);
 await mark('reverse-order');await utimes(B,m0+2,m0+2);await click(refresh);await rows(['Alpha own','Bravo fixed','Delta fixed']);await tab('Alpha own',false,false);before=await beforePin(false);await tab('Alpha own',true,false);await acceptedSettings(before,true);await snapshot('pinned');await finishTab();await stop();
 await mark('cold-A');await open();await rows(['Alpha own','Bravo fixed','Delta fixed']);await rowPin('Alpha own',true);await resume('Alpha own',basename(A));await tab('Alpha own',true,false);await disk(true);
 await mark('same-stamp-stale-unpin');const old=await stat(A,{bigint:true});const oldSettings=await readFile(settings);await replaced(bc,m1);const now=await stat(A,{bigint:true});checked(old.size===now.size&&old.mtimeNs===now.mtimeNs&&old.ino!==now.ino,'same-stamp-new-file');
 await tab('Alpha own',true,false);const errSel='.error-toast[role="alert"] .toast-message';checked(!await host.evaluate('Array.from(document.querySelectorAll('+as(errSel)+')).some(n=>n.textContent.includes("Failed to save the session title"))'),'prior-error');await click(pin);await wait('native-refusal','Array.from(document.querySelectorAll('+as(errSel)+')).some(n=>n.textContent.includes("Failed to save the session title"))');assert.deepEqual(await readFile(settings),oldSettings);await disk(true);
 await mark('same-stamp-refresh');await click(refresh);await tab('Alpha own',true,true);const exposed=await host.evaluate('Array.from(document.querySelectorAll(".session-select"),n=>n.getAttribute("aria-label"))');const showsC=exposed.includes('Cedar own');assert.deepEqual(exposed,showsC?['Cedar own','Bravo fixed','Delta fixed']:['Bravo fixed','Delta fixed']);if(showsC)await rowPin('Cedar own',false);else {await click('.app-warning-toggle');const warningRows='.app-session-warnings li .app-notice-text';await wait('omission-explained','Array.from(document.querySelectorAll('+as(warningRows)+')).some(e=>e.querySelector("strong")?.textContent==='+as(A)+'&&e.querySelector("span")?.textContent.trim().length>0)');await click('.app-warning-toggle')}await rowPin('Bravo fixed',true);await rowPin('Delta fixed',true);await disk(true);const unchanged=await stat(A,{bigint:true});checked(unchanged.ino===now.ino&&unchanged.mtimeNs===old.mtimeNs&&unchanged.size===old.size,'stamp-unmodified-through-refresh');receipt.sameStampProjection=showsC?'current-C':'refused-with-scan-warning';
 await mark('new-header-visible');await utimes(A,m2+60,m2+60);await click(refresh);await rows(['Cedar own','Bravo fixed','Delta fixed']);await rowPin('Cedar own',false);await tab('Alpha own',true,true);await disk(true);await snapshot('replacement');await finishTab();await stop();
 await mark('cold-C');await open();await rows(['Cedar own','Bravo fixed','Delta fixed']);await rowPin('Cedar own',false);await resume('Cedar own',basename(A));await tab('Cedar own',false,false);await disk(true);await finishTab();await stop();
 await mark('restored-A');await replaced(ba,m2+120);await open();await rows(['Alpha own','Bravo fixed','Delta fixed']);await rowPin('Alpha own',true);await resume('Alpha own',basename(A));await tab('Alpha own',true,false);before=await beforePin(true);await tab('Alpha own',false,false);await acceptedSettings(before,false);await finishTab();await stop();
 await mark('cold-unpinned');await open();await rows(['Alpha own','Bravo fixed','Delta fixed']);await rowPin('Alpha own',false);await disk(false);await resume('Alpha own',basename(A));await tab('Alpha own',false,false);
 await mark('native-owned-title-event');const eventLine=JSON.stringify({type:'title',v:1,title:'Alpha now',source:'user',updatedAt:'2026-01-05T08:00:00.000Z',pad:''})+'\n';await appendFile(A,eventLine);await tab('Alpha now',false,false);await rows(['Alpha now','Bravo fixed','Delta fixed']);await disk(false);await finishTab();
 await mark('legacy-mask-B');await resume('Bravo fixed',basename(B));await tab('Bravo fixed',true,false);before=await beforePin(false);await tab('Bravo own',false,false);await rows(['Alpha now','Bravo own','Delta fixed']);await rowPin('Bravo own',false);await acceptedSettings(before,false,true);await finishTab();await stop();
 await mark('cold-legacy-mask-B');await open();await rows(['Alpha now','Bravo own','Delta fixed']);await rowPin('Bravo own',false);await rowPin('Alpha now',false);await disk(false,true);await resume('Bravo own',basename(B));await tab('Bravo own',false,false);await finishTab();await stop();await disk(false,true);
 assert.equal(await readFile(A,'utf8'),ba+eventLine);assert.equal(await readFile(B,'utf8'),bb);assert.equal(await readFile(D,'utf8'),bd);
 receipt.metadataCounts=await metadata();checked(startupKinds.every(k=>(receipt.metadataCounts[k]??0)>=receipt.pids.length),'receiver-metadata');checked(receipt.startupConfig?.length===receipt.pids.length,'startup-config');
 const final=await ledger();receipt.finalLedger=final.diagnostic;
 checked(final.diagnostic.missingReady===0&&final.diagnostic.extraReady===0,'ready-ledger');assert.deepEqual(final.ready,final.expectedReady);
 checked(final.diagnostic.deniedTotal===0,'receiver-denied');assert.equal(receipt.pids.length,6);assert.equal(receipt.resume.length,7);
 checked(final.diagnostic.missingDone===0,'receiver-finished');checked(final.diagnostic.extraDone===0,'extra-done');assert.deepEqual(final.done,final.expectedDone);
 receipt.status='passed';await mark('complete');
 } catch(err){receipt.status='failed';receipt.failure=phase;process.exitCode=1;
 const fixed=['startup-config','receiver-metadata','ready-ledger','receiver-denied','receiver-finished','extra-done'];
 receipt.failureCode=fixed.includes(err?.message)?err.message:err?.name==='AssertionError'?'assertion':'native-stage';
 if(!receipt.metadataCounts){try{receipt.metadataCounts=await metadata(false,true)}catch{receipt.metadataUnavailable=true}}
 if(!receipt.finalLedger){try{receipt.finalLedger=(await ledger()).diagnostic}catch{receipt.ledgerUnavailable=true}}
 console.error('Title-pin stopped:',phase,receipt.failureCode);await save()
}finally{try{await stop()}catch{receipt.status='failed';receipt.cleanup='failed';process.exitCode=1;await save()}}
