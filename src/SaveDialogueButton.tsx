import { useRef, useState } from "react"
import { saveLoadedDialogue } from "./api"
import { t, type Lang } from "./i18n"

interface Props {
  markdown: string
  scope: object
  lang: Lang
  describedBy: string
}

export function SaveDialogueButton({ markdown, scope, lang, describedBy }: Props) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ scope: object; filename: string | null } | null>(null)
  const label = t(lang, "transcriptSaveDialogue")

  const save = async () => {
    if (pending.current) return
    pending.current = true
    setResult(null)
    setBusy(true)
    try {
      const filename = await saveLoadedDialogue(markdown, lang)
      if (filename !== null) setResult({ scope, filename })
    } catch {
      setResult({ scope, filename: null })
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <button
        aria-describedby={describedBy}
        aria-disabled={busy}
        aria-label={label}
        className="markdown-copy-button"
        type="button"
        onClick={() => void save()}
      >
        {busy ? t(lang, "transcriptSaveDialogueBusy") : label}
      </button>
      <span role="status" aria-live="polite">
        {result?.scope === scope
          ? result.filename === null
            ? t(lang, "transcriptSaveDialogueError")
            : t(lang, "transcriptSaveDialogueSuccess").replace("{filename}", result.filename)
          : ""}
      </span>
    </>
  )
}
