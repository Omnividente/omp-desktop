import type { SessionSummary } from "./types"

export const sessionDatePeriods = {
  today: [0, 1],
  yesterday: [-1, 0],
  week: [-6, 1],
  month: [-29, 1],
} as const

export type SessionDatePeriod = keyof typeof sessionDatePeriods

export function sessionDatePeriod(value: string): SessionDatePeriod | null {
  return Object.hasOwn(sessionDatePeriods, value) ? (value as SessionDatePeriod) : null
}

export function sessionDateBounds(
  period: SessionDatePeriod,
  now: number,
): readonly [number, number] {
  const localStart = (days: number) => {
    const date = new Date(now)
    date.setDate(date.getDate() + days)
    return date.setHours(0, 0, 0, 0)
  }
  const [first, afterLast] = sessionDatePeriods[period]
  return [localStart(first), localStart(afterLast)]
}

// undefined means no filter; null means the supplied date isn't valid.
export function sessionDateCutoff(value: string): number | undefined | null {
  if (!value) return undefined
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!parts) return null
  const [, year, month, day] = parts.map(Number)
  if (!year) return null
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null
  }
  date.setDate(day + 1)
  return date.setHours(0, 0, 0, 0)
}

export function filterSessionsByDate(
  sessions: SessionSummary[],
  first: number | undefined,
  afterLast: number | undefined,
): SessionSummary[] {
  if (first === undefined || afterLast === undefined) return sessions
  return sessions.filter(
    ({ updatedAt }) => updatedAt > 0 && updatedAt >= first && updatedAt < afterLast,
  )
}
