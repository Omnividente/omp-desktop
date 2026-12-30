#!/usr/bin/env python3
"""W6 native-only supervisor. Same proven P0 private PID/proc/net + cgroup primitives."""
import errno
import json
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import subprocess
import sys
import time
import uuid

REASONS = set("""EACCES EPERM ENOENT ESRCH ETIMEDOUT EEXIST EINVAL ENOSPC ENOSYS
EOPNOTSUPP EROFS EBUSY ECONNREFUSED EADDRINUSE ENETUNREACH linux-processes-remain
linux-owned-process-remains linux-namespace linux-privileges linux-loopback linux-route
linux-proc-stat linux-cleanup-scope linux-owned-lineage linux-proc-cap assertion other""".split())
BASE = Path(__file__).resolve().parent
CGROOT = Path("/sys/fs/cgroup")
PYTHON = "/usr/bin/python3"
CHECKED_COMMANDS = ("/usr/bin/unshare", "/usr/bin/setpriv", "/usr/sbin/ip", "/bin/bash", PYTHON)
H="5bdd4955eb72f3e570b74d6391683de79da7a327"
T="306a0726bce346f7e18ee17eb68662db7b6bd2b9"
BR="refs/heads/dot/proof-live-controls-1990-guard-w6-linux-once"
WITNESS=BASE.parents[3]
INNER_STAGES=["identity","loopback","native","private-proc-empty"]
OUTER_STAGES={"outer-admission","cgroup-create","cgroup-empty","cgroup-start","cgroup-populated","inner-wait","inner-receipt","cgroup-natural-empty","cgroup-remove","outer-command"}

def require(condition):
    if not condition:
        raise AssertionError()

def reason(error):
    if isinstance(error, TimeoutError) or isinstance(error, subprocess.TimeoutExpired):
        return "ETIMEDOUT"
    if isinstance(error, OSError):
        code = errno.errorcode.get(error.errno, "other")
        return code if code in REASONS else "other"
    return "assertion" if isinstance(error, AssertionError) else "other"

def sigterm(*_):
    raise TimeoutError()

def ns(name, pid="self"):
    return os.readlink("/proc/" + pid + "/ns/" + name)

def emit(receipt):
    print(json.dumps(receipt, separators=(",", ":"), sort_keys=True), flush=True)

def parse_limited(data):
    require(len(data) <= 8192)
    result = json.loads(data)
    require(isinstance(result, dict))
    return result


def cgroup_identity(p, ino):
    value = p.lstat()
    require(stat.S_ISDIR(value.st_mode) and value.st_uid == 0 and value.st_ino == ino)
    require(p.parent == CGROOT and p.name.startswith("omp651-w6-"))

def cgroup_state(p, ino):
    cgroup_identity(p,ino)
    pairs = dict(line.split() for line in (p/"cgroup.events").read_text().splitlines())
    require(pairs.get("populated") in ("0","1"))
    # Read only this newly-created leaf, never user/host process lists.
    procs = (p/"cgroup.procs").read_text().split()
    require(all(v.isdecimal() for v in procs))
    return pairs["populated"], bool(procs)

def wait_empty(p, ino, seconds=2):
    stop = time.monotonic() + seconds
    while time.monotonic() < stop:
        if cgroup_state(p,ino) == ("0",False): return True
        time.sleep(.025)
    return cgroup_state(p,ino) == ("0",False)



def job_identity(run,sha,attempt):
    require(re.fullmatch(r"[1-9][0-9]{0,20}",run) and re.fullmatch(r"[0-9a-f]{40}",sha)
            and attempt=="1")

def private_empty():
    # Only from verified PID1 with a private /proc mount. Reap only already
    # exited owned orphans. Do not send any signal or hide a live descendant.
    deadline=time.monotonic()+5
    while time.monotonic()<deadline:
        while True:
            try:
                child,_=os.waitpid(-1,os.WNOHANG)
                if child==0:break
            except ChildProcessError:break
        if sorted(n for n in os.listdir("/proc") if n.isdecimal())==["1"]:return True
        time.sleep(.05)
    return False

def verify_owned_directory(path,uid,gid):
    p=Path(path);s=p.lstat()
    require(p.is_absolute() and p.resolve()==p and stat.S_ISDIR(s.st_mode)
            and s.st_uid==uid and s.st_gid==gid and s.st_mode&0o777==0o700)

def inner(root,uid,gid,node,run,sha,attempt,outer_net,outer_pid,outer_mnt):
    stage,completed="identity",[]
    flags={"privatePid":False,"privateNet":False,"privateMount":False,"privateProcEmpty":False}
    node_exit=None
    failure=None
    try:
        job_identity(run,sha,attempt)
        require(os.geteuid()==0 and os.getpid()==1)
        require(ns("pid")!=outer_pid and ns("net")!=outer_net and ns("mnt")!=outer_mnt)
        require(ns("pid","1")==ns("pid") and ns("net","1")==ns("net") and ns("mnt","1")==ns("mnt"))
        require(os.readlink("/proc/self")=="1")
        flags.update(privatePid=True,privateNet=True,privateMount=True);completed.append(stage)
        stage="loopback"
        subprocess.run(["/usr/sbin/ip","link","set","lo","up"],check=True,timeout=3,
                       stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        completed.append(stage)
        stage="native"
        account=pwd.getpwuid(uid);user=account.pw_name;ordinary=Path(account.pw_dir)
        require(ordinary.is_absolute() and ordinary.resolve()==ordinary and ordinary.is_dir() and ordinary.stat().st_uid==uid)
        app_env={"PATH":"/usr/bin:/bin","HOME":root+"/host-home","USER":user,"LOGNAME":user,
                 "LANG":"C.UTF-8","TMPDIR":root+"/host-tmp","RUNNER_TEMP":root,
                 "NODE_BIN":node,"OMP_WITNESS_OUTER_NETNS":outer_net,"OMP_WITNESS_OUTER_PIDNS":outer_pid,
                 "OMP_WITNESS_ORDINARY_HOME":str(ordinary),
                 "RUNNER_OS":"Linux","RUNNER_ARCH":"X64","RUNNER_ENVIRONMENT":"github-hosted",
                 "GITHUB_ACTIONS":"true","GITHUB_REPOSITORY":"Omnividente/omp-desktop",
                 "GITHUB_EVENT_NAME":"push","GITHUB_REF":BR,"GITHUB_SHA":sha,
                 "GITHUB_RUN_ID":run,"GITHUB_RUN_ATTEMPT":attempt}
        child=subprocess.run(
            ["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(gid),"--clear-groups",
             "--bounding-set=-all","--inh-caps=-all","--ambient-caps=-all","--no-new-privs",
             "/bin/bash",str(BASE/"linux-run.sh")],
            env=app_env,timeout=720,cwd=WITNESS,stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        node_exit=child.returncode
        require(isinstance(node_exit,int) and -128<=node_exit<=255)
        completed.append(stage)
    except BaseException as e:
        failure={"stage":stage,"reason":reason(e)}
    # On a successfully verified private namespace only, independently check
    # that the native wrapper, WebKit/stock children, X11, WM, DBus all exited.
    if all(flags[k] for k in ("privatePid","privateNet","privateMount")):
        try:
            require(private_empty())
            flags["privateProcEmpty"]=True
            if completed==INNER_STAGES[:3]:completed.append("private-proc-empty")
        except BaseException as e:
            if failure is None:failure={"stage":"private-proc-empty","reason":reason(e)}
    if failure is None and (node_exit!=0 or completed!=INNER_STAGES):
        failure={"stage":"native","reason":"other"}
    passed=failure is None and node_exit==0 and completed==INNER_STAGES and all(flags.values())
    emit({"status":"passed" if passed else "failed","failure":failure,
          "completed":completed,"nodeExit":node_exit,**flags})
    return 0 if passed else 1

def inner_receipt(data):
    r=parse_limited(data)
    flags=("privatePid","privateNet","privateMount","privateProcEmpty")
    require(set(r)=={"status","failure","completed","nodeExit",*flags})
    require(all(type(r[k]) is bool for k in flags))
    require(isinstance(r["completed"],list) and r["completed"]==INNER_STAGES[:len(r["completed"])])
    require(r["nodeExit"] is None or type(r["nodeExit"]) is int and -128<=r["nodeExit"]<=255)
    passed=r["failure"] is None and r["nodeExit"]==0 and r["completed"]==INNER_STAGES and all(r[k] for k in flags)
    require(r["status"]==("passed" if passed else "failed"))
    if not passed:
        f=r["failure"];require(isinstance(f,dict) and set(f)=={"stage","reason"} and f["stage"] in INNER_STAGES and f["reason"] in REASONS)
    return r,passed

def outer(root,uid,gid,node,runner_temp,run,sha,attempt):
    stage,failed,cg,ino,process,inner_result="outer-admission",None,None,None,None,None
    teardown_failure=None
    facts={"initialEmpty":False,"populated":False,"naturalEmpty":False,
           "forced":False,"finalEmpty":False,"removed":False}
    try:
        job_identity(run,sha,attempt)
        require(os.geteuid()==0 and uid>0 and gid>0)
        require(os.environ.get("SUDO_UID")==str(uid) and os.environ.get("SUDO_GID")==str(gid))
        require(pwd.getpwuid(uid).pw_gid==gid)
        rootp=Path(root);rp=Path(runner_temp)
        require(rp.is_absolute() and rp.resolve()==rp and rootp.parent==rp and rootp.name.startswith("w6-owned-"))
        require(rp.is_dir() and rp.stat().st_uid==uid and rp.stat().st_mode&0o022==0)
        verify_owned_directory(root,uid,gid)
        names={"omp-stock-19.9.0","native-evidence","host-home","host-tmp"}
        require({p.name for p in rootp.iterdir()}==names)
        for name in names:verify_owned_directory(rootp/name,uid,gid)
        require(all(not list((rootp/n).iterdir()) for n in ("native-evidence","host-home","host-tmp")))
        stockdir=rootp/"omp-stock-19.9.0";require([p.name for p in stockdir.iterdir()]==["omp"])
        binary=stockdir/"omp";st=binary.lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid==uid and st.st_gid==gid and st.st_nlink==1
                and st.st_mode&0o777==0o700 and st.st_size==393497104)
        nodep=Path(node);require(nodep.is_absolute() and nodep.resolve()==nodep and nodep.is_file())
        require(all(os.path.isfile(p) and os.access(p,os.X_OK) for p in CHECKED_COMMANDS))
        require(CGROOT.resolve()==CGROOT)
        mount_rows=[l.split() for l in Path("/proc/self/mountinfo").read_text().splitlines()]
        require(any(row[4]==str(CGROOT) and row[row.index("-")+1]=="cgroup2" for row in mount_rows))
        outer_net,outer_pid,outer_mnt=ns("net"),ns("pid"),ns("mnt")
        stage="cgroup-create"
        candidate=CGROOT/("omp651-w6-"+uuid.uuid4().hex)
        candidate.mkdir(mode=0o700);cg=candidate;ino=cg.lstat().st_ino
        cgroup_identity(cg,ino);require((cg/"cgroup.kill").is_file())
        stage="cgroup-empty"
        require(cgroup_state(cg,ino)==("0",False));facts["initialEmpty"]=True
        stage="cgroup-start"
        # Only the just-forked owned child writes 0 to this leaf. Never move an
        # existing process. Supervisor stays outside, as independent observer.
        def join_own_group():
            cgroup_identity(cg,ino)
            with (cg/"cgroup.procs").open("w") as f:f.write("0\n")
        process=subprocess.Popen(
            ["/usr/bin/unshare","--pid","--fork","--mount-proc","--net","--kill-child",
             PYTHON,"-I","-S",str(BASE/"linux-supervisor.py"),"inner",root,str(uid),str(gid),node,
             run,sha,attempt,outer_net,outer_pid,outer_mnt],
            cwd=WITNESS,env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"},
            preexec_fn=join_own_group,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        stage="cgroup-populated"
        require(cgroup_state(cg,ino)==("1",True));facts["populated"]=True
        stage="inner-wait"
        out,_=process.communicate(timeout=780)
        stage="inner-receipt"
        inner_result,passed=inner_receipt(out)
        require(process.returncode==(0 if passed else 1))
        stage="cgroup-natural-empty"
        require(wait_empty(cg,ino));facts["naturalEmpty"]=True
        require(passed)
    except BaseException as e:failed={"stage":stage,"reason":reason(e)}
    finally:
        if cg is not None:
            try:
                cgroup_identity(cg,ino)
                if cgroup_state(cg,ino)!=("0",False):
                    facts["forced"]=True
                    # Emergency cleanup only, never a successful native receipt.
                    (cg/"cgroup.kill").write_text("1\n")
                if process is not None:process.communicate(timeout=3)
                facts["finalEmpty"]=wait_empty(cg,ino);require(facts["finalEmpty"])
                cgroup_identity(cg,ino);cg.rmdir()
                facts["removed"]=not cg.exists();require(facts["removed"])
            except BaseException as e:teardown_failure={"stage":"cgroup-remove","reason":reason(e)}
    passed=(failed is None and teardown_failure is None and inner_result is not None and inner_result["status"]=="passed"
            and all(facts[k] for k in ("initialEmpty","populated","naturalEmpty","finalEmpty","removed"))
            and not facts["forced"])
    if not passed and failed is None and teardown_failure is None:failed={"stage":"cgroup-natural-empty","reason":"assertion"}
    emit({"status":"passed" if passed else "failed","source":H,"tree":T,"run":run,"sha":sha,"attempt":attempt,
          "failure":failed,"inner":inner_result,"cgroup":facts,"cgroupCleanupFailure":teardown_failure})
    return 0 if passed else 1

def validate_receipt(r,run,sha,attempt):
    job_identity(run,sha,attempt)
    require(set(r)=={"status","source","tree","run","sha","attempt","failure","inner","cgroup","cgroupCleanupFailure"})
    require((r["source"],r["tree"],r["run"],r["sha"],r["attempt"])==(H,T,run,sha,attempt))
    g=r["cgroup"];require(isinstance(g,dict) and set(g)=={"initialEmpty","populated","naturalEmpty","forced","finalEmpty","removed"}
                         and all(type(v) is bool for v in g.values()))
    inner_pass=False
    if r["inner"] is not None:_,inner_pass=inner_receipt(json.dumps(r["inner"]).encode())
    for f,allowed in ((r["failure"],OUTER_STAGES),(r["cgroupCleanupFailure"],{"cgroup-remove"})):
        if f is not None:require(isinstance(f,dict) and set(f)=={"stage","reason"} and f["stage"] in allowed and f["reason"] in REASONS)
    passed=(r["failure"] is None and r["cgroupCleanupFailure"] is None and inner_pass and not g["forced"]
            and all(g[k] for k in ("initialEmpty","populated","naturalEmpty","finalEmpty","removed")))
    require(r["status"]==("passed" if passed else "failed"))
    return passed

def render(rc,run,sha,attempt):
    try:
        job_identity(run,sha,attempt)
        require(re.fullmatch(r"[0-9]{1,3}",rc))
        r=parse_limited(sys.stdin.buffer.read(8193))
        passed=validate_receipt(r,run,sha,attempt)
        if rc!="0" and passed:
            r["status"]="failed";r["failure"]={"stage":"outer-command","reason":"ETIMEDOUT" if rc in ("124","137") else "other"}
        emit(r)
        return 0 if rc=="0" and passed else 1
    except Exception:
        emit({"status":"failed","source":H,"tree":T,"run":run if re.fullmatch(r"[1-9][0-9]{0,20}",run) else None,
              "sha":sha if re.fullmatch(r"[0-9a-f]{40}",sha) else None,"attempt":attempt if attempt=="1" else None,
              "failure":{"stage":"outer-command","reason":"ETIMEDOUT" if rc in ("124","137") else "other"},
              "inner":None,"cgroup":None,"cgroupCleanupFailure":None})
        return 1

if __name__=="__main__":
    signal.signal(signal.SIGTERM,sigterm);signal.signal(signal.SIGINT,sigterm)
    try:
        mode,*args=sys.argv[1:]
        if mode=="render" and len(args)==4 and os.geteuid()>0:sys.exit(render(*args))
        root,uid,gid,node,*rest=args
        if mode=="outer" and len(rest)==12:
            runner_temp,run,sha,attempt,*gate=rest
            job_identity(run,sha,attempt)
            require(gate==["github-hosted","true","Omnividente/omp-desktop","push",BR,"1","Linux","X64"])
            sys.exit(outer(root,int(uid),int(gid),node,runner_temp,run,sha,attempt))
        if mode=="inner" and len(rest)==6:sys.exit(inner(root,int(uid),int(gid),node,*rest))
        raise AssertionError()
    except Exception as e:
        emit({"status":"failed","failure":{"stage":"outer-admission","reason":reason(e)}})
        sys.exit(1)
