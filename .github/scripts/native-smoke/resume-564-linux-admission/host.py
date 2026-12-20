"""One-shot private launcher, inert unless reviewed GitHub event and digest pins match."""
import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import tempfile

P = pathlib.Path
ANCHOR = 'f2da400bb7b0353009ac4d70776d575d163f18fe'
REPO = 'Omnividente/omp-desktop'
BRANCH = 'refs/heads/dot/proof-564-linux-admission'
WORKFLOW = '.github/workflows/native-564-linux-admission.yml'
DIR = '.github/scripts/native-smoke/resume-564-linux-admission'
SHA = r'[a-f0-9]{64}'
OID = r'[a-f0-9]{40}'
BASE = r'docker\.io/library/ubuntu@sha256:'+SHA
APPROVED_BASE = 'docker.io/library/ubuntu@sha256:2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a'
APPROVED_CONFIG = 'sha256:6226d003cc97b3276d3822186efd8a17356b0c186e7210dd1fd8fc71d2ec1969'
NETNS = r'net:\[\d+\]'
UID = '10001:10001'
ENTRY = ['/bin/bash','/opt/admission/inner.sh']
PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
TMPFS = {'/tmp':'rw,nosuid,nodev,noexec,size=128m,mode=1777',
         '/tmp/.X11-unix':'rw,nosuid,nodev,noexec,size=1m,mode=1777',
         '/run':'rw,nosuid,nodev,noexec,size=16m,mode=0755'}
ENV = {'PATH':PATH,'LANG':'C.UTF-8','LC_ALL':'C.UTF-8'}
# Independently reviewed 53bac300 sidecar blob; launcher pins live sources as
# literal workflow SHA-256 and exact diff. This is not a self-referential pin.
PROBE_SHA = 'c33ff419b6cad82eae17f0ded7671c414b5835176b02b4d956a19eeead5ee014'
FILES = ('Dockerfile','README.md','inner.sh','host.py','test_host.py','probe.py','test_probe.py')
READBACK = ('namespaceAndPrivileges','loopbackOnly','noNonlocalLookup','readonlyRoot','ubuntu2404x64','toolPaths','webkitVersionsMatch')
POSITIVE = ('browserMarker','gtkForeignRefused','gtkWrongTextRefused','gtkOwnedOk')
NEVER = ('desktopExecuted','ompDownloaded','ompExecuted','native564','nestedWebKitSandboxAttested')
REASONS = {'local-admission','display-admission','private-display-paths','display-owners',
           'display-listeners','post-admission','local-probe-error','process-start','process-image',
           'driver-listener','driver-ready','driver-http','driver-session','driver-tasks',
           'driver-browser','driver-duplicate-browser','browser-webkit-maps','browser-marker',
           'browser-not-torn-down','browser-cleanup','gtk-owner','gtk-x11-id','gtk-x11-owner',
           'gtk-x11-window-cap','gtk-atspi-size','gtk-actions-size','gtk-decoy-not-observed',
           'gtk-wrong-not-observed','gtk-negative-parent-not-observed','gtk-negative-controls',
           'gtk-target-not-observed','gtk-target-changed','gtk-action-failed','gtk-response-not-ok',
           'gtk-other-dialog-changed','gtk-target-not-torn-down','gtk-cleanup'}


class Refused(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def match(pattern, s):
    return isinstance(s,str) and re.fullmatch(pattern,s) is not None


def pin_ok(base, config):
    return match(BASE,base) and match(r'sha256:'+SHA,config) and config != base.partition('@')[2]


def event_ok(event, *, repo, ref, sha, attempt, workflow, hosted, name):
    return (repo == REPO and ref == BRANCH and match(OID,sha) and sha != ANCHOR and attempt == '1'
            and workflow == f'{REPO}/{WORKFLOW}@{BRANCH}' and hosted == 'github-hosted' and name == 'push'
            and event.get('repository',{}).get('full_name') == REPO and event.get('ref') == ref
            and event.get('before') == ANCHOR and event.get('after') == sha
            and all(event.get(k) is False for k in ('created','deleted','forced'))
            and len(event.get('commits',[])) == 1 and event['commits'][0].get('id') == sha)


def base_ok(row, ref, config):
    digest = ref.partition('@')[2]
    allowed = {n+'@'+digest for n in ('ubuntu','docker.io/ubuntu','library/ubuntu','docker.io/library/ubuntu')}
    return (row.get('Os') == 'linux' and row.get('Architecture') == 'amd64' and row.get('Id') == config
            and bool(allowed & set(row.get('RepoDigests') or ())))


def same_tmpfs(actual):
    return (isinstance(actual,dict) and set(actual) == set(TMPFS) and
            all(isinstance(actual[k],str) and sorted(actual[k].split(',')) == sorted(v.split(','))
                for k,v in TMPFS.items()))


def container_ok(row, cid, image, outer):
    host, conf, net = (row.get(key,{}) for key in ('HostConfig','Config','NetworkSettings'))
    forbid = ('Binds','Mounts','VolumesFrom','PortBindings','PublishAllPorts','Privileged',
              'CapAdd','GroupAdd','Devices','DeviceRequests','DeviceCgroupRules','ExtraHosts','Links',
              'PidMode','UTSMode','Dns','DnsOptions','DnsSearch','Sysctls')
    attachments = net.get('Networks') or {}
    return (row.get('Id') == cid and row.get('Image') == image and conf.get('Image') == image
            and conf.get('User') == UID and conf.get('Entrypoint') == ENTRY and conf.get('Cmd') == [outer]
            and conf.get('Env') == ['PATH='+PATH] and not conf.get('Volumes') and not conf.get('ExposedPorts')
            and conf.get('OpenStdin') is False and conf.get('Tty') is False
            and host.get('NetworkMode') == 'none' and host.get('IpcMode') == 'private'
            and host.get('CgroupnsMode') == 'private' and host.get('ReadonlyRootfs') is True
            and host.get('CapDrop') == ['ALL'] and host.get('SecurityOpt') == ['no-new-privileges=true']
            and not any(host.get(k) for k in forbid) and same_tmpfs(host.get('Tmpfs'))
            and host.get('PidsLimit') == 128 and host.get('Memory') == 1073741824
            and host.get('MemorySwap') == 1073741824 and host.get('ShmSize') == 67108864
            and not host.get('AutoRemove') and not host.get('Init') and host.get('RestartPolicy',{}).get('Name') in ('no','')
            and not net.get('Ports') and set(attachments) <= {'none'}
            and all(not n.get(k) for n in attachments.values() for k in ('IPAddress','GlobalIPv6Address','Gateway','IPv6Gateway'))
            and all(m.get('Type') == 'tmpfs' and m.get('Destination') in TMPFS and not m.get('Source')
                    for m in (row.get('Mounts') or [])))


def filter_receipt(document):
    required = {'schema','kind','status','local','versions','outerIsolation','sandboxPolicy',*POSITIVE,*NEVER}
    need(set(document) in (required,required | {'reason'}) and document['schema'] == 1 and
         document['kind'] == 'admission-only' and document['status'] in {'blocked','observed'} and
         document['outerIsolation'] == 'requires-independent-review' and
         document['sandboxPolicy'] == 'stock-default-no-overrides' and all(document[k] is False for k in NEVER) and
         isinstance(document['local'],dict) and set(document['local']) <= set(READBACK) and
         all(type(x) is bool for x in document['local'].values()) and all(type(document[k]) is bool for k in POSITIVE) and
         (document['versions'] == [] or (len(document['versions']) == 2 and document['versions'][0] == document['versions'][1]
          and match(r'[0-9][a-zA-Z0-9.+:~\-]{1,63}',document['versions'][0]))) and
         ('reason' not in document or document['reason'] in REASONS), 'bounded-receipt')
    if document['status'] == 'observed':
        need('reason' not in document and set(document['local']) == set(READBACK) and
             all(document['local'].values()) and all(document[k] for k in POSITIVE) and len(document['versions']) == 2,
             'observed-receipt')
    return document


def command(args, env, seconds=10, output=True):
    try:
        # Never pass Docker/apt/filesystem output into the Actions log.
        result = subprocess.run(args,env=env,stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE if output else subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL,timeout=seconds,check=True)
    except (OSError,subprocess.SubprocessError) as error:
        raise Refused('runner-command') from error
    text = result.stdout.decode('utf-8') if output else ''
    need(len(text) <= 65536,'command-output-limit')
    return text.strip()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_event(base, config, checkout):
    env = os.environ
    need(pin_ok(base,config),'ubuntu-image-unarmed')
    need((base,config) == (APPROVED_BASE,APPROVED_CONFIG),'ubuntu-image-not-reviewed')
    need(env.get('RUNNER_OS') == 'Linux' and env.get('RUNNER_ARCH') == 'X64','runner-type')
    get = lambda side: env.get(side,'')
    path = P(get('GITHUB_EVENT_PATH'))
    need(path.is_file() and path.stat().st_size <= 1024*1024,'push-event-size')
    commit = get('GITHUB_SHA')
    need(event_ok(json.loads(path.read_text()),repo=get('GITHUB_REPOSITORY'),ref=get('GITHUB_REF'),
                  sha=commit,attempt=get('GITHUB_RUN_ATTEMPT'),workflow=get('GITHUB_WORKFLOW_REF'),
                  hosted=get('ADMISSION_HOSTED'),name=get('GITHUB_EVENT_NAME')), 'push-event')
    def git(*args):
        return command(['/usr/bin/git','-C',str(checkout),*args],ENV)
    need(git('rev-list','--parents','-n1','HEAD') == f'{commit} {ANCHOR}' and
         set(git('diff-tree','--no-commit-id','--name-only','-r',commit).splitlines()) == {WORKFLOW,*(DIR+'/'+p for p in FILES)}
         and git('status','--porcelain','--untracked-files=no') == '', 'reviewed-ancestry-scope')
    need(sha(checkout/DIR/'probe.py') == PROBE_SHA,'sidecar-pin')


def run(args, evidence):
    checkout = P(args.checkout).resolve()
    read_event(args.base,args.config,checkout)
    evidence['admittedOneShot'] = True
    outer = os.readlink('/proc/self/ns/net')
    need(match(NETNS,outer),'outer-netns')
    with tempfile.TemporaryDirectory(prefix='p564-host-') as tmp:
        tmp=P(tmp)
        stage=tmp/'stage'
        stage.mkdir(mode=0o700)
        for f in ('Dockerfile','inner.sh','probe.py'):
            shutil.copyfile(checkout/DIR/f,stage/f)
        need(sha(stage/'probe.py') == PROBE_SHA,'sidecar-stage-pin')
        dockenv = {**ENV,'HOME':str(tmp),'DOCKER_CONFIG':str(tmp/'docker')}
        def docker(*cmd,seconds=12,output=True):
            return command(['/usr/bin/docker','--host','unix:///var/run/docker.sock',*cmd],dockenv,seconds,output)
        def inspect(kind,obj):
            rows=json.loads(docker(kind,'inspect',obj))
            need(isinstance(rows,list) and len(rows)==1,'inspect-one-object')
            return rows[0]
        docklabel = 'omp564-admission-' + tmp.name
        cid = image = None
        try:
            docker('pull','--platform=linux/amd64',args.base,seconds=120,output=False)
            need(base_ok(inspect('image',args.base),args.base,args.config),'base-image-readback')
            evidence['officialBasePinned'] = True
            docker('build','--no-cache','--platform=linux/amd64','--label','proof.564='+docklabel,
                   '--build-arg','NOBLE_REF='+args.base,'--iidfile',str(tmp/'iid'),str(stage),
                   seconds=360,output=False)
            image = (tmp/'iid').read_text().strip()
            need(match(r'sha256:'+SHA,image) and image != args.config and
                 inspect('image',image).get('Config',{}).get('Labels',{}).get('proof.564') == docklabel,'local-image-id')
            cid = docker('create','--pull=never','--network=none','--ipc=private','--cgroupns=private',
                         '--cap-drop=ALL','--security-opt=no-new-privileges=true','--read-only','--user='+UID,
                         '--pids-limit=128','--memory=1g','--memory-swap=1g','--shm-size=64m',
                         '--log-driver=local','--log-opt=max-size=1m','--log-opt=max-file=1',
                         '--name',docklabel,*(a for k,v in TMPFS.items() for a in ('--tmpfs',k+':'+v)),image,outer)
            need(match(SHA,cid),'container-id')
            need(container_ok(inspect('container',cid),cid,image,outer),'runtime-inspect-before')
            evidence['containerPolicyBefore'] = True
            docker('start',cid,output=False)
            state = docker('wait',cid,seconds=120)
            after = inspect('container',cid)
            need(container_ok(after,cid,image,outer) and after.get('State',{}).get('Running') is False
                 and state == str(after.get('State',{}).get('ExitCode')),'runtime-inspect-after')
            evidence['containerPolicyAfter'] = True
            logs = docker('logs','--tail','3',cid)
            need(0 < len(logs) <= 4096 and len(logs.splitlines()) == 1,'inert-receipt-missing')
            inner = filter_receipt(json.loads(logs))
            evidence['probe'] = inner
            evidence['privatePid1Gate'] = True
            need(state == '0' and inner['status'] == 'observed','inert-probe-blocked')
        finally:
            # Remove only this run's unique container and its own labeled image.
            if cid is None:
                exact = docker('container','ls','-a','--no-trunc','--filter','name=^/'+docklabel+'$','--format','{{.ID}}')
                if exact:
                    need(match(SHA,exact),'cleanup-container-id')
                    cid=exact
            if match(SHA,cid):
                docker('container','rm','-f',cid,output=False)
            evidence['containerGone'] = docker('container','ls','-a','--filter','name=^/'+docklabel+'$','--format','{{.ID}}') == ''
            if match(r'sha256:'+SHA,image) and image != args.config:
                row=inspect('image',image)
                need(row.get('Config',{}).get('Labels',{}).get('proof.564') == docklabel,'cleanup-image-owner')
                docker('image','rm',image,output=False)
            need(evidence['containerGone'],'cleanup-container-gone')
    evidence['status'] = 'observed'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--checkout',required=True)
    parser.add_argument('--base',default='')
    parser.add_argument('--config',default='')
    parser.add_argument('--receipt',required=True)
    args=parser.parse_args()
    evidence={'schema':1,'kind':'hosted-admission-only','status':'blocked',
              'admittedOneShot':False,'officialBasePinned':False,'containerPolicyBefore':False,
              'containerPolicyAfter':False,'containerGone':False,'privatePid1Gate':False,'notOfflineGuest':True,
              'scope':'outer-container-synthetic-admission-only',**{k:False for k in NEVER}}
    def stop(*_):
        raise Refused('runner-interrupted')
    signal.signal(signal.SIGTERM,stop)
    try:
        run(args,evidence)
    except Refused as e:
        evidence['reason']=str(e)
    except Exception:
        evidence['reason']='local-launcher-error'
    sink=P(args.receipt)
    with sink.open('x') as out:
        json.dump(evidence,out,separators=(',',':'))
        out.write('\n')
    print(json.dumps({k:v for k,v in evidence.items() if k != 'probe'},separators=(',',':')))
    return 0 if evidence['status']=='observed' else 78


if __name__ == '__main__':
    raise SystemExit(main())
