import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ModelPicker } from '@product/ModelPicker'
import { useDesktopTheme } from '@product/useDesktopTheme'

const names = {
 en:['Pricing status','Fixed catalog rate','Included','Input','whether your plan covers usage','Selected model passport','Compare metadata','Search models','Choose model'],
 ru:['Статус тарифа','Фиксированная ставка в каталоге','Включено','Входной токен','входит ли использование модели в ваш тариф','Паспорт выбранной модели','Сравнить метаданные','Поиск моделей','Выбрать модель'],
 zh:['计费状态','目录中的固定费率','已包含','输入','无法判断使用该模型是否包含在你的套餐内','所选模型的档案','比较元数据','搜索模型','选择模型']
}
const models = ['a','b'].map((id,i)=>({provider:'synthetic',id,name:id.toUpperCase(),selector:'synthetic/'+id,
  available:true,status:'ready',detail:null,thinking:[],pricingStatus:i?'included':'fixed',cost:{input:i?0:1.25,output:i?0:5}}))
const node=document.querySelector('#surface'), root=createRoot(node)
let changes=0
function Picker({lang,theme}) {
 const [open,setOpen]=useState(false)
 useDesktopTheme(theme)
 return <ModelPicker language={lang} value="synthetic/a" models={models} role="default"
   open={open} onOpenChange={setOpen} onChange={()=>{changes++}}/>
}
const pause=()=>new Promise(r=>setTimeout(r,20))
const req=(val,why)=>{if (!val) throw Error(why)}
const eq=(a,b,k)=>{if(a!==b) throw Error(k+' ('+String(a)+' vs '+String(b)+')')}
const $=(s,p=document)=>p.querySelector(s)
const txt=n=>n.textContent
const clip=/^(hidden|clip|auto|scroll)$/
function fragments(el) {
 el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
 const er=el.getBoundingClientRect()
 const range=document.createRange();range.selectNodeContents(el)
 const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0)
 req(rects.length && er.width>0 && er.height>0,'empty target geometry')
 let left=Math.max(0,er.left),right=Math.min(innerWidth,er.right),
     top=Math.max(0,er.top),bottom=Math.min(innerHeight,er.bottom)
 for(let p=el.parentElement;p;p=p.parentElement) {
   const cs=getComputedStyle(p),r=p.getBoundingClientRect()
   // CSSOM client* is zero for some native inline frames; only inspect clipping boxes.
   if(clip.test(cs.overflowX)){left=Math.max(left,r.left+p.clientLeft);right=Math.min(right,r.left+p.clientLeft+p.clientWidth)}
   if(clip.test(cs.overflowY)){top=Math.max(top,r.top+p.clientTop);bottom=Math.min(bottom,r.top+p.clientTop+p.clientHeight)}
 }
 const xs=rects.some(r=>r.left<left-1 || r.right>right+1)
 const ys=rects.some(r=>r.top<top-1 || r.bottom>bottom+1)
 return {xs,ys,lines:new Set(rects.map(r=>Math.round(r.top))).size}
}
function checkShown(el,label) {
 const m=fragments(el);req(!m.xs&&!m.ys,'clipped '+label+' '+JSON.stringify(m));return m
}
// Outer shell only. The comparison currently has a fixed table and no inner horizontal scroller.
function outerHorizontal(boxes) {
 return Object.fromEntries(Object.entries(boxes).map(([name,el])=>{
   req(el&&el.clientWidth>0,'unmeasurable outer width '+name)
   return [name,{client:el.clientWidth,scroll:el.scrollWidth,left:el.scrollLeft}]
 }))
}
const outerFits=m=>m.scroll<=m.client+1 && Math.abs(m.left)<=1
function checkOuter(boxes) {
 const values=outerHorizontal(boxes)
 for(const [name,m] of Object.entries(values))req(outerFits(m),'outer horizontal overflow '+name+' '+JSON.stringify(m))
 return values
}
async function run(){
 const w=innerWidth; req(w===340||w===780,'unexpected viewport '+w)
 const out={width:w,viewHeight:innerHeight,height:node.clientHeight,scenarios:[],negatives:[]}
 for(const lang of ['ru','en','zh']) for(const theme of ['dark','light','system']){
   const [status,fixed,included,input,caveat,passTitle,compareTitle,searchName,listName]=names[lang]
   document.documentElement.lang=lang
   const frame=lang+':'+theme;flushSync(()=>root.render(<Picker key={frame} lang={lang} theme={theme}/>))
   const trigger=$('.model-picker-trigger');eq(trigger.getAttribute('aria-expanded'),'false','initial disclosure')
   flushSync(()=>trigger.click()); await pause()
   eq(trigger.getAttribute('aria-expanded'),'true','picker open'); const panel=$('.model-picker-panel')
   eq(trigger.getAttribute('aria-controls'),panel.id,'picker controls')
   const pass=$('.model-passport'),comp=$('.model-comparison')
   const ps=$('summary',pass),cs=$('summary',comp),search=$('.model-picker-search input'),list=$('[role=listbox]')
   eq(txt(ps),passTitle,'passport summary');eq(txt(cs),compareTitle,'comparison summary')
   eq(txt($('caption',comp)),compareTitle,'comparison caption');eq(search.getAttribute('aria-label'),searchName,'search name')
   eq(list.getAttribute('aria-label'),listName,'list name')
   const themenow=theme==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):theme
   eq(document.documentElement.dataset.desktopTheme,themenow,'theme')
   ps.click();cs.click();req(pass.open&&comp.open,'opened details')
   search.focus();const key=(el,k)=>flushSync(()=>el.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true})))
   key(search,'ArrowDown');key(document.activeElement,'ArrowDown');await pause()
   const opts=[...list.querySelectorAll('[role=option]')];eq(opts.length,2,'option count')
   eq(document.activeElement,opts[1],'keyboard preview focus');eq(list.getAttribute('aria-activedescendant'),opts[1].id,'active option')
   eq(opts[0].getAttribute('aria-selected'),'true','selected not changed');eq(opts[1].getAttribute('aria-selected'),'false','preview only')
   eq(txt($('.model-picker-copy small')),'synthetic/a','current selector')
   const pv=k=>[...pass.querySelectorAll('dt')].find(el=>txt(el)===k)?.nextElementSibling
   const row=k=>[...comp.querySelectorAll('tbody tr')].find(el=>txt(el.cells[0])===k)
   const sr=row(status),ir=row(input),pr=pv(status),pin=pv(input)
   req(sr&&ir&&pr&&pin,'rates rows');eq(sr.cells[0].getAttribute('scope'),'row','row name')
   eq([...comp.querySelectorAll('thead th[scope=col]')].length,2,'two column headers')
   eq(txt(pr),fixed,'passport fixed');eq(txt(pin),'1.25','passport rate')
   eq(txt(sr.cells[1]),fixed,'comparison fixed');eq(txt(sr.cells[2]),included,'comparison included')
   eq(txt(ir.cells[1]),'1.25','fixed rate');eq(txt(ir.cells[2]),'0','included rate')
   const help1=$('p',pass),help2=comp.querySelector('p:last-child')
   req(txt(help1).includes(caveat)&&txt(help1)===txt(help2),'caveat complete')
   await document.fonts.ready
   const boxes={surface:node,picker:$('.model-picker'),panel,passport:pass,comparison:comp}
   checkOuter(boxes)
   const pl=checkShown(pr,'passport rate').lines,cl=checkShown(sr.cells[1],'comparison rate').lines
   checkShown(sr.cells[2],'included');checkShown(pin,'passport numeric');checkShown(ir.cells[1],'comparison numeric')
   const a=checkShown(help1,'passport caveat').lines,b=checkShown(help2,'comparison caveat').lines
   if(w===340){req(a>1&&b>1,'narrow caveats must wrap');if(lang==='ru')req(cl>1,'Russian fixed label must wrap')}
   if(w===340 && lang==='ru' && theme==='dark') {
     const td=sr.cells[1], prev=td.style.cssText;td.style.whiteSpace='nowrap';td.style.overflow='hidden'
     req(fragments(td).xs,'horizontal negative not detected');td.style.cssText=prev;checkShown(td,'restored td')
     const s=help2.style.cssText;help2.style.maxHeight='1px';help2.style.overflow='hidden'
     req(fragments(help2).ys,'vertical negative not detected');help2.style.cssText=s;checkShown(help2,'restored help')
     const tail=document.createElement('div')
     tail.style.cssText='width:'+(node.clientWidth+32)+'px;height:1px'
     node.append(tail)
     try {
       const surface=outerHorizontal(boxes).surface
       req(surface.scroll-surface.client>=30&&!outerFits(surface),'outer horizontal negative not detected')
       out.outerControl=surface
     }finally{tail.remove()}
     out.negatives.push('horizontal-nowrap','vertical-clip','outer-horizontal-overflow')
   }
   const outer=checkOuter(boxes)
   eq(changes,0,'selection callbacks'); key(opts[1],'Escape');eq(trigger.getAttribute('aria-expanded'),'false','Escape closes')
   eq(document.activeElement,trigger,'focus returned')
   out.scenarios.push({lang,theme,resolvedTheme:themenow,passportLines:pl,comparisonLines:cl,passportHelp:a,comparisonHelp:b,outer})
 }
 return out
}
function report(x){const s=JSON.stringify(x);if(window.chrome?.webview)window.chrome.webview.postMessage(s);else window.webkit.messageHandlers.layout.postMessage(s)}
run().then(report).catch(e=>report({error:String(e)}))
