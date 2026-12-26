import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import {
  listSavedDelegatedAgents,
  readSavedDelegatedDialogue,
  type SavedDelegatedAgent,
  type SavedDelegatedAgents,
  type SavedDelegatedDialogue,
} from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { localeTag } from "./uiUtils"
import type { SessionSummary } from "./types"
import { useModalFocus } from "./useModalFocus"

function ignoreEnterRepeat(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === "Enter" && event.repeat) {
    event.preventDefault()
    event.stopPropagation()
  }
}

export function SavedDelegatedHistoryDialog({
  lang,
  onClose,
  session,
}: {
  lang: Lang
  onClose: () => void
  session: SessionSummary
}) {
  const heading = useId()
  const scope = useId()
  const ref = useRef<HTMLElement>(null)
  const selectedHeading = useRef<HTMLHeadingElement>(null)
  const listHeading = useRef<HTMLDivElement>(null)
  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const restoreRow = useRef<string | null>(null)
  const listScrollTop = useRef(0)
  const generation = useRef(0)
  const pending = useRef(false)
  const [list, setList] = useState<SavedDelegatedAgents | null>()
  const [selected, setSelected] = useState<SavedDelegatedAgent | null>(null)
  const [dialogue, setDialogue] = useState<SavedDelegatedDialogue | null>()

  const loadList = useCallback(() => {
    if (pending.current) return
    const ticket = ++generation.current
    pending.current = true
    setList(undefined)
    const finish = (result: SavedDelegatedAgents | null) => {
      if (ticket !== generation.current) return
      pending.current = false
      setList(result)
    }
    void listSavedDelegatedAgents(session).then(finish, () => finish(null))
  }, [session])

  const invalidateRequest = useCallback(() => {
    generation.current++
    pending.current = false
  }, [])

  useEffect(() => {
    loadList()
    return invalidateRequest
  }, [loadList, invalidateRequest])

  const readAgent = (agent: SavedDelegatedAgent) => {
    if (pending.current || selected || !list?.agents.includes(agent)) return
    const ticket = ++generation.current
    pending.current = true
    listScrollTop.current = listHeading.current?.scrollTop ?? 0
    setSelected(agent)
    setDialogue(undefined)
    const finish = (result: SavedDelegatedDialogue | null) => {
      if (ticket !== generation.current) return
      pending.current = false
      setDialogue(result)
    }
    void readSavedDelegatedDialogue(session, agent).then(finish, () => finish(null))
  }

  const back = () => {
    if (!selected) return
    invalidateRequest()
    restoreRow.current = selected.agentId
    setSelected(null)
    setDialogue(undefined)
  }

  const close = () => {
    invalidateRequest()
    onClose()
  }

  const handleKeys = useModalFocus(ref, selected ? back : close, { restoreFocus: false })

  useLayoutEffect(() => {
    if (selected) {
      selectedHeading.current?.focus({ preventScroll: true })
    } else if (restoreRow.current !== null) {
      const row = rowButtons.current.get(restoreRow.current)
      const list = listHeading.current
      restoreRow.current = null
      if (list) {
        // Shorter detail content can reset the list scrollport. Restore its own
        // position before focusing the row, and reveal it if the viewport changed.
        list.scrollTop = listScrollTop.current
        if (row) {
          const bounds = row.getBoundingClientRect()
          const top = list.getBoundingClientRect().top + list.clientTop
          const bottom = top + list.clientHeight
          if (bounds.top < top || bounds.height > list.clientHeight) {
            list.scrollTop += Math.floor(bounds.top - top)
          } else if (bounds.bottom > bottom) {
            list.scrollTop += Math.ceil(bounds.bottom - bottom)
          }
        }
      }
      ;(row ?? list)?.focus({ preventScroll: true })
    }
  }, [selected])

  const formatDate = (value: string) => {
    const date = new Date(value)
    return Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat(localeTag(lang), {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(date)
      : t(lang, "sessionDetailsMissing")
  }

  return (
    <div
      className="settings-backdrop recorded-files-backdrop"
      onMouseDown={close}
      role="presentation"
    >
      <section
        aria-labelledby={heading}
        aria-describedby={scope}
        aria-modal="true"
        className="settings-panel recorded-files-panel delegated-history-panel"
        onKeyDown={handleKeys}
        onMouseDown={(event) => event.stopPropagation()}
        ref={ref}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div>
            <span className="eyebrow">{session.title}</span>
            <h2 id={heading}>{t(lang, "delegatedHistoryTitle")}</h2>
          </div>
          <button
            aria-label={t(lang, "close")}
            className="icon-button"
            onKeyDown={ignoreEnterRepeat}
            onClick={close}
            title={t(lang, "close")}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <p id={scope} className="recorded-files-scope">
          {t(lang, "delegatedHistoryScope")}
        </p>
        {selected ? (
          <div className="recorded-files-content delegated-history-detail">
            <div className="delegated-history-toolbar">
              <button
                className="button secondary"
                onKeyDown={ignoreEnterRepeat}
                onClick={back}
                type="button"
              >
                {t(lang, "delegatedHistoryBack")}
              </button>
              <h3 ref={selectedHeading} tabIndex={-1}>
                {selected.agentId}
              </h3>
            </div>
            <p className="recorded-files-scope">{t(lang, "delegatedHistoryDialogueScope")}</p>
            {dialogue === undefined && (
              <p role="status">{t(lang, "delegatedHistoryLoadingDialogue")}</p>
            )}
            {dialogue === null && (
              <p role="alert">{t(lang, "delegatedHistoryDialogueUnavailable")}</p>
            )}
            {dialogue && (
              <>
                {dialogue.earlierBytesOmitted && (
                  <p role="status">{t(lang, "delegatedHistoryEarlierBytes")}</p>
                )}
                {dialogue.incompleteLastRecord && (
                  <p role="status">{t(lang, "delegatedHistoryIncomplete")}</p>
                )}
                {dialogue.skippedLongRecords > 0 && (
                  <p role="status">
                    {t(lang, "delegatedHistoryLongRecords").replace(
                      "{count}",
                      String(dialogue.skippedLongRecords),
                    )}
                  </p>
                )}
                {dialogue.unreadableRecords > 0 && (
                  <p role="status">
                    {t(lang, "delegatedHistoryUnreadable").replace(
                      "{count}",
                      String(dialogue.unreadableRecords),
                    )}
                  </p>
                )}
                {dialogue.omittedMessages > 0 && (
                  <p role="status">
                    {t(lang, "delegatedHistoryOmittedMessages").replace(
                      "{count}",
                      String(dialogue.omittedMessages),
                    )}
                  </p>
                )}
                {dialogue.messages.length === 0 && (
                  <p>{t(lang, "delegatedHistoryEmptyDialogue")}</p>
                )}
                {dialogue.messages.map((message, index) => (
                  <article className="delegated-history-message" key={index}>
                    <h4>
                      {t(
                        lang,
                        message.role === "user" ? "transcriptRoleUser" : "transcriptRoleAssistant",
                      )}
                    </h4>
                    <div className="side-question-text" dir="auto">
                      {message.text}
                    </div>
                    {message.shortened && (
                      <p className="recorded-files-scope">
                        {t(lang, "delegatedHistoryMessageShortened")}
                      </p>
                    )}
                  </article>
                ))}
              </>
            )}
          </div>
        ) : (
          <div
            className="recorded-files-content"
            aria-label={t(lang, "delegatedHistoryList")}
            role="region"
            tabIndex={0}
            ref={listHeading}
          >
            <div className="delegated-history-toolbar">
              <button
                className="button secondary"
                aria-label={t(lang, "delegatedHistoryRefresh")}
                disabled={list === undefined}
                onClick={loadList}
                onKeyDown={ignoreEnterRepeat}
                type="button"
              >
                <Icon name="refresh" size={14} /> {t(lang, "delegatedHistoryRefresh")}
              </button>
            </div>
            {list === undefined && <p role="status">{t(lang, "delegatedHistoryLoading")}</p>}
            {list === null && <p role="alert">{t(lang, "delegatedHistoryUnavailable")}</p>}
            {list && (
              <>
                {list.artifactsAbsent && <p>{t(lang, "delegatedHistoryArtifactsAbsent")}</p>}
                {!list.artifactsAbsent &&
                  list.agents.length === 0 &&
                  list.skipped === 0 &&
                  list.unchecked === 0 &&
                  !list.directoryLimited && <p>{t(lang, "delegatedHistoryEmpty")}</p>}
                {list.directoryLimited && (
                  <p role="status">{t(lang, "delegatedHistoryDirectoryLimited")}</p>
                )}
                {list.skipped > 0 && (
                  <p role="status">
                    {t(lang, "delegatedHistorySkipped").replace("{count}", String(list.skipped))}
                  </p>
                )}
                {list.unchecked > 0 && (
                  <p role="status">
                    {t(lang, "delegatedHistoryUnchecked").replace(
                      "{count}",
                      String(list.unchecked),
                    )}
                  </p>
                )}
                {list.omitted > 0 && (
                  <p>
                    {t(lang, "delegatedHistoryOmitted").replace("{count}", String(list.omitted))}
                  </p>
                )}
                <ol className="recorded-files-list delegated-history-list">
                  {list.agents.map((agent) => (
                    <li key={agent.agentId}>
                      <button
                        ref={(node) => {
                          if (node) rowButtons.current.set(agent.agentId, node)
                          else rowButtons.current.delete(agent.agentId)
                        }}
                        aria-label={t(lang, "delegatedHistoryRead").replace(
                          "{agent}",
                          agent.agentId,
                        )}
                        className="side-question-toggle"
                        onClick={() => readAgent(agent)}
                        onKeyDown={ignoreEnterRepeat}
                        type="button"
                      >
                        <Icon name="document" size={14} />
                        <span>
                          <span className="side-question-heading">{agent.agentId}</span>
                          <span className="side-question-meta">{formatDate(agent.createdAt)}</span>
                        </span>
                        <Icon name="chevron" size={14} />
                      </button>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
