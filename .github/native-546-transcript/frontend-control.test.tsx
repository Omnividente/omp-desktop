/** @vitest-environment jsdom */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { MarkdownContent, markdownContent } from "../../src/MarkdownContent"
import { TranscriptSearch } from "../../src/transcriptSearch"

const proofDir = resolve(".github/native-546-transcript")
const [title, source, bodies, tails, rendered, needles] = JSON.parse(
  execFileSync(
    process.env.OMP_546_LOCAL_PYTHON || "python3",
    [
      "-B",
      "-c",
      "import json;import native_common as c;print(json.dumps([c.TITLE,c.SOURCE,c.BODIES,c.TAILS,c.RENDERED,c.NEEDLES]))",
    ],
    { cwd: proofDir, encoding: "utf-8" },
  ),
) as [string, string, string[], string[], string, string[]]
const domScript = readFileSync(resolve(proofDir, "dom.js"), "utf-8")

it("LOCAL_ONLY fixture and DOM oracle agree with the exact app component, not a native run", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const rect = vi
    .spyOn(Element.prototype, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const content = markdownContent(source)
  expect(content.text).toBe(rendered)
  const expectedOrigin = {
    location: { protocol: "tauri:", hostname: "localhost" },
    __TAURI_INTERNALS__: {
      invoke: () => {
        throw Error("local control must not call IPC")
      },
    },
  }
  const witness = new Function(
    "window",
    "document",
    "navigator",
    "return function () {" + domScript + "}",
  )(expectedOrigin, document, navigator)
  const ask = (phase: string, value?: unknown) => witness(phase, title, value)
  function Fixture() {
    const [query, setSearch] = useState("")
    const [raw, setRaw] = useState(false)
    const shown = raw ? markdownContent(source, true) : content
    const search = new TranscriptSearch([shown], query)
    return (
      <>
        <button className="runtime-pill is-error">
          <strong>OMP unavailable</strong>
        </button>
        <article className="session-item">
          <div className="session-select" aria-label={title} />
          <button className="session-transcript" title="Read history" />
        </article>
        <section role="dialog">
          <input
            aria-label="Search history"
            type="search"
            value={query}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div aria-label="Matches">{search.count ? "1 / " + search.count : "0 / 0"}</div>
          <button aria-pressed={raw} onClick={() => setRaw(true)}>
            Source
          </button>
          <article className="transcript-entry" data-role="user">
            <button aria-label="Copy text" />
            <button aria-label="Copy Markdown" />
            <MarkdownContent
              content={shown}
              lang="en"
              onOpen={() => undefined}
              onError={() => undefined}
              matches={query ? search.matchesForEntry(0, 0) : []}
              currentMatch={0}
            />
          </article>
        </section>
      </>
    )
  }
  try {
    act(() => root.render(<Fixture />))
    expect(ask("ready")?.ua).toBeDefined()
    expect(ask("history-button")?.title).toBe("Read history")
    expect(ask("layout")).toEqual({ body: bodies, tail: tails })
    for (const [index, [query, tag]] of [
      [tails[0], "P"],
      [needles[0], "CODE"],
      [needles[1], "CODE"],
    ].entries()) {
      act(() => expect(ask("search", query)).toBe(true))
      expect(ask("search-result")).toEqual([query, tag, "1 / 1"])
      expect(ask("copy-block", index)?.getAttribute("aria-label")).toBe("Copy block")
    }
    expect(ask("copy-rendered", 0)?.getAttribute("aria-label")).toBe("Copy text")
    expect(ask("copy-markdown", 0)?.getAttribute("aria-label")).toBe("Copy Markdown")
    act(() => ask("source-button").click())
    expect(ask("source-value")).toBe(source)
  } finally {
    act(() => root.unmount())
    container.remove()
    rect.mockRestore()
  }
})
