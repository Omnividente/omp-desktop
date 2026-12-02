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
