import test from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import {readHookView,projectView,observerProjection,installExpression,focusReadiness,baselineGeneration} from "./diagnostic.mjs"
const state=(runtimeGeneration=5)=>({terminalId:"PRIVATE_TERMINAL",scope:0,generation:2,runtimeGeneration,sessionId:"PRIVATE_SESSION",sessionPath:"PRIVATE_PATH",boundSessionPath:null,provider:"fixture-local",modelId:"fixture-second",effectiveLevel:"high",configuredLevel:"high",supportedLevels:["low","high"],canSet:true,canSetModel:true,clearPending:false})
const view=(s=state())=>({binding:{terminalId:s.terminalId,processId:12,expectedScope:s.scope,expectedGeneration:s.generation,sessionId:s.sessionId,sessionPath:s.sessionPath,fresh:true,observedModel:"PRIVATE_MODEL"},state:s,preview:null,status:"ready",rejected:null,modelKey:3})
function attach(element,v){
 const root={return:null,stateNode:{}};root.stateNode.current=root
 const parent={return:root,memoizedState:{memoizedState:v,next:null}}
 const fiber={stateNode:element,return:parent}
 element.__reactFiber$test=fiber
 return {root,parent,fiber}
}
test("optional read uses unique current root; refuses stale/ambiguous shape",()=>{
 const el={},old=view(state(3)),fresh=view(state(5)),a=attach(el,old),b=attach(el,fresh)
 el.__reactFiber$test=a.fiber;a.fiber.alternate=b.fiber;a.root.stateNode.current=b.root
 assert.equal(readHookView(el),fresh)
 const projected=projectView(fresh,old.state)
 assert.equal(projected.runtimeGeneration,5);assert.equal(projected.sameOwner,true)
 assert(!JSON.stringify(projected).includes("PRIVATE_"))
 b.parent.memoizedState.next={memoizedState:view(state(7)),next:null};assert.equal(readHookView(el),null)
 b.parent.memoizedState.next=null;fresh.state.extra="PRIVATE";assert.equal(readHookView(el),null)
})
test("latest observation distinguishes changed journal and hides identifiers",()=>{
 const base={n:2,type:"state",seq:5,pid:1,id:"PRIVATE_ID",path:"PRIVATE_PATH",model:"fixture-local/fixture-second",configured:"high",effective:"high",models:[{id:"PRIVATE_ROW",model:"fixture-local/fixture-second",role:"temporary",fallback:false}],effort:[],inputCount:0,messageCount:0,messages:"PRIVATE_DIGEST",editor:"empty",policy:true,grantErased:true}
 const after={...base,seq:6,model:"fixture-local/gpt-5.3-codex",models:[...base.models,{id:"PRIVATE_ROW2",model:"fixture-local/gpt-5.3-codex",role:"temporary",fallback:false}]}
 const got=observerProjection([base,after,{n:2,type:"error",code:"observer-read"}],base)
 assert.equal(got.latest.modelRows,2);assert.equal(got.latest.modelPrefix,true);assert.equal(got.latest.sameOwner,true);assert.equal(got.latest.lastFallback,false);assert.equal(got.error,"observer-read")
 assert(!JSON.stringify(got).includes("PRIVATE_"))
})
test("passive injected trace detects actual suppressed key and never exports arbitrary values",()=>{
 const listeners={},doc={addEventListener:(n,fn)=>listeners[n]=fn,hasFocus:()=>true},w={addEventListener:()=>{}}
 let busy=false,now=view(),scheduled=[]
 const group={getAttribute:()=>busy?"true":"false"},m={value:"fixture-local/fixture-second",disabled:false,title:"PRIVATE_TITLE",matches:s=>s.endsWith(".session-model-select"),closest:()=>group,getAttribute:()=>null},t={value:"high"}
 doc.querySelector=s=>s.endsWith(".session-model-select")?m:t;doc.activeElement=m
 const {parent}=attach(m,now)
 const ctx={document:doc,window:w,performance:{now:()=>1},setTimeout:f=>scheduled.push(f),MutationObserver:class{observe(){}disconnect(){}}}
 assert.equal(vm.runInNewContext(installExpression(),ctx),true)
 const diag=w.__gui635Diagnostic
 assert.equal(diag.beforeReload().view.runtimeGeneration,5)
 diag.begin();busy=true
 const key={type:"keydown",target:m,key:"Home",isTrusted:true,defaultPrevented:false};listeners.keydown(key);key.defaultPrevented=true
 for(const f of scheduled.splice(0))f()
 busy=false;now=view(state(7));parent.memoizedState.memoizedState=now;diag.sample()
 const changed={type:"change",target:m,isTrusted:true,defaultPrevented:false};m.value="PRIVATE_UNEXPECTED_VALUE";listeners.change(changed)
 for(const f of scheduled.splice(0))f()
 const trace=diag.collect()
 assert.equal(trace.events[0].trusted,true);assert.equal(trace.events[0].prevented,true);assert.equal(trace.events[0].key,"Home")
 assert.equal(trace.events[1].value,"other");assert(trace.states.some(s=>s.busy===true));assert(trace.states.some(s=>s.view?.runtimeGeneration===7&&s.view.sameOwner===true))
 assert.equal(trace.transport,"not-observed");assert(!JSON.stringify(trace).includes("PRIVATE_"))
})

test("focus gate rejects an enabled but refreshing/stale view, does not invent a generation",()=>{
 const selected="fixture-local/fixture-second",v={busy:false,disabled:false,ariaDisabled:false,focus:true,active:"model",selected,remounted:true,view:{status:"ready",model:selected,canSetModel:true,sameOwner:true,runtimeGeneration:7}}
 assert.equal(focusReadiness(v,5,selected),"direct-greater-runtime-generation")
 assert.equal(focusReadiness({...v,busy:true},5,selected),"wait")
 assert.equal(focusReadiness({...v,active:"terminal"},5,selected),"wait")
 assert.equal(focusReadiness({...v,view:{...v.view,runtimeGeneration:5}},5,selected),"wait")
 assert.equal(focusReadiness({...v,view:{...v.view,sameOwner:false}},5,selected),"owner-mismatch")
 assert.equal(focusReadiness({...v,view:null},5,selected),"dom-remount-proxy")
 assert.equal(focusReadiness({...v,view:null,remounted:false},5,selected),"not-observed")
})

test("refreshing pre-reload number without bound owner is unknown, not an owner mismatch",()=>{
 const selected="fixture-local/fixture-second",prior={view:{status:"refreshing",sameOwner:null,runtimeGeneration:5}}
 const after={busy:false,disabled:false,ariaDisabled:false,focus:true,active:"model",selected,remounted:true,view:{status:"ready",model:selected,canSetModel:true,sameOwner:null,runtimeGeneration:7}}
 assert.equal(baselineGeneration(prior),null)
 assert.equal(focusReadiness(after,baselineGeneration(prior),selected),"dom-remount-proxy")
 assert.equal(focusReadiness({...after,remounted:false},baselineGeneration(prior),selected),"not-observed")
 const ready={view:{status:"ready",sameOwner:true,runtimeGeneration:5}}
 assert.equal(baselineGeneration(ready),5)
 assert.equal(focusReadiness({...after,view:{...after.view,sameOwner:true}},baselineGeneration(ready),selected),"direct-greater-runtime-generation")
 assert.equal(focusReadiness(after,baselineGeneration(ready),selected),"owner-mismatch")
})
