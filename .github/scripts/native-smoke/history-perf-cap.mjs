// Test-only ACL: disposable detached build metadata, never an installed or release binary.
import {readFile,readdir,writeFile,lstat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {strict as a} from 'node:assert'
const base='src-tauri/',dir=base+'capabilities/',cap=dir+'default.json',build=base+'build.rs'
const apps=['bootstrap','load_omp_config','sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','read_session_transcript']
const core={'core:app:allow-version':'version','core:event:allow-listen':'listen','core:event:allow-unlisten':'unlisten','core:window:allow-is-focused':'is_focused'}
const perm=cmd=>'allow-'+cmd.replaceAll('_','-'),permissions=[...apps.map(perm),...Object.keys(core)]
const hash=b=>createHash('sha256').update(b).digest('hex')
const git=args=>execFileSync('git',args,{encoding:'utf8'}).trim()
// Expand the *generated* core:default permission graph actually used by
// the exact production capability (its bytes are pinned before overlay).
// A manifest merely defining an opt-in permission is not a default grant.
function productionCoreDefaults(manifests){
 const visiting=new Set(),visited=new Set(),ids=new Set(),allowed=new Set(),denied=new Set()
 const visit=ref=>{
  a.ok(typeof ref==='string'&&/^core(?::[a-z][a-z0-9-]*)+$/u.test(ref),'invalid core permission ref')
  a.ok(!visiting.has(ref)&&visiting.size<32&&visited.size<1024,'cyclic or oversized core permission graph')
  if(visited.has(ref))return
  visiting.add(ref)
  const split=ref.lastIndexOf(':'),key=ref.slice(0,split),id=ref.slice(split+1),manifest=manifests[key]
  a.ok(manifest&&manifest.permissions&&manifest.permission_sets,'missing core manifest')
  const set=id==='default'?manifest.default_permission:manifest.permission_sets[id],permission=manifest.permissions[id]
  a.ok(Boolean(set)!==Boolean(permission),'unknown or ambiguous core permission')
  if(set){
   a.equal(set.identifier,id);a.ok(Array.isArray(set.permissions)&&set.permissions.length<=512&&new Set(set.permissions).size===set.permissions.length)
   for(const next of set.permissions){a.ok(typeof next==='string');visit(next.includes(':')?next:key+':'+next)}
  }else{
   a.equal(permission.identifier,id);ids.add(ref)
   for(const [kind,target] of [['allow',allowed],['deny',denied]]){
    const commands=permission.commands?.[kind]
    a.ok(Array.isArray(commands)&&commands.length<=512&&commands.every(c=>typeof c==='string'&&/^[a-z][a-z0-9_]*$/u.test(c)))
    for(const cmd of commands)target.add(key+'|'+cmd)
   }
  }
  visiting.delete(ref);visited.add(ref)
 }
 visit('core:default');return {ids,allowed,denied}
}
function verifyProductionCore(manifests){
 const production=productionCoreDefaults(manifests)
 for(const [id,cmd] of Object.entries(core)){
  const split=id.lastIndexOf(':'),key=id.slice(0,split),m=manifests[key],p=m?.permissions?.[id.slice(split+1)]
  a.deepEqual(p?.commands,{allow:[cmd],deny:[]})
  a.ok(production.ids.has(id)&&production.allowed.has(key+'|'+cmd)&&!production.denied.has(key+'|'+cmd),'test permission not in production core default')
 }
 a.ok(!production.ids.has('core:window:allow-set-progress-bar')&&!production.allowed.has('core:window|set_progress_bar'),'progress permission unexpectedly defaulted')
 a.ok(!permissions.includes('core:window:allow-set-progress-bar'))
}
const checked=async(p,d)=>{a.equal(hash(await readFile(p)),d);return p}
const missing=async p=>{try{await lstat(p);a.fail('unexpected ACL input')}catch(e){if(e.code!=='ENOENT')throw e}}
const buildText=`fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[${apps.map(c=>'"'+c+'"').join(', ')}]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("witness ACL build");
}
`
const capability={$schema:'../gen/schemas/desktop-schema.json',identifier:'default',description:'Isolated native UI witness only',windows:['main'],permissions}
const capText=JSON.stringify(capability,null,2)+'\n'
a.equal(git(['rev-parse','HEAD^{tree}']),'be9809fdd39b307ec7a6cbca216de3e945bfce9e')
a.equal(process.env.TAURI_CONFIG,undefined);a.equal(process.env.REMOVE_UNUSED_COMMANDS,undefined)
a.deepEqual(await readdir(dir),['default.json'])
await checked(base+'Cargo.lock','4c87cb667b709b79c0e53d8ed22ac7a17e2e098fc1d5d678348f71f84cd803da')
await checked(base+'tauri.conf.json','32af2c17989cb9e0e4c7b48f5242a19f462c631896d433f803cbcd4e08589ff6')
await checked(base+'src/lib.rs','7070bce1708f250288c3a9a88cdac09b0378fad25f25fda8a1d3f39a9b92a0e0')
if(process.argv.length===2){
 a.equal(git(['diff','--name-only']),'');a.equal(git(['status','--porcelain','--untracked-files=normal']),'')
 await missing(base+'permissions');await missing(base+'gen/schemas/acl-manifests.json');await missing(base+'gen/schemas/capabilities.json')
 await checked(build,'487059eaf8a947b80f20a9aacac038a5047b2ad69d2401b827376c67d6fe847f')
 await checked(cap,'103d91e107f6e3cc78b90371e53f24743f33499a72d18f5f36f876454c60dc0d')
 await writeFile(build,buildText);await writeFile(cap,capText)
}else{
 a.deepEqual(process.argv.slice(2),['--verify-built'])
 a.deepEqual(git(['diff','--name-only']).split('\n'),[build,cap])
 a.equal(await readFile(build,'utf8'),buildText);a.equal(await readFile(cap,'utf8'),capText)
 const manifests=JSON.parse(await readFile(base+'gen/schemas/acl-manifests.json','utf8')),m=manifests['__app-acl__']
 a.ok(m&&m.default_permission===null);a.deepEqual(m.permission_sets,{})
 a.deepEqual(Object.keys(m.permissions).sort(),apps.flatMap(c=>[perm(c),perm(c).replace(/^allow-/,'deny-')]).sort())
 for(const c of apps){a.deepEqual(m.permissions[perm(c)].commands,{allow:[c],deny:[]});a.deepEqual(m.permissions[perm(c).replace(/^allow-/,'deny-')].commands,{allow:[],deny:[c]})}
 const caps=JSON.parse(await readFile(base+'gen/schemas/capabilities.json','utf8'))
 a.deepEqual(Object.keys(caps),['default']);const x=caps.default
 a.equal(x.identifier,'default');a.equal(x.local,true);a.deepEqual(x.windows,['main']);a.deepEqual(x.permissions,permissions)
 a.ok(x.remote==null&&x.platforms==null&&(!x.webviews||x.webviews.length===0))
 verifyProductionCore(manifests)

 console.log('Exact generated app and core ACL permission allowlist verified')
}
