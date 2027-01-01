import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { t, type Lang } from "./i18n"
import { readActionKey } from "./projectShortcutInput"

// Physical ownership is independent of the short-lived caption/choice. Never retain a tab,
// callback or DOM node across blur, a changed pair, or unmount.
const downKeys = new WeakMap<Window, Set<string>>()
// The single mounted monitor caption can subscribe while its recovery hint is visible.
// This subscription reports retirement only; unlike physical ownership, it dies with the caption.
const releaseFeedback = new WeakMap<Window, (owner: string) => void>()
function actionKey(event: globalThis.KeyboardEvent) {
  const { owner, logical, alias } = readActionKey(event)
  if (owner === `Enter:${event.location}` || owner === `NumpadEnter:${event.location}`)
    return { owner, logical, matches: logical || alias }
  const physical = event.code && event.code !== "Unidentified" ? event.code : null
  const space = event.key === " "
  const unknown = !event.key || event.key === "Unidentified"
  if (physical === "Space" || (!physical && (space || (unknown && event.keyCode === 32))))
    return { owner: `Space:${event.location}`, logical: space, matches: space || unknown }
  return null
}

function holdKey(view: Window, owner: string) {
  let keys = downKeys.get(view)
  if (!keys) {
    const held = new Set<string>()
    keys = held
    downKeys.set(view, held)
    const observe = (event: globalThis.KeyboardEvent) => {
      const key = actionKey(event)
      if (!key || !held.has(key.owner)) return
      // A fresh down also proves release if the matching up occurred in another window.
      const fresh = event.type === "keydown" && !event.repeat
      if (fresh || event.type === "keyup") {
        held.delete(key.owner)
        releaseFeedback.get(view)?.(key.owner)
        if (!held.size) {
          releaseFeedback.delete(view)
          downKeys.delete(view)
          view.removeEventListener("keydown", observe, true)
          view.removeEventListener("keyup", observe, true)
        }
      }
      if (fresh || !key.matches) return
      // The focused caption consumes its own repeat/release. If the event was retargeted
      // (even to xterm), don't turn this button activation into a second control's input.
      if (
        event.target instanceof HTMLButtonElement &&
        event.target.matches(".terminal-monitor-swap:enabled") &&
        event.target === view.document.activeElement
      )
        return
      event.preventDefault()
      event.stopPropagation()
    }
    view.addEventListener("keydown", observe, true)
    view.addEventListener("keyup", observe, true)
  }
  keys.add(owner)
  return keys.size
}

function visible(button: HTMLButtonElement) {
  if (button.checkVisibility) return button.checkVisibility({ visibilityProperty: true })
  // Older WebViews do not implement checkVisibility.
  for (let node: HTMLElement | null = button; node; node = node.parentElement) {
    const { display, visibility } = getComputedStyle(node)
    if (display === "none" || visibility === "hidden" || visibility === "collapse") return false
  }
  return true
}

function available(button: HTMLButtonElement) {
  const doc = button.ownerDocument
  return (
    button.isConnected &&
    !button.matches(":disabled") &&
    !doc.hidden &&
    doc.hasFocus() &&
    !button.closest('[inert], [hidden], [aria-hidden="true"], [aria-disabled="true"]') &&
    visible(button) &&
    !doc.querySelector('[aria-modal="true"], dialog[open]')
  )
}

export function TerminalMonitorSwap({
  activeTitle,
  disabled,
  language,
  onSwap,
}: {
  activeTitle: string
  disabled: boolean
  language: Lang
  onSwap: () => void
}) {
  const feedbackId = useId()
  const [feedbackKeys, setFeedbackKeys] = useState<string[]>([])
  const hasFeedback = feedbackKeys.length > 0
  useLayoutEffect(() => {
    if (!hasFeedback) return
    const retire = (owner: string) =>
      setFeedbackKeys((keys) => (keys.includes(owner) ? keys.filter((key) => key !== owner) : keys))
    releaseFeedback.set(window, retire)
    return () => {
      if (releaseFeedback.get(window) === retire) releaseFeedback.delete(window)
    }
  }, [hasFeedback])
  const pending = useRef<string | null>(null)
  const composing = useRef(false)
  const cancel = () => {
    pending.current = null
    composing.current = false
  }
  useLayoutEffect(() => {
    cancel()
    window.addEventListener("blur", cancel)
    return () => window.removeEventListener("blur", cancel)
  }, [disabled])
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const button = event.currentTarget
    const key = actionKey(event.nativeEvent)
    if (!key?.matches) {
      pending.current = null
      // Do not turn a mismatched physical code into a native button click.
      if (event.key === "Enter" || event.key === " ") event.preventDefault()
      return
    }
    const ownsButton =
      event.target === button && button.ownerDocument.activeElement === button && available(button)
    const blocked =
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      composing.current ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.getModifierState("AltGraph") ||
      !ownsButton
    event.preventDefault()
    event.stopPropagation()
    if (event.type === "keydown") {
      const count = ownsButton ? holdKey(window, key.owner) : 0
      if (!key.logical || blocked || count !== 1) pending.current = null
      else if (!event.repeat) pending.current = key.owner
    } else {
      const armed = pending.current
      pending.current = null
      if (key.logical && armed === key.owner && !event.repeat && !blocked && !downKeys.has(window))
        onSwap()
    }
  }
  const feedback =
    !disabled && hasFeedback
      ? t(language, "terminalMonitorSwapRelease").replace("{keys}", () =>
          [
            ...new Set(
              feedbackKeys.map((owner) =>
                owner.startsWith("Space:")
                  ? t(language, "terminalMonitorSwapSpace")
                  : owner.startsWith("NumpadEnter:")
                    ? t(language, "terminalMonitorSwapNumpadEnter")
                    : "Enter",
              ),
            ),
          ].join(", "),
        )
      : ""
  const label = t(language, "terminalMonitorSwapTarget").replace("{title}", () => activeTitle)
  return (
    <>
      <button
        key={disabled ? "blocked" : "ready"}
        aria-label={label}
        aria-describedby={feedback ? feedbackId : undefined}
        className="terminal-monitor-swap"
        disabled={disabled}
        onBlur={cancel}
        onCompositionStart={() => {
          pending.current = null
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onKeyDown={onKey}
        onKeyUp={onKey}
        onClick={(event) => {
          if (
            composing.current ||
            event.defaultPrevented ||
            event.button !== 0 ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            !available(event.currentTarget)
          )
            return
          const keys = downKeys.get(window)
          if (keys?.size) {
            setFeedbackKeys([...keys])
            return
          }
          onSwap()
        }}
        title={label}
        type="button"
      >
        {t(language, "terminalMonitorSwap")}
      </button>
      <div
        className={`terminal-monitor-swap-status${feedback ? "" : " sr-only"}`}
        id={feedbackId}
        role="status"
        aria-atomic="true"
      >
        {feedback}
      </div>
    </>
  )
}
