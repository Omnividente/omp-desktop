// Read only the receiver's 9-bit swatch from the native host's app-owned PNG.
// Null/ambiguous/clipped layouts cannot prove a scroll position.
export function readRows(image, screen, observe=()=>{}) {
  const {width:w, height:h, data} = image
  if (![w,h,screen.left,screen.top,screen.width,screen.height,screen.vw,screen.vh].every(Number.isFinite) ||
      w !== screen.vw || h !== screen.vh || screen.width < 220 || screen.height < 130 || screen.left < 0 ||
      screen.top < 0 || screen.left+screen.width > w+1 || screen.top+screen.height > h+1){observe({reason:'geometry',rows:[]});return null}
  const pix = (x,y) => {
    const j=4*(w*y+x), r=data[j],g=data[j+1],b=data[j+2]
    if(r>160 && g>140 && b<95) return 2
    if(r<100 && g>135 && b>150) return 1
    if(r>140 && g<105 && b<130) return 0
    return -1
  }
  const left=Math.round(screen.left), top=Math.round(screen.top), bottom=Math.floor(screen.top+screen.height)
  let rows=[], firstY=-1, prior, lastY=-1
  const report=reason=>observe({reason,rows:rows.slice(0,110),rowCount:rows.length,firstY,lastY})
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
    if(lastY>=0 && y-lastY>3){report('gap');return null}  // missing row in the middle is not an observation
    lastY=y
    if(prior!==row){rows.push(row);prior=row}
  }
  if(firstY<0 || firstY-top>3 || bottom-lastY>45 || rows.length<7 || rows.length>110){report('sparse');return null}
  // Only legal non-consecutive transition: the last initially rendered row (360) is repainted as 361.
  const valid=rows.every((n,i)=>!i||n===rows[i-1]+1||(n===361&&rows[i-1]===359))
  report(valid?'ok':'sequence')
  return valid?rows:null
}
