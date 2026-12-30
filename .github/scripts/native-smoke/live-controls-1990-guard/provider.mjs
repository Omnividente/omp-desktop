// Deterministic stock System One + OpenAI fixture; only literal loopback, no real provider or credential.
import assert from "node:assert/strict"
import {createServer} from "node:http"
import {once} from "node:events"
import {realpath} from "node:fs/promises"
import {AUTH,QUESTION,FORM,FINGERPRINTS,nativeAnswer,classifyChat,stockLocalDate,stockWireContext,wireReminderProof} from "./contract.mjs"
const MAX=512*1024,MAX_REQUESTS=32
const check=(x,c)=>assert(x,c)
const allowed=new Set(["provider-limit","provider-route","provider-size","provider-json","provider-credential","provider-get-body","judge-shape","judge-state","judge-questions","chat-shape","provider-content","active-route","active-user-content","active-user-reminder","provider-reminder-date","provider-reminder-unbound","aux-tools","extract-shape","unexpected-aux","provider-sequence","provider-deadline"])
export async function makeYieldProvider(wire,now=()=>new Date()){
  const seed=stockWireContext(wire?.workspace,wire?.date);check(seed.reminder===wire?.reminder,"fixture-reminder")
  let exact=seed,wireBound=false
  const rows=[],rejections=[];let connections=0,phase="first",held=null,failure=null,answerArmed=false
  const fail=reason=>{failure??=reason}
  const active=()=>rows.filter(r=>r.kind==="active")
  const count=kind=>rows.filter(r=>r.kind===kind).length
  const row=fields=>{check(rows.length<MAX_REQUESTS,"provider-limit"); const entry={seq:rows.length+1,at:Date.now(),...fields};rows.push(entry);return entry}
  const json=(res,x)=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(x))}
  const prepareChat=(res,request,content)=>{
    if(!request.stream)return ()=>json(res,{id:"local-"+request.kind,object:"chat.completion",model:request.model,choices:[{index:0,message:{role:"assistant",content},finish_reason:"stop"}],usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}})
    res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});res.flushHeaders()
    const send=(delta,reason=null)=>res.write("data: "+JSON.stringify({id:"local-"+request.kind+(request.n??0),object:"chat.completion.chunk",created:Math.floor(Date.now()/1000),model:request.model,choices:[{index:0,delta,finish_reason:reason}]})+"\n\n")
    send({role:"assistant"})
    return ()=>{send({content});send({},"stop");res.end("data: [DONE]\n\n")}
  }
  const hold=(kind,res,next,finish,ms)=>{
    check(!held,"provider-sequence")
    const entry={kind,res,next,finish,at:Date.now(),timer:null}
    entry.timer=setTimeout(()=>{if(held!==entry)return;held=null;fail("provider-deadline");if(!res.headersSent)res.writeHead(409);res.end()},ms)
    entry.timer.unref()
    held=entry
    res.once("close",()=>{if(held===entry){clearTimeout(entry.timer);held=null;fail("provider-abort")}})
  }

  const category=req=>req.method==="GET"&&Object.hasOwn(FINGERPRINTS,req.url)?"fingerprint-"+FINGERPRINTS[req.url]:req.url==="/v1/models"?"catalog":req.url==="/v1/chat/completions"?"chat":req.url==="/v1/systemone"?"judge":"unknown"
  const server=createServer(async(req,res)=>{
    try{
      check(req.socket.remoteAddress==="127.0.0.1"&&req.headers.host==="127.0.0.1:"+server.address().port&&rows.length<MAX_REQUESTS,"provider-limit")
      check(!["api-key","x-api-key","x-goog-api-key","cookie","proxy-authorization"].some(k=>req.headers[k]!==undefined),"provider-credential")
      if(req.method==="GET"&&(req.url==="/v1/models"||Object.hasOwn(FINGERPRINTS,req.url))){
        check(req.headers["transfer-encoding"]===undefined&&(req.headers["content-length"]===undefined||req.headers["content-length"]==="0"),"provider-get-body")
        check(req.headers.authorization===undefined||req.headers.authorization==="Bearer "+AUTH,"provider-credential")
        if(req.url==="/v1/models"){row({kind:"catalog"});json(res,{data:["alpha","beta","extractor","title"].map(id=>({id}))});return}
        row({kind:"fingerprint",probe:FINGERPRINTS[req.url],status:404});res.writeHead(404,{"Content-Type":"text/plain"});res.end();return
      }
      check(req.method==="POST"&&(req.url==="/v1/chat/completions"||req.url==="/v1/systemone"),"provider-route")
      check(req.headers.authorization==="Bearer "+AUTH,"provider-credential")
      let total=0;const chunks=[];for await(const chunk of req){total+=chunk.length;check(total<=MAX,"provider-size");chunks.push(chunk)}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString("utf8"))}catch{throw Error("provider-json")}
      // No stock inference before fresh observed workspace identity. Do not
      // admit a second reminder caused by midnight or a forged date.
      check(wireBound,"provider-reminder-unbound")
      check(stockLocalDate(now())===exact.date,"provider-reminder-date")
      if(req.url==="/v1/systemone"){
        const answer=nativeAnswer(body)
        check(phase==="judge"&&!held&&count("judge")===0,"provider-sequence")
        row({kind:"judge",model:"judge",questions:6,positive:true});hold("judge",res,"extract",()=>json(res,answer),3300);return
      }
      const x=classifyChat(body,active().length+1,exact)
      if(x.kind==="title"){
        check(count("title")<3,"provider-limit");row(x);prepareChat(res,x,"Native canary")();return
      }
      if(x.kind==="extract"){
        check(phase==="extract"&&!held&&count("extract")===0,"provider-sequence")
        row(x);hold("extract",res,"answer",prepareChat(res,x,JSON.stringify(FORM)),8400);return
      }
      if(x.n===1){check(phase==="first"&&!held,"provider-sequence");row(x);hold("first",res,"judge",prepareChat(res,x,QUESTION),35000);return}
      if(x.n===2){check(phase==="answer"&&answerArmed&&!held,"provider-sequence");row(x);hold("continuation",res,"post",prepareChat(res,x,"Done."),35000);return}
      check(x.n===3&&phase==="post"&&!held,"provider-sequence");row(x);phase="done";prepareChat(res,x,"Done.")()
    }catch(error){
      const code=allowed.has(error?.message)?error.message:"provider-transport";fail(code)
      if(rejections.length<8)rejections.push({code,method:["GET","POST"].includes(req.method)?req.method:"other",route:category(req)})
      if(!res.headersSent)res.writeHead(400);res.end()
    }
  })
  server.on("connection",s=>{connections++;if(connections>40){fail("provider-limit");s.destroy()}})
  server.listen(0,"127.0.0.1");await once(server,"listening");server.unref()
  const releases=[];let armedAt=null
  return {port:server.address().port,rows,active,held:()=>held?{kind:held.kind,at:held.at}:null,
    async bindWire(next){
      const available=()=>!wireBound&&failure===null&&phase==="first"&&!held&&rows.every(x=>x.kind==="catalog"||x.kind==="fingerprint")
      check(available(),"fixture-reminder-bind")
      const candidate=stockWireContext(next?.workspace,next?.date)
      check(candidate.reminder===next?.reminder&&candidate.date===seed.date&&stockLocalDate(now())===seed.date,"fixture-reminder-bind")
      // Only a stock readback alias of the already allocated owned directory,
      // verified by canonical identity, can replace its spelling. No wire-derived path.
      if(candidate.workspace!==seed.workspace)check(await realpath(candidate.workspace)===await realpath(seed.workspace),"fixture-reminder-workspace")
      check(available(),"fixture-reminder-bind");exact=candidate;wireBound=true;return wireReminderProof(exact)
    },
    assertHealthy(){assert.equal(failure,null,"provider-failure")},
    release(kind){check(held?.kind===kind,"provider-sequence");const x=held;held=null;clearTimeout(x.timer);phase=x.next;releases.push({kind,at:Date.now()});x.finish()},
    armAnswer(){check(phase==="answer"&&!held&&!answerArmed&&active().length===1,"provider-sequence");answerArmed=true;armedAt=Date.now()},
    summary(){return {connections,rows,releases,armedAt,phase,failure,rejections,wireBound,wireReminder:wireReminderProof(exact)}},
    async close(){if(held){clearTimeout(held.timer);held=null;fail("provider-abort")}if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}}
  }
}
