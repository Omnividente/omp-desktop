// Witness-only passive correlation. No product/runtime changes or input calls.
import assert from "node:assert/strict"
import {readFile,readdir} from "node:fs/promises"
import {join,resolve} from "node:path"
import {createHash} from "node:crypto"
import {createRequire} from "node:module"

const requiredSiteNames=["deviceStatus","triggerDataEvent"]
const sha=v=>createHash("sha256").update(v).digest("hex")
const isInt=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max
const exact=(v,n)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join("|")===n.slice().sort().join("|")

// Locate the actual built (not a guessed minified symbol) xterm method ranges.
// H5 uses locked xterm 6.0.0, with its existing build-time UTF8/DOM adaptations;
// these two method bodies remain the built-in DSR and non-user onData path.
export async function builtCprSites(product="product"){
 const require=createRequire(resolve(product,"package.json")),ts=require("typescript")
 const dir=join(product,"dist","assets"),names=(await readdir(dir)).filter(n=>/^[A-Za-z0-9._-]+\.js$/.test(n)).sort()
 assert.ok(names.length>0&&names.length<=160,"cpr-assets")
 const sites=[]
 for(const name of names){
  const raw=await readFile(join(dir,name))
  assert.ok(raw.length<=12*1024*1024,"cpr-asset-size")
  const text=raw.toString("utf8")
  if(!text.includes("deviceStatus(")&&!text.includes("triggerDataEvent("))continue
  const source=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
  function visit(node){
   if(ts.isMethodDeclaration(node)&&node.name&&ts.isIdentifier(node.name)&&requiredSiteNames.includes(node.name.text)){
    const method=node.name.text,body=node.getText(source)
    if(method==="deviceStatus"){
     // Exact locked built-in branches: DSR 5 -> 0n; DSR 6 -> row;colR.
     assert.ok(/case\s*5\s*:/.test(body)&&/case\s*6\s*:/.test(body)&&body.includes("triggerDataEvent")&&body.includes("activeBuffer.y")&&body.includes("activeBuffer.x")&&/\}R["'\x60]/.test(body),"cpr-device-status-body")
    }else{
     assert.ok(body.includes("_onData.fire")&&body.includes("disableStdin")&&body.includes("_onUserInput.fire"),"cpr-data-event-body")
    }
    const a=source.getLineAndCharacterOfPosition(node.getStart(source)),b=source.getLineAndCharacterOfPosition(node.end)
    sites.push({method,asset:"assets/"+name,sha256:sha(raw),start:[a.line+1,a.character+1],end:[b.line+1,b.character+1]})
   }
   ts.forEachChild(node,visit)
  }
  visit(source)
 }
 assert.deepEqual(sites.map(s=>s.method).sort(),requiredSiteNames.slice().sort(),"cpr-built-in-sites")
 return sites.sort((a,b)=>a.method.localeCompare(b.method))
}

// Standalone closure-free strict scanner for the exact ASCII DSR 6n token in
// the accepted output stream. Invalid UTF8 or unsupported ambiguity cannot
// grant authority. OSC/DCS/APC/PM/SOS strings never mint a query token.
export function makeCprScanner(){
 const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}),encoder=new TextEncoder()
 let total=0,decoded=0,state="ground",stringKind="",escStart=null,csi="",valid=true,seven=false
 const ranges=[],queries=[]
 const fail=()=>{throw Error("cpr-scanner")}
 const sourceAt=offset=>{const r=ranges.find(x=>offset>=x.begin&&offset<x.end);if(!r)fail();return {...r.source,byteInChunk:offset-r.begin}}
 function reset(){state="ground";escStart=null;csi="";valid=true;seven=false}
 function startEsc(offset){state="esc";escStart=offset;csi="";valid=true;seven=true}
 function startString(kind){state="string";stringKind=kind;escStart=null}
 function consume(cp,offset,len){
  if(cp===0x18||cp===0x1a){reset();return}
  if(state==="string"){
   if(cp===0x9c||cp===7&&stringKind==="osc"){reset();return}
   if(cp===27)state="string-esc"
   return
  }
  if(state==="string-esc"){
   if(cp===0x5c||cp===0x9c){reset();return}
   if(cp!==27)state="string"
   return
  }
  if(cp===27){startEsc(offset);return}
  if(cp===0x9b){state="csi";escStart=offset;csi="";valid=true;seven=false;return}
  if([0x90,0x98,0x9d,0x9e,0x9f].includes(cp)){startString(cp===0x9d?"osc":"other");return}
  if(cp===0x9c){reset();return}
  if(state==="ground")return
  if(state==="esc"){
   if(cp===0x5b){state="csi";return}
   if([0x5d,0x50,0x58,0x5e,0x5f].includes(cp)){startString(cp===0x5d?"osc":"other");return}
   if(cp>=0x20&&cp<=0x2f){state="esc-intermediate";return}
   if(cp<=0x1f){valid=false;return}
   reset();return
  }
  if(state==="esc-intermediate"){
   if(cp>=0x20&&cp<=0x2f)return
   if(cp<=0x1f)return
   reset();return
  }
  if(state==="csi"){
   if(cp>=0x20&&cp<=0x3f){
    if(csi.length>=64)fail()
    csi+=String.fromCharCode(cp);return
   }
   if(cp<=0x1f||cp===0x7f){valid=false;return}
   if(cp>=0x40&&cp<=0x7e){
    if(seven&&valid&&csi==="6"&&cp===110&&offset+len-escStart===4){
     if(queries.length>=12)fail()
     const first=sourceAt(escStart),last=sourceAt(offset)
     if(first.generation!==last.generation)fail()
     queries.push({kind:"CSI-6-n",ordinal:queries.length+1,startOffset:escStart,endOffset:offset+len,first,last,queryAtMs:Date.now()})
    }
    reset();return
   }
   reset();return
  }
  fail()
 }
 return {queries,feed(bytes,source){
  if(!(bytes instanceof Uint8Array)||!bytes.length||ranges.length>=256||total+bytes.length>1048576)fail()
  ranges.push({begin:total,end:total+bytes.length,source});total+=bytes.length
  const text=decoder.decode(bytes,{stream:true})
  for(const char of text){const len=encoder.encode(char).length;consume(char.codePointAt(0),decoded,len);decoded+=len}
  if(decoded>total)fail()
 },summary(){return {totalBytes:total,decodedBytes:decoded,pieces:ranges.length,state,sourcePieces:ranges.map(r=>({begin:r.begin,end:r.end,...r.source}))}}}
}

// Closure-free stack classifier, raw stack used in memory only. Match actual
// loaded asset path AND coordinates inside the AST-verified method ranges.
export function cprStackFrames(stack,sites,pageUrl){
 if(typeof stack!=="string"||stack.length>65536)return null
 let page
 try{page=new URL(pageUrl)}catch{return null}
 const found={}
 for(const line of stack.split("\n")){
  const m=/^\s*(?:at\s+)?([A-Za-z_$][\w$.]*)\s*(?:@|\()\s*(.+):(\d+):(\d+)\)?\s*$/.exec(line)
  if(!m)continue
  const method=m[1].split(".").at(-1),site=sites.find(x=>x.method===method)
  if(!site)continue
  let url
  try{url=new URL(m[2],page)}catch{continue}
  const ln=Number(m[3]),col=Number(m[4]),inRange=(ln>site.start[0]||ln===site.start[0]&&col>=site.start[1])&&(ln<site.end[0]||ln===site.end[0]&&col<site.end[1])
  if(url.protocol===page.protocol&&url.host===page.host&&url.pathname==="/"+site.asset&&!url.search&&!url.hash&&inRange&&ln>=1&&col>=1){
   if(found[method])return null
   found[method]={method,asset:site.asset,line:ln,column:col}
  }
 }
 return found.deviceStatus&&found.triggerDataEvent?[found.deviceStatus,found.triggerDataEvent]:null
}


// Closure-free renderer probe. The unmodified Tauri 2.13.1 APIs are
// nonwritable; observe actual custom-protocol fetch, exposed callback Map
// and exact Wry dynamic native fallback sink. Return original promise and
// callback result, never send any IPC.
export function installCprTrace(workspace,sites,scannerFactory,stackClassifier){
 const internals=window.__TAURI_INTERNALS__,callbackMap=internals?.callbacks
 const page=location.href,startedAtMs=Date.now(),trace={armedAtMs:startedAtMs,finishedAtMs:null,status:"unavailable",reason:null,restored:false,hookState:"not-installed",fallbackObserved:false,start:null,listener:null,attachment:null,sessionReads:[],queries:[],replies:[],duplicates:0,otherWrites:0,transport:null}
 let scanner,active=false,firstFailure=null,originalFetch,originalGet,originalPost,fetchWrapper,getWrapper,postWrapper,nativeHandler,facade,facadeDesc,control,unsafe=false
 const slots=[]
 const calls=new Map(),eventHandlers=new Map(),deferred=[]
 let pendingBytes=0,sequence=null,streamGeneration=null,lastQuery=0,commandSeq=0
 const isInt=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max
 const id=v=>typeof v==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(v)
 const validCoord=(v,max)=>isInt(v,1,max)
 function reject(code){if(!firstFailure)firstFailure=code}
 function need(ok,code){if(!ok)throw Error(code)}
 const knownCommands=["start_terminal","plugin:event|listen","attach_terminal","write_terminal","write_terminal_binary","get_session_effort_state"]
 const urls=new Map()
 function decode(data){
  need(typeof data==="string"&&data.length<=1398104&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data),"cpr-output-base64")
  const text=atob(data);need(btoa(text)===data,"cpr-output-base64")
  return Uint8Array.from(text,x=>x.charCodeAt(0))
 }
 function feed(bytes,src){if(bytes.length)scanner.feed(bytes,src)}
 function outputEvent(payload){
  need(trace.start&&payload&&payload.terminalId===trace.start.terminalId&&isInt(payload.generation,1)&&isInt(payload.seq,1),"cpr-output-owner")
  const raw=decode(payload.data);need(raw.length>0,"cpr-output-empty")
  if(streamGeneration===null){
   pendingBytes+=raw.length;need(deferred.length<128&&pendingBytes<=1048576,"cpr-deferred-limit")
   deferred.push({generation:payload.generation,seq:payload.seq,raw});return
  }
  acceptLive({generation:payload.generation,seq:payload.seq,raw})
 }
 function acceptLive(v){
  need(v.generation===streamGeneration,"cpr-output-generation")
  if(v.seq<=sequence){need(++trace.duplicates<=128,"cpr-duplicate-limit");return}
  need(v.seq===sequence+1,"cpr-output-gap")
  sequence=v.seq
  feed(v.raw,{kind:"live",generation:v.generation,firstSeq:v.seq,lastSeq:v.seq})
 }
 function saveAttachment(v){
  need(trace.start&&trace.listener?.accepted===true&&!trace.attachment&&v&&isInt(v.generation,1)&&v.truncated===false&&v.droppedBytes===0&&v.exited===false&&v.baselineReset===true,"cpr-attachment-state")
  const bytes=decode(v.data)
  if(bytes.length)need(v.firstSeq===1&&isInt(v.lastSeq,1)&&v.nextSeq===v.lastSeq+1,"cpr-attachment-seq")
  else need(v.firstSeq===null&&v.lastSeq===null&&v.nextSeq===1,"cpr-attachment-empty")
  streamGeneration=v.generation;sequence=v.lastSeq??0
  trace.attachment={accepted:true,generation:v.generation,firstSeq:v.firstSeq,lastSeq:v.lastSeq,nextSeq:v.nextSeq,bytes:bytes.length}
  if(bytes.length)feed(bytes,{kind:"replay",generation:v.generation,firstSeq:v.firstSeq,lastSeq:v.lastSeq})
  for(const entry of deferred)acceptLive(entry)
  deferred.length=0;pendingBytes=0
 }
 function handleSuccess(call,v){
  need(!call.settled&&call.transport===true,"cpr-callback-transport")
  call.settled=true
  if(call.kind==="start"){
   need(!trace.start&&v&&id(v.terminalId)&&isInt(v.processId,1,2147483647)&&isInt(v.toolApprovalScope,0)&&v.effortBridge===true&&v.cwd===workspace,"cpr-start-receipt")
   trace.start={terminalId:v.terminalId,processId:v.processId,scope:v.toolApprovalScope,accepted:true,callbackId:call.success,requestAtMs:call.at,ackAtMs:Date.now()}
  }else if(call.kind==="listener"){
   need(trace.listener&&!trace.listener.accepted&&isInt(v,0,0xffffffff)&&(trace.listener.eventId===null||trace.listener.eventId===v),"cpr-listen-receipt")
   trace.listener.accepted=true;trace.listener.listenerId=v;trace.listener.callbackId=call.success;trace.listener.ackAtMs=Date.now()
  }else if(call.kind==="attach"){
   saveAttachment(v);trace.attachment.callbackId=call.success;trace.attachment.requestAtMs=call.at;trace.attachment.ackAtMs=Date.now()
  }else if(call.kind==="write"){
   need(call.replay&&v==null,"cpr-write-receipt")
   call.replay.ackAtMs=Date.now();call.replay.ackCallbackId=call.success;call.replay.ackAccepted=true
  }else if(call.kind==="effort"){
   if(v===null)return
   need(v&&trace.start&&v.terminalId===call.terminalId&&v.scope===call.scope&&v.generation===call.generation&&id(v.sessionId)&&isInt(v.runtimeGeneration,0)&&typeof v.provider==="string"&&typeof v.modelId==="string"&&v.provider.length<=128&&v.modelId.length<=128,"cpr-effort-binding")
   need(trace.sessionReads.length<24,"cpr-effort-limit")
   trace.sessionReads.push({terminalId:v.terminalId,scope:v.scope,generation:v.generation,runtimeGeneration:v.runtimeGeneration,sessionId:v.sessionId,model:v.provider+"/"+v.modelId,canSet:v.canSet===true,configuredLevel:v.configuredLevel??null,effectiveLevel:v.effectiveLevel??null,callbackId:call.success,requestAtMs:call.at,ackAtMs:Date.now()})
  }
 }
 function watchCallback(callbackId,value){
  try{
   if(eventHandlers.has(callbackId)){
    const handler=eventHandlers.get(callbackId)
    need(trace.listener&&value?.event===handler.event&&isInt(value.id,0,0xffffffff)&&(trace.listener.eventId===null||trace.listener.eventId===value.id)&&(!trace.listener.accepted||trace.listener.listenerId===value.id),"cpr-output-event")
    trace.listener.eventId=value.id;outputEvent(value.payload)
    return
   }
   const entry=calls.get(callbackId)
   if(!entry)return
   if(entry.error){entry.call.settled=true;reject("cpr-ipc-error");return}
   handleSuccess(entry.call,value)
  }catch(err){reject(/^cpr-[a-z-]+$/.test(err?.message)?err.message:"cpr-callback")}
 }
 function addCall(kind,headers,extra={}){
  const success=Number(headers.get("Tauri-Callback")),error=Number(headers.get("Tauri-Error"))
  need(headers.get("Tauri-Callback")!==null&&headers.get("Tauri-Error")!==null&&isInt(success,0,0xffffffff)&&isInt(error,0,0xffffffff)&&success!==error&&!calls.has(success)&&!calls.has(error)&&!eventHandlers.has(success)&&!eventHandlers.has(error)&&commandSeq<64,"cpr-callback-id")
  const call={kind,commandSeq:++commandSeq,at:Date.now(),success,error,transport:false,settled:false,...extra}
  calls.set(success,{call,error:false});calls.set(error,{call,error:true})
  return call
 }
 function observeFetch(args){
  if(typeof args[0]!=="string"||!urls.has(args[0]))return null
  const command=urls.get(args[0]),options=args[1]
  need(options?.method==="POST"&&typeof options.body==="string"&&options.body.length<=65536&&options.headers&&typeof options.headers.get==="function","cpr-ipc-shape")
  const v=JSON.parse(options.body),headers=options.headers
  if(command==="start_terminal"){
   need(!trace.start&&![...calls.values()].some(e=>e.call.kind==="start")&&v.request?.cwd===workspace&&v.request.resumePath===null&&v.request.args===null,"cpr-start-target")
   return addCall("start",headers)
  }
  if(command==="plugin:event|listen"){
   if(typeof v.event!=="string"||!v.event.startsWith("pty-output:"))return null
   need(trace.start&&v.event==="pty-output:"+trace.start.terminalId&&!trace.listener&&isInt(v.handler,0,0xffffffff)&&!eventHandlers.has(v.handler)&&!calls.has(v.handler),"cpr-listen-owner")
   trace.listener={terminalId:trace.start.terminalId,event:v.event,handlerId:v.handler,eventId:null,accepted:false,requestAtMs:Date.now()}
   eventHandlers.set(v.handler,{event:v.event})
   const call=addCall("listener",headers);need(call.success!==v.handler&&call.error!==v.handler,"cpr-listen-handler-id");return call
  }
  if(command==="attach_terminal"){
   need(trace.start&&v.request?.terminalId===trace.start.terminalId&&id(v.request.attachmentId)&&v.request.generation===null&&v.request.afterSeq===null&&!trace.attachment&&![...calls.values()].some(e=>e.call.kind==="attach"),"cpr-attach-target")
   return addCall("attach",headers)
  }
  if(command==="get_session_effort_state"){
   if(!trace.start)return null
   const q=v.request
   need(q&&q.terminalId===trace.start.terminalId&&q.expectedScope===trace.start.scope&&isInt(q.expectedGeneration,0),"cpr-effort-target")
   return addCall("effort",headers,{terminalId:q.terminalId,scope:q.expectedScope,generation:q.expectedGeneration})
  }
  if(command==="write_terminal_binary"){
   // In this very small pre-pointer route, xterm's CPR uses text onData,
   // never binary. Any binary write makes attribution unavailable.
   reject("cpr-binary-write")
   return null
  }
  if(command==="write_terminal"){
   need(trace.start&&v.terminalId===trace.start.terminalId&&typeof v.data==="string","cpr-write-target")
   const m=/^\x1b\[(\d{1,5});(\d{1,5})R$/.exec(v.data)
   if(!m){need(++trace.otherWrites<=128,"cpr-other-write-limit");reject("cpr-other-write");return null}
   const row=Number(m[1]),col=Number(m[2])
   // Capture enough synchronous frames for the Tauri IPC stack. If the
   // engine exposes a writable stackTraceLimit, restore it immediately.
   let stack,limit=Object.getOwnPropertyDescriptor(Error,"stackTraceLimit")
   try{if(limit?.writable&&typeof limit.value==="number"&&limit.value<64)Error.stackTraceLimit=64;stack=new Error().stack}
   finally{if(limit?.writable&&typeof limit.value==="number"&&Error.stackTraceLimit!==limit.value)Error.stackTraceLimit=limit.value}
   const frames=stackClassifier(stack,sites,page)
   need(validCoord(row,1000)&&validCoord(col,2000)&&v.data==="\x1b["+row+";"+col+"R"&&frames&&trace.attachment&&streamGeneration!==null,"cpr-built-in-origin")
   const query=scanner.queries[lastQuery]
   need(query&&query.ordinal===lastQuery+1&&query.first.generation===streamGeneration,"cpr-query-unmatched")
   lastQuery++
   const call=addCall("write",headers)
   const record={ordinal:lastQuery,queryOrdinal:query.ordinal,terminalId:v.terminalId,generation:streamGeneration,row,col,writeAtMs:call.at,commandSeq:call.commandSeq,successCallback:call.success,frames,ackAccepted:false,ackAtMs:null}
   trace.replies.push(record);call.replay=record;return call
  }
  return null
 }
 // The Wry 0.58.2 WebKitGTK IPC facade is immutable. It dynamically calls
 // window.webkit.messageHandlers['ipc'].postMessage(x); the native method is
 // the only actual fallback sink we can passively cover without reading x.
 // If this exact facade or stable native handler is absent/unwrappable,
 // attribution is unavailable. Never replace the frozen facade itself.
 function nativeFacadeExact(){
  try{
   const desc=Object.getOwnPropertyDescriptor(window,"ipc")
   return !!facadeDesc&&sameDescriptor(desc,facadeDesc)&&window.ipc===facade&&Object.isFrozen(facade)&&
    Function.prototype.toString.call(facade.postMessage).replace(/\s/g,"")==="function(x){window.webkit.messageHandlers['ipc'].postMessage(x)}"&&
    window.webkit.messageHandlers.ipc===nativeHandler&&window.webkit.messageHandlers.ipc===nativeHandler
  }catch{return false}
 }
 function sameDescriptor(a,b){
  if(!a||!b)return a===b
  return ["value","writable","get","set","enumerable","configurable"].every(k=>Object.hasOwn(a,k)===Object.hasOwn(b,k)&&Object.is(a[k],b[k]))
 }
 function makeSlot(owner,key,wrapper,original,controlSlot=false){
  const before=Object.getOwnPropertyDescriptor(owner,key)
  need(Object.is(owner[key],original)&&(!before?Object.isExtensible(owner):before.configurable||("value"in before&&before.writable)),"cpr-tap-descriptor")
  const after=controlSlot?{value:wrapper,writable:false,configurable:true,enumerable:false}:before&&"value"in before?{...before,value:wrapper}:{value:wrapper,writable:true,configurable:true,enumerable:before?.enumerable??false}
  const slot={owner,key,wrapper,original,before,after,attempted:false,controlSlot}
  slots.push(slot)
  return slot
 }
 function atSlot(slot,where,expected){
  try{return sameDescriptor(Object.getOwnPropertyDescriptor(slot.owner,slot.key),where)&&Object.is(slot.owner[slot.key],expected)&&(!slot.controlSlot||expected!==undefined||!(slot.key in slot.owner))}catch{return false}
 }
 function installSlot(slot){
  slot.attempted=true
  Object.defineProperty(slot.owner,slot.key,slot.after)
  need(atSlot(slot,slot.after,slot.wrapper),"cpr-tap-install")
 }
 function restore(){
  // Already-returned closures and pending promise handlers are inert after
  // this point; only the original functions are ever invoked by them.
  active=false
  let ok=!unsafe
  for(const slot of [...slots].reverse()){
   if(!slot.attempted)continue
   try{
    if(atSlot(slot,slot.before,slot.original))continue
    if(!atSlot(slot,slot.after,slot.wrapper)){ok=false;continue}
    if(slot.before)Object.defineProperty(slot.owner,slot.key,slot.before)
    else if(!Reflect.deleteProperty(slot.owner,slot.key))ok=false
   }catch{ok=false}
   if(!atSlot(slot,slot.before,slot.original))ok=false
  }
  if(slots.some(x=>x.attempted)){
   ok=ok&&slots.every(x=>atSlot(x,x.before,x.original))&&nativeFacadeExact()
  }
  return ok
 }
 try{
  // An existing control can never be mistaken for our verified absence.
  if("__nativeCprTrace" in window){unsafe=true;throw Error("cpr-tap-existing")}
  need(internals&&typeof internals.convertFileSrc==="function"&&callbackMap instanceof Map&&Object.isExtensible(callbackMap)&&typeof window.fetch==="function","cpr-tap-unavailable")
  for(const name of knownCommands){const url=internals.convertFileSrc(name,"ipc");need(typeof url==="string"&&!urls.has(url),"cpr-ipc-url");urls.set(url,name)}
  facadeDesc=Object.getOwnPropertyDescriptor(window,"ipc");facade=window.ipc;nativeHandler=window.webkit?.messageHandlers?.ipc
  need(facadeDesc&&"value"in facadeDesc&&facadeDesc.value===facade&&facadeDesc.configurable===false&&facadeDesc.writable===false&&nativeHandler&&typeof nativeHandler.postMessage==="function"&&nativeFacadeExact(),"cpr-fallback-tap-unavailable")
  originalFetch=window.fetch;originalGet=callbackMap.get;originalPost=nativeHandler.postMessage;scanner=scannerFactory();trace.queries=scanner.queries
  fetchWrapper=function(...args){
   let call=null
   if(active&&!firstFailure)try{call=observeFetch(args)}catch(err){reject(/^cpr-[a-z-]+$/.test(err?.message)?err.message:"cpr-fetch-observer")}
   const promise=Reflect.apply(originalFetch,this,args)
   if(call)try{promise.then(response=>{
    if(!active)return
    try{call.transport=response.ok===true&&response.headers.get("Tauri-Response")==="ok";if(!call.transport)reject("cpr-custom-protocol-status")}catch{reject("cpr-custom-protocol-status")}
   },()=>{if(active)reject("cpr-custom-protocol-fallback")})}catch{reject("cpr-custom-protocol-unobserved")}
   return promise
  }
  getWrapper=function(callbackId){
   const f=Reflect.apply(originalGet,this,[callbackId])
   if(!active||firstFailure||this!==callbackMap||typeof f!=="function"||!calls.has(callbackId)&&!eventHandlers.has(callbackId))return f
   return function(...args){if(active&&!firstFailure)watchCallback(callbackId,args[0]);return Reflect.apply(f,this,args)}
  }
  postWrapper=function(...args){
   if(active){trace.fallbackObserved=true;reject("cpr-native-fallback")}
   return Reflect.apply(originalPost,this,args)
  }
  // Prepare all descriptors before touching any native or renderer slot.
  makeSlot(window,"fetch",fetchWrapper,originalFetch)
  makeSlot(callbackMap,"get",getWrapper,originalGet)
  makeSlot(nativeHandler,"postMessage",postWrapper,originalPost)
  control={peek:()=>peek(),finish:()=>finish()}
  makeSlot(window,"__nativeCprTrace",control,undefined,true)
  for(const slot of slots)installSlot(slot)
  need(nativeFacadeExact()&&slots.every(x=>atSlot(x,x.after,x.wrapper)),"cpr-tap-install")
  active=true;trace.hookState="installed";trace.status="observed";trace.transport="tauri-custom-fetch-callback"
 }catch(err){
  reject(/^cpr-[a-z-]+$/.test(err?.message)?err.message:"cpr-tap-install")
  const attempted=slots.some(x=>x.attempted)
  const restored=restore()
  trace.hookState=restored?(attempted?"restored":"not-installed"):"unknown"
 }

 // No raw transport bytes, callback function source, invocation keys, paths,
 // raw stack or unrelated arguments leave this closure.
 const peek=()=>({failed:firstFailure!==null,ready:!!trace.start&&trace.listener?.accepted===true&&!!trace.attachment&&trace.sessionReads.length>0&&deferred.length===0&&pendingBytes===0&&[...calls.values()].every(e=>e.call.settled)&&trace.queries.length===trace.replies.length&&trace.replies.every(x=>x.ackAccepted)&&scanner?.summary().decodedBytes===scanner?.summary().totalBytes&&scanner?.summary().state==="ground"})
 const finish=()=>{
  trace.finishedAtMs=Date.now()
  try{
   if(!active||!nativeFacadeExact()||!slots.every(x=>atSlot(x,x.after,x.wrapper)))unsafe=true
   if(!trace.start||!trace.listener?.accepted||!trace.attachment||!trace.sessionReads.length||deferred.length||pendingBytes||[...calls.values()].some(e=>!e.call.settled))reject("cpr-tap-incomplete")
   trace.stream=scanner?.summary()??null;trace.lastSeq=sequence;trace.generation=streamGeneration
   if(trace.queries.length!==trace.replies.length||trace.replies.some(x=>!x.ackAccepted)||trace.stream?.decodedBytes!==trace.stream?.totalBytes||trace.stream?.state!=="ground")reject("cpr-trace-unsettled")
  }finally{
   trace.restored=restore()
   trace.hookState=trace.restored?"restored":"unknown"
   if(!trace.restored)reject("cpr-tap-restore")
   if(firstFailure){trace.status="unavailable";trace.reason=firstFailure}
   deferred.length=0
  }
  return JSON.parse(JSON.stringify(trace))
 }
 return {armed:active,hookState:trace.hookState,code:firstFailure,armedAtMs:startedAtMs}
}


// Both driver and independent receipt reader apply the same strict relation;
// the receipt contains bounded actual event/transport/sequence metadata, not
// raw PTY output, request bodies, invocation credentials or raw stacks.
export function matchCprAttribution(trace,expected,event,sites){
 const need=(v,code)=>{if(!v)throw Error(code)}
 const time=v=>isInt(v,1,Number.MAX_SAFE_INTEGER)
 const ordered=(...v)=>v.every(time)&&v.every((n,i)=>i===0||n>=v[i-1])
 const coords=(v)=>v&&isInt(v.row,1,1000)&&isInt(v.col,1,2000)
 const source=(p)=>exact(p,["kind","generation","firstSeq","lastSeq","byteInChunk"])&&["replay","live"].includes(p.kind)&&isInt(p.generation,1)&&isInt(p.firstSeq,1)&&isInt(p.lastSeq,p.firstSeq)&&isInt(p.byteInChunk,0,1048575)
 need(trace?.status==="observed"&&trace.reason===null&&trace.restored===true&&trace.hookState==="restored"&&trace.fallbackObserved===false&&trace.transport==="tauri-custom-fetch-callback"&&ordered(trace.armedAtMs,trace.finishedAtMs),"cpr-observation-unavailable")
 const st=trace.start,at=trace.attachment,ls=trace.listener
 need(st&&st.accepted===true&&st.processId===expected.pid&&isInt(st.scope,0)&&typeof st.terminalId==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(st.terminalId)&&ordered(trace.armedAtMs,st.requestAtMs,st.ackAtMs,trace.finishedAtMs),"cpr-start-identity")
 need(ls&&ls.accepted===true&&ls.terminalId===st.terminalId&&ls.event==="pty-output:"+st.terminalId&&isInt(ls.handlerId,0,0xffffffff)&&isInt(ls.listenerId,0,0xffffffff)&&(ls.eventId===null||ls.eventId===ls.listenerId)&&ordered(st.ackAtMs,ls.requestAtMs,ls.ackAtMs,trace.finishedAtMs),"cpr-listen-identity")
 need(at&&at.accepted===true&&isInt(at.generation,1)&&trace.generation===at.generation&&isInt(at.bytes,0,1048576)&&ordered(ls.ackAtMs,at.requestAtMs,at.ackAtMs,trace.finishedAtMs),"cpr-attachment-identity")
 need(at.bytes?(at.firstSeq===1&&isInt(at.lastSeq,1)&&at.nextSeq===at.lastSeq+1):(at.firstSeq===null&&at.lastSeq===null&&at.nextSeq===1),"cpr-attachment-seq")
 need(Array.isArray(trace.sessionReads)&&trace.sessionReads.length>=1&&trace.sessionReads.length<=24,"cpr-session-read")
 const session=trace.sessionReads.at(-1)
 need(trace.sessionReads.every(x=>x.terminalId===st.terminalId&&x.scope===st.scope&&x.generation===session.generation&&x.runtimeGeneration===session.runtimeGeneration&&x.sessionId===expected.id&&x.model===expected.model&&isInt(x.generation,0)&&isInt(x.runtimeGeneration,0)&&ordered(st.ackAtMs,x.requestAtMs,x.ackAtMs,trace.finishedAtMs))&&session.canSet===true&&session.configuredLevel===null&&session.effectiveLevel===expected.effective,"cpr-session-identity")
 const stream=trace.stream,pieces=stream?.sourcePieces
 need(stream&&stream.state==="ground"&&isInt(stream.totalBytes,4,1048576)&&stream.decodedBytes===stream.totalBytes&&Array.isArray(pieces)&&pieces.length===stream.pieces&&pieces.length>=1&&pieces.length<=256,"cpr-output-stream")
 let offset=0,seq=at.lastSeq??0
 for(const [i,p] of pieces.entries()){
  need(exact(p,["begin","end","kind","generation","firstSeq","lastSeq"])&&p.begin===offset&&isInt(p.end,p.begin+1,1048576)&&p.generation===at.generation,"cpr-output-piece")
  if(i===0&&at.bytes){
   need(p.kind==="replay"&&p.firstSeq===at.firstSeq&&p.lastSeq===at.lastSeq&&p.end-p.begin===at.bytes,"cpr-output-replay")
  }else{
   need(p.kind==="live"&&p.firstSeq===seq+1&&p.lastSeq===p.firstSeq,"cpr-output-live-seq")
   seq=p.lastSeq
  }
  offset=p.end
 }
 need(offset===stream.totalBytes&&trace.lastSeq===seq&&(pieces.some(p=>p.kind==="live")?ls.eventId===ls.listenerId:true)&&isInt(trace.duplicates,0,128)&&trace.otherWrites===0,"cpr-output-boundary")
 function sourceMatches(p,offset){
  if(!source(p))return false
  const range=pieces.find(x=>offset>=x.begin&&offset<x.end)
  return !!range&&p.kind===range.kind&&p.generation===range.generation&&p.firstSeq===range.firstSeq&&p.lastSeq===range.lastSeq&&p.byteInChunk===offset-range.begin
 }
 const qs=trace.queries,rs=trace.replies
 need(Array.isArray(qs)&&Array.isArray(rs)&&qs.length>=1&&qs.length<=12&&rs.length===qs.length,"cpr-query-response-count")
 const callbackIds=[st.callbackId,ls.handlerId,ls.callbackId,at.callbackId,...trace.sessionReads.map(x=>x.callbackId)]
 need(callbackIds.every(x=>isInt(x,0,0xffffffff))&&new Set(callbackIds).size===callbackIds.length,"cpr-callback-identity")
 const used=new Set(callbackIds)
 let lastOffset=-1,lastCommand=0
 for(let i=0;i<qs.length;i++){
  const q=qs[i],r=rs[i]
  need(q.kind==="CSI-6-n"&&q.ordinal===i+1&&isInt(q.startOffset,0,stream.totalBytes-4)&&q.startOffset>=lastOffset&&q.endOffset===q.startOffset+4&&sourceMatches(q.first,q.startOffset)&&sourceMatches(q.last,q.endOffset-1)&&ordered(at.requestAtMs,q.queryAtMs,trace.finishedAtMs),"cpr-query-source")
  lastOffset=q.endOffset
  need(r.ordinal===i+1&&r.queryOrdinal===q.ordinal&&r.terminalId===st.terminalId&&r.generation===at.generation&&coords(r)&&ordered(q.queryAtMs,r.writeAtMs,r.ackAtMs,trace.finishedAtMs)&&r.ackAccepted===true&&r.ackCallbackId===r.successCallback&&isInt(r.commandSeq,lastCommand+1,64)&&isInt(r.successCallback,0,0xffffffff)&&!used.has(r.successCallback),"cpr-response-source")
  used.add(r.successCallback);lastCommand=r.commandSeq
  need(Array.isArray(r.frames)&&r.frames.length===2&&r.frames.every((f,j)=>{
   const site=sites.find(s=>s.method===requiredSiteNames[j])
   return exact(f,["method","asset","line","column"])&&site&&f.method===site.method&&f.asset===site.asset&&isInt(f.line,1)&&isInt(f.column,1)&&(f.line>site.start[0]||f.line===site.start[0]&&f.column>=site.start[1])&&(f.line<site.end[0]||f.line===site.end[0]&&f.column<site.end[1])
  }),"cpr-built-in-stack")
 }
 need(event&&event.kind==="key-paste"&&event.category==="cursor-report-shaped"&&event.pid===expected.pid&&event.instance===expected.instance&&event.id===expected.id&&event.seq===1&&coords(event.cpr)&&time(event.cpr.atMs)&&event.cpr.atMs>=trace.armedAtMs&&event.cpr.atMs<=trace.finishedAtMs,"cpr-observer-event")
 // Actual wall-clock ordering from product process and owned WebView. A
 // small millisecond quantization tolerance only; multiple same-coordinate
 // candidates in the bounded interval is ambiguity, never a count credit.
 const candidates=rs.filter(r=>r.row===event.cpr.row&&r.col===event.cpr.col&&event.cpr.atMs>=r.writeAtMs-2&&event.cpr.atMs-r.writeAtMs<=250)
 need(candidates.length===1,"cpr-observer-correlation")
 const r=candidates[0],q=qs[r.queryOrdinal-1]
 need(event.cpr.atMs>=q.queryAtMs&&event.cpr.atMs>=st.ackAtMs,"cpr-observer-time")
 return {pid:event.pid,instance:event.instance,id:event.id,seq:event.seq,row:event.cpr.row,col:event.cpr.col,eventAtMs:event.cpr.atMs,terminalId:r.terminalId,scope:st.scope,generation:session.generation,runtimeGeneration:session.runtimeGeneration,outputGeneration:r.generation,queryOrdinal:q.ordinal,writeOrdinal:r.ordinal}
}
