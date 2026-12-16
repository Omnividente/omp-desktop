#!/usr/bin/python3
"""Local preflight: verify real kernel PTY records fixture bytes and resize, no GUI."""
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import signal
import struct
import sys
import tempfile
import termios
import time

entry = str(Path(sys.argv[1]).resolve(strict=True))
temp = Path(tempfile.mkdtemp(prefix="posix-counter-control-",dir=sys.argv[2]))
(temp / "B" / "Twin").mkdir(parents=True)
(temp / "receiver").mkdir()
env = {"OMP_PROOF_MODE": "counter-control", "OMP_PROOF_ROOT": str(temp),
       "TERM_PROGRAM": "OMP Desktop", "TERM_SESSION_ID": "terminal-1-1", "PATH": "/usr/bin:/bin"}
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 27, 86, 0, 0))
pid=os.fork()
if pid == 0:
    try:
        os.setsid()
        fcntl.ioctl(slave,termios.TIOCSCTTY,0)
        for fd in (0, 1, 2):
            os.dup2(slave,fd)
        os.close(master)
        os.close(slave)
        os.chdir(temp / "B" / "Twin")
        os.execve("/usr/bin/python3",["python3",entry],env)
    finally:
        os._exit(101)
os.close(slave)

def wait(check, timeout=4):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        if result:=check():
            return result
        time.sleep(.025)
    raise AssertionError("Native fixture preflight timeout")

capture=bytearray()
until=time.monotonic()+5
try:
    while not capture.endswith(b"DRAFT> ") and time.monotonic()<until:
        if not select.select([master],[],[],.15)[0]:
            continue
        try:
            capture.extend(os.read(master,65536))
        except OSError as e:
            if e.errno==errno.EIO: break
            raise
    assert capture.startswith(b"R000001. anchor\r\n")
    assert b"R000410. anchor\r\nDRAFT> " in capture
    p=temp/"receiver"/f"{pid}.json"
    owner=json.loads(p.read_bytes())
    assert owner=={"pid":pid,"parent":os.getpid(),"terminalId":"terminal-1-1","project":"B"}
    d=temp/"receiver"/f"{pid}.bin"
    rows=temp/"receiver"/f"{pid}.sizes"
    wait(lambda: rows.is_file() and rows.read_text()=="86 27\n")
    assert d.read_bytes()==b""
    os.write(master,b"v3-draft")
    wait(lambda: d.read_bytes()==b"v3-draft")
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 27, 64, 0, 0))
    wait(lambda: rows.read_text()=="86 27\n64 27\n")
    os.write(master,b"\r")
    wait(lambda: d.read_bytes()==b"v3-draft\r")
    assert len(list((temp/"receiver").glob("*.json")))==1
    assert (temp/"receiver"/f"attempt-{pid}").read_text()=="B"
    print(json.dumps({"case":"POSIX_RECEIVER_ONLY", "realPty":True,"rows":410,"initial":[86,27],
                      "resized":[64,27],"draftBytes":8,"deliberateCR":1, "desktop":False}))
finally:
    (temp/"receiver"/"stop").touch()
    try: os.kill(pid,signal.SIGTERM)
    except ProcessLookupError: pass
    os.close(master)
    os.waitpid(pid,0)
