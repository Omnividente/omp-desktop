import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {createHash} from 'node:crypto'
import {observe,aclChallenge,bindReaders,expectedReadTrace,keyProgress,metadataAudit,fixtureIds,mark} from './folder.mjs'
import {identity,admit,stepsExpected,safeFailurePhase,lastKnownStage,failurePhase} from './folder-receipt.mjs'
import {prepareSetupClick,readySetupClick,setupDriverCategory} from './host.mjs'
const folders=['/synthetic/alpha/App','/synthetic/alpha/App/child','/synthetic/beta/App'],target=fixtureIds[1]
const starts=fixtureIds.map((id,i)=>({id,cwd:folders[i<4?0:i===4?1:2],text:'SYNTHETIC '+id+'\r\n'+(id===target?'unique diagnostic needle':'ordinary output')+'\r\n'}))
test('exact cold metadata audit and no native PTY dispatch even for setup',async()=>{
 for(const a of ['list\nmodel-refresh\nusage\ntext\n','list\nusage\nmodel-refresh\ntext\n'])assert.ok(metadataAudit(a,true))
 assert.ok(metadataAudit('',false));assert.equal(metadataAudit('list\nmodel-list\nusage\ntext\n',true),false)
 const prior={window:globalThis.window,document:globalThis.document};let dispatched=0
 try{
  globalThis.document={addEventListener(){}}
  const create=()=>{globalThis.window={__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s},console:{warn(){}},fetch:async()=>{dispatched++;return new Response('null')}};assert.ok(observe({folders,starts}));return window.__folderProof}
  const call=(cmd,args)=>window.fetch('http://ipc.localhost/'+cmd,{method:'POST',body:JSON.stringify(args)})
  const start=(cwd,resumePath=null)=>({request:{cwd,resumePath,cols:120,rows:36,args:null,forceSessionLease:false}})
  for(const wrong of [start(folders[2]),start(folders[0],'/synthetic/user.jsonl')]){
   const p=create();assert.ok(p.armStart(0));const r=await call('start_terminal',wrong);assert.equal(r.headers.get('Tauri-Response'),'error');assert.equal(p.read().bad,1)
  }
  const p=create()
  for(let i=0;i<16;i++){
   if(i===4||i===5){assert.ok(p.armFolder(starts[i].cwd));assert.equal(await (await call('save_workspace_selection',{path:starts[i].cwd})).json(),null)}
   assert.ok(p.armStart(i));const s=await (await call('start_terminal',start(starts[i].cwd))).json();assert.equal(s.terminalId,starts[i].id);assert.equal(s.cwd,starts[i].cwd)
   const r=await (await call('attach_terminal',{request:{terminalId:s.terminalId,attachmentId:'a'.repeat(30)+String(i).padStart(6,'0'),generation:null,afterSeq:null}})).json()
   assert.equal(atob(r.data),starts[i].text)
  }
  assert.ok(p.seal());assert.equal(p.read().startCount,16);assert.equal(p.read().attachCount,16)
  assert.equal(await (await call('resize_terminal',{terminalId:target,cols:120,rows:36})).json(),null);assert.equal(dispatched,0)
  for(const cmd of ['start_terminal','attach_terminal','write_terminal','write_terminal_binary','close_terminal','read_session_transcript','save_workspace_selection','plugin:opener|open_path']){
   const r=await call(cmd,{});assert.equal(r.headers.get('Tauri-Response'),'error')
  }
  assert.equal(dispatched,0);assert.equal(p.read().bad,8)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
// Tauri 2.13.1 exact upstream protocol, dual Apache-2.0/MIT (original headers preserved).
// Executed in Node VM with fake native dispatch ONLY: no native bridge or PTY.
const rawProtocol="// Copyright 2019-2024 Tauri Programme within The Commons Conservancy\n// SPDX-License-Identifier: Apache-2.0\n// SPDX-License-Identifier: MIT\n\n;(function () {\n  /**\n   * A runtime generated key to ensure an IPC call comes from an initialized frame.\n   *\n   * This is declared outside the `window.__TAURI_INVOKE__` definition to prevent\n   * the key from being leaked by `window.__TAURI_INVOKE__.toString()`.\n   */\n  const __TAURI_INVOKE_KEY__ = __TEMPLATE_invoke_key__\n\n  const processIpcMessage = __RAW_process_ipc_message_fn__\n  const osName = __TEMPLATE_os_name__\n  const fetchChannelDataCommand = __TEMPLATE_fetch_channel_data_command__\n  let customProtocolIpcFailed = false\n\n  // on Android we never use it because Android does not have support to reading the request body\n  const canUseCustomProtocol = osName !== 'android'\n\n  function sendIpcMessage(message) {\n    const { cmd, callback, error, payload, options } = message\n\n    if (\n      !customProtocolIpcFailed\n      && (canUseCustomProtocol || cmd === fetchChannelDataCommand)\n    ) {\n      const { contentType, data } = processIpcMessage(payload)\n\n      const headers = new Headers((options && options.headers) || {})\n      headers.set('Content-Type', contentType)\n      headers.set('Tauri-Callback', callback)\n      headers.set('Tauri-Error', error)\n      headers.set('Tauri-Invoke-Key', __TAURI_INVOKE_KEY__)\n\n      fetch(window.__TAURI_INTERNALS__.convertFileSrc(cmd, 'ipc'), {\n        method: 'POST',\n        body: data,\n        headers\n      })\n        .then((response) => {\n          const callbackId =\n            response.headers.get('Tauri-Response') === 'ok' ? callback : error\n          // we need to split here because on Android the content-type gets duplicated\n          switch ((response.headers.get('content-type') || '').split(',')[0]) {\n            case 'application/json':\n              return response.json().then((r) => [callbackId, r])\n            case 'text/plain':\n              return response.text().then((r) => [callbackId, r])\n            default:\n              return response.arrayBuffer().then((r) => [callbackId, r])\n          }\n        })\n        .then(\n          ([callbackId, data]) => {\n            window.__TAURI_INTERNALS__.runCallback(callbackId, data)\n          },\n          (e) => {\n            console.warn(\n              'IPC custom protocol failed, Tauri will now use the postMessage interface instead',\n              e\n            )\n            // failed to use the custom protocol IPC (either the webview blocked a custom protocol or it was a CSP error)\n            // so we need to fallback to the postMessage interface\n            customProtocolIpcFailed = true\n            sendIpcMessage(message)\n          }\n        )\n    } else {\n      // otherwise use the postMessage interface\n      const { data } = processIpcMessage({\n        cmd,\n        callback,\n        error,\n        options: {\n          ...options,\n          customProtocolIpcBlocked: customProtocolIpcFailed\n        },\n        payload,\n        __TAURI_INVOKE_KEY__\n      })\n      // `window.ipc.postMessage` came from `tauri-runtime-wry` > `wry` [`with_ipc_handler`](https://github.com/tauri-apps/wry/blob/a0403b9e2f1ff9d73be7dce1184f058afcaa1d82/src/lib.rs#L1130)\n      window.ipc.postMessage(data)\n    }\n  }\n\n  Object.defineProperty(window.__TAURI_INTERNALS__, 'postMessage', {\n    value: sendIpcMessage\n  })\n})()\n\n"
const rawProcess="// Copyright 2019-2024 Tauri Programme within The Commons Conservancy\n// SPDX-License-Identifier: Apache-2.0\n// SPDX-License-Identifier: MIT\n\n// this is a function and not an iife so use it carefully\n\n(function (message) {\n  if (\n    message instanceof ArrayBuffer\n    || ArrayBuffer.isView(message)\n    || Array.isArray(message)\n  ) {\n    return {\n      contentType: 'application/octet-stream',\n      data: message\n    }\n  } else {\n    const data = JSON.stringify(message, (_k, val) => {\n      // if this value changes, make sure to update it in:\n      // 1. ipc.js\n      // 2. core.ts\n      const SERIALIZE_TO_IPC_FN = '__TAURI_TO_IPC_KEY__'\n\n      if (val instanceof Map) {\n        return Object.fromEntries(val.entries())\n      } else if (val instanceof Uint8Array) {\n        return Array.from(val)\n      } else if (val instanceof ArrayBuffer) {\n        return Array.from(new Uint8Array(val))\n      } else if (\n        typeof val === 'object'\n        && val !== null\n        && SERIALIZE_TO_IPC_FN in val\n      ) {\n        return val[SERIALIZE_TO_IPC_FN]()\n      } else {\n        return val\n      }\n    })\n\n    return {\n      contentType: 'application/json',\n      data\n    }\n  }\n})\n\n"
const tick=()=>new Promise(r=>setImmediate(r))
function protocolFixture({acl=true,preLatched=false,malformed=false}={}){
 assert.equal(createHash('sha256').update(rawProtocol).digest('hex'),'d02f61f91566fb1806c6d81f87a7aaebf45b974dc922e19c96ecb21c6eff1b6c')
 assert.equal(createHash('sha256').update(rawProcess).digest('hex'),'20c66e2433712875d1ff31a1f72007ed7f7bebccdf36219228f351754a97fc2d')
 const nativeAttempts=[],unsafeEffects=[],callbacks=new Map();let seq=0,broken=preLatched
 const forbidden=new Set(['start_terminal','attach_terminal','write_terminal','close_terminal','read_session_transcript'])
 const dispatch=(cmd,payload,via)=>{
  nativeAttempts.push({cmd,via});if(forbidden.has(cmd)){
   if(acl)return {ok:false,value:cmd+' not allowed. Command not found'}
   unsafeEffects.push(cmd);return {ok:true,value:null}
  }return {ok:true,value:null}
 }
 const w={document:{addEventListener(){}},console:{warn(){}},Response,Headers,btoa,
  fetch:async(u,opts)=>{
   const cmd=decodeURIComponent(u.slice('http://ipc.localhost/'.length))
   if(broken){broken=false;throw Error('fixture protocol failure')}
   if(malformed&&cmd==='desktop_update_status')return new Response('invalid-json',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})
   const r=dispatch(cmd,JSON.parse(opts.body),'custom');return new Response(JSON.stringify(r.value),{headers:{'Content-Type':'application/json','Tauri-Response':r.ok?'ok':'error'}})
  },__TAURI_INTERNALS__:{convertFileSrc:s=>'http://ipc.localhost/'+s,runCallback(id,value){callbacks.get(Number(id))?.(value)}}}
 Object.defineProperty(w,'ipc',{value:Object.freeze({postMessage(data){const x=JSON.parse(data),r=dispatch(x.cmd,x.payload,'fallback');w.__TAURI_INTERNALS__.runCallback(r.ok?x.callback:x.error,r.value)}})})
 w.__TAURI_INTERNALS__.invoke=(cmd,payload)=>new Promise((resolve,reject)=>{
  const callback=++seq,error=++seq;callbacks.set(callback,resolve);callbacks.set(error,reject);w.__TAURI_INTERNALS__.postMessage({cmd,callback,error,payload})
 })
 w.window=w;vm.createContext(w);vm.runInContext(rawProtocol.replace('__TEMPLATE_invoke_key__','"dummy"').replace('__RAW_process_ipc_message_fn__',rawProcess).replace('__TEMPLATE_os_name__','"linux"').replace('__TEMPLATE_fetch_channel_data_command__','"fetch"'),w)
 vm.runInContext(observe.toString(),w);vm.runInContext(aclChallenge.toString(),w)
 return {w,nativeAttempts,unsafeEffects,call:(cmd,payload={})=>w.__TAURI_INTERNALS__.invoke(cmd,payload),install:()=>w.observe({folders,starts}),challenge:async mode=>{
  assert.ok(w.aclChallenge(mode));for(let i=0;i<100&&w.__folderAclChallenge.status==='pending';i++)await tick();return w.__folderAclChallenge.status
 }}
}
test('locked actual Tauri custom and fallback protocol: ACL deny-before-effects, prelatched and mid-arm negatives',async()=>{
 const good=protocolFixture();assert.equal(await good.challenge('custom'),'passed')
 assert.deepEqual(good.nativeAttempts.map(x=>x.via),['custom','custom']);assert.deepEqual(good.unsafeEffects,[])
 // Final challenge on a document whose UI route was already sealed and verified.
 good.w.__folderProof={read:()=>({bad:0,setup:false})};assert.equal(await good.challenge('fallback'),'passed')
 assert.deepEqual(good.nativeAttempts.map(x=>x.via),['custom','custom','fallback','fallback']);assert.deepEqual(good.unsafeEffects,[])
 const pre=protocolFixture({preLatched:true});await pre.call('bootstrap')
 assert.equal(await pre.challenge('custom'),'failed');assert.deepEqual(pre.nativeAttempts.map(x=>x.via),['fallback','fallback','fallback']);assert.deepEqual(pre.unsafeEffects,[])
 // R1 RED: a pre-latched protocol bypasses the fetch observer entirely.
 const red=protocolFixture({acl:false,preLatched:true});await red.call('bootstrap');assert.ok(red.install());assert.ok(red.w.__folderProof.armStart(0))
 await red.call('start_terminal',{request:{cwd:folders[0],resumePath:null,cols:120,rows:36,args:null,forceSessionLease:false}})
 assert.deepEqual(red.unsafeEffects,['start_terminal']);assert.equal(red.w.__folderProof.read().startCount,0);assert.equal(red.w.__folderProof.read().bad,0)
 // R2 GREEN: identical actual protocol reaches fake native ACL, no unsafe effect.
 const green=protocolFixture({preLatched:true});await green.call('bootstrap');assert.ok(green.install());assert.ok(green.w.__folderProof.armStart(0))
 await assert.rejects(green.call('start_terminal',{request:{cwd:folders[0],resumePath:null,cols:120,rows:36,args:null,forceSessionLease:false}}),e=>e==='start_terminal not allowed. Command not found')
 assert.deepEqual(green.unsafeEffects,[]);assert.equal(green.w.__folderProof.read().startCount,0)
 const midRed=protocolFixture({acl:false,malformed:true});assert.ok(midRed.install());assert.ok(midRed.w.__folderProof.armStart(0));await midRed.call('desktop_update_status');await midRed.call('start_terminal')
 assert.deepEqual(midRed.unsafeEffects,['start_terminal']);assert.equal(midRed.w.__folderProof.read().bad,1)
 const midGreen=protocolFixture({malformed:true});assert.ok(midGreen.install());assert.ok(midGreen.w.__folderProof.armStart(0));await midGreen.call('desktop_update_status');await assert.rejects(midGreen.call('start_terminal'),e=>e==='start_terminal not allowed. Command not found')
 assert.deepEqual(midGreen.unsafeEffects,[]);assert.equal(midGreen.w.__folderProof.read().bad,1)
 const noAcl=protocolFixture({acl:false});assert.equal(await noAcl.challenge('custom'),'failed');assert.deepEqual(noAcl.unsafeEffects,['start_terminal'])
})

// Synthetic unit shape of the hook structure is only a negative-control fixture.
// The full local Chromium mock route separately exercised the actual compiled
// product's real TerminalWorkspace ref and 16 real xterm callback delegates.
function fiberFixture({ambiguous=false,wrongId=false,badBuffer=false}={}){
 const calls=[],map=new Map(fixtureIds.map(id=>[id,function(...args){calls.push({id,args,self:this});return id===target?'match':'none'}]))
 if(wrongId){map.delete(target);map.set('foreign-terminal',()=> 'match')}
 const hook=v=>({memoizedState:{current:v},next:null})
 const workspace={__reactFiber$fixture:{memoizedState:null,return:{memoizedState:hook(map),return:null}}}
 if(ambiguous)workspace.__reactFiber$fixture.return.memoizedState.next=hook(new Map(map))
 const panes=starts.map(x=>{
  const el={isConnected:true},lines=x.text.trim().split('\r\n'),term={element:el,cols:80,write(){},buffer:{active:{length:2,getLine:i=>({translateToString:()=>badBuffer&&x.id===target?'wrong':lines[i]})}}}
  const view={__reactFiber$fixture:{memoizedState:null,return:{memoizedProps:{tab:{id:x.id,cwd:x.cwd},registerOutputReader(){}},memoizedState:hook(term),return:null}}}
  return {isConnected:true,classList:{contains:n=>n==='is-active'&&x.id===target},querySelector:s=>s==='.terminal-view'?view:s==='.xterm'?el:null}
 })
 return {map,calls,workspace,document:{querySelector:s=>s==='.terminal-workspace'?workspace:null,querySelectorAll:s=>s==='.terminal-pane'?panes:[]}}
}
test('unique exact reader Map delegates once unchanged; ambiguous/wrong ID/buffer or changed mapping rejected',()=>{
 const prior={window:globalThis.window,document:globalThis.document}
 try{
  for(const f of [fiberFixture({ambiguous:true}),fiberFixture({wrongId:true}),fiberFixture({badBuffer:true})]){
   globalThis.window={};globalThis.document=f.document;assert.equal(bindReaders(starts),false);assert.equal(f.calls.length,0)
  }
  const f=fiberFixture(),sentinel={}
  globalThis.window={};globalThis.document=f.document;assert.ok(bindReaders(starts))
  assert.equal(f.calls.length,0);assert.equal(f.map.get(target).call(sentinel,'unique diagnostic needle','en'),'match')
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].self,sentinel);assert.deepEqual(f.calls[0].args,['unique diagnostic needle','en'])
  assert.ok(expectedReadTrace(window.__folderReaders.read(),[{id:target,result:'match'}]))
  assert.equal(expectedReadTrace(window.__folderReaders.read(),[{id:fixtureIds[0],result:'match'}]),false)
  // Changing the actual ref to a different shape-identical map cannot hide.
  const ref=f.workspace.__reactFiber$fixture.return.memoizedState.memoizedState
  ref.current=new Map(f.map);assert.equal(window.__folderReaders.read().installed,false)
  ref.current=f.map;assert.equal(window.__folderReaders.read().installed,true)
  f.map.set(target,()=> 'match');assert.equal(window.__folderReaders.read().installed,false)
  assert.equal(expectedReadTrace(window.__folderReaders.read(),[{id:target,result:'match'}]),false)
 }finally{globalThis.window=prior.window;globalThis.document=prior.document}
})
test('held result must not read or select before actual keyup; delayed release still pending',()=>{
 const active=fixtureIds[15],down={kind:'down',target:'choice',committed:true,reads:28,active},repeat={kind:'repeat',target:'choice',committed:true,reads:28,active},up={kind:'up',target:'choice',committed:true,reads:28,active}
 const t={installed:true,bad:0,setup:false,keyCapture:'choice',keyFault:null,keys:[down,repeat]}
 assert.ok(keyProgress(t,'choice',false));assert.equal(keyProgress(t,'choice',true),false)
 t.keys.push(up);assert.ok(keyProgress(t,'choice',true))
 assert.throws(()=>keyProgress({...t,keys:[down,repeat,{...up,reads:29}]},'choice',true),/folder-held-choice/)
 assert.throws(()=>keyProgress({...t,keys:[down,repeat,{...up,active:target}]},'choice',true),/folder-held-choice/)
 assert.throws(()=>keyProgress({...t,keyFault:'trust',bad:1},'choice',true),/folder-held-trust/)
 assert.throws(()=>keyProgress({...t,keyFault:'focus',bad:1},'choice',true),/folder-held-focus/)
 assert.throws(()=>keyProgress({...t,keys:[down,{...repeat,committed:false},up]},'choice',true),/folder-held-repeat/)
 assert.throws(()=>keyProgress(t,'choice',false),/folder-held-order/)
})
test('bounded receipt rejects incomplete or contaminated claims; canvas/Find limitation explicit',()=>{
 const e={SOURCE_SHA:'40e7f7251df7e5ef6777c737370420bc6e1e802c',SOURCE_BRANCH:'dot/proof-terminal-folder-scope-r3-linux-native',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'123',RUNNER_OS:'Linux'}
 const c={renderEvidence:'dom',domGlyphVerified:true,witnessBackendAcl:true,nativeAclCustomDenied:true,nativeAclFallbackDenied:true,nativeAclLatchedDenied:true,nativeAclForbiddenProbeRequests:4,linuxSetupVisibleNativeClicks:18,syntheticLaunches:16,syntheticAttachments:16,realPtyStarts:0,actualXtermReaders:16,exactLiveReaderIds:true,
 globalChecked:12,globalOmitted:4,globalMatches:0,betaChecked:11,betaMatches:0,childChecked:1,childMatches:0,
 alphaChecked:4,alphaOmitted:0,alphaMatches:1,filterIntersection:true,implicitReaderCalls:0,
 heldSearchSingleCheck:true,heldResultNoReadOrSelectionUntilKeyup:true,releaseRecheck:1,exactSelectedTerminal:true,
 visibleResultFocus:true,liveBufferFind:true,visibleXtermSurface:true,wrongFolderAndSameNameDistinct:true,
 searchRouteUnexpectedTerminalOrSessionRequests:0,settingsHistoryUnchanged:true}
 const id=identity(e),r={...id,status:'passed',cases:[c],officialCliExecuted:false,pty:false,installer:false,binarySha256:'b'.repeat(64),engine:'WebKitGTK',engineVersion:'2.52.6-0ubuntu0.24.04.2'}
 const steps=stepsExpected.map((step,i)=>({step,elapsedMs:i}))
 assert.deepEqual(admit(e,r,steps).receipt,r)
 for(const x of [{...r,engine:'WebView2'},{...r,raw:'synthetic'},{...r,cases:[{...c,nativeAclFallbackDenied:false}]},{...r,cases:[{...c,alphaChecked:5}]},{...r,cases:[{...c,heldResultNoReadOrSelectionUntilKeyup:false}]},{...r,cases:[{...c,linuxSetupVisibleNativeClicks:17}]},{...r,cases:[{...c,renderEvidence:'canvas-find',domGlyphVerified:true}]}])assert.throws(()=>admit(e,x,steps))
 assert.throws(()=>admit(e,r,steps.slice(0,-1)))
 const lr={...r,cases:[{...c,renderEvidence:'canvas-find',domGlyphVerified:false}]}
 assert.deepEqual(admit(e,lr,steps).receipt,lr);assert.throws(()=>admit(e,{...lr,cases:[{...lr.cases[0],domGlyphVerified:true}]},steps))
 assert.throws(()=>identity({...e,RUNNER_OS:'Windows'}))
 const incomplete=steps.filter(x=>x.step!=='setup-launch-04-clicked');assert.throws(()=>admit(e,r,incomplete))
 assert.equal(lastKnownStage(incomplete),'setup-launch-04-armed');assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'setup-click-driver-intercepted'}),'setup-click-driver-intercepted');assert.equal(failurePhase('gtk-setup-driver-javascript'),'setup-click-driver-javascript')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'reader-map'}),'reader-map')
 assert.equal(safeFailurePhase(id,{...id,status:'failed',failurePhase:'raw-private-string'}),'unknown')
})
test('Linux setup scroll + two frames + exact hit target; no missing, covered, stale, or failed-scroll click',()=>{
 const names=['window','document','getComputedStyle','requestAnimationFrame','innerWidth','innerHeight'],prior=Object.fromEntries(names.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]))
 let nodes=[],hit=null,frames=[],scrolls=0,mode='ok'
 const button=()=>({tagName:'BUTTON',disabled:false,isConnected:true,parentElement:null,style:{visibility:'visible',display:'inline-flex',opacity:'1'},r:{left:1100,right:1138,top:40,bottom:78,width:38,height:38},
  scrollIntoView(o){assert.deepEqual(o,{block:'nearest',inline:'nearest',behavior:'instant'});scrolls++;if(mode==='throw')throw Error('fixture scroll failure');if(mode==='ok')this.r={left:700,right:738,top:40,bottom:78,width:38,height:38}},getBoundingClientRect(){return this.r},contains(other){return other===this}})
 const install=(k,v)=>Object.defineProperty(globalThis,k,{value:v,writable:true,configurable:true})
 const flush=()=>{frames.shift()?.();frames.shift()?.()}
 try{
  install('window',{});install('document',{querySelectorAll:()=>nodes,elementFromPoint:()=>hit});install('getComputedStyle',e=>e.style);install('requestAnimationFrame',f=>frames.push(f));install('innerWidth',1000);install('innerHeight',820)
  const q='.new-tab-button';assert.equal(prepareSetupClick(q),false)
  const e=button();nodes=[e,e];assert.equal(prepareSetupClick(q),false);nodes=[e];e.disabled=true;assert.equal(prepareSetupClick(q),false);e.disabled=false
  mode='throw';assert.equal(prepareSetupClick(q),false);assert.equal(readySetupClick(q),false)
  mode='no-scroll';assert.ok(prepareSetupClick(q));hit=e;flush();assert.equal(readySetupClick(q),false)
  mode='ok';assert.ok(prepareSetupClick(q));assert.equal(readySetupClick(q),false);frames.shift()();assert.equal(readySetupClick(q),false);frames.shift()();assert.equal(readySetupClick(q),true);assert.equal(readySetupClick(q,true),e)
  hit={};assert.equal(readySetupClick(q),false);hit=e;e.style.opacity='0';assert.equal(readySetupClick(q),false);e.style.opacity='1'
  nodes=[button()];assert.equal(readySetupClick(q),false);nodes=[e];e.isConnected=false;assert.equal(readySetupClick(q),false);e.isConnected=true
  assert.ok(readySetupClick(q));assert.equal(scrolls,3)
  assert.equal(setupDriverCategory({value:{error:'element click intercepted',message:'do not expose'}}),'intercepted')
  assert.equal(setupDriverCategory({value:{error:'stale element reference'}}),'stale')
  assert.equal(setupDriverCategory({value:{error:'private-raw-string'}}),'other');assert.equal(setupDriverCategory(null),'other')
 }finally{for(const k of names)if(prior[k])Object.defineProperty(globalThis,k,prior[k]);else delete globalThis[k]}
})

// Actual compiled inert receiver preflight, before expensive cargo build.
test('pinned source actual reader map and cold metadata receiver',{skip:process.env.GITHUB_ACTIONS!=='true'},async()=>{
 const {readFile,lstat,mkdir,mkdtemp,realpath,writeFile}=await import('node:fs/promises')
 const {join,dirname,basename,normalize}=await import('node:path')
 const {spawnSync}=await import('node:child_process')
 const win=process.platform==='win32',same=(a,b)=>win?normalize(a).toLowerCase()===normalize(b).toLowerCase():a===b
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REPOSITORY,'Omnividente/omp-desktop')
 assert.equal(process.env.GITHUB_REF,'refs/heads/dot/proof-terminal-folder-scope-r3-linux-native');assert.equal(process.env.SOURCE_SHA,'40e7f7251df7e5ef6777c737370420bc6e1e802c');assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1')
 const w=await readFile('product/src/TerminalWorkspace.tsx','utf8'),v=await readFile('product/src/TerminalView.tsx','utf8'),s=await readFile('product/src/terminalOutputSearch.ts','utf8'),bridge=await readFile('product/src-tauri/src/omp_bridge.rs','utf8')
 assert.ok(w.includes('const outputReaders = useRef(new Map<string, TerminalOutputReader>())')&&w.includes('outputReaders.current.get(id)?.(needle, locale)'))
 assert.ok(v.includes('findTerminalOutputRow(terminal.buffer.active, terminal.cols, needle, locale)')&&s.includes('TERMINAL_OUTPUT_TAB_LIMIT = 12')&&s.includes('TERMINAL_OUTPUT_ROW_LIMIT = 256'))
 const x=bridge.slice(bridge.indexOf('fn load_config_snapshot_with_refresh('),bridge.indexOf('pub fn refresh_config_snapshot('))
 const positions=['&["config", "list", "--json"]','load_models(','(models.join(), usage.join())','operational_config::load_catalog('].map(v=>x.indexOf(v))
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])))
 assert.ok(bridge.includes('&["models", "refresh", "--json", "--kind", "all"]')&&bridge.includes('&["usage", "--json"]'))
 const parent=await realpath(process.env.RUNNER_TEMP)
 assert.ok((await lstat(parent)).isDirectory()&&!(await lstat(parent)).isSymbolicLink())
 const child=await mkdtemp(join(parent,'native-')),root=await realpath(child)
 assert.ok(same(root,child)&&same(dirname(root),parent)&&/^native-.{6}$/.test(basename(root))&&(await lstat(root)).isDirectory()&&!(await lstat(root)).isSymbolicLink())
 const agent=join(root,'agent');await mkdir(agent,{mode:0o700});assert.ok(same(await realpath(agent),agent))
 for(const [path,value] of [[join(root,'receipt.log'),''],[join(root,'fixture-version'),'19.8.14'],[join(agent,'config.yml'),mark]])await writeFile(path,value,{flag:'wx'})
 const exe=await realpath(join(parent,win?'receiver.exe':'receiver'));assert.ok(same(exe,join(parent,win?'receiver.exe':'receiver'))&&(await lstat(exe)).isFile())
 const env={...(win?Object.fromEntries(['SystemRoot','WINDIR','SYSTEMDRIVE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])):{}),
 HOME:root,TEMP:root,TMP:root,TMPDIR:root,NATIVE_FIXTURE_PARENT:parent,NATIVE_FIXTURE:root,PI_CODING_AGENT_DIR:agent}
 const run=args=>{const r=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:8000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:65536});assert.ok(r.status===0&&r.stderr==='');return r.stdout}
 assert.ok(JSON.parse(run(['config','list','--json']))['input.confirmInterrupt'].value===true)
 assert.deepEqual(JSON.parse(run(['models','refresh','--json','--kind','all'])),{models:[]})
 assert.deepEqual(JSON.parse(run(['usage','--json'])),{reports:[]})
 assert.ok(run(['config','list']).includes('input.confirmInterrupt = true'))
 assert.ok(metadataAudit(await readFile(join(root,'receipt.log'),'utf8'),true))
})
