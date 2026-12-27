// Read-only synthetic observer after the real Rust-packaged registrar.
// One intentional clear interception and bounded exit coordination; no setter.
import {Agent,AgentPauseGate,agentPauseGate} from "@oh-my-pi/pi-agent-core"
import {appendFileSync,existsSync,lstatSync,readFileSync,realpathSync,unlinkSync} from "node:fs"
import {join} from "node:path"
import {homedir} from "node:os"
import {createHash} from "node:crypto"
const f=__NATIVE_PACKAGING_FIXTURE__, path=join(f.control,"observations.jsonl")
const canonical=x=>{try{return realpathSync(x)}catch{return null}}
const exact=(a,b)=>{const x=canonical(a),y=canonical(b);return x!==null&&y!==null&&x===y}
const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex")
function records(){if(!existsSync(path))return [];const t=readFileSync(path,"utf8");if(Buffer.byteLength(t)>128*1024)throw Error("record-cap");return t.trimEnd().split("\n").filter(Boolean).map(l=>JSON.parse(l))}
function record(type,n,flags={}){const r=records();if(r.length>=80)throw Error("record-cap");appendFileSync(path,JSON.stringify({seq:r.length+1,pid:process.pid,type,n,...flags})+"\n",{mode:0o600})}
export default async function(pi){
  const modern=f.version==="19.8.15"
  let context,timer,registration=0,stopping=false,previous="",failed=false,ownerSnapshot
  const fail=code=>{if(!failed){failed=true;record("error",registration,{code})}if(timer!==undefined)clearInterval(timer)}
  const active=c=>c?.agent?.kind==="main"&&c.mode==="tui"&&exact(c.cwd,f.workspace)&&exact(homedir(),f.home)&&c.sessionManager.getSessionId()===f.id&&exact(c.sessionManager.getSessionFile(),f.file)
  const owner=c=>pi.pi.AgentRegistry.global().get(c.agent.id)?.session
  let core,policyModules
  try{core=await import("@oh-my-pi/pi-agent-core");if(modern)policyModules=await Promise.all([
    import("@oh-my-pi/pi-coding-agent/session/retry-fallback-chains"),import("@oh-my-pi/pi-coding-agent/session/settings")])}catch{fail("canonical-import");return}
  const namespace=core.Agent===Agent&&core.AgentPauseGate===AgentPauseGate&&core.agentPauseGate===agentPauseGate&&agentPauseGate instanceof AgentPauseGate&&typeof agentPauseGate.paused==="boolean"
  function policy(s){if(!modern)return null;const Settings=pi.pi.Settings,settings=s.settings,[chains,config]=policyModules,v=chains.getRetryFallbackChains(settings);return !!(typeof Settings==="function"&&settings.constructor===Settings&&settings instanceof Settings&&Number.isSafeInteger(settings.revision)&&settings.revision>=0&&v&&typeof v==="object"&&!Array.isArray(v)&&Object.values(v).every(a=>Array.isArray(a)&&a.length===0)&&config.cfgRetryModelFallback.get(settings)===false&&config.cfgRetryUsageAwareFallback.get(settings)===false)}
  const ready=s=>s&&!s.isDisposed&&!s.isSessionTransitioning&&!s.isStreaming&&!s.isCompacting&&!s.isBackgroundCompacting&&!s.isRetrying&&!s.isAborting&&!context.hasPendingMessages()&&context.getPendingToolApprovals().length===0&&!context.getPendingPlanReview()&&(!modern||s.reloadWouldWait===false)&&agentPauseGate.paused===false
  function emit(){
    const s=owner(context),m=context.models.current()
    if(!active(context)||s!==ownerSnapshot||s.sessionManager!==context.sessionManager||s.agent.constructor!==Agent||!(s.agent instanceof Agent) ){fail("owner-or-model");return}
    if(!ready(s)||!m||m!==s.model)return
    const entries=s.sessionManager.getEntriesView();if(entries.length>150){fail("entry-cap");return}
    const editor=context.ui.getEditorText(),row={model:m.provider+"/"+m.id,configured:s.configuredThinkingLevel(),effective:pi.getThinkingLevel(),draft:editor===""?"empty":editor==="/clear"?"clear":editor==="/reload"?"reload":"other",policy:policy(s),grantErased:process.env.OMP_DESKTOP_EFFORT_ENDPOINT===undefined&&process.env.OMP_DESKTOP_EFFORT_TOKEN===undefined,
      models:entries.filter(e=>e.type==="model_change").map(e=>({id:e.id,model:e.model,role:e.role??null,fallback:typeof e.resolvedModelIsFallback==="boolean"?e.resolvedModelIsFallback:null})),effort:entries.filter(e=>e.type==="thinking_level_change").map(e=>({id:e.id,level:e.thinkingLevel,configured:e.configured??null})),messages:digest(entries.filter(e=>e.type==="message")),messageCount:entries.filter(e=>e.type==="message").length}
    const signature=JSON.stringify(row);if(signature!==previous){previous=signature;record("state",registration,row)}
  }
  function marker(name,action){const p=join(f.control,name),st=lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.size>200)throw Error("marker");const v=JSON.parse(readFileSync(p,"utf8"));if(Object.keys(v).length!==3||v.pid!==process.pid||v.id!==f.id||v.action!==action)throw Error("marker");unlinkSync(p)}
  pi.on("session_start",(_e,c)=>{
    try{const s=owner(c),old=records(),starts=old.filter(r=>r.type==="start");registration=starts.length+1
      if(!active(c)||pi.pi.VERSION!==f.version||!namespace||!s||s.isDisposed||s.sessionManager!==c.sessionManager||s.agent.constructor!==Agent||!(s.agent instanceof Agent)||registration>(modern?2:1)||(registration===2&&(old.at(-1)?.type!=="reload-suspend"||starts[0].pid!==process.pid))){fail("startup-identity");return}
      if(modern&&policy(s)!==true){fail("fallback-policy");return}
      context=c;ownerSnapshot=s;record("start",registration,{namespace:true,owner:true,policy:policy(s)})
      timer=setInterval(()=>{try{emit();if(failed||stopping||!existsSync(join(f.control,"stop.json")))return;if(!ready(s)||context.ui.getEditorText()!==""){fail("stop-precondition");return}marker("stop.json","stop");stopping=true;record("stop-requested",registration);context.shutdown()}catch{fail("observer-read")}},40);timer.unref();emit()
    }catch{fail("startup")}
  })
  pi.on("input",(e,c)=>{if(!active(c)||failed)return {handled:true};const r=records()
    if(modern&&registration===1&&e.source==="interactive"&&!e.images?.length&&e.text==="/clear"&&!r.some(x=>x.type==="clear-consumed")){record("clear-consumed",registration);return {handled:true}}
    if(modern&&registration===1&&e.source==="interactive"&&!e.images?.length&&e.text==="/reload"&&r.some(x=>x.type==="clear-consumed")&&!r.some(x=>x.type==="reload-command")){record("reload-command",registration);return}
    fail("unexpected-input");return {handled:true}
  })
  for(const name of ["session_clear","session_switch","before_agent_start","agent_start","tool_execution_start","after_provider_response"])pi.on(name,()=>fail("unexpected-work"))
  pi.on("session_shutdown",async(e,c)=>{if(timer!==undefined)clearInterval(timer);try{
    if(!active(c)||failed){fail("shutdown-context");return}
    if(modern&&e.reason==="reload"&&registration===1&&!stopping&&records().some(r=>r.type==="reload-command")){record("reload-suspend",registration);return}
    if(!stopping||registration!==(modern?2:1)||(modern&&e.reason!=="shutdown")){fail("shutdown-state");return}
    // Prior real bridge shutdown hook closed IPC. Keep this synthetic child
    // alive only within stock's 2s shutdown-handler budget to show retirement of original authenticated IPC.
    record("shutdown-enter",registration);const until=Date.now()+1200
    while(!existsSync(join(f.control,"finish.json"))&&Date.now()<until)await new Promise(r=>setTimeout(r,20))
    marker("finish.json","finish");record("shutdown-complete",registration)
  }catch{fail("shutdown-receipt")}})
}
