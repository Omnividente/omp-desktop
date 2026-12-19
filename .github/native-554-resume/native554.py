import argparse,hashlib,json,os,re,shutil,sys,time,uuid
from pathlib import Path
import probe as host
from native_common import RejectingProxy,actual_file_hash,clean_env,directory_identity,emit,no_cli,require,seed,wait_for
from scenario import exercise,journal_with_lease_only,layout
HEAD='1d5d6f94e6bfd7080a597e6a23d92cd015c6d59b';TREE='bcdeb6f1c869f59a20c419c4a09756d7352abd20';BASE='a7ae5e1735ea3fa4fe1b70c7afad2b2ac3895e70'
class UpdateDenyProxy(RejectingProxy):
    """Classify only the first line. No destination is resolved or contacted."""
    def __init__(self):
        self.rejected_update=0
        self.unexpected=0
        super().__init__()
    def serve(self):
        while not self.stop.is_set():
            try:
                connection,_=self.socket.accept()
            except TimeoutError:
                continue
            except OSError:
                break
            self.connections+=1
            with connection:
                first=bytearray()
                deadline=time.monotonic()+0.20
                try:
                    while len(first)<128 and not first.endswith(b'\n'):
                        remaining=deadline-time.monotonic()
                        if remaining<=0: break
                        connection.settimeout(remaining)
                        item=connection.recv(1)
                        if not item: break
                        first.extend(item)
                except OSError:
                    pass
                if first in (b'CONNECT api.github.com:443 HTTP/1.1\r\n', b'CONNECT api.github.com:443 HTTP/1.0\r\n'):
                    self.rejected_update+=1
                else:
                    self.unexpected+=1

def main():
    p=argparse.ArgumentParser();p.add_argument('--application',type=Path,required=True);p.add_argument('--application-sha',required=True);p.add_argument('--archive-sha',required=True);p.add_argument('--small-host-sha');a=p.parse_args(); temp,win=host.hosted()
    suffix='.exe' if win else ''; app=a.application.resolve(strict=True); scratch=app.parents[4]; exe=scratch/('receiver554'+suffix); receipt=scratch/'built554.json'
    require(scratch.parent==temp and re.fullmatch(r'omp554-source\.[a-zA-Z0-9]+',scratch.name) and app==scratch/'app'/'src-tauri'/'target'/'debug'/('omp-desktop'+suffix) and app==a.application and not exe.is_symlink(),'artifact-location')
    built=json.loads(receipt.read_text());require(built=={'base':BASE,'head':HEAD,'tree':TREE,'app':a.application_sha,'archive':a.archive_sha,'receiver':actual_file_hash(exe)} and actual_file_hash(app)==built['app'] and actual_file_hash(scratch/'source.tar')==built['archive'],'artifact-binding')
    root=temp/(('win541-' if win else 'linux554-')+'product-'+uuid.uuid4().hex);root.mkdir(mode=0o700);hist,original,chunks=layout(root); anchors={d:directory_identity(d) for d in [root,*[d for d in root.rglob('*') if d.is_dir()]]}
    image=root/('receiver554'+suffix);shutil.copyfile(exe,image);image.chmod(0o700);require(actual_file_hash(image)==built['receiver'],'receiver-image-mismatch');native=None
    with UpdateDenyProxy() as proxy:
        env=clean_env(root,proxy);no_cli(root,app,env);env.update(OMP_EXECUTABLE=str(image),OMP554_ROOT=str(root),OMP554_TEMP=str(temp));
        if win:
            from windows_native import Native
            native=Native();driver=(temp/'omp541-reviewed-driver'/'msedgedriver.exe').resolve(strict=True);require(driver.is_relative_to(temp),'foreign-driver'); settings=host.windows_profile(temp,root,env,driver,native,a.small_host_sha); session=host.windows_session(root,env,driver,native,app)
        else:
            settings=seed(root,False);session=host.linux_session(app,root,env)
        with session as (ui,recheck): pid=exercise(ui,recheck,native,image,root,hist,original,chunks,win)
        require(list((root/'receiver').glob('attempt-*'))==[root/'receiver'/f'attempt-{pid}'] and journal_with_lease_only(hist) and hist.read_bytes()==original+b''.join(chunks),'late-journal-or-launch');require(all(directory_identity(d)==v for d,v in {**anchors,**settings[1]}.items()),'profile-changed');require(actual_file_hash(image)==built['receiver'] and actual_file_hash(app)==built['app'],'image-changed')
    require(proxy.unexpected==0 and proxy.connections==proxy.rejected_update<=4,'unexpected-proxy-contact')
    emit('PR554_NATIVE_SYNTHETIC_PASS',head=HEAD,tree=TREE,appSha256=built['app'],sourceArchiveSha256=built['archive'],receiverSha256=built['receiver'],renderer='WebView2' if win else 'WebKitGTK',transport='ConPTY' if win else 'PTY',ptyLaunches=1,initialBytes=0,modelCommands=1,shiftTabs=1,appendedRows=5,archivePrefixSha256=hashlib.sha256(original).hexdigest(),officialCli=False,postAckOnly=True,osWideEgressProven=not win,rejectedOfficialUpdateAttempts=proxy.rejected_update)
if __name__=='__main__':
    try: main()
    except Exception as e:
        msg=str(e); emit('PR554_NATIVE_NOT_ESTABLISHED',reason=msg if type(e) is ValueError and re.fullmatch('[a-z0-9-]{3,110}',msg) else type(e).__name__);sys.exit(2)
