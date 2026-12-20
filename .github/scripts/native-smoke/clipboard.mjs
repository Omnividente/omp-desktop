import { execFileSync } from 'node:child_process'

export const codeBlock = '  const label = "Привет, 世界";  \n\n\tconsole.log(label);\n  // café → λ\n'

export function matchesCode(text, windowsClipboard = false) {
  // CF_UNICODETEXT uses CRLF. Never accept mixed endings, lone CR or an extra newline.
  return text === codeBlock || (windowsClipboard && text === codeBlock.replaceAll('\n', '\r\n'))
}

export function clipboardMatches(platform = process.platform, execute = execFileSync) {
  const windows = platform === 'win32'
  const options = { timeout: 12000, maxBuffer: 65536, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  let text
  try {
    // PowerShell's normal output pipeline appends a newline even with -Raw.
    text = windows
      ? execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Write([string](Get-Clipboard -Raw))"], options)
      : execute('/usr/bin/xclip', ['-selection', 'clipboard', '-out', '-target', 'UTF8_STRING'], options)
  } catch {
    throw new Error('clipboard-read')
  }
  return matchesCode(text, windows)
}
