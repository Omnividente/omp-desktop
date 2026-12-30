// Pure admission tests and bounded loopback fixture self-test; not native OMP or Desktop evidence.
import test from "node:test"
import assert from "node:assert/strict"
import {readFile} from "node:fs/promises"
import {setTimeout as delay} from "node:timers/promises"
import {AUTH,FORM,FORM_REPLY,LEGEND,PROMPT,QUESTION,POST,P,STOCK,QUESTION_SHA,questionDigest,nativeAnswer,classifyChat,profile,stockLocalDate,stockWireContext,wireReminderProof} from "./contract.mjs"
import {makeYieldProvider} from "./provider.mjs"
// Official question file, pinned to b07ddb6ca52430f54152e66b4212a3b8d524171b,
// blob 4ccfd97d6faf2bb5c12f11c686c53556bd4c06dd. Stock judgeQuestions converts criteria to types.
const file=JSON.parse(await readFile(new URL("./questions-stock.json",import.meta.url),"utf8"))
const questions=Object.fromEntries(Object.entries(file).map(([id,q])=>[id,{type:Object.keys(q.criteria).every(k=>["true","false"].includes(k))?"noul":"choice",...q}]))
const judge={state:{user_request:PROMPT,assistant_reply:QUESTION},model:"judge",questions}
const message=(role,content)=>({role,content})
const DATE="2026-12-30",WORKSPACE="/home/runner/work/_temp/w6-owned-AbC12345/gui-yield-AbC123/workspace",wire=stockWireContext(WORKSPACE,DATE),fixedNow=()=>new Date(2026,11,30,12)
// Exact b07ddb6 date-cwd-reminder.ts:140–145, blob eff3bb69...;
// only TS annotations removed. It does not modify the original UserMessage.
function stockInject(message,reminder){
 const content=typeof message.content==="string"?`${reminder}\n\n${message.content}`:[{type:"text",text:reminder},...message.content]
 return {...message,content}
}
const chat=(users,effort,shape="blocks")=>({model:"alpha",stream:true,reasoning_effort:effort,tools:[{function:{name:"read"}}],messages:users.flatMap((u,i)=>i===0?[stockInject(message("user",shape==="string"?u:[{type:"text",text:u}]),wire.reminder)]:[message("assistant",i===1?QUESTION:"Done."),message("user",shape==="string"?u:[{type:"text",text:u}])])})
const classify=(body,n)=>classifyChat(body,n,wire)
const first=chat([PROMPT],"high"),continuation=chat([PROMPT,FORM_REPLY],"low"),post=chat([PROMPT,FORM_REPLY,POST],"medium")
const extract={model:"extractor",stream:false,messages:[message("system","Extract a succinct interactive `ask` form"),message("user","<user_request>\n"+PROMPT+"\n</user_request>\n<assistant_reply>\n"+QUESTION+"\n</assistant_reply>")]}
test("exact stock pins and native judge role stay loopback/offline",()=>{
 const {config,models}=profile(12345),p=models.providers[P],judge=p.models.find(m=>m.id==="judge")
 assert.equal(STOCK.version,"19.9.0");assert.equal(config.features.yieldToAsk,"auto")
 assert.equal(config.models.offline,true);assert.equal(config.modelRoles.judge,P+"/judge")
 assert.equal(config.modelRoles.smol,P+"/extractor")
 assert.equal(p.baseUrl,"http://127.0.0.1:12345/v1")
 assert.equal(judge.baseUrl,"http://127.0.0.1:12345");assert.equal(judge.api,"typesafe");assert.equal(judge.kind,"judge")
 assert.equal(p.apiKey,AUTH);assert.equal(config.prewalk.auto,"off")
 assert.throws(()=>profile(0))
})
test("exact six stock questions and native positive typed response",()=>{
 assert.equal(questionDigest(questions),QUESTION_SHA)
 const answer=nativeAnswer(judge)
 assert.equal(answer.answers.action_kind.choice,"decision")
 const c=answer.answers.action_kind;assert.deepEqual(Object.keys(c.probabilities).sort(),Object.keys(questions.action_kind.criteria).sort());assert(Object.values(c.probabilities).every(x=>Number.isFinite(x)&&x>=0&&x<=1));assert.equal(Object.values(c.probabilities).reduce((a,b)=>a+b,0),1);assert.equal(c.probabilities.decision,1);assert.equal(c.confidence,1)
 assert.equal(answer.answers.asks_greenlight.noul,.99)
 assert.equal(Object.keys(answer.answers).length,6)
 assert.throws(()=>nativeAnswer({...judge,state:{...judge.state,assistant_reply:"unexpected"}}),/judge-state/)
 assert.throws(()=>nativeAnswer({...judge,questions:{...questions,trigger_phrase:{...questions.trigger_phrase,instructions:"wrong"}}}),/judge-questions/)
 assert.throws(()=>nativeAnswer({...judge,assets:{}}),/judge-shape/)
})
test("precise active and extraction request admission; no prior or duplicate form answer",()=>{
 assert.equal(classify(first,1).effort,"high")
 assert.equal(classify(continuation,2).answer,true)
 assert.equal(classify(post,3).effort,"medium")
 assert.equal(classify(extract,2).kind,"extract")
 assert.equal(FORM.fields[0].legend,LEGEND)
 assert(FORM.fields[0].options.every(o=>!o.checked))
 assert.throws(()=>classify(continuation,1),/active-route/)
 assert.throws(()=>classify(chat([PROMPT,FORM_REPLY,FORM_REPLY],"medium"),3),/active-user-content/)
 assert.throws(()=>classify({...first,reasoning_effort:"low"},1),/active-route/)
 assert.throws(()=>classify({...extract,messages:[]},2),/extract-shape/)
 assert.throws(()=>classify({...extract,model:"alpha"},2),/unexpected-aux/)
})
test("exact stock first-user reminder both wire shapes, same date/workspace across P1/P2/P3",()=>{
 assert.equal(stockLocalDate(fixedNow()),DATE)
 assert.equal(wire.workspace,"/home/runner/work/_temp/w6-owned-AbC12345/gui-yield-AbC123/workspace")
 assert.equal(wire.reminder,`<system-reminder>\nToday: ${DATE}; current working directory: '/home/runner/work/_temp/w6-owned-AbC12345/gui-yield-AbC123/workspace'. Do not repeat this information in your reply.\n</system-reminder>`)
 const plain=chat([PROMPT],"high","string");plain.messages[0].content=PROMPT
 assert.throws(()=>classify(plain,1),/active-user-reminder/)
 for(const shape of ["string","blocks"]){
  const rows=[chat([PROMPT],"high",shape),chat([PROMPT,FORM_REPLY],"low",shape),chat([PROMPT,FORM_REPLY,POST],"medium",shape)]
  for(let i=0;i<rows.length;i++){
   assert.deepEqual(rows[i].messages[0],rows[0].messages[0]);const a=classify(rows[i],i+1)
   assert.equal(a.reminderShape,shape);assert.equal(a.reminderSha,wireReminderProof(wire).reminderSha)
  }
 }
 assert.throws(()=>stockWireContext("/ambient/workspace",DATE),/fixture-reminder/)
 assert.throws(()=>stockWireContext(WORKSPACE,"2026-02-31"),/fixture-reminder/)
 for(const path of [WORKSPACE.slice(1),WORKSPACE.replace("/home/","//home/"),WORKSPACE.replace("/work/","/./work/"),WORKSPACE.replace("/work/","/../work/"),WORKSPACE.replace("/work/","\\work/"),"D:/a/_temp/gui-yield-AbC123/workspace"])assert.throws(()=>stockWireContext(path,DATE),/fixture-reminder/)
})
test("refuse wrong date/path, duplicate/foreign/extra reminder, text or blocks, second-user reminder",()=>{
 const wrongPath=stockWireContext("/home/runner/work/_temp/w6-owned-AbC12345/gui-yield-XyZ789/workspace",DATE).reminder,wrongDate=stockWireContext(WORKSPACE,"2026-12-29").reminder
 const b=chat([PROMPT],"high","blocks"),s=chat([PROMPT],"high","string")
 for(const q of [wrongPath,wrongDate,wire.reminder.replace("Today:","Yesterday:"),wire.reminder+"\nforeign",wire.reminder+wire.reminder]){
  const x=structuredClone(b);x.messages[0].content[0].text=q;assert.throws(()=>classify(x,1),/active-user-reminder/)
  const y=structuredClone(s);y.messages[0].content=q+"\n\n"+PROMPT;assert.throws(()=>classify(y,1),/active-user-reminder/)
 }
 for(const mutate of [x=>x.messages[0].content.push({type:"text",text:""}),x=>x.messages[0].content.unshift({type:"text",text:wire.reminder}),x=>x.messages[0].content[1].text=PROMPT+" foreign",x=>x.messages[0].content[0].extra=true]){
  const x=structuredClone(b);mutate(x);assert.throws(()=>classify(x,1),/active-user-reminder/)
 }
 for(const shape of ["string","blocks"]){
  const x=chat([PROMPT,FORM_REPLY],"low",shape);x.messages[2]=stockInject(x.messages[2],wire.reminder)
  assert.throws(()=>classify(x,2),/active-user-content/)
  const y=chat([PROMPT,FORM_REPLY,POST+"!"],"medium",shape);assert.throws(()=>classify(y,3),/active-user-content/)
 }
})
const waitHeld=async(p,k)=>{for(let i=0;i<100;i++){if(p.held()?.kind===k)return;await delay(10)}throw Error("fixture-held")}
const send=(p,path,body)=>fetch("http://127.0.0.1:"+p.port+path,{method:"POST",headers:{authorization:"Bearer "+AUTH,"content-type":"application/json"},body:JSON.stringify(body)})
test("loopback sequence admits answer only when explicitly armed, exact three active + one judge + one extraction",async()=>{
 const p=await makeYieldProvider(wire,fixedNow)
 try{
  await assert.rejects(p.bindWire(stockWireContext(WORKSPACE.replace("AbC123/workspace","XyZ789/workspace"),DATE)),/fixture-reminder-workspace/)
  assert.deepEqual(await p.bindWire(wire),wireReminderProof(wire));await assert.rejects(p.bindWire(wire),/fixture-reminder-bind/)
  const c=send(p,"/v1/chat/completions",first);await waitHeld(p,"first");p.release("first");assert((await (await c).text()).includes(QUESTION))
  const j=send(p,"/v1/systemone",judge);await waitHeld(p,"judge");p.release("judge");assert.equal((await (await j).json()).answers.action_kind.choice,"decision")
  const e=send(p,"/v1/chat/completions",extract);await waitHeld(p,"extract");p.release("extract");assert.equal(JSON.parse((await (await e).json()).choices[0].message.content).fields[0].legend,LEGEND)
  assert.equal(p.active().length,1);p.armAnswer()
  const a=send(p,"/v1/chat/completions",continuation);await waitHeld(p,"continuation");p.release("continuation");assert((await (await a).text()).includes("Done."))
  assert((await (await send(p,"/v1/chat/completions",post)).text()).includes("Done."))
  assert.deepEqual(p.rows.map(r=>r.kind),["active","judge","extract","active","active"])
  assert.deepEqual(p.summary().releases.map(r=>r.kind),["first","judge","extract","continuation"])
  assert.equal(p.summary().phase,"done");assert.equal(p.summary().wireBound,true);assert.deepEqual(p.summary().wireReminder,wireReminderProof(wire));assert(p.active().every(x=>x.reminderShape==="blocks"&&x.reminderSha===wireReminderProof(wire).reminderSha));p.assertHealthy()
 }finally{await p.close()}
})
test("loopback refuses a premature continuation and foreign auth",async()=>{
 const p=await makeYieldProvider(wire,fixedNow)
 try{
  assert.deepEqual(await p.bindWire(wire),wireReminderProof(wire));await assert.rejects(p.bindWire(wire),/fixture-reminder-bind/)
  const c=send(p,"/v1/chat/completions",first);await waitHeld(p,"first");p.release("first");await (await c).text()
  const j=send(p,"/v1/systemone",judge);await waitHeld(p,"judge");p.release("judge");await (await j).json()
  const e=send(p,"/v1/chat/completions",extract);await waitHeld(p,"extract");p.release("extract");await (await e).json()
  assert.equal((await send(p,"/v1/chat/completions",continuation)).status,400)
  assert.equal(p.summary().failure,"provider-sequence");assert.equal(p.active().length,1)
  assert.equal((await fetch("http://127.0.0.1:"+p.port+"/v1/models",{headers:{authorization:"Bearer not-the-synthetic-token"}})).status,400)
  assert.deepEqual(p.summary().rejections.map(r=>r.code),["provider-sequence","provider-credential"])
 }finally{await p.close()}
})

test("loopback rejects a calendar rollover rather than inventing a second reminder",async()=>{
 let now=fixedNow();const p=await makeYieldProvider(wire,()=>now)
 try{
  await p.bindWire(wire);now=new Date(2026,11,31,0,1)
  assert.equal((await send(p,"/v1/chat/completions",first)).status,400)
  assert.equal(p.summary().failure,"provider-reminder-date");assert.equal(p.active().length,0)
 }finally{await p.close()}
})

test("no inference before binding exact fresh owned workspace; no bind after failure",async()=>{
 const p=await makeYieldProvider(wire,fixedNow)
 try{
  assert.equal((await send(p,"/v1/chat/completions",first)).status,400)
  assert.equal(p.summary().failure,"provider-reminder-unbound");assert.equal(p.summary().wireBound,false);assert.equal(p.active().length,0)
  await assert.rejects(p.bindWire(wire),/fixture-reminder-bind/)
 }finally{await p.close()}
})
