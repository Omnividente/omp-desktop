import test from 'node:test'
import assert from 'node:assert/strict'
import {readTopMapping,dragScrollbarTop} from './buffer-map.mjs'
const screen={left:14,top:100,width:864,height:594,vw:904,vh:740}
const colors=[[205,35,65],[25,195,225],[240,220,40]]
function fixture(offset,{shift=0,skip=0,first=1,gap=0}={}){
  const {vw:width,vh:height}=screen,data=new Uint8ClampedArray(width*height*4)
  const paint=(x,y,n,color)=>{for(let a=x;a<x+n;a++){const i=4*(width*y+a);data.set(colors[color],i);data[i+3]=255}}
  for(let i=0;i<33-offset;i++){
    const row=first+i;if(row===skip)continue
    for(let y=screen.top+offset*18+i*18+shift;y<Math.min(screen.top+33*18,screen.top+offset*18+(i+1)*18+shift-gap);y++){
      paint(screen.left,y,32,2)
      for(let b=0;b<9;b++)paint(screen.left+32+b*16,y,16,(row>>(8-b))&1)
    }
  }
  return {width,height,data}
}
test('independent exact top mapping with arbitrary leading rows, same strict coordinates',()=>{
  for(const offset of [0,2,4,7,18,24]){
    const observations=[]
    const result=readTopMapping(fixture(offset),screen,[0,53,594],r=>observations.push(r))
    assert.equal(result.offset,offset)
    assert.equal(result.firstMarkerGapPx,offset*18)
    assert.equal(result.pitch,18)
    assert.deepEqual(result.rows,Array.from({length:33-offset},(_,i)=>i+1))
    assert.equal(observations[0].reason,'mapping-ok')
    assert.deepEqual([356,357,41].map(n=>n+result.offset),[356+offset,357+offset,41+offset])
  }
})
test('top mapping refuses displaced thumb, unknown geometry, incomplete/ambiguous bands',()=>{
  const cases=[
    [fixture(4),screen,[1,53,594]], [fixture(4),screen,[0,250,594]],
    [fixture(4),screen,[0,53,500]], [fixture(4),{...screen,vw:905},[0,53,594]],
    [fixture(4,{skip:3}),screen,[0,53,594]], [fixture(4,{first:2}),screen,[0,53,594]],
    [fixture(4,{shift:9}),screen,[0,53,594]], [fixture(4,{gap:5}),screen,[0,53,594]],
    [fixture(28),screen,[0,53,594]]
  ]
  for(const args of cases){const seen=[];assert.equal(readTopMapping(...args,r=>seen.push(r)),null);assert.equal(seen.length,1);assert.notEqual(seen[0].reason,'mapping-ok')}
})
test('pointer drag verifies exact stable grip before down and releases on failure',async()=>{
  const grip={x:890,y:650,endY:101,hit:true},actions=[]
  const move=async(x,y,pressed)=>actions.push(['move',x,y,pressed])
  const down=async(x,y)=>actions.push(['down',x,y])
  const up=async(x,y)=>actions.push(['up',x,y])
  await dragScrollbarTop(async()=>grip,move,down,up,async()=>{})
  assert.deepEqual(actions[0],['move',890,650,false]);assert.deepEqual(actions[1],['down',890,650])
  assert.equal(actions.filter(a=>a[0]==='move'&&a[3]===true).length,12)
  assert.deepEqual(actions.at(-1),['up',890,101])
  actions.length=0;let n=0
  await assert.rejects(dragScrollbarTop(async()=>++n===1?grip:{...grip,hit:false},move,down,up,async()=>{}),/scrollbar-grip/)
  assert.ok(actions.every(a=>a[0]!=='down'))
  actions.length=0
  await assert.rejects(dragScrollbarTop(async()=>grip,async(x,y,pressed)=>{if(pressed)throw Error('transport');await move(x,y,pressed)},down,up,async()=>{}),/transport/)
  assert.deepEqual(actions.at(-1),['up',890,650])
  actions.length=0
  await assert.rejects(dragScrollbarTop(async()=>grip,move,async()=>{throw Error('down-failure')},up,async()=>{}),/down-failure/)
  assert.deepEqual(actions.at(-1),['up',890,650])
})

