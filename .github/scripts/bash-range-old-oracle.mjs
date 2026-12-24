export function viewportFixedBackdrop612(owner){
 const boundary=owner?.closest('.settings-backdrop:has(> .transcript-panel)')
 if(!boundary||document.querySelectorAll('.settings-backdrop:has(> .transcript-panel)').length!==1||
    !boundary.isConnected||!boundary.contains(owner)||!boundary.querySelector(':scope > .transcript-panel')?.contains(owner))return null
 const s=getComputedStyle(boundary),b=boundary.getBoundingClientRect()
 if(s.position!=='fixed'||boundary.offsetParent!==null||[s.left,s.right,s.top,s.bottom].some(v=>v!=='0px')||
    ![b.left,b.top,b.right,b.bottom,b.width,b.height].every(Number.isFinite)||
    b.left!==0||b.top!==0||Math.abs(b.right-innerWidth)>.5||Math.abs(b.bottom-innerHeight)>.5)return null
 const neutral=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const normal=(v,allowed)=>typeof v!=='string'||v.trim()===''||allowed.includes(v.trim())
 for(let a=boundary;a;a=a.parentElement){
  const c=getComputedStyle(a)
  // The stock layout uses inline-size containers. CSSOM View offsetParent
  // plus the measured fixed box determines whether this engine actually
  // establishes an intervening fixed containing block; reject unknown types.
  const stockInline=c.containerType==='inline-size'&&a.matches('.workspace-home,.terminal-workspace,.app-shell')
  if([c.transform,c.translate,c.rotate,c.scale,c.filter,c.backdropFilter,c.webkitBackdropFilter,c.perspective].some(v=>!neutral(v))||
     !normal(c.contain,['none'])||(!normal(c.containerType,['normal'])&&!stockInline)||!normal(c.contentVisibility,['visible'])||
     !normal(c.willChange,['auto'])||!normal(c.transformStyle,['flat'])||!normal(c.zoom,['1','normal'])||
     (a!==boundary&&c.position==='fixed'))return null
 }
 return boundary
}


export function visibleControl(css,expected,diagnostic=null,viewportBoundary=null){
 const fail=reason=>{if(diagnostic&&diagnostic.reason===null)diagnostic.reason=reason;return false}
 const absent=reason=>{fail(reason);return null}
 const visible=e=>{if(!e||!e.getClientRects().length)return fail('owner-no-rect');for(let p=e;p;p=p.parentElement){const s=getComputedStyle(p);if(s.visibility!=='visible'||s.display==='none'||!(Number(s.opacity)>0))return fail('owner-ancestor-style')}const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))||fail('owner-center-hit')}
 const nontransparent=c=>typeof c==='string'&&c!==''&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)&&!/\/\s*0(?:\.0+)?%?\s*\)/.test(c)
 const glyph=(owner,viewport=false,within=null)=>{
  if(!owner||!owner.getClientRects().length||(within&&!within.contains(owner)))return fail('glyph-owner')
  const boundary=typeof viewportBoundary==='function'?viewportBoundary(owner):null
  const walker=document.createTreeWalker(owner,NodeFilter.SHOW_TEXT);let nodes=0
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   if(!n.nodeValue.trim())continue;if(++nodes>128)return fail('glyph-node-limit')
   const parent=n.parentElement;if(!parent)return fail('glyph-parent')
   const c=getComputedStyle(parent);if(!nontransparent(c.color)||!nontransparent(c.webkitTextFillColor||c.color))return fail('glyph-transparent')
   const clip={left:0,right:innerWidth,top:0,bottom:innerHeight}
   for(let v=parent;v;v=v.parentElement){
    const st=getComputedStyle(v);if(st.visibility!=='visible'||st.display==='none'||!(Number(st.opacity)>0))return fail('glyph-ancestor-style');if([st.clipPath,st.webkitClipPath].some(x=>typeof x==='string'&&x.trim()!==''&&x.trim()!=='none'))return fail('glyph-clip-path')
    if(viewport&&!(boundary&&v!==boundary&&v.contains(boundary))){
     // Stock CopyButton's direct non-replaced inline status span has overflow:hidden
     // but no CSS client box; overflow does not clip an inline box. Keep clipping
     // for any actual block/inline-block, all ancestors, and every hit sample.
     const inlineStatus=owner.matches('button.markdown-copy-button')&&v.parentElement===owner&&v.matches('span[role="status"]')&&st.display==='inline'&&st.position==='static'&&v.clientWidth===0&&v.clientHeight===0&&v.getClientRects().length>0&&(!st.transform||st.transform==='none')&&(!st.contain||st.contain==='none')
     const clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x),x=v===within||!inlineStatus&&clipped(st.overflowX),y=v===within||!inlineStatus&&clipped(st.overflowY)
     if(x||y){const b=v.getBoundingClientRect(),l=b.left+v.clientLeft,t=b.top+v.clientTop;if(x){clip.left=Math.max(clip.left,l);clip.right=Math.min(clip.right,l+v.clientWidth)}if(y){clip.top=Math.max(clip.top,t);clip.bottom=Math.min(clip.bottom,t+v.clientHeight)}}
    }
   }
   const range=document.createRange();range.selectNodeContents(n);const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0)
   if(!rects.length||rects.some(r=>![r.left,r.right,r.top,r.bottom,r.width,r.height].every(Number.isFinite)))return fail('glyph-range')
   if(viewport&&rects.some(r=>r.left<clip.left-1||r.right>clip.right+1||r.top<clip.top-1||r.bottom>clip.bottom+1))return fail('glyph-clipped')
   if(viewport&&rects.some(r=>!parent.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))))return fail('glyph-hit')
  }
  return nodes>0||fail('glyph-empty')
 }

 // The four sampled outside strokes must differ from the actual composed
 // background by at least 3:1. Only plain known color layers are admitted;
 // gradients, unparseable colors, unknown paint/compositing fail closed.
 const cssColor=c=>{
  if(c==='transparent')return [0,0,0,0]
  const m=String(c).match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if(!m)return null
  const v=[Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])]
  return v.every(Number.isFinite)&&v.slice(0,3).every(x=>x>=0&&x<=255)&&v[3]>=0&&v[3]<=1?v:null
 }
 const luminance=c=>c.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0)
 const noEffect=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const background=(hit,px,py)=>{
  const layers=[]
  for(let p=hit;p;p=p.parentElement){
   const s=getComputedStyle(p),c=cssColor(s.backgroundColor)
   if(!c)return absent('background-color-format')
   if(s.backgroundImage!=='none')return absent('background-image')
   if(s.backgroundBlendMode!=='normal'||s.mixBlendMode!=='normal')return absent('background-blend')
   if(Number(s.opacity)!==1)return absent('background-opacity')
   if(!noEffect(s.filter)||!noEffect(s.backdropFilter)||!noEffect(s.webkitBackdropFilter)||!noEffect(s.maskImage)||!noEffect(s.webkitMaskImage)||!noEffect(s.clipPath)||!noEffect(s.webkitClipPath))return absent('background-effect')
   if(/\binset\b/.test(s.boxShadow))return absent('background-inset-shadow')
   if(['::before','::after'].some(pseudo=>!['none','normal'].includes(getComputedStyle(p,pseudo).content)))return absent('background-pseudo')
   if(c[3]>0){
    // Samples must lie in the ordinary painted background, not in an
    // unknown border layer or beyond the actual content/padding box.
    const r=p.getBoundingClientRect(),l=parseFloat(s.borderLeftWidth),t=parseFloat(s.borderTopWidth),rr=parseFloat(s.borderRightWidth),bb=parseFloat(s.borderBottomWidth)
    if(![l,t,rr,bb].every(Number.isFinite)||px<r.left+l||px>=r.right-rr||py<r.top+t||py>=r.bottom-bb||!['border-box','padding-box'].includes(s.backgroundClip))return absent('background-border-or-clip')
    layers.push(c)
   }
   if(c[3]===1)break
  }
  if(!layers.length||layers.at(-1)[3]!==1)return absent('background-no-opaque-layer')
  let color=layers.pop().slice(0,3)
  while(layers.length){const c=layers.pop();color=color.map((x,i)=>c[i]*c[3]+x*(1-c[3]))}
  return color
 }
 const ds=[...document.querySelectorAll(css)]
 if(ds.length!==1)return fail('selector-count')
 if(!document.hasFocus())return fail('document-focus')
 if(document.fonts.status!=='loaded')return fail('fonts-pending')
 const e=ds[0];if(!visible(e)||!e.isConnected)return fail('owner-not-connected')
 if(expected!==null){
   if((e.matches('pre.markdown-source')?e.textContent:e.innerText)!==expected)return fail('label-text')
   if(!glyph(e,true))return fail('glyph')
   const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
   for(let n=walker.nextNode();n;n=walker.nextNode()){
     if(!n.nodeValue.trim())continue;const p=n.parentElement,s=getComputedStyle(p),fg=cssColor(s.webkitTextFillColor||s.color)
     if(!fg||fg[3]!==1)return fail('actual-ink-format-or-alpha')
     if(!(parseFloat(s.fontSize)>=10))return fail('actual-font-size')
     for(let v=p;v;v=v.parentElement){
       const cs=getComputedStyle(v)
       if(Number(cs.opacity)!==1)return fail('actual-ancestor-opacity')
       for(const [member,value] of [['filter',cs.filter],['mask-image',cs.maskImage],['webkit-mask-image',cs.webkitMaskImage],['clip-path',cs.clipPath],['webkit-clip-path',cs.webkitClipPath]])if(!noEffect(value))return fail('actual-ancestor-'+member)
       if(cs.mixBlendMode!=='normal')return fail('actual-ancestor-mix-blend-mode')
     }
     const range=document.createRange();let offs=0
     if(typeof Intl.Segmenter!=='function')return fail('grapheme-support');for(const {segment:ch} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(n.nodeValue)){const at=offs;offs+=ch.length;if(!ch.trim()||e.matches('pre.markdown-source')&&/^[\u0000-\u001f\u007f]$/.test(ch))continue
       range.setStart(n,at);range.setEnd(n,offs);const rects=[...range.getClientRects()]
       if(!rects.length)return fail('actual-char-range')
       for(const r of rects){const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y)
         if(r.width<1||r.height<8)return fail('actual-char-size')
         if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)return fail('actual-char-viewport')
         if(!hit||!p.contains(hit))return fail('actual-char-hit')
         const bg=background(hit,x,y),a=luminance(fg),b=bg&&luminance(bg);if(!bg)return fail('actual-background')
         if((Math.max(a,b)+.05)/(Math.min(a,b)+.05)<4.5)return fail('actual-contrast')
       }
     }
   }
 }
 return true
}

