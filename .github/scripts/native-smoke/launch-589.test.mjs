import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { launch589Metadata, parseLaunch589Receipt, seedDeclaration589, card589, seedBaseline589, baselineUnchanged589 } from './launch-589.mjs'

const agent = resolve('synthetic-agent')
const metadata = {
  '--version': '19.8.6\n',
  'config path': agent,
  'config list --json': '{"modelRoles":{"default":"fixture/ReasonCase:medium"}}',
  'config list': 'modelRoles = fixture/ReasonCase:medium',
  'models --json --kind all': '{"models":[{"provider":"fixture","id":"ReasonCase","kind":"chat","reasoning":true,"thinking":["medium","high"]}]}',
  'usage --json': '{}',
  'update --check': 'Fixture updates disabled',
}
metadata['models refresh --json --kind all'] = metadata['models --json --kind all']
const response = key => (...args) => key[args[0].join(' ')]

test('preflight recognizes all eight actual metadata calls on the selected platform', () => {
  const values = launch589Metadata(response(metadata), agent)
  assert.equal(Object.keys(values).length, 8)
  assert.ok(Object.values(values).every(value => value === 'ok'))
})

test('preflight fails before the app on missing bare config list, wrong agent or unsupported effort', () => {
  const checks = launch589Metadata(args => {
    const key = args.join(' ')
    if (key === 'config list') throw new Error('test fixture deliberately missing')
    if (key === 'models --json --kind all') return metadata[key].replace('high', 'low')
    return metadata[key]
  }, resolve('different-agent'))
  assert.equal(checks.configText, 'command-failed')
  assert.equal(checks.agentPath, 'invalid-response')
  assert.equal(checks.catalogList, 'invalid-response')
  assert.equal(checks.catalogRefresh, 'ok')
})

test('raw receipt binds the Desktop and rejects unrelated, malformed or self evidence', () => {
  const file = 'launch-589-terminal-100-2'
  assert.deepEqual(parseLaunch589Receipt(file, '101 ordinary\n', 100), { pid: 101, mode: 'ordinary' })
  assert.deepEqual(parseLaunch589Receipt(file, '112 ordinary\r\n', 100), { pid: 112, mode: 'ordinary' })
  assert.deepEqual(parseLaunch589Receipt(file, '112 rejected-argv\n', 100), { pid: 112, mode: 'rejected-argv' })
  for (const [name, content] of [[file, '100 ordinary\n'], [file, '0 ordinary\n'],
    [file, '9007199254740993 ordinary\n'], [file, '101 fixed\n102 model-only\n'],
    [file, '101 model-only\n'], [file, '101 auto\n'], [file, '101 fixed\n'],
    ['backup-' + file, '101 ordinary\n'], ['launch-589-terminal-99-2', '101 ordinary\n'],
    [file, '101 synthetic-pass\n']]) assert.equal(parseLaunch589Receipt(name, content, 100), null)
})

test('non-hosted run stops before fixture or renderer work', () => {
  const result = spawnSync(process.execPath, ['.github/scripts/native-smoke/run.mjs', '--launch-589'],
    { env: { ...process.env, GITHUB_ACTIONS: 'false' }, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Error: launch-589-admission/)
})

test('fresh local declaration is distinct from metadata; refuse overwrites and invalid nonce', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'declaration-589-'))
  t.after(() => rm(workspace,{force:true,recursive:true}))
  const id = 'a0b1c2d3-0123-4567-89ab-cdef12345678'
  const f = await seedDeclaration589(workspace,id)
  assert.equal(f.path,join(workspace,'.omp','config.yml'))
  assert.equal(f.selector,'project/Case-a0b1c2d3')
  assert.equal((await readFile(f.path,'utf8')), 'modelRoles:\n  default: project/Case-a0b1c2d3\ndefaultThinkingLevel: low\n')
  await assert.rejects(seedDeclaration589(workspace,id),{code:'EEXIST'})
  await assert.rejects(seedDeclaration589(workspace,'wrong'),/launch-589-fixture/)
})

test('Windows listener must bind the exact pre-qualified executable, not only its name', async () => {
  const { probeWindowsListener } = await import('./host.mjs')
  const browser = "D:\\hosted runner's\\isolated\\msedgewebview2.exe"
  assert.equal(probeWindowsListener(100,53219,script=>{
    assert.ok(script.includes("ExecutablePath -ine 'D:\\hosted runner''s\\isolated\\msedgewebview2.exe'"))
    assert.ok(script.includes('$p.Name -ine'))
    assert.ok(script.includes('$p.ParentProcessId'))
    return 'owned'
  },browser),true)
  assert.throws(()=>probeWindowsListener(100,53219,()=> 'webview-browser-path',browser),/webview-browser-path/)
  assert.throws(()=>probeWindowsListener(100,53219,()=> {throw new Error('not called')},'msedgewebview2.exe'),/webview-probe-input/)
})

function probe(change = '') {
    class Button {}
    const selector='project/Case-a0b1c2d3'
    const element = text => ({innerText:text,textContent:text,contains:node=>node===elem, parentElement:null})
    const codes=['.omp/config.yml',selector,'low'].map(element)
    const fields=['Read from .omp/config.yml','Model selector: '+selector,'Default reasoning level: low',
      'OMP selects the active settings at startup.'].map(element)
    const wrapper=element(selector)
    wrapper.parentElement=fields[1]
    codes[0].parentElement=fields[0]; codes[1].parentElement=wrapper; codes[2].parentElement=fields[2]
    const button=Object.assign(new Button(),element('New session'),{getAttribute:()=>change==='link'?'wrong':'card'})
    const card={id:'card',children:fields,querySelectorAll:()=>codes}
    if(change==='metadata') fields[1].innerText='Model selector: fixture/ReasonCase:medium'
    if(change==='wrongLevel') fields[2].innerText='Default reasoning level: medium'
    if(change==='noFile') fields[0].innerText='Could not verify .omp/config.yml'
    if(change==='noDisclaimer') fields.pop()
    const elem = {}, target={}, rect={left:0,right:100,top:0,bottom:15,width:100,height:15}
    const doc={hasFocus:()=>true,fonts:{status:'loaded'},querySelectorAll:css=>css.endsWith('new')?[button]:[card],
      getElementById:()=>card, elementFromPoint:()=>change==='covered'?target:elem,
      createRange:()=>({selectNodeContents(){},getClientRects:()=>[change==='clipped'?{...rect,left:-10}:rect]}),
      createTreeWalker:node=>{
        const i=fields.indexOf(node), nodes=i>=0 && i<3?[node,codes[i]]:[node]
        return {nextNode(){const n=nodes.shift();return n ? {textContent:n.textContent,parentElement:n} : null}}
      }}
    const run=Function('document','HTMLButtonElement','NodeFilter','getComputedStyle','innerWidth','innerHeight','selector',
      'return ('+card589+')(selector)')
    const style = n => ({visibility:'visible',display:'inline',
      opacity:change==='hidden' || (change==='codeOpacity' && n===codes[1]) || (change==='wrapperOpacity' && n===wrapper)?'0':'1',
      color:change==='codeColor' && n===codes[1]?'rgba(0, 0, 0, 0)':'rgb(237, 241, 232)',
      getPropertyValue:()=>change==='levelFill' && n===codes[2]?'rgba(0, 0, 0, 0)':'rgb(237, 241, 232)'})
    return run(doc,Button,{SHOW_TEXT:4},style,1200,710,selector)
}

test('card rejects incorrect or unavailable sources, missing risk label, clipping and occlusion', () => {
  assert.equal(probe(),true)
  for(const name of ['metadata','wrongLevel','noFile','noDisclaimer','link','covered','clipped','hidden']) assert.equal(probe(name),false,name)
})

test('reject invisible inline selector or level even with intact text, hit tests and rects', () => {
  for (const change of ['codeOpacity','wrapperOpacity','codeColor','levelFill']) assert.equal(probe(change),false,change)
})

test('seed baseline rejects pre-Home history/settings changes; allows only ACL-only settings change',async t=>{
  const root=await mkdtemp(join(tmpdir(),'baseline-589-'))
  t.after(()=>rm(root,{force:true,recursive:true}))
  const settings=join(root,'settings.json'), history=join(root,'sessions')
  await mkdir(history); await writeFile(settings,'{"untouched":true}')
  const a=join(history,'a.jsonl'), b=join(history,'b.jsonl')
  await writeFile(a,'first'); await writeFile(b,'second')
  const seed=await seedBaseline589(settings,history)
  const verify=()=>baselineUnchanged589(settings,history,seed,false)
  await chmod(settings,0o600); await verify()
  await writeFile(settings,'{"untouched":false}'); await assert.rejects(verify,/settings-changed/)
  await writeFile(settings,'{"untouched":true}'); await utimes(settings,1,1); await assert.rejects(verify,/settings-rewritten/)
  const fresh=await seedBaseline589(settings,history)
  const check=started=>baselineUnchanged589(settings,history,fresh,started)
  await rename(a,join(history,'other.jsonl')); await assert.rejects(check(false),/history-entries/)
  await rename(join(history,'other.jsonl'),a); await writeFile(a,'lost')
  await assert.rejects(check(false),/history-changed/)
  await writeFile(a,'first'); await utimes(a,2,2)
  await assert.rejects(check(false),/history-changed/)
  const intact=await seedBaseline589(settings,history)
  await mkdir(join(history,'new-session'))
  await baselineUnchanged589(settings,history,intact,true)
  await writeFile(join(history,'new-session','extra'),'unexpected')
  await assert.rejects(baselineUnchanged589(settings,history,intact,true),/history-entries/)
})
