import test from "node:test"
import assert from "node:assert/strict"
import {xFields,linuxPointerPlan,linuxPointerMatches} from "./host.mjs"
const geo={WINDOW:1234,X:30,Y:30,WIDTH:1400,HEIGHT:880,SCREEN:0}
const dom={unique:true,focused:true,hit:true,hitExact:true,disabled:true,dpr:1,width:1400,height:880,x:100,y:50,rect:{left:80,top:40,right:120,bottom:60}}
test("exact read-only DOM center and X11 client/position agree, including disabled select",()=>{
 const plan=linuxPointerPlan(dom,geo,1234,true)
 assert.deepEqual(plan,{xid:1234,x:100,y:50,rootX:130,rootY:80,width:1400,height:880,disabled:true})
 assert(linuxPointerMatches(plan,{WINDOW:1234,SCREEN:0,X:130,Y:80}))
 for(const field of ["WINDOW","SCREEN","X","Y"]){const p={WINDOW:1234,SCREEN:0,X:130,Y:80};p[field]++;assert(!linuxPointerMatches(plan,p))}
 const parsed=xFields("WINDOW=1234\nX=30\nY=30\nWIDTH=1400\nHEIGHT=880\nSCREEN=0",["WINDOW","X","Y","WIDTH","HEIGHT","SCREEN"])
 assert.deepEqual(parsed,geo)
 assert.throws(()=>xFields("X=1\nX=2",["X","Y"]));assert.throws(()=>xFields("X=1\nY=oops",["X","Y"]))
})
test("reject disabled mismatch, covered target, focus, scaling, offscreen, geometry mismatch or changed center",()=>{
 for(const mutate of [d=>d.disabled=false,d=>d.hit=false,d=>d.hitExact=false,d=>d.focused=false,d=>d.unique=false,d=>d.dpr=2,d=>d.x++,d=>d.rect.left=-1,d=>d.rect.right=1500]){
  const d=structuredClone(dom);mutate(d);assert.throws(()=>linuxPointerPlan(d,geo,1234,true))
 }
 for(const mutate of [g=>g.WINDOW=1235,g=>g.WIDTH++,g=>g.HEIGHT++,g=>g.X=400,g=>g.SCREEN=1]){
  const g=structuredClone(geo);mutate(g);assert.throws(()=>linuxPointerPlan(dom,g,1234,true))
 }
})
