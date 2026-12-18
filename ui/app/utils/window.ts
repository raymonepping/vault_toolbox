// The window of a clients run. Dates are UTC days (YYYY-MM-DD); the engine reads them as UTC.
export interface Win { mode: 'last12' | 'month' | 'custom', start: string, end: string, addr: string, entitlement: string }

const day = (d: Date) => d.toISOString().slice(0, 10)

/** The engine's default: the last 12 full calendar months before this one. */
export function last12(now = new Date()) {
  const [y, m] = [now.getUTCFullYear(), now.getUTCMonth()]
  return { start: day(new Date(Date.UTC(y, m - 12, 1))), end: day(new Date(Date.UTC(y, m, 0))) }
}

/** This calendar month so far, UTC. */
export function thisMonth(now = new Date()) {
  return { start: day(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))), end: day(now) }
}
