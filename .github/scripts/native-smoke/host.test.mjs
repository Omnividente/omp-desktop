import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { failWindowsAttach, probeWindowsListener, stopWindowsTree, until, windowsDeletionDrag } from './host.mjs'

const pid = 123, port = 4321
const run = shell => probeWindowsListener(pid, port, shell)
const code = message => ({ name: 'Error', message })

test('polls pending, admits owned, and rejects all other shell data without echoing it', async () => {
  const replies = ['pending', 'owned']
  assert.equal(await until('webview-listener', () => run(() => replies.shift())), true)
  assert.equal(replies.length, 0)
  for (const input of ['', 'Owned', 'owned\nwarning', 'private-value', 'webview-unrecognized']) {
    assert.throws(() => run(() => input), code('webview-probe-result'))
  }
  assert.throws(() => probeWindowsListener(undefined, port, () => assert.fail()), code('webview-probe-input'))
})

test('drops command text and output for executable, timeout and other command failures', () => {
  for (const [native, expected] of [['ENOENT', 'executable'], ['EACCES', 'executable'], ['ETIMEDOUT', 'timeout'], [undefined, 'command']]) {
    assert.throws(() => run(() => { throw Object.assign(new Error('private command'), { code: native, stdout: 'private' }) }),
      code('webview-probe-' + expected))
  }
})

test('launch cleanup cannot replace the primary diagnosis with a native command error', async () => {
  for (const fails of [false, true]) {
    const primary = new Error('webview-probe-query')
    let called = 0
    await assert.rejects(() => failWindowsAttach(primary, () => { called++; if (fails) throw Error('private cleanup') }),
      error => error === primary && error.cleanupFailed === (fails || undefined))
    assert.equal(called, 1)
  }
})

test('Windows shutdown rejects the wrong image and stops the entire owned tree', {
  skip: process.platform !== 'win32', timeout: 25000,
}, async t => {
  // The grandchild holds the same stdout pipe open until it exits. Killing only
  // the parent would deliver exit but not close before the test deadline.
  const child = spawn(process.execPath, ['-e', `
    require('node:child_process').spawn(process.execPath,
      ['-e', 'console.log("ready"); setTimeout(() => {}, 35000)'], { stdio: 'inherit' })
  `], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill() })
  const closed = once(child, 'close')
  const [message] = await once(child.stdout, 'data')
  assert.equal(message.toString().trim(), 'ready')
  assert.throws(() => stopWindowsTree(child.pid, "wrong ' image.exe"), code('shutdown'))
  stopWindowsTree(child.pid, process.execPath)
  await closed
  assert.notEqual(child.exitCode, 0)
})

// Exercise the actual probe script in PowerShell, without querying any real listener or process.
const exe = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh'
const noShell = process.platform !== 'win32' && spawnSync(exe, ['-Version']).error?.code === 'ENOENT'
const row = (address = '127.0.0.1') => ({ LocalAddress: address, OwningProcess: 10 })
const browser = { Name: 'msedgewebview2.exe', ProcessId: 10, ParentProcessId: pid }
const desktop = { Name: 'desktop.exe', ProcessId: pid }
const procs = { 10: browser, [pid]: desktop }
function chain(edges) {
  const map = { ...procs }
  for (let i = 0; i < edges; i++) map[10 + i] = {
    ...browser, ProcessId: 10 + i, ParentProcessId: i + 1 === edges ? pid : 11 + i,
  }
  return map
}
const cases = [
  ['no listener', [], procs, false],
  ['all loopback rows owned', [row(), row('::1')], procs, true],
  ['reject a bad second listener', [row(), row('0.0.0.0')], procs, 'webview-listener-address'],
  ['browser absent', [row()], {}, 'webview-browser-missing'],
  ['wrong browser', [row()], { 10: { ...browser, Name: 'other.exe' } }, 'webview-browser-name'],
  ['ancestor absent', [row()], { 10: browser }, 'webview-listener-ancestry'],
  ['twelve hops allowed', [row()], chain(12), true],
  ['thirteen hops rejected', [row()], chain(13), 'webview-listener-ancestry'],
  ['listener query failed', null, procs, 'webview-probe-query'],
  ['process query failed', [row()], null, 'webview-probe-query'],
]
for (const [desc, rows, processes, expected] of cases) {
  test('synthetic CIM: ' + desc, { skip: noShell && 'PowerShell unavailable' }, () => {
    const probe = () => run(script => {
      const fixture = JSON.stringify({ rows, processes })
      const preamble = `
        $ErrorActionPreference='Stop'
        $f=ConvertFrom-Json -AsHashtable '${fixture}'
        function Get-CimInstance {
          param($ClassName,$Filter,$Namespace,$Property)
          if ($ClassName -eq 'MSFT_NetTCPConnection' -and $Namespace -eq 'root/StandardCimv2' -and $Filter -eq 'State=2 AND LocalPort=${port}') {
            if ($null -eq $f.rows) { Write-Error 'synthetic read error' }
            foreach ($r in $f.rows) { [pscustomobject]$r }
          } elseif ($ClassName -eq 'Win32_Process' -and $Filter -match '^ProcessId=([0-9]+)$') {
            if ($null -eq $f.processes) { Write-Error 'synthetic read error' }
            $p=$f.processes[$Matches[1]]
            if ($p) { [pscustomobject]$p }
          } else { throw 'unexpected query' }
        }`
      return execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', preamble + '\n' + script],
        { encoding: 'utf8', timeout: 12000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    })
    if (typeof expected === 'boolean') assert.equal(probe(), expected)
    else assert.throws(probe, code(expected))
  })
}

// Direct canary for the actual Windows CDP drag sender, not a reconstructed packet list.
test('Windows drag keeps left-button identity on every held movement', async () => {
  const packets=[], phases=[]
  await windowsDeletionDrag(async()=>true,async(method,params)=>packets.push({method,...params}),
    {x:10,y:20},{x:50,y:20},async phase=>phases.push(phase))
  const event=(type,x,button,buttons,clickCount)=>({method:'Input.dispatchMouseEvent',type,x,y:20,button,buttons,
    ...(clickCount===undefined?{}:{clickCount})})
  assert.deepEqual(packets,[
    event('mouseMoved',10,'none',0),event('mousePressed',10,'left',1,1),
    event('mouseMoved',30,'left',1),event('mouseMoved',50,'left',1),event('mouseReleased',50,'left',0,1),
  ])
  assert.deepEqual(phases,['initial-move','pressed','held-mid','held-end','released'])
})

test('Windows drag refuses an unowned intermediate point before dispatch', async () => {
  let checked=0
  await assert.rejects(windowsDeletionDrag(async expr=>{
    checked++
    assert.ok(expr.includes('[{"x":10,"y":20},{"x":30,"y":20},{"x":50,"y":20}]'))
    return false
  },async()=>assert.fail('unowned input'),{x:10,y:20},{x:50,y:20}),code('drag-owner'))
  assert.equal(checked,1)
})

test('Windows drag releases the held button even when a phase observation fails', async () => {
  const packets=[]
  await assert.rejects(windowsDeletionDrag(async()=>true,async(_,params)=>packets.push(params),
    {x:10,y:20},{x:50,y:20},async phase=>{if(phase==='held-mid')throw Error('observation')}),code('observation'))
  assert.deepEqual(packets.map(({type,x,button,buttons})=>[type,x,button,buttons]),[
    ['mouseMoved',10,'none',0],['mousePressed',10,'left',1],
    ['mouseMoved',30,'left',1],['mouseReleased',30,'left',0],
  ])
})
