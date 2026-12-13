import { useEffect, useRef, useState } from "react"
import { saveTerminalScrollTrace } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { ScrollSample } from "./terminalTrace"

export function TerminalTraceButton({
  lang,
  snapshot,
}: {
  lang: Lang
  snapshot: () => ScrollSample[]
}) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const pending = useRef(false)
  const title = t(lang, "terminalTraceSave")
  useEffect(() => {
    if (result === null) return
    const timeout = window.setTimeout(() => setResult(null), 5000)
    return () => window.clearTimeout(timeout)
  }, [result])
  const save = async () => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setResult(null)
    try {
      // Freeze before opening the native picker, not when it closes.
      const name = await saveTerminalScrollTrace(snapshot(), lang)
      if (name) setResult(t(lang, "terminalTraceSaved").replace("{name}", name))
    } catch {
      setResult(t(lang, "terminalTraceFailed"))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <>
      <button
        className="terminal-input-help-trigger terminal-trace-save"
        title={title}
        aria-label={title}
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => void save()}
        type="button"
      >
        <Icon name="clock" size={14} />
      </button>
      <span role="status" className="terminal-trace-status">
        {result}
      </span>
    </>
  )
}
