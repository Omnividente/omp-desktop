# Pure receipt negatives only. No supervisor entry point, process or namespace.
import copy
from pathlib import Path
import runpy

scope=runpy.run_path(str(Path(__file__).with_name("linux-supervisor.py")),run_name="fixture")
validate=scope["validate_receipt"]
H,T=scope["H"],scope["T"]
run,sha,attempt="123","b"*40,"1"
receipt={"status":"passed","source":H,"tree":T,"run":run,"sha":sha,"attempt":attempt,
 "failure":None,"cgroupCleanupFailure":None,
 "inner":{"status":"passed","failure":None,"nodeExit":0,"privatePid":True,"privateNet":True,"privateMount":True,
          "privateProcEmpty":True,"completed":["identity","loopback","native","private-proc-empty"]},
 "cgroup":{"initialEmpty":True,"populated":True,"naturalEmpty":True,"forced":False,"finalEmpty":True,"removed":True}}
assert validate(receipt,run,sha,attempt)
count=1
for path,value in [(("sha",),"a"*40),(("run",),"2"),(("attempt",),"2"),
 (("inner","privateProcEmpty"),False),(("inner","privatePid"),False),(("inner","nodeExit"),1),
 (("inner","completed"),["identity","loopback","native"]),(("cgroup","forced"),True),
 (("cgroup","naturalEmpty"),False),(("cgroup","removed"),False),
 (("cgroupCleanupFailure",),{"stage":"cgroup-remove","reason":"EACCES"})]:
    bad=copy.deepcopy(receipt);p=bad
    for k in path[:-1]:p=p[k]
    p[path[-1]]=value
    try:validate(bad,run,sha,attempt)
    except AssertionError:count+=1
    else:raise AssertionError(path)
print(str(count)+"/"+str(count)+" closed synthetic containment checks passed")
