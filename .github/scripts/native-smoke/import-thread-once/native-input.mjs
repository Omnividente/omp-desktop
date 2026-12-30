// Native dialog input only: exact original process and foreground window;
// no injected DOM events, clipboard, picker stubs, guessed coordinates or fallback keys.
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { check } from './contract.mjs'
const exec = promisify(execFile)
const windows = process.platform === 'win32'
const script = fileURLToPath(new URL('./windows-input.ps1', import.meta.url))
const cmd = async (file, args, optional = false, timeout = 12000) => {
  try {
    const { stdout } = await exec(file, args.map(String), { encoding: 'utf8', timeout, maxBuffer: 4096, windowsHide: true })
    return stdout.trim()
  } catch (e) {
    if (optional && e.code === 1 && e.stdout === '' && e.stderr === '') return ''
    throw new Error('native-window-guard')
  }
}
const x = (...args) => cmd('/usr/bin/xdotool', args)
const ids = async (pid, title) => {
  const output = await cmd('/usr/bin/xdotool', ['search','--all','--onlyvisible','--pid',pid,'--name',title], true)
  const list = output ? output.split(/\s+/) : []
  check(list.length <= 1 && list.every(id => /^\d+$/.test(id)), 'native-window-guard')
  return list
}
async function start(pid) {
  const stat = await readFile('/proc/' + pid + '/stat', 'utf8')
  const end = stat.lastIndexOf(')')
  const token = stat.slice(end + 2).split(/\s+/)[19]
  check(end > 0 && /^\d+$/.test(token), 'native-window-guard')
  return token
}
async function actor(bound) {
  check(await start(bound.pid) === bound.start &&
    await realpath('/proc/' + bound.pid + '/exe') === bound.exe &&
    await start(bound.pid) === bound.start, 'native-window-guard')
}
async function main(bound, foreground = true) {
  await actor(bound)
  const [id] = await ids(bound.pid, '^OMP Desktop$')
  check(id === bound.main && await x('getwindowpid', id) === String(bound.pid) &&
    (!foreground || await x('getwindowfocus') === id), 'native-window-guard')
}
async function chooser(bound, id) {
  await main(bound, false)
  const [actual] = await ids(bound.pid, '^Import Codex/OMP$')
  check(actual && actual === id && actual !== bound.main &&
    await x('getwindowpid', id) === String(bound.pid) &&
    await x('getwindowfocus') === id, 'native-window-guard')
  const properties = await cmd('/usr/bin/xprop', ['-id', id, '_NET_WM_WINDOW_TYPE', 'WM_TRANSIENT_FOR'])
  const [type, transient, ...extra] = properties.split('\n')
  check(!extra.length && type === '_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_DIALOG', 'native-window-guard')
  // gtk3 dialog plugin 2.9.0 commands.rs:128–130 passes a parent only on
  // Windows/macOS. On the private Xvfb, an absent transient property is
  // admissible only after the same-process/start/exe/unique foreground checks.
  // A reported transient parent must be the exact original main XID.
  const owner = /^WM_TRANSIENT_FOR\(WINDOW\): window id # (0x[0-9a-fA-F]+)$/.exec(transient ?? '')
  check(owner ? BigInt(owner[1]) === BigInt(bound.main) :
    /^WM_TRANSIENT_FOR:\s+not found\.$/.test(transient ?? ''), 'native-window-guard')
}
// Use the hosted Windows desktop's .NET Framework UIAutomation stack,
 // as in the repository's Windows production witness.
const ps = (action, b, extra = []) => cmd(process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ['-NoProfile','-NonInteractive','-File',script,'-Action',action,'-DesktopPid',b.pid,'-Exe',b.exe,
    ...(b.start ? ['-Start',b.start,'-Main',b.main] : []),...extra], false, 20000)
async function poll(probe, ms) {
  const end = Date.now() + ms
  do { const value = await probe(); if (value) return value; await delay(120) } while (Date.now() < end)
  throw new Error('native-window-guard')
}
export async function bind(pid, exe) {
  check(Number.isSafeInteger(pid) && pid > 0 && await realpath(exe) === exe, 'native-window-guard')
  if (windows) {
    const value = await ps('bind', { pid, exe })
    const match = /^(\d+):(\d+)$/.exec(value)
    check(match, 'native-window-guard')
    return { pid, exe, start: match[1], main: match[2] }
  }
  check(/^:\d+$/.test(process.env.DISPLAY ?? ''), 'native-window-guard')
  const [id] = await ids(pid, '^OMP Desktop$')
  const bound = { pid, exe, start: await start(pid), main: id }
  await main(bound)
  check((await ids(pid, '^Import Codex/OMP$')).length === 0, 'native-window-guard')
  return bound
}
export async function pick(bound, source) {
  check(await realpath(source) === source, 'native-window-guard')
  if (windows) {
    check(await ps('pick', bound, ['-Source',source]) === 'picked', 'native-window-guard')
    check(await ps('closed', bound) === 'closed', 'native-window-guard')
    return
  }
  check(/^\/[a-zA-Z0-9_. /-]+\.jsonl$/.test(source), 'native-window-guard')
  const id = await poll(async () => {
    await actor(bound)
    return (await ids(bound.pid, '^Import Codex/OMP$'))[0]
  }, 9000)
  await chooser(bound, id)
  await x('key','--clearmodifiers','ctrl+l')
  await chooser(bound, id)
  await x('type','--clearmodifiers','--',source)
  await chooser(bound, id)
  await x('key','--clearmodifiers','Return')
  await poll(async () => {
    await actor(bound)
    if ((await ids(bound.pid, '^Import Codex/OMP$')).length) return false
    const focused = await x('getwindowfocus')
    if (focused !== bound.main) return false
    await main(bound)
    return true
  }, 5000)
}
export async function key(bound, name) {
  check(name === 'Tab' || name === 'Down', 'native-window-guard')
  if (windows) {
    check(await ps('key', bound, ['-Key',name]) === 'key', 'native-window-guard')
    return
  }
  await main(bound)
  check((await ids(bound.pid, '^Import Codex/OMP$')).length === 0, 'native-window-guard')
  await x('key','--clearmodifiers',name)
  await main(bound)
}
export async function gone(bound) {
  if (windows) {
    check(await ps('gone', bound) === 'gone', 'native-window-guard')
    return
  }
  try {
    check(await start(bound.pid) !== bound.start, 'native-window-guard')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
