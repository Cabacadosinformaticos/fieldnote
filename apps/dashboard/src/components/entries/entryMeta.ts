// Presentation helpers, scale decoders, and timezone-aware date/time formatting for Entries.

import type { EntryOut, EntryType, TagOut } from '../../api/entries'
import type { EntriesKey } from '../../i18n/entries'

export type { EntryOut, EntryType, TagOut }

export type TimelineKind = EntryType | 'request'
export type EntryStatus = 'ready' | 'processing' | 'failed'

// Visual identity (label key + solid/tint hex colours) for each entry kind.
export const entryKindMeta: Record<
  EntryType,
  { labelKey: EntriesKey; color: string; tint: string }
> = {
  photo: { labelKey: 'kind.photo', color: '#2F5BEA', tint: '#EAF0FF' },
  text: { labelKey: 'kind.text', color: '#5B6478', tint: '#EEF1F6' },
  video: { labelKey: 'kind.video', color: '#131A2A', tint: '#E6EAF3' },
  audio: { labelKey: 'kind.audio', color: '#0E7C66', tint: '#E3F4EC' },
  scale: { labelKey: 'kind.scale', color: '#B96A00', tint: '#FFF3D6' },
  choice: { labelKey: 'kind.choice', color: '#6B3FA0', tint: '#F1EAFB' },
  drawing: { labelKey: 'kind.drawing', color: '#8B5CF6', tint: '#F1EAFE' },
}

// Badge styling for entry media processing state.
export const entryStatusMeta: Record<EntryStatus, { labelKey: EntriesKey; tone: string }> = {
  ready: { labelKey: 'status.ready', tone: 'ok' },
  processing: { labelKey: 'status.processing', tone: 'wa' },
  failed: { labelKey: 'status.failed', tone: 'da' },
}

/** Aggregate an entry's media statuses: any failure wins over processing, otherwise ready. */
export function entryStatusOf(entry: EntryOut): EntryStatus {
  const statuses = (entry.media ?? []).map((media) => media.status)
  if (statuses.includes('failed')) {
    return 'failed'
  }
  if (statuses.some((status) => status === 'pending' || status === 'uploaded')) {
    return 'processing'
  }
  return 'ready'
}

/** A free entry has no prompt behind it; the activity is still recorded. */
export function isFree(entry: EntryOut): boolean {
  return entry.prompt_id === null
}

/** Whole minutes elapsed between client capture (recorded_at) and server receipt (received_at). */
export function lateMinutes(entry: EntryOut): number {
  const recorded = new Date(entry.recorded_at).getTime()
  const received = new Date(entry.received_at).getTime()
  return Math.max(0, Math.round((received - recorded) / 60_000))
}

/** True when network sync lagged more than `threshold` minutes (default 15). */
export function isLate(entry: EntryOut, threshold = 15): boolean {
  return lateMinutes(entry) > threshold
}

/** Display pseudonym for an entry, falling back to an 8-char participant UUID prefix. */
export function entryAlias(entry: EntryOut): string {
  return entry.participant_alias ?? shortId(entry.participant_id)
}

/** First 8 characters of a UUID for compact UI display. */
export function shortId(id: string): string {
  return id.slice(0, 8)
}

type PaletteName = 'teal' | 'green' | 'sand'

const palettes: Record<PaletteName, { sky: string; sun: string; far: string; near: string; trunk: string; tree: string; tree2: string }> = {
  teal: {
    sky: '#D7E5E8',
    sun: '#F1E4B8',
    far: '#A9C9CF',
    near: '#6A9FA8',
    trunk: '#3F7480',
    tree: '#3F7480',
    tree2: '#6A9FA8',
  },
  green: {
    sky: '#CFE3D2',
    sun: '#EBD9A8',
    far: '#9CC3A6',
    near: '#5E9470',
    trunk: '#3E7352',
    tree: '#3E7352',
    tree2: '#5E9470',
  },
  sand: {
    sky: '#E8E1CB',
    sun: '#D9B66B',
    far: '#CDBF94',
    near: '#9DAA72',
    trunk: '#5F7F52',
    tree: '#5F7F52',
    tree2: '#9DAA72',
  },
}

/** Deterministic fallback ScenicFrame palette picked from a simple string hash of the entry ID. */
export function paletteFor(id: string) {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) % 3
  }
  return palettes[(['teal', 'green', 'sand'] as PaletteName[])[hash]]
}

export type ScaleAnswer = {
  type: string
  points: number
  labels: string[]
  value: number
  lowLabel: string
  highLabel: string
}

// quando não vêm etiquetas guardadas, inventamos defaults legíveis para a escala
function defaultScaleLabels(type: string, points: number): string[] {
  if (type === 'faces') {
    if (points === 4) {
      return ['Muito mal', 'Mal', 'Bem', 'Muito bem']
    }
    return Array.from({ length: points }, (_, index) => String(index + 1))
  }
  // 11-point numeric scales run 0..10 rather than 1..11.
  const start = type === 'numbers' && points === 11 ? 0 : 1
  return Array.from({ length: points }, (_, index) => String(start + index))
}

/** Extract either an explicit labels array or the legacy start/middle/end label fields from scale_shown. */
function shownLabels(shown: Record<string, unknown>): string[] {
  const labels = shown.labels
  if (Array.isArray(labels)) {
    const texts = labels.map((label) => String(label).trim()).filter(Boolean)
    if (texts.length > 0) {
      return texts
    }
  }
  const start = shown.label_start ?? shown.start_label
  const middle = shown.label_middle ?? shown.middle_label
  const end = shown.label_end ?? shown.end_label
  const ordered = [start, middle, end].filter((label) => label !== undefined && label !== null)
  return ordered.map((label) => String(label))
}

// Infer how many discrete points a scale had from its recorded scale_shown snapshot.
// Examples:
//   scalePoints({ scale_type: 'faces', points: 5, label_start: 'Mal', label_middle: 'Normal', label_end: 'Bem' }) => 5
//   scalePoints({ scale_type: 'faces', labels: ['Mal', '', 'Normal', '', 'Bem'] }) => 5
//   scalePoints({ scale_type: 'faces', label_start: 'Mal', label_end: 'Bem' }) => 0
export function scalePoints(shown: Record<string, unknown> | null | undefined): number {
  if (!shown) {
    return 0
  }
  if (typeof shown.points === 'number' && Number.isFinite(shown.points) && shown.points >= 2) {
    return Math.trunc(shown.points)
  }
  if (Array.isArray(shown.labels) && shown.labels.length >= 2) {
    return shown.labels.length
  }
  return 0
}

// Map a face index (0..points-1) onto the 5-glyph FACE_MOUTHS array so endpoints always hit 0 and 4.
// Examples:
//   faceMouthIndex(0, 5, 5) => 0
//   faceMouthIndex(2, 5, 5) => 2
//   faceMouthIndex(2, 3, 5) => 4
export function faceMouthIndex(faceIndex: number, points: number, mouthCount = 5): number {
  if (mouthCount <= 1) {
    return 0
  }
  if (points <= 1) {
    return Math.floor((mouthCount - 1) / 2)
  }
  const ratio = Math.min(1, Math.max(0, faceIndex / (points - 1)))
  return Math.round(ratio * (mouthCount - 1))
}

// Convert a recorded scale value into a 0-based index, accounting for 0..10 numeric scales.
// Examples:
//   scaleChosenIndex(1, 5, 'faces') => 0
//   scaleChosenIndex(5, 5, 'faces') => 4
//   scaleChosenIndex(0, 11, 'numbers') => 0
export function scaleChosenIndex(
  value: number | null | undefined,
  points: number,
  type = 'faces',
): number {
  if (value === null || value === undefined || !Number.isFinite(value) || points <= 0) {
    return -1
  }
  const lowest = type === 'numbers' && points === 11 ? 0 : 1
  const index = Math.trunc(value) - lowest
  return index >= 0 && index < points ? index : -1
}

/** Build a normalized ScaleAnswer descriptor from an entry's scale_shown snapshot, or null for non-scales. */
export function scaleAnswer(entry: EntryOut): ScaleAnswer | null {
  if (entry.entry_type !== 'scale' || !entry.scale_shown) {
    return null
  }
  const shown = entry.scale_shown
  const type = String(shown.scale_type ?? 'numbers')
  const rawLabels = shownLabels(shown)
  const points = scalePoints(shown)
  const labels =
    rawLabels.length > 0 ? rawLabels : points > 0 ? defaultScaleLabels(type, points) : []
  return {
    type,
    points,
    labels,
    value: entry.value ?? 0,
    lowLabel: labels[0] ?? '',
    highLabel: labels[labels.length - 1] ?? '',
  }
}

/** Extract the midpoint label (if present) from a scale_shown payload for compact displays. */
export function scaleMiddleLabel(shown: Record<string, unknown> | null | undefined): string {
  if (!shown) {
    return ''
  }
  const labels = shown.labels
  if (Array.isArray(labels)) {
    return labels.length > 2 ? String(labels[1] ?? '').trim() : ''
  }
  const middle = shown.label_middle ?? shown.middle_label
  return middle !== undefined && middle !== null ? String(middle).trim() : ''
}

/** Map a backend scale_type string to its i18n label key. */
export function scaleTypeKey(type: string): EntriesKey {
  switch (type) {
    case 'faces':
      return 'detail.scaleFaces'
    case 'slider':
      return 'detail.scaleSlider'
    case 'text':
      return 'detail.scaleText'
    default:
      return 'detail.scaleNumeric'
  }
}

const MONTHS_SHORT = [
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

const MONTHS_LONG = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
]

/** Parse an ISO calendar date ("YYYY-MM-DD") into numeric year, month, and day. */
export function splitDate(isoDate: string): { year: number; month: number; day: number } {
  const [year, month, day] = isoDate.split('-').map(Number)
  return { year, month, day }
}

/** Format "YYYY-MM-DD" as "DD mmm." (e.g. "04 nov."). */
export function formatShortDate(isoDate: string): string {
  const { month, day } = splitDate(isoDate)
  return `${pad(day)} ${MONTHS_SHORT[month - 1]}`
}

/** Format "YYYY-MM-DD" with weekday and full Portuguese month name; uses UTC noon to avoid DST shifts. */
export function formatLongDate(isoDate: string): string {
  const { year, month, day } = splitDate(isoDate)
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString('pt-PT', {
    weekday: 'long',
    timeZone: 'UTC',
  })
  return `${weekday}, ${day} de ${MONTHS_LONG[month - 1]}`
}

/** Shift an ISO calendar date by `delta` days (anchored at 12:00 UTC so DST doesn't skip a day). */
export function addDays(isoDate: string, delta: number): string {
  const { year, month, day } = splitDate(isoDate)
  const date = new Date(Date.UTC(year, month - 1, day + delta, 12))
  return date.toISOString().slice(0, 10)
}

/** Parse "HH:MM" into minutes since midnight. */
export function timeToMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

/** Convert minutes since midnight back to "HH:MM", wrapping negative or >24h values cleanly. */
export function minutesToTime(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440
  const hours = Math.floor(normalized / 60)
  const minutes = normalized % 60
  return `${pad(hours)}:${pad(minutes)}`
}

/** Two-digit zero padding for date/time parts. */
function pad(value: number): string {
  return String(value).padStart(2, '0')
}

// Intl.DateTimeFormat constructors are weirdly expensive in a long list, so cache by zone.
const zoneFormatters = new Map<string, Intl.DateTimeFormat>()

/** Return a cached en-CA 24h formatter for `timeZone` so formatToParts yields numeric YYYY-MM-DD HH:MM:SS. */
function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = zoneFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    zoneFormatters.set(timeZone, formatter)
  }
  return formatter
}

export type ZonedParts = { date: string; time: string; minutes: number }

/** Break an ISO timestamp into calendar date, "HH:MM", and minutes-since-midnight in `timeZone`. */
export function zonedParts(isoTimestamp: string, timeZone: string): ZonedParts {
  const parts = zoneFormatter(timeZone).formatToParts(new Date(isoTimestamp))
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0')
  const hour = get('hour')
  const minute = get('minute')
  return {
    date: `${get('year')}-${pad(get('month'))}-${pad(get('day'))}`,
    time: `${pad(hour)}:${pad(minute)}`,
    minutes: hour * 60 + minute,
  }
}

/** Compute (wall-clock-as-UTC - actual UTC) in ms for `date` in `timeZone`. */
function zoneOffsetMs(date: Date, timeZone: string): number {
  const parts = zoneFormatter(timeZone).formatToParts(date)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0')
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return asUtc - date.getTime()
}

/** Turn a wall-clock date and minute in the study timezone into an ISO 8601 instant. */
export function zonedDateTime(isoDate: string, minutesOfDay: number, timeZone: string): string {
  const { year, month, day } = splitDate(isoDate)
  const hours = Math.floor(minutesOfDay / 60)
  const minutes = minutesOfDay % 60
  const guess = Date.UTC(year, month - 1, day, hours, minutes)
  const offset = zoneOffsetMs(new Date(guess), timeZone)
  return new Date(guess - offset).toISOString()
}

/** ISO instant corresponding to 00:00 on `isoDate` in `timeZone`. */
export function dayStartIso(isoDate: string, timeZone: string): string {
  return zonedDateTime(isoDate, 0, timeZone)
}

/** Current calendar date ("YYYY-MM-DD") in the study's timezone. */
export function todayInZone(timeZone: string): string {
  return zonedParts(new Date().toISOString(), timeZone).date
}

/** Current wall-clock "HH:MM" in the study's timezone. */
export function nowInZone(timeZone: string): string {
  return zonedParts(new Date().toISOString(), timeZone).time
}

/** Format an ISO timestamp as "DD mmm. HH:MM" in the study's timezone. */
export function formatStamp(isoTimestamp: string, timeZone: string): string {
  const { date, time } = zonedParts(isoTimestamp, timeZone)
  const { month, day } = splitDate(date)
  return `${pad(day)} ${MONTHS_SHORT[month - 1]} ${time}`
}

/** Format received_at as just "HH:MM" when it happened on the same calendar day as recorded_at. */
export function formatReceived(entry: EntryOut, timeZone: string): string {
  const recorded = zonedParts(entry.recorded_at, timeZone)
  const received = zonedParts(entry.received_at, timeZone)
  return received.date === recorded.date
    ? received.time
    : formatStamp(entry.received_at, timeZone)
}

/** Format two ISO dates as "DD mmm. a DD mmm.". */
export function formatRange(fromDate: string, toDate: string): string {
  return `${formatShortDate(fromDate)} a ${formatShortDate(toDate)}`
}

/** Extract plain tag names from TagOut records. */
export function tagNames(tags: TagOut[]): string[] {
  return tags.map((tag) => tag.name)
}

/** Human-readable elapsed response duration between two ISO instants ("42 s", "3 min", "1 h 15 min"). */
export function formatPromptDuration(startIso: string, endIso: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 1000))
  if (seconds < 60) {
    return `${seconds} s`
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return `${minutes} min`
  }
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  return rem > 0 ? `${hours} h ${rem} min` : `${hours} h`
}
