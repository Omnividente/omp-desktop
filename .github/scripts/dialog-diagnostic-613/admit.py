"""Private one-shot source/lock admission; no Desktop build or native access."""
from pathlib import Path
import hashlib,io,json,os,re,shutil,subprocess,sys,tarfile,tomllib,urllib.request
H='9a537d902163c7bb400a4cf9fe657408c75aea3e';TREE='b3617a59988d8dfad23fae9cf15bdd5799ef363b'
P='78bbe7a8bfb1c623ecd60f94972ce031e3cbbbc9';PT='4fdbfe9d5f3c846ca1cf22c66046b49080d9dcf9'
BR='dot/proof-saved-restore-dialog-diag-once'
D=Path(__file__).resolve().parent
def sha(data): return hashlib.sha256(data).hexdigest()
def ck(v,code):
    if not v: raise ValueError('dialog613-'+code)
def git(*a): return subprocess.check_output(['git',*a])
def txt(*a): return git(*a).decode().strip()
def exact_env(e,event):
    ck(e.get('GITHUB_ACTIONS')=='true' and e.get('RUNNER_ENVIRONMENT')=='github-hosted' and e.get('RUNNER_ARCH')=='X64' and e.get('RUNNER_OS') in ('Linux','Windows') and e.get('GITHUB_REPOSITORY')=='Omnividente/omp-desktop' and e.get('GITHUB_EVENT_NAME')=='push' and e.get('GITHUB_REF')=='refs/heads/'+BR and e.get('GITHUB_RUN_ATTEMPT')=='1' and re.fullmatch(r'[1-9]\d{0,15}',e.get('GITHUB_RUN_ID','')) and re.fullmatch(r'[a-f0-9]{40}',e.get('GITHUB_SHA','')) and e.get('SOURCE_SHA')==H,'admission')
    ck(event.get('repository',{}).get('full_name')=='Omnividente/omp-desktop' and event.get('ref')==e['GITHUB_REF'] and event.get('before')==H and event.get('after')==e['GITHUB_SHA'] and all(event.get(k) is False for k in ('created','deleted','forced')),'transition')
def check_source():
    ck(txt('rev-parse','HEAD')==os.environ['GITHUB_SHA'] and txt('show','-s','--format=%P','HEAD')==H,'head-parent')
    ck(txt('rev-parse',H+'^{tree}')==TREE and txt('rev-parse',P+'^{tree}')==PT and [x for x in txt('cat-file','-p',P).splitlines() if x.startswith('parent ')]==['parent '+H],'source-tree')
    pins={'src-tauri/Cargo.lock':'874e9e7a5ab6d0ab3faa1aca65033e514dd77288702c9c8b6171b5f6d540241d','src-tauri/Cargo.toml':'3ab07d4f1b3e97a8d93afb99fccd531032058ff6614b66311756a9fe55860d19','src-tauri/build.rs':'487059eaf8a947b80f20a9aacac038a5047b2ad69d2401b827376c67d6fe847f','src/App.tsx':'fdb54b325c883d89f039543c00d5752c34200784f5b2d46615ca1a0c7ae6a166','package-lock.json':'dd58e1981eb352dbd5830faa0b2f7c6b277b35875d3314df4f28f1ebf35ad16f','src/i18n.ts':'787d6097a67713ad2360f10f49cfbca946599aabddaa67b05f2caec8ef455b08'}
    for path,want in pins.items():ck(sha(git('show',H+':'+path))==want,'product-blob')
    host=git('show',P+':.github/scripts/native-smoke/host.mjs')
    ck(sha(host)=='eec8f18546a7a86e6978d5df8165fc9a7ba85c11a715b71de1b59539d819e943' and txt('rev-parse',P+':.github/scripts/native-smoke/host.mjs')=='87140c0c3b91d21b271fa8e685fb763e78fe3a6a','prior-host')
    scenario=git('show',P+':.github/scripts/native-smoke/saved-restore-collision.mjs')
    ck(sha(scenario)=='27ce6da6ca4c172646efac172f1035927d59ced63e9cc4f38a0e7bff8af95950' and b"await host.cancelLeaseDialog()" in scenario and b"if(v!=='Cancel')" in scenario and b"x('key','--window',dialog,'Escape')" in host,'prior-route')
    marker=b"const script=`$ErrorActionPreference='Stop';Add-Type -AssemblyName UIAutomationClient;Add-Type -AssemblyName UIAutomationTypes"
    start=host.index(marker)+len(b'const script=`');end=host.index(b"'cancelled'`",start)+len(b"'cancelled'")
    old=host[start:end]
    ck(len(old)==1678 and sha(old)=='80f36bf4a980a491a6f124bfa8ca9e3f791e747aa1d0e415b4bb20f40677bac4' and old==(D/'old-uia-template.txt').read_bytes(),'old-command')
    lock=tomllib.loads(git('show',H+':src-tauri/Cargo.lock').decode())
    mini=tomllib.loads((D/'probe/Cargo.lock').read_text())
    check_lock(lock,mini)
    pkg=json.loads(git('show',H+':package-lock.json'))
    ck(pkg['packages']['node_modules/@tauri-apps/plugin-dialog']['version']=='2.9.0','dialog-js-lock')
    return lock
def resolve_dep(dep,packages):
    name,*rest=dep.split(' ')
    matches=[(p['name'],p['version']) for p in packages if p['name']==name and (not rest or p['version']==rest[0])]
    ck(len(matches)==1,'lock-edge');return matches[0]
def check_lock(product,mini):
    ck(mini.get('version')==product.get('version')==4 and len(mini['package'])==75,'lock-count')
    allp=product['package'];allm=mini['package'];lookup={(x['name'],x['version']):x for x in allp}
    root=[x for x in allm if x['name']=='omp613-dialog-probe']
    ck(len(root)==1 and root[0]['version']=='0.0.0' and set(root[0]['dependencies'])=={'gtk-sys','raw-window-handle','rfd','windows-sys 0.61.2'},'standalone-root')
    for p in allm:
        if p['name']=='omp613-dialog-probe':continue
        old=lookup.get((p['name'],p['version']))
        ck(old and p.get('source')==old.get('source')=='registry+https://github.com/rust-lang/crates.io-index' and p.get('checksum')==old.get('checksum') and re.fullmatch(r'[a-f0-9]{64}',p['checksum']),'lock-identity')
        ck({resolve_dep(x,allm) for x in p.get('dependencies',[])} <= {resolve_dep(x,allp) for x in old.get('dependencies',[])},'lock-subgraph')
        ck(not p['name'].startswith(('tauri','wry','omp-')),'lock-no-desktop')
    ck(lookup[('rfd','0.18.0')]['checksum']==ARCHIVES['rfd']['sha'] and lookup[('tauri-plugin-dialog','2.9.0')]['checksum']==ARCHIVES['tauri-plugin-dialog']['sha'] and lookup[('tauri-build','2.8.1')]['checksum']==ARCHIVES['tauri-build']['sha'],'crate-archive-lock')
ARCHIVES={
 'rfd':{'version':'0.18.0','sha':'c4b9d4857b10297ffb0f64cae711e983a7aeaee561848d56d429d3858bd8ed93','members':{
  'src/backend/gtk3/message_dialog.rs':'d30f09c25981bd947d674c02d36dad37954b6b52f40ad33c29a91b0ec86d4066',
  'src/backend/gtk3/gtk_future.rs':'f4759fa41671954424024777ab2aca77c6b05a563deab4c83ef7dac2c19d6974',
  'src/backend/gtk3/utils.rs':'1fc9fc0d3e91a08ab06a2fdc0924a1d4092d272ed80851c6a4d90901d2bbd4fb',
  'src/backend/win_cid/message_dialog.rs':'f6c2039f754f819ebd014e1239cbffa4776cffe86532e5e87e1d38c8ef202c8f'}},
 'tauri-plugin-dialog':{'version':'2.9.0','sha':'96f4dcf1a6c6009f4a58928e8a523b95465e982d12c58db054a1ea7c6c8e1a0f','members':{
  'src/desktop.rs':'a6cbe8dd5ff87b4f8952ee52e20507309eb12d60e310e170765f96b815804f69',
  'src/commands.rs':'a82e0f4b66f84cc773b1470cac19357f0f2566e9c4727b0c140ff4546097c9cc',
  'src/models.rs':'3b1923ad7f0b840999c2fd176335e45ca771920a8bd88d29b8bff64c0aab4028'}},
 'tauri-build':{'version':'2.8.1','sha':'a797d51e2e7e59c3679aa4b32019ce5c6c21769eaf05846364d41024c76ab9c1','members':{
  'src/windows-app-manifest.xml':'4636f3ba46080315ac3277d473d433b79c00863c9cdca1c93c0c83554c6a3d43'}}
}
def verify_archive(name,data):
    pin=ARCHIVES[name];prefix=name+'-'+pin['version']+'/'
    ck(len(data)<1000000 and sha(data)==pin['sha'],'crate-archive')
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as t:
        for path,want in pin['members'].items():ck(sha(t.extractfile(prefix+path).read())==want,'crate-member')
        if name=='tauri-build':ck(t.extractfile(prefix+'src/windows-app-manifest.xml').read()==(D/'probe/app.manifest').read_bytes(),'exact-manifest')
        if name=='tauri-plugin-dialog':
            v=tomllib.loads(t.extractfile(prefix+'Cargo.toml').read().decode())
            ck(v['features']['default']==['gtk3'] and v['features']['gtk3']==['rfd/gtk3'],'actual-dialog-feature')
            target=[x['dependencies']['rfd'] for x in v['target'].values() if 'rfd' in x.get('dependencies',{})]
            ck(len(target)==1 and target[0]['features']==['common-controls-v6'] and target[0]['default-features'] is False,'actual-rfd-feature')
def check_metadata(meta,platform):
    pkgs={p['id']:p for p in meta['packages']};nodes=meta['resolve']['nodes']
    ck(len(pkgs)==len(nodes)==(32 if platform=='Linux' else 6),'target-package-count')
    ck(all(not p['name'].startswith(('tauri','wry','omp-desktop')) for p in pkgs.values()),'no-desktop-target')
    rfd=[n for n in nodes if pkgs[n['id']]['name']=='rfd']
    ck(len(rfd)==1 and pkgs[rfd[0]['id']]['version']=='0.18.0' and set(rfd[0]['features'])=={'common-controls-v6','gtk3','gtk-sys','glib-sys','gobject-sys'},'target-rfd-features')
def main():
    e=os.environ;exact_env(e,json.loads(Path(e['GITHUB_EVENT_PATH']).read_bytes()));check_source()
    root=Path(e['RUNNER_TEMP']).resolve()/'omp613-dialog-diag'
    if sys.argv[1:]==['--metadata']:
        ck(root.resolve()==root and root.is_dir(),'owned-root')
        check_metadata(json.loads((root/'metadata.json').read_bytes()),e['RUNNER_OS'])
        ck((root/'Cargo.lock').read_bytes()==(D/'probe/Cargo.lock').read_bytes(),'lock-unchanged')
        print('Exact standalone target graph and lock admitted');return
    ck(not sys.argv[1:],'args')
    for name,p in ARCHIVES.items():
        url=f'https://static.crates.io/crates/{name}/{name}-{p["version"]}.crate'
        with urllib.request.urlopen(url,timeout=20) as r:data=r.read(1000001)
        verify_archive(name,data)
    root.mkdir(mode=0o700);ck(root.resolve()==root,'owned-root')
    for p in ['Cargo.toml','Cargo.lock','app.manifest','build.rs','src/main.rs']:
        dst=root/p;dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(D/'probe'/p,dst)
    (root/'home').mkdir(mode=0o700);(root/'runtime').mkdir(mode=0o700)
    with Path(e['GITHUB_ENV']).open('a',encoding='utf-8') as f:f.write('DIAG_ROOT='+str(root)+'\n')
    print('Exact immutable product/prior proof, native API archives, manifest and minimal lock admitted')
if __name__=='__main__':
    try:main()
    except Exception as e:
        print(str(e) if re.fullmatch(r'dialog613-[a-z-]+',str(e)) else 'dialog613-source-operation');sys.exit(1)
