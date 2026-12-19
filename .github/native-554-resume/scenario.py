import hashlib, re
from pathlib import Path
from native_common import W3C_ELEMENT, jline, require, retained_file, wait_for, w3c
A='fixture-a/model-a'; B='fixture-b/model-b'; TITLE='Resume probe 554'; FENCE='554 watcher fence'; WHEN='2026-12-17T14:00:00.000Z'
MODEL=b'\x1bpfixture-a/model-a\r'; CYCLE=b'\x1b[Z'
def new(p,b):
    with p.open('xb') as f: f.write(b)
def journal_with_lease_only(hist):
    lease=hist.with_name(hist.name+'.omp-desktop.lock')
    return set(hist.parent.iterdir())=={hist,lease} and lease.is_file() and not lease.is_symlink()
def layout(root):
    for n in ('home','workspace','sessions','agent','agent/terminal-sessions','receiver','xdg','run','tmp','webview2'): (root/n).mkdir(mode=0o700)
    sid='faced547-5417-4a2d-a64c-1ee9284a897a'; hist=root/'sessions'/('2026-12-17T14-00-00-000Z_'+sid+'.jsonl'); work=root/'workspace'; rows=[]
    def row(kind,**fields):
        n=len(rows)+1; b=jline(dict(type=kind,id=f'{n:08x}',parentId=f'{n-1:08x}' if n>1 else None,timestamp=WHEN,**fields)); rows.append(b); return b
    title=dict(type='title',v=1,title=TITLE,source='user',updatedAt=WHEN,pad=''); title['pad']=' '*(256-len(jline(title)))
    prefix=jline(title)+jline(dict(type='session',version=3,id=sid,timestamp=WHEN,cwd=str(work),title=TITLE,titleSource='user'))
    row('model_change',model=A,role='default'); row('model_change',model=B,role='fallback',resolvedModelIsFallback=True); row('thinking_level_change',thinkingLevel='max',configured='max'); row('message',message=dict(role='user',content=[dict(type='text',text='Probe 554 only')]))
    original=prefix+b''.join(rows); new(hist,original)
    chunks=[row('thinking_level_change',thinkingLevel='medium',configured='auto')+row('title_change',title=FENCE),row('model_change',model=A,role='temporary'),row('thinking_level_change',thinkingLevel='low',configured='low'),row('thinking_level_change',thinkingLevel='medium',configured='medium')]
    for n,b in zip(('unbound','model','low','medium'),chunks): new(root/'receiver'/(n+'.rows'),b)
    return hist,original,chunks
DOM='''
const [op,a,b]=arguments;
const only=(s,p=document)=>{const l=[...p.querySelectorAll(s)].filter(e=>e.getClientRects().length);return l.length===1?l[0]:null};
const tabs=[...document.querySelectorAll('.terminal-tab')];
if(op==='ready'){const row=only('article.session-item'), btn=row&&only('button[title="Resume session"]',row); return row?.querySelector('.session-select')?.getAttribute('aria-label')==='Resume probe 554'&&btn&&!btn.disabled&&tabs.length===0?btn:null;}
if(op==='origin')return [location.protocol+'//'+location.host,document.title,navigator.userAgent];
const tab=only('.terminal-tab.is-active'); const c=only('.terminal-meta .session-controls');if(tabs.length!==1||!tab||!c)return null;
const m=only('select.session-model-select',c),e=only('select.session-thinking-select',c),s=only('.session-model-search-toggle',c);if(!m||!e||!s)return null;
const opts=[...m.querySelectorAll('optgroup>option')].filter(o=>!o.disabled).map(o=>o.value).sort();
if(op==='state')return [m.value,e.value,e.disabled,m.disabled,s.disabled,opts,tab.querySelector('.terminal-tab-label')?.textContent?.trim()];
if(op==='search')return s;if(op==='opened')return s.getAttribute('aria-expanded')==='true'&&!!only('.session-model-search',c);
if(op==='disabledFocus'){e.focus();return e.disabled&&document.activeElement!==e;}
if(op==='option'){const sel=a==='model'?m:e;if(sel.disabled)return null;return [...sel.options].find(o=>o.value===b&&!o.disabled)||null;}
return null;
'''
def exercise(ui,recheck,native,exe,root,hist,original,chunks,win):
    log=root/'receiver'; crumbs=root/'agent'/'terminal-sessions'; sha=lambda b:hashlib.sha256(b).hexdigest(); baseline=retained_file(hist,sha(original)); owner=recheck()
    def js(op,*args): return w3c(ui.port,'POST',ui.path+'/execute/sync',{'script':DOM,'args':[op,*args]})
    def click(el):
        require(isinstance(el,dict) and bool(re.fullmatch('[a-zA-Z0-9._:-]{1,256}',el.get(W3C_ELEMENT,''))),'wrong-element')
        w3c(ui.port,'POST',ui.path+'/element/'+el[W3C_ELEMENT]+'/click',{})
    def frame():
        require(w3c(ui.port,'POST',ui.path+'/execute/async',{'script':'const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)));','args':[]}) is True,'frame-missing')
    def state(model,eff,title):
        want=[model,eff,not bool(eff),False,False,[A,B],title]; wait_for('wrong-controls-or-watcher-fence',lambda:js('state')==want,12); frame(); require(js('state')==want,'unstable-controls')
    el=wait_for('resume-not-ready',lambda:js('ready'),20); origin,title,ua=js('origin');require(origin==('http://tauri.localhost' if win else 'tauri://localhost') and title=='OMP Desktop' and 'AppleWebKit/' in ua and ('Chrome/' in ua)==win,'wrong-product-origin')
    require(not list(log.glob('attempt-*')),'unsolicited-terminal'); click(el); ready=log/'ready'; wait_for('no-pty-receiver',ready.is_file,15)
    ident=ready.read_text().splitlines(); require(len(ident)==4 and ident[3]==B,'bad-receipt'); pid=int(ident[0]); term,crumb=ident[1:3]; require(re.fullmatch(f'terminal-{owner}-[0-9]+',term) and re.fullmatch('apple-'+re.escape(term) if win else 'pts-[0-9]+',crumb),'wrong-pty')
    if win: anchor=lambda:native.anchor(pid,owner,'receiver',exe)
    else:
        from linux_identity import linux_process_anchor
        anchor=lambda:linux_process_anchor(pid,exe,owner,'receiver')
        require(Path('/proc',str(pid),'fd/0').readlink()==Path('/dev/pts',crumb[4:]),'wrong-tty-fd')
    started=anchor(); require(win or started[2]!=0,'no-controlling-tty')
    def check(i,phase,stream,count):
        require(recheck()==owner and anchor()==started,'changed-owner'); require([p.name for p in log.glob('attempt-*')]==[f'attempt-{pid}'] and (log/f'attempt-{pid}').read_bytes()==term.encode(),'duplicate-receiver')
        require(list(crumbs.iterdir())==[crumbs/crumb] and (crumbs/crumb).read_bytes()==f"{root/'workspace'}\n{hist}\n".encode(),'breadcrumb-changed')
        new(log/f'fence-{i}',b''); ack=log/f'ack-{i}';wait_for('no-input-fence',ack.is_file,3)
        require(ack.read_text()==f'{phase}:{len(stream)}' and (log/'input.bin').read_bytes()==stream,'unexpected-pty-input')
        expected=original+b''.join(chunks[:count]); stamp=retained_file(hist,sha(expected)); require(stamp[:2]==baseline[:2] and (count!=0 or stamp==baseline) and journal_with_lease_only(hist),'journal-replaced-or-mutated')
    state('','',TITLE);check(1,0,b'',0);new(log/'unbound',b'');state('','',FENCE);click(js('search'));wait_for('search-not-open',lambda:js('opened'),4);click(js('search'));require(js('disabledFocus') is True,'effort-accepted-focus');check(2,1,b'',1)
    click(js('option','model',A));state(A,'',FENCE);check(3,2,MODEL,2)
    new(log/'bound',b'');state(A,'low',FENCE);check(4,3,MODEL,3);click(js('option','effort','medium'));state(A,'medium',FENCE);check(5,4,MODEL+CYCLE,4)
    new(log/'stop',b'');wait_for('receiver-stop-timeout',(log/'done').is_file,4);require((log/'done').read_bytes()==b'ok','bad-stop');return pid
