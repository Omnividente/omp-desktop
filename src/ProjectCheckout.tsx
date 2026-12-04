import { useEffect, useState } from "react"
import { readProjectGitCheckout, type ProjectGitCheckout } from "./api"
import { t, type Lang } from "./i18n"

type CheckoutState = "loading" | "unavailable" | ProjectGitCheckout

export function ProjectCheckout({ workspacePath, lang }: { workspacePath: string; lang: Lang }) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<CheckoutState>("loading")

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const value = await readProjectGitCheckout(workspacePath)
        if (active) {
          const known =
            value?.kind === "branch"
              ? typeof value.name === "string" && value.name.length > 0 && value.name.length <= 1024
              : value?.kind === "detached" && /^[0-9a-f]{12}$/.test(value.short)
          setState(known ? value : "unavailable")
        }
      } catch {
        if (active) setState("unavailable")
      }
    })()
    return () => {
      active = false
    }
  }, [revision, workspacePath])

  return (
    <section className="project-checkout" aria-label={t(lang, "projectCheckoutTitle")}>
      <div className="project-checkout-result" aria-live="polite" aria-atomic="true">
        <strong>{t(lang, "projectCheckoutTitle")}</strong>
        {state === "loading" ? (
          <span>{t(lang, "projectCheckoutLoading")}</span>
        ) : state === "unavailable" ? (
          <span>{t(lang, "projectCheckoutUnavailable")}</span>
        ) : state.kind === "branch" ? (
          <code dir="auto">{state.name}</code>
        ) : (
          <span>
            {t(lang, "projectCheckoutDetached")} · <code>{state.short}</code>
          </span>
        )}
      </div>
      <button
        type="button"
        className="button secondary"
        aria-disabled={state === "loading"}
        onClick={() => {
          if (state === "loading") return
          setState("loading")
          setRevision((value) => value + 1)
        }}
      >
        {t(lang, "projectCheckoutRefresh")}
      </button>
    </section>
  )
}
