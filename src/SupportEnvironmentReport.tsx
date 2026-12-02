import { useId, useState } from "react"
import { CopyButton } from "./CopyButton"
import { t, type Lang } from "./i18n"

export type SupportConfigState = "loading" | "ready" | "failed" | "unknown"

interface SupportReportFacts {
  desktopVersion?: string
  ompVersion: string | null
  ompAvailable: boolean
  platform: string
  arch: string
  prereleases: boolean
  configState: SupportConfigState
}

// The separate runtime controls its version string. Report only known numeric
// release forms, never raw version command output or custom build identifiers.
function safeVersion(value: string | null | undefined): string | undefined {
  if (!value || value.length > 64) return undefined
  return /^(?:(?:omp|oh-my-pi)[/ ]|v)?(\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)(?:[.]\d{1,5})?)?)(?![\s\S])/.exec(
    value,
  )?.[1]
}

const platforms = new Map([
  ["windows", "Windows"],
  ["linux", "Linux"],
  ["macos", "macOS"],
])
const arches = new Set(["x86_64", "aarch64", "x86", "arm", "riscv64"])
const configLabels = {
  loading: "supportConfigLoading",
  ready: "supportConfigRead",
  failed: "supportConfigReadFailed",
  unknown: "supportConfigNotRead",
} as const

export function formatSupportEnvironment(facts: SupportReportFacts, language: Lang): string {
  const unknown = t(language, "supportUnknown")
  const platform = platforms.get(facts.platform) ?? unknown
  const arch = arches.has(facts.arch) ? facts.arch : unknown
  const version = safeVersion(facts.ompVersion)
  return [
    `OMP Desktop: ${safeVersion(facts.desktopVersion) ?? unknown}`,
    `${t(language, "platform")}: ${platform} (${arch})`,
    `${t(language, "supportPrereleases")}: ${t(language, facts.prereleases ? "supportYes" : "supportNo")}`,
    `Oh My Pi: ${
      facts.ompAvailable
        ? `${t(language, "supportRuntimeFound")} (${version ?? unknown})`
        : t(language, "supportRuntimeUnavailable")
    }`,
    `${t(language, "supportRuntimeConfig")}: ${t(language, configLabels[facts.configState])}`,
  ].join("\n")
}

export function SupportEnvironmentReport({
  facts,
  language,
  onError,
}: {
  facts: SupportReportFacts
  language: Lang
  onError: (message: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const hintId = `${id}-hint`
  const report = formatSupportEnvironment(facts, language)

  return (
    <div className="support-environment-report">
      <button
        aria-expanded={expanded}
        aria-controls={id}
        className="button secondary"
        onClick={() => setExpanded((open) => !open)}
        type="button"
      >
        {t(language, "supportReportTitle")}
      </button>
      <div id={id} hidden={!expanded}>
        {expanded && (
          <>
            <p className="field-help" id={hintId}>
              {t(language, "supportReportHint")}
            </p>
            <pre>{report}</pre>
            <CopyButton
              text={report}
              label={t(language, "supportReportCopy")}
              describedBy={hintId}
              lang={language}
              onError={onError}
            />
          </>
        )}
      </div>
    </div>
  )
}
