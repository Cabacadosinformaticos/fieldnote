// Date, time, and ID formatting helpers for the admin console.
// Everything here anchors to Europe/Lisbon unless a specific timezone is passed in.

// meses abreviados em pt-PT para bater certo com o resto do painel
const months = [
  'jan.',
  'fev.',
  'mar.',
  'abr.',
  'mai.',
  'jun.',
  'jul.',
  'ago.',
  'set.',
  'out.',
  'nov.',
  'dez.',
]

// Shared Intl formatters so we don't rebuild them on every table row render.
const dateTime = new Intl.DateTimeFormat('pt-PT', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Lisbon',
})

const dayPart = new Intl.DateTimeFormat('pt-PT', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Europe/Lisbon',
})

const dayWithYearPart = new Intl.DateTimeFormat('pt-PT', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Europe/Lisbon',
})

const timePart = new Intl.DateTimeFormat('pt-PT', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'Europe/Lisbon',
})

const hourMinutePart = new Intl.DateTimeFormat('pt-PT', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Lisbon',
})

// en-GB + h23 gives zero-padded 00-23 numeric parts for formatToParts() without AM/PM.
const lisbonWallClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Lisbon',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** Date-only API values (starts_on, ends_on) stay in the calendar; no timezone shift. */
export function formatDateOnly(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const [year, month, day] = value.split('-')
  if (!year || !month || !day) {
    return value
  }
  return `${Number(day)} ${months[Number(month) - 1]} ${year}`
}

/** Format an ISO timestamp in Lisbon time, returning the raw input if unparseable. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dateTime.format(parsed)
}

/** Format an ISO timestamp in a caller-provided IANA zone, falling back to Lisbon on invalid zones. */
export function formatDateTimeInZone(
  value: string | null | undefined,
  timeZone: string | null | undefined,
): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return value
  }
  const zone = timeZone || 'Europe/Lisbon'
  try {
    return new Intl.DateTimeFormat('pt-PT', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: zone,
    }).format(parsed)
  } catch {
    // RangeError happens if an old/custom zone name isn't recognized by the browser's ICU data.
    return dateTime.format(parsed)
  }
}

/** Format a timestamp as day + short month (e.g. "4 nov."). */
export function formatDay(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dayPart.format(parsed)
}

/** Format a timestamp as day + short month + year. */
export function formatDayWithYear(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dayWithYearPart.format(parsed)
}

// Convert a Lisbon calendar date ("YYYY-MM-DD") to its UTC ISO start (00:00:00.000) or end (23:59:59.999).
// Examples:
// lisbonDayToIso('2026-07-01', false) -> '2026-06-30T23:00:00.000Z'
// lisbonDayToIso('2026-01-15', false) -> '2026-01-15T00:00:00.000Z'
export function lisbonDayToIso(value: string, endOfDay: boolean): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null
  }
  const [year, month, day] = value.split('-').map(Number)
  const hour = endOfDay ? 23 : 0
  const minute = endOfDay ? 59 : 0
  const second = endOfDay ? 59 : 0
  const ms = endOfDay ? 999 : 0
  let guess = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  // Two passes converge to the exact Lisbon wall-clock instant even across DST transitions.
  for (let step = 0; step < 2; step += 1) {
    const parts = Object.fromEntries(
      lisbonWallClock.formatToParts(new Date(guess)).map((part) => [part.type, Number(part.value)]),
    )
    const shown = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, ms)
    const desired = Date.UTC(year, month - 1, day, hour, minute, second, ms)
    guess += desired - shown
  }
  return new Date(guess).toISOString()
}

/** Format an ISO timestamp to HH:MM:SS in Lisbon time, or dash if invalid. */
export function formatTime(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? '—' : timePart.format(parsed)
}

/** Format an ISO timestamp to HH:MM in Lisbon time, or dash if invalid. */
export function formatHourMinute(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? '—' : hourMinutePart.format(parsed)
}

/** Truncate long UUID-like IDs to 8 chars + ellipsis while keeping short readable codes intact. */
export function shortId(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  return value.length > 12 ? `${value.slice(0, 8)}…` : value
}

/** Quick v1-v5 UUID shape check before issuing an admin lookup by ID. */
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
