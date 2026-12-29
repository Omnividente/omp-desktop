// Test-only deterministic local provider. No real API, credentials, or request-body artifact.
import assert from "node:assert/strict"
import {createServer} from "node:http"
import {once} from "node:events"

const MAX=512*1024, MAX_REQUESTS=24, ids=["alpha","beta"];
// Exact stock .14/.15/.16 compat/rules.json endpointTypeDetection root GETs.
// The fixture is intentionally untyped: these probes get an honest non-engine
// 404; never infer or respond to an arbitrary route. Log category only.
export const fingerprintRoutes=Object.freeze({
 "/":"root","/.well-known/serviceinfo":"service-info","/live":"live",
 "/v1/cluster/auth":"cluster-auth","/v1/system/info":"system-info","/version":"version",
})
const rejectCodes=new Set(["unexpected-request","provider-route","provider-size","provider-shape","provider-effort","provider-active","provider-get-body","provider-credential","provider-json","provider-active-forbidden"])
const routeCategory=req=>req.method==="GET"&&Object.hasOwn(fingerprintRoutes,req.url)?"fingerprint-"+fingerprintRoutes[req.url]:req.url==="/v1/models"?"catalog":req.url==="/v1/chat/completions"?"chat":"unknown"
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
export async function makeProvider(enabled,allowActive=true) {
  const rows=[],rejections=[]; let connections=0,held=null,failure=null
  const fail=code=>{failure??=code}
  const server=createServer(async(req,res)=>{
    try{
      assert(enabled&&req.socket.remoteAddress==="127.0.0.1"&&rows.length<MAX_REQUESTS,"unexpected-request")
      if(req.method==="GET"&&(req.url==="/v1/models"||Object.hasOwn(fingerprintRoutes,req.url))){
        // No body/query or real credential. Stock may use only the synthetic
        // fixture's literal Bearer value with its own local probe headers.
        assert(req.headers["transfer-encoding"]===undefined&&(req.headers["content-length"]===undefined||req.headers["content-length"]==="0"),"provider-get-body")
        assert(req.headers.authorization===undefined||req.headers.authorization==="Bearer synthetic-only-not-a-credential","provider-credential")
        if(req.url==="/v1/models"){
          rows.push({kind:"catalog"});res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify({data:ids.map(id=>({id}))}));return
        }
        rows.push({kind:"fingerprint",probe:fingerprintRoutes[req.url],status:404});res.writeHead(404,{"Content-Type":"text/plain"});res.end();return
      }
      assert(req.method==="POST"&&req.url==="/v1/chat/completions","provider-route")
      let total=0;const chunks=[];for await(const chunk of req){total+=chunk.length;assert(total<=MAX,"provider-size");chunks.push(chunk)}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString("utf8"))}catch{throw Error("provider-json")}
      const x=classify(body),n=x.active?rows.filter(r=>r.kind==="active").length+1:0
      assert(!x.active||allowActive===true,"provider-active-forbidden")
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
    }catch(e){const code=rejectCodes.has(e?.message)?e.message:"provider-transport";fail(code);if(rejections.length<8)rejections.push({code,method:["GET","POST"].includes(req.method)?req.method:"other",route:routeCategory(req)});if(!res.headersSent)res.writeHead(400);res.end()}
  })
  server.on("connection",s=>{connections++;if(connections>32){fail("provider-connection-cap");s.destroy()}})
  server.listen(0,"127.0.0.1");await once(server,"listening");server.unref()
  return {port:server.address().port,rows,active:()=>rows.filter(r=>r.kind==="active"),held:()=>!!held,
    assertHealthy(){assert.equal(failure,null,"provider-failure")},
    release(){assert(held,"no-held-request");const finish=held;held=null;finish()},
    summary(){return {connections,rows,failure,rejections}},
    async close(){if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}}}
}
