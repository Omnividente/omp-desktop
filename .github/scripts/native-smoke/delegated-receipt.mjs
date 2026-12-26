import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {readFile,readdir,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {expected,locale} from './delegated-fixture.mjs'
const H='d7cc4939c91fb5c6847b2fc927eff3655ad3bb6a',T='87818803af8ee36190c34813a8aa2ba9a23fc880',e=process.env,win=e.RUNNER_OS==='Windows',dir=join(e.RUNNER_TEMP,'native-evidence')
const hash=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex')},sha=b=>createHash('sha256').update(b).digest('hex')
const r=JSON.parse(await readFile(join(dir,'delegated-history.json'),'utf8'))
assert.match(H,/^[a-f0-9]{40}$/);assert.match(T,/^[a-f0-9]{40}$/)
assert.equal(r.status,'passed');assert.equal(r.phase,'complete');assert.ok(!r.failure&&!r.cleanup)
assert.equal(r.source,H);assert.equal(r.tree,T);assert.equal(r.witness,e.GITHUB_SHA);assert.equal(r.run,e.GITHUB_RUN_ID);assert.equal(r.os,e.RUNNER_OS);assert.equal(r.attempt,'1')
assert.equal(r.desktop,await hash(join('product','src-tauri','target','debug',win?'omp-desktop.exe':'omp-desktop')));assert.equal(r.receiverDigest,await hash(join(e.RUNNER_TEMP,win?'receiver.exe':'receiver')))
assert.equal(r.fixtureFormat,'native-v19.8.14-synthetic');assert.equal(r.receiver,'metadata-only-compat-19.8.13');assert.deepEqual(r.locales.map(x=>[x.lang,x.theme]),[['en','dark'],['ru','light'],['zh','system']])
const uint=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max
const digest=x=>assert.match(x,/^[a-f0-9]{64}$/)
function row(v){assert.ok(v.active&&v.visible&&v.horizontal&&v.hit&&Number.isFinite(v.scrollTop)&&v.scrollTop>0&&v.scrollHeight>v.clientHeight&&v.clientHeight>0&&Number.isFinite(v.top)&&v.top>=-1&&Number.isFinite(v.bottom)&&v.bottom>=-1);assert.deepEqual([v.width,v.style,v.offset],['2px','solid','-2px'])}
function dialogue(v,messages){assert.deepEqual(v,{count:messages.length,exact:true,digest:sha(JSON.stringify(messages)),focused:true,privateAbsent:true,inert:true,rendered:true})}
function fixture(v,changed){assert.deepEqual(Object.keys(v).sort(),['childAppend','files','manifestDigest','parentAppend']);assert.equal(v.files,25);digest(v.manifestDigest);assert.equal(v.childAppend,changed);assert.equal(v.parentAppend,changed)}
function folders(k){assert.deepEqual(Object.keys(k).sort(),['compiler','folders','resolver']);for(const p of [k.compiler,k.resolver]){assert.deepEqual(Object.keys(p).sort(),['exitCode','outcome','stderrBytes','stdoutBytes']);assert.equal(p.outcome,'exited');assert.equal(p.exitCode,0);assert.equal(p.stderrBytes,0);assert.ok(uint(p.stdoutBytes,0,4096))};assert.ok(k.resolver.stdoutBytes>0);const fixture={hresult:0,pathClass:'fixture-expected',exists:true,reparse:false},ordinary={hresult:0,pathClass:'ordinary-host',exists:true,reparse:null};assert.deepEqual(Object.keys(k.folders).sort(),['local','profile','roaming']);for(const n of ['local','profile','roaming']){const f=k.folders[n];assert.deepEqual(Object.keys(f).sort(),['dontVerify','verified']);assert.deepEqual(f.verified,n==='profile'&&f.verified.pathClass==='ordinary-host'?ordinary:fixture);assert.deepEqual(f.dontVerify,f.verified)}}
const permitted=['version','config','config-path','config-text','model-refresh','models','usage','update','agents-unpack'],required=permitted.filter(n=>n!=='models')
for(const x of r.locales){
 assert.equal(x.status,'passed');assert.equal(x.engine,win?'WebView2':'WebKitGTK');assert.ok(typeof x.engineVersion==='string'&&x.engineVersion.length>0&&x.engineVersion.length<=100);assert.ok(uint(x.desktopPid,1,2**32-1));assert.ok(x.theme==='system'?['dark','light'].includes(x.appliedTheme):x.appliedTheme===x.theme)
 assert.ok(!x.denials);assert.equal(x.ordinaryPathsAbsent,true);assert.equal(x.cleanup,true);assert.equal(x.outerFocus,true)
 if(win)folders(x.knownFolders);else assert.equal(x.knownFolders,undefined)
 assert.ok(Number.isFinite(x.parentScroll)&&x.parentScroll>0&&Number.isFinite(x.parentAfterResize)&&x.parentAfterResize>=0);assert.ok(uint(x.rowTabs,16,24));assert.ok(uint(x.keys.Tab,x.rowTabs+1,100)&&uint(x.keys.Enter,3,20)&&x.keys.Escape===2);assert.ok(Object.keys(x.keys).every(k=>['Tab','Enter','Escape','PageDown'].includes(k)));if(x.keys.PageDown!==undefined)assert.equal(x.keys.PageDown,1)
 assert.deepEqual(x.list,{count:16,skipped:3});for(const g of [x.before,x.afterBack,x.afterEscape])row(g);assert.equal(x.before.scrollTop,x.afterBack.scrollTop);assert.equal(x.before.clientHeight,x.afterBack.clientHeight);assert.ok(x.afterEscape.clientHeight<x.afterBack.clientHeight)
 assert.ok(x.resized.width>=900&&x.resized.height>=600&&x.resized.width===x.windowBeforeResize.width&&x.windowBeforeResize.height-x.resized.height>=60);assert.deepEqual(x.parentChecks,{list:x.parentScroll,row:x.parentScroll,detail:x.parentScroll,back:x.parentScroll,escape:x.parentAfterResize,outer:x.parentAfterResize})
 const l=locale[x.lang],normal=[{role:l.user,text:expected.user},{role:l.assistant,text:expected.assistant}];dialogue(x.detail,normal);dialogue(x.detailAgain,normal)
 fixture(x.fixtureBefore,false);fixture(x.fixtureAfter,x.lang==='en');if(x.lang==='en'){assert.notEqual(x.fixtureBefore.manifestDigest,x.fixtureAfter.manifestDigest);dialogue(x.bounded,[{role:l.assistant,text:expected.bounded}]);dialogue(x.refreshed,[...normal,{role:l.assistant,text:expected.newer}]);assert.equal(x.staleChild,true);assert.ok(['unavailable','ui-invalidated'].includes(x.staleParent));assert.equal(x.staleParentNoData,true)}else{assert.deepEqual(x.fixtureBefore,x.fixtureAfter);for(const n of ['bounded','refreshed','staleChild','staleParent','staleParentNoData'])assert.equal(x[n],undefined)}
 digest(x.settingsBefore);assert.equal(x.settingsAfter,x.settingsBefore)
 for(const m of [x.metadataBefore,x.metadataAfter]){assert.ok(Object.keys(m).every(k=>permitted.includes(k)));assert.ok(required.every(k=>uint(m[k],1,100)));assert.ok(Object.values(m).every(n=>uint(n,1,100)))};for(const k of Object.keys(x.metadataBefore))assert.ok(x.metadataAfter[k]>=x.metadataBefore[k])
}
assert.deepEqual(r.screenshots,['en','ru','zh'].flatMap(l=>[l+'-detail.png',l+'-row16.png']));assert.deepEqual((await readdir(dir)).sort(),['delegated-history.json',...r.screenshots].sort());for(const n of r.screenshots){const p=join(dir,n),s=await stat(p);assert.ok(s.size>1024&&s.size<8*1024*1024);assert.equal((await readFile(p)).subarray(0,8).toString('hex'),'89504e470d0a1a0a')}
console.log('Verified isolated saved delegated history on '+e.RUNNER_OS+' (3 locales, no PTY/provider)')
