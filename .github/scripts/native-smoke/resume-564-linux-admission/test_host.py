import copy
import unittest
from unittest.mock import patch
import host
from pathlib import Path

SHA = 'a'*40
CID = 'a'*64
IMAGE = 'sha256:'+'1'*64
CONFIG = 'sha256:'+'2'*64
BASE = 'docker.io/library/ubuntu@sha256:'+'3'*64
OUTER = 'net:[7]'


def event():
    return dict(repository={'full_name':host.REPO},ref=host.BRANCH,before=host.ANCHOR,after=SHA,
                created=False,deleted=False,forced=False,commits=[{'id':SHA}])


def context():
    return dict(repo=host.REPO,ref=host.BRANCH,sha=SHA,attempt='1',
                workflow=f'{host.REPO}/{host.WORKFLOW}@{host.BRANCH}',hosted='github-hosted',name='push')


def inspected():
    return {'Id':CID,'Image':IMAGE,'Config':{'Image':IMAGE,'User':host.UID,'Entrypoint':host.ENTRY,
            'Cmd':[OUTER],'Env':['PATH='+host.PATH],'OpenStdin':False,'Tty':False},
            'HostConfig':{'NetworkMode':'none','IpcMode':'private','CgroupnsMode':'private','ReadonlyRootfs':True,
            'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges=true'],'Tmpfs':host.TMPFS.copy(),'PidsLimit':128,
            'Memory':1073741824,'MemorySwap':1073741824,'ShmSize':67108864,'RestartPolicy':{'Name':'no'}},
            'NetworkSettings':{'Networks':{'none':{}},'Ports':None},'Mounts':[]}


def receipt():
    return {'schema':1,'kind':'admission-only','status':'observed','local':{k:True for k in host.READBACK},
            'versions':['2.52.6-0ubuntu0.24.04.1']*2,'outerIsolation':'requires-independent-review',
            'sandboxPolicy':'stock-default-no-overrides',**{k:True for k in host.POSITIVE},
            **{k:False for k in host.NEVER}}


class LauncherTest(unittest.TestCase):
    def test_runner_context_is_scoped_to_consumer_steps_only(self):
        path = Path(__file__).resolve().parents[3]/'workflows'/'native-564-linux-admission.yml'
        preamble, steps = path.read_text().split('    steps:',1)
        assignment = 'ADMISSION_HOSTED: ${{ runner.environment }}'
        self.assertNotIn(assignment,preamble)
        for name in ('Require stock hosted Ubuntu runner before checkout',
                     'Observe stock MiniBrowser and owned synthetic GTK only'):
            step = steps.split('- name: '+name,1)[1].split('      - ',1)[0]
            self.assertIn('        env:\n          '+assignment,step)
        self.assertEqual(steps.count(assignment),2)

    def test_private_pid_guard_precedes_any_synthetic_state(self):
        source = Path(__file__).with_name('inner.sh').read_text()
        preamble = source.split('root=$(mktemp',1)[0]
        self.assertIn('[[ "$$" == 1 ]] || exit 78',preamble)

    def test_digest_only_and_separate_config_pin(self):
        self.assertTrue(host.pin_ok(BASE,CONFIG))
        for bad in ['','UNARMED','ubuntu:24.04','ubuntu:24.04@'+CONFIG,'docker.io/library/ubuntu:24.04',
                    'docker.io/other/ubuntu@'+CONFIG,'docker.io/library/ubuntu@sha256:beef']:
            self.assertFalse(host.pin_ok(bad,CONFIG))
        self.assertFalse(host.pin_ok(BASE,BASE.partition('@')[2]))
        self.assertFalse(host.pin_ok(BASE,''))
        self.assertTrue(host.base_ok({'Os':'linux','Architecture':'amd64','Id':CONFIG,
                        'RepoDigests':['ubuntu@'+BASE.partition('@')[2]]},BASE,CONFIG))
        self.assertFalse(host.base_ok({'Os':'linux','Architecture':'arm64','Id':CONFIG,
                         'RepoDigests':['ubuntu@'+BASE.partition('@')[2]]},BASE,CONFIG))

    def test_missing_pin_refuses_before_reading_any_github_payload(self):
        with patch.object(host,'command') as cmd:
            with self.assertRaisesRegex(host.Refused,'image-unarmed'):
                host.read_event('UNARMED','UNARMED',None)
            with self.assertRaisesRegex(host.Refused,'image-not-reviewed'):
                host.read_event(BASE,CONFIG,None)
            cmd.assert_not_called()

    def test_only_exact_once_event(self):
        self.assertTrue(host.event_ok(event(),**context()))
        for key,bad in [('ref','refs/heads/main'),('before','b'*40),('created',True),('forced',True),
                        ('commits',[]),('commits',[{'id':SHA}]*2),('after','b'*40)]:
            self.assertFalse(host.event_ok({**event(),key:bad},**context()))
        for key,bad in [('attempt','2'),('hosted','self-hosted'),('name','workflow_dispatch'),
                        ('workflow','another-workflow'),('repo','someone/omp-desktop')]:
            self.assertFalse(host.event_ok(event(),**{**context(),key:bad}))

    def test_inspect_rejects_weakened_boundary(self):
        self.assertTrue(host.container_ok(inspected(),CID,IMAGE,OUTER))
        for key,bad in [('NetworkMode','bridge'),('IpcMode','host'),('ReadonlyRootfs',False),
                        ('SecurityOpt',['seccomp=unconfined']),('CapDrop',[]),('CapAdd',['SYS_ADMIN']),
                        ('Privileged',True),('Binds',['/steal:/tmp']),('PortBindings',{'123/tcp':[{}]}),
                        ('Tmpfs',{'/tmp':'rw'}),('PidMode','host'),('Init',True),('Devices',['/dev/kvm'])]:
            row=inspected()
            row['HostConfig'][key]=bad
            self.assertFalse(host.container_ok(row,CID,IMAGE,OUTER),key)
        for key,bad in [('User','0:0'),('Env',['PATH='+host.PATH,'GITHUB_TOKEN=injected']),
                        ('Cmd',[OUTER,'--unsafe'])]:
            row=inspected()
            row['Config'][key]=bad
            self.assertFalse(host.container_ok(row,CID,IMAGE,OUTER),key)
        row=inspected()
        row['Mounts']=[{'Type':'bind','Destination':'/run','Source':'/var/run/docker.sock'}]
        self.assertFalse(host.container_ok(row,CID,IMAGE,OUTER))

    def test_receipt_rejects_invented_acceptance_host_data_and_partial_pass(self):
        self.assertEqual(host.filter_receipt(receipt()),receipt())
        for corrupt in [
            {**receipt(),'guestAttested':True},{**receipt(),'native564':True},{**receipt(),'ompExecuted':True},
            {**receipt(),'nestedWebKitSandboxAttested':True},
            {**receipt(),'versions':['/home/ private']*2},{**receipt(),'gtkForeignRefused':False},
            {**receipt(),'local':{'loopbackOnly':True}},{**receipt(),'reason':'raw stderr'},
        ]:
            with self.assertRaises(host.Refused):
                host.filter_receipt(copy.deepcopy(corrupt))


if __name__ == '__main__':
    unittest.main()
