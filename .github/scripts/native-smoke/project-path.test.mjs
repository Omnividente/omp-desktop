import test from 'node:test'
import assert from 'node:assert/strict'
import {chmod,mkdtemp,mkdir,readFile,writeFile,rename,utimes,lstat,realpath,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import vm from 'node:vm'
import {before,correctSettings,disk,sameSettings,stopAndRead,fits,makeFixture,plan,readSurface,sameRows} from './project-path.mjs'
const win=plan('C:\\Private Temp\\native-Q',true),lin=plan('/tmp/native-Q',false)
test('Windows original has different case/slashes and trailing slash; neighbors not an alias',()=>{
 assert.match(win.a,/^C:\/.*\/App\/$/);assert.match(win.checks[0][1],/^"C:\\PRIVATE TEMP\\.*APP\\"$/)
 assert.equal(win.all.length,5);assert(!win.checks[0][2].includes(win.c));assert.notEqual(win.d,win.d.normalize('NFC'))
})
test('Unix lexical keys differ even after Rust normalization; both slash forms and quotes retained',()=>{
 assert.equal(new Set(lin.all.map(x=>x.replaceAll('\\','/'))).size,4);assert.match(lin.a,/\/A\/literal\\name\/App$/)
 assert.match(lin.b,/\/B\/literal\/name\/App$/);assert.match(lin.c,/\/"Quoted"\/App$/)
 assert.throws(()=>plan('C:relative',true),/identities/);assert.throws(()=>plan('relative',false),/identities/)
})
for(const [id,got] of [['prefix',[win.b]],['child',[win.c]],['unicode',[win.d.normalize('NFC')]],
 ['duplicate',[win.a,win.a]],['missing',[]],['extra',[win.a,win.b]]])
 test('exact row oracle rejects '+id,()=>assert.equal(sameRows(got,id==='unicode'?[win.d]:[win.a]),false))
test('matching does not mutate or depend on sort order',()=>{const r=[win.b,win.a];assert(sameRows(r,[win.a,win.b]));assert.deepEqual(r,[win.b,win.a])})
test('empty must show correct query, focus, localized live count and zero rows',()=>{
 const s={value:'x',focus:true,rows:[],current:[],label:'No matching projects'}
 assert(fits(s,'switcher','x',[],4,win.home))
 for(const m of [{label:'Projects: 1 of 4'},{value:''},{focus:false},{rows:[win.b]}])
   assert(!fits({...s,...m},'switcher','x',[],4,win.home))
 assert(!fits(null,'rail','x',[],4,win.home));assert(!fits({...s,label:''},'rail','x',[],4,win.home))
})
test('settings rejects changed recents, extras and lost original spelling',()=>{
 const s={lastWorkspace:win.home,recentWorkspaces:win.all,desktopTheme:'dark'}
 assert(correctSettings({...s,lastWorkspace:win.a},s,win.a))
 for(const patch of [{lastWorkspace:win.a.slice(0,-1)},{recentWorkspaces:[]},{verbose:true},{desktopTheme:'system'}])
   assert(!correctSettings({...s,lastWorkspace:win.a,...patch},s,win.a))
})
// Real browser mutations are in browser-preflight.py. These samples keep the
// native workflow's preflight deterministic and independent of Playwright.
function page(o={}){
 const rect=(l=1,t=1,r=51,b=20)=>({left:l,top:t,right:r,bottom:b,width:r-l,height:b-t})
 let hit
 const n=(text='',parent=null,attrs={})=>({parentElement:parent,textContent:text,innerText:text,clientLeft:0,clientTop:0,clientWidth:100,clientHeight:100,attrs,
   getAttribute(k){return this.attrs[k]??null},getBoundingClientRect(){return this.box??rect()},getClientRects(){return [this.getBoundingClientRect()]},
   contains(x){for(;x;x=x.parentElement)if(this===x)return true;return false},
   querySelectorAll(k){return this.map?.[k]??[]}})
 const scope=n(),field=n('',scope),list=n('',scope),label=n('Projects shown: 1',scope,{'aria-live':'polite','aria-atomic':'true'}),
 button=n('',list,{'aria-expanded':'true'}),small=n('/A',button),strong=n('A',button)
 label.attrs['aria-live']=o.aria??'polite';field.value='X';button.classList={contains:()=>true};button.title='A\n/A';
 scope.map={'.project-search input[type=search]':o.absent?[]:[field],'#project-rail-list.project-list':[list],'.project-search .project-search-count':o.noCount?[]:[label]}
 list.map={'button.project-item':[button]};button.map={'strong':[strong],'.project-copy > small':[small]}
 const all=[scope,field,list,label,button,small,strong],overlay=n()
 if(o.clipped){list.box=rect(80,1,100,20);list.css={overflowX:'hidden'}}
 if(o.zero)button.box=rect(1,1,1,1);if(o.outside)button.box=rect(120,1,150,20)
 if(o.css)small.css=o.css;if(o.hiddenCount)label.css={opacity:'0'};if(o.spoof)small.textContent='/B'
 for(const el of all){const initial=el.getClientRects;el.getClientRects=function(){hit=this;return initial.call(this)}}
 const win={};win.top=o.child?{}:win
 const document={title:'OMP Desktop',hasFocus:()=>!o.blur,activeElement:field,createRange(){let node;return {selectNodeContents(v){node=v},getClientRects(){return node.getClientRects()}}},
   elementFromPoint:()=>o.cover&&hit===small?overlay:hit,
   querySelector:s=>s==='.runtime-pill.is-ready'?{}:s==='.terminal-tab,.xterm'?o.pty:null,
   querySelectorAll:s=>s==='body *'?all:s.startsWith('#project-rail')?o.scopeDup?[scope,scope]:[scope]:[]}
 const ctx={window:win,innerWidth:100,innerHeight:100,document,
   location:{href:o.href??'http://tauri.localhost/',origin:'http://tauri.localhost'},
   getComputedStyle:x=>({display:'block',visibility:'visible',color:'rgb(1,1,1)',opacity:'1',
     overflowX:'visible',overflowY:'visible',pointerEvents:'auto',getPropertyValue:()=>'',...x.css})}
 return vm.runInNewContext('('+readSurface+')("rail","http://tauri.localhost")',ctx)
}
test('visible correct root/index accepted',()=>{
 assert.equal(page().rows[0],'/A');assert.equal(page({href:'http://tauri.localhost/index.html'}).current[0],'/A')
})
for(const [name,opts] of Object.entries({blur:{blur:true},pty:{pty:true},absent:{absent:true},child:{child:true},
  wrongPath:{href:'http://tauri.localhost/other'},query:{href:'http://tauri.localhost/?view=wrong'},wrongOrigin:{href:'https://tauri.localhost/'},
  duplicateScope:{scopeDup:true},missingCount:{noCount:true},hiddenCount:{hiddenCount:true},missingAria:{aria:'off'},
  zeroArea:{zero:true},offscreen:{outside:true},clipped:{clipped:true},overlaid:{cover:true},wrongPathLabel:{spoof:true},
  display:{css:{display:'none'}},opacity:{css:{opacity:'0'}},visibility:{css:{visibility:'hidden'}},color:{css:{color:'rgba(1,1,1,0)'}}}))
 test('fail closed: '+name,()=>assert.equal(page(opts),null))
for(const surface of ['rail','switcher']){
 const obj={value:'all',focus:true,rows:[win.a,win.b],current:[win.a],label:surface==='rail'?'Projects shown: 2':'Projects: 2 of 5'}
 test(surface+' marker must be on the sole current row when present, no markers otherwise',()=>{
  const ok=(v,k)=>fits(v,surface,'all',[win.a,win.b],5,k)
  assert(ok(obj,win.a));assert(ok({...obj,current:[]},win.home))
  for(const [curr,last] of [[[win.b],win.a],[[win.a,win.b],win.a],[[],win.a],[[win.b],win.home],[[win.a,win.b],win.home]])
    assert(!ok({...obj,current:curr},last))
 })
}
test('startup allows only ctime; strict reads refuse even isolated ctime change',()=>{
 const first={bytes:Buffer.from('abc'),stat:{dev:1n,ino:2n,size:3n,mode:0o100600n,mtime:4n,ctime:5n}}
 const only={...first,stat:{...first.stat,ctime:6n}}
 assert(sameSettings(first,only,'startup'));assert(!sameSettings(first,only,'strict'));assert(!sameSettings(first,only,'other'))
 for(const key of ['dev','ino','size','mode','mtime'])assert(!sameSettings(first,{...only,stat:{...only.stat,[key]:99n}},'startup'))
 assert(!sameSettings(first,{...only,bytes:Buffer.from('xyz')},'startup'))
})
// The native runner resolves its temporary parent before mkdtemp. Do the same
// for unit fixtures: a Windows TEMP alias can differ from realpath(child).
const fixtureRoot=async(prefix,parent=tmpdir())=>mkdtemp(join(await realpath(parent),prefix))
test('aliased temporary parent: raw path fails the boundary; canonical fixtures pass',async()=>{
 const outer=await fixtureRoot('path-root-control-'),target=join(outer,'canonical temp directory'),alias=join(outer,'alias')
 await mkdir(target);await symlink(target,alias,process.platform==='win32'?'junction':'dir')
 const raw=await mkdtemp(join(alias,'old-'));await mkdir(join(raw,'workspace'))
 await assert.rejects(makeFixture(raw,join(raw,'fake')),/path-probe-fixture-boundary/)
 const root=await fixtureRoot('new-',alias);assert.equal(root,await realpath(root))
 await mkdir(join(root,'workspace'));const f=await makeFixture(root,join(root,'fake'))
 assert.equal(f.home,join(root,'workspace'))
})
async function box(){
 const root=await fixtureRoot('path-proof-r2-');for(const d of ['workspace','sessions','agent'])await mkdir(join(root,d))
 const f=await makeFixture(root,join(root,'fake')),settings=join(root,'settings.json')
 await writeFile(settings,JSON.stringify(f.seeded),{flag:'wx',mode:0o600})
 for(const n of ['a','b'])await writeFile(join(root,'sessions',n+'.jsonl'),'{"synthetic":true}\n',{flag:'wx',mode:0o600})
 const b=await before(root,settings,f);return {root,f,settings,b,check:(prev=b.first,when='strict')=>disk(root,settings,f,b,f.home,prev,when)}
}
test('real Unix loader-like repeated chmod is admitted only at startup; strict baseline then rotates',{skip:process.platform!=='linux'},async()=>{
 const x=await box();await new Promise(r=>setTimeout(r,15));await chmod(x.settings,0o600)
 const fresh=await x.check(x.b.first,'startup');assert.notEqual(fresh.stat.ctime,x.b.first.stat.ctime)
 await assert.rejects(x.check(),/unexpected-settings-write/);await x.check(fresh)
})
for(const kind of ['settings-bytes','settings-inode','settings-mtime','history','receiver','terminal','resume','agent']){
 test('shutdown-delayed '+kind+' is rejected AFTER stop despite passing pre-stop state',async()=>{
  const x=await box();await x.check();let stopped=false
  const stop=async()=>{await new Promise(r=>setTimeout(r,2));stopped=true
    if(kind==='settings-bytes')await writeFile(x.settings,JSON.stringify({...x.f.seeded,language:'ru'}))
    if(kind==='settings-inode'){await writeFile(x.settings+'.new',JSON.stringify(x.f.seeded));await rename(x.settings+'.new',x.settings)}
    if(kind==='settings-mtime')await utimes(x.settings,new Date(1e12),new Date(1e12))
    if(kind==='history')await writeFile(join(x.root,'sessions','a.jsonl'),'changed')
    if(kind==='receiver')await writeFile(join(x.root,'clock593-initial.json'),'changed')
    if(kind==='terminal'||kind==='resume')await writeFile(join(x.root,kind==='terminal'?'unexpected-clock-pty':'resumed-terminal-1'),'late')
    if(kind==='agent')await writeFile(join(x.root,'agent','late'),'late')
  }
  await assert.rejects(stopAndRead(stop,async()=>{assert.equal(stopped,true);await x.check()}),/path-probe-/)
  // Startup exception also never admits a rewritten inode/mtime/bytes or any history/receiver changes.
  await assert.rejects(x.check(x.b.first,'startup'),/path-probe-/)
 })
}
test('failed shutdown is never a successful strict read',async()=>{
 let read=false;await assert.rejects(stopAndRead(async()=>{throw Error('test-stop')},async()=>{read=true}),/test-stop/);assert(!read)
})
test('real temporary fixture and pristine history; fail closed on missing file or non-directory',{
 skip:process.platform!=='linux'&&process.platform!=='win32'},async()=>{
 const root=await fixtureRoot('path-probe-unit-')
 for(const d of ['workspace','sessions','agent'])await mkdir(join(root,d))
 const f=await makeFixture(root,join(root,'fake-receiver'))
 const settings=join(root,'settings.json');await writeFile(settings,JSON.stringify(f.seeded),{flag:'wx'})
 await assert.rejects(before(root,settings,f),/history-names/)
 for(const n of ['a','b'])await writeFile(join(root,'sessions',n+'.jsonl'),'{"synthetic":true}\n',{flag:'wx'})
 const b=await before(root,settings,f);assert.equal(b.history.length,2)
 const s=JSON.parse(await readFile(settings));await writeFile(settings,JSON.stringify({...s,language:'ru'}))
 await assert.rejects(before(root,settings,f),/seed-settings/)
 const bad=await fixtureRoot('path-probe-bad-')
 await writeFile(join(bad,'workspace'),'not a directory',{flag:'wx'})
 await assert.rejects(makeFixture(bad,join(bad,'fake')),/fixture-directory/)
})
