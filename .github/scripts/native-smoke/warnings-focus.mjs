import {inflateSync,crc32} from 'node:zlib'
// Read only the active application screenshot in memory. Bounded RGB8/RGBA8
// PNG decoding (CDP and existing ImageMagick png24 transport).
export function pngPixels(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<45||bytes.length>8*1024*1024||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')return null
 const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20),n=bytes[25]===2?3:bytes[25]===6?4:0
 if(w<1||w>3000||h<1||h>2000||!n||bytes[24]!==8||bytes[26]||bytes[27]||bytes[28])return null
 const chunks=[];let endMarker=false
 for(let o=8;o+12<=bytes.length;){
  const z=bytes.readUInt32BE(o),end=o+8+z
  if(end+4>bytes.length||crc32(bytes.subarray(o+4,end))!==bytes.readUInt32BE(end))return null
  const tag=bytes.subarray(o+4,o+8).toString('latin1')
  if(o===8&&tag!=='IHDR')return null
  if(tag==='IDAT'){if(chunks.length>=1024)return null;chunks.push(bytes.subarray(o+8,end))}
  if(tag==='IEND'){endMarker=!z&&end+4===bytes.length;break}
  o=end+4
 }
 if(!endMarker||!chunks.length)return null
 const stride=w*n,raw=inflateSync(Buffer.concat(chunks),{maxOutputLength:(stride+1)*h})
 if(raw.length!==(stride+1)*h)return null
 const data=Buffer.alloc(stride*h)
 const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c}
 for(let y=0;y<h;y++){
  const mode=raw[y*(stride+1)];if(mode>4)return null
  for(let x=0;x<stride;x++){
   const k=y*stride+x,a=x>=n?data[k-n]:0,b=y?data[k-stride]:0,c=y&&x>=n?data[k-stride-n]:0
   data[k]=(raw[y*(stride+1)+1+x]+(mode===1?a:mode===2?b:mode===3?Math.floor((a+b)/2):mode===4?paeth(a,b,c):0))&255
  }
 }
 return {w,h,n,data}
}
// Browser-side read only. Outline must be explicitly focus-visible, not
// transparent, inherited hidden, or merely a box receiving keyboard input.
export function focusGeometry(){
 const el=document.activeElement,container=el?.closest('.app-notices')
 if(!document.hasFocus()||!container||!el.matches(':focus-visible')||!el.matches('.app-session-warnings summary,.app-session-warnings button'))return null
 const v=getComputedStyle(el),outline=parseFloat(v.outlineWidth),offset=parseFloat(v.outlineOffset)
 const ink=v.outlineColor.match(/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\)$/)
 if(!ink||v.outlineStyle!=='solid'||outline<1||outline>6||!Number.isFinite(offset)||offset<0||offset>6)return null
 for(let p=el;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)!==1||s.filter!=='none')return null}
 const b=el.getBoundingClientRect(),a=container.getBoundingClientRect(),r={l:b.left,t:b.top,r:b.right,b:b.bottom},clip={l:Math.max(a.left,0),t:Math.max(a.top,0),r:Math.min(a.right,innerWidth),b:Math.min(a.bottom,innerHeight)}
 if(!el.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2)))return null
 const gap=offset+outline/2,x0=b.left+Math.min(12,b.width/4),x1=b.right-Math.min(12,b.width/4),y0=b.top+Math.min(10,b.height/4),y1=b.bottom-Math.min(10,b.height/4)
 // Search safely inside at least one actual outline edge, avoiding rounded corners.
 const raw=[[x0,b.top-gap,x1,b.top-gap],[x0,b.bottom+gap,x1,b.bottom+gap],[b.left-gap,y0,b.left-gap,y1],[b.right+gap,y0,b.right+gap,y1]]
 const lines=raw.filter(([l,t,r,b])=>l>=clip.l+1&&t>=clip.t+1&&r<=clip.r-1&&b<=clip.b-1&&Math.max(r-l,b-t)>=12)
 return lines.length?{width:innerWidth,height:innerHeight,color:ink.slice(1).map(Number),lines}:null
}
export function outlinePainted(g,image){
 if(!g||!image||image.w!==g.width||image.h!==g.height||!Array.isArray(g.lines)||g.lines.length>4)return false
 const {w,h,n,data}=image,color=g.color
 const matches=(x,y)=>x>=0&&x<w&&y>=0&&y<h&&color.every((v,k)=>Math.abs(data[(y*w+x)*n+k]-v)<=12)
 for(const [x0,y0,x1,y1] of g.lines){
  const horizontal=x1>x0,len=Math.floor(horizontal?x1-x0:y1-y0);if(len<12)continue
  for(const off of [-1,0,1]){
   let run=0
   for(let j=1;j<len;j++){
    const x=Math.floor(x0+(horizontal?j:off)),y=Math.floor(y0+(horizontal?off:j))
    if(matches(x,y)){if(++run>=8)return true}else run=0
   }
  }
 }
 return false
}
