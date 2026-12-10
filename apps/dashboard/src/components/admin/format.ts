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

export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dateTime.format(parsed)
}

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
    return dateTime.format(parsed)
  }
}

export function formatDay(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dayPart.format(parsed)
}

export function formatDayWithYear(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dayWithYearPart.format(parsed)
}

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

export function formatTime(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? '—' : timePart.format(parsed)
}

export function formatHourMinute(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? '—' : hourMinutePart.format(parsed)
}

export function shortId(value: string | null | undefined): string {
  if (!value) {
    return '—'
  }
  return value.length > 12 ? `${value.slice(0, 8)}…` : value
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
