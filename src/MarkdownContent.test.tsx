/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { marked } from "marked"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { MarkdownContent, markdownContent } from "./MarkdownContent"
import { SEARCH_HIGHLIGHT_LIMIT, TranscriptSearch } from "./transcriptSearch"
import { t } from "./i18n"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.mocked(writeText).mockReset().mockResolvedValue(undefined)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

it("copies the literal fenced prompt, preserving whitespace without copying fences or activating its links", async () => {
  const literal =
    "  first line\n\t[do not open](local://secret.txt)\n<script>alert(1)</script> &amp;\n\n"
  const content = markdownContent("```text\n" + literal + "```")
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  const code = container.querySelector("pre code")!
  expect(code.textContent).toBe(literal)
  expect(content.text).toBe(literal)
  expect(code.querySelector("a, script")).toBeNull()
  const buttons = container.querySelectorAll("button")
  expect(buttons).toHaveLength(1)
  await act(async () => buttons[0].click())
  expect(writeText).toHaveBeenCalledWith(literal)
})

it("waits for the clipboard result, reports failure and allows a subsequent successful copy", async () => {
  let rejectCopy!: (error: Error) => void
  vi.mocked(writeText).mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        rejectCopy = reject
      }),
  )
  const onError = vi.fn()
  act(() =>
    root.render(
      <MarkdownContent
        content={markdownContent("```\nprompt\n```")}
        lang="en"
        onOpen={vi.fn()}
        onError={onError}
      />,
    ),
  )
  const button = container.querySelector("button")!
  button.focus()
  act(() => button.click())
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(button.textContent).not.toBe(t("en", "clipboardCopied"))
  await act(async () => rejectCopy(new Error("Clipboard denied")))
  expect(onError).toHaveBeenCalledWith("Clipboard denied")
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute("aria-disabled")).toBe("false")
  expect(button.textContent).not.toBe(t("en", "clipboardCopied"))
  await act(async () => button.click())
  expect(button.textContent).toBe(t("en", "clipboardCopied"))
})

it.each(["en", "ru", "zh"] as const)(
  "keeps the focused copy button in the tab order (%s)",
  async (lang) => {
    let complete!: () => void
    vi.mocked(writeText).mockReturnValueOnce(new Promise<void>((done) => (complete = done)))
    act(() =>
      root.render(
        <MarkdownContent
          content={markdownContent("~~~\nexample\n~~~")}
          lang={lang}
          onOpen={vi.fn()}
          onError={vi.fn()}
        />,
      ),
    )
    const button = container.querySelector("button")!
    button.focus()
    expect(document.activeElement).toBe(button)
    act(() => button.click())
    expect(button.disabled).toBe(false)
    expect(button.getAttribute("aria-disabled")).toBe("true")
    expect(button.getAttribute("aria-label")).toBe(t(lang, "copyCode"))
    expect(button.textContent).toBe(t(lang, "copying"))
    expect(document.activeElement).toBe(button)
    act(() => button.click())
    expect(writeText).toHaveBeenCalledTimes(1)
    await act(async () => complete())
    expect(button.getAttribute("aria-disabled")).toBe("false")
    expect(button.textContent).toBe(t(lang, "clipboardCopied"))
    expect(document.activeElement).toBe(button)
  },
)

it.each([
  ["Enter", "resolve"],
  ["Enter", "reject"],
  [" ", "resolve"],
  [" ", "reject"],
] as const)(
  "ignores held copy key %j after %s, but permits another activation",
  async (key, outcome) => {
    let settle!: () => void
    vi.mocked(writeText).mockReturnValueOnce(
      new Promise<void>((resolve, reject) => {
        settle = outcome === "resolve" ? resolve : () => reject(new Error("Clipboard denied"))
      }),
    )
    const onError = vi.fn()
    act(() =>
      root.render(
        <MarkdownContent
          content={markdownContent("~~~\nexample\n~~~")}
          lang="en"
          onOpen={vi.fn()}
          onError={onError}
        />,
      ),
    )
    const button = container.querySelector("button")!
    button.focus()
    const keyDown = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
      act(() => button.dispatchEvent(event))
      return event
    }

    expect(keyDown({ key }).defaultPrevented).toBe(false)
    // jsdom does not generate native button activation from a keydown.
    act(() => button.click())
    expect(keyDown({ key, repeat: true }).defaultPrevented).toBe(true)
    expect(writeText).toHaveBeenCalledTimes(1)
    await act(async () => settle())
    expect(button.getAttribute("aria-disabled")).toBe("false")
    expect(document.activeElement).toBe(button)
    expect(keyDown({ key, repeat: true }).defaultPrevented).toBe(true)
    expect(keyDown({ key, repeat: true }).defaultPrevented).toBe(true)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(outcome === "reject" ? 1 : 0)

    for (const init of [
      { key: "Tab", repeat: true },
      { key: "Escape", repeat: true },
      { key: "ArrowDown", repeat: true },
      { key, repeat: true, isComposing: true },
      { key, repeat: true, keyCode: 229 },
    ]) {
      expect(keyDown(init).defaultPrevented).toBe(false)
    }
    expect(keyDown({ key }).defaultPrevented).toBe(false)
    await act(async () => button.click())
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(button.textContent).toBe(t("en", "clipboardCopied"))
  },
)

it("routes permitted links through desktop actions while raw HTML, unsafe protocols and remote images remain inert", () => {
  const onOpen = vi.fn()
  const onLinkContextMenu = vi.fn()
  const source =
    "[Отчёт](<local://Отчёт за день.md>) https://example.test/a. artifact://result mailto:user@example.test\n\n" +
    "[Вредный](javascript:alert(1)) [entity](jav&#x61;script:alert(1)) [data](data:text/html,evil) `https://inside.test`\n\n" +
    "<script>alert(1)</script>\n\n![diagram](https://images.test/private.png)"
  const content = markdownContent(source)
  act(() =>
    root.render(
      <MarkdownContent
        content={content}
        lang="en"
        onOpen={onOpen}
        onLinkContextMenu={onLinkContextMenu}
        onError={vi.fn()}
      />,
    ),
  )
  const links = container.querySelectorAll("a")
  expect(Array.from(links, (link) => link.getAttribute("href"))).toEqual([
    "local://Отчёт за день.md",
    "https://example.test/a",
    "artifact://result",
    "mailto:user@example.test",
    "https://images.test/private.png",
  ])
  const click = new MouseEvent("click", { bubbles: true, cancelable: true })
  act(() => links[0].dispatchEvent(click))
  expect(click.defaultPrevented).toBe(true)
  expect(onOpen).toHaveBeenCalledWith("local://Отчёт за день.md")
  act(() =>
    links[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  )
  expect(onLinkContextMenu.mock.calls[0][1]).toBe("local://Отчёт за день.md")
  expect(container.querySelector("script, img, iframe, object")).toBeNull()
  expect(container.textContent).toContain("<script>alert(1)</script>")
  expect(container.textContent).toContain("[Вредный](javascript:alert(1))")
  expect(container.textContent).toContain("diagram")
  expect(container.textContent).toBe(content.text)
})

it("searches decoded visible leaves across emphasis and links without losing Unicode or changing destinations", () => {
  const content = markdownContent(
    "before **nee**[dle](local://needle.txt) after &amp; \\*literal\\* 𝄞 needle",
  )
  const query = "re needle af"
  const start = content.text.indexOf(query)
  const last = content.text.lastIndexOf("needle")
  act(() =>
    root.render(
      <MarkdownContent
        content={content}
        lang="en"
        onOpen={vi.fn()}
        onError={vi.fn()}
        currentMatch={0}
        matches={[
          { start, end: start + query.length, index: 0 },
          { start: last, end: last + 6, index: 1 },
        ]}
      />,
    ),
  )
  expect(content.text).toBe("before needle after & *literal* 𝄞 needle")
  expect(container.textContent).toBe(content.text)
  expect(
    Array.from(container.querySelectorAll("mark.is-current"), (mark) => mark.textContent).join(""),
  ).toBe(query)
  expect(container.querySelector("strong mark")?.textContent).toBe("nee")
  expect(container.querySelector("a mark")?.textContent).toBe("dle")
  expect(container.querySelector("a")?.getAttribute("href")).toBe("local://needle.txt")
  expect(container.querySelector("mark:not(.is-current)")?.textContent).toBe("needle")
})

it("renders semantic blocks with nested tasks, table text and readable paragraph line breaks", () => {
  const content = markdownContent(
    "# Heading\n\nline one\nline two with *em* and ~~old~~\n\n> quote\n\n3. outer\n   - [x] complete\n   - [ ] pending\n\n---\n\n| Name | Value |\n| --- | ---: |\n| alpha | `a & b` |",
  )
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  expect(container.querySelector("h1")?.textContent).toBe("Heading")
  expect(container.querySelector("p")?.textContent).toBe("line one\nline two with em and old")
  expect(container.querySelector("em")?.textContent).toBe("em")
  expect(container.querySelector("del")?.textContent).toBe("old")
  expect(container.querySelector("blockquote")?.textContent).toBe("quote")
  expect(container.querySelector("ol")?.start).toBe(3)
  expect(container.querySelector("ol ul")?.textContent).toBe("[x] complete\n[ ] pending")
  expect(container.querySelector("hr")).not.toBeNull()
  expect(container.querySelector("table")?.textContent).toBe("Name\tValue\nalpha\ta & b")
  expect(container.textContent).toBe(content.text)
})

it("keeps multiline Setext headings, indented blocks and references across blank lines", () => {
  const source = [
    "ordinary [link][ref]",
    "one\ntwo\n   ===",
    "   > nested\n   > ---",
    "   ***",
    "___",
    "---",
    "   <div>literal</div>",
    "[ref]: https://example.test/",
    "last paragraph",
  ].join("\n\n")
  const content = markdownContent(source.replaceAll("\n", "\r\n"))
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  expect(container.querySelector("p a")?.getAttribute("href")).toBe("https://example.test/")
  expect(container.querySelector("h1")?.textContent).toBe("one\ntwo")
  expect(container.querySelector("blockquote h2")?.textContent).toBe("nested")
  expect(container.querySelectorAll("hr")).toHaveLength(3)
  const literal = container.querySelector(".markdown-literal-html")
  expect(literal?.textContent).toContain("<div>literal</div>")
  expect(literal?.childElementCount).toBe(0)
  expect(container.querySelector("p:last-child")?.textContent).toBe("last paragraph")
  expect(container.textContent).toBe(content.text)
})

it("keeps unknown-language, indented and unfinished code literal, and source mode byte-for-byte unformatted", () => {
  const source = "~~~unfamiliar\n  unknown\n~~~\n\n    indented\n\n```text\nunclosed\n"
  const content = markdownContent(source)
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  expect(Array.from(container.querySelectorAll("pre code"), (code) => code.textContent)).toEqual([
    "  unknown\n",
    "indented",
    "unclosed\n",
  ])
  const rawSource = "**raw** &amp; [label](local://file.md)\r\n```text\n literal\n```"
  const raw = markdownContent(rawSource, true)
  act(() =>
    root.render(<MarkdownContent content={raw} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  expect(raw.text).toBe(rawSource)
  expect(container.textContent).toBe(rawSource)
  expect(container.querySelector("strong, a, button")).toBeNull()
})

it("renders bounded first, distant and last highlight windows without truncating a million-match entry", () => {
  const content = markdownContent("x".repeat(1_000_000))
  const search = new TranscriptSearch([content], "x")
  expect(search.count).toBe(1_000_000)
  for (const currentMatch of [0, 500_000, 999_999, 0, 999_999]) {
    const matches = search.matchesForEntry(0, currentMatch)
    expect(matches.length).toBeLessThanOrEqual(SEARCH_HIGHLIGHT_LIMIT)
    act(() =>
      root.render(
        <MarkdownContent
          content={content}
          lang="en"
          onOpen={vi.fn()}
          onError={vi.fn()}
          matches={matches}
          currentMatch={currentMatch}
        />,
      ),
    )
    const marks = container.querySelectorAll("mark[data-match-index]")
    expect(marks.length).toBeLessThanOrEqual(SEARCH_HIGHLIGHT_LIMIT)
    expect(marks.length).toBe(matches.length)
    expect(container.querySelector("mark.is-current")?.getAttribute("data-match-index")).toBe(
      String(currentMatch),
    )
    expect(container.querySelector("mark.is-current")?.textContent).toBe("x")
    expect(container.textContent).toBe(content.text)
  }
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  expect(container.querySelector("mark")).toBeNull()
  expect(container.textContent).toBe(content.text)
})

it("bounds marks across split Markdown leaves and reserves the late active anchor", () => {
  const group = "**x** ".repeat(700)
  const content = markdownContent(`${group}\n\n${group}`)
  const search = new TranscriptSearch([content], markdownContent(group).text)
  expect(search.count).toBe(2)
  for (const currentMatch of [1, 0, 1]) {
    act(() =>
      root.render(
        <MarkdownContent
          content={content}
          lang="en"
          onOpen={vi.fn()}
          onError={vi.fn()}
          matches={search.matchesForEntry(0, currentMatch)}
          currentMatch={currentMatch}
        />,
      ),
    )
    expect(container.querySelectorAll("mark").length).toBeLessThanOrEqual(SEARCH_HIGHLIGHT_LIMIT)
    expect(container.querySelector("mark.is-current")?.getAttribute("data-match-index")).toBe(
      String(currentMatch),
    )
    expect(container.querySelector("mark.is-current")?.textContent).toBe("x")
    expect(container.querySelectorAll("strong")).toHaveLength(1400)
    expect(container.textContent).toBe(content.text)
  }
})

it.each([
  ["equal closing fence at EOF", "```\nalpha\n```", "alpha\n"],
  ["longer fence and spaces before LF", "```\nalpha\n````  \n", "alpha\n"],
  ["three-space closing indent", "~~~\nalpha\n   ~~~\n", "alpha\n"],
  ["opening indentation and blank lines", "  ```\n    alpha\n\n  ```", "  alpha\n\n"],
  ["shorter fence", "````\nalpha\n```\ntail\n", "alpha\n```\ntail\n"],
  ["other fence character", "```\nalpha\n~~~\ntail\n", "alpha\n~~~\ntail\n"],
  ["four-space closing indent", "```\nalpha\n    ```\ntail\n", "alpha\n    ```\ntail\n"],
  ["text after fence", "~~~\nalpha\n~~~x\ntail\n", "alpha\n~~~x\ntail\n"],
  ["longer tab-padded fence at EOF", "~~~\nalpha\n~~~~\t", "alpha\n"],
  ["nonbreaking space after fence", "~~~\nalpha\n~~~\u00a0\ntail\n", "alpha\n~~~\u00a0\ntail\n"],
  ["text after tab", "~~~\nalpha\n~~~\tmore\ntail\n", "alpha\n~~~\tmore\ntail\n"],
  ["line separator after tab", "~~~\nalpha\n~~~\t\u2028tail\n", "alpha\n~~~\t\u2028tail\n"],
  ["paragraph separator before fence", "~~~\nalpha\u2029~~~\t\ntail\n", "alpha\u2029~~~\t\ntail\n"],
])("preserves fenced code boundaries: %s", (_name, source, expected) => {
  const content = markdownContent(source)
  expect(content.text).toBe(expected)
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={vi.fn()} onError={vi.fn()} />),
  )
  expect(container.querySelector("pre code")?.textContent).toBe(expected)
})

it("copies tabbed code through false closers and finds the immediately following paragraph", async () => {
  const source = "  ````text\r\n  \talpha  \r\n  ```\t\r\n\t````\r\n \t \r\n   ````` \t\r\n**tail**"
  const literal = "\talpha  \n```\t\n\t````\n\t \n"
  const content = markdownContent(source)
  expect(content.text).toBe(literal + "\n\ntail")
  const search = new TranscriptSearch([content], "tail")
  expect(search.count).toBe(1)
  act(() =>
    root.render(
      <MarkdownContent
        content={content}
        lang="en"
        onOpen={vi.fn()}
        onError={vi.fn()}
        matches={search.matchesForEntry(0, 0)}
        currentMatch={0}
      />,
    ),
  )
  expect(container.querySelector("pre code")?.textContent).toBe(literal)
  expect(container.querySelector("p strong mark.is-current")?.textContent).toBe("tail")
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click())
  expect(writeText).toHaveBeenLastCalledWith(literal)
  expect(markdownContent(source, true).text).toBe(source)
})

it.each(["en", "ru"] as const)(
  "keeps deeply nested Markdown readable and searchable after a parser failure (%s)",
  (lang) => {
    const source = "> ".repeat(8000) + "needle <script>inert</script> https://example.test"
    const content = markdownContent(source)
    expect(content.formattingFailed).toBe(true)
    expect(content.sourceMode).toBe(true)
    expect(content.text).toBe(source)
    const search = new TranscriptSearch([content], "needle")
    expect(search.count).toBe(1)
    act(() =>
      root.render(
        <MarkdownContent
          content={content}
          lang={lang}
          onOpen={vi.fn()}
          onError={vi.fn()}
          matches={search.matchesForEntry(0, 0)}
          currentMatch={0}
        />,
      ),
    )
    expect(container.querySelector(".markdown-source")?.textContent).toBe(source)
    expect(container.querySelector("mark.is-current")?.textContent).toBe("needle")
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      t(lang, "markdownFormattingFailed"),
    )
    expect(container.querySelector("script, a, img")).toBeNull()
    act(() =>
      root.render(
        <MarkdownContent
          content={markdownContent("**ordinary**")}
          lang={lang}
          onOpen={vi.fn()}
          onError={vi.fn()}
        />,
      ),
    )
    expect(container.querySelector("strong")?.textContent).toBe("ordinary")
    expect(container.querySelector('[role="status"]')).toBeNull()
  },
)

it("discards partial leaves and offsets if Markdown node conversion fails", () => {
  const tokens = marked.lexer("already parsed\n\n**later**")
  Object.defineProperty(tokens[1], "type", {
    get: () => {
      throw new Error("Synthetic conversion failure")
    },
  })
  vi.spyOn(marked, "lexer").mockReturnValueOnce(tokens)
  const source = "source stays complete"
  expect(markdownContent(source)).toEqual({
    text: source,
    nodes: [{ kind: "text", value: source, start: 0 }],
    sourceMode: true,
    formattingFailed: true,
  })
})

it("does not parse explicit source mode or mark ordinary Markdown as a fallback", () => {
  const lexer = vi.spyOn(marked, "lexer")
  const source = "> ".repeat(8000) + "literal"
  const raw = markdownContent(source, true)
  expect(lexer).not.toHaveBeenCalled()
  expect(raw.text).toBe(source)
  expect(raw.formattingFailed).toBeUndefined()
  expect(markdownContent("**ordinary**").formattingFailed).toBeUndefined()
  expect(lexer).toHaveBeenCalledTimes(1)
})

it.each([
  "![diagram](/tmp/synthetic.png)",
  "![](/tmp/synthetic.png)",
  '![](/tmp/synthetic.png "Synthetic title")',
  "![unsafe](javascript:alert)",
  "![inline](data:image/png;base64,AA==)",
])("retains unsupported image destinations as inert source text: %s", (source) => {
  const onOpen = vi.fn()
  const content = markdownContent(source)
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={onOpen} onError={vi.fn()} />),
  )
  expect(content.formattingFailed).toBeUndefined()
  expect(content.sourceMode).toBe(false)
  expect(content.text).toBe(source)
  expect(container.textContent).toBe(source)
  expect(container.querySelector("a, img, iframe, object, embed, script, style")).toBeNull()
  expect(onOpen).not.toHaveBeenCalled()

  const raw = markdownContent(source, true)
  act(() =>
    root.render(<MarkdownContent content={raw} lang="en" onOpen={onOpen} onError={vi.fn()} />),
  )
  expect(raw.text).toBe(source)
  expect(container.querySelector("pre.markdown-source")?.textContent).toBe(source)
  expect(container.querySelector("a, img, iframe, object, embed, script, style")).toBeNull()
  expect(onOpen).not.toHaveBeenCalled()
})

it.each([
  ["![diagram](/tmp/synthetic.png)", "![diagram](/tmp/synthetic.png)"],
  ["![diagram](images/synthetic.png)", "diagram"],
])("keeps the existing outer link target around an image caption: %s", (image, expected) => {
  const onOpen = vi.fn()
  const outer = "https://example.test/outer"
  const source = `[${image}](${outer})`
  const content = markdownContent(source)
  act(() =>
    root.render(<MarkdownContent content={content} lang="en" onOpen={onOpen} onError={vi.fn()} />),
  )
  expect(content.formattingFailed).toBeUndefined()
  expect(content.text).toBe(expected)
  expect(container.textContent).toBe(expected)
  const links = container.querySelectorAll("a")
  expect(links).toHaveLength(1)
  expect(links[0].getAttribute("href")).toBe(outer)
  expect(links[0].getAttribute("title")).toBe(outer)
  expect(links[0].textContent).toBe(expected)
  expect(container.querySelector("img, iframe, object, embed, script, style")).toBeNull()
  expect(onOpen).not.toHaveBeenCalled()
  const click = new MouseEvent("click", { bubbles: true, cancelable: true })
  act(() => links[0].dispatchEvent(click))
  expect(click.defaultPrevented).toBe(true)
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(onOpen).toHaveBeenCalledWith(outer)

  const raw = markdownContent(source, true)
  act(() =>
    root.render(<MarkdownContent content={raw} lang="en" onOpen={onOpen} onError={vi.fn()} />),
  )
  expect(raw.text).toBe(source)
  expect(container.querySelector("pre.markdown-source")?.textContent).toBe(source)
  expect(container.querySelector("a, img, iframe, object, embed, script, style")).toBeNull()
  expect(onOpen).toHaveBeenCalledTimes(1)
})
