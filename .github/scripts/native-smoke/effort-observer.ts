// Test-only OMP 19.8.14 ExtensionAPI observer for the isolated native witness.
// It never sees the Desktop effort endpoint, calls an effort setter, or sends a prompt.
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from "node:fs"
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { homedir } from "node:os"
const fixture=__NATIVE_EFFORT_FIXTURE__
const shortcut="ctrl+shift+f9"
const allowedLevels=new Set(["off","minimal","low","medium","high","xhigh","max","persistent","auto"])
function inside(root,p){const r=relative(root,resolve(p));return r!==""&&r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r)}
function canonical(p){try{return realpathSync(p)}catch{return null}}
// Diagnostic labels are shapes only, never input attribution or permission.
function diagnosticInputCategory(data){
 if(typeof data!=="string")return "other"
 if(data.startsWith("\x1b[200~")&&data.endsWith("\x1b[201~"))return "bracketed-paste-shaped"
 if(data.length===0||data.length>128)return "other"
 if(/^(?:\x1b\[D)+$/.test(data))return "cursor-left-shaped"
 if(/^(?:\x1b\[C)+$/.test(data))return "cursor-right-shaped"
 if(/^\x1b\[\d{1,5};\d{1,5}R$/.test(data))return "cursor-report-shaped"
 if(/^\x1b\[(?:[?>=][0-9;:$]*[cnuystS]|[0-9;:$]+[nty])$/.test(data)||/^\x1b[\]P_][\s\S]*(?:\x07|\x1b\\)$/.test(data))return "terminal-reply-shaped"
 if(data==="\x1b[I"||data==="\x1b[O")return "focus-shaped"
 if(/^[\x00-\x1f\x7f]$/.test(data))return "control-key-shaped"
 if(/^[^\x00-\x1f\x7f-\x9f]$/u.test(data))return "printable-key-shaped"
 return "other"
}
export default function(pi){
 let context, timer, unsubscribe, sequence=0,eventSequence=0, previous="", submitted=0, beforeTurns=0, turns=0, tools=0, responses=0, deliveredInputCount=0, handoff="not-requested", shutdown="not-requested", error=null
 const instance=randomUUID(), out=join(fixture.control,"observer-"+process.pid+".jsonl"), events=join(fixture.control,"events-"+process.pid+".jsonl")
 const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex")
 function event(kind,category=undefined,cpr=undefined){if(eventSequence>=1024)return;const seq=++eventSequence;appendFileSync(events,JSON.stringify({instance,pid:process.pid,seq,kind:seq===1024?"limit":kind,id:context?.sessionManager?.getSessionId()??null,...(kind==="key-paste"?{category,...(cpr===undefined?{}:{cpr})}:{})})+"\n",{mode:0o600})}
 const active=c=>c?.agent?.kind==="main"&&c.mode==="tui"&&canonical(c.cwd)===canonical(fixture.workspace)
 function snapshot(){
  if(!active(context))return null
  const sm=context.sessionManager, id=sm.getSessionId(), path=sm.getSessionFile()??null, model=context.models.current()
  if(!model||!model.provider||!model.id||!id)return null
  if(typeof id!=="string"||id.length>128||!path||canonical(homedir())!==canonical(fixture.home))throw Error("identity-or-home")
  if(path!==null){if(!inside(fixture.sessions,path))throw Error("path");if(existsSync(path)&&!inside(canonical(fixture.sessions),canonical(path)))throw Error("canonical")}
  const entries=sm.getEntries()
  if(entries.length>128)throw Error("entries-limit")
  const effort=entries.filter(e=>e.type==="thinking_level_change").map(e=>({id:e.id,level:allowedLevels.has(e.thinkingLevel)?e.thinkingLevel:null,configured:allowedLevels.has(e.configured)?e.configured:null}))
  const activation=entries.filter(e=>e.type==="custom"&&e.customType==="session_activation").map(e=>e.id)
  const editor=context.ui.getEditorText()
  const draft=editor===""?"empty":editor===fixture.freshDraft?"fresh":editor===fixture.resumeDraft?"resume":"other"
  const effective=pi.getThinkingLevel()??null
  const declared=Array.isArray(model.thinking?.efforts)?[...model.thinking.efforts]:[]
  if(!declared.every(x=>allowedLevels.has(x)&&x!=="auto"))throw Error("capabilities")
  return {instance,pid:process.pid,id,path,fileExists:existsSync(path),model:model.provider+"/"+model.id,reasoning:model.reasoning===true,declared,requiresEffort:model.thinking?.requiresEffort===true,suppressWhenOff:model.thinking?.suppressWhenOff===true,effective,effort,activation,headerDigest:digest(sm.getHeader()),otherDigest:digest(entries.filter(e=>e.type!=="thinking_level_change")),messageCount:entries.filter(e=>e.type==="message").length,draft,deliveredInputCount,submitted,beforeTurns,turns,tools,responses,handoff,shutdown,homeMatch:true,error}
 }
 function emit(){
  if(sequence>=200)return
  let row
  try{row=snapshot()}catch{row={instance,pid:process.pid,error:"observer-api",submitted,turns,tools,responses,deliveredInputCount}}
  if(!row)return
  const signature=JSON.stringify(row)
  if(signature===previous)return
  previous=signature
  if(++sequence===200){appendFileSync(out,JSON.stringify({instance,pid:process.pid,error:"observer-limit"})+"\n",{mode:0o600});return}
  appendFileSync(out,JSON.stringify({...row,seq:sequence})+"\n",{mode:0o600})
 }
 function tick(){
  emit()
  if(!active(context)||shutdown!=="not-requested")return
  const marker=join(fixture.control,"shutdown-"+process.pid+".json")
  if(!existsSync(marker))return
  let value
  try{const st=lstatSync(marker);if(!st.isFile()||st.size>256)throw Error();value=JSON.parse(readFileSync(marker,"utf8"))}catch{error="shutdown-marker";emit();return}
  if(JSON.stringify(value)!==JSON.stringify({pid:process.pid,id:context.sessionManager.getSessionId(),action:"stop"})||!context.isIdle()||context.hasPendingMessages()||context.ui.getEditorText()!==""){error="shutdown-marker";emit();return}
  unlinkSync(marker);shutdown="requested";event("shutdown-request");emit()
  try{context.shutdown()}catch{error="shutdown-failed";emit()}
 }
 function attach(c){
  if(!active(c))return
  if(unsubscribe)unsubscribe()
  if(timer!==undefined&&context)context.clearTimer(timer)
  context=c
  if(pi.getShortcutConflict(shortcut)!==undefined){error="shortcut-conflict";emit();return}
  unsubscribe=c.ui.onTerminalInput(_data=>{
   // Official .14 dispatches decoded key.raw or bracketed paste here. This
   // count-only observer sees neither every PTY byte nor focus/mouse/replies.
   // Count every delivered event, with no raw-content or focus exceptions.
   const category=diagnosticInputCategory(_data),match=category==="cursor-report-shaped"?/^\x1b\[(\d{1,5});(\d{1,5})R$/.exec(_data):null
   deliveredInputCount++;event("key-paste",category,match?{row:Number(match[1]),col:Number(match[2]),atMs:Date.now()}:undefined)
   return undefined
  })
  timer=c.setInterval(tick,60)
  emit()
 }
 pi.on("session_start",(_e,c)=>attach(c))
 for(const event of ["session_switch","session_clear","session_branch","session_tree"])pi.on(event,(_e,c)=>attach(c))
 pi.on("input",(_e,c)=>{if(active(c)){submitted++;event("submitted");emit();return {handled:true}}})
 pi.on("before_agent_start",(_e,c)=>{if(active(c)){beforeTurns++;event("before-agent");emit()}})
 pi.on("agent_start",(_e,c)=>{if(active(c)){turns++;event("agent");emit()}})
 pi.on("tool_execution_start",(_e,c)=>{if(active(c)){tools++;event("tool");emit()}})
 pi.on("after_provider_response",(_e,c)=>{if(active(c)){responses++;event("provider");emit()}})
 pi.on("session_shutdown",(_e,c)=>{if(active(c)){context=c;if(shutdown!=="requested")error="unexpected-shutdown";shutdown="complete";event("shutdown");emit();unsubscribe?.();if(timer!==undefined)c.clearTimer(timer)}})
 pi.registerShortcut(shortcut,{description:"Isolated native witness: switch to the one predeclared sibling",handler:async c=>{
   if(!active(c)||error||typeof c.switchSession!=="function"||!c.isIdle()||c.hasPendingMessages()||c.sessionManager.getSessionId()!==fixture.A.id||canonical(c.sessionManager.getSessionFile())!==canonical(fixture.A.path)||handoff!=="not-requested"){error="handoff-precondition";emit();return}
   const marker=join(fixture.control,"handoff-once.json")
   let value
   try{const st=lstatSync(marker);if(!st.isFile()||st.size>256)throw Error();value=JSON.parse(readFileSync(marker,"utf8"))}catch{error="handoff-marker";emit();return}
   if(JSON.stringify(value)!==JSON.stringify({pid:process.pid,from:fixture.A.id,to:fixture.B.id})){error="handoff-marker";emit();return}
   const target=fixture.B.path
   if(!inside(fixture.sessions,target)||canonical(target)!==fixture.B.realPath||!inside(canonical(fixture.sessions),canonical(target))||!lstatSync(target).isFile()){error="handoff-target";emit();return}
   unlinkSync(marker);handoff="requested";event("handoff-request");emit()
   try{const result=await c.switchSession(target);handoff=result.cancelled?"cancelled":"complete";event(result.cancelled?"handoff-cancelled":"handoff-complete");emit()}catch{error="handoff-failed";emit()}
 }})
}
