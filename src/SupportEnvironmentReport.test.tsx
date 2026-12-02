/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { formatSupportEnvironment, SupportEnvironmentReport } from "./SupportEnvironmentReport"

const { writeText } = vi.hoisted(() => ({ writeText: vi.fn() }))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const facts = {
  desktopVersion: "0.9.16",
  ompAvailable: true,
  ompVersion: "omp/19.4.1",
  platform: "windows",
  arch: "x86_64",
  prereleases: false,
  configState: "ready",
} as const

const expected = [
  "OMP Desktop: 0.9.16",
  "Platform: Windows (x86_64)",
  "Prerelease updates: disabled",
  "Oh My Pi: found (19.4.1)",
  "Oh My Pi configuration: read",
].join("\n")

afterEach(() => writeText.mockReset())

it("builds a fixed report from recorded fields, ignoring extra properties", () => {
  const withPrivateFields = {
    ...facts,
    ompExecutable: "/private/runtime",
    sessionRoot: "/private/history",
    providerEnv: { TEST_SECRET: "do-not-export" },
    configError: "do-not-export error trace",
  }
  expect(formatSupportEnvironment(withPrivateFields, "en")).toBe(expected)
})

it.each([
  "19.4.1+private",
  "19.4.1-private",
  "19.4.1\n",
  "19.4.1\nAuthorization: private-value",
  "https://private-runtime/19.4.1",
  "v0.9.16\r",
  "19.000001.0",
])("refuses arbitrary version output %j", (ompVersion) => {
  const output = formatSupportEnvironment(
    {
      ...facts,
      ompVersion,
      desktopVersion: "private-version",
      platform: "private-platform",
      arch: "private-arch",
    },
    "en",
  )
  expect(output).toContain("OMP Desktop: unknown\nPlatform: unknown (unknown)")
  expect(output).toContain("Oh My Pi: found (unknown)")
  expect(output).not.toContain("private")
})

it("distinguishes known prereleases and missing runtime from unread configuration", () => {
  expect(
    formatSupportEnvironment(
      {
        ...facts,
        desktopVersion: "v0.9.17-rc.2",
        ompVersion: "oh-my-pi 19.4.2-beta",
        configState: "loading",
      },
      "en",
    ),
  ).toContain("Oh My Pi: found (19.4.2-beta)\nOh My Pi configuration: reading")
  expect(
    formatSupportEnvironment({ ...facts, ompAvailable: false, configState: "failed" }, "en"),
  ).toContain("Oh My Pi: unavailable\nOh My Pi configuration: could not read")
})

it("copies only the previewed text after an explicit button press", async () => {
  writeText.mockResolvedValue(undefined)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(<SupportEnvironmentReport facts={facts} language="en" onError={vi.fn()} />),
    )
    const toggle = container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!
    expect(container.querySelector("pre")).toBeNull()
    await act(async () => toggle.click())
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(container.querySelector("pre")?.textContent).toBe(expected)
    expect(writeText).not.toHaveBeenCalled()
    const copy = container.querySelector<HTMLButtonElement>('[aria-label="Copy summary"]')!
    await act(async () => copy.click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith(expected)
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
