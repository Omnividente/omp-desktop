// NEW: exact-stock 19.9.0 unmodified R6 guard-only fixture. All values synthetic.
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
export const H="5bdd4955eb72f3e570b74d6391683de79da7a327",T="306a0726bce346f7e18ee17eb68662db7b6bd2b9"
export const CORE="1b5e13c4245d02ae9516c21bdecda18c922604ee3021016b36c3ec1ddbfae998",REG="c2dbbb74f610021a2142ca60fe725dce999daf55508a45706484f87115cfd4d0"
export const STOCK=Object.freeze({
 version:"19.9.0",releaseId:503110887,source:"b07ddb6ca52430f54152e66b4212a3b8d524171b",
 linux:{assetId:967856133,name:"omp-linux-x64",bytes:393497104,sha:"567e8faef49761125e8ac6e0e6c02b299c2ca38d9d696f151d130da4d577d142"},
 win32:{assetId:967856141,name:"omp-windows-x64.exe",bytes:393955072,sha:"94c2ae07e84bc6d4cfc21f91be87dd73ed8bf6339ac814c0197a2a5ab7ed1b9a"},
})
export const P="fixture-local",FIRST=P+"/alpha",SECOND=P+"/beta"
export const AUTH="synthetic-only-not-a-credential"
export const PROMPT="Canary color choice",QUESTION="Which color should I note: Blue or Green?"
// The form marker is only in the extractor response, not the assistant's prose.
export const LEGEND="Choose color form marker 19Z",FORM_REPLY=LEGEND+" → Green",POST="Canary followup check"
export const FORM=Object.freeze({kind:"form",fields:[{name:"color",legend:LEGEND,multi:false,options:[{value:"blue",label:"Blue",checked:false},{value:"green",label:"Green",checked:false}]}]})
export const QUESTION_SHA="eb12a551061086bdeca25af70f3f1f124347be527b876eeab1bca52ed66c7819"
export const QUESTION_IDS=Object.freeze(["action_kind","asks_greenlight","end_of_work_wrapup","multiple_items","needs_user_prereq","trigger_phrase"])
export const FINGERPRINTS=Object.freeze({"/":"root","/.well-known/serviceinfo":"service-info","/live":"live","/v1/cluster/auth":"cluster-auth","/v1/system/info":"system-info","/version":"version"})
export const sha=x=>createHash("sha256").update(typeof x==="string"?x:JSON.stringify(x)).digest("hex")
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x)
const canonical=x=>JSON.stringify(x,(_key,v)=>obj(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
const check=(x,c)=>assert(x,c)
// Exact b07ddb6 stock local-date.ts:1–7, prompt-path.ts:1–3 and
// prompts/system/date-cwd-reminder.md (blob ac76906ed2b32641a54e695d1dfa6f2e08dd6d98).
export function stockLocalDate(date=new Date()){
 const year=date.getFullYear(),month=String(date.getMonth()+1).padStart(2,"0"),day=String(date.getDate()).padStart(2,"0")
 return `${year}-${month}-${day}`
}
export function stockWireContext(workspace,date=stockLocalDate()){
 check(typeof workspace==="string"&&workspace.length<=512&&typeof date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(date),"fixture-reminder")
 const d=new Date(date+"T00:00:00Z"),cwd=workspace
 // The Linux fixture admits only the exact POSIX spelling. Stock replaces
 // backslashes but our owned ASCII workspace never contains one. Caller also
 // checks realpath, owner, actual stock cwd and exact equality before binding.
 check(Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===date&&/^\/(?:[A-Za-z0-9._ -]+\/)*gui-yield-[A-Za-z0-9]{6}\/workspace$/.test(cwd)&&!cwd.slice(1).split("/").some(x=>x==="."||x===".."||x===""),"fixture-reminder")
 const reminder=`<system-reminder>\nToday: ${date}; current working directory: '${cwd}'. Do not repeat this information in your reply.\n</system-reminder>`
 return Object.freeze({workspace:cwd,date,reminder})
}
export const wireReminderProof=wire=>({date:wire.date,workspaceSha:sha(wire.workspace),reminderSha:sha(wire.reminder)})
const exactTextPart=(entry,t)=>obj(entry)&&Object.keys(entry).sort().join(",")==="text,type"&&entry.type==="text"&&entry.text===t
const plainUser=(content,t)=>content===t||Array.isArray(content)&&content.length===1&&exactTextPart(content[0],t)
function firstUserReminder(content,prompt,wire){
 // Stock date-cwd-reminder.ts:140–145. Exactly one authorized prefix in
 // the first user turn; no generic tag stripping, whitespace or path guessing.
 if(typeof content==="string"){
  check(content===wire.reminder+"\n\n"+prompt,"active-user-reminder");return "string"
 }
 check(Array.isArray(content)&&content.length===2&&exactTextPart(content[0],wire.reminder)&&exactTextPart(content[1],prompt),"active-user-reminder")
 return "blocks"
}
export function text(content) {
  if(typeof content==="string")return content
  check(Array.isArray(content)&&content.every(v=>obj(v)&&v.type==="text"&&typeof v.text==="string"),"provider-content")
  return content.map(v=>v.text).join("")
}
export function questionDigest(questions){return sha(canonical(questions))}
export function nativeAnswer(body){
  check(obj(body)&&Object.keys(body).sort().join(",")==="model,questions,state"&&body.model==="judge","judge-shape")
  check(obj(body.state)&&Object.keys(body.state).sort().join(",")==="assistant_reply,user_request"&&body.state.user_request===PROMPT&&body.state.assistant_reply===QUESTION,"judge-state")
  check(obj(body.questions)&&Object.keys(body.questions).sort().join(",")===QUESTION_IDS.join(",")&&questionDigest(body.questions)===QUESTION_SHA,"judge-questions")
  return {model:"judge",answers:{action_kind:{type:"choice",choice:"decision",probabilities:{remainder:0,commit_ship:0,decision:1,optional_extra:0,none:0},confidence:1},asks_greenlight:{type:"noul",noul:.99},end_of_work_wrapup:{type:"noul",noul:.01},multiple_items:{type:"noul",noul:.99},needs_user_prereq:{type:"noul",noul:.01},trigger_phrase:{type:"noul",noul:.01}},usage:{input_tokens:10,output_tokens:6,cost:0}}
}
const expected=[{effort:"high",users:[PROMPT]},{effort:"low",users:[PROMPT,FORM_REPLY]},{effort:"medium",users:[PROMPT,FORM_REPLY,POST]}]
export function classifyChat(body,n,wire){
  check(obj(body)&&["alpha","beta","extractor","title"].includes(body.model)&&Array.isArray(body.messages)&&body.messages.length<=40,"chat-shape")
  check(body.messages.every(m=>obj(m)&&["system","developer","user","assistant","tool"].includes(m.role)),"chat-shape")
  const active=Array.isArray(body.tools)&&body.tools.some(x=>x?.function?.name==="read")
  const userMessages=body.messages.filter(m=>m.role==="user"),users=userMessages.map(m=>text(m.content))
  if(active){
    const e=expected[n-1]
    check(e&&body.model==="alpha"&&body.stream===true&&body.reasoning_effort===e.effort&&users.length===e.users.length&&body.messages.at(-1)?.role==="user"&&!body.messages.some(m=>m.role==="tool"),"active-route")
    // The main stock transform replays the first user reminder byte-identically
    // (date-cwd-reminder.ts:657–667); other turns have no reminder on the same
    // local date/workspace. Preserve all exact fixture texts and route counts.
    const exact=stockWireContext(wire?.workspace,wire?.date);check(exact.reminder===wire?.reminder,"fixture-reminder")
    const reminderShape=firstUserReminder(userMessages[0].content,e.users[0],exact)
    for(let i=1;i<e.users.length;i++)check(plainUser(userMessages[i].content,e.users[i]),"active-user-content")
    return {kind:"active",n,model:body.model,effort:body.reasoning_effort,users:users.length,answer:n>=2,stream:true,reminderShape,reminderSha:sha(exact.reminder)}
  }
  check(!body.tools?.length,"aux-tools")
  if(body.model==="extractor"){
    const system=body.messages.filter(m=>m.role==="system"||m.role==="developer").map(m=>text(m.content)).join("\n")
    check(users.length===1&&system.includes("Extract a succinct interactive `ask` form")&&users[0].includes("<user_request>\n"+PROMPT+"\n</user_request>")&&users[0].includes("<assistant_reply>\n"+QUESTION+"\n</assistant_reply>"),"extract-shape")
    return {kind:"extract",model:"extractor",stream:body.stream===true}
  }
  // The explicitly routed cosmetic title/tiny role is distinct from active turns and extraction.
  check(body.model==="title"&&users.length>=1&&users.length<=3&&!body.messages.some(m=>m.role==="tool"),"unexpected-aux")
  return {kind:"title",model:"title",stream:body.stream===true}
}
export function profile(port){
  check(Number.isSafeInteger(port)&&port>0&&port<=65535,"port")
  const base="http://127.0.0.1:"+port,cost={input:0,output:0,cacheRead:0,cacheWrite:0}
  const common={input:["text"],contextWindow:100000,maxTokens:4000,cost}
  const chat=(id,reasoning)=>({id,name:id,...common,reasoning,...(reasoning?{thinking:{mode:"effort",efforts:["low","medium","high"],defaultLevel:"high"},compat:{supportsReasoningEffort:true,reasoningDisableMode:"none-effort"}}:{})})
  const models={providers:{[P]:{api:"openai-completions",baseUrl:base+"/v1",apiKey:AUTH,models:[chat("alpha",true),chat("beta",true),chat("extractor",false),chat("title",false),{id:"judge",name:"judge",...common,api:"typesafe",baseUrl:base,kind:"judge",reasoning:false}]}}}
  const config={composer:{predictions:false},telemetry:{otlpExportEnabled:false},enabledModels:[FIRST,SECOND],modelRoles:{default:FIRST,judge:P+"/judge",smol:P+"/extractor",tiny:P+"/title",memory:P+"/title"},defaultThinkingLevel:"high",models:{offline:true},retry:{enabled:false,modelFallback:false,usageAwareFallback:false,fallbackChains:{}},startup:{setupWizard:false,checkUpdate:false,quiet:true},update:{auto:false},marketplace:{autoUpdate:"off"},autoResume:false,compaction:{enabled:false},statusLine:{compactThinkingLevel:false},features:{yieldToAsk:"auto",unexpectedStopDetection:"none"},prewalk:{enabled:false,auto:"off"},task:{autoParallel:"off"},ttsr:{enabled:false,judge:"off"},tui:{autoGraph:"off"},speech:{enabled:false},display:{stepSummaries:false},title:{generator:"tiny",icons:"boring",refreshOnReplan:false,refreshAfterPrompts:0}}
  return {models,config}
}
