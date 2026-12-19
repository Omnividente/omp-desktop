// Read inputs made by the release/acceptance harness in this job's own directory.
// A pathname is never reopened to read bytes after its metadata was checked.
import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"

export async function readBoundedRunnerFile(path, limit) {
  // On POSIX, the open itself excludes final-component links and cannot block on a FIFO.
  // Windows has no O_NOFOLLOW; identify the non-link name against the already-open handle
  // before reading. In both cases the directory is trusted to the isolated hosted job.
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const file = await open(path, flags)
  try {
    const before = await file.stat({ bigint: true })
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      (process.geteuid && before.uid !== BigInt(process.geteuid())) ||
      before.size <= 0n ||
      before.size > BigInt(limit)
    ) {
      throw new Error("Non-regular, unowned or oversized proof file")
    }
    if (process.platform === "win32") {
      const named = await lstat(path, { bigint: true })
      if (!named.isFile() || named.dev !== before.dev || named.ino !== before.ino) {
        throw new Error("Non-regular or changed proof file")
      }
    }

    const size = Number(before.size)
    const bytes = Buffer.alloc(size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (
      offset !== size ||
      after.nlink !== before.nlink ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    ) {
      throw new Error("Proof file changed while reading")
    }
    return bytes.subarray(0, size)
  } finally {
    await file.close()
  }
}
