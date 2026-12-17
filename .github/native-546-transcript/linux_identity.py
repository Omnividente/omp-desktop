"""Ubuntu WebKitGTK process identity primitives from the #542 offline proof."""
import errno
import os
import pathlib

from native_common import require

ENC = "utf-8"
def linux_owned_listener(pid, port):
    # The fresh namespace already isolates loopback; additionally attribute the listener to our driver.
    sockets=set()
    fd_dir=pathlib.Path(f"/proc/{pid}/fd")
    for fd in fd_dir.iterdir():
        try: sockets.add(os.readlink(fd))
        except FileNotFoundError: pass
    addr=f"0100007F:{port:04X}"
    for line in pathlib.Path("/proc/net/tcp").read_text().splitlines()[1:]:
        data=line.split()
        if data[1]==addr and data[3]=="0A" and f"socket:[{data[9]}]" in sockets:
            return True
    return False

def linux_process_stat(proc, pid):
    # The comm field can contain spaces or parentheses. Following it, field 3 is state.
    prefix,end,tail=(proc/"stat").read_text(encoding=ENC,errors="replace").rpartition(")")
    parts=tail.split()
    require(bool(end) and prefix.startswith(f"{pid} (") and len(parts)>19,"native-proc-stat-invalid")
    return parts[0],int(parts[1]),int(parts[4]),int(parts[19])

def linux_process_anchor(pid, executable, parent, role):
    require(type(pid) is int and pid>0,f"native-{role}-invalid-pid")
    proc=pathlib.Path(f"/proc/{pid}")
    operation="stat"
    try:
        state,ppid,tty,start=linux_process_stat(proc,pid)
        require(state not in ("Z","X","x") and start>0,f"native-{role}-not-alive")
        require(ppid==parent,f"native-{role}-wrong-parent")
        operation="exe"
        # Stat the kernel's executing file itself, not a basename, command line or
        # potentially ambiguous text target (including deleted/replaced executables).
        require(os.path.samefile(proc/"exe",executable),f"native-{role}-executable-mismatch")
        operation="netns"
        require(os.readlink(proc/"ns/net")==os.readlink("/proc/self/ns/net"),f"native-{role}-wrong-netns")
        if role=="app":
            operation="maps"
            maps=(proc/"maps").read_text(encoding=ENC,errors="replace").splitlines()
            require(any("libwebkit2gtk-4.1.so." in line for line in maps),"product-did-not-load-webkitgtk")
        operation="stat-recheck"
        state,ppid2,tty2,start2=linux_process_stat(proc,pid)
        require(state not in ("Z","X","x") and (ppid2,tty2,start2)==(ppid,tty,start),
                f"native-{role}-identity-changed-during-read")
        return pid,start,tty
    except OSError as exc:
        reason=("permission" if exc.errno in (errno.EACCES,errno.EPERM) else
                "missing" if exc.errno in (errno.ENOENT,errno.ESRCH) else "unavailable")
        raise ValueError(f"native-{role}-{operation}-{reason}") from None
