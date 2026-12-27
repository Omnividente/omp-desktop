// Test-only, private fresh-session readback. No credential, bridge call, provider or setter.
import {Agent,AgentPauseGate,agentPauseGate} from "@oh-my-pi/pi-agent-core"
import {appendFileSync,existsSync,lstatSync,readFileSync,realpathSync,unlinkSync} from "node:fs"
import {dirname,join,relative,isAbsolute,sep} from "node:path"
import {homedir} from "node:os"
import {createHash} from "node:crypto"
const f=__NATIVE_GUI_FIXTURE__, out=join(f.control,"observations.jsonl")
const canonical=x=>{try{return realpathSync(x)}catch{return null}}
const exact=(a,b)=>{const x=canonical(a),y=canonical(b);return x!==null&&y!==null&&x===y}
const inside=(root,p)=>{const r=relative(root,p);return r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r)}
const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex")
const levels=new Set(["off","minimal","low","medium","high","xhigh","max","persistent","auto"])
function records(){if(!existsSync(out))return [];const t=readFileSync(out,"utf8");if(Buffer.byteLength(t)>256*1024)throw Error("record-cap");return t.trimEnd().split("\n").filter(Boolean).map(l=>JSON.parse(l))}
function record(type,n,fields={}){const r=records();if(r.length>=180)throw Error("record-cap");appendFileSync(out,JSON.stringify({seq:r.length+1,pid:process.pid,type,n,...fields})+"\n",{mode:0o600})}
export default async function(pi){
 let context,ownerSnapshot,timer,unsubscribe,n=0,stopping=false,previous="",failed=false,inputCount=0
 const fail=code=>{if(!failed){failed=true;record("error",n,{code})}if(timer!==undefined)clearInterval(timer)}
 const active=c=>c?.agent?.kind==="main"&&c.mode==="tui"&&exact(c.cwd,f.workspace)&&exact(homedir(),f.home)
 const owner=c=>pi.pi.AgentRegistry.global().get(c.agent.id)?.session
 const core=await import("@oh-my-pi/pi-agent-core")
 const [chains,settingsModule]=await Promise.all([import("@oh-my-pi/pi-coding-agent/session/retry-fallback-chains"),import("@oh-my-pi/pi-coding-agent/session/settings")])
 const namespace=core.Agent===Agent&&core.AgentPauseGate===AgentPauseGate&&core.agentPauseGate===agentPauseGate&&agentPauseGate instanceof AgentPauseGate&&typeof agentPauseGate.paused==="boolean"
 function policy(s){const S=pi.pi.Settings,v=s.settings,rows=chains.getRetryFallbackChains(v);return typeof S==="function"&&v.constructor===S&&v instanceof S&&Number.isSafeInteger(v.revision)&&v.revision>=0&&rows&&typeof rows==="object"&&!Array.isArray(rows)&&Object.values(rows).every(a=>Array.isArray(a)&&a.length===0)&&settingsModule.cfgRetryModelFallback.get(v)===false&&settingsModule.cfgRetryUsageAwareFallback.get(v)===false}
 function identity(c){const m=c.sessionManager,id=m.getSessionId(),path=m.getSessionFile();if(typeof id!=="string"||!id||id.length>128||typeof path!=="string"||!inside(f.sessions,path)||(canonical(dirname(path))!==null&&!exact(dirname(path),f.sessions)&&!inside(canonical(f.sessions),canonical(dirname(path))))||(existsSync(path)&&!inside(canonical(f.sessions),canonical(path))))throw Error("identity");return {id,path}}
 const isReady=s=>!s.isDisposed&&s.isSessionTransitioning===false&&s.isStreaming===false&&s.isCompacting===false&&s.isBackgroundCompacting===false&&s.isRetrying===false&&s.isAborting===false&&s.reloadWouldWait===false&&agentPauseGate.paused===false&&!context.hasPendingMessages()&&context.getPendingToolApprovals().length===0&&!context.getPendingPlanReview()
 function emit(){
  if(!active(context))throw Error("owner")
  const s=owner(context),m=context.models.current()
  if(s!==ownerSnapshot||s.sessionManager!==context.sessionManager||s.agent.constructor!==Agent||!(s.agent instanceof Agent))throw Error("owner")
  if(!isReady(s)||!m||m!==s.model)return
  const binding=identity(context),entries=s.sessionManager.getEntriesView(),editor=context.ui.getEditorText(),model=m.provider+"/"+m.id
  if(entries.length>150||!f.models.includes(model)||!policy(s))throw Error("fixture")
  const configured=s.configuredThinkingLevel()??null,effective=pi.getThinkingLevel()??null
  if(![configured,effective].every(v=>v===null||levels.has(v)))throw Error("effort")
  const row={...binding,model,configured,effective,editor:editor===""?"empty":editor==="/reload"?"reload":"other",inputCount,policy:true,grantErased:process.env.OMP_DESKTOP_EFFORT_ENDPOINT===undefined&&process.env.OMP_DESKTOP_EFFORT_TOKEN===undefined,
   models:entries.filter(e=>e.type==="model_change").map(e=>({id:e.id,model:e.model,role:e.role??null,fallback:e.resolvedModelIsFallback??null})),effort:entries.filter(e=>e.type==="thinking_level_change").map(e=>({id:e.id,level:e.thinkingLevel,configured:e.configured??null})),messages:digest(entries.filter(e=>e.type==="message")),messageCount:entries.filter(e=>e.type==="message").length}
  const signature=JSON.stringify(row);if(signature!==previous){previous=signature;record("state",n,row)}
 }
 function marker(){const p=join(f.control,"stop.json"),st=lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.size>256)throw Error("marker");const v=JSON.parse(readFileSync(p,"utf8")),i=identity(context);if(Object.keys(v).length!==3||v.pid!==process.pid||v.id!==i.id||v.action!=="stop")throw Error("marker");unlinkSync(p)}
 pi.on("session_start",(_e,c)=>{
  if(c?.agent?.kind!=="main"||c.mode!=="tui")return
  try{
   const s=owner(c),old=records(),starts=old.filter(r=>r.type==="start");n=starts.length+1;const i=identity(c)
   if(!active(c)||pi.pi.VERSION!=="19.8.15"||!namespace||!s||s.isDisposed||s.sessionManager!==c.sessionManager||s.agent.constructor!==Agent||n>2||!policy(s)||(n===2&&(old.at(-1)?.type!=="reload-suspend"||starts[0].pid!==process.pid||starts[0].id!==i.id||starts[0].path!==i.path)))throw Error("start")
   context=c;ownerSnapshot=s;record("start",n,i)
   unsubscribe=c.ui.onTerminalInput(()=>{inputCount++;return undefined})
   timer=c.setInterval(()=>{try{emit();if(failed||stopping||!existsSync(join(f.control,"stop.json")))return;if(!isReady(s)||context.ui.getEditorText()!=="")throw Error("stop");marker();stopping=true;record("stop-requested",n);context.shutdown()}catch{fail("observer-read")}},60)
   emit()
  }catch{fail("startup")}
 })
 pi.on("input",(e,c)=>{if(!active(c)||failed)return {handled:true};if(n===1&&e.source==="interactive"&&!e.images?.length&&e.text==="/reload"&&!records().some(x=>x.type==="reload-command")){record("reload-command",n);return}fail("unexpected-input");return {handled:true}})
 for(const name of ["session_clear","session_switch","before_agent_start","agent_start","tool_execution_start","after_provider_response"])pi.on(name,(_e,c)=>{if(active(c))fail("unexpected-work")})
 pi.on("session_shutdown",(e,c)=>{if(!active(c))return;try{if(timer!==undefined)c.clearTimer(timer);unsubscribe?.();if(failed||!context)throw Error("shutdown")
  if(e.reason==="reload"&&n===1&&!stopping&&records().some(r=>r.type==="reload-command")){record("reload-suspend",n);return}
  if(!stopping||n!==2||e.reason!=="shutdown")throw Error("shutdown")
  record("shutdown-complete",n)
 }catch{fail("shutdown")}})
}
