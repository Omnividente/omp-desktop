import test from "node:test"
import assert from "node:assert/strict"
import {classify,makeProvider} from "./provider.mjs"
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
