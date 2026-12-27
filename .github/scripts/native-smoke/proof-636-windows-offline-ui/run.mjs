// Explicitly NARROW Windows native smoke; the full R3 isolation/real-CLI proof
// remains HOLD. No real OMP executable, registry query, provider, or mutation.
// The full-trust app may attempt its ordinary public GitHub Desktop update
// discovery. Proxies below are best effort; egress is not proved.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,readdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {HEAD,TREE,CAP,templates,cappedState,enter,inspectInventory,inspectPausedSource,checkRefusedOffline,checkUnpersisted,verifyNotPersisted,noTerminalUI,scanCliReceipts} from './witness.mjs';
import {admit,direct,need,absent} from './host-admission.mjs';

let report={status:'blocked',scope:'windows-2022-native-webview2-offline-cli-double-only',head:HEAD,tree:TREE,
  fullAcceptance:false,realOmpIntegration:false,liveExtensionRegistryTest:false,egressConfinementVerified:false,zeroOutboundAttemptsVerified:false,
  ordinaryDesktopPublicUpdateDiscovery:'out of scope; proxy best effort; no install or update UI action',
  protocolVersion:'19.8.14 (synthetic, not measured OMP)',
  mutationAcceptance:false};
let stage='admission',host,out,root,receipts,baseline,targets,statePath,stateHash;
const sha=async p=>{const h=createHash('sha256');for await(const x of createReadStream(p))h.update(x);return h.digest('hex');};
const isHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const below=(child,parent)=>{const r=relative(parent,child);return r===''||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r));};
const createFile=async(p,v)=>{await mkdir(dirname(p),{recursive:true});await writeFile(p,v,{flag:'wx'});};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function getReceipts(){return (await scanCliReceipts(receipts)).counts;}
function noForbidden(c){need(!c.deny,'unexpected-cli-action');}
async function quietReceipts(){
  let c=await scanCliReceipts(receipts,{allowPending:true});
  for(let i=0;i<20;i++){
    await delay(400);const next=await scanCliReceipts(receipts,{allowPending:true});
    if(c.pending===0&&next.pending===0&&equal(c.counts,next.counts)){
      await delay(800);const again=await scanCliReceipts(receipts,{allowPending:true});
      if(again.pending===0&&equal(next.counts,again.counts)){noForbidden(again.counts);return again.counts;}
      c=again;
    }else c=next;
  }
  throw new Error('startup-not-idle-or-pending-receipt');
}
function counts(c,blocked,allowed,skill){
  noForbidden(c);need((c['check-registry-blocked']??0)===blocked&&(c['check-registry-allowed']??0)===allowed&&(c['check-skill']??0)===skill,'check-count');
}
async function snapshot(t){
  const r={};
  async function visit(p,key,depth){
    need(depth<=14&&Object.keys(r).length<1500,'fixture-inventory-limit');
    const s=await lstat(p);need(!s.isSymbolicLink(),'fixture-link');
    if(s.isDirectory()){r[key]='dir';for(const k of (await readdir(p)).sort())await visit(join(p,k),key+'/'+k,depth+1);}
    else {need(s.isFile()&&s.size<=8*1024*1024,'fixture-file-bound');r[key]=s.size+':'+await sha(p);}
  }
  for(const [key,p] of Object.entries(t))await visit(p,key,0);
  return Object.fromEntries(Object.entries(r).sort());
}
async function capture(name){
  need(await host.evaluate(`document.querySelector("#settings-panel-extensions .extensions")?.getClientRects().length > 0 && !document.body.innerText.includes("SYNTHETIC_636_NOT_A_CREDENTIAL") && location.href.startsWith("http://tauri.localhost/")`),'capture-guard');
  const b=await host.screenshot();need(b.length>1024&&b.length<8*1024*1024&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a','capture-png');
  await writeFile(join(out,name+'.png'),b,{flag:'wx'});(report.screenshots??=[]).push(name+'.png');
}
async function save(){if(out)await writeFile(join(out,'result.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});}
try {
  const args=process.argv.slice(2);need(args.length===6,'usage');
  const [srcArg,exeArg,gateArg,outArg,exeSha,gateSha]=args;
  const admission=await admit(srcArg);
  const {source,home,config,local,temp,nativeHost,osBuild}=admission;
  report.hostedWindows2022Build=osBuild;report.freshKnownFolders=true;
  need(isAbsolute(outArg)&&below(resolve(outArg),temp)&&await absent(outArg),'output-dir');
  out=resolve(outArg);await mkdir(out);
  stage='source-and-binaries';
  const exe=await direct(exeArg,'file'),guard=await direct(gateArg,'file');
  need(below(exe,source)&&basename(exe).toLowerCase()==='omp-desktop.exe'&&below(guard,temp)&&basename(guard).toLowerCase()==='omp-636-offline.exe','proof-binary-path');
  report.desktopSha256=await sha(exe);report.fixtureSha256=await sha(guard);
  need(isHash(exeSha)&&isHash(gateSha)&&report.desktopSha256===exeSha&&report.fixtureSha256===gateSha,'binary-hash');
  stage='fixtures';
  root=await realpath(await mkdtemp(join(temp,'proof-636-win-offline-')));
  for(const d of ['tmp','xdg','sessions','workspace','custom/agent','receipts','codex'])await mkdir(join(root,d),{recursive:true});
  receipts=join(root,'receipts');
  const ev=process.env,keys=['SystemRoot','WINDIR','COMSPEC','SYSTEMDRIVE','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','USERNAME','USERPROFILE','APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH'];
  const appEnv=Object.fromEntries(keys.filter(k=>ev[k]!==undefined).map(k=>[k,ev[k]]));
  const agent=join(root,'custom','agent'),agentParent=dirname(agent),localData=join(local,'com.ompdesk.desktop'),conf=join(config,'com.ompdesk.desktop');
  const proxy='http://127.0.0.1:1';
  Object.assign(appEnv,{
    PATH:`${ev.SystemRoot}\\System32;${ev.SystemRoot}`,
    HOME:home,USERPROFILE:home,TEMP:join(root,'tmp'),TMP:join(root,'tmp'),TMPDIR:join(root,'tmp'),
    OMP_EXECUTABLE:guard,PI_CODING_AGENT_DIR:agent,PI_CONFIG_DIR:'.omp',OMP_PROFILE:'default',PI_PROFILE:'default',
    CODEX_HOME:join(root,'codex'),HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost',
    OMP_OFFLINE:'1',NO_UPDATE_NOTIFIER:'1',WITNESS636_ROOT:root,WITNESS636_LOG:receipts,
    WITNESS636_DATA:localData,WITNESS636_MODE:'windows-offline',
  });
  const roots={agent,agentParent,nativeHome:home,xdg:join(root,'xdg')};
  const expected=join(home,'.omp','plugins','cache','plugins','lab___636-ok___1.0.0');
  const wrong=join(agentParent,'plugins','cache','plugins','lab___636-wrong___1.0.0');
  const decoy=join(agentParent,'plugins','cache','plugins','lab___636-decoy___1.0.0');
  for(const p of [expected,wrong,decoy])await mkdir(p,{recursive:true});
  for(const [k,v] of Object.entries(templates({rightPluginPath:expected,wrongPluginPath:wrong,decoyPluginPath:decoy}))){
    const [label,...rest]=k.split('/');need(Object.hasOwn(roots,label),'fixture-root');await createFile(join(roots[label],...rest),v);
  }
  await createFile(join(conf,'settings.json'),JSON.stringify({ompExecutable:guard,sessionRoot:join(root,'sessions'),
    recentWorkspaces:[],language:'en',railMode:'expanded',desktopTheme:'dark',providerEnv:{}}));
  targets={agentTree:agentParent,nativeRoot:join(home,'.omp'),xdgDecoy:join(root,'xdg','omp'),sessionRoot:join(root,'sessions'),workspace:join(root,'workspace')};
  baseline=await snapshot(targets);
  stage='cli-admission';
  const query=(args)=>execFileSync(guard,args,{cwd:root,env:appEnv,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:15000}).replace(/\r?\n$/,'');
  need(query(['--version'])==='19.8.14','cli-version');
  need(query(['config','path'])===agent,'cli-agent-root');
  const plugins=JSON.parse(query(['plugin','list','--json']));
  need(equal(plugins,{npm:[],marketplace:[]}),'controlled-plugin-response');
  need(equal(baseline,await snapshot(targets)),'cli-admission-inventory-changed');
  const pre=await getReceipts();counts(pre,0,0,0);
  stage='native-launch';
  host=await nativeHost.launch(root,appEnv,exe);
  report.engine=host.engine;report.engineVersion=host.version;
  need(host.engine==='WebView2'&&!!host.version,'wrong-native-engine');
  await enter(host);
  const startup=await quietReceipts();counts(startup,0,0,0);
  need((startup.version??0)>(pre.version??0)&&(startup.path??0)>(pre.path??0)&&(startup.plugins??0)>(pre.plugins??0),'actual-cli-inventory-not-observed');
  need(equal(baseline,await snapshot(targets)),'boot-inventory-changed');
  stage='native-readonly-inventory';
  await inspectInventory(host,capture);await inspectPausedSource(host);await noTerminalUI(host);
  report.backendInventoryControlsAndRedaction=true;await capture('inventory');
  stage='capped-state';
  const scopes=await readdir(join(localData,'extensions'));
  need(scopes.length===1&&/^[a-f0-9]{64}$/.test(scopes[0]),'unexpected-scope-directory');
  const scope=await direct(join(localData,'extensions',scopes[0]),'dir');
  statePath=join(scope,'state.json');await createFile(statePath,cappedState());
  stateHash=await sha(statePath);need((await lstat(statePath)).size===CAP,'state-size');report.stateBefore=stateHash;report.stateBytesBefore=CAP;
  counts(await quietReceipts(),0,0,0);
  stage='native-readonly-refusal';
  await checkRefusedOffline(host);
  counts(await quietReceipts(),1,0,0);
  need(await sha(statePath)===stateHash,'state-changed-after-refusal');
  report.actualBackendCheckRefusal=true;await capture('check-refused');
  // Normal read-only check after changing only the synthetic test input. The
  // offline double cannot make any request, irrespective of marker presence.
  stage='native-check-unpersisted';
  await createFile(join(root,'allow-skill-check-636'),'1');
  await checkUnpersisted(host);
  await capture('check-not-saved');
  await verifyNotPersisted(host);await noTerminalUI(host);
  counts(await quietReceipts(),1,1,1);
  need(await sha(statePath)===stateHash&&(await lstat(statePath)).size===CAP,'state-was-changed');
  report.stateAfter=await sha(statePath);report.stateBytesAfter=CAP;report.observedVersionWarningAndHistory=true;
  stage='file-and-cli-readback';
  const after=await snapshot(targets);need(equal(baseline,after),'fixture-inventory-changed');
  report.syntheticBefore=baseline;report.syntheticAfter=after;report.cliCalls=await quietReceipts();
  counts(report.cliCalls,1,1,1);
  need((report.cliCalls['update-check-controlled-offline']??0)>0,'startup-update-check-not-observed');
  report.noTerminalUIObserved=true;report.status='narrow-observations-passed';
} catch(e){
  report.status='failed';report.failurePhase=stage;
  report.code=typeof e.message==='string'&&/^[a-z][a-z0-9-]{0,80}$/.test(e.message)?e.message:'assertion-or-native-failure';
  process.exitCode=1;
}
finally{
  if(host){try{await host.stop();report.ownedShutdown=true;}catch{report.status='failed';report.ownedShutdown=false;report.failurePhase??='cleanup';process.exitCode=1;}}
  if(receipts){try{report.cliCalls=await getReceipts();noForbidden(report.cliCalls);}catch{report.status='failed';report.failurePhase??='receipt-readback';process.exitCode=1;}}
  if(report.status==='narrow-observations-passed'){
    try{
      counts(report.cliCalls,1,1,1);
      need(report.ownedShutdown&&equal(baseline,await snapshot(targets))&&await sha(statePath)===stateHash,'final-readback');
    }catch{report.status='failed';report.failurePhase='final-readback';process.exitCode=1;}
  }
  if(report.status!=='narrow-observations-passed'&&baseline&&targets){
    try{const after=await snapshot(targets);report.fixtureDiff=Object.keys({...baseline,...after}).sort().filter(k=>baseline[k]!==after[k])
        .map(k=>({path:k,before:baseline[k]??null,after:after[k]??null}));
    }catch{report.fixtureDiffUnavailable=true;}
  }
  try{await save();}catch{process.exitCode=1;}
  console.log('636 narrow Windows WebView2 offline-double witness: '+report.status+'; phase='+(report.failurePhase??'complete')+'. Full real-CLI acceptance and egress isolation not proven.');
}
