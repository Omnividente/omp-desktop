import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { readTranscriptPage } from "./api"
import { t, type Lang } from "./i18n"
import type { SessionTranscript, TranscriptPage, TranscriptPageCursor } from "./types"
import { useModalFocus } from "./useModalFocus"
import { useVirtualList } from "./useVirtualList"

const emptyDialogue: TranscriptPage["dialogue"] = []

export function TranscriptPages({
  lang,
  onBack,
  onClose,
  transcript,
}: {
  lang: Lang
  onBack: () => void
  onClose: () => void
  transcript: SessionTranscript
}) {
  const panel = useRef<HTMLElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const [partNumber, setPartNumber] = useState("")
  const positionId = useId()
  const titleId = useId()
  const scopeId = useId()
  const keyDown = useModalFocus(panel, onBack)
  const [cursor, setCursor] = useState<TranscriptPageCursor | null>(null)
  const [settled, setSettled] = useState<{
    transcript: SessionTranscript
    cursor: TranscriptPageCursor | null
    page: TranscriptPage | null
  } | null>(null)
  const current = settled?.transcript === transcript && settled.cursor === cursor
  const page = current ? settled.page : null
  const busy = !current
  useEffect(() => {
    let canceled = false
    const finish = (page: TranscriptPage | null) => {
      if (!canceled) setSettled({ transcript, cursor, page })
    }
    void readTranscriptPage(transcript, cursor).then(finish, () => finish(null))
    return () => {
      canceled = true
    }
  }, [cursor, transcript])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [page])
  const { virtualItems, totalHeight, measureElement } = useVirtualList(
    page?.dialogue ?? emptyDialogue,
    scroll,
    {
      estimatedRowHeight: 94,
      itemGap: 10,
      measurementKey: page,
    },
  )

  const requested = /^[0-9]+$/.test(partNumber) ? Number(partNumber) : NaN
  const valid = page && Number.isSafeInteger(requested) && requested >= 1 && requested <= page.total
  const canJump = valid && requested !== page.index + 1
  const openPart = (index: number) => {
    if (!page || index < 0 || index >= page.total || index === page.index) return
    setPartNumber("")
    setCursor({ index, snapshot: page.snapshot })
  }

  return (
    <div className="settings-backdrop" onMouseDown={onClose} role="presentation">
      <section
        aria-labelledby={titleId}
        aria-describedby={scopeId}
        aria-modal="true"
        className="settings-panel transcript-panel transcript-page-panel"
        ref={panel}
        tabIndex={-1}
        onKeyDown={keyDown}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="settings-header transcript-header">
          <div>
            <span className="eyebrow">{t(lang, "transcriptBrowseParts")}</span>
            <h2 id={titleId}>{transcript.session.title}</h2>
          </div>
          <button className="button secondary" onClick={onBack} type="button">
            {t(lang, "transcriptPageBack")}
          </button>
        </header>
        <p id={scopeId}>{t(lang, "transcriptPageScope")}</p>
        <div className="transcript-page-controls">
          <button
            className="button secondary"
            aria-disabled={!page || page.index === 0}
            onClick={() => page && openPart(page.index - 1)}
            type="button"
          >
            {t(lang, "transcriptPageEarlier")}
          </button>
          <button
            className="button secondary"
            aria-disabled={!page || page.index + 1 >= page.total}
            onClick={() => page && openPart(page.index + 1)}
            type="button"
          >
            {t(lang, "transcriptPageLater")}
          </button>
          <span id={positionId} role="status">
            {page
              ? t(lang, "transcriptPagePosition")
                  .replace("{index}", String(page.index + 1))
                  .replace("{total}", String(page.total))
              : busy
                ? t(lang, "transcriptLoading")
                : ""}
          </span>
          <form
            className="transcript-part-jump"
            onSubmit={(event) => {
              event.preventDefault()
              if (canJump) openPart(requested - 1)
            }}
          >
            <label>
              {t(lang, "transcriptPartNumber")}
              <input
                aria-describedby={positionId}
                aria-invalid={Boolean(page && partNumber && !valid)}
                inputMode="numeric"
                onChange={(event) => setPartNumber(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat)
                  ) {
                    event.preventDefault()
                  }
                }}
                placeholder={page ? `1–${page.total}` : undefined}
                readOnly={!page}
                type="text"
                value={partNumber}
              />
            </label>
            <button type="submit" className="button secondary" aria-disabled={!canJump}>
              {t(lang, "transcriptGoToPart")}
            </button>
          </form>
        </div>
        {!busy && !page && <p role="alert">{t(lang, "transcriptPageFailed")}</p>}
        {page?.skippedLongRecord && <p role="status">{t(lang, "transcriptPageSkipped")}</p>}
        {page && page.unreadableRecords > 0 && (
          <p role="status">{t(lang, "transcriptPageUnreadable")}</p>
        )}
        <div
          aria-busy={busy}
          aria-label={t(lang, "transcriptBrowseParts")}
          className="transcript-scroll"
          ref={scroll}
          tabIndex={0}
        >
          {page?.dialogue.length === 0 && <p>{t(lang, "transcriptPageEmpty")}</p>}
          <div className="transcript-entries" style={{ height: totalHeight, position: "relative" }}>
            {virtualItems.map(({ index, item, offset }) => (
              <article
                className="transcript-entry transcript-page-message"
                key={index}
                data-virtual-index={index}
                ref={measureElement}
                style={{ position: "absolute", insetInline: 0, top: offset }}
              >
                <strong>
                  {t(lang, item.role === "user" ? "transcriptRoleUser" : "transcriptRoleAssistant")}
                </strong>
                <p>{item.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </div>
  )
}
