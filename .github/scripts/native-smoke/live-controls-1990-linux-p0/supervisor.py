#!/usr/bin/env python3
"""Fresh hosted P0 only; root owns one new cgroup, not any host process."""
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

STAGES = """identity net-before absence-before-1 net-before-2 absence-before-2 loopback-tcp
canary-start live-rejected deleted-live-rejected canary-natural-exit net-after
absence-after canary-empty complete""".split()
REASONS = set("""EACCES EPERM ENOENT ESRCH ETIMEDOUT EEXIST EINVAL ENOSPC ENOSYS
EOPNOTSUPP EROFS EBUSY ECONNREFUSED EADDRINUSE ENETUNREACH linux-processes-remain
linux-owned-process-remains linux-namespace linux-privileges linux-loopback linux-route
linux-proc-stat linux-cleanup-scope linux-owned-lineage linux-proc-cap assertion other""".split())
INNER_STAGES = set("""inner-identity inner-loopback inner-node inner-private-proc-empty complete""".split())
BASE = Path(__file__).resolve().parent
CGROOT = Path("/sys/fs/cgroup")
PYTHON = "/usr/bin/python3"
CHECKED_COMMANDS = ("/usr/bin/unshare", "/usr/bin/setpriv", "/usr/sbin/ip", "/usr/bin/sleep", PYTHON)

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

def expected_node(r):
    require(set(r) == {"status","completed","failure","canaryEmpty"})
    require(type(r["canaryEmpty"]) is bool)
    completed = r["completed"]
    require(isinstance(completed,list) and completed == STAGES[:len(completed)])
    if r["status"] == "passed":
        require(completed == STAGES and r["failure"] is None and r["canaryEmpty"])
        return True
    require(r["status"] == "failed" and isinstance(r["failure"],dict))
    require(set(r["failure"]) == {"stage","reason"} and r["failure"]["stage"] in STAGES
            and r["failure"]["reason"] in REASONS)
    return False

def node_report_format(data):
    result = parse_limited(data)
    passed = expected_node(result)
    return result, passed

DIR_FLAGS=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
def identity(value):
    return value.st_dev,value.st_ino

def token_parts(token):
    require(isinstance(token,str) and re.fullmatch(r"[0-9]{1,20}(?::[0-9]{1,20}){3}",token))
    v=tuple(map(int,token.split(":")))
    return v[:2],v[2:]

def job_identity(run,sha,attempt):
    require(re.fullmatch(r"[1-9][0-9]{0,20}",run) and re.fullmatch(r"[0-9a-f]{40}",sha)
            and attempt=="1")

def reserved_dir(value,uid,gid,expected=None):
    require(stat.S_ISDIR(value.st_mode) and value.st_uid==uid and value.st_gid==gid
            and value.st_mode&0o777==0o700 and (expected is None or identity(value)==expected))

def entries(fd):
    # Bound enumeration to 2 entries, not recursive, not a filesystem search.
    with os.scandir(fd) as stream:
        return [v.name for _,v in zip(range(2),stream)]

def open_owned_root(root,uid,gid,expected=None):
    path=Path(root)
    require(path.is_absolute() and path.resolve()==path and path.name.startswith("omp651-p0-"))
    parent=os.open(path.parent,DIR_FLAGS)
    try:
        fd=os.open(path.name,DIR_FLAGS,dir_fd=parent)
        try:
            reserved_dir(os.fstat(fd),uid,gid,expected)
            return parent,fd,path.name
        except BaseException:
            os.close(fd);raise
    except BaseException:
        os.close(parent);raise

def prepare(root):
    # The unprivileged runner reserves an exact empty child BEFORE sudo.
    uid,gid=os.getuid(),os.getgid()
    require(uid>0 and gid>0)
    parent,fd,_=open_owned_root(root,uid,gid)
    child=None
    created=False
    known=None
    try:
        require(entries(fd)==[])
        os.mkdir("canary",0o700,dir_fd=fd);created=True
        child=os.open("canary",DIR_FLAGS,dir_fd=fd)
        first=os.fstat(child);known=identity(first)
        reserved_dir(first,uid,gid,known)
        require(entries(child)==[])
        result=identity(os.fstat(fd))+known
        print(":".join(map(str,result)),flush=True)
        return 0
    except BaseException:
        # Only a just-created, identified empty directory, no recursive removal.
        if created and known is not None:
            current=os.stat("canary",dir_fd=fd,follow_symlinks=False)
            reserved_dir(current,uid,gid,known)
            os.rmdir("canary",dir_fd=fd)
        raise
    finally:
        if child is not None: os.close(child)
        os.close(fd);os.close(parent)

def verify_reserved(root,token,uid,gid,empty):
    rid,cid=token_parts(token)
    parent,fd,_=open_owned_root(root,uid,gid,rid)
    child=None
    try:
        require(entries(fd)==["canary"])
        child=os.open("canary",DIR_FLAGS,dir_fd=fd)
        reserved_dir(os.fstat(child),uid,gid,cid)
        if empty: require(entries(child)==[])
    finally:
        if child is not None: os.close(child)
        os.close(fd);os.close(parent)

def cleanup_reserved(root,token):
    # Invoked by the unprivileged renderer ONLY after the same run's verified
    # cgroup teardown. No paths from child output, no glob or recursion, no
    # symlink following. Delete at most the exact reserved "omp" file.
    result={"status":"failed","reason":"other","removedFile":False,
            "removedCanary":False,"removedRoot":False}
    parent=fd=child=None
    try:
        uid,gid=os.getuid(),os.getgid()
        require(uid>0 and gid>0)
        rid,cid=token_parts(token)
        parent,fd,name=open_owned_root(root,uid,gid,rid)
        require(entries(fd)==["canary"])
        child=os.open("canary",DIR_FLAGS,dir_fd=fd)
        reserved_dir(os.fstat(child),uid,gid,cid)
        names=entries(child)
        require(names in ([],["omp"]))
        if names:
            value=os.stat("omp",dir_fd=child,follow_symlinks=False)
            require(stat.S_ISREG(value.st_mode) and value.st_uid==uid and value.st_gid==gid
                    and value.st_nlink==1 and value.st_dev==os.fstat(child).st_dev)
            # Even a killed copy may be incomplete. Exact empty-at-admission
            # directory + known single-link regular file, never any other name.
            os.unlink("omp",dir_fd=child);result["removedFile"]=True
        require(entries(child)==[])
        reserved_dir(os.stat("canary",dir_fd=fd,follow_symlinks=False),uid,gid,cid)
        os.rmdir("canary",dir_fd=fd);result["removedCanary"]=True
        require(entries(fd)==[])
        reserved_dir(os.stat(name,dir_fd=parent,follow_symlinks=False),uid,gid,rid)
        os.rmdir(name,dir_fd=parent);result["removedRoot"]=True
        result.update(status="complete",reason=None)
    except BaseException as e:
        result["reason"]=reason(e)
    finally:
        for handle in (child,fd,parent):
            if handle is not None:
                try: os.close(handle)
                except OSError as e:
                    if result["status"]=="complete": result.update(status="failed",reason=reason(e))
    return result

def inner(root, uid, gid, node, outer_net, outer_pid, outer_mnt, token):
    stage, completed = "inner-identity", []
    node_result = None
    private_empty = False
    try:
        # PID1 on a freshly mounted proc, not host /proc. Check before ip.
        require(os.geteuid() == 0 and os.getpid() == 1)
        require(ns("pid") != outer_pid and ns("net") != outer_net and ns("mnt") != outer_mnt)
        require(ns("pid","1") == ns("pid") and ns("net","1") == ns("net"))
        require(os.readlink("/proc/self") == "1" and ns("mnt") == ns("mnt","1"))
        completed.append(stage)
        stage = "inner-loopback"
        subprocess.run(["/usr/sbin/ip","link","set","lo","up"], check=True,
                       timeout=3, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
        completed.append(stage)
        stage = "inner-node"
        user = pwd.getpwuid(uid).pw_name
        child = subprocess.run(
            ["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(gid),"--clear-groups",
             "--bounding-set=-all","--inh-caps=-all","--ambient-caps=-all","--no-new-privs",
             node,str(BASE/"preflight.mjs"),root,outer_net,outer_pid,token],
            env={"PATH":"/usr/bin:/bin","HOME":root,"USER":user,"LOGNAME":user,
                 "LANG":"C.UTF-8","TMPDIR":root}, timeout=22, cwd=root,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        node_result, node_passed = node_report_format(child.stdout)
        require(child.returncode == (0 if node_passed else 1))
        completed.append(stage)
        stage = "inner-private-proc-empty"
        # This is deliberately the private proc mount already verified above.
        # Check before PID1 exits, so kernel implicit killing cannot mask leaks.
        require(sorted(n for n in os.listdir("/proc") if n.isdecimal()) == ["1"])
        private_empty = True
        completed.append(stage)
        require(node_passed)
        stage = "complete"
        completed.append(stage)
        emit({"status":"passed","stage":stage,"reason":None,"completed":completed,
              "node":node_result,"privateProcEmpty":private_empty})
        return 0
    except BaseException as e:
        emit({"status":"failed","stage":stage,"reason":reason(e),"completed":completed,
              "node":node_result,"privateProcEmpty":private_empty})
        return 1

def cgroup_identity(p, ino):
    value = p.lstat()
    require(stat.S_ISDIR(value.st_mode) and value.st_uid == 0 and value.st_ino == ino)
    require(p.parent == CGROOT and p.name.startswith("omp651-p0-"))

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

def inner_receipt(data):
    r = parse_limited(data)
    require(set(r)=={"status","stage","reason","completed","node","privateProcEmpty"})
    require(r["stage"] in INNER_STAGES and type(r["privateProcEmpty"]) is bool)
    order = ["inner-identity","inner-loopback","inner-node","inner-private-proc-empty","complete"]
    require(isinstance(r["completed"],list) and r["completed"]==order[:len(r["completed"])])
    if r["node"] is not None: node_pass = expected_node(r["node"])
    else: node_pass = False
    if r["status"] == "passed":
        require(r["reason"] is None and r["completed"]==order and r["stage"]=="complete"
                and r["privateProcEmpty"] and node_pass)
        return r, True
    require(r["status"]=="failed" and r["reason"] in REASONS)
    return r, False

def outer(root, uid, gid, node, runner_temp, token, run, sha, attempt):
    stage, failed, cg, ino, process, inner_result = "outer-admission", None, None, None, None, None
    teardown_failure=None
    facts = {"initialEmpty":False,"populated":False,"naturalEmpty":False,
             "forced":False,"finalEmpty":False,"removed":False}
    try:
        require(os.geteuid()==0 and uid>0 and gid>0)
        require(os.environ.get("SUDO_UID")==str(uid) and os.environ.get("SUDO_GID")==str(gid))
        assert pwd.getpwuid(uid).pw_gid==gid
        rootp=Path(root); rp=Path(runner_temp)
        require(rp.is_absolute() and rp.resolve()==rp and rootp.parent==rp)
        require(rp.is_dir() and rp.stat().st_uid==uid and rp.stat().st_mode&0o022==0)
        value=rootp.lstat()
        require(rootp.resolve()==rootp and rootp.is_absolute() and rootp.name.startswith("omp651-p0-")
                and stat.S_ISDIR(value.st_mode) and value.st_uid==uid and value.st_gid==gid
                and value.st_mode&0o077==0)
        verify_reserved(root, token, uid, gid, empty=True)
        nodep=Path(node)
        require(nodep.is_absolute() and nodep.resolve()==nodep and nodep.is_file())
        require(all(os.path.isfile(p) and os.access(p,os.X_OK) for p in CHECKED_COMMANDS))
        require(CGROOT.resolve()==CGROOT)
        # Exact cgroup2 mount. No controller, firewall or outside group writes.
        mount_rows=[l.split() for l in Path("/proc/self/mountinfo").read_text().splitlines()]
        require(any(row[4]==str(CGROOT) and row[row.index("-")+1]=="cgroup2" for row in mount_rows))
        outer_net, outer_pid, outer_mnt = ns("net"), ns("pid"), ns("mnt")
        stage = "cgroup-create"
        candidate=CGROOT/("omp651-p0-"+uuid.uuid4().hex)
        candidate.mkdir(mode=0o700)
        cg=candidate;ino=cg.lstat().st_ino
        cgroup_identity(cg,ino)
        require((cg/"cgroup.kill").is_file())
        stage = "cgroup-empty"
        require(cgroup_state(cg,ino)==("0",False));facts["initialEmpty"]=True
        stage = "cgroup-start"
        # Only the just-forked owned child writes 0 to this leaf. Never move an
        # existing process. Supervisor stays outside, as independent observer.
        def join_own_group():
            cgroup_identity(cg,ino)
            with (cg/"cgroup.procs").open("w") as f: f.write("0\n")
        process = subprocess.Popen(
            ["/usr/bin/unshare","--pid","--fork","--mount-proc","--net","--kill-child",
             PYTHON,"-I","-S",str(BASE/"supervisor.py"),"inner",root,str(uid),str(gid),node,
             outer_net,outer_pid,outer_mnt,token],
            cwd=root,env={"PATH":"/usr/bin:/bin","LANG":"C.UTF-8"},
            preexec_fn=join_own_group,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL)
        stage = "cgroup-populated"
        require(cgroup_state(cg,ino)==("1",True));facts["populated"]=True
        stage = "inner-wait"
        out,_ = process.communicate(timeout=32)
        stage = "inner-receipt"
        inner_result,passed=inner_receipt(out)
        require(process.returncode==(0 if passed else 1))
        stage = "cgroup-natural-empty"
        require(wait_empty(cg,ino));facts["naturalEmpty"]=True
        require(passed)
    except BaseException as e:
        failed={"stage":stage,"reason":reason(e)}
    finally:
        if cg is not None:
            try:
                cgroup_identity(cg,ino)
                if cgroup_state(cg,ino)!=("0",False):
                    facts["forced"]=True
                    # Emergency cleanup only, no successful receipt can use it.
                    (cg/"cgroup.kill").write_text("1\n")
                if process is not None:
                    process.communicate(timeout=3)
                facts["finalEmpty"]=wait_empty(cg,ino)
                require(facts["finalEmpty"])
                cgroup_identity(cg,ino)
                cg.rmdir()
                facts["removed"]=not cg.exists()
                require(facts["removed"])
            except BaseException as e:
                teardown_failure={"stage":"cgroup-remove","reason":reason(e)}
    passed=(failed is None and teardown_failure is None and inner_result is not None and inner_result["status"]=="passed"
            and all(facts[k] for k in ("initialEmpty","populated","naturalEmpty","finalEmpty","removed"))
            and not facts["forced"])
    if not passed and failed is None and teardown_failure is None: failed={"stage":"cgroup-natural-empty","reason":"assertion"}
    emit({"status":"passed" if passed else "failed","failure":failed,
          "inner":inner_result,"cgroup":facts,"cgroupCleanupFailure":teardown_failure,"run":run,"sha":sha,"attempt":attempt})
    return 0 if passed else 1

def render(rc,root,token,run,sha,attempt):
    # Keep workload failure and cleanup failure separate. A missing/invalid
    # outer receipt never authorizes filesystem removal.
    fallback={"kind":"final","status":"failed","failure":{"stage":"outer-command",
              "reason":"ETIMEDOUT" if rc in ("124","137") else "other"},
              "run":run if re.fullmatch(r"[1-9][0-9]{0,20}",run) else None,
              "sha":sha if re.fullmatch(r"[0-9a-f]{40}",sha) else None,
              "attempt":attempt if attempt=="1" else None,"inner":None,"cgroup":None,"cgroupCleanupFailure":None,
              "cleanup":{"status":"retained-unverified","reason":"other","removedFile":False,
                         "removedCanary":False,"removedRoot":False}}
    try:
        job_identity(run,sha,attempt)
        token_parts(token)
        require(re.fullmatch(r"[0-9]{1,3}",rc))
        r=parse_limited(sys.stdin.buffer.read(8193))
        require(set(r)=={"status","failure","inner","cgroup","cgroupCleanupFailure","run","sha","attempt"})
        require((r["run"],r["sha"],r["attempt"])==(run,sha,attempt))
        g=r["cgroup"]
        require(set(g)=={"initialEmpty","populated","naturalEmpty","forced","finalEmpty","removed"}
                and all(type(v) is bool for v in g.values()))
        if r["inner"] is not None:
            _,inner_pass=inner_receipt(json.dumps(r["inner"]).encode())
        else: inner_pass=False
        t=r["cgroupCleanupFailure"]
        if t is not None:
            require(set(t)=={"stage","reason"} and t["stage"]=="cgroup-remove" and t["reason"] in REASONS)
        passed=(r["failure"] is None and t is None and inner_pass and not g["forced"]
                and all(g[k] for k in ("initialEmpty","populated","naturalEmpty","finalEmpty","removed")))
        if r["failure"] is not None:
            f=r["failure"]
            require(set(f)=={"stage","reason"} and f["stage"] in
                    {"outer-admission","cgroup-create","cgroup-empty","cgroup-start","cgroup-populated",
                    "inner-wait","inner-receipt","cgroup-natural-empty","cgroup-remove"}
                    and f["reason"] in REASONS)
        require(r["status"]==("passed" if passed else "failed"))
        # Emit the already validated, closed primary receipt BEFORE cleanup so
        # an independent cleanup watchdog cannot erase that evidence.
        emit(dict(r,kind="primary"))
        # Even if the inner Node was killed or its receipt absent, a returned
        # exact outer teardown receipt is sufficient to clean only our pinned
        # child. Forced/uncertain operations can NEVER admit P0.
        cleanup=fallback["cleanup"]
        if g["finalEmpty"] and g["removed"] and t is None:
            try: cleanup=cleanup_reserved(root,token)
            except Exception as e:
                cleanup={"status":"failed","reason":reason(e),"removedFile":False,"removedCanary":False,"removedRoot":False}
            if passed and cleanup["removedFile"]:
                # Successful native-independent canary route promised no file.
                # Remove the owned residual safely but don't admit inconsistency.
                cleanup.update(status="failed",reason="assertion")
        r["cleanup"]=cleanup
        if rc!="0" and r["status"]=="passed" and r["failure"] is None:
            r["failure"]=fallback["failure"]
        ok=(rc=="0" and passed and cleanup["status"]=="complete"
            and not cleanup["removedFile"] and cleanup["removedCanary"] and cleanup["removedRoot"])
        r["status"]="passed" if ok else "failed"
        r["kind"]="final"
        emit(r)
        return 0 if ok else 1
    except Exception:
        emit(fallback)
        return 1


if __name__=="__main__":
    signal.signal(signal.SIGTERM,sigterm)
    signal.signal(signal.SIGINT,sigterm)
    try:
        mode,*args=sys.argv[1:]
        if mode=="prepare" and len(args)==1 and os.geteuid()>0:
            sys.exit(prepare(*args))
        if mode=="render" and len(args)==6 and os.geteuid()>0:
            sys.exit(render(*args))
        root,uid,gid,node,*ns_args=args
        if mode=="outer" and len(ns_args)==13:
            runner_temp,token,run,sha,attempt,*gate=ns_args
            job_identity(run,sha,attempt)
            token_parts(token)
            require(gate==["github-hosted","true","Omnividente/omp-desktop","push",
                    "refs/heads/dot/proof-live-controls-1990-linux-p0-once","1","Linux","X64"])
            sys.exit(outer(root,int(uid),int(gid),node,runner_temp,token,run,sha,attempt))
        if mode=="inner" and len(ns_args)==4:
            sys.exit(inner(root,int(uid),int(gid),node,*ns_args))
        raise AssertionError()
    except Exception as e:
        emit({"status":"failed","failure":{"stage":"outer-admission","reason":reason(e)}})
        sys.exit(1)
