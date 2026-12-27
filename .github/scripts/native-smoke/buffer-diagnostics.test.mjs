import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readRows } from './buffer-pixels.mjs'
import { failureCode, makeProbes, count, rectTuple, frameSample, uiSnapshotExpression } from './buffer-diagnostics.mjs'

// Frozen W1 decoder is an independent oracle for this observation-only change.
// Read only the receiver's 9-bit swatch from the native host's app-owned PNG.
// Null/ambiguous/clipped layouts cannot prove a scroll position.
function priorReadRows(image, screen) {
  const {width:w, height:h, data} = image
  if (![w,h,screen.left,screen.top,screen.width,screen.height,screen.vw,screen.vh].every(Number.isFinite) ||
      w !== screen.vw || h !== screen.vh || screen.width < 220 || screen.height < 130 || screen.left < 0 ||
      screen.top < 0 || screen.left+screen.width > w+1 || screen.top+screen.height > h+1) return null
  const pix = (x,y) => {
    const j=4*(w*y+x), r=data[j],g=data[j+1],b=data[j+2]
    if(r>160 && g>140 && b<95) return 2
    if(r<100 && g>135 && b>150) return 1
    if(r>140 && g<105 && b<130) return 0
    return -1
  }
  const left=Math.round(screen.left), top=Math.round(screen.top), bottom=Math.floor(screen.top+screen.height)
  let rows=[], firstY=-1, prior, lastY=-1
  for(let y=top; y<bottom;y++){
    let x=left
    while(x<left+6 && pix(x,y)!==2)x++
    if(pix(x,y)!==2)continue
    let edge=x
    while(edge<x+65 && pix(edge,y)===2)edge++
    const span=edge-x
    if(span<16 || span>64 || x+5.5*span > left+screen.width)continue
    let row=0
    for(let b=0;b<9;b++){
      const bit=pix(Math.floor(edge+(span/2)*(.5+b)),y)
      if(bit!==0 && bit!==1){row=-1;break}
      row=row*2+bit
    }
    if(row<1||row>361)continue
    if(firstY<0)firstY=y
    if(lastY>=0 && y-lastY>3)return null  // missing row in the middle is not an observation
    lastY=y
    if(prior!==row){rows.push(row);prior=row}
  }
  if(firstY<0 || firstY-top>3 || bottom-lastY>45 || rows.length<7 || rows.length>110) return null
  // Only legal non-consecutive transition: the last initially rendered row (360) is repainted as 361.
  return rows.every((n,i)=>!i||n===rows[i-1]+1||(n===361&&rows[i-1]===359))?rows:null
}


const colors = {2:[240,220,40,255],1:[25,195,225,255],0:[205,35,65,255]}
function fixture(rows, modify=()=>{}) {
  const width=300,height=rows.length*18,data=Buffer.alloc(width*height*4)
  for(const [index,row] of rows.entries()){
    if(row===null)continue
    for(let y=index*18;y<(index+1)*18;y++){
      for(let x=0;x<32+9*16;x++){
        const bit=x<32?2:(row>>(8-Math.floor((x-32)/16)))&1
        Buffer.from(colors[bit]).copy(data,4*(width*y+x))
      }
    }
  }
  modify(data,width,height)
  return [{width,height,data},{left:0,top:0,width,height,vw:width,vh:height}]
}

test('diagnostic decoder preserves the exact W1 output including failures',()=>{
  const valid=Array.from({length:10},(_,i)=>351+i)
  const cases=[
    [fixture(valid),'ok'],
    [fixture([...valid.slice(0,-1),361]),'ok'],
    [fixture([351,352,null,354,355,356,357,358,359,360]),'gap'],
    [fixture([351,352,354,355,356,357,358,359,360,361]),'sequence'],
    [fixture([null,null,null,null,null,null,null,null,null,null]),'sparse'],
    [[...fixture(valid).slice(0,1),{left:0,top:0,width:300,height:180,vw:299,vh:180}],'geometry'],
  ]
  for(const [[image,screen],reason] of cases){
    const observations=[]
    const actual=readRows(image,screen,r=>observations.push(r))
    assert.deepEqual(actual,priorReadRows(image,screen))
    assert.equal(observations.length,1);assert.equal(observations[0].reason,reason)
    assert.ok(observations[0].rows.length<=110)
  }
  let seed=17
  for(let i=0;i<80;i++){
    const [image,screen]=fixture(valid,(data)=>{
      for(let j=0;j<i*3;j++){seed=(Math.imul(seed,1103515245)+12345)>>>0;data[seed%data.length]=0}
    })
    let called=0
    assert.deepEqual(readRows(image,screen,()=>{called++}),priorReadRows(image,screen))
    assert.equal(called,1)
  }
})

test('UI observation is numeric/classified and never copies strings from the fixture',()=>{
  const sentinel='UNRECOGNIZED SYNTHETIC PAYLOAD'
  const make=(props={})=>({getClientRects:()=>[{}],getAttribute:()=>null,...props})
  const input=make({value:sentinel})
  const result=make({innerText:sentinel+' Tab #1 · Buffer row 356'})
  const status=make({textContent:'Matches: 1. Tabs checked: 1, unavailable: 0, not yet checked: 0, with earlier rows: 0.'})
  const mode=make({value:'output'})
  const map={
    '.terminal-tab-picker input[type=search]':input,
    '.terminal-tab-picker-state select':mode,
    '.terminal-tab-picker [role=status]':status,
    '.terminal-tab-picker':make(),
    '.terminal-output-check':make({disabled:false}),
    '.terminal-output-more':make({getAttribute:()=> 'true'}),
    '.terminal-output-reveal':make({textContent:sentinel,getAttribute:k=>k==='aria-label'?'Go to buffer row 41':null}),
    '.terminal-meta':make({clientWidth:900,clientHeight:38}),
  }
  const doc={querySelector:s=>map[s]??null,querySelectorAll:s=>s==='.terminal-tab-picker-result'?[result]:[],activeElement:input,hasFocus:()=>true}
  const out=vm.runInNewContext(uiSnapshotExpression('visibleone'),{document:doc})
  const serialized=JSON.stringify(out)
  assert.ok(!serialized.includes(sentinel)&&!serialized.includes('Go to buffer row')&&!serialized.includes('Matches:'))
  assert.deepEqual(JSON.parse(JSON.stringify(out.statusCounts)),[1,1,0,0,0])
  assert.deepEqual(JSON.parse(JSON.stringify(out.resultRows)),[[1,356]])
  assert.equal(out.queryFocused,true);assert.equal(out.queryMatches,false);assert.equal(out.revealRow,41)
  status.textContent=sentinel;result.innerText=sentinel
  const unknown=vm.runInNewContext(uiSnapshotExpression(sentinel),{document:doc})
  assert.equal(unknown.queryMatches,true);assert.equal(unknown.statusCounts,null)
  assert.deepEqual(JSON.parse(JSON.stringify(unknown.resultRows)),[null])
  assert.ok(!JSON.stringify(unknown).includes(sentinel))
})

test('probe counts, failure classification and numeric frame samples stay bounded',async()=>{
  const report={probes:[]}
  const probe=makeProbes(report,()=> 'visible-control-356',()=>100)
  await probe('scope-1-0',entry=>{entry.attempts++;count(entry,'unmatched');count(entry,'matched');return true})
  await assert.rejects(probe('query-focus',()=>{throw new Error('query-focus')}),/query-focus/)
  assert.equal(report.probes[0].ok,true);assert.equal(report.probes[0].counts.matched,1)
  assert.equal(report.probes[1].failure,'query-focus');assert.equal(report.probes[1].ok,false)
  assert.equal(failureCode(new Error('secret-text')),'native-operation')
  const entry={}
  for(let i=0;i<10;i++)frameSample(entry,{rows:[i],rect:[0,0,300,180,300,180]})
  assert.deepEqual(entry.samples.map(s=>s.rows[0]),[7,8,9])
  assert.equal(rectTuple({left:NaN}),null)
  assert.deepEqual(rectTuple({left:0,top:2,width:3,height:4,vw:5,vh:6}),[0,2,3,4,5,6])
})
