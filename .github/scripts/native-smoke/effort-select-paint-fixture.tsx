// Read-only diagnostic harness. Exact product SessionControls and CSS, synthetic
// bridge only. No Tauri native process, user profiles, runtime/provider or PTY.
import React from "react"
import {createRoot} from "react-dom/client"
import {SessionControls} from "../../../src/SessionControls"
import "../../../src/App.css"
const route=/^\/(dark|light)-(en|ru|zh)$/.exec(location.pathname)
if(!route)throw Error("fixture-route")
const theme=route[1],lang=route[2] as "en"|"ru"|"zh"
document.documentElement.dataset.desktopTheme=theme
const first="fixture-local/gpt-5.3-codex",provider="fixture-local",modelId="gpt-5.3-codex"
const tab={id:"owned-paint-tab",processId:101,toolApprovalScope:1,effortBridge:true,label:"Synthetic paint test",cwd:"/fixture/project",sessionId:null,sessionPath:null,pinnedTitle:null,status:"running",statusCode:null,activity:"idle",success:null,kind:"agent",switching:false,switchRecovery:null,currentThinking:null,currentThinkingConfigured:null,selection:{phase:"waiting"},requiresLiveSelection:false,primaryProviderPinned:false,primaryProviderPinPending:false}
const state={terminalId:tab.id,scope:1,generation:0,runtimeGeneration:1,sessionId:"synthetic-fresh",sessionPath:"/fixture/future.jsonl",boundSessionPath:null,provider,modelId,configuredLevel:null as string|null,effectiveLevel:"xhigh",supportedLevels:["off","low","medium","high","xhigh"],canSet:true}
const fixture={
 reads:0,writes:[] as string[],changes:[] as {value:string;trusted:boolean}[],pending:false,forbidden:0,
 native:null as HTMLSelectElement|null,remote:"fixed",release:null as (()=>void)|null,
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
 if(cmd==="get_session_effort_state"){fixture.reads++;return {...state,supportedLevels:[...state.supportedLevels]}}
 if(cmd==="set_session_effort"){
  if(fixture.pending||fixture.remote!=="fixed"||r.runtimeGeneration!==1||r.sessionId!==state.sessionId||r.sessionPath!==state.sessionPath||r.provider!==provider||r.modelId!==modelId||!state.supportedLevels.includes(r.level)||Object.hasOwn(r,"boundSessionPath")){fixture.forbidden++;throw Error("write identity")}
  fixture.pending=true;fixture.writes.push(r.level)
  await new Promise<void>(resolve=>{fixture.release=resolve})
  state.configuredLevel=r.level;state.effectiveLevel=r.level;fixture.pending=false
  return {...state,supportedLevels:[...state.supportedLevels]}
 }
 fixture.forbidden++;throw Error("unknown IPC")
}}
document.addEventListener("change",event=>{
 if(event.target instanceof HTMLSelectElement&&event.target.matches(".session-thinking-select"))fixture.changes.push({value:event.target.value,trusted:event.isTrusted})
},true)
const wrong=()=>{fixture.forbidden++}
const config={roles:[],models:[{provider,id:modelId,selector:first,name:"Synthetic test model",available:true,status:"ready",detail:null,reasoning:true,thinking:["low","medium","high","xhigh"]}],agents:[]}
createRoot(document.querySelector("#root")!).render(
 <main className="main-stage">
  <div className="terminal-workspace">
   <div className="terminal-meta">
    <SessionControls tab={tab as any} ompConfig={config as any} lang={lang} runtimeStatus="normal" installingDesktopUpdate={false} onSwitch={wrong} onTogglePrimaryProviderPin={wrong} onSendSwitchRecovery={wrong} onDiscardSwitchRecovery={wrong}/>
   </div>
   <textarea aria-label="Synthetic draft" defaultValue="unsent synthetic draft"/>
  </div>
 </main>
)
