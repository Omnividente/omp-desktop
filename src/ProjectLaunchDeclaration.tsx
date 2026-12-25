import { useEffect, useState } from "react"
import { readProjectLaunchDeclaration, type ProjectDeclarationField } from "./api"
import { t, type Lang } from "./i18n"

type Fields = Awaited<ReturnType<typeof readProjectLaunchDeclaration>>

// Wire spelling from project_instructions.rs; never resolve a role, list or suffix.
const modelMember =
  /^(?:\*|@[A-Za-z0-9][A-Za-z0-9._-]*|[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)+)$/u
const previewLevels = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
  "auto",
])

function previewableMember(member: string) {
  const value = member.trim()
  if (!value.startsWith("@")) return modelMember.test(value)
  const colon = value.indexOf(":")
  return colon < 0
    ? modelMember.test(value)
    : modelMember.test(value.slice(0, colon)) && previewLevels.has(value.slice(colon + 1))
}

// TypeScript does not validate IPC replies. Only a literal null means "file missing".
function isField(
  value: unknown,
  accepts: (literal: string) => boolean,
): value is ProjectDeclarationField {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("state" in value))
    return false
  if (value.state === "unset" || value.state === "unsupported") return !("value" in value)
  return (
    value.state === "literal" &&
    "value" in value &&
    typeof value.value === "string" &&
    value.value.length <= 256 &&
    !/[^ -~]/u.test(value.value) &&
    accepts(value.value)
  )
}

function isReply(value: unknown): value is Fields {
  return (
    value === null ||
    (typeof value === "object" &&
      !Array.isArray(value) &&
      "modelSelector" in value &&
      "defaultThinkingLevel" in value &&
      isField(value.modelSelector, (s) => s.split(",").every(previewableMember)) &&
      isField(value.defaultThinkingLevel, (s) => previewLevels.has(s)))
  )
}

// WorkspaceHome keys this by both registered path and key: A → B → A gets a
// new request lifetime. A refocus also invalidates the previously read snapshot.
export function ProjectLaunchDeclaration({
  id,
  path,
  workspaceKey,
  lang,
}: {
  id: string
  path: string
  workspaceKey: string
  lang: Lang
}) {
  const [fields, setFields] = useState<Fields | "unavailable" | "loading">("loading")
  useEffect(() => {
    let seq = 0
    const refresh = () => {
      const current = ++seq
      setFields("loading")
      void readProjectLaunchDeclaration(path, workspaceKey).then(
        (result) => {
          if (seq === current) setFields(isReply(result) ? result : "unavailable")
        },
        () => {
          if (seq === current) setFields("unavailable")
        },
      )
    }
    refresh()
    window.addEventListener("focus", refresh)
    return () => {
      seq++
      window.removeEventListener("focus", refresh)
    }
  }, [path, workspaceKey])
  const file = <code dir="ltr">.omp/config.yml</code>
  const display = (field: ProjectDeclarationField) =>
    field.state === "literal" ? (
      <code dir="ltr">{field.value}</code>
    ) : (
      t(lang, field.state === "unset" ? "launchDeclarationUnset" : "launchDeclarationUnsupported")
    )
  return (
    <div className="workspace-launch-declaration" id={id}>
      {fields === "loading" ? (
        <span>
          {t(lang, "launchDeclarationReading")} {file}
        </span>
      ) : fields === "unavailable" ? (
        <span>
          {t(lang, "launchDeclarationUnavailable")} {file}
        </span>
      ) : fields === null ? (
        <span>
          {t(lang, "launchDeclarationMissing")} {file}
        </span>
      ) : (
        <>
          <span>
            {t(lang, "launchDeclarationFile")} {file}
          </span>
          {fields.modelSelector.state === "unset" &&
          fields.defaultThinkingLevel.state === "unset" ? (
            <span>{t(lang, "launchDeclarationEmpty")}</span>
          ) : (
            <>
              <span>
                {t(lang, "launchDeclarationModel")}: {display(fields.modelSelector)}
              </span>
              <span>
                {t(lang, "thinkingLevel")}: {display(fields.defaultThinkingLevel)}
              </span>
            </>
          )}
        </>
      )}
      <span>{t(lang, "launchDeclarationRuntime")}</span>
    </div>
  )
}
