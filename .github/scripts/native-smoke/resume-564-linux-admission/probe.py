"""Private admission-only probe. No Desktop/OMP path, keys, or release workflow."""
import argparse
import contextlib
import dataclasses
import http.client
import json
import multiprocessing
import os
import pathlib
import platform
import re
import socket
import stat
import subprocess
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from ipaddress import ip_network

P = pathlib.Path
BIN = '/usr/bin/'
DRIVER = BIN + 'WebKitWebDriver'
MINI = '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser'
PKGS = ('libwebkit2gtk-4.1-0', 'webkit2gtk-driver')
TOOLS = ('ip', 'wmctrl', 'xprop', 'Xvfb', 'dbus-daemon')
NS = r'net:\[\d+\]'
CAPS = ('CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb')
TITLE = 'Probe owned GTK modal'
BODY = 'The synthetic process is running. Stop and close?'
WRONG = 'This is not the expected secondary text.'
ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'}


class Refused(Exception):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def cmd(name, *args, env=ENV):
    return subprocess.run([BIN + name, *args], env=env, text=True, capture_output=True, timeout=4, check=True).stdout.strip()


def fields(text):
    return dict((key, value.strip()) for key, colon, value in (s.partition(':') for s in text.splitlines()) if colon)


def route_only(links, *tables):
    def local(row):
        subnet = ip_network(row['dst'], strict=False)
        boundary = ip_network('127.0.0.0/8' if subnet.version == 4 else '::1/128')
        return (row.get('dev') == 'lo' and not {'gateway', 'nexthops', 'via'} & row.keys()
                and subnet.subnet_of(boundary))
    try:
        return (len(links) == 1 and links[0]['ifname'] == 'lo' and
                {'UP', 'LOOPBACK'} <= set(links[0]['flags']) and
                all(isinstance(table, list) and all(map(local, table)) for table in tables))
    except (AttributeError, KeyError, TypeError, ValueError):
        return False


def security(status, uid, outer, inner):
    return (uid > 0 and bool(re.fullmatch(NS, outer or '')) and bool(re.fullmatch(NS, inner)) and
            outer != inner and status.get('NoNewPrivs') == '1' and
            all(re.fullmatch(r'0+', status.get(cap, '')) for cap in CAPS))


def blocked_route(address):
    # A kernel routing lookup only; no packet is sent to the reserved address.
    family = '-6' if ':' in address else '-4'
    got = subprocess.run([BIN+'ip', family, 'route', 'get', address], env=ENV, text=True,
                         capture_output=True, timeout=4)
    return got.returncode == 2 and got.stdout == '' and got.stderr.strip() == 'RTNETLINK answers: Network is unreachable'


def passive(outer=None):
    info = {}
    try:
        os_release = P('/etc/os-release').read_text()
        info['ubuntu2404x64'] = (platform.machine() == 'x86_64' and 'ID=ubuntu' in os_release.splitlines()
                                 and 'VERSION_ID="24.04"' in os_release.splitlines())
        info['toolPaths'] = all(P(x).is_file() for x in (DRIVER, MINI, *(BIN+t for t in TOOLS)))
        versions = cmd('dpkg-query', '-W', '-f=${Version}\\n', *PKGS).splitlines()
        info['webkitVersionsMatch'] = len(versions) == 2 and versions[0] == versions[1] and bool(re.fullmatch(r'[0-9][a-zA-Z0-9.+:~\-]{1,63}', versions[0]))
    except (OSError, subprocess.SubprocessError):
        info['webkitVersionsMatch'] = False
        versions = []
    try:
        info['readonlyRoot'] = bool(os.statvfs('/').f_flag & os.ST_RDONLY)
        info['namespaceAndPrivileges'] = security(fields(P('/proc/self/status').read_text()), os.geteuid(),
                                                   outer, os.readlink('/proc/self/ns/net'))
        def ip(*a):
            return json.loads(cmd('ip', '-j', *a))
        info['loopbackOnly'] = route_only(ip('link', 'show'), ip('-4', 'route','show','table','all'),
                                          ip('-6','route','show','table','all'))
        info['noNonlocalLookup'] = all(map(blocked_route, ('192.0.2.1', '2001:db8::1')))
    except (OSError, ValueError, subprocess.SubprocessError):
        info.setdefault('loopbackOnly', False)
        info.setdefault('noNonlocalLookup', False)
    return info, versions if info.get('webkitVersionsMatch') else []


@dataclasses.dataclass(frozen=True)
class Process:
    pid: int
    start: str
    image: str
    dev: int
    ino: int


def owned(pid, expected_image):
    p = P('/proc') / str(pid)
    def started():
        tail = (p/'stat').read_text().rsplit(')', 1)[1].split()
        need(tail[0] not in {'X','Z'} and tail[19].isdigit(), 'process-start')
        return tail[19]
    start = started()
    image = os.readlink(p/'exe')
    f = (p/'exe').stat()
    need(p.stat().st_uid == os.geteuid() and image == os.path.realpath(expected_image)
         and os.path.samestat(f, P(expected_image).stat()) and started() == start, 'process-image')
    return Process(pid, start, image, f.st_dev, f.st_ino)


def inode_owner(proc, records):
    aliases = {f'socket:[{ino}]' for ino in records}
    return bool(aliases) and owned(proc.pid, proc.image) == proc and any(
        item.is_symlink() and os.readlink(item) in aliases for item in (P('/proc')/str(proc.pid)/'fd').iterdir())


def socket_owned(proc, path):
    return inode_owner(proc, [r[6] for r in map(str.split, P('/proc/net/unix').read_text().splitlines())
                              if len(r) == 8 and r[7] == str(path) and r[3] == '00010000'])


def display_env(root, xpid, bpid, home):
    root = P(root)
    meta = root.lstat()
    display, auth, dbus = (os.environ.get(k, '') for k in ('DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS'))
    match = re.fullmatch(r':(\d{1,4})', display)
    auth, bus = P(auth), root/'bus'
    need(root.is_absolute() and root.is_relative_to('/tmp') and root != P('/tmp') and root.resolve() == root
         and stat.S_ISDIR(meta.st_mode) and meta.st_uid == os.geteuid() and stat.S_IMODE(meta.st_mode) == 0o700
         and bool(match) and auth.parent == root and auth.resolve() == auth and dbus == f'unix:path={bus}'
         and not os.environ.get('AT_SPI_BUS_ADDRESS'), 'private-display-paths')
    a, b = auth.lstat(), bus.lstat()
    need(stat.S_ISREG(a.st_mode) and stat.S_IMODE(a.st_mode) == 0o600 and a.st_uid == meta.st_uid
         and stat.S_ISSOCK(b.st_mode) and b.st_uid == meta.st_uid, 'display-owners')
    xserver, busserver = owned(xpid,BIN+'Xvfb'), owned(bpid,BIN+'dbus-daemon')
    args = P(f'/proc/{xpid}/cmdline').read_bytes().decode().rstrip('\0').split('\0')
    need(display in args and '-ac' not in args and '-listen' not in args
         and any(a == '-nolisten' and b == 'tcp' for a,b in zip(args,args[1:]))
         and any(a == '-auth' and b == str(auth) for a,b in zip(args,args[1:]))
         and socket_owned(xserver, P('/tmp/.X11-unix')/f'X{match[1]}') and socket_owned(busserver,bus), 'display-listeners')
    # No inherited shell/profile, tuning, proxy, or WebKit sandbox override.
    paths = {k:str(home/k) for k in ('XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR')}
    for path in paths.values():
        P(path).mkdir(mode=0o700)
    env = {**ENV, **paths, 'HOME':str(home), 'DISPLAY':display, 'XAUTHORITY':str(auth),
           'DBUS_SESSION_BUS_ADDRESS':dbus, 'GDK_BACKEND':'x11'}
    return env


def until(probe, code, limit=8):
    deadline = time.monotonic() + limit
    while time.monotonic() < deadline:
        got = probe()
        if got:
            return got
        time.sleep(0.10)
    raise Refused(code)


def call(port, method, path, body=None):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        conn.request(method, path, json.dumps(body) if body is not None else None, {'Content-Type':'application/json'})
        r = conn.getresponse()
        data = r.read(65537)
        need(r.status == 200 and len(data) <= 65536, 'driver-http')
        return json.loads(data)['value']
    finally:
        conn.close()


def children(pid):
    owned_tasks = list(P(f'/proc/{pid}/task').iterdir())
    need(0 < len(owned_tasks) < 128, 'driver-tasks')
    return {int(i) for t in owned_tasks for i in (t/'children').read_text().split()}


def browser_capabilities():
    return {'capabilities':{'alwaysMatch':{'webkitgtk:browserOptions':{'binary':MINI,'args':['--automation']}}}}


def browser(home, env):
    nonce = uuid.uuid4().hex
    payload = f'<html><body><p id="proof">{nonce}</p></body></html>'.encode()
    got = threading.Event()
    class Marker(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/probe':
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type','text/html')
            self.send_header('Content-Length',str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            got.set()
        def log_message(self, *_):
            pass
    with HTTPServer(('127.0.0.1', 0), Marker) as httpd:
        with socket.socket() as reserve:
            reserve.bind(('127.0.0.1', 0))
            port = reserve.getsockname()[1]
        drv = subprocess.Popen([DRIVER,'--host=127.0.0.1',f'--port={port}'], cwd=home, env=env,
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        session = None
        mini = None
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            proc = owned(drv.pid,DRIVER)
            endpoint = f'0100007F:{port:04X}'
            def listening():
                rows = (r.split() for r in P('/proc/net/tcp').read_text().splitlines()[1:])
                return inode_owner(proc,[r[9] for r in rows if r[1] == endpoint and r[3] == '0A'])
            until(listening,'driver-listener')
            need(call(port,'GET','/status').get('ready') is True, 'driver-ready')
            value = call(port,'POST','/session',browser_capabilities())
            session = value['sessionId']
            need(re.fullmatch(r'[a-zA-Z0-9-]{4,128}',session), 'driver-session')
            area = '/session/'+session
            def app():
                ids = [p for p in children(drv.pid) if P(f'/proc/{p}/exe').resolve() == P(MINI)]
                need(len(ids) <= 1, 'driver-duplicate-browser')
                return owned(ids[0],MINI) if ids else None
            mini = until(app,'driver-browser')
            need('/libwebkit2gtk-4.1.so.' in P(f'/proc/{mini.pid}/maps').read_text(), 'browser-webkit-maps')
            url = f'http://127.0.0.1:{httpd.server_port}/probe'
            call(port,'POST',area+'/url',{'url':url})
            out = call(port,'POST',area+'/execute/sync',{'script':'return [location.href, document.getElementById("proof").textContent]','args':[]})
            need(out == [url,nonce] and got.is_set() and owned(mini.pid,MINI) == mini and listening(), 'browser-marker')
            call(port,'DELETE',area)
            session = None
            until(lambda:not P(f'/proc/{mini.pid}').exists(),'browser-not-torn-down')
        finally:
            try:
                if session and re.fullmatch(r'[a-zA-Z0-9-]{4,128}',session):
                    with contextlib.suppress(Exception):
                        call(port,'DELETE','/session/'+session)
            finally:
                drv.terminate()
                try:
                    drv.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    drv.kill()
                    drv.wait(timeout=3)
                httpd.shutdown()
                thread.join(timeout=3)
        need(not thread.is_alive() and mini is not None and not P(f'/proc/{mini.pid}').exists(), 'browser-cleanup')


def xwindows(proc, env):
    need(owned(proc.pid,proc.image) == proc, 'gtk-owner')
    windows = []
    for line in cmd('wmctrl','-lp',env=env).splitlines():
        bits = line.split(maxsplit=4)
        if len(bits) != 5 or bits[2] != str(proc.pid):
            continue
        xid = bits[0]
        need(re.fullmatch(r'0x[0-9a-fA-F]+',xid), 'gtk-x11-id')
        props = cmd('xprop','-id',xid,'_NET_WM_PID','_NET_WM_STATE','WM_TRANSIENT_FOR','WM_STATE',env=env)
        parent = re.search(r'(?m)^WM_TRANSIENT_FOR\(WINDOW\): window id # (0x[0-9a-fA-F]+)$',props)
        if not re.search(rf'(?m)^_NET_WM_PID\(CARDINAL\) = {proc.pid}$',props):
            raise Refused('gtk-x11-owner')
        modal = bool(re.search(r'(?m)^_NET_WM_STATE\(ATOM\) = .*\b_NET_WM_STATE_MODAL\b',props))
        shown = bool(re.search(r'(?m)^\s*window state: Normal\s*$',props))
        windows.append((int(xid,16), int(parent[1],16) if parent else None, shown, modal, bits[4]))
    need(len(windows) < 8, 'gtk-x11-window-cap')
    return windows


def xparent(windows, expected):
    parents = [x for x,parent,visible,modal,title in windows if visible and not modal and parent is None and title == expected]
    return parents[0] if len(parents) == 1 else None


def xdialog(windows, parent_title):
    parent = xparent(windows,parent_title)
    modals = [(x,p,title) for x,p,visible,modal,title in windows if visible and modal]
    if parent is not None and len(modals) == 1 and modals[0][1:] == (parent,TITLE):
        return modals[0][0]
    return None


def atspi_choice(pid, expected, labels, buttons):
    # Records come from *one* shown dialog in the PID-bound subtree. A same
    # name on an unrelated owner never authorizes selecting another node.
    label = [owner for owner,name in labels if name == expected]
    ok = [i for i,(owner,name,enabled) in enumerate(buttons) if name == 'OK' and enabled]
    return ok[0] if label == [pid] and len(ok) == 1 and buttons[ok[0]][0] == pid else None


def action_index(actions):
    return actions.index('click') if actions.count('click') == 1 else None


def gtk_checks(env):
    # All mirror children are forked before importing AT-SPI in the parent; they
    # are the only GTK processes here. No keyboard, pointer, or coordinates.
    import sys
    ctx = multiprocessing.get_context('fork')
    def child(title, body, outlet):
        os.environ.clear()
        os.environ.update(env)
        import gi
        gi.require_version('Gtk','3.0')
        from gi.repository import Gtk
        parent = Gtk.Window(title=title)
        parent.show_all()
        if body is not None:
            dlg = Gtk.MessageDialog(transient_for=parent, flags=Gtk.DialogFlags.MODAL | Gtk.DialogFlags.DESTROY_WITH_PARENT,
                                   message_type=Gtk.MessageType.WARNING, buttons=Gtk.ButtonsType.OK_CANCEL, text=TITLE)
            dlg.set_title(TITLE)
            dlg.format_secondary_text(body)
            dlg.show_all()
            outlet.send(int(dlg.run()))
            dlg.destroy()
            parent.destroy()
        else:
            Gtk.main()
    running = {}
    try:
        for case, body in [('parent-only',None),('decoy',BODY),('wrong',WRONG),('target',BODY)]:
            title = 'Probe parent: '+case
            receiver, outlet = ctx.Pipe(duplex=False)
            proc = ctx.Process(target=child,args=(title,body,outlet),daemon=True)
            proc.start()
            running[case] = (proc,receiver,owned(proc.pid,sys.executable),title)
            outlet.close()
        # The runner passed the same owned DISPLAY/DBus paths to this process;
        # private HOME/XDG values were validated before importing GI below.
        import gi
        gi.require_version('Atspi','2.0')
        from gi.repository import Atspi
        Atspi.init()
        def entries(root):
            count = root.get_child_count()
            need(0 <= count <= 32,'gtk-atspi-size')
            return [root.get_child_at_index(i) for i in range(count)]
        def showing(node):
            states = node.get_state_set()
            return states.contains(Atspi.StateType.SHOWING) and states.contains(Atspi.StateType.VISIBLE)
        def resolve(case, body):
            _, _, proc, title = running[case]
            x = xdialog(xwindows(proc,env),title)
            if x is None:
                return None
            apps = [node for node in entries(Atspi.get_desktop(0)) if node.get_process_id() == proc.pid]
            if len(apps) != 1:
                return None
            dialogs = [node for node in entries(apps[0]) if showing(node) and node.get_role() in (Atspi.Role.DIALOG,Atspi.Role.ALERT)]
            if len(dialogs) != 1 or dialogs[0].get_name() != TITLE:
                return None
            all_nodes, tail = [], entries(dialogs[0])
            while tail:
                need(len(tail)+len(all_nodes) < 128, 'gtk-atspi-size')
                node = tail.pop()
                all_nodes.append(node)
                tail.extend(entries(node))
            labels = [(node.get_process_id(),node.get_name()) for node in all_nodes
                      if node.get_role() == Atspi.Role.LABEL and showing(node)]
            buttons = [node for node in all_nodes if node.get_role() == Atspi.Role.PUSH_BUTTON and showing(node)]
            records = [(node.get_process_id(),node.get_name(),node.get_state_set().contains(Atspi.StateType.SENSITIVE)
                        and node.get_state_set().contains(Atspi.StateType.ENABLED)) for node in buttons]
            chosen = atspi_choice(proc.pid,body,labels,records)
            if chosen is None:
                return None
            action = buttons[chosen].get_action_iface()
            count = action.get_n_actions()
            need(0 <= count <= 8,'gtk-actions-size')
            i = action_index([action.get_action_name(j) for j in range(count)])
            if i is not None:
                return x,action,i
        def alive():
            return all(proc.is_alive() and not receiver.poll() for proc,receiver,*_ in running.values())
        decoy = until(lambda:resolve('decoy',BODY),'gtk-decoy-not-observed')
        wrong = until(lambda:resolve('wrong',WRONG),'gtk-wrong-not-observed')
        procs = [running[k][2] for k in ('decoy','wrong','target','parent-only')]
        _,_,empty,empty_title = running['parent-only']
        until(lambda:xparent(xwindows(empty,env),empty_title),'gtk-negative-parent-not-observed')
        need(len(set(p.pid for p in procs)) == 4 and alive() and resolve('parent-only',BODY) is None
             and resolve('wrong',BODY) is None, 'gtk-negative-controls')
        target = until(lambda:resolve('target',BODY),'gtk-target-not-observed')
        check = resolve('target',BODY)
        need(check is not None and check[0] == target[0] and check[0] not in {wrong[0],decoy[0]} and alive(), 'gtk-target-changed')
        # The only action in the probe, on the matched enabled accessible.
        need(check[1].do_action(check[2]), 'gtk-action-failed')
        _, response, p, title = running['target']
        need(response.poll(5) and response.recv() == -5, 'gtk-response-not-ok')  # GTK_RESPONSE_OK
        _, _, decoy_proc, decoy_parent = running['decoy']
        _, _, wrong_proc, wrong_parent = running['wrong']
        need(xdialog(xwindows(decoy_proc,env),decoy_parent) == decoy[0]
             and xdialog(xwindows(wrong_proc,env),wrong_parent) == wrong[0]
             and not running['decoy'][1].poll() and not running['wrong'][1].poll(), 'gtk-other-dialog-changed')
        running['target'][0].join(timeout=5)
        need(running['target'][0].exitcode == 0 and not P(f'/proc/{p.pid}').exists(), 'gtk-target-not-torn-down')
    finally:
        for proc,receiver,*_ in running.values():
            if proc.is_alive():
                proc.terminate()
            proc.join(3)
            if proc.is_alive():
                proc.kill()
                proc.join(3)
            receiver.close()
        need(all(p.exitcode is not None and not P(f'/proc/{p.pid}').exists() for p,*_ in running.values()), 'gtk-cleanup')


def main():
    parser = argparse.ArgumentParser(description='Offline admission evidence only; never launches a product binary.')
    parser.add_argument('--inert-check',action='store_true')
    parser.add_argument('--outer-netns')
    parser.add_argument('--display-root')
    parser.add_argument('--xvfb-pid',type=int)
    parser.add_argument('--bus-pid',type=int)
    args = parser.parse_args()
    facts, versions = passive(args.outer_netns)
    evidence = {'schema':1,'kind':'admission-only','status':'blocked','local':facts,'versions':versions,
                'outerIsolation':'requires-independent-review','sandboxPolicy':'stock-default-no-overrides',
                'desktopExecuted':False,'ompDownloaded':False,'ompExecuted':False,'native564':False,
                'nestedWebKitSandboxAttested':False,
                'browserMarker':False,'gtkForeignRefused':False,'gtkWrongTextRefused':False,'gtkOwnedOk':False}
    try:
        need(args.inert_check,'unarmed')
        need(all(facts.values()) and len(facts) == 7,'local-admission')
        need(args.display_root and args.xvfb_pid and args.xvfb_pid > 0 and args.bus_pid and args.bus_pid > 0,
             'display-admission')
        with tempfile.TemporaryDirectory(prefix='p564-adm-',dir='/tmp') as tmp:
            home = P(tmp)
            env = display_env(args.display_root,args.xvfb_pid,args.bus_pid,home)
            os.environ.clear()
            os.environ.update(env)
            before = os.readlink('/proc/self/ns/net')
            browser(home,env)
            evidence['browserMarker'] = True
            gtk_checks(env)
            evidence.update(gtkForeignRefused=True,gtkWrongTextRefused=True,gtkOwnedOk=True)
            after,_ = passive(args.outer_netns)
            need(after == facts and os.readlink('/proc/self/ns/net') == before, 'post-admission')
        evidence['status'] = 'observed'
    except Refused as error:
        evidence['reason'] = str(error)
    except Exception:
        evidence['reason'] = 'local-probe-error'
    print(json.dumps(evidence,separators=(',',':')))
    return 0 if evidence['status'] == 'observed' else 78


if __name__ == '__main__':
    raise SystemExit(main())
