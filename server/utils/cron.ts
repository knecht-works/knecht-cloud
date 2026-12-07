import { Cron } from 'croner'

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  }
  catch {
    return false
  }
}

function pattern(expr: string, timezone?: string | null): Cron {
  return new Cron(expr, { mode: '5-part', sloppyRanges: true, ...(timezone ? { timezone } : {}) })
}

export function isValidCron(expr: string, timezone?: string | null): boolean {
  if (timezone && !isValidTimeZone(timezone)) return false
  try {
    pattern(expr, timezone)
    return true
  }
  catch {
    return false
  }
}

export function nextRun(expr: string, from: Date = new Date(), timezone?: string | null): Date | null {
  return pattern(expr, timezone).nextRun(from)
}
