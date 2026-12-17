// Test-only, present only in a freshly generated synthetic Oh My Pi profile.
// No selection, scheduling, IPC, input, data sharing, telemetry or transcript mutation.
import { realpathSync, writeFileSync } from "node:fs"
import { resolve, dirname } from "node:path"

function canonical(path) {
  const resolved = realpathSync(path)
  return process.platform === "win32" ? resolved.replace(/^\\\\\?\\/, "").toLowerCase() : resolved
}

export default function proofStart(pi) {
  pi.on("session_start", (_event, ctx) => {
    const env = process.env
    const terminal = env.TERM_SESSION_ID
    if (env.OMP_RESTORE_PROOF !== "1" || env.TERM_PROGRAM !== "OMP Desktop" ||
        !/^terminal-[1-9]\d*-[1-9]\d*$/.test(terminal ?? "") || ctx.mode !== "tui" ||
        !process.stdin.isTTY || !process.stdout.isTTY) return
    const root = canonical(env.OMP_RESTORE_ROOT)
    const receipt = resolve(env.OMP_RESTORE_ROOT, "cli-start.private.json")
    if (canonical(dirname(receipt)) !== root) return
    const model = ctx.models.current()
    const file = ctx.sessionManager.getSessionFile()
    const expectedFile = canonical(env.OMP_RESTORE_FILE)
    const argv = process.argv.slice(1)
    const resume = argv.indexOf("--resume")
    const matchedResumeArg = resume >= 0 && argv.lastIndexOf("--resume") === resume &&
      argv[resume+1] && canonical(argv[resume+1]) === expectedFile
    const noOverrides = !argv.some(arg => /^--(?:model|thinking|provider|mode)(?:$|=)/.test(arg))
    writeFileSync(receipt, JSON.stringify({
      role:"official-cli-in-desktop-pty", provider:model?.provider ?? null,id:model?.id ?? null,
      effort:pi.getThinkingLevel() ?? null, leaf:ctx.sessionManager.getLeafId(),
      sessionId:ctx.sessionManager.getSessionId(), pid:process.pid,
      appPid:Number(terminal.split("-")[1]),terminal, runtime:ctx.mode,
      sameFile:!!file && canonical(file) === expectedFile, exactExecutable:canonical(process.execPath) === canonical(env.OMP_RESTORE_CLI),
      matchedResumeArg:!!matchedResumeArg,noOverrides, tty:true, idle:ctx.isIdle(),
    })+"\n",{flag:"wx",mode:0o600})
  })
}
