import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'

// Read through the same handle we inspected. Windows lacks O_NOFOLLOW, so
// also check the directory entry against the opened file before consuming it.
export function readEvidence(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd, { bigint: true })
    const entry = lstatSync(path, { bigint: true })
    if (!stat.isFile() || !entry.isFile() || stat.nlink !== 1n || stat.dev !== entry.dev || stat.ino !== entry.ino) {
      throw Error('unsafe-evidence')
    }
    if (stat.size > limit) return null
    const bytes = Buffer.allocUnsafe(Number(stat.size) + 1)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!count) break
      offset += count
    }
    return offset === bytes.length - 1 ? bytes.subarray(0, offset) : null
  } finally {
    closeSync(fd)
  }
}
