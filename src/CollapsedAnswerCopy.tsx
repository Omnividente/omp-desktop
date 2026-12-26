import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { createPortal } from "react-dom"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { errorMessage } from "./api"
import { Icon } from "./Icon"
import { beginQuickCodeClipboard } from "./quickCodeClipboard"
import { t, type Lang } from "./i18n"
import { markdownContent, type MarkdownDocument } from "./MarkdownContent"

interface Block {
  language: string
  body: string
}

function blocksFrom(document: MarkdownDocument): Block[] {
  const result: Block[] = []
  const visit = (nodes: MarkdownDocument["nodes"]) => {
    for (const node of nodes) {
      if (node.kind === "code" && node.body.value.trim()) {
        result.push({ language: node.language, body: node.body.value })
      } else if (node.kind === "element") visit(node.children)
    }
  }
  visit(document.nodes)
  return result
}

function preview(value: string) {
  const text = value.trimStart()
  const head = text.slice(0, 81)
  const end = head.indexOf("\n")
  const line = (end < 0 ? head : head.slice(0, end)).trimEnd()
  const prefix = line.slice(0, 80).replace(/[\uD800-\uDBFF]$/, "")
  return prefix + (line.length > prefix.length || (end < 0 && text.length > 80) ? "…" : "")
}

type Popup = { blocks: Block[]; page: number } | { message: string }
const PAGE_SIZE = 12

/** The parent keys this control by loaded-answer identity and read generation. */
export function CollapsedAnswerCopy({
  source,
  content,
  lang,
  onError,
}: {
  source: string
  content: MarkdownDocument | null
  lang: Lang
  onError: (message: string) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const alive = useRef(false)
  const reset = useRef<number | undefined>(undefined)
  const requested = useRef<Block[] | null>(null)
  const [popup, setPopup] = useState<Popup | null>(null)
  const [status, setStatus] = useState<"idle" | "copying" | "copied">("idle")
  // Only calculate Markdown after the explicit copy action; reuse the reader's
  // document if it was already opened. Nothing scans the live terminal.
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearTimeout(reset.current)
    }
  }, [])

  const close = (restoreFocus: boolean) => {
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
    setPopup(null)
  }

  useLayoutEffect(() => {
    if (!popup) return
    const node = popupRef.current
    const anchor = trigger.current
    if (!node || !anchor) return
    const place = () => {
      const bounds = node.getBoundingClientRect()
      const origin = anchor.getBoundingClientRect()
      node.style.left = `${Math.max(8, Math.min(origin.left, window.innerWidth - bounds.width - 8))}px`
      const below = origin.bottom + 5
      node.style.top = `${Math.max(8, below + bounds.height > window.innerHeight - 8 ? origin.top - bounds.height - 5 : below)}px`
    }
    place()
    node.scrollTop = 0
    node.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (!node.contains(target) && !anchor.contains(target)) setPopup(null)
    }
    const moved = (event: Event) => {
      if (!(event.target instanceof Node) || !node.contains(event.target)) {
        if (node.contains(document.activeElement)) anchor.focus({ preventScroll: true })
        setPopup(null)
      }
    }
    const blur = () => setPopup(null)
    window.addEventListener("pointerdown", outside, true)
    window.addEventListener("resize", moved)
    window.addEventListener("scroll", moved, true)
    window.addEventListener("blur", blur)
    return () => {
      window.removeEventListener("pointerdown", outside, true)
      window.removeEventListener("resize", moved)
      window.removeEventListener("scroll", moved, true)
      window.removeEventListener("blur", blur)
    }
  }, [popup])

  const copy = async (block: Block) => {
    if (!alive.current) return
    close(!!popupRef.current?.contains(document.activeElement))
    const release = beginQuickCodeClipboard()
    if (!release) {
      setPopup({ message: t(lang, "copying") })
      return
    }
    clearTimeout(reset.current)
    setStatus("copying")
    try {
      await writeText(block.body)
      if (!alive.current) return
      setStatus("copied")
      reset.current = window.setTimeout(() => setStatus("idle"), 2000)
    } catch (error) {
      if (!alive.current) return
      setStatus("idle")
      onError(errorMessage(error, lang))
    } finally {
      release()
    }
  }

  const open = () => {
    if (!alive.current || status === "copying") return
    if (popup) {
      close(!!popupRef.current?.contains(document.activeElement))
      return
    }
    if (!requested.current) {
      const document = content ?? markdownContent(source)
      if (document.formattingFailed) {
        setPopup({ message: t(lang, "completedAnswerCopyCodeUnavailable") })
        return
      }
      requested.current = blocksFrom(document)
    }
    const blocks = requested.current
    if (blocks.length === 0) setPopup({ message: t(lang, "completedAnswerCopyCodeEmpty") })
    else if (blocks.length === 1) void copy(blocks[0])
    else setPopup({ blocks, page: 0 })
  }

  const protectKeys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault()
      event.stopPropagation()
    } else if (popup && event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (popup && popupRef.current?.contains(document.activeElement)) {
      const buttons = Array.from(
        popupRef.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      )
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        event.stopPropagation()
        buttons[
          (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
        ]?.focus()
      } else if (
        event.key === "Tab" &&
        (event.shiftKey ? current === 0 : current === buttons.length - 1)
      ) {
        // Leave the popup at its opener. The next Tab traverses the toolbar.
        event.preventDefault()
        event.stopPropagation()
        close(true)
      }
    }
  }

  const label = t(lang, "copyCode")
  return (
    <>
      <button
        aria-label={label}
        aria-expanded={!!popup}
        aria-controls={popup ? id : undefined}
        aria-haspopup="dialog"
        aria-disabled={status === "copying"}
        className="completed-answer-copy-code"
        data-copy-state={status}
        title={
          status === "copied" ? t(lang, "clipboardCopied") : t(lang, "completedAnswerCopyCodeHelp")
        }
        ref={trigger}
        type="button"
        onMouseDown={(event) => {
          // A single mouse copy need not move focus from the live draft.
          event.preventDefault()
        }}
        onKeyDown={protectKeys}
        onClick={open}
      >
        <Icon name={status === "copied" ? "check" : "copy"} size={14} />
        <span aria-hidden="true">{label}</span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {status === "copied"
          ? t(lang, "clipboardCopied")
          : status === "copying"
            ? t(lang, "copying")
            : ""}
      </span>
      {popup &&
        createPortal(
          <div
            className="content-action-menu completed-answer-copy-menu"
            id={id}
            role="dialog"
            aria-label={t(lang, "completedAnswerCopyCodeHelp")}
            ref={popupRef}
            onKeyDown={protectKeys}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget) &&
                event.relatedTarget !== trigger.current
              ) {
                setPopup(null)
              }
            }}
          >
            {"message" in popup ? (
              <>
                <span role="status">{popup.message}</span>
                <button type="button" onClick={() => close(true)}>
                  {t(lang, "close")}
                </button>
              </>
            ) : (
              <>
                {popup.blocks
                  .slice(popup.page * PAGE_SIZE, (popup.page + 1) * PAGE_SIZE)
                  .map((block, i) => {
                    const number = popup.page * PAGE_SIZE + i + 1
                    return (
                      <button key={number} type="button" onClick={() => void copy(block)}>
                        <span className="completed-answer-copy-choice">
                          {number}. {block.language || t(lang, "transcriptCodeText")}
                        </span>
                        <span className="completed-answer-copy-preview">{preview(block.body)}</span>
                      </button>
                    )
                  })}
                {popup.blocks.length > PAGE_SIZE && (
                  <nav aria-label={label} className="completed-answer-copy-pages">
                    <button
                      type="button"
                      disabled={popup.page === 0}
                      onClick={() => setPopup({ ...popup, page: popup.page - 1 })}
                    >
                      {t(lang, "completedAnswerCopyCodePrevious")}
                    </button>
                    <span>
                      {popup.page + 1} / {Math.ceil(popup.blocks.length / PAGE_SIZE)}
                    </span>
                    <button
                      type="button"
                      disabled={(popup.page + 1) * PAGE_SIZE >= popup.blocks.length}
                      onClick={() => setPopup({ ...popup, page: popup.page + 1 })}
                    >
                      {t(lang, "completedAnswerCopyCodeNext")}
                    </button>
                  </nav>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
