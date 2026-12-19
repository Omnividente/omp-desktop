"""Fail closed unless the native runner recorded exactly one bound successful result."""
import json,re,sys
from pathlib import Path
from native_common import actual_file_hash, require
from native554 import HEAD,TREE,BASE

def verify(receipt,application,platform):
    require(platform in {'windows','linux'},'unknown-platform')
    payload=receipt.read_bytes()
    require(0<len(payload)<=8192,'receipt-size')
    rows=[json.loads(line) for line in payload.decode('utf-8-sig').splitlines()]
    windows=platform=='windows'
    results=[r for r in rows if isinstance(r,dict) and r.get('result')=='PR554_NATIVE_SYNTHETIC_PASS']
    require(len(results)==1 and rows[-1]==results[0] and len(rows)==(8 if windows else 1),'missing-or-ambiguous-native-result')
    if windows:
        from windows_native import EDGE
        require(rows[4]=={'result':'WIN547_EFFECTIVE_PROFILE_VERIFIED','sameDriverContext':True,'exactSeedHash':True,'productProof':False},'missing-profile-confirmation')
        for index,mode in ((0,'discover'),(2,'verify'),(5,'desktop')):
            listener,session=rows[index:index+2]
            require(isinstance(listener,dict) and isinstance(session,dict),'invalid-driver-evidence')
            driver=session.get('driverPid')
            app=session.get('appPid')
            require(type(driver) is int and driver>0 and type(app) is int and app>0 and driver!=app,'invalid-driver-identity')
            require(listener=={'result':'WIN547_DRIVER_LISTENER_OWNED','mode':mode,'driverPid':driver,'loopbackOnly':True} and type(listener.get('driverPid')) is int and listener['loopbackOnly'] is True,'unexpected-driver-listener')
            require(session=={'result':'WIN547_DRIVER_DIRECT_WEBVIEW_SESSION','mode':mode,'driverPid':driver,'appPid':app,'runtime':EDGE,'productProof':False} and session['productProof'] is False,'unexpected-driver-session')
    scratch=application.parents[4]
    built=json.loads((scratch/'built554.json').read_bytes())
    require(built=={'base':BASE,'head':HEAD,'tree':TREE,'app':actual_file_hash(application),'archive':actual_file_hash(scratch/'source.tar'),'receiver':actual_file_hash(scratch/('receiver554.exe' if windows else 'receiver554'))},'build-provenance-mismatch')
    result=results[0]
    prefix=result.get('archivePrefixSha256')
    require(isinstance(prefix,str) and re.fullmatch('[a-f0-9]{64}',prefix),'invalid-prefix-digest')
    rejected=result.get('rejectedOfficialUpdateAttempts')
    require(type(rejected) is int and 0<=rejected<=4,'invalid-denied-updater-count')
    expected={'result':'PR554_NATIVE_SYNTHETIC_PASS','head':HEAD,'tree':TREE,'appSha256':built['app'],'sourceArchiveSha256':built['archive'],'receiverSha256':built['receiver'],'renderer':'WebView2' if windows else 'WebKitGTK','transport':'ConPTY' if windows else 'PTY','ptyLaunches':1,'initialBytes':0,'modelCommands':1,'shiftTabs':1,'appendedRows':5,'archivePrefixSha256':prefix,'officialCli':False,'postAckOnly':True,'osWideEgressProven':not windows,'rejectedOfficialUpdateAttempts':rejected}
    require(result.keys()==expected.keys() and all(type(result[k]) is type(v) and result[k]==v for k,v in expected.items()),'unrecognized-native-evidence')

if __name__=='__main__':
    require(len(sys.argv)==4,'receipt-check-usage')
    verify(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
    print('PR554_NATIVE_RECEIPT_VERIFIED')
