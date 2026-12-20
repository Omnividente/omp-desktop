import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { clipboardMatches, codeBlock, matchesCode } from './clipboard.mjs'

const crlf = codeBlock.replaceAll('\n', '\r\n')

test('only the Windows clipboard may use consistent CRLF instead of LF', () => {
  assert.equal(matchesCode(codeBlock), true)
  assert.equal(matchesCode(crlf), false)
  assert.equal(clipboardMatches('linux', () => crlf), false)
  assert.equal(clipboardMatches('win32', () => crlf), true)
  assert.equal(clipboardMatches('win32', () => codeBlock), true)
  assert.equal(clipboardMatches('linux', () => codeBlock), true)
  for (const changed of [codeBlock.trimStart(), codeBlock.trimEnd(), codeBlock + '\n', codeBlock.replace('  \n', '\n'),
    codeBlock.replaceAll('\t', '    '), codeBlock.replace('\n\n', '\n'), codeBlock.replace('Привет', 'Привeт'),
    codeBlock.replace('世界', '?'), codeBlock.normalize('NFD'), codeBlock.slice(0, -1) + '\r\n',
    codeBlock.replaceAll('\n', '\r'), crlf + '\r\n', crlf.slice(0, -2), '\ufeff' + codeBlock]) {
    assert.equal(matchesCode(changed), false)
    for (const platform of ['win32', 'linux']) assert.equal(clipboardMatches(platform, () => changed), false)
  }
})

test('neither a mismatch nor a native command error discloses clipboard data', () => {
  for (const platform of ['win32', 'linux']) {
    assert.equal(clipboardMatches(platform, () => 'private'), false)
    assert.throws(() => clipboardMatches(platform, () => { throw new Error('private') }), { message: 'clipboard-read' })
  }
})

const exe = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh'
const noShell = process.platform !== 'win32' && spawnSync(exe, ['-Version']).error?.code === 'ENOENT'
test('PowerShell transports exact UTF-8 bytes without supplying a missing final LF', { skip: noShell }, () => {
  for (const text of [codeBlock, crlf, codeBlock.slice(0, -1)]) {
    let actual
    const matched = clipboardMatches('win32', (_, args, options) => {
      const encoded = Buffer.from(text).toString('base64')
      const preamble = `function Get-Clipboard { param([switch]$Raw) if (!$Raw) { throw 'not raw' }; [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) }\n`
      actual = execFileSync(exe, [...args.slice(0, -1), preamble + args.at(-1)], options)
      return actual
    })
    assert.equal(actual, text)
    assert.equal(matched, text.endsWith('\n'))
  }
})
