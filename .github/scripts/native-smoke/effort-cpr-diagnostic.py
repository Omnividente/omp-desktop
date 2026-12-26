#!/usr/bin/env python3
"""One-shot diagnostic, not Desktop acceptance. Actual official .14 PTY + stock
xterm 6.0.0 parser, no typed user input and no product/runtime source changes."""
import base64,errno,fcntl,hashlib,json,os,pty,re,select,signal,socket,stat,struct,subprocess,sys,tempfile,termios,time
from pathlib import Path

H="6f5220c8e13e5cbf0059417c350d8bb72bb5079b"
T="a3df1366c82421c611a12472688a9bb536875365"
BR="refs/heads/dot/proof-live-effort-cpr-causal-h5-once"
RUNTIME_SHA="91383cac9bee60ff5c4c8434a4121766828c4b1e2639c5ef4e0a85637c6a725a"
XTERM_INTEGRITY="TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg=="
CODES=re.compile(r"^[a-z-]+$")


def check(ok,code):
    if not ok: raise RuntimeError(code)


def git(*args):
    return subprocess.check_output(["git",*args],stderr=subprocess.DEVNULL,timeout=10).decode().strip()


def sha_file(p,algorithm="sha256"):
    h=hashlib.new(algorithm)
    with open(p,"rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""):h.update(b)
    return h


def write_owned(p, value):
    with open(p,"x",encoding="utf-8") as f:f.write(value)
    os.chmod(p,0o600)


def ms():
    return time.monotonic_ns()//1_000_000


def ordinary_absent(ordinary):
    for name in (".omp",".codex"):
        try:(ordinary/name).lstat()
        except FileNotFoundError:continue
        raise RuntimeError("ordinary-profile-present")


def exact_pids(binary):
    found=[]
    for p in Path("/proc").iterdir():
        if not p.name.isdigit():continue
        try:
            if os.readlink(p/"exe")==str(binary):found.append(int(p.name))
        except OSError:pass
    return sorted(found)


def proc_identity(pid,binary,root,worker=False):
    p=Path("/proc")/str(pid)
    try:
        if p.stat().st_uid!=os.getuid() or os.readlink(p/"exe")!=str(binary):return None
        values=dict(x.split(b"=",1) for x in (p/"environ").read_bytes().split(b"\0") if b"=" in x)
        if any(values.get(k)!=os.fsencode(root/v) for k,v in [(b"HOME","home"),(b"PI_CODING_AGENT_DIR","home/.omp/agent"),(b"OMP_DAEMON_DIR","daemon")]):return None
        st=(p/"stat").read_text().rsplit(")",1)[1].split()
        if worker:
            args=[x for x in (p/"cmdline").read_bytes().split(b"\0") if x]
            if not (b"__omp_worker_daemon" in args or (p/"comm").read_text().strip()=="omp daemon" or args==[b"omp daemon"]):return None
        return int(st[19])
    except (OSError,ValueError,IndexError):return None


class Child:
    def __init__(self,binary,args,cwd,env):
        self.pid,self.fd=pty.fork()
        if self.pid==0:
            try:
                os.chdir(cwd)
                fcntl.ioctl(0,termios.TIOCSWINSZ,struct.pack("HHHH",42,120,0,0))
                os.execve(binary,[str(binary),*args],env)
            except BaseException:os._exit(127)
        os.set_blocking(self.fd,False)
        self.done=False;self.status=None;self.closed=False;self.eof=False

    def alive(self):
        if self.done:return False
        p,s=os.waitpid(self.pid,os.WNOHANG)
        if not p:return True
        self.done=True;self.status=os.waitstatus_to_exitcode(s)
        return False

    def read(self):
        if self.eof:return None
        try:
            data=os.read(self.fd,32768)
            if not data:self.eof=True;return None
            return data
        except BlockingIOError:return None
        except OSError as err:
            if err.errno==errno.EIO:self.eof=True;return None
            raise

    def send(self,data):
        end=ms()+3000;left=memoryview(data)
        while left:
            check(ms()<end and self.alive(),"pty-write-timeout")
            try:
                n=os.write(self.fd,left);check(n>0,"pty-write-zero");left=left[n:]
            except BlockingIOError:select.select([], [self.fd], [], .03)

    def stop(self):
        if not self.alive():return
        # The un-reaped direct child PID cannot be reused until this parent reaps it.
        for sig in (signal.SIGTERM,signal.SIGKILL):
            try:os.kill(self.pid,sig)
            except ProcessLookupError:pass
            end=ms()+3000
            while ms()<end:
                if not self.alive():return
                time.sleep(.04)
        raise RuntimeError("owned-session-stop")

    def close(self):
        if not self.closed:os.close(self.fd);self.closed=True


class Relay:
    def __init__(self,node_script,xterm_lib,delay_ordinal,env):
        self.p=subprocess.Popen(["node",str(node_script),str(xterm_lib),str(delay_ordinal)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env)
        os.set_blocking(self.p.stdout.fileno(),False)
        self.buf=b"";self.sent=0;self.parsed=0;self.replies=0;self.ready=False;self.bytes=0
        self.delay_ordinal=delay_ordinal;self.queries=[];self.last_activity=ms()
        try:
            end=ms()+5000
            while ms()<end and not self.ready:
                self.read(None,None)
                time.sleep(.01)
            check(self.ready,"xterm-ready-timeout")
        except BaseException:
            self.force_stop();raise

    def output(self,data):
        check(self.p.poll() is None and 0<len(data)<=32768,"xterm-output")
        self.sent+=1;self.bytes+=len(data);check(self.sent<=4096 and self.bytes<=4194304,"xterm-output-limit")
        record={"kind":"output","ordinal":self.sent,"data":base64.b64encode(data).decode()}
        self.p.stdin.write((json.dumps(record,separators=(",",":"))+"\n").encode());self.p.stdin.flush()
        self.last_activity=ms()

    def read(self,child,before_reply):
        while True:
            try:data=os.read(self.p.stdout.fileno(),65536)
            except BlockingIOError:break
            if not data:break
            self.buf+=data;check(len(self.buf)<=196608,"xterm-receipt-limit")
            while b"\n" in self.buf:
                line,self.buf=self.buf.split(b"\n",1)
                check(len(line)<=8192,"xterm-receipt-line")
                v=json.loads(line);kind=v.get("kind")
                self.last_activity=ms()
                if kind=="ready":
                    check(not self.ready and v=={"kind":"ready","version":"6.0.0","cols":120,"rows":42,"delayOrdinal":self.delay_ordinal},"xterm-ready")
                    self.ready=True
                elif kind=="fatal":raise RuntimeError("xterm-fatal")
                elif kind=="parsed":
                    check(v.get("ordinal")==self.parsed+1 and v["ordinal"]<=self.sent,"xterm-parsed-order");self.parsed+=1
                elif kind=="query":
                    check(child is not None and type(v.get("ordinal")) is int and v["ordinal"]==len(self.queries)+1 and v["ordinal"]<=12 and type(v.get("row")) is int and 1<=v["row"]<=42 and type(v.get("col")) is int and 1<=v["col"]<=120 and v.get("delayed") is (v["ordinal"]==self.delay_ordinal),"cpr-query")
                    check(not self.queries or "writtenMs" in self.queries[-1],"cpr-overlap")
                    self.queries.append({k:v[k] for k in ("ordinal","row","col","delayed")}|{"querySeenMs":ms()})
                elif kind=="reply":
                    check(child is not None and v.get("ordinal")==self.replies+1 and v["ordinal"]<=256,"xterm-reply-order")
                    raw=base64.b64decode(v["data"],validate=True)
                    check(0<len(raw)<=4096 and base64.b64encode(raw).decode()==v["data"],"xterm-reply-shape")
                    cpr=v.get("cpr")
                    if cpr is not None:
                        check(self.queries and "writtenMs" not in self.queries[-1],"cpr-unpaired")
                        q=self.queries[-1]
                        check(all(cpr.get(k)==q[k] for k in ("ordinal","row","col","delayed")) and type(cpr.get("elapsedMs")) is int and 0<=cpr["elapsedMs"]<=5000 and raw==f"\x1b[{q['row']};{q['col']}R".encode(),"cpr-correspondence")
                        if q["delayed"]:before_reply(q)
                        q["parserDelayMs"]=cpr["elapsedMs"]
                        child.send(raw);q["writtenMs"]=ms()
                        q["observedTransportMs"]=q["writtenMs"]-q["querySeenMs"]
                    else:
                        check(re.fullmatch(rb"\x1b\[\d{1,5};\d{1,5}R",raw) is None,"unpaired-cpr-bytes")
                        child.send(raw)
                    self.replies+=1
                else:raise RuntimeError("xterm-receipt-kind")

    def finish(self):
        check(self.parsed==self.sent and not self.buf,"xterm-output-pending")
        self.p.stdin.close();self.p.wait(timeout=8)
        check(self.p.returncode==0,"xterm-exit")

    def force_stop(self):
        if self.p.poll() is None:
            self.p.terminate()
            try:self.p.wait(timeout=3)
            except subprocess.TimeoutExpired:self.p.kill();self.p.wait(timeout=3)


class ObserverLedger:
    """All complete observer rows must remain append-only, authorized and
    immutable in identity/state. The private observer emits bounded synthetic
    rows only; no latest-row shortcut can hide a transient mutation."""
    KEYS={"pid","id","homeMatch","modelMatch","reserved","draft","effective","headerDigest","entriesDigest","messages","input","rawEvents","submitted","beforeTurns","turns","tools","responses","shutdown","error"}
    ZERO=("messages","submitted","beforeTurns","turns","tools","responses")
    STAGES={"not-requested":0,"requested":1,"complete":2}

    def __init__(self):
        self.complete=[]
        self.raw_prefix=b""
        self.rows=[]
        self.file_identity=None
        self.shutdown_index=None
        self.shutdown_events=None

    def authorize_shutdown(self,expected):
        check(self.rows and self.rows[-1]==expected and expected["shutdown"]=="not-requested" and self.shutdown_index is None,"observer-shutdown-authority")
        self.shutdown_index=len(self.rows)
        self.shutdown_events=list(expected["rawEvents"])

    def validate(self,raw,pid,allowed_event=None,final=False,boundary=False):
        check(isinstance(raw,bytes) and len(raw)<=131072,"observer-file-limit")
        check(raw.startswith(self.raw_prefix),"observer-raw-prefix")
        if final:check(raw.endswith(b"\n"),"observer-final-partial")
        if boundary:check(not raw or raw.endswith(b"\n"),"observer-boundary-partial")
        complete=raw.split(b"\n")[:-1]
        # The observer stops emitting at 120; reject saturation, not only
        # overflow, because a silent full ledger cannot prove later state.
        check(len(complete)<120 and len(complete)>=len(self.complete) and complete[:len(self.complete)]==self.complete,"observer-append-only")
        if not complete:
            check(not final,"observer-final-empty")
            self.raw_prefix=raw
            return None
        if allowed_event is not None:
            check(isinstance(allowed_event,dict) and set(allowed_event)=={"seq","kind","row","col"} and allowed_event["seq"]==1 and allowed_event["kind"]=="cpr-shape" and type(allowed_event["row"]) is int and 1<=allowed_event["row"]<=42 and type(allowed_event["col"]) is int and 1<=allowed_event["col"]<=120,"observer-allowed-event")
        rows=[]
        def unique(pairs):
            value=dict(pairs);check(len(value)==len(pairs),"observer-duplicate-key");return value
        for i,line in enumerate(complete):
            v=json.loads(line,object_pairs_hook=unique)
            check(isinstance(v,dict) and set(v)==self.KEYS and v["error"] is None and type(v["pid"]) is int and v["pid"]==pid and isinstance(v["id"],str) and 1<=len(v["id"])<=128 and v["homeMatch"] is True and v["modelMatch"] is True and v["reserved"] is True and v["draft"]=="empty" and v["effective"]=="xhigh" and all(type(v[k]) is int and v[k]==0 for k in self.ZERO),"observer-row-state")
            check(all(isinstance(v[k],str) and re.fullmatch(r"[a-f0-9]{64}",v[k]) for k in ("headerDigest","entriesDigest")) and type(v["input"]) is int and 0<=v["input"]<=1 and isinstance(v["rawEvents"],list) and len(v["rawEvents"])==v["input"] and (v["rawEvents"]==[] or allowed_event is not None and v["rawEvents"]==[allowed_event]) and v["shutdown"] in self.STAGES,"observer-row-shape")
            if v["rawEvents"]:
                event=v["rawEvents"][0]
                check(isinstance(event,dict) and set(event)=={"seq","kind","row","col"} and type(event["seq"]) is int and event["seq"]==1 and event["kind"]=="cpr-shape" and type(event["row"]) is int and type(event["col"]) is int,"observer-event-shape")
            if i==0:
                check(v["input"]==0 and v["shutdown"]=="not-requested","observer-initial-row")
            else:
                first,prev=rows[0],rows[-1]
                check(all(v[k]==first[k] for k in ("pid","id","headerDigest","entriesDigest")),"observer-row-identity")
                check(v["input"]>=prev["input"] and v["rawEvents"][:prev["input"]]==prev["rawEvents"],"observer-input-regression")
                check(0<=self.STAGES[v["shutdown"]]-self.STAGES[prev["shutdown"]]<=1,"observer-shutdown-transition")
            if self.shutdown_index is None or i<self.shutdown_index:
                check(v["shutdown"]=="not-requested","observer-unrequested-shutdown")
            else:
                check(v["rawEvents"]==self.shutdown_events,"observer-shutdown-input")
            rows.append(v)
        if final:
            check(self.shutdown_index is not None and rows[-1]["shutdown"]=="complete","observer-final-shutdown")
        self.complete=complete;self.raw_prefix=raw;self.rows=rows
        return rows[-1]

    def read(self,path,pid,allowed_event=None,final=False,boundary=False):
        try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        except FileNotFoundError:
            check(self.file_identity is None and not self.complete and not final,"observer-file-disappeared")
            return None
        with os.fdopen(fd,"rb") as f:
            s=os.fstat(f.fileno())
            check(stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_size<=131072,"observer-file")
            identity=(s.st_dev,s.st_ino)
            check(self.file_identity is None or identity==self.file_identity,"observer-file-replaced")
            raw=f.read(131073)
        v=self.validate(raw,pid,allowed_event,final,boundary)
        self.file_identity=identity
        return v

    def receipt(self):
        return {"rowCount":len(self.rows),"sha256":hashlib.sha256(b"\n".join(self.complete)+b"\n").hexdigest(),"appendOnly":True,"allRowsValidated":True,"shutdownIndex":self.shutdown_index,"shutdownEvents":self.shutdown_events,"rows":self.rows}


OBSERVER="\nimport {appendFileSync,readFileSync,existsSync,unlinkSync,realpathSync,lstatSync} from \"node:fs\"\nimport {join} from \"node:path\"\nimport {homedir} from \"node:os\"\nimport {createHash} from \"node:crypto\"\nconst f=FIXTURE\nexport default function(pi){\n let c,timer,unsub,previous=\"\",n=0,input=0,submitted=0,beforeTurns=0,turns=0,tools=0,responses=0,shutdown=\"not-requested\",error=null\n const rawEvents=[],out=join(f.control,\"observer-\"+process.pid+\".jsonl\")\n const active=x=>x?.agent?.kind===\"main\"&&x.mode===\"tui\"&&realpathSync(x.cwd)===f.workspace\n const digest=x=>createHash(\"sha256\").update(JSON.stringify(x)).digest(\"hex\")\n function emit(){\n  if(!active(c)||n>=120)return\n  try{\n   const sm=c.sessionManager,m=c.models.current(),ed=c.ui.getEditorText(),p=sm.getSessionFile(),entries=sm.getEntries()\n   if(!m||!p)return\n   if(entries.length>128||rawEvents.length>12)throw Error()\n   const row={pid:process.pid,id:sm.getSessionId(),homeMatch:realpathSync(homedir())===f.home,modelMatch:m.provider+\"/\"+m.id===\"fixture-local/gpt-5.3-codex\",reserved:!existsSync(p)&&p.startsWith(f.sessions+\"/\"),draft:ed===\"\"?\"empty\":\"other\",effective:pi.getThinkingLevel()??null,headerDigest:digest(sm.getHeader()),entriesDigest:digest(entries),messages:entries.filter(e=>e.type===\"message\").length,input,rawEvents,submitted,beforeTurns,turns,tools,responses,shutdown,error}\n   const sig=JSON.stringify(row)\n   if(sig!==previous){previous=sig;n++;appendFileSync(out,sig+\"\\n\",{mode:0o600})}\n  }catch{if(n++<120)appendFileSync(out,JSON.stringify({error:\"observer-api\",pid:process.pid})+\"\\n\")}\n }\n function tick(){\n  emit();if(!active(c)||shutdown!==\"not-requested\")return\n  const marker=join(f.control,\"shutdown-\"+process.pid+\".json\")\n  if(!existsSync(marker))return\n  try{\n   const st=lstatSync(marker),v=JSON.parse(readFileSync(marker,\"utf8\"))\n   if(!st.isFile()||st.size>256||JSON.stringify(v)!==JSON.stringify({pid:process.pid,id:c.sessionManager.getSessionId(),action:\"stop\"})||!c.isIdle()||c.hasPendingMessages()||c.ui.getEditorText()!==\"\")throw Error()\n   unlinkSync(marker);shutdown=\"requested\";emit();c.shutdown()\n  }catch{error=\"shutdown-marker\";emit()}\n }\n pi.on(\"session_start\",(_e,x)=>{\n  if(!active(x))return;c=x\n  unsub=c.ui.onTerminalInput(data=>{\n   input++\n   const q=typeof data===\"string\"&&/^\\x1b\\[(\\d{1,5});(\\d{1,5})R$/.exec(data)\n   if(rawEvents.length<12)rawEvents.push(q?{seq:input,kind:\"cpr-shape\",row:Number(q[1]),col:Number(q[2])}:{seq:input,kind:\"other\"})\n   else error=\"input-limit\"\n   emit();return undefined\n  })\n  timer=c.setInterval(tick,60);emit()\n })\n pi.on(\"input\",(_e,x)=>{if(active(x)){submitted++;emit();return {handled:true}}})\n pi.on(\"before_agent_start\",(_e,x)=>{if(active(x)){beforeTurns++;emit()}})\n pi.on(\"agent_start\",(_e,x)=>{if(active(x)){turns++;emit()}})\n pi.on(\"tool_execution_start\",(_e,x)=>{if(active(x)){tools++;emit()}})\n pi.on(\"after_provider_response\",(_e,x)=>{if(active(x)){responses++;emit()}})\n pi.on(\"session_shutdown\",(_e,x)=>{if(active(x)){c=x;if(shutdown!==\"requested\")error=\"unexpected-shutdown\";shutdown=\"complete\";emit();unsub?.();if(timer!==undefined)c.clearTimer(timer)}})\n}\n"

def run_case(mode,target,temp,src,xterm_lib,node_script,checkpoint):
    result={"mode":mode,"targetOrdinal":target,"phase":"fixture","status":"running","providerConnections":0,"providerRequests":0,"cleanup":"not-started"}
    checkpoint(result)
    root=Path(tempfile.mkdtemp(prefix="omp-cpr-causal-",dir=temp)).resolve()
    check(root.parent==temp,"fixture-root");os.chmod(root,0o700)
    binary=root/"omp";os.link(src,binary);check(binary.stat().st_ino==src.stat().st_ino and not exact_pids(binary),"fixture-binary")
    for n in ("workspace","daemon","home","tmp","config","data","cache","codex","control"):(root/n).mkdir(mode=0o700)
    agent=root/"home/.omp/agent";sessions=agent/"sessions";sessions.mkdir(parents=True,mode=0o700)
    (agent/"extensions").mkdir(mode=0o700);(agent/"terminal-sessions").mkdir(mode=0o700)
    sdir=sessions/"owned-session";sdir.mkdir(mode=0o700)
    server=socket.socket();server.bind(("127.0.0.1",0));server.listen(8);server.setblocking(False)
    port=server.getsockname()[1]
    env={k:os.environ[k] for k in ("USER","LOGNAME") if k in os.environ}
    env.update({"PATH":"/usr/bin:/bin","HOME":str(root/"home"),"TEMP":str(root/"tmp"),"TMP":str(root/"tmp"),"TMPDIR":str(root/"tmp"),"OMP_EXECUTABLE":str(binary),"PI_CODING_AGENT_DIR":str(agent),"CODEX_HOME":str(root/"codex"),"HTTP_PROXY":"http://127.0.0.1:1","HTTPS_PROXY":"http://127.0.0.1:1","ALL_PROXY":"http://127.0.0.1:1","NO_PROXY":"127.0.0.1,localhost","OMP_OFFLINE":"1","OMP_SKIP_SETUP":"1","OMP_DAEMON_DIR":str(root/"daemon"),"OMP_DAEMON_IDLE_GRACE_MS":"1000","PI_NO_TITLE":"1","OTEL_SDK_DISABLED":"true","AWS_EC2_METADATA_DISABLED":"true","GIT_CONFIG_NOSYSTEM":"1","GIT_TERMINAL_PROMPT":"0","NO_UPDATE_NOTIFIER":"1","XDG_CONFIG_HOME":str(root/"config"),"XDG_DATA_HOME":str(root/"data"),"XDG_CACHE_HOME":str(root/"cache"),"XDG_RUNTIME_DIR":str(root/"tmp"),"LANG":"C.UTF-8","TERM":"xterm-256color","COLORTERM":"truecolor","TERM_PROGRAM":"OMP Desktop"})
    cfg={"enabledModels":["fixture-local/gpt-5.3-codex"],"modelRoles":{"default":"fixture-local/gpt-5.3-codex"},"defaultThinkingLevel":"xhigh","models":{"offline":True},"startup":{"checkUpdate":False,"quiet":True},"update":{"auto":False},"marketplace":{"autoUpdate":"off"},"compaction":{"enabled":False},"autoResume":False,"statusLine":{"compactThinkingLevel":False},"spelling":{"autocomplete":"off"}}
    write_owned(agent/"config.yml",json.dumps(cfg)+"\n")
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
    write_owned(agent/"models.yml",model)
    f={"workspace":str(root/"workspace"),"home":str(root/"home"),"sessions":str(sessions),"control":str(root/"control")}
    observer=OBSERVER.replace("FIXTURE",json.dumps(f))
    write_owned(agent/"extensions/probe.ts",observer)
    profile={p:sha_file(p).hexdigest() for p in (agent/"config.yml",agent/"models.yml",agent/"extensions/probe.ts")}
    child=None;relay=None;initial=None;before_late=None;late_at=None;identity=None
    ledger=ObserverLedger()
    def snapshot(final=False,boundary=False):
        if child is None:return None
        allowed=None
        # Only the actual one-shot matched late query that was sent after a
        # zero-input attached observer snapshot may authorize that exact event.
        if mode=="delayed" and relay is not None and before_late is not None and before_late["input"]==0:
            matched=[q for q in relay.queries if q["delayed"] and q["ordinal"]==target and "writtenMs" in q and q.get("parserDelayMs",0)>=800 and q.get("observedTransportMs",0)>=800]
            if len(matched)==1:
                q=matched[0]
                allowed={"seq":1,"kind":"cpr-shape","row":q["row"],"col":q["col"]}
        return ledger.read(root/"control"/f"observer-{child.pid}.jsonl",child.pid,allowed,final,boundary)
    def before_reply(q):
        nonlocal before_late,late_at
        check(mode=="delayed" and q["ordinal"]==target and before_late is None,"late-query-once")
        check(identity is not None and proc_identity(child.pid,binary,root)==identity,"late-session-owner")
        before_late=snapshot(boundary=True)
        late_at=ms()
        result["beforeDelayedReply"]=None if before_late is None else summary(before_late)
        checkpoint(result)
        # Send only the actual parser reply, even if the observer has not
        # attached yet. The evidence then fails closed on that missing guard.
    def summary(v):
        return {k:v[k] for k in ("pid","id","homeMatch","modelMatch","reserved","draft","effective","headerDigest","entriesDigest","messages","input","rawEvents","submitted","beforeTurns","turns","tools","responses","shutdown")}
    def pump():
        if child is not None and relay is not None:
            for _ in range(32):
                data=child.read()
                if data is None:break
                relay.output(data)
            relay.read(child,before_reply)
        while True:
            try:con,_=server.accept()
            except BlockingIOError:break
            result["providerConnections"]+=1
            try:
                con.settimeout(.1)
                if con.recv(2048):result["providerRequests"]+=1
                con.sendall(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            except OSError:pass
            con.close()
    def wait_for(pred,seconds,code):
        end=ms()+seconds*1000
        while ms()<end:
            pump();answer=pred()
            if answer:return answer
            if child is not None and not child.alive():raise RuntimeError("session-exited-before-proof")
            time.sleep(.015)
        raise RuntimeError(code)
    try:
        result["phase"]="version"
        versions=subprocess.run([str(binary),"--version"],env=env,cwd=root/"workspace",capture_output=True,timeout=10)
        check(versions.returncode==0 and versions.stdout==b"omp/19.8.14\n" and not versions.stderr,"runtime-version")
        result["runtimeVersion"]="19.8.14"
        result["phase"]="launch"
        relay=Relay(node_script,xterm_lib,target,{"PATH":os.environ["PATH"],"HOME":str(root/"home"),"LANG":"C.UTF-8"})
        child=Child(str(binary),["--cwd",str(root/"workspace"),"--session-dir",str(sdir)],str(root),env)
        identity=wait_for(lambda:proc_identity(child.pid,binary,root),10,"session-exe")
        result["pid"]=child.pid;result["exactOwnedProcess"]=True
        initial=wait_for(snapshot,30,"session-observer")
        result["initial"]=summary(initial)
        result["phase"]="protocol-settle"
        def settled():
            v=snapshot()
            return v if v and relay.queries and all("writtenMs" in q for q in relay.queries) and relay.parsed==relay.sent and ms()-relay.last_activity>=1200 and (mode=="prompt" or before_late is not None or any(q["delayed"] for q in relay.queries)) else None
        final=wait_for(settled,20,"terminal-settle")
        result["queries"]=[dict(q) for q in relay.queries];result["automaticReplies"]=relay.replies;result["final"]=summary(final)
        settled_query_count=len(relay.queries)
        check(proc_identity(child.pid,binary,root)==identity and final["id"]==initial["id"] and final["shutdown"]=="not-requested","session-owner")
        check(all(q["parserDelayMs"]<500 and q["observedTransportMs"]<500 for q in relay.queries if not q["delayed"]),"prompt-reply-late")
        if mode=="prompt":
            check(initial["input"]==final["input"]==0 and not final["rawEvents"] and initial["headerDigest"]==final["headerDigest"] and initial["entriesDigest"]==final["entriesDigest"] and not any(q["delayed"] for q in relay.queries),"prompt-observer")
        else:
            delayed=[q for q in relay.queries if q["delayed"]]
            check(len(delayed)==1 and delayed[0]["ordinal"]==target and delayed[0]["parserDelayMs"]>=800 and delayed[0]["observedTransportMs"]>=800,"delayed-query")
            q=delayed[0]
            check(before_late is not None and before_late["id"]==final["id"] and before_late["input"]==0 and before_late["rawEvents"]==[] and late_at<=q["writtenMs"],"before-delayed-observer")
            check(final["input"]==1 and final["rawEvents"]==[{"seq":1,"kind":"cpr-shape","row":q["row"],"col":q["col"]}] and before_late["headerDigest"]==final["headerDigest"] and before_late["entriesDigest"]==final["entriesDigest"],"delayed-observer")
        result["phase"]="shutdown"
        checkpoint(result)
        pre_shutdown=snapshot(boundary=True)
        check(pre_shutdown==final,"observer-before-shutdown")
        ledger.authorize_shutdown(pre_shutdown)
        marker=root/"control"/f"shutdown-{child.pid}.json"
        write_owned(marker,json.dumps({"pid":child.pid,"id":final["id"],"action":"stop"},separators=(",",":")))
        complete=wait_for(lambda:(v if (v:=snapshot()) and v["shutdown"]=="complete" else None),12,"shutdown-observer")
        check(not marker.exists() and complete["input"]==final["input"] and complete["rawEvents"]==final["rawEvents"] and all(complete[k]==final[k] for k in ("pid","id","headerDigest","entriesDigest","effective","draft","messages")),"shutdown-ledger")
        result["shutdownReceipt"]=summary(complete)
        end=ms()+12000
        while child.alive() and ms()<end:pump();time.sleep(.03)
        check(not child.alive() and child.status==0,"session-normal-exit")
        # Drain residual output after normal exit; any late auto-reply cannot
        # be delivered to an exited process and fails rather than being ignored.
        end=ms()+5000
        while (not child.eof or relay.parsed!=relay.sent) and ms()<end:
            pump();time.sleep(.01)
        check(child.eof and len(relay.queries)==settled_query_count,"shutdown-query-continuity")
        relay.finish()
        complete_after_exit=snapshot(final=True)
        check(complete_after_exit==complete,"observer-final-readback")
        result["shutdownReceipt"]=summary(complete_after_exit)
        result["observerLedger"]=ledger.receipt()
        end=ms()+6000
        while exact_pids(binary) and ms()<end:time.sleep(.04)
        check(not exact_pids(binary),"owned-image-remains")
        check(all(sha_file(p).hexdigest()==v for p,v in profile.items()),"profile-mutated")
        check(not any(p.is_file() or p.is_symlink() for p in sessions.rglob("*")),"session-file-created")
        pump_provider=server
        try:unexpected,_=pump_provider.accept();unexpected.close();result["providerConnections"]+=1
        except BlockingIOError:pass
        check(result["providerConnections"]==result["providerRequests"]==0,"provider-call")
        result["phase"]="complete";result["cleanup"]="natural-zero";result["status"]="passed"
    except Exception as err:
        code=str(err)
        result["status"]="failed";result["code"]=code if CODES.fullmatch(code) else "diagnostic-error"
        if relay is not None:result["queries"]=relay.queries;result["automaticReplies"]=relay.replies
        try:
            v=snapshot()
            if v:result["last"]=summary(v)
        except Exception:pass
        result["validatedObserverRows"]=len(ledger.rows)
    finally:
        if relay is not None:relay.force_stop()
        if child is not None:
            if child.alive():
                result["directChildFallback"]=True
                try:child.stop()
                except Exception:result["cleanup"]="failed"
            child.close()
        # The experiment deliberately disables unrelated spelling predictor.
        # An unexpected remaining worker is never a PASS; only a verified exact
        # owned worker with PIDFD may be stopped as failure cleanup.
        for pid in exact_pids(binary):
            identity=proc_identity(pid,binary,root,True)
            if identity is None:result["cleanup"]="failed";continue
            try:
                fd=os.pidfd_open(pid,0)
                try:
                    if proc_identity(pid,binary,root,True)==identity:
                        signal.pidfd_send_signal(fd,signal.SIGTERM,None,0)
                        time.sleep(.15)
                        if proc_identity(pid,binary,root,True)==identity:signal.pidfd_send_signal(fd,signal.SIGKILL,None,0)
                        result["workerFallback"]=True
                finally:os.close(fd)
            except OSError:result["cleanup"]="failed"
        result["exactImageRemaining"]=len(exact_pids(binary))
        if result["exactImageRemaining"] or result.get("directChildFallback") or result.get("workerFallback") or result["cleanup"]!="natural-zero":result["status"]="failed"
        server.close();checkpoint(result)
    return result


def main():
    e=os.environ
    check(sys.platform=="linux" and e.get("GITHUB_ACTIONS")=="true" and e.get("RUNNER_ENVIRONMENT")=="github-hosted" and e.get("RUNNER_ARCH")=="X64" and e.get("RUNNER_OS")=="Linux" and e.get("GITHUB_REPOSITORY")=="Omnividente/omp-desktop" and e.get("GITHUB_EVENT_NAME")=="push" and e.get("GITHUB_REF")==BR and e.get("GITHUB_RUN_ATTEMPT")=="1","hosted-only")
    check(git("rev-parse","HEAD")==e["GITHUB_SHA"] and git("show","-s","--format=%P","HEAD")==H and git("rev-parse",H+"^{tree}")==T and git("rev-parse","FETCH_HEAD^{commit}")==H,"revision")
    temp=Path(e["RUNNER_TEMP"]).resolve(strict=True);ordinary=Path(e["HOME"]).resolve(strict=True)
    ordinary_absent(ordinary)
    src=temp/"omp";tgz=temp/"xterm-6.0.0.tgz";lib=temp/"omp-cpr-xterm/package/lib/xterm.js";node_script=Path(".github/scripts/native-smoke/effort-cpr-xterm.cjs").resolve(strict=True)
    check(src.is_file() and src.stat().st_size==388647440 and sha_file(src).hexdigest()==RUNTIME_SHA and base64.b64encode(sha_file(tgz,"sha512").digest()).decode()==XTERM_INTEGRITY and lib.is_file(),"pinned-assets")
    out=temp/"effort-cpr-causal";out.mkdir(mode=0o700)
    receipt={"source":H,"tree":T,"witness":e["GITHUB_SHA"],"run":e["GITHUB_RUN_ID"],"attempt":e["GITHUB_RUN_ATTEMPT"],"runtimeSha":RUNTIME_SHA,"xtermVersion":"6.0.0","xtermIntegrity":XTERM_INTEGRITY,"status":"running","cases":[]}
    def save(): (out/"cpr-result.json").write_text(json.dumps(receipt,indent=2))
    def case_checkpoint(v):
        if receipt["cases"] and receipt["cases"][-1]["mode"]==v["mode"]:receipt["cases"][-1]=v
        else:receipt["cases"].append(v)
        save()
    save()
    first=run_case("prompt",0,temp,src,lib,node_script,case_checkpoint)
    if first["status"]=="passed" and first.get("queries"):
        target=first["queries"][-1]["ordinal"]
        second=run_case("delayed",target,temp,src,lib,node_script,case_checkpoint)
        prompt_queries=[(q["ordinal"],q["row"],q["col"]) for q in first["queries"]]
        delayed_queries=[(q["ordinal"],q["row"],q["col"]) for q in second.get("queries",[])]
        receipt["sameQuerySequence"]=prompt_queries==delayed_queries
        receipt["status"]="passed" if second["status"]=="passed" and receipt["sameQuerySequence"] else "failed"
    else:receipt["status"]="failed"
    ordinary_absent(ordinary);receipt["ordinaryProfileAbsent"]=True;save()
    print("Native CPR diagnostic:",receipt["status"])
    return 0 if receipt["status"]=="passed" else 1


if __name__=="__main__":sys.exit(main())
