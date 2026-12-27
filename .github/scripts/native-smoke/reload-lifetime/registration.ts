// Witness registration only: endpoint, key and native Desktop control are not used.
import {appendFileSync,existsSync,realpathSync} from "node:fs"
import {join} from "node:path"
import {homedir} from "node:os"
import {Agent,AgentPauseGate,agentPauseGate} from "@oh-my-pi/pi-agent-core"
const fixture=__RELOAD_FIXTURE__
const generationMark=Object.freeze({})
const computed=new URL("./lifetime-v1.mjs",import.meta.url)
if(computed.protocol!=="file:"||computed.search||computed.hash||computed.username||computed.password)throw Error("core-url")
const record=(type,n,epoch)=>appendFileSync(join(fixture.control,"records"),JSON.stringify({type,n,epoch,pid:process.pid})+"\n",{mode:0o600})
const canonical=x=>{try{return realpathSync(x)}catch{return null}}
export default async function(pi){
  let core
  try {core=await import(computed.href)}catch {record("core-import",0,0);throw Error("core-import")}
  let current,timer,ready=false,typed=false,input=false,stopping=false
  const owner=c=>pi.pi.AgentRegistry.global().get(c.agent.id)?.session
  const valid=c=>c?.agent?.kind==="main"&&c.mode==="tui"&&canonical(homedir())===fixture.home&&canonical(c.cwd)===fixture.workspace&&
    c.sessionManager.getSessionId()===fixture.id&&canonical(c.sessionManager.getSessionFile())===fixture.file
  const fail=code=>{record(code,current?.n??0,current?.epoch??0);clearInterval(timer)}
  const cmd=()=>current.n===1?"/reload":"/reload keep"
  pi.on("session_start",(_e,c)=>{
    if(!valid(c))return fail("wrong-context")
    try{
      const s=owner(c)
      if(pi.pi.VERSION!=="19.8.15"||!s||s.isDisposed||s.sessionManager!==c.sessionManager||s.agent.constructor!==Agent||!(s.agent instanceof Agent)||!(agentPauseGate instanceof AgentPauseGate)||typeof agentPauseGate.paused!=="boolean")return fail("owner-or-version")
      current=core.start({entry:generationMark,ctx:c,owner:s,wrap:fn=>()=>fn(),handlePath:join(fixture.control,"handle")})
      if(current.fenced()!==false)return fail("fence-lost")
      record("start",current.n,current.epoch)
      timer=setInterval(()=>{
        try{
          if(!valid(c)||owner(c)!==s||s.isDisposed||current.fenced()!==false)return fail("binding-lost")
          if(!ready&&s.reloadWouldWait===false&&!s.isSessionTransitioning){ready=true;record("ready",current.n,current.epoch)}
          if(!ready)return
          if(current.n<3&&!typed&&c.ui.getEditorText()===cmd()){typed=true;record("draft",current.n,current.epoch)}
          if(current.n===3&&!stopping&&existsSync(join(fixture.control,"stop"))){stopping=true;record("stopping",3,current.epoch);c.shutdown()}
        }catch{return fail("poll-error")}
      },45)
      timer.unref()
    }catch(e){const code=["core-phase","core-owner","core-identity","stale-current","fresh-current"].includes(e?.message)?e.message:"bind-error";fail(code)}
  })
  pi.on("input",(e,c)=>{if(!valid(c)||!current||current.n>=3||e.source!=="interactive"||e.text!==cmd()||!typed||input){fail("unexpected-input");return {handled:true}}input=true;record("command",current.n,current.epoch)})
  for(const name of ["before_agent_start","agent_start","tool_execution_start","after_provider_response","session_clear"])pi.on(name,()=>fail("unexpected-work"))
  pi.on("session_shutdown",(e,c)=>{
    try{
      clearInterval(timer)
      if(!valid(c)||!current||!ready||e.reason==="reload"&&(!input||current.n>=3)||e.reason==="shutdown"&&(!stopping||current.n!==3))return fail("shutdown-state")
      const {epoch,closed}=current.end(e.reason)
      if(closed!==(e.reason==="shutdown"))return fail("close-state")
      record(closed?"closed":"suspended",current.n,epoch)
    }catch{fail("shutdown-error")}
  })
}
