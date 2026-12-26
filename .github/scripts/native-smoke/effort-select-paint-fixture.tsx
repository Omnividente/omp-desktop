// Read-only diagnostic harness. Exact product SessionControls and CSS, synthetic
// bridge only. No Tauri native process, user profiles, runtime/provider or PTY.
import React from "react"
import {createRoot} from "react-dom/client"
import {SessionControls} from "../../../src/SessionControls"
import "../../../src/App.css"
const route=/^\/(baseline|overlay)-(arrow|text|webdriver)$/.exec(location.pathname)
if(!route)throw Error("fixture-route")
const variant=route[1],part=route[2]
document.documentElement.dataset.desktopTheme="dark"
const first="fixture-local/gpt-5.3-codex",provider="fixture-local",modelId="gpt-5.3-codex"
const tab={id:"owned-paint-tab",processId:101,toolApprovalScope:1,effortBridge:true,label:"Synthetic paint test",cwd:"/fixture/project",sessionId:null,sessionPath:null,pinnedTitle:null,status:"running",statusCode:null,activity:"idle",success:null,kind:"agent",switching:false,switchRecovery:null,currentThinking:null,currentThinkingConfigured:null,selection:{phase:"waiting"},requiresLiveSelection:false,primaryProviderPinned:false,primaryProviderPinPending:false}
const state={terminalId:tab.id,scope:1,generation:0,runtimeGeneration:1,sessionId:"synthetic-fresh",sessionPath:"/fixture/future.jsonl",boundSessionPath:null,provider,modelId,configuredLevel:null as string|null,effectiveLevel:"xhigh",supportedLevels:["off","low","medium","high","xhigh"],canSet:true}
const fixture={
 reads:0,writes:[] as string[],changes:[] as {value:string;trusted:boolean}[],pending:false,forbidden:0,
 native:null as HTMLSelectElement|null,remote:"fixed",release:null as (()=>void)|null,
 variant,part,events:[] as {kind:string;target:string;trusted:boolean;x:number|null;y:number|null;button:number|null;active:string;documentFocus:boolean}[],overflow:false,
 ipc:[] as {kind:"get"|"guard"|"set";seq:number;events:number;reads:number;writes:number;focus:boolean;hidden:boolean;native:boolean;level:string|null;allowed:boolean|null}[],
 ipcOverflow:false,
 log(kind:"get"|"guard"|"set",level:string|null=null,allowed:boolean|null=null){
  if(this.ipc.length>=40){this.ipcOverflow=true;return}
  this.ipc.push({kind,seq:this.ipc.length+1,events:this.events.length,reads:this.reads,writes:this.writes.length,
   focus:document.hasFocus(),hidden:document.hidden,native:!!this.native&&document.activeElement===this.native,level,allowed})
 },
 arm(el:HTMLSelectElement){
  this.native=el;this.events=[];this.overflow=false;return true
 },
 ack(){
  if(!this.pending||!this.release){this.forbidden++;throw Error("ack-fixture")}
  const release=this.release;this.release=null;release();return true
 },
 setRemote(mode:string){
  if(this.pending||
     (mode==="auto"&&(this.remote!=="fixed"||state.configuredLevel!=="xhigh"))||
     (mode==="unsupported"&&(this.remote!=="auto"||state.configuredLevel!=="auto"))||
     !["auto","unsupported"].includes(mode)){this.forbidden++;throw Error("remote-fixture")}
  this.remote=mode
  if(mode==="auto"){state.configuredLevel="auto";state.effectiveLevel="xhigh"}
  else{state.configuredLevel=null;state.supportedLevels=[];state.canSet=false}
  return true
 }
}
const w=window as any;w.paintFixture=fixture
w.__TAURI_INTERNALS__={invoke:async(cmd:string,args:any)=>{
 const r=args.request
 if(!r||r.terminalId!==state.terminalId||r.expectedScope!==1||r.expectedGeneration!==0){fixture.forbidden++;throw Error("identity")}
 if(cmd==="get_session_effort_state"){fixture.reads++;fixture.log("get");return {...state,supportedLevels:[...state.supportedLevels]}}
 if(cmd==="set_session_effort"){
  if(fixture.pending||fixture.remote!=="fixed"||r.runtimeGeneration!==1||r.sessionId!==state.sessionId||r.sessionPath!==state.sessionPath||r.provider!==provider||r.modelId!==modelId||!state.supportedLevels.includes(r.level)||Object.hasOwn(r,"boundSessionPath")){fixture.forbidden++;throw Error("write identity")}
  fixture.pending=true;fixture.writes.push(r.level);fixture.log("set",r.level)
  await new Promise<void>(resolve=>{fixture.release=resolve})
  state.configuredLevel=r.level;state.effectiveLevel=r.level;fixture.pending=false
  return {...state,supportedLevels:[...state.supportedLevels]}
 }
 fixture.forbidden++;throw Error("unknown IPC")
}}
const targetOf=(node:EventTarget|null)=>node===fixture.native?"native":node===window?"window":node===document.body?"body":node instanceof Element&&node.closest(".session-live-effort-value")?"overlay":"other"
const record=(event:Event)=>{
 if(!fixture.native)return
 if(fixture.events.length>=40){fixture.overflow=true;return}
 const pointer=event instanceof MouseEvent
 fixture.events.push({kind:event.type,target:targetOf(event.target),trusted:event.isTrusted,
  x:pointer?Math.round(event.clientX):null,y:pointer?Math.round(event.clientY):null,button:pointer?event.button:null,
  active:targetOf(document.activeElement),documentFocus:document.hasFocus()})
}
for(const type of ["pointerdown","mousedown","pointerup","mouseup","click","focusin","focusout","change"])document.addEventListener(type,record,true)
for(const type of ["focus","blur"])window.addEventListener(type,event=>{if(event.target===window)record(event)},true)
document.addEventListener("change",event=>{
 if(event.target instanceof HTMLSelectElement&&event.target.matches(".session-thinking-select"))fixture.changes.push({value:event.target.value,trusted:event.isTrusted})
},true)
const canSet=(current:any)=>{
 const allowed=current.id===tab.id&&current.processId===tab.processId&&current.toolApprovalScope===tab.toolApprovalScope&&current.selection?.phase==="waiting"&&current.sessionId===null&&current.sessionPath===null
 fixture.log("guard",null,allowed)
 if(!allowed)fixture.forbidden++
 return allowed
}
const wrong=()=>{fixture.forbidden++}
const config={roles:[],models:[{provider,id:modelId,selector:first,name:"Synthetic test model",available:true,status:"ready",detail:null,reasoning:true,thinking:["low","medium","high","xhigh"]}],agents:[]}
createRoot(document.querySelector("#root")!).render(
 <main className="main-stage">
  <div className="terminal-workspace">
   <div className="terminal-meta">
    <SessionControls tab={tab as any} ompConfig={config as any} lang="en" runtimeStatus="normal" installingDesktopUpdate={false} canSetEffortNow={canSet} onSwitch={wrong} onTogglePrimaryProviderPin={wrong} onSendSwitchRecovery={wrong} onDiscardSwitchRecovery={wrong}/>
   </div>
   <textarea aria-label="Synthetic draft" defaultValue="unsent synthetic draft"/>
  </div>
 </main>
)
