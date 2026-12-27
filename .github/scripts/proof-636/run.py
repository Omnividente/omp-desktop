#!/usr/bin/env python3
"""Isolated test-only build. No changes to product checkout or git refs."""
import argparse, hashlib, json, os, platform, secrets, shutil, subprocess as sp, tempfile, zipfile
from pathlib import Path
H='6a8c56fc154cb1e0842f8ae4db8a7140aebaa0f7'
T='f24ae9f75b9003306cc554a1cadcfe20e3a36f3e'
M='ff2c852e2a51b178d870c7c4145d8dc0b0b194b3'
M256='ef73820ba89f36b82263aef0cb20c915f7f0bf6d2f49cf32bcd73a21ac1ae129'
TEST='extensions::mcp::native_636_cross_process_contract'
LOCAL=Path(__file__).resolve().parent
def run():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--repo', required=True, type=Path, help='local clone containing pinned candidate')
    ap.add_argument('--stock', required=True, type=Path, help='isolated, provisioned prefix containing node_modules/@oh-my-pi/pi-utils@19.8.14 and pi-natives@19.8.14')
    ap.add_argument('--stage', required=True, type=Path, help='new directory OUTSIDE the repository; temp profiles/source/receipt only')
    ap.add_argument('--bun', default='bun')
    a=ap.parse_args(); repo=a.repo.resolve(); stage=a.stage.resolve(); stock=a.stock.resolve()
    if not platform.system() in ('Linux','Windows'): raise RuntimeError('unsupported host')
    if stage.is_relative_to(repo) or stage.is_relative_to(stock):
        raise RuntimeError('stage must be outside source and stock package tree')
    git=lambda *args:sp.check_output(['git','-C',str(repo),*args],text=True).strip()
    if git('rev-parse',H+'^{tree}')!=T or git('rev-parse',H+':src-tauri/src/extensions/mcp.rs')!=M:
        raise RuntimeError('wrong candidate source')
    bun=shutil.which(a.bun)
    if not bun:raise RuntimeError('Bun >=1.4.4 required')
    if not (stock/'node_modules/@oh-my-pi/pi-utils/src/file-lock.ts').is_file():raise RuntimeError('missing stock pi-utils in isolated prefix')
    stage.mkdir(exist_ok=False,parents=True)
    env={k:v for k,v in os.environ.items() if k.upper() in {'PATH','SYSTEMROOT','WINDIR','SYSTEMDRIVE','COMSPEC','PATHEXT','LANG','LC_ALL'}}
    home=stage/'home'; temp=stage/'tmp'; home.mkdir();temp.mkdir()
    with tempfile.TemporaryDirectory(prefix='omp-lock636-',dir=temp) as td:
        root=Path(td).resolve(); nonce=secrets.token_hex(16);(root/'w636.marker').write_text(nonce,encoding='utf-8')
        env.update(HOME=str(home),USERPROFILE=str(home),APPDATA=str(home/'app'),LOCALAPPDATA=str(home/'local'),
                   XDG_DATA_HOME=str(home/'data'),XDG_CONFIG_HOME=str(home/'config'),XDG_CACHE_HOME=str(home/'cache'),
                   TEMP=str(temp),TMP=str(temp),TMPDIR=str(temp),PI_NATIVES_DIR=str(home/'natives'),PI_CODING_AGENT_DIR=str(root/'agent'),
                   W636_ROOT=str(root),W636_NONCE=nonce,W636_HEAD=H,W636_BUN=str(Path(bun).resolve()),
                   W636_DRIVER=str(LOCAL/'driver.mjs'),W636_STOCK=str(stock))
        for k in ('APPDATA','LOCALAPPDATA','XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','PI_NATIVES_DIR'):
            Path(env[k]).mkdir(exist_ok=True)
        cmd=[bun,'--no-install',str(LOCAL/'driver.mjs')]
        sp.run([*cmd,'preflight'],cwd=root,env=env,check=True,timeout=40)
        src=stage/'overlay';src.mkdir(); archive=stage/'candidate.zip'
        sp.run(['git','-C',str(repo),'-c','core.autocrlf=false','archive','--format=zip','--output',str(archive),H],check=True)
        with zipfile.ZipFile(archive) as z:
            for n in z.namelist():
                if not (src/n).resolve().is_relative_to(src):raise RuntimeError('unsafe archive member')
            z.extractall(src)
        archive.unlink()
        dest=src/'src-tauri/src/extensions/mcp.rs'; before=dest.read_bytes()
        if hashlib.sha256(before).hexdigest()!=M256:raise RuntimeError('exported source bytes differ')
        # An append in the throw-away copy only; exactly zero production lines replaced.
        dest.write_bytes(before+b'\n'+(LOCAL/'entry.rs').read_bytes())
        # If Tauri needs frontend assets, use the already built assets of an EXACT checked-out
        # candidate. Assets are not executed or accepted by this Rust backend witness.
        if (repo/'dist').is_dir() and git('rev-parse','HEAD')==H:shutil.copytree(repo/'dist',src/'dist')
        build=['cargo','test','--lib','--offline','--locked','--no-run','--message-format=json']
        with (stage/'build.jsonl').open('w',encoding='utf-8') as f:
            sp.run(build,cwd=src/'src-tauri',stdout=f,check=True)
        bins=[]
        for line in (stage/'build.jsonl').read_text(encoding='utf-8').splitlines():
            try: msg=json.loads(line)
            except ValueError: continue
            if (msg.get('reason')=='compiler-artifact' and msg.get('target',{}).get('name')=='omp_desktop_lib'
                and msg.get('profile',{}).get('test') and msg.get('executable')):bins.append(msg['executable'])
        if len(bins)!=1:raise RuntimeError(f'ambiguous Rust test executable(s): {bins!r}')
        env['W636_EXE']=bins[0]
        listing=sp.check_output([bins[0],'--list','--ignored'],cwd=root,env=env,text=True,timeout=30)
        if f'{TEST}: test' not in listing.splitlines():raise RuntimeError('specific Rust entry missing')
        raw=sp.check_output([*cmd,'run'],cwd=root,env=env,text=True,timeout=360)
        receipt=json.loads(raw); assert receipt['verdict']=='PASS' and receipt['head']==H
        receipt.update(candidateTree=T,testBinarySha256=sha256_file(bins[0]),rustc=sp.check_output(['rustc','--version'],text=True).strip(),
            testOverlaySha256=hashlib.sha256(dest.read_bytes()).hexdigest())
        with (stage/'receipt.json').open('x',encoding='utf-8') as f:json.dump(receipt,f,indent=2);f.write('\n')
        print('PASS:',stage/'receipt.json')
def sha256_file(p):
    h=hashlib.sha256()
    with open(p,'rb') as f:
        for chunk in iter(lambda:f.read(1048576),b''):h.update(chunk)
    return h.hexdigest()
if __name__=='__main__':run()
