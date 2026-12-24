import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { readTranscriptPage } from "./api"
import { t, type Lang } from "./i18n"
import type { SessionTranscript, TranscriptPage, TranscriptPageCursor } from "./types"
import { useModalFocus } from "./useModalFocus"
import { useVirtualList } from "./useVirtualList"

const emptyDialogue: TranscriptPage["dialogue"] = []
const SEARCH_PART_LIMIT = 4

type PartMatch = { row: number; start: number; end: number }
type PartSearch = {
  page: TranscriptPage
  query: string
  match: PartMatch | null
  first: number
  last: number
  incomplete: boolean
}

function firstMatch(page: TranscriptPage, query: string): PartMatch | null {
  // Match literal plain dialogue, with the same Unicode case-insensitive spelling as reader search.
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu")
  for (let row = 0; row < page.dialogue.length; row++) {
    const found = pattern.exec(page.dialogue[row].text)
    if (found) return { row, start: found.index, end: found.index + found[0].length }
  }
  return null
}

function incompletePart(page: TranscriptPage): boolean {
  return page.skippedLongRecord || page.unreadableRecords > 0
}

function snippet(text: string, match: PartMatch) {
  let first = Math.max(0, match.start - 48)
  let last = Math.min(text.length, match.end + 96)
  // Do not divide a surrogate pair at a clipped boundary.
  const low = (index: number) =>
    text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff
  if (first > 0 && low(first)) first--
  if (last < text.length && low(last)) last++
  return {
    before: (first > 0 ? "…" : "") + text.slice(first, match.start),
    found: text.slice(match.start, match.end),
    after: text.slice(match.end, last) + (last < text.length ? "…" : ""),
  }
}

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
  const searchInput = useRef<HTMLInputElement>(null)
  const [partNumber, setPartNumber] = useState("")
  const [query, setQuery] = useState("")
  const [search, setSearch] = useState<PartSearch | null>(null)
  const [scanning, setScanning] = useState(false)
  const generation = useRef(0)
  const pending = useRef(false)
  const positionId = useId()
  const titleId = useId()
  const scopeId = useId()
  const leave = (action: () => void) => {
    // Invalidate immediately, even before React commits the closed modal.
    generation.current++
    action()
  }
  const keyDown = useModalFocus(panel, () => leave(onBack))
  // A cursor identifies a manual page request. Checked pages can be adopted in
  // the same request lifetime, without launching a second read of a match.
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
    const ticket = ++generation.current
    pending.current = true
    const finish = (page: TranscriptPage | null) => {
      if (generation.current === ticket) setSettled({ transcript, cursor, page })
    }
    void readTranscriptPage(transcript, cursor).then(finish, () => finish(null))
    return () => {
      generation.current++
    }
  }, [cursor, transcript])
  useLayoutEffect(() => {
    // Retain the synchronous exclusion until the accepted page/result has committed.
    if (current && !scanning) pending.current = false
  }, [current, settled, scanning, search])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [page])
  const { virtualItems, totalHeight, measureElement, scrollToIndex } = useVirtualList(
    page?.dialogue ?? emptyDialogue,
    scroll,
    {
      estimatedRowHeight: 94,
      itemGap: 10,
      measurementKey: page,
    },
  )

  const normalized = query.trim()
  const queryLength = Array.from(normalized).length
  const validQuery = queryLength >= 2 && queryLength <= 100
  const result = page && search?.page === page && search.query === normalized ? search : null
  const match = result?.match ?? null
  const excerpt = page && match ? snippet(page.dialogue[match.row].text, match) : null
  const nextIndex = result ? result.last + 1 : page ? page.index + 1 : 0
  const nextCount = page ? Math.min(SEARCH_PART_LIMIT, page.total - nextIndex) : 0
  const canFind = Boolean(page && validQuery && !scanning)
  const canScan = canFind && nextCount > 0
  const pendingMatch = useRef<PartMatch | null>(null)
  useLayoutEffect(() => {
    pendingMatch.current = match
  }, [match])
  useLayoutEffect(() => {
    const target = pendingMatch.current
    if (!target || target !== match) return
    scrollToIndex(target.row)
    const viewport = scroll.current
    const mark = viewport?.querySelector<HTMLElement>("[data-part-search-match]")
    if (!viewport || !mark) return
    const frame = window.requestAnimationFrame(() => {
      if (pendingMatch.current !== target) return
      if (!mark.isConnected || !viewport.contains(mark)) {
        pendingMatch.current = null
        return
      }
      const bounds = viewport.getBoundingClientRect()
      const marker = mark.getBoundingClientRect()
      if (marker.top < bounds.top || marker.bottom > bounds.bottom) {
        viewport.scrollTop += marker.top - bounds.top - viewport.clientHeight / 2
        viewport.dispatchEvent(new Event("scroll"))
      }
      pendingMatch.current = null
    })
    return () => window.cancelAnimationFrame(frame)
  })

  const requested = /^[0-9]+$/.test(partNumber) ? Number(partNumber) : NaN
  const valid = page && Number.isSafeInteger(requested) && requested >= 1 && requested <= page.total
  const canJump = valid && requested !== page.index + 1 && !scanning
  const openPart = (index: number) => {
    if (pending.current || !page || index < 0 || index >= page.total || index === page.index) return
    pending.current = true
    setSearch(null)
    setPartNumber("")
    setCursor({ index, snapshot: page.snapshot })
  }
  const findHere = () => {
    if (pending.current || !page || !canFind) return
    setSearch({
      page,
      query: normalized,
      match: firstMatch(page, normalized),
      first: page.index,
      last: page.index,
      incomplete: incompletePart(page),
    })
  }
  const scanNext = async () => {
    if (pending.current || !page || !canScan) return
    const ticket = ++generation.current
    pending.current = true
    setScanning(true)
    // Continue a no-match range, but start a new range after finding a match.
    // Otherwise a later empty batch would falsely describe an earlier match as absent.
    const first = result && !result.match ? result.first : nextIndex
    let incomplete = result && !result.match ? result.incomplete : false
    const end = nextIndex + nextCount
    try {
      for (let index = nextIndex; index < end; index++) {
        const checked = await readTranscriptPage(transcript, { index, snapshot: page.snapshot })
        if (generation.current !== ticket) return
        if (
          checked.index !== index ||
          checked.snapshot !== page.snapshot ||
          checked.total !== page.total
        )
          throw new Error("Changed transcript part")
        incomplete ||= incompletePart(checked)
        const found = firstMatch(checked, normalized)
        if (found) {
          // This is the exact verified page we searched, not a second request.
          setSettled({ transcript, cursor, page: checked })
          setPartNumber("")
          setSearch({
            page: checked,
            query: normalized,
            match: found,
            first,
            last: index,
            incomplete,
          })
          return
        }
      }
      setSearch({ page, query: normalized, match: null, first, last: end - 1, incomplete })
    } catch {
      if (generation.current !== ticket) return
      // A refused part cannot establish coverage; require a new verified overview.
      setSearch(null)
      setSettled({ transcript, cursor, page: null })
    } finally {
      if (generation.current === ticket) setScanning(false)
    }
  }
  const range = result
    ? result.first === result.last
      ? String(result.first + 1)
      : `${result.first + 1}–${result.last + 1}`
    : ""

  return (
    <div className="settings-backdrop" onMouseDown={() => leave(onClose)} role="presentation">
      <section
        aria-labelledby={titleId}
        aria-describedby={scopeId}
        aria-modal="true"
        className="settings-panel transcript-panel transcript-page-panel"
        ref={panel}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229 &&
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === "f"
          ) {
            event.preventDefault()
            event.stopPropagation()
            searchInput.current?.focus({ preventScroll: true })
          } else keyDown(event)
        }}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="settings-header transcript-header">
          <div>
            <span className="eyebrow">{t(lang, "transcriptBrowseParts")}</span>
            <h2 id={titleId}>{transcript.session.title}</h2>
          </div>
          <button className="button secondary" onClick={() => leave(onBack)} type="button">
            {t(lang, "transcriptPageBack")}
          </button>
        </header>
        <p id={scopeId}>{t(lang, "transcriptPageScope")}</p>
        <div className="transcript-page-controls">
          <button
            className="button secondary"
            aria-disabled={!page || page.index === 0 || scanning}
            onClick={() => page && openPart(page.index - 1)}
            type="button"
          >
            {t(lang, "transcriptPageEarlier")}
          </button>
          <button
            className="button secondary"
            aria-disabled={!page || page.index + 1 >= page.total || scanning}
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
                readOnly={!page || scanning}
                type="text"
                value={partNumber}
              />
            </label>
            <button type="submit" className="button secondary" aria-disabled={!canJump}>
              {t(lang, "transcriptGoToPart")}
            </button>
          </form>
        </div>
        <form
          className="transcript-part-search transcript-page-controls"
          onSubmit={(event) => {
            event.preventDefault()
            findHere()
          }}
        >
          <input
            aria-label={t(lang, "transcriptPageSearch")}
            aria-describedby={scopeId}
            aria-invalid={Boolean(query && !validQuery)}
            maxLength={200}
            onChange={(event) => {
              if (!pending.current) {
                setQuery(event.target.value)
                setSearch(null)
              }
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)
              )
                event.preventDefault()
            }}
            placeholder={t(lang, "transcriptPageSearch")}
            readOnly={!page || scanning}
            ref={searchInput}
            type="search"
            value={query}
          />
          <button
            className="button secondary"
            type="submit"
            aria-disabled={!canFind}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)
              )
                event.preventDefault()
            }}
          >
            {t(lang, "transcriptPageFindHere")}
          </button>
          <button
            className="button secondary"
            type="button"
            aria-disabled={!canScan}
            onClick={() => void scanNext()}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)
              )
                event.preventDefault()
            }}
          >
            {t(lang, "transcriptPageFindNext").replace(
              "{count}",
              String(nextCount || SEARCH_PART_LIMIT),
            )}
          </button>
        </form>
        {scanning ? (
          <p role="status">{t(lang, "transcriptPageSearching")}</p>
        ) : (
          result && (
            <div className="transcript-part-search-result" role="status">
              <span>{t(lang, "transcriptPageChecked").replace("{range}", range)}</span>
              <span>
                {match
                  ? t(lang, "transcriptPageMatch").replace("{index}", String(result.page.index + 1))
                  : t(lang, "transcriptPageNoMatch")}
              </span>
              {excerpt && (
                <p>
                  {excerpt.before}
                  <mark>{excerpt.found}</mark>
                  {excerpt.after}
                </p>
              )}
              {result.incomplete && <span>{t(lang, "transcriptPageSearchIncomplete")}</span>}
              <span>
                {nextCount > 0
                  ? t(lang, "transcriptPageSearchContinue").replace(
                      "{index}",
                      String(nextIndex + 1),
                    )
                  : t(lang, "transcriptPageSearchEnd")}
              </span>
            </div>
          )
        )}
        {!busy && !page && <p role="alert">{t(lang, "transcriptPageFailed")}</p>}
        {page?.skippedLongRecord && <p role="status">{t(lang, "transcriptPageSkipped")}</p>}
        {page && page.unreadableRecords > 0 && (
          <p role="status">{t(lang, "transcriptPageUnreadable")}</p>
        )}
        <div
          aria-busy={busy || scanning}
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
                <p>
                  {match?.row === index ? (
                    <>
                      {item.text.slice(0, match.start)}
                      <mark className="is-current" data-part-search-match>
                        {item.text.slice(match.start, match.end)}
                      </mark>
                      {item.text.slice(match.end)}
                    </>
                  ) : (
                    item.text
                  )}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </div>
  )
}
