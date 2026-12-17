// Test-only observation in a fresh synthetic CLI profile. No input, selection,
// tool, network or journal action; the exact file identity is witnessed locally.
import { realpathSync, writeFileSync } from "node:fs"
import { resolve, dirname } from "node:path"

export default function proofStart(pi) {
  pi.on("session_start", (_event, ctx) => {
    const env = process.env
    const terminal = env.TERM_SESSION_ID
    if (env.OMP_544_DESKTOP_WITNESS !== "1" || env.TERM_PROGRAM !== "OMP Desktop" ||
        !/^terminal-[1-9]\d*-[1-9]\d*$/.test(terminal ?? "") || ctx.mode !== "tui" ||
        !process.stdin.isTTY || !process.stdout.isTTY) return
    const root = realpathSync(env.OMP_544_DESKTOP_ROOT)
    const out = resolve(root, "cli-start-" + process.pid + ".private.json")
    if (realpathSync(dirname(out)) !== root) return
    const file = ctx.sessionManager.getSessionFile()
    const model = ctx.models.current()
    const argv = process.argv.slice(1)
    const resume = argv.indexOf("--resume")
    const requestedA = resume >= 0 && argv.lastIndexOf("--resume") === resume &&
      argv[resume+1] && realpathSync(argv[resume+1]) === realpathSync(env.OMP_544_DESKTOP_REQUESTED)
    writeFileSync(out, JSON.stringify({
      model: model ? model.provider + "/" + model.id : null, effort: pi.getThinkingLevel() ?? null,
      sessionId: ctx.sessionManager.getSessionId(), pid: process.pid,
      appPid: Number(terminal.split("-")[1]), terminal, runtime: ctx.mode,
      requestedA: !!requestedA, selectedExpected: !!file && realpathSync(file) === realpathSync(env.OMP_544_DESKTOP_SELECTED),
      exactImage: realpathSync(process.execPath) === realpathSync(env.OMP_544_DESKTOP_CLI),
      noOverrides: !argv.some(arg => /^--(?:model|thinking|provider|mode)(?:$|=)/.test(arg)),
      tty: true, idle: ctx.isIdle(),
    }) + "\n", {flag: "wx", mode: 0o600})
  })
}
