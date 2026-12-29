// Test-only deterministic local provider. No real API, credentials, or request-body artifact.
import assert from "node:assert/strict"
import {createServer} from "node:http"
import {once} from "node:events"

const MAX=512*1024, MAX_REQUESTS=24, ids=["alpha","beta"];
const shape=(x)=>x && typeof x==="object" && !Array.isArray(x)
export function classify(body) {
  assert(shape(body)&&ids.includes(body.model)&&Array.isArray(body.messages)&&body.messages.length<=40,"provider-shape")
  assert(body.messages.every(m=>shape(m)&&["system","user","assistant","tool","developer"].includes(m.role)),"provider-shape")
  const active=Array.isArray(body.tools)&&body.tools.some(x=>x?.function?.name==="read")
  const level=body.reasoning_effort??null
  assert(level===null||["none","low","medium","high"].includes(level),"provider-effort")
  return {model:body.model,effort:level,hasEffort:Object.hasOwn(body,"reasoning_effort"),users:body.messages.filter(m=>m.role==="user").length,
    last:body.messages.at(-1)?.role??null,active,stream:body.stream===true,toolResults:body.messages.filter(m=>m.role==="tool").length}
}
export async function makeProvider(enabled) {
  const rows=[]; let connections=0,held=null,failure=null
  const fail=code=>{failure??=code}
  const server=createServer(async(req,res)=>{
    try{
      assert(enabled&&req.socket.remoteAddress==="127.0.0.1"&&rows.length<MAX_REQUESTS,"unexpected-request")
      if(req.method==="GET"&&req.url==="/v1/models"){
        rows.push({kind:"catalog"});res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({data:ids.map(id=>({id}))}));return
      }
      assert(req.method==="POST"&&req.url==="/v1/chat/completions","provider-route")
      let total=0;const chunks=[];for await(const chunk of req){total+=chunk.length;assert(total<=MAX,"provider-size");chunks.push(chunk)}
      const x=classify(JSON.parse(Buffer.concat(chunks).toString("utf8"))),n=x.active?rows.filter(r=>r.kind==="active").length+1:0
      rows.push({kind:x.active?"active":"aux",n,...x})
      assert(!x.active||n<=4&&x.stream&&!held,"provider-active")
      if(!x.stream){
        res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({id:"local",object:"chat.completion",choices:[{index:0,message:{role:"assistant",content:"Local session"},finish_reason:"stop"}]}));return
      }
      res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});res.flushHeaders()
      const send=(delta,reason=null)=>res.write("data: "+JSON.stringify({id:"chatcmpl-matrix"+n,object:"chat.completion.chunk",created:Math.floor(Date.now()/1000),model:x.model,choices:[{index:0,delta,finish_reason:reason}]})+"\n\n")
      send({role:"assistant"})
      const finish=()=>{
        if(n===1){send({tool_calls:[{index:0,id:"call_read",type:"function",function:{name:"read",arguments:JSON.stringify({path:"fixture"})}}]});send({},"tool_calls")}
        else{send({content:n?"matrix-finished":"Local session"});send({},"stop")}
        res.end("data: [DONE]\n\n")
      }
      if(n===1){held=finish;res.once("close",()=>{if(held===finish){held=null;fail("unexpected-abort")}});return}
      finish()
    }catch{fail("provider-rejected");if(!res.headersSent)res.writeHead(400);res.end()}
  })
  server.on("connection",s=>{connections++;if(connections>32){fail("provider-connection-cap");s.destroy()}})
  server.listen(0,"127.0.0.1");await once(server,"listening");server.unref()
  return {port:server.address().port,rows,active:()=>rows.filter(r=>r.kind==="active"),held:()=>!!held,
    assertHealthy(){assert.equal(failure,null,"provider-failure")},
    release(){assert(held,"no-held-request");const finish=held;held=null;finish()},
    summary(){return {connections,rows,failure}},
    async close(){if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}}}
}
