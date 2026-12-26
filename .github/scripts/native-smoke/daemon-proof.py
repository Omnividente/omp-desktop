
import os,sys,stat,hashlib,tempfile,pathlib,subprocess,time,json,socket,signal,pty,fcntl,termios,struct,re,errno
from pathlib import Path
H="274fdcd137aa1e19ae8b9d4489ebef925cf09737"
T="16156fd24c99b9cb1970fead3a2fbec74051b76b"
BR="refs/heads/dot/proof-live-effort-linux-diagnostics-v1-once"
env0=os.environ
assert sys.platform=="linux" and env0.get("GITHUB_ACTIONS")=="true" and env0.get("RUNNER_ENVIRONMENT")=="github-hosted" and env0.get("RUNNER_OS")=="Linux" and env0.get("RUNNER_ARCH")=="X64" and env0.get("GITHUB_REPOSITORY")=="Omnividente/omp-desktop" and env0.get("GITHUB_EVENT_NAME")=="push" and env0.get("GITHUB_REF")==BR and env0.get("GITHUB_RUN_ATTEMPT")=="1"
def git(*args):
 return subprocess.check_output(["git",*args],stderr=subprocess.DEVNULL,timeout=5).decode().strip()
assert git("rev-parse","HEAD")==env0["GITHUB_SHA"] and git("show","-s","--format=%P","HEAD")==H and git("rev-parse",H+"^{tree}")==T
temp=Path(env0["RUNNER_TEMP"]).resolve(strict=True)
ordinary=Path(env0["HOME"]).resolve(strict=True)
def ordinary_absent():
 for name in (".omp",".codex"):
  try:(ordinary/name).lstat()
  except FileNotFoundError:continue
  raise RuntimeError("ordinary-profile-present")
ordinary_absent()
src=temp/"omp"
outdir=temp/"daemon-proof-evidence"
outdir.mkdir(mode=0o700)

expected_sha="91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a"
def hashfile(p):
 h=hashlib.sha256()
 with open(p,"rb") as f:
  for b in iter(lambda:f.read(1024*1024),b""):h.update(b)
 return h.hexdigest()
assert src.is_file() and src.stat().st_size==388647440 and hashfile(src)==expected_sha
draft="syntheticunsubmittedfreshdraft"
observer=r"""
import {appendFileSync,readFileSync,existsSync,unlinkSync,realpathSync,lstatSync} from "node:fs"
import {join} from "node:path"
import {homedir} from "node:os"
const f=FIXTURE
export default function(pi){
 let c,timer,unsub,previous="",n=0,input=0,submitted=0,turns=0,tools=0,responses=0,shutdown="not-requested",error=null
 const out=join(f.control,"observer-"+process.pid+".jsonl")
 const active=x=>x?.agent?.kind==="main"&&x.mode==="tui"&&realpathSync(x.cwd)===f.workspace
 function emit(){if(!active(c)||n>=120)return;try{
 const sm=c.sessionManager,m=c.models.current(),ed=c.ui.getEditorText(),p=sm.getSessionFile()
 if(!m||!p)return
 const row={pid:process.pid,id:sm.getSessionId(),homeMatch:realpathSync(homedir())===f.home,modelMatch:m.provider+"/"+m.id==="fixture-local/gpt-5.3-codex",reserved:!existsSync(p)&&p.startsWith(f.sessions+"/"),draft:ed===""?"empty":ed===f.draft?"fresh":"other",input,submitted,turns,tools,responses,shutdown,error}
 const sig=JSON.stringify(row);if(sig!==previous){previous=sig;n++;appendFileSync(out,sig+"\n",{mode:0o600})}
 }catch{if(n++<120)appendFileSync(out,JSON.stringify({error:"observer-api",pid:process.pid})+"\n")}}
 function tick(){emit();if(!active(c)||shutdown!=="not-requested")return;const marker=join(f.control,"shutdown-"+process.pid+".json");if(!existsSync(marker))return;try{
 const st=lstatSync(marker);const v=JSON.parse(readFileSync(marker,"utf8"));if(!st.isFile()||st.size>256||JSON.stringify(v)!==JSON.stringify({pid:process.pid,id:c.sessionManager.getSessionId(),action:"stop"})||!c.isIdle()||c.hasPendingMessages()||c.ui.getEditorText()!=="")throw Error()
 unlinkSync(marker);shutdown="requested";emit();c.shutdown()
 }catch{error="shutdown-marker";emit()}}
 pi.on("session_start",(_e,x)=>{if(!active(x))return;c=x;unsub=c.ui.onTerminalInput(()=>{input++;return undefined});timer=c.setInterval(tick,60);emit()})
 pi.on("input",(_e,x)=>{if(active(x)){submitted++;emit();return {handled:true}}})
 pi.on("before_agent_start",(_e,x)=>{if(active(x)){turns++;emit()}})
 pi.on("tool_execution_start",(_e,x)=>{if(active(x)){tools++;emit()}})
 pi.on("after_provider_response",(_e,x)=>{if(active(x)){responses++;emit()}})
 pi.on("session_shutdown",(_e,x)=>{if(active(x)){c=x;if(shutdown!=="requested")error="unexpected-shutdown";shutdown="complete";emit();unsub?.();if(timer!==undefined)c.clearTimer(timer)}})
}
"""
def write(p,v):
 with open(p,"x",encoding="utf-8") as f:f.write(v)
 os.chmod(p,0o600)
def proc_info(pid,binary,daemon_env,expect_worker):
 p=Path("/proc")/str(pid)
 try:
  if p.stat().st_uid!=os.getuid():return None
  actual=os.path.realpath(str(p/"exe"))
  if actual!=str(binary):return None
  args=(p/"cmdline").read_bytes().split(b"\0");args=[x for x in args if x]
  env=(p/"environ").read_bytes().split(b"\0")
  kv={x.split(b"=",1)[0]:x.split(b"=",1)[1] for x in env if b"=" in x}
  if kv.get(b"OMP_DAEMON_DIR")!=os.fsencode(daemon_env) or kv.get(b"HOME")!=os.fsencode(daemon_env.parent/"home") or kv.get(b"PI_CODING_AGENT_DIR")!=os.fsencode(daemon_env.parent/"home/.omp/agent"):return None
  st=(p/"stat").read_text().rsplit(")",1)[1].split()
  worker=(b"__omp_worker_daemon" in args)
  # Bun can set process title, so a worker also has fixed comm/title when argv unavailable.
  comm=(p/"comm").read_text().strip()
  worker_title=comm=="omp daemon" or (len(args)==1 and args[0]==b"omp daemon")
  if expect_worker and not (worker or worker_title):return None
  return {"pid":pid,"ppid":int(st[1]),"start":int(st[19]),"workerSelector":worker,"workerTitle":worker_title,"exactExecutable":True,"ownedEnv":True}
 except (FileNotFoundError,ProcessLookupError,PermissionError,OSError,IndexError,ValueError):return None
# A private direct PTY; no pexpect/pip and no arbitrary child/process table capture.
class PtyChild:
 def __init__(self,binary,args,cwd,env):
  self.pid,self.fd=pty.fork()
  if self.pid==0:
   try:
    os.chdir(cwd)
    fcntl.ioctl(0,termios.TIOCSWINSZ,struct.pack("HHHH",42,120,0,0))
    os.execve(binary,[str(binary),*args],env)
   except BaseException:os._exit(127)
  self.closed=False;self.done=False;self.exitstatus=None;self.signalstatus=None
  os.set_blocking(self.fd,False)
 def read(self):
  if self.closed:return
  for _ in range(8):
   try:
    if not os.read(self.fd,65536):return
   except OSError as e:
    if e.errno in (errno.EAGAIN,errno.EWOULDBLOCK,errno.EIO):return
    raise
 def send(self,data):
  assert not self.closed and len(data)<=128
  until=time.monotonic()+2;pos=0
  while pos<len(data):
   if time.monotonic()>until:raise RuntimeError("pty-write-timeout")
   try:pos+=os.write(self.fd,data[pos:])
   except BlockingIOError:self.read();time.sleep(.01)
 def isalive(self):
  if self.done:return False
  p,status=os.waitpid(self.pid,os.WNOHANG)
  if p==0:return True
  self.done=True
  self.exitstatus=os.WEXITSTATUS(status) if os.WIFEXITED(status) else None
  self.signalstatus=os.WTERMSIG(status) if os.WIFSIGNALED(status) else None
  return False
 def terminate(self):
  if not self.isalive():return
  # The un-reaped direct child PID cannot be reused until this parent reaps it.
  for sig in (signal.SIGTERM,signal.SIGKILL):
   try:os.kill(self.pid,sig)
   except ProcessLookupError:pass
   end=time.monotonic()+3
   while time.monotonic()<end:
    if not self.isalive():return
    self.read();time.sleep(.05)
  raise RuntimeError("owned-session-stop")
 def close(self):
  if not self.closed:os.close(self.fd);self.closed=True

# Only compare /proc/PID/exe against the exact case-owned invocation path;
# never read or expose unrelated process command lines/env/PIDs.
def owned_pids(binary):
 found=[]
 for p in Path("/proc").iterdir():
  if not p.name.isdigit():continue
  try:
   if os.readlink(p/"exe")==str(binary):found.append(int(p.name))
  except OSError:pass
 return sorted(found)

# A PIDFD is required for last-resort worker signaling: no PID-reuse risk.
def signal_owned_daemon(pid,initial,binary,daemon_env,sig):
 try:fd=os.pidfd_open(pid,0)
 except (AttributeError,ProcessLookupError,OSError):return False
 try:
  now=proc_info(pid,binary,daemon_env,True)
  if not now or now["start"]!=initial["start"]:return False
  try:signal.pidfd_send_signal(fd,sig,None,0)
  except (AttributeError,ProcessLookupError,OSError):return False
  return True
 finally:os.close(fd)

def process_gone(pid,initial):
 try:
  p=Path("/proc")/str(pid);s=(p/"stat").read_text().rsplit(")",1)[1].split()
  return int(s[19])!=initial["start"] or s[0]=="Z"
 except (FileNotFoundError,ProcessLookupError):return True
def run_case(mode):
 result={"mode":mode,"sessions":[],"providerConnections":0,"providerRequests":0,"boards":[],"cleanup":[]}
 root=Path(tempfile.mkdtemp(prefix="omp-daemon-causal-",dir=temp)).resolve();os.chmod(root,0o700);assert root.parent==temp
 binary=root/"omp";os.link(src,binary);assert binary.is_file() and binary.stat().st_ino==src.stat().st_ino
 for n in ["workspace","daemon","home","tmp","config","data","cache","codex","control"]: (root/n).mkdir(mode=0o700)
 agent=root/"home/.omp/agent"; sessions=agent/"sessions"; sessions.mkdir(parents=True,mode=0o700);(agent/"extensions").mkdir(mode=0o700);(agent/"terminal-sessions").mkdir(mode=0o700)
 server=socket.socket();server.bind(("127.0.0.1",0));server.listen(8);server.setblocking(False)
 port=server.getsockname()[1]
 env={k:os.environ[k] for k in ["USER","LOGNAME"] if k in os.environ}
 env.update({"PATH":"/usr/bin:/bin","HOME":str(root/"home"),"TEMP":str(root/"tmp"),"TMP":str(root/"tmp"),"TMPDIR":str(root/"tmp"),"OMP_EXECUTABLE":str(binary),"PI_CODING_AGENT_DIR":str(agent),"CODEX_HOME":str(root/"codex"),"HTTP_PROXY":"http://127.0.0.1:1","HTTPS_PROXY":"http://127.0.0.1:1","ALL_PROXY":"http://127.0.0.1:1","NO_PROXY":"127.0.0.1,localhost","OMP_OFFLINE":"1","OMP_SKIP_SETUP":"1","OMP_DAEMON_DIR":str(root/"daemon"),"OMP_DAEMON_IDLE_GRACE_MS":"1000","PI_NO_TITLE":"1","OTEL_SDK_DISABLED":"true","AWS_EC2_METADATA_DISABLED":"true","GIT_CONFIG_NOSYSTEM":"1","GIT_TERMINAL_PROMPT":"0","NO_UPDATE_NOTIFIER":"1","XDG_CONFIG_HOME":str(root/"config"),"XDG_DATA_HOME":str(root/"data"),"XDG_CACHE_HOME":str(root/"cache"),"XDG_RUNTIME_DIR":str(root/"tmp"),"LANG":"C.UTF-8","TERM":"xterm-256color"})
 cfg={"enabledModels":["fixture-local/gpt-5.3-codex"],"modelRoles":{"default":"fixture-local/gpt-5.3-codex"},"defaultThinkingLevel":"xhigh","models":{"offline":True},"startup":{"checkUpdate":False,"quiet":True},"update":{"auto":False},"marketplace":{"autoUpdate":"off"},"compaction":{"enabled":False},"autoResume":False,"statusLine":{"compactThinkingLevel":False}}
 if mode=="off":cfg["spelling"]={"autocomplete":"off"}
 write(agent/"config.yml",json.dumps(cfg)+"\n")
 model=f"""providers:
  fixture-local:
    type: vllm
    api: openai-completions
    baseUrl: http://127.0.0.1:{port}/v1
    apiKey: synthetic-only-not-a-credential
    models:
      - id: gpt-5.3-codex
        name: gpt-5.3-codex
        reasoning: true
        input: [text]
        contextWindow: 1000000
        maxTokens: 4096
        cost: {{input: 0, output: 0, cacheRead: 0, cacheWrite: 0}}
        thinking:
          mode: effort
          efforts: [low, medium, high, xhigh]
          defaultLevel: xhigh
"""
 write(agent/"models.yml",model)
 f={"workspace":str(root/"workspace"),"home":str(root/"home"),"sessions":str(sessions),"control":str(root/"control"),"draft":draft}
 write(agent/"extensions/probe.ts",observer.replace("FIXTURE",json.dumps(f)))
 children=[];daemon_pid=None;daemon_initial=None;last_units=[]
 def pump():
  for child in children:child.read()
  while True:
   try: con,_=server.accept()
   except BlockingIOError:break
   result["providerConnections"]+=1
   try:
    con.settimeout(.1);b=con.recv(2048)
    if b:result["providerRequests"]+=1
    con.sendall(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
   except OSError:pass
   con.close()
 def wait_for(pred,seconds,code):
  end=time.monotonic()+seconds
  while time.monotonic()<end:
   pump()
   a=pred()
   if a:return a
   time.sleep(.04)
  raise RuntimeError(code)
 def snap(child):
  path=root/"control"/f"observer-{child.pid}.jsonl"
  if not path.exists():return None
  b=path.read_bytes()
  if len(b)>1000000:return None
  lines=b.splitlines()
  if not lines or not b.endswith(b"\n"):return None
  v=json.loads(lines[-1])
  if v.get("error"):raise RuntimeError("observer-failure")
  if not (v.get("pid")==child.pid and v.get("homeMatch") and v.get("modelMatch") and v.get("reserved") and type(v.get("input"))==int and 0<=v["input"]<=128 and all(v.get(k)==0 for k in ["submitted","turns","tools","responses"])):raise RuntimeError("observer-identity")
  return v
 def status(child,kind,timeout):
  return wait_for(lambda:(v if (v:=snap(child)) and v.get("draft")==kind else None),timeout,"draft-"+kind)
 def ps_board(label):
  nonlocal daemon_pid,daemon_initial,last_units
  cmd=subprocess.run([str(binary),"ps","list","--all","--json"],env=env,cwd=root/"workspace",capture_output=True,timeout=10)
  if cmd.returncode!=0 or len(cmd.stdout)>65536:raise RuntimeError("board-command")
  board=json.loads(cmd.stdout)
  d=board.get("daemon")
  summary={"label":label,"daemon":None,"units":[]}
  if d:
   pid=d.get("pid")
   if not isinstance(pid,int) or pid<2:raise RuntimeError("board-pid")
   info=proc_info(pid,binary,root/"daemon",True)
   if not info:
    if not (Path("/proc")/str(pid)/"exe").exists():summary["daemonVanishedBeforeAttestation"]=True;d=None
    else:raise RuntimeError("daemon-identity")
   if info and daemon_pid is not None and (pid!=daemon_pid or info["start"]!=daemon_initial["start"]):raise RuntimeError("daemon-changed")
   if info:
    daemon_pid=pid;daemon_initial=info
    summary["daemon"]={k:v for k,v in info.items() if k!="start"}
  units=[]
  for report in board.get("reports",[]):
   for u in report.get("units",[]):
    if not isinstance(u,dict):continue
    unit_id=u.get("id");kind=u.get("kind")
    if not isinstance(unit_id,str) or not re.fullmatch(r"[a-zA-Z0-9._:-]{1,128}",unit_id):continue
    if kind not in {"predict","infer","speech","external","agent","proc","terminal","tui","session","browser"}:kind="other"
    state=u.get("state");state=state if state in {"running","ready","starting","exited","stopped","failed","idle","stopping","live","pending","restarting"} else "other"
    leases=u.get("leases");leases=leases if type(leases)==int and 0<=leases<=128 else None
    idle=u.get("idleAt");idle_ms=round(idle-time.time()*1000) if isinstance(idle,(int,float)) else None
    policy=u.get("policy") or {};idle_policy=policy.get("idleMs");idle_policy=idle_policy if isinstance(idle_policy,(int,float)) and 0<=idle_policy<=100000000 else None
    units.append({"id":unit_id,"kind":kind,"state":state,"leases":leases,"idleMsRemaining":idle_ms,"idlePolicyMs":idle_policy})
  last_units=units
  if len(units)>16:raise RuntimeError("board-unit-limit")
  summary["units"]=[{k:v for k,v in u.items() if k!="id"} for u in units]
  summary["ownedExactPids"]=owned_pids(binary)
  if len(summary["ownedExactPids"])>8:raise RuntimeError("owned-process-limit")
  result["boards"].append(summary)
  return d
 def launch_one(i):
  sdir=sessions/f"owned-session-{i}";sdir.mkdir(mode=0o700)
  c=PtyChild(str(binary),["--cwd",str(root/"workspace"),"--session-dir",str(sdir)],str(root),env)
  children.append(c)
  v=status(c,"empty",30)
  if v["input"]!=0:raise RuntimeError("initial-input")
  info=proc_info(c.pid,binary,root/"daemon",False)
  if not info:raise RuntimeError("session-exe")
  return c,v,info
 try:
  result["phase"]="launch"
  versions=subprocess.run([str(binary),"--version"],env=env,cwd=root/"workspace",capture_output=True,timeout=10)
  if versions.returncode!=0 or versions.stdout!=b"omp/19.8.14\n" or versions.stderr:raise RuntimeError("version")
  c1,v1,i1=launch_one(1);c2,v2,i2=launch_one(2)
  result["phase"]="drafts"
  for c,v,i in [(c1,v1,i1),(c2,v2,i2)]:
   for ch in draft:
    c.send(ch.encode());pump();time.sleep(.012)
   after=status(c,"fresh",12)
   if after["input"]-v["input"]!=len(draft):raise RuntimeError("draft-count")
   result["sessions"].append({"pid":c.pid,"exactExecutable":i["exactExecutable"],"ownedEnv":i["ownedEnv"],"inputDelta":after["input"]-v["input"],"draft":"fresh"})
  # Give the actual configured completion engine enough time to request its unit.
  for _ in range(50):pump();time.sleep(.06)
  result["phase"]="board-live";ps_board("after-drafts")
  if mode=="auto" and not any(u["kind"]=="predict" and u["state"] not in {"exited","stopped","failed"} for u in last_units):
   for j in range(3):
    for _ in range(20):pump();time.sleep(.06)
    ps_board("await-predict-"+str(j+1))
    if any(u["kind"]=="predict" and u["state"] not in {"exited","stopped","failed"} for u in last_units):break
  result["predictWhileDraftLive"]=any(u["kind"]=="predict" and u["state"] not in {"exited","stopped","failed"} for u in last_units)
  result["phase"]="shutdown-sessions"
  for index,(c,i) in enumerate([(c1,i1),(c2,i2)]):
   c.send(b"\x15");v=status(c,"empty",8)
   if v["input"]!=31:raise RuntimeError("clear-input")
   marker=root/"control"/f"shutdown-{c.pid}.json"
   write(marker,json.dumps({"pid":c.pid,"id":v["id"],"action":"stop"},separators=(",",":")))
   complete=wait_for(lambda:(x if (x:=snap(c)) and x["shutdown"]=="complete" else None),12,"shutdown-receipt")
   if marker.exists():raise RuntimeError("shutdown-marker-remains")
   wait_for(lambda:not c.isalive(),12,"session-exit")
   c.close();result["sessions"][index].update({"exitCode":c.exitstatus,"signal":c.signalstatus,"normalShutdownReceipt":True,"processGone":process_gone(c.pid,i),"finalDelivered":complete["input"],"submitted":complete["submitted"]})
   if c.exitstatus!=0 or c.signalstatus is not None or complete["input"]!=31:raise RuntimeError("session-abnormal-exit")
   ps_board("after-session-"+str(index+1))
  result["phase"]="idle-observe"
  # Same 15s global cleanup bound as V6, without probing repeatedly (probes briefly hold a connection).
  end=time.monotonic()+15
  while time.monotonic()<end and owned_pids(binary):pump();time.sleep(.08)
  ps_board("after-v6-cleanup-timeout")
  result["ownedProcessesAfterV6Bound"]=owned_pids(binary)
  live_units=[u for u in last_units if u["state"] not in {"exited","stopped","failed"}]
  result["predictAfterNormalSessionExits"]=len(live_units)==1 and live_units[0]["kind"]=="predict" and live_units[0]["leases"]==0 and live_units[0]["idlePolicyMs"]==900000 and isinstance(live_units[0]["idleMsRemaining"],int) and live_units[0]["idleMsRemaining"]>15000
  result["phase"]="daemon-cleanup"
  if daemon_pid is not None and daemon_initial and not process_gone(daemon_pid,daemon_initial):
   # Stop only exact isolated predictor unit, if identified as such and no session roots live.
   if not all(x.get("processGone") for x in result["sessions"]):raise RuntimeError("session-still-live")
   predict=[u for u in last_units if u["kind"]=="predict" and u["leases"]==0 and u["state"] not in {"exited","stopped","failed"}]
   # A causal pass permits exactly one attested standalone predictor stop, not arbitrary services.
   if not (mode=="auto" and result["predictAfterNormalSessionExits"] and len(predict)==1 and result["ownedProcessesAfterV6Bound"]==[daemon_pid]):predict=[]
   for u in predict:
    own=proc_info(daemon_pid,binary,root/"daemon",True)
    if not own or own["start"]!=daemon_initial["start"]:raise RuntimeError("daemon-identity-changed")
    stop=subprocess.run([str(binary),"ps","stop",u["id"],"--json"],env=env,cwd=root/"workspace",capture_output=True,timeout=12)
    if stop.returncode!=0 or len(stop.stdout)>65536:raise RuntimeError("unit-stop")
    stopped=json.loads(stop.stdout)
    if stopped.get("id")!=u["id"] or stopped.get("kind")!="predict" or stopped.get("state") not in {"exited","stopped"}:raise RuntimeError("unit-stop-readback")
    result["cleanup"].append({"kind":"predict-unit-stop","exitCode":stop.returncode,"exactUnit":True,"terminalState":True})
   end=time.monotonic()+5
   while time.monotonic()<end and not process_gone(daemon_pid,daemon_initial):pump();time.sleep(.08)
   if not process_gone(daemon_pid,daemon_initial):
    live=proc_info(daemon_pid,binary,root/"daemon",True)
    if live and live["start"]==daemon_initial["start"]:
     if not signal_owned_daemon(daemon_pid,daemon_initial,binary,root/"daemon",signal.SIGTERM):raise RuntimeError("owned-daemon-signal")
     result["cleanup"].append({"kind":"owned-daemon-SIGTERM"})
     end=time.monotonic()+4
     while time.monotonic()<end and not process_gone(daemon_pid,daemon_initial):pump();time.sleep(.08)
     if not process_gone(daemon_pid,daemon_initial):
      live=proc_info(daemon_pid,binary,root/"daemon",True)
      if not live or live["start"]!=daemon_initial["start"]:raise RuntimeError("daemon-identity-changed")
      if not signal_owned_daemon(daemon_pid,daemon_initial,binary,root/"daemon",signal.SIGKILL):raise RuntimeError("owned-daemon-signal")
      result["cleanup"].append({"kind":"owned-daemon-SIGKILL"})
      end=time.monotonic()+3
      while time.monotonic()<end and not process_gone(daemon_pid,daemon_initial):time.sleep(.08)
    else:raise RuntimeError("daemon-identity-changed")
  result["daemonGone"]=daemon_pid is None or process_gone(daemon_pid,daemon_initial)
  result["ownedProcessesFinal"]=owned_pids(binary)
  if not result["daemonGone"] or result["ownedProcessesFinal"]:raise RuntimeError("daemon-cleanup")
  pump();result["configPreserved"]=(agent/"config.yml").read_text()==json.dumps(cfg)+"\n"
  result["status"]="completed" if result["providerConnections"]==0 and result["providerRequests"]==0 and result["configPreserved"] else "fixture-mutated-or-provider"
 except Exception as e:
  result["status"]="failed";result["failureCode"]=str(e) if isinstance(e,RuntimeError) and re.fullmatch(r"[a-zA-Z0-9-]+",str(e)) else type(e).__name__
 finally:
  for c in children:
   if c.isalive():
    # This unreaped direct child is owned; no other PID is signaled here.
    try:c.terminate()
    except Exception:result["directChildCleanupFailed"]=True
   c.close()
  if daemon_pid is None:
   try:ps_board("cleanup-discovery") 
   except Exception:result["daemonDiscoveryFailed"]=True
  if daemon_pid is not None and daemon_initial and not process_gone(daemon_pid,daemon_initial):
   own=proc_info(daemon_pid,binary,root/"daemon",True)
   if own and own["start"]==daemon_initial["start"]:
    if not signal_owned_daemon(daemon_pid,daemon_initial,binary,root/"daemon",signal.SIGTERM):result["daemonSignalFailed"]=True
    end=time.monotonic()+3
    while time.monotonic()<end and not process_gone(daemon_pid,daemon_initial):time.sleep(.08)
    if not process_gone(daemon_pid,daemon_initial):
     own=proc_info(daemon_pid,binary,root/"daemon",True)
     if own and own["start"]==daemon_initial["start"]:
      if not signal_owned_daemon(daemon_pid,daemon_initial,binary,root/"daemon",signal.SIGKILL):result["daemonSignalFailed"]=True
      end=time.monotonic()+3
      while time.monotonic()<end and not process_gone(daemon_pid,daemon_initial):time.sleep(.08)
  if daemon_pid is not None:result["knownDaemonGoneFinally"]=process_gone(daemon_pid,daemon_initial)
  # Last resort only: an exactly matched same-image, same-fixture daemon missed by board.
  # Never signal unknown role, different executable, environment, user, or reused PID.
  for pid in owned_pids(binary):
   own=proc_info(pid,binary,root/"daemon",True)
   if not own:continue
   if not signal_owned_daemon(pid,own,binary,root/"daemon",signal.SIGTERM):result["daemonSignalFailed"]=True;continue
   result.setdefault("finalFallback",[]).append({"pid":pid,"signal":"SIGTERM"})
   end=time.monotonic()+3
   while time.monotonic()<end and not process_gone(pid,own):time.sleep(.08)
   if not process_gone(pid,own):
    same=proc_info(pid,binary,root/"daemon",True)
    if same and same["start"]==own["start"]:
     if not signal_owned_daemon(pid,own,binary,root/"daemon",signal.SIGKILL):result["daemonSignalFailed"]=True;continue
     result["finalFallback"].append({"pid":pid,"signal":"SIGKILL"})
     end=time.monotonic()+3
     while time.monotonic()<end and not process_gone(pid,own):time.sleep(.08)
  result["ownedProcessesFinally"]=owned_pids(binary)
  try:ordinary_absent();result["ordinaryProfileAbsent"]=True
  except RuntimeError:result["ordinaryProfileAbsent"]=False;result["status"]="failed"
  server.close()
 return result

result={"source":H,"tree":T,"witness":env0["GITHUB_SHA"],"run":env0["GITHUB_RUN_ID"],"attempt":env0["GITHUB_RUN_ATTEMPT"],"scope":"official-runtime-standalone-daemon-discriminator-not-desktop-acceptance","runtimeVersion":"19.8.14","runtimeSha":expected_sha,"cases":[],"status":"diagnostic-failed"}
try:
 for mode in ["auto","off"]:
  result["cases"].append(run_case(mode))
 if len(result["cases"])==2 and all(c["status"]=="completed" and not c["ownedProcessesFinally"] and not c.get("finalFallback") and c["ordinaryProfileAbsent"] is True and c["providerConnections"]==0 and c["providerRequests"]==0 and len(c["sessions"])==2 and all(s["normalShutdownReceipt"] and s["exitCode"]==0 and s["processGone"] and s["inputDelta"]==30 and s["finalDelivered"]==31 and s["submitted"]==0 for s in c["sessions"]) for c in result["cases"]):
  auto,off=result["cases"]
  daemons=[b["daemon"] for b in auto["boards"] if b["daemon"]]
  causal=(auto["predictWhileDraftLive"] and auto["predictAfterNormalSessionExits"] and daemons and len({d["pid"] for d in daemons})==1 and auto["ownedProcessesAfterV6Bound"]==[daemons[-1]["pid"]] and auto["cleanup"]==[{"kind":"predict-unit-stop","exitCode":0,"exactUnit":True,"terminalState":True}] and not auto["ownedProcessesFinal"] and not any(u["kind"]=="predict" for b in off["boards"] for u in b["units"]) and not off["predictWhileDraftLive"] and not off["predictAfterNormalSessionExits"] and not off["ownedProcessesAfterV6Bound"] and not off["cleanup"] and not off["ownedProcessesFinal"])
  result["status"]="diagnostic-completed";result["outcome"]="predict-daemon-cleanup-discriminated" if causal else "not-causally-confirmed"
except Exception as e:result["failureCode"]=str(e) if isinstance(e,RuntimeError) and re.fullmatch(r"[a-zA-Z0-9-]+",str(e)) else type(e).__name__
finally:
 write(outdir/"daemon-proof-result.json",json.dumps(result,indent=2))
 print("Official OMP standalone daemon discriminator: "+result["status"]+" "+result.get("outcome",""))
sys.exit(0 if result["status"]=="diagnostic-completed" else 1)
