// Test-only ACL: disposable detached build metadata, never an installed or release binary.
import {readFile,readdir,writeFile,lstat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {strict as a} from 'node:assert'
const base='src-tauri/',dir=base+'capabilities/',cap=dir+'default.json',build=base+'build.rs'
const apps=['bootstrap','load_omp_config','sample_resource_health','read_project_launch_declaration','read_project_git_checkout','desktop_update_status','check_omp_update','save_workspace_selection','read_session_transcript']
const core={'core:app:allow-version':'version','core:event:allow-listen':'listen','core:event:allow-unlisten':'unlisten','core:window:allow-set-progress-bar':'set_progress_bar','core:window:allow-is-focused':'is_focused','clipboard-manager:allow-write-text':'write_text'}
const perm=cmd=>'allow-'+cmd.replaceAll('_','-'),permissions=[...apps.map(perm),...Object.keys(core)]
const hash=b=>createHash('sha256').update(b).digest('hex')
const git=args=>execFileSync('git',args,{encoding:'utf8'}).trim()
const checked=async(p,d)=>{a.equal(hash(await readFile(p)),d);return p}
const missing=async p=>{try{await lstat(p);a.fail('unexpected ACL input')}catch(e){if(e.code!=='ENOENT')throw e}}
const buildText=`fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[${apps.map(c=>'"'+c+'"').join(', ')}]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("witness ACL build");
}
`
const capability={$schema:'../gen/schemas/desktop-schema.json',identifier:'default',description:'Isolated native UI witness only',windows:['main'],permissions}
const capText=JSON.stringify(capability,null,2)+'\n'
a.equal(git(['rev-parse','HEAD']),'6f90fde2b0c24d2b92e3f5dbe2ca1cf1a90c202b')
a.equal(git(['rev-parse','HEAD^{tree}']),'1d0d06ecead10307bea4dc3a62a53e969f05ccbf')
a.equal(process.env.TAURI_CONFIG,undefined);a.equal(process.env.REMOVE_UNUSED_COMMANDS,undefined)
a.deepEqual(await readdir(dir),['default.json'])
await checked(base+'Cargo.lock','874e9e7a5ab6d0ab3faa1aca65033e514dd77288702c9c8b6171b5f6d540241d')
await checked(base+'tauri.conf.json','440a697f01d5db035babc94839aef870e943c67879e56407104e857ba3eb7234')
await checked(base+'src/omp_bridge.rs','a88d889761565b19e8adb330f5164da3e2e14e6a25de6c3ef50284a14fa38756')
await checked(base+'src/session_lease.rs','ee95fdea483b3d1cbe780b1030518ead2e2481209084c743b61f6d300926474b')
await checked(base+'src/terminal.rs','272d146ef57966519206b2717ba6f9b5e2490fa94a697d61f1120a942e5a0dd4')
await checked(base+'src/lib.rs','950826f89e43561f332c70ca02ae8f9a314c2ab86a589bb18eb4b9444c12e495')
await checked(base+'src/sessions.rs','f927f4e171a4168f4cab9ec8e978202b1b1c02d8ff4cc711b652eed4d9e9f2c9')
await checked(base+'src/models.rs','2bec9506fc3daa6d2078102847442c55a0e05c25843b4d40e1c193511e1530db')
await checked('src/App.css','188461301d7b2a6793dd091209d5a08a8a4e3edd6e6222dd47eb217391200716')
await checked('src/TranscriptModal.tsx','884b280902aca8db9f57cc7c74b5f41f9d0e68dd765f069da0182219fabf00f6')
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
 for(const [id,cmd] of Object.entries(core)){
  const split=id.lastIndexOf(':'),m=manifests[id.slice(0,split)],p=m?.permissions?.[id.slice(split+1)]
  a.deepEqual(p?.commands,{allow:[cmd],deny:[]})
 }
 console.log('Exact generated app and core ACL permission allowlist verified')
}
