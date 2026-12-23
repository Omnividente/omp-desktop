# Enumerate only the owned synthetic app via AT-SPI. Emit a bounded Boolean.
import sys, json
def no_orphan_while_closed(nodes,paths,message):
 return not any((label in paths or label==message or
          (kind in ("push button","toggle button","push button menu") and label=="Show in explorer"))
         for kind,label in nodes)
if sys.argv[1:]==["--self-test"]:
 fixture=[("push button","Show in explorer: /synthetic/project"),("text","Some history could not be read: 5")]
 assert no_orphan_while_closed(fixture,["w000.jsonl"],"synthetic error")
 assert not no_orphan_while_closed(fixture+[("push button","Show in explorer")],["w000.jsonl"],"synthetic error")
 assert not no_orphan_while_closed(fixture+[("label","w000.jsonl")],["w000.jsonl"],"synthetic error")
 assert not no_orphan_while_closed(fixture+[("label","synthetic error")],["w000.jsonl"],"synthetic error")
 print("4 closed-AX controls passed")
 sys.exit(0)
import gi
gi.require_version("Atspi","2.0")
from gi.repository import Atspi
pid=int(sys.argv[1]); request=json.loads(sys.argv[2]);paths=request["paths"];opened=request["open"]
assert pid>0 and isinstance(opened,bool) and len(paths) in (5,505) and len(set(paths))==len(paths)
assert all(isinstance(p,str) and p.endswith(".jsonl") and len(p)<4096 for p in paths)
Atspi.set_timeout(1500,1500)
desk=Atspi.get_desktop(0)
apps=[desk.get_child_at_index(i) for i in range(desk.get_child_count())]
apps=[a for a in apps if a and a.get_process_id()==pid]
if len(apps)!=1: print("pending");sys.exit()
def tree(a):
 stack=[(a,0)]; out=[]
 while stack:
  node,depth=stack.pop()
  if not node or len(out)>=6000 or depth>64:raise ValueError("unbounded accessibility tree")
  out.append(node)
  c=node.get_child_count()
  if not 0<=c<=6000:raise ValueError("invalid accessibility count")
  stack.extend((node.get_child_at_index(i),depth+1) for i in range(c))
 return out
def role(a):return a.get_role_name().lower()
def state(a,name):return a.get_state_set().contains(getattr(Atspi.StateType,name))
def text(a):
 v=a.get_name() or ""
 if "Text" in a.get_interfaces():
  t=a.get_text_iface()
  if t and 0<t.get_character_count()<8192:
   v2=t.get_text(0,t.get_character_count())
   if v2:return v2
 return v
msg="Не найден распознаваемый заголовок сессии";label="Some history could not be read: "+str(len(paths))
root=apps[0];allnodes=tree(root)
toggles=[a for a in allnodes if text(a)==label and state(a,"EXPANDABLE") and role(a) in ("push button","toggle button","push button menu","summary")]
if len(toggles)!=1 or state(toggles[0],"EXPANDED")!=opened:print("pending");sys.exit()
scope=toggles[0].get_parent()
# Unknown role or unclear grouping is blocked, never replaced with an app-wide count.
for _ in range(3):
 if not scope or role(scope) in ("application","frame","document web","window"):break
 if role(scope) in ("panel","section","grouping","group"):
  nodes=tree(scope)
  rows=[a for a in nodes if role(a)=="list item"]
  buttons=[a for a in nodes if role(a) in ("push button","toggle button","push button menu") and a!=toggles[0]]
  if opened:
   global_reveal=[a for a in allnodes if role(a) in ("push button","toggle button","push button menu") and text(a)=="Show in explorer"]
   if len(global_reveal)!=len(paths):print("pending");sys.exit()
   if len(rows)==len(paths) and len(buttons)==len(paths)+1 and sum(text(a)=="Retry" for a in buttons)==1:
    seen=[]
    for row in rows:
     sub=tree(row);p=[text(a) for a in sub if role(a) in ("text","label","static","paragraph") and text(a) in paths]
     m=[a for a in sub if role(a) in ("text","label","static","paragraph") and text(a)==msg]
     b=[a for a in sub if role(a) in ("push button","toggle button") and text(a)=="Show in explorer" and state(a,"FOCUSABLE")]
     if len(p)!=1 or len(m)!=1 or len(b)!=1:break
     seen.extend(p)
    if sorted(seen)==sorted(paths):print("ok");sys.exit()
  elif not rows and not buttons and not any(text(a) in paths or text(a)==msg for a in nodes):
   # Check no hidden warning actions anywhere within this isolated app as
   # well, preventing an overly narrow wrapper from yielding a false PASS.
   if no_orphan_while_closed([(role(a),text(a)) for a in allnodes],paths,msg):print("ok");sys.exit()
 scope=scope.get_parent()
print("pending")
