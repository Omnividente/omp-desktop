import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import test from 'node:test'
import { launch584Metadata, parseLaunch584Receipt, seedPresets584, button584 } from './launch-584.mjs'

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
  const values = launch584Metadata(response(metadata), agent)
  assert.equal(Object.keys(values).length, 8)
  assert.ok(Object.values(values).every(value => value === 'ok'))
})

test('preflight fails before the app on missing bare config list, wrong agent or unsupported effort', () => {
  const checks = launch584Metadata(args => {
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
  const file = 'launch-584-terminal-100-2'
  assert.deepEqual(parseLaunch584Receipt(file, '101 fixed\n', 100), { pid: 101, mode: 'fixed' })
  assert.deepEqual(parseLaunch584Receipt(file, '112 model-only\r\n', 100), { pid: 112, mode: 'model-only' })
  assert.deepEqual(parseLaunch584Receipt(file, '112 rejected-argv\n', 100), { pid: 112, mode: 'rejected-argv' })
  for (const [name, content] of [[file, '100 fixed\n'], [file, '0 fixed\n'],
    [file, '9007199254740993 fixed\n'], [file, '101 fixed\n102 model-only\n'],
    ['backup-' + file, '101 fixed\n'], ['launch-584-terminal-99-2', '101 fixed\n'],
    [file, '101 synthetic-pass\n']]) assert.equal(parseLaunch584Receipt(name, content, 100), null)
})

test('non-hosted run stops before fixture or renderer work', () => {
  const result = spawnSync(process.execPath, ['.github/scripts/native-smoke/run.mjs', '--launch-584'],
    { env: { ...process.env, GITHUB_ACTIONS: 'false' }, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Error: launch-584-admission/)
})

test('mixed-case model identity and distinct null/auto/high survive OS workspace key normalization', () => {
  const posix=seedPresets584('/tmp/AbC/work', false), win=seedPresets584('D:\\Temp\\AbC\\work', true)
  assert.deepEqual(Object.keys(posix), ['/tmp/AbC/work'])
  assert.deepEqual(Object.keys(win), ['d:/temp/abc/work'])
  assert.deepEqual(posix['/tmp/AbC/work'], win['d:/temp/abc/work'])
  assert.deepEqual(posix['/tmp/AbC/work'].map(p=>p.model), ['high','auto',null].map(thinkingLevel =>
    ({selector:'fixture/ReasonCase',thinkingLevel})))
  assert.deepEqual(parseLaunch584Receipt('launch-584-terminal-100-8', '103 auto\n', 100), {pid:103,mode:'auto'})
  for (const mode of ['default','explicit','AUTO','high']) {
    assert.equal(parseLaunch584Receipt('launch-584-terminal-100-1', '103 '+mode+'\n', 100), null)
  }
})

test('preview oracle rejects old model-only text, wrong case/label, title-only, clipping, occlusion and lost focus', () => {
  const text='Launch: Inherited · fixture/ReasonCase · OMP default', title='fixture/ReasonCase · OMP default'
  const css='.project-preset-actions > button[title]'
  function probe(changes={}) {
    class Button {}
    const b={left:0,top:0,right:120,bottom:35,width:120,height:35}
    const el=Object.assign(new Button(), {textContent:text,innerText:text,title,disabled:false,
      scrollIntoView(){},focus(){if (!changes.unfocus) doc.activeElement=this},getBoundingClientRect:()=>b,
      contains:n=>n===el},changes.button)
    const doc={querySelectorAll:s=>s===css?[el]:[],hasFocus:()=>true,fonts:{status:'loaded'},
      elementFromPoint:()=>changes.cover?{}:el,
      createRange:()=>({selectNodeContents(){},getClientRects:()=>[{...b,right:changes.clip?126:119}]})}
    return Function('document','HTMLButtonElement','getComputedStyle','innerWidth','innerHeight','args',
      'return ('+button584+').apply(null,args)')(doc,Button,()=>({visibility:'visible',opacity:1}),1280,720,[css,text,title])
  }
  assert.equal(probe(),true)
  for(const changes of [{button:{textContent:'Launch: Inherited · fixture/ReasonCase'}},
    {button:{innerText:''}}, {button:{title:title.replace('OMP default','Automatic')}},
    {button:{textContent:text.replace('ReasonCase','reasoncase')}},
    {button:{disabled:true}}, {clip:true}, {cover:true}, {unfocus:true}]) assert.equal(probe(changes),false)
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
