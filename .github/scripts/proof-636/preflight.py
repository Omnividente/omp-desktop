"""Install no application. Unpack exact official package archives in one disposable runner; no lifecycle scripts."""
import base64, concurrent.futures, hashlib, io, json, os, platform, secrets, shutil
import subprocess as sp, sys, tarfile, tempfile, urllib.request
from pathlib import Path, PurePosixPath
D=Path(__file__).resolve().parent
def pinned(pkg, spec, stock):
    name, v, url, sri=spec
    assert url.startswith('https://registry.npmjs.org/'+name+'/-/') and len(sri)==95
    dst=stock/'node_modules'/name
    dst.mkdir(parents=True,exist_ok=False)
    tmp=stock/(pkg+'.tgz')
    # Never trust bytes or archive member names from an unverified download.
    with urllib.request.urlopen(url,timeout=60) as r,tmp.open('xb') as f:
        assert r.geturl()==url
        h=hashlib.sha512(); size=0
        while b:=r.read(1048576):
            size+=len(b)
            if size>128*1024*1024: raise ValueError('oversize tarball')
            h.update(b);f.write(b)
    if 'sha512-'+base64.b64encode(h.digest()).decode()!=sri: raise ValueError('stock package integrity')
    with tarfile.open(tmp,'r:gz') as t:
        for m in t:
            p=PurePosixPath(m.name)
            if not p.parts or p.parts[0]!='package' or '..' in p.parts or '\\' in m.name or ':' in m.name:raise ValueError('archive path')
            if m.isdir():continue
            if len(p.parts)<2 or not m.isfile() or not(0<=m.size<=256*1024*1024):raise ValueError('archive type')
            q=dst.joinpath(*p.parts[1:]);q.parent.mkdir(parents=True,exist_ok=True)
            with t.extractfile(m) as a,q.open('xb') as f:shutil.copyfileobj(a,f)
            q.chmod(0o755 if m.mode&0o111 else 0o644)
    meta=json.loads((dst/'package.json').read_text(encoding='utf-8'))
    assert meta['name']==name and meta['version']==v
    tmp.unlink()
    return {'name':name,'version':v,'integrity':sri}
def main(root):
    root=root.resolve();root.mkdir(parents=True,exist_ok=False)
    stock=root/'stock';stock.mkdir();home=root/'home';home.mkdir()
    temp=root/'tmp';temp.mkdir()
    system=platform.system();assert system in ('Linux','Windows') and platform.machine().lower() in ('x86_64','amd64')
    win=system=='Windows'
    bunpkg='bun-windows-x64' if win else 'bun-linux-x64'
    names=['pi-natives','pi-utils','pi-natives-'+('win32' if win else 'linux')+'-x64',bunpkg]
    pins=json.loads((D/'stock-pins.json').read_text(encoding='utf-8'))
    with concurrent.futures.ThreadPoolExecutor(4) as ex:packages=list(ex.map(lambda n:pinned(n,pins[n],stock),names))
    bun=stock/'node_modules'/'@oven'/bunpkg/'bin'/('bun.exe' if win else 'bun')
    env={k:v for k,v in os.environ.items() if k.upper() in {'PATH','SYSTEMROOT','WINDIR','SYSTEMDRIVE','COMSPEC','PATHEXT','LANG','LC_ALL'}}
    env.update(HOME=str(home),USERPROFILE=str(home),W636_STOCK=str(stock),W636_DRIVER=str(D/'driver.mjs'),TMP=str(temp),TEMP=str(temp),TMPDIR=str(temp))
    for k in ('APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME','PI_NATIVES_DIR'):
        d=home/k.lower();d.mkdir();env[k]=str(d)
    assert sp.check_output([str(bun),'--version'],cwd=home,env=env,text=True,timeout=15).strip()=='1.4.4'
    with tempfile.TemporaryDirectory(prefix='omp-lock636-',dir=temp) as td:
        root2=Path(td).resolve();nonce=secrets.token_hex(16);(root2/'w636.marker').write_text(nonce)
        env.update(W636_ROOT=str(root2),W636_NONCE=nonce,PI_CODING_AGENT_DIR=str(root2/'agent'))
        results=[]
        for args in ([str(D/'driver.mjs'),'preflight'],[str(D/'stock-controls.mjs')]):
            raw=sp.check_output([str(bun),'--no-install',*args],cwd=root2,env=env,text=True,timeout=120)
            results.append(json.loads(raw))
    rec={'stock':packages,'checks':results,'head':'6a8c56fc154cb1e0842f8ae4db8a7140aebaa0f7','tree':'f24ae9f75b9003306cc554a1cadcfe20e3a36f3e','preflight':'PASS'}
    (root/'stock-preflight.json').write_text(json.dumps(rec,indent=2)+'\n',encoding='utf-8')
    return bun
if __name__=='__main__':main(Path(sys.argv[1]))
