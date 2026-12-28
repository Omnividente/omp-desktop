// OMP Desktop's short-lived registration. The code-only sibling retains
// the authenticated channel in this process across the audited hot reload.
// Do not leave launch credentials in the environment during module imports.
let launch = (() => {
  const endpoint = process.env.OMP_DESKTOP_EFFORT_ENDPOINT
  const token = process.env.OMP_DESKTOP_EFFORT_TOKEN
  delete process.env.OMP_DESKTOP_EFFORT_ENDPOINT
  delete process.env.OMP_DESKTOP_EFFORT_TOKEN
  return endpoint && token ? { endpoint, token } : null
})()
const url = new URL("./session-effort-core.mjs", import.meta.url)
if (url.protocol !== "file:" || url.search || url.hash) launch = null

export default async function (pi) {
  const grant = launch
  launch = null
  if (url.protocol !== "file:" || url.search || url.hash) return
  try {
    // OMP rekeys extension-owned relative specifiers on /reload. The computed
    // canonical sibling URL has no such tag. Keep the host import in this
    // registrar so the exact bundled agent-core is resolved by OMP.
    const core = await import(/* @vite-ignore */ url.href)
    core.register(pi, grant, () => import("@oh-my-pi/pi-agent-core"), () => Promise.all([
      import("@oh-my-pi/pi-coding-agent/session/retry-fallback-chains"),
      import("@oh-my-pi/pi-coding-agent/session/settings"),
      import("@oh-my-pi/pi-coding-agent/config/model-resolver"),
    ]))
  } catch { /* Optional local channel; never prevent the terminal from launching. */ }
}
