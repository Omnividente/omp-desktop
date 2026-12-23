# Enumerate only the owned synthetic app via AT-SPI. Emit a bounded token.
import sys, json

def no_orphan_while_closed(nodes,paths,message):
 return not any((label in paths or label==message or
          (kind in ("push button","toggle button","push button menu") and label=="Show in explorer"))
         for kind,label in nodes)

class AxTextError(Exception): pass
class AxTreeError(Exception): pass

def text(a,Atspi):
 try:
  v=a.get_name() or ""
  if "Text" in a.get_interfaces():
   # Atspi.Accessible.get_text() is a deprecated zero-argument accessor.
   # The AtspiText interface may be the very same Accessible GObject;
   # use the interface namespace explicitly, not its bound methods.
   n=Atspi.Text.get_character_count(a)
   if not isinstance(n,int) or n<0: raise ValueError("invalid text extent")
   if 0<n<8192:
    v2=Atspi.Text.get_text(a,0,n)
    if v2:return v2
  return v
 except Exception as e:
  raise AxTextError() from e

def normalize(v):return " ".join(v.split())
def row_label_matches(row,expected,Atspi):
 if normalize(row.get_name() or "")==expected:return True
 value=normalize(text(row,Atspi))
 return value in (expected,expected+" Show in explorer")

def self_test():
 fixture=[("push button","Show in explorer: /synthetic/project"),("text","Some history could not be read: 5")]
 assert no_orphan_while_closed(fixture,["w000.jsonl"],"synthetic error")
 assert not no_orphan_while_closed(fixture+[("push button","Show in explorer")],["w000.jsonl"],"synthetic error")
 assert not no_orphan_while_closed(fixture+[("label","w000.jsonl")],["w000.jsonl"],"synthetic error")
 assert not no_orphan_while_closed(fixture+[("label","synthetic error")],["w000.jsonl"],"synthetic error")
 class Collision:
  def get_text_iface(self):return self
  def get_text(self):return self
  def get_character_count(self):return 3
  def get_name(self):return "fallback-name"
  def get_interfaces(self):return ["Text"]
 class Text:
  @staticmethod
  def get_character_count(obj):return obj.get_character_count()
  @staticmethod
  def get_text(obj,start,end):
   assert type(obj) is Collision and start==0 and end==3
   return "abc"
 class Fake:pass
 Fake.Text=Text
 a=Collision()
 try:a.get_text_iface().get_text(0,3)
 except TypeError:pass
 else:raise AssertionError("old namespace collision did not reproduce")
 assert text(a,Fake)=="abc"
 class BrokenText(Text):
  @staticmethod
  def get_text(obj,start,end):raise RuntimeError("untrusted detail")
 Fake.Text=BrokenText
 try:text(a,Fake)
 except AxTextError:pass
 else:raise AssertionError("text failure accepted")
 class LabelRow:
  def __init__(self,name):self.name=name
  def get_name(self):return self.name
  def get_interfaces(self):return []
 wanted="fixture/path.jsonl synthetic error"
 assert row_label_matches(LabelRow(wanted),wanted,Fake)
 assert not row_label_matches(LabelRow("fixture/other.jsonl synthetic error"),wanted,Fake)
 assert not row_label_matches(LabelRow("fixture/path.jsonl unrelated error"),wanted,Fake)
 print("4 closed-AX, 3 text-dispatch and 3 scoped row controls passed")

def tree(a):
 try:
  stack=[(a,0)]; out=[]
  while stack:
   node,depth=stack.pop()
   if not node or len(out)>=6000 or depth>64:raise ValueError("unbounded accessibility tree")
   out.append(node)
   c=node.get_child_count()
   if not 0<=c<=6000:raise ValueError("invalid accessibility count")
   stack.extend((node.get_child_at_index(i),depth+1) for i in range(c))
  return out
 except Exception as e:
  raise AxTreeError() from e

def probe(pid,paths,opened,Atspi):
 try:
  Atspi.set_timeout(1500,1500)
  desk=Atspi.get_desktop(0)
  apps=[desk.get_child_at_index(i) for i in range(desk.get_child_count())]
  apps=[a for a in apps if a and a.get_process_id()==pid]
 except Exception:return "error-desktop"
 if len(apps)!=1:return "pending-owned-app"
 def role(a):return a.get_role_name().lower()
 def state(a,name):return a.get_state_set().contains(getattr(Atspi.StateType,name))
 def label_text(a):return text(a,Atspi)
 msg="Не найден распознаваемый заголовок сессии";label="Some history could not be read: "+str(len(paths))
 stage="summary"
 try:
  root=apps[0];allnodes=tree(root)
  groups=[a for a in allnodes if a.get_name()==label and role(a) in ("panel","section","grouping","group")]
  if len(groups)!=1:return "pending-summary"
  scope=groups[0];nodes=tree(scope)
  def actionable(a):
   if "Action" not in a.get_interfaces():return False
   n=Atspi.Action.get_n_actions(a)
   if not 0<n<=16:return False
   return any(Atspi.Action.get_action_name(a,i) in ("press","click","activate","toggle") for i in range(n))
  button_roles=("push button","toggle button","push button menu")
  toggles=[a for a in nodes if a.get_name()==label and role(a) in button_roles and state(a,"EXPANDABLE") and state(a,"FOCUSABLE") and actionable(a)]
  if len(toggles)!=1 or state(toggles[0],"EXPANDED")!=opened:return "pending-summary"
  stage="scope"
  lists=[a for a in nodes if role(a)=="list"];rows=[a for a in nodes if role(a)=="list item"]
  buttons=[a for a in nodes if role(a) in button_roles]
  global_reveal=[a for a in allnodes if role(a) in button_roles and a.get_name()=="Show in explorer"]
  expected={normalize(path+" "+msg):path for path in paths}
  if opened:
   if len(global_reveal)!=len(paths):return "pending-actions"
   if len(lists)!=1 or len(rows)!=len(paths) or len(buttons)!=len(paths)+2 or sum(a.get_name()=="Retry" for a in buttons)!=1:return "pending-scope"
   list_nodes=tree(lists[0])
   if not all(row in list_nodes for row in rows):return "pending-scope"
   seen=[]
   for row in rows:
    sub=tree(row);b=[a for a in sub if role(a) in button_roles]
    # The aria-labelledby path/error label and aria-describedby reveal must
    # refer to the SAME actual row; do not infer them from app-wide text.
    if len(b)!=1 or b[0].get_name()!="Show in explorer" or not state(b[0],"FOCUSABLE") or not actionable(b[0]):return "pending-actions"
    desc=normalize(b[0].get_description() or "")
    path=expected.get(desc)
    if not path or not row_label_matches(row,desc,Atspi):return "pending-scope"
    seen.append(path)
   return "ok" if sorted(seen)==sorted(paths) else "pending-scope"
  if not lists and not rows and len(buttons)==1 and not global_reveal and no_orphan_while_closed([(role(a),label_text(a)) for a in allnodes],paths,msg):
   # Also reject attached warning descriptions or labels anywhere when closed.
   if not any(normalize(a.get_name() or "") in expected or normalize(a.get_description() or "") in expected for a in allnodes):return "ok"
  return "pending-actions" if global_reveal else "pending-scope"
 except AxTextError:return "error-text"
 except AxTreeError:return "error-tree"
 except Exception:return "error-"+stage

def main():
 if sys.argv[1:]==["--self-test"]:
  try:self_test()
  except Exception:print("self-test-failed");sys.exit(1)
  return
 try:
  pid=int(sys.argv[1]); request=json.loads(sys.argv[2]);paths=request["paths"];opened=request["open"]
  assert pid>0 and isinstance(opened,bool) and len(paths) in (5,505) and len(set(paths))==len(paths)
  assert all(isinstance(p,str) and p.endswith(".jsonl") and len(p)<4096 for p in paths)
 except Exception:print("error-input");return
 try:
  import gi
  gi.require_version("Atspi","2.0")
  from gi.repository import Atspi
 except Exception:print("error-binding");return
 # No exception text, traceback, names, node payloads or profile paths are emitted.
 try:print(probe(pid,paths,opened,Atspi))
 except Exception:print("error-probe")

if __name__=="__main__":main()
