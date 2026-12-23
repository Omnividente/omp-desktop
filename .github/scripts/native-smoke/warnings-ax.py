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
 print("4 closed-AX and 3 text-dispatch controls passed")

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
  toggles=[a for a in allnodes if label_text(a)==label and state(a,"EXPANDABLE") and role(a) in ("push button","toggle button","push button menu","summary")]
  if len(toggles)!=1 or state(toggles[0],"EXPANDED")!=opened:return "pending-summary"
  scope=toggles[0].get_parent()
  stage="scope"
  # Unknown role or unclear grouping is blocked, never replaced with an app-wide count.
  for _ in range(3):
   if not scope or role(scope) in ("application","frame","document web","window"):break
   if role(scope) in ("panel","section","grouping","group"):
    nodes=tree(scope)
    rows=[a for a in nodes if role(a)=="list item"]
    buttons=[a for a in nodes if role(a) in ("push button","toggle button","push button menu") and a!=toggles[0]]
    if opened:
     global_reveal=[a for a in allnodes if role(a) in ("push button","toggle button","push button menu") and label_text(a)=="Show in explorer"]
     if len(global_reveal)!=len(paths):return "pending-actions"
     if len(rows)==len(paths) and len(buttons)==len(paths)+1 and sum(label_text(a)=="Retry" for a in buttons)==1:
      seen=[]
      for row in rows:
       sub=tree(row);p=[label_text(a) for a in sub if role(a) in ("text","label","static","paragraph") and label_text(a) in paths]
       m=[a for a in sub if role(a) in ("text","label","static","paragraph") and label_text(a)==msg]
       b=[a for a in sub if role(a) in ("push button","toggle button") and label_text(a)=="Show in explorer" and state(a,"FOCUSABLE")]
       if len(p)!=1 or len(m)!=1 or len(b)!=1:break
       seen.extend(p)
      if sorted(seen)==sorted(paths):return "ok"
    elif not rows and not buttons and not any(label_text(a) in paths or label_text(a)==msg for a in nodes):
     # Reject orphan warning actions anywhere within the isolated app.
     if no_orphan_while_closed([(role(a),label_text(a)) for a in allnodes],paths,msg):return "ok"
     return "pending-actions"
   scope=scope.get_parent()
  return "pending-scope"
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
