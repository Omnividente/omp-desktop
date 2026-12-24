import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,realpath,writeFile,lstat} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {visibleControl,viewportFixedBackdrop612} from './bash-range-old-oracle.mjs'
export const H='6f90fde2b0c24d2b92e3f5dbe2ca1cf1a90c202b',TREE='1d0d06ecead10307bea4dc3a62a53e969f05ccbf',OLD='27730c83d8fd7aac0685b347335be3b619c779ba',BASE='e3659f396413c7dd54ca481b75d3227600b858bd'
export const BRANCH='dot/proof-bash-range-webkit-once',REF='refs/heads/'+BRANCH
const PRIOR='e7dc6c721d4deba628915eac779ebfd0a037762c',PRIOR_TREE='649cbbef6692a0d21d0518a75964f66ae9510f87',PRIOR_SCENARIO='.github/scripts/native-smoke/bash-history.mjs',PRIOR_SCENARIO_BLOB='8609363aee959d80f21712e96c251dac36935264',PRIOR_SCENARIO_SHA='aed47dac4132f117c3ac9ffc47390cfb1ae58945170b2687ed13e9e1e487a236'
export const LITERAL='  **literal** &amp; 中文 [web](https://example.invalid/a)\nlocal://7.log <b>tag</b>  '
const SCRIPT='.github/scripts/native-bash-range-diag.mjs',C='.github/scripts/native-bash-range-gtk.c',ORACLE='.github/scripts/bash-range-old-oracle.mjs',WF='.github/workflows/native-bash-range-webkit-once.yml'
const CSS=[['src/MarkdownContent.css','5c750302ed24ed2cf75a7561132b49bfbb9e9810','d7b4f0e8d5b266ee697fce64e15e055d4390fdc79b7581b9ec2bb1b8f985f35c'],['src/WorkspaceDialogs.css','22cc130a7d99673d158f43e4c88fa2a5e12048c3','ebe70f623f13104b4bafe1bcccd77a5656d690c39fdb5396b110ecc4b2e47a23'],['src/App.css','9d700181cebe5be7392e17ec2f6b966c0b87634d','188461301d7b2a6793dd091209d5a08a8a4e3edd6e6222dd47eb217391200716']]
const sha=b=>createHash('sha256').update(b).digest('hex')
const ck=(b,c)=>{if(!b)throw Error('range615-'+c)}
const git=(...args)=>execFileSync('git',args,{stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:2*1024*1024})
const txt=(...args)=>git(...args).toString('utf8').trim()
export function admitEnv(e,v){
 ck(e.GITHUB_REPOSITORY==='Omnividente/omp-desktop'&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_REF===REF&&e.GITHUB_RUN_ATTEMPT==='1'&&/^[1-9][0-9]{0,19}$/.test(e.GITHUB_RUN_ID??'')&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA??''),'ref-run')
 ck(e.RUNNER_ENVIRONMENT==='github-hosted'&&e.RUNNER_OS==='Linux'&&e.RUNNER_ARCH==='X64'&&e.SOURCE_SHA===H&&e.SOURCE_TREE===TREE,'host-source')
 ck(v?.repository?.full_name===e.GITHUB_REPOSITORY&&v.ref===REF&&v.before===H&&v.after===e.GITHUB_SHA&&v.created===false&&v.deleted===false&&v.forced===false,'transition')
 ck(/^[a-f0-9]{64}$/.test(e.DIAG_SCRIPT_SHA256??'')&&/^[a-f0-9]{64}$/.test(e.DIAG_C_SHA256??''),'pins')
}
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
// Same grapheme iteration and size threshold as the historical accepted witness.
// This measures each Range member; it does not admit a correction or claim ink raster.
export function rangePage615(expected,identity,oldPaint,viewportBoundary){
 const rect=r=>[r.left,r.top,r.right,r.bottom,r.width,r.height]
 const e=document.querySelector('pre.markdown-content.markdown-source')
 if(!e||e.textContent!==expected||e.childNodes.length!==1||e.firstChild.nodeType!==Node.TEXT_NODE||typeof Intl.Segmenter!=='function')throw Error('fixture-text')
 const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
 const neutral=v=>typeof v!=='string'||v.trim()===''||v.trim()==='none'
 const measure=name=>{
  const s=getComputedStyle(e),b=e.getBoundingClientRect(),node=e.firstChild
  const css={fontFamily:s.fontFamily,fontSize:s.fontSize,lineHeight:s.lineHeight,whiteSpace:s.whiteSpace,overflowWrap:s.overflowWrap,wordBreak:s.wordBreak,unicodeBidi:s.unicodeBidi,direction:s.direction,textRendering:s.textRendering,fontSynthesis:s.fontSynthesis,writingMode:s.writingMode,color:s.color,textFill:s.webkitTextFillColor||s.color}
  const alpha=c=>!!c&&c!=='transparent'&&!/rgba\([^)]*,\s*0(?:\.0+)?\s*\)/.test(c)
  const ink=alpha(css.color)&&alpha(css.textFill)&&parseFloat(css.fontSize)>=10&&[e,...(function*(){for(let p=e.parentElement;p;p=p.parentElement)yield p})()].every(p=>{const s=getComputedStyle(p);return s.visibility==='visible'&&s.display!=='none'&&Number(s.opacity)===1&&neutral(s.clipPath)&&neutral(s.webkitClipPath)&&neutral(s.maskImage)&&neutral(s.webkitMaskImage)&&neutral(s.filter)})
  const clip={left:0,top:0,right:innerWidth,bottom:innerHeight},clipped=x=>['hidden','clip','auto','scroll','overlay'].includes(x)
  for(let p=e;p;p=p.parentElement){const c=getComputedStyle(p),r=p.getBoundingClientRect();if(clipped(c.overflowX)){clip.left=Math.max(clip.left,r.left+p.clientLeft);clip.right=Math.min(clip.right,r.left+p.clientLeft+p.clientWidth)}if(clipped(c.overflowY)){clip.top=Math.max(clip.top,r.top+p.clientTop);clip.bottom=Math.min(clip.bottom,r.top+p.clientTop+p.clientHeight)}}
  const chars=[];for(const {index,segment:ch} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(node.nodeValue)){
   if(!ch.trim())continue;const range=document.createRange();range.setStart(node,index);range.setEnd(node,index+ch.length);const rs=[...range.getClientRects()];if(rs.length>16)throw Error('range-bound')
   const members=rs.map(r=>{if(!rect(r).every(Number.isFinite))throw Error('range-finite');const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y),size=r.width>=1&&r.height>=8,inside=r.left>=clip.left-1&&r.right<=clip.right+1&&r.top>=clip.top-1&&r.bottom<=clip.bottom+1;return {r:rect(r),size,inside,hit:!!hit&&e.contains(hit)}})
   chars.push({offset:index,cp:[...ch].map(c=>c.codePointAt(0)),members,legacy:members.length>0&&members.every(v=>v.size&&v.inside&&v.hit),hasPositive:members.some(v=>v.size&&v.inside&&v.hit)})
  }
  const oldD={reason:null},oldOK=oldPaint('pre.markdown-content.markdown-source',node.nodeValue,oldD,viewportBoundary)
  return {name,box:rect(b),clip:[clip.left,clip.top,clip.right,clip.bottom],css,ink,oldOracle:{ok:oldOK,reason:oldD.reason},chars,legacySizePass:chars.every(v=>v.members.length&&v.members.every(m=>m.size)),strictPass:ink&&chars.every(v=>v.legacy),allPrintableHavePositive:ink&&chars.every(v=>v.hasPositive),badOffsets:chars.filter(v=>!v.legacy).map(v=>v.offset),extraSizeOffsets:chars.filter(v=>v.hasPositive&&v.members.some(m=>!m.size)).map(v=>v.offset),noPositiveOffsets:chars.filter(v=>!v.hasPositive).map(v=>v.offset)}
 }
 const run=async()=>{
  await document.fonts.ready;await frames();const cases=[];cases.push(measure('baseline'))
  // Controlled diagnostic variants only, not product changes. Keep offsets stable
  // for newline→space and compare physical wrapping, then strict zero-ink negatives.
  const node=e.firstChild;node.nodeValue=expected.replace('\n',' ');await frames();cases.push(measure('newline-as-space'));node.nodeValue=expected
  e.style.width='180px';await frames();cases.push(measure('forced-wrap'));e.style.removeProperty('width')
  e.style.fontSize='0px';await frames();cases.push(measure('zero-font'));e.style.removeProperty('font-size')
  e.style.clipPath='inset(100%)';await frames();cases.push(measure('fully-clipped'));e.style.removeProperty('clip-path')
  e.style.color='transparent';e.style.webkitTextFillColor='transparent';await frames();cases.push(measure('transparent'));e.style.removeProperty('color');e.style.removeProperty('-webkit-text-fill-color');await frames();cases.push(measure('restored'))
  const base=cases[0],last=cases.at(-1),negative=cases.slice(3,6)
  const cssOK=base.css.fontSize==='14px'&&Math.abs(parseFloat(base.css.lineHeight)-23.1)<.25&&base.css.fontFamily.includes('ui-monospace')&&base.css.fontFamily.includes('Consolas')&&base.css.whiteSpace==='pre-wrap'&&base.css.overflowWrap==='anywhere'&&base.css.direction==='ltr'&&base.css.fontSynthesis==='none'&&base.ink&&base.box[4]>400&&base.box[0]>=base.clip[0]-1&&base.box[2]<=base.clip[2]+1&&base.box[1]>=base.clip[1]-1&&base.box[3]<=base.clip[3]+1&&innerWidth===1400&&innerHeight===940&&devicePixelRatio===1&&document.fonts.status==='loaded'
  const stable=JSON.stringify(base.chars)===JSON.stringify(last.chars)&&JSON.stringify(base.css)===JSON.stringify(last.css)&&JSON.stringify(base.oldOracle)===JSON.stringify(last.oldOracle)
  const negatives=negative.every(c=>!c.strictPass&&!c.allPrintableHavePositive&&c.oldOracle.ok===false)&&negative[0].noPositiveOffsets.length>0&&negative[1].noPositiveOffsets.length>0&&!negative[2].ink
  const allOrdinary=base.chars.every(c=>c.members.filter(m=>m.size).every(m=>m.inside&&m.hit))
  const small=base.chars.flatMap(c=>c.members.filter(m=>!m.size));const allSmallZero=small.length>0&&small.every(m=>m.r[4]===0||m.r[5]===0)
  const kind=base.legacySizePass?'no-size-reproduction':!base.allPrintableHavePositive?'no-positive-printable-member':allOrdinary&&allSmallZero?'zero-auxiliary-member':'nonzero-or-invalid-member'
  const exactOldReason=base.oldOracle.ok===false&&base.oldOracle.reason==='actual-char-size'
  window.__range615JSON=JSON.stringify({status:cssOK&&stable&&negatives?'diagnostic-complete':'blocked',identity,viewport:[innerWidth,innerHeight,devicePixelRatio],fonts:document.fonts.status,focused:document.hasFocus(),cssOK,stable,negatives,exactOldReason,classification:(exactOldReason?'':'diagnostic-only-')+kind,cases})
 }
 run().catch(()=>{window.__range615JSON=JSON.stringify({status:'blocked',reason:'page-measurement',identity})})
}
export function html615(css,identity){
 const article='<article class="transcript-entry" data-category="service" data-role="bashExecution" data-virtual-index="0" style="position:absolute;top:0;left:0;right:0"><header><div class="transcript-speaker"><strong>Command output</strong></div><div class="transcript-entry-meta"><time datetime="2026-12-02T10:00:00Z">Dec 2, 2026, 12:00:00 PM</time><button class="markdown-copy-button" type="button" aria-label="Copy output" title="Copy output"><span role="status" aria-live="polite">Copy output</span></button></div></header><pre class="markdown-content markdown-source">'+esc(LITERAL)+'</pre></article>'
 // Literal owned hierarchy from actual compiled H. Spacer approximates toolbar
 // height; no product JS, links, input, provider, or actual transcript read.
 return '<!doctype html><html lang="en" style="font-size:16px"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><style>'+css+'</style></head><body><div id="root"><div class="app-shell" style="font-family:Inter,\'Segoe UI Variable\',\'Segoe UI\',system-ui,-apple-system,sans-serif"><div class="settings-backdrop"><section class="settings-panel transcript-panel" role="dialog" aria-modal="true"><div aria-hidden="true" style="height:381px;flex:none"></div><div class="transcript-scroll"><div class="transcript-entries" style="height:510.75px;position:relative">'+article+'</div></div></section></div></div></div><script>('+rangePage615.toString()+')('+JSON.stringify(LITERAL)+','+JSON.stringify(identity)+',('+visibleControl.toString()+'),('+viewportFixedBackdrop612.toString()+'))<\/script></body></html>'
}
export function validate615(v,id){
 ck(v?.status==='diagnostic-complete'&&JSON.stringify(v.identity)===JSON.stringify(id)&&Array.isArray(v.viewport)&&JSON.stringify(v.viewport)==='[1400,940,1]'&&v.fonts==='loaded','receipt')
 ck(Array.isArray(v.cases)&&v.cases.map(c=>c.name).join('|')==='baseline|newline-as-space|forced-wrap|zero-font|fully-clipped|transparent|restored','cases')
 const pts=[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(LITERAL)].filter(x=>x.segment.trim()).map(x=>({offset:x.index,cp:[...x.segment].map(c=>c.codePointAt(0))}))
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),nums=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite)
 for(const c of v.cases){
  ck(c.chars.length===pts.length&&nums(c.box,6)&&nums(c.clip,4)&&typeof c.ink==='boolean'&&typeof c.oldOracle?.ok==='boolean','case-shape')
  const [l,t,r,b]=c.clip
  for(const [i,x] of c.chars.entries()){
   ck(x.offset===pts[i].offset&&same(x.cp,pts[i].cp)&&Array.isArray(x.members)&&x.members.length<=16,'range-members')
   for(const m of x.members){ck(nums(m.r,6)&&m.r[4]>=0&&m.r[5]>=0&&typeof m.hit==='boolean','range-rect');const [x0,y0,x1,y1,w,h]=m.r;ck(m.size===(w>=1&&h>=8)&&m.inside===(x0>=l-1&&x1<=r+1&&y0>=t-1&&y1<=b+1),'range-derived')}
   ck(x.legacy===(x.members.length>0&&x.members.every(m=>m.size&&m.inside&&m.hit))&&x.hasPositive===x.members.some(m=>m.size&&m.inside&&m.hit),'grapheme-derived')
  }
  ck(c.legacySizePass===c.chars.every(x=>x.members.length&&x.members.every(m=>m.size))&&c.strictPass===(c.ink&&c.chars.every(x=>x.legacy))&&c.allPrintableHavePositive===(c.ink&&c.chars.every(x=>x.hasPositive)), 'case-derived')
  ck(same(c.badOffsets,c.chars.filter(x=>!x.legacy).map(x=>x.offset))&&same(c.extraSizeOffsets,c.chars.filter(x=>x.hasPositive&&x.members.some(m=>!m.size)).map(x=>x.offset))&&same(c.noPositiveOffsets,c.chars.filter(x=>!x.hasPositive).map(x=>x.offset)),'offset-derived')
 }
 const base=v.cases[0],last=v.cases.at(-1),negative=v.cases.slice(3,6)
 const css=base.css,cssOK=css.fontSize==='14px'&&Math.abs(parseFloat(css.lineHeight)-23.1)<.25&&css.fontFamily.includes('ui-monospace')&&css.fontFamily.includes('Consolas')&&css.whiteSpace==='pre-wrap'&&css.overflowWrap==='anywhere'&&css.direction==='ltr'&&css.fontSynthesis==='none'&&base.ink&&base.box[4]>400&&base.box[0]>=base.clip[0]-1&&base.box[2]<=base.clip[2]+1&&base.box[1]>=base.clip[1]-1&&base.box[3]<=base.clip[3]+1
 const stable=same(base.chars,last.chars)&&same(base.css,last.css)&&same(base.oldOracle,last.oldOracle)
 const negatives=negative.every(c=>!c.strictPass&&!c.allPrintableHavePositive&&c.oldOracle.ok===false)&&negative[0].noPositiveOffsets.length>0&&negative[1].noPositiveOffsets.length>0&&!negative[2].ink
 ck(cssOK&&stable&&negatives&&v.cssOK===cssOK&&v.stable===stable&&v.negatives===negatives,'independent-negative-controls')
 ck(v.cases[2].box[4]<base.box[4]&&v.cases[2].box[5]>base.box[5],'forced-wrap-geometry')
 const small=base.chars.flatMap(c=>c.members.filter(m=>!m.size)),allSmallZero=small.length>0&&small.every(m=>m.r[4]===0||m.r[5]===0),allOrdinary=base.chars.every(c=>c.members.filter(m=>m.size).every(m=>m.inside&&m.hit))
 const kind=base.legacySizePass?'no-size-reproduction':!base.allPrintableHavePositive?'no-positive-printable-member':allOrdinary&&allSmallZero?'zero-auxiliary-member':'nonzero-or-invalid-member'
 const old=base.oldOracle.ok===false&&base.oldOracle.reason==='actual-char-size'
 ck(v.exactOldReason===old&&v.classification===(old?'':'diagnostic-only-')+kind,'classification')
 return true
}
async function main(){
 const e=process.env,identity={run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,proof:e.GITHUB_SHA,product:H,tree:TREE,priorProof:PRIOR,priorTree:PRIOR_TREE,priorRun:'51656126477',priorScenarioBlob:PRIOR_SCENARIO_BLOB,engine:'2.52.6'}
 const event=JSON.parse(await readFile(e.GITHUB_EVENT_PATH,'utf8'));admitEnv(e,event)
 if(process.argv[2]==='--validate'){
  ck(txt('rev-parse','HEAD')===e.GITHUB_SHA&&txt('show','-s','--format=%P','HEAD')===H,'receipt-proof')
  const parent=await realpath(e.RUNNER_TEMP),root=join(parent,'omp615-range-diag'),path=join(root,'receipt.json');ck(process.argv[3]===path&&await realpath(root)===root&&await realpath(path)===path,'receipt-owned-path')
  const stat=await lstat(path);ck(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=161000,'receipt-owned-file')
  const envelope=JSON.parse(await readFile(path,'utf8'));ck(envelope.engineActual==='2.52.6','actual-engine');const v=envelope.receipt;validate615(v,identity)
  const font=q=>execFileSync('fc-match',['-f','%{family}\n',q],{encoding:'utf8',timeout:5000,maxBuffer:4096,env:{...process.env,HOME:join(root,'home'),XDG_DATA_HOME:join(root,'home'),XDG_CACHE_HOME:join(root,'tmp'),XDG_RUNTIME_DIR:join(root,'tmp'),LANG:'C.UTF-8'}}).trim();console.log(JSON.stringify({status:'diagnostic-complete',classification:v.classification,oldOracle:v.cases[0].oldOracle,badOffsets:v.cases[0].badOffsets,extraSizeOffsets:v.cases[0].extraSizeOffsets,noPositiveOffsets:v.cases[0].noPositiveOffsets,engine:envelope.engineActual,fonts:{mono:font('monospace'),cjk:font('monospace:lang=zh-cn')},run:identity.run,proof:identity.proof}));return
 }
 ck(process.argv[2]==='--prepare','mode')
 ck(txt('rev-parse','HEAD')===e.GITHUB_SHA&&txt('show','-s','--format=%P','HEAD')===H&&txt('rev-parse',H+'^{tree}')===TREE&&txt('rev-parse',OLD+'^{tree}')==='3f4056eb563087bf09b195fd38498a940a28b38a'&&txt('rev-parse',BASE+'^{tree}')==='90d1a96c9c0e756025970480164423ce60d5c347'&&txt('cat-file','-p',H).split('\n').filter(v=>v.startsWith('parent ')).join('\n')==='parent '+OLD&&txt('cat-file','-p',OLD).split('\n').filter(v=>v.startsWith('parent ')).join('\n')==='parent '+BASE,'product-pins')
 ck(txt('diff','--no-renames','--name-status',H,'HEAD')===[ORACLE,SCRIPT,C,WF].map(p=>'A\t'+p).sort().join('\n'),'proof-scope')
 for(const [p,h] of [[SCRIPT,e.DIAG_SCRIPT_SHA256],[C,e.DIAG_C_SHA256]])ck(sha(git('show','HEAD:'+p))===h&&sha(await readFile(p))===h,'proof-file')
 const oldOracleSha='9ffe9fece7adcb8331b28a834aa0e9351704a6faa4ef33c43572ed836392bd7a'
 ck(txt('rev-parse',PRIOR+'^{tree}')===PRIOR_TREE&&txt('cat-file','-p',PRIOR).split('\n').filter(v=>v.startsWith('parent ')).join('\n')==='parent '+H,'prior-proof')
 const prior=git('show',PRIOR+':'+PRIOR_SCENARIO),fragment=prior.subarray(2638,12916),copied=await readFile(ORACLE)
 ck(txt('rev-parse',PRIOR+':'+PRIOR_SCENARIO)===PRIOR_SCENARIO_BLOB&&prior.length===48022&&sha(prior)===PRIOR_SCENARIO_SHA,'prior-scenario')
 const encoded=LITERAL.replaceAll('\\','\\\\').replaceAll("'","\\'").replaceAll('\n','\\n')
 ck(prior.toString('utf8').includes("export const first615='"+encoded+"'\n"),'prior-literal')
 ck(fragment.length===10278&&sha(fragment)===oldOracleSha&&sha(git('show','HEAD:'+ORACLE))===oldOracleSha&&copied.equals(fragment),'old-oracle')
 const workflow=await readFile(WF,'utf8');ck(workflow.includes('branches: ['+BRANCH+']')&&workflow.includes("github.ref == '"+REF+"'")&&workflow.includes('runs-on: ubuntu-24.04'),'workflow-pins')
 const css=CSS.map(([p,blob,h])=>{const b=git('show',H+':'+p);ck(txt('rev-parse',H+':'+p)===blob&&sha(b)===h,'css-source');return b.toString('utf8')}).join('\n')
 const parent=await realpath(e.RUNNER_TEMP),root=join(parent,'omp615-range-diag');await mkdir(root,{mode:0o700});ck(await realpath(root)===root&&dirname(root)===parent,'owned-root');await writeFile(join(root,'fixture.html'),html615(css,identity),{flag:'wx',mode:0o600});await mkdir(join(root,'home'),{mode:0o700});await mkdir(join(root,'tmp'),{mode:0o700});console.log('Exact source and standalone fixture admitted')
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){try{await main()}catch(e){console.log(JSON.stringify({status:'blocked',reason:/^range615-[a-z-]+$/.test(e?.message??'')?e.message:'range615-operation'}));process.exitCode=1}}
