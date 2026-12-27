// Independent fixture-to-buffer mapping: physical swatches at proven scrollback
// top, never the application's search coordinate or xterm's private buffer.
export function readTopMapping(image, screen, thumb, observe=()=>{}) {
  const {width:w,height:h,data}=image
  const report=(reason,extra={})=>observe({reason,...extra})
  const fail=(reason,extra={})=>{report(reason,extra);return null}
  if(![w,h,screen?.left,screen?.top,screen?.width,screen?.height,screen?.vw,screen?.vh].every(Number.isFinite)||
     w!==screen.vw||h!==screen.vh||screen.width<220||screen.height<130||screen.left<0||screen.top<0||
     screen.left+screen.width>w+1||screen.top+screen.height>h+1)return fail('mapping-geometry')
  // At most 360 fixture rows plus 32 leading display rows. Require enough
  // physical thumb travel that even one buffer-row displacement cannot round
  // to the same top coordinate. The same geometry is verified on both samples.
  if(!Array.isArray(thumb)||thumb.length!==3||!thumb.every(Number.isFinite)||Math.abs(thumb[0])>0.1||
     thumb[1]<=0||thumb[2]-thumb[1]<392||Math.abs(thumb[2]-screen.height)>2)return fail('mapping-top')
  const pix=(x,y)=>{
    const j=4*(w*y+x),r=data[j],g=data[j+1],b=data[j+2]
    if(r>160&&g>140&&b<95)return 2
    if(r<100&&g>135&&b>150)return 1
    if(r>140&&g<105&&b<130)return 0
    return -1
  }
  const left=Math.round(screen.left),top=Math.round(screen.top),bottom=Math.floor(screen.top+screen.height)
  const runs=[]
  let last=-1
  for(let y=top;y<bottom;y++){
    let x=left
    while(x<left+6&&pix(x,y)!==2)x++
    if(pix(x,y)!==2)continue
    let edge=x
    while(edge<x+65&&pix(edge,y)===2)edge++
    const span=edge-x
    if(span<16||span>64||x+5.5*span>left+screen.width)continue
    let row=0
    for(let b=0;b<9;b++){
      const bit=pix(Math.floor(edge+(span/2)*(.5+b)),y)
      if(bit!==0&&bit!==1){row=-1;break}
      row=row*2+bit
    }
    if(row<1||row>360)continue
    if(last>=0&&y-last>3)return fail('mapping-gap')
    last=y
    if(runs.at(-1)?.row!==row){
      if(runs.length>=110)return fail('mapping-sequence')
      runs.push({row,start:y,end:y})
    }else runs.at(-1).end=y
  }
  const rows=runs.map(r=>r.row)
  if(rows.length<8||!rows.every((r,i)=>r===i+1))return fail('mapping-sequence',{rows})
  const firstGap=runs[0].start-top
  const mean=(runs.at(-1).start-runs[0].start)/(runs.length-1)
  if(!Number.isFinite(mean)||mean<8||mean>45)return fail('mapping-pitch',{rows})
  const screenRows=Math.round(screen.height/mean),pitch=screen.height/screenRows,offset=Math.round(firstGap/pitch)
  if(!Number.isSafeInteger(screenRows)||screenRows<8||screenRows>110||
     !Number.isSafeInteger(offset)||offset<0||offset>32||
     rows.length!==screenRows-offset||Math.abs(mean-pitch)>0.25||
     Math.abs(firstGap-offset*pitch)>1.5||
     !runs.every((r,i)=>Math.abs(r.start-top-(offset+i)*pitch)<=1.5&&
       Math.abs(r.end-r.start+1-pitch)<=2.5))return fail('mapping-pitch',{rows})
  const mapping={offset,pitch,firstMarkerGapPx:firstGap,rows,thumb}
  report('mapping-ok',mapping)
  return mapping
}

// This DOM observation identifies only the single active xterm scrollbar,
// never terminal text. Pointer down is admitted only on its actual grip.
export const scrollbarGripExpression=String.raw`(() => {
  const panes=document.querySelectorAll('.terminal-pane.is-active')
  if(panes.length!==1)return null
  const pane=panes[0],tracks=pane.querySelectorAll('.xterm-scrollable-element > .scrollbar.vertical')
  if(tracks.length!==1)return null
  const track=tracks[0],sliders=track.querySelectorAll(':scope > .slider')
  if(sliders.length!==1)return null
  const slider=sliders[0],t=track.getBoundingClientRect(),s=slider.getBoundingClientRect(),p=pane.getBoundingClientRect()
  if(![t.left,t.top,t.right,t.bottom,s.left,s.top,s.right,s.bottom,p.left,p.top,p.right,p.bottom,innerWidth,innerHeight].every(Number.isFinite)||
     t.width<4||t.height<400||s.width<3||s.height<8||s.height>=t.height||
     t.left<p.left-1||t.top<p.top-1||t.right>p.right+1||t.bottom>p.bottom+1||
     t.left<0||t.top<0||t.right>innerWidth||t.bottom>innerHeight||
     s.left<t.left-1||s.right>t.right+1||s.top<t.top-1||s.bottom>t.bottom+1)return null
  const x=Math.round(s.left+s.width/2),y=Math.round(s.top+s.height/2),endY=Math.ceil(t.top)+1
  if(x<=t.left||x>=t.right||y<=s.top||y>=s.bottom||endY<=t.top||endY>=t.bottom||endY>y)return null
  const hit=document.elementFromPoint(x,y)
  return {x,y,endY,hit:hit===slider||slider.contains(hit)}
})()`

export function validGrip(value) {
  return !!value&&Object.keys(value).length===4&&
    ['x','y','endY'].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=20000)&&
    value.endY<=value.y&&typeof value.hit==='boolean'
}

// Transport-specific mouse operations are supplied by the existing isolated
// host. No script mutation, keyboard, clipboard, private state or PTY bytes.
export async function dragScrollbarTop(evaluate,move,down,up,pause) {
  const initial=await evaluate(scrollbarGripExpression)
  if(!validGrip(initial))throw Error('scrollbar-grip')
  await move(initial.x,initial.y,false)
  await pause(120)
  const grip=await evaluate(scrollbarGripExpression)
  if(!validGrip(grip)||!grip.hit||grip.x!==initial.x||grip.y!==initial.y||grip.endY!==initial.endY)
    throw Error('scrollbar-grip')
  let lastY=grip.y
  try{
    await down(grip.x,grip.y)
    for(let i=1;i<=12;i++){
      const y=Math.round(grip.y+(grip.endY-grip.y)*i/12)
      await move(grip.x,y,true)
      lastY=y
    }
  }finally{await up(grip.x,lastY)}
}

