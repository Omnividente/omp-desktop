import assert from "node:assert/strict"
import {readFile,stat} from "node:fs/promises"
import {join} from "node:path"
const H="c808078fe01b7d18ae79ca5b9733c0620acf5651",T="be9809fdd39b307ec7a6cbca216de3e945bfce9e",B="9b0d0f28662629e04640a2fb9f840e3b92ccd7eb",BT="cdb3dec219f398170def1c6b4514cf134ac232d0",query="missing archive review"
const same=(a,b)=>assert.deepEqual(a,b),digest=x=>assert.match(x,/^[a-f0-9]{64}$/)
function stats(a){assert.ok(a.length&&a.every(x=>Number.isFinite(x)&&x>=0));const s=[...a].sort((a,b)=>a-b),mid=Math.floor(s.length/2);return{median:s.length%2?s[mid]:(s[mid-1]+s[mid])/2,p95:s[Math.ceil(.95*s.length)-1],max:s.at(-1),n:s.length}}
const evidence=a=>a.samples.map(({milliseconds,...s})=>s)
const statuses={
 en:{more:"Showing the first eight matches. Refine the query or paste an exact history file path.",none:"No matches in the discovered history of other projects."},
 ru:{more:"Показаны первые восемь совпадений. Уточните запрос или вставьте точный путь файла истории.",none:"В найденной истории других проектов совпадений нет."},
 zh:{more:"仅显示前八条匹配结果。请缩小搜索范围或粘贴精确的历史文件路径。",none:"其他项目中已发现的历史没有匹配项。"}
}
// Independent exact fixture sentinel. Equal baseline/candidate empty or
// wrong DOM selections cannot pass even if both show the same wrong output.
function checkSentinel(sample,index,lang,platform){
 const status=statuses[lang],prefix=platform==="windows"?"C:/PerfSynthetic":"/PerfSynthetic"
 if(index>=2){same(sample.rows,[]);assert.equal(sample.status,status.none);return}
 assert.equal(sample.status,status.more);assert.equal(sample.rows.length,8)
 for(let n=1;n<=8;n++){
  const r=sample.rows[n-1],path=prefix+"/journals/project-"+n+"/archive-"+n+"-résumé.jsonl"
  assert.equal(r.path,path);assert.equal(r.title,"Review "+n+" · Café Проект 中国 · deterministic synthetic archive details "+"ab".repeat(12))
  same(r.metadata,[path,"session-"+n,"provider/model-"+n]);assert.equal(r.workspacePath,prefix+"/workspace/"+n+"/Café Проект 中国")
  assert.ok(r.workspace.startsWith("Workspace "+n+" · Café Проект 中国 · ")&&r.workspace.length>("Workspace "+n+" · Café Проект 中国 · ").length)
 }
}

export function validateBrowser(r){
 same([r.source,r.tree,r.baseline,r.baselineTree],[H,T,B,BT]);assert.equal(r.status,"passed");assert.ok(!r.reason&&!r.cleanup);assert.equal(r.normalExit,true);assert.equal(r.loopbackOnly,true);assert.equal(r.nativeDesktop,false);assert.equal(r.productionCompiledComponent,true);assert.equal(r.transport,"actual-Chromium-CDP-trusted-key-events");assert.equal(r.query,query);assert.equal(r.trials,4);assert.match(r.engine,/^(?:Chrome|HeadlessChrome)\/\d+(?:\.\d+){3}$/);digest(r.browserExecutable)
 for(const [name,head,tree] of [["baseline",B,BT],["candidate",H,T]]){const b=r.builds[name];same([b.head,b.tree],[head,tree]);digest(b.distDigest);digest(b.lock);assert.ok(Number.isSafeInteger(b.files)&&b.files>=3&&b.files<=64)}
 assert.equal(r.builds.baseline.lock,r.builds.candidate.lock);assert.equal(r.builds.baseline.lock,"b3d7dbdc4b8b40044a4e26f440770e22647ec9dc44c3d9b1bbf7e1bb07ff09b4");assert.notEqual(r.builds.baseline.distDigest,r.builds.candidate.distDigest)
 same(r.results.map(v=>[v.lang,v.platform,v.count]),[["en","windows",10000],["ru","windows",10000],["zh","windows",10000],["zh","linux",10000],["ru","windows",4000]])
 for(const v of r.results){
  assert.equal(v.paired.length,4)
  const verify=(a,instrument)=>{
   assert.equal(a.samples.length,22)
   for(let i=0;i<22;i++){const s=a.samples[i];assert.equal(s.value,query.slice(0,i+1));assert.equal(s.key,query[i]);assert.equal(s.trusted,true);assert.equal(s.keyTrusted,true);assert.ok(Number.isFinite(s.milliseconds)&&s.milliseconds>=0);assert.ok(Array.isArray(s.rows)&&s.rows.length<=8&&typeof s.status==="string");for(const row of s.rows){assert.ok(typeof row.path==="string"&&typeof row.title==="string"&&typeof row.workspace==="string"&&typeof row.workspacePath==="string"&&Array.isArray(row.metadata)&&row.metadata.length>=2&&row.metadata.every(x=>typeof x==="string"))}checkSentinel(s,i,v.lang,v.platform)}
   assert.equal(a.samples.at(-1).rows.length,0);assert.ok(a.samples.at(-1).status.length>0)
   same(a.countsClosed,a.countsBefore);same(a.countsReopened,a.countsBefore);assert.equal(a.countsBefore.reads,0)
   for(const k of ["normalizations","localeFolds"]){assert.ok(Number.isSafeInteger(a.countsBefore[k]));assert.ok(instrument?a.countsBefore[k]>0:a.countsBefore[k]===0)}
  }
  for(const [i,pair] of v.paired.entries()){same(pair.order,i%2===0?["baseline","candidate"]:["candidate","baseline"]);verify(pair.baseline,false);verify(pair.candidate,false);same(evidence(pair.baseline),evidence(pair.candidate))}
  verify(v.counts.baseline,true);verify(v.counts.candidate,true);same(evidence(v.counts.baseline),evidence(v.counts.candidate))
  // Index reuse measured separately; no timing threshold or cherry-picking.
  for(const k of ["normalizations","localeFolds"])assert.ok(v.counts.candidate.countsBefore[k]<v.counts.baseline.countsBefore[k])
  for(const name of ["baseline","candidate"]){const trials=v.paired.map(p=>p[name].samples.map(s=>s.milliseconds));same(v.metrics[name],{all:stats(trials.flat()),firstCold:stats(trials.map(t=>t[0])),secondWarmBuild:stats(trials.map(t=>t[1])),subsequent:stats(trials.flatMap(t=>t.slice(2)))})}
 }
}
if(process.argv[1]?.endsWith("history-perf-browser-receipt.mjs")){
 const e=process.env,p=join(e.RUNNER_TEMP,"browser-evidence","typing.json"),s=await stat(p);assert.ok(s.isFile()&&s.size>0&&s.size<=16*1024*1024)
 const r=JSON.parse(await readFile(p,"utf8"));assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.attempt,"1");validateBrowser(r)
 console.log("Exact 5 cases x 4 paired trials x 22 trusted keys: all prefix outputs identical, separate median/p95/max raw timing and count-only evidence verified. Not native Desktop timing.")
}
