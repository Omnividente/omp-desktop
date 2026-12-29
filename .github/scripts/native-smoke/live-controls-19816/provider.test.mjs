import test from "node:test"
import assert from "node:assert/strict"
import {classify,makeProvider,fingerprintRoutes} from "./provider.mjs"
const body=(model,effort,roles=["user"],active=true)=>({model,reasoning_effort:effort,messages:roles.map(role=>({role})),stream:true,tools:active?[{function:{name:"read"}}]:[]})
test("bounded synthetic shape and actual effort presence",()=>{
  assert.deepEqual(classify(body("beta","none",["user","assistant","tool"])),{model:"beta",effort:"none",hasEffort:true,users:1,last:"tool",active:true,stream:true,toolResults:1})
  const b=body("alpha","high");delete b.reasoning_effort;assert.equal(classify(b).hasEffort,false)
  for(const x of [body("outside","low"),body("alpha","unknown"),body("alpha","low",["other"]),body("alpha","low",Array(41).fill("user"))])assert.throws(()=>classify(x))
})
test("first real local SSE hold, continuation and no request-body retention",async()=>{
  const p=await makeProvider(true),url="http://127.0.0.1:"+p.port+"/v1/chat/completions"
  const post=b=>fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(b)})
  try{
    const first=await post(body("alpha","high"));assert.equal(first.status,200);assert.equal(p.held(),true);assert.equal(p.active().length,1)
    p.release();assert.match(await first.text(),/call_read/);assert.equal(p.held(),false)
    const second=await post(body("beta","none",["user","assistant","tool"]));assert.match(await second.text(),/matrix-finished/);assert.equal(p.active()[1].toolResults,1)
    p.assertHealthy();assert.equal(Object.hasOwn(p.rows[0],"messages"),false)
  }finally{await p.close()}
})
test("offline canary refuses even loopback inference",async()=>{
  const p=await makeProvider(false);try{const r=await fetch("http://127.0.0.1:"+p.port+"/v1/chat/completions",{method:"POST",body:"{}"});assert.equal(r.status,400);assert.throws(()=>p.assertHealthy());assert.deepEqual(p.rows,[])}finally{await p.close()}
})

test("stock .14/.15/.16 exact endpoint fingerprint GETs get non-inference 404 without a failed fixture",async()=>{
 const p=await makeProvider(true),base="http://127.0.0.1:"+p.port
 try{
  assert.deepEqual(Object.keys(fingerprintRoutes).sort(),["/","/.well-known/serviceinfo","/live","/v1/cluster/auth","/v1/system/info","/version"])
  for(const path of Object.keys(fingerprintRoutes)){const r=await fetch(base+path,{headers:{authorization:"Bearer synthetic-only-not-a-credential"}});assert.equal(r.status,404);assert.equal(await r.text(),"")}
  assert.equal(p.active().length,0);assert.deepEqual(p.rows,Object.values(fingerprintRoutes).map(probe=>({kind:"fingerprint",probe,status:404})));p.assertHealthy()
 }finally{await p.close()}
})
test("probe admission is exact GET only, unknown/query/POST and foreign credential reject with safe category",async()=>{
 for(const [path,opts,code,method,route] of [["/unknown",{},"provider-route","GET","unknown"],["/live?q=private",{},"provider-route","GET","unknown"],["/live",{method:"POST",body:"x"},"provider-route","POST","unknown"],["/live",{headers:{authorization:"Bearer not-the-fixture"}},"provider-credential","GET","fingerprint-live"]]){
  const p=await makeProvider(true);try{
   const r=await fetch("http://127.0.0.1:"+p.port+path,opts);assert.equal(r.status,400);assert.throws(()=>p.assertHealthy());assert.deepEqual(p.summary().rejections,[{code,method,route}]);assert.deepEqual(p.rows,[]);assert.equal(p.active().length,0)
  }finally{await p.close()}
 }
})

test("legacy exit-only fixture refuses any active user chat without holding or streaming it",async()=>{
 const p=await makeProvider(true,false),url="http://127.0.0.1:"+p.port+"/v1/chat/completions"
 try{const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body("alpha","high"))});assert.equal(r.status,400);assert.equal(p.active().length,0);assert.equal(p.held(),false);assert.deepEqual(p.summary().rejections,[{code:"provider-active-forbidden",method:"POST",route:"chat"}]);assert.throws(()=>p.assertHealthy())}finally{await p.close()}
})
