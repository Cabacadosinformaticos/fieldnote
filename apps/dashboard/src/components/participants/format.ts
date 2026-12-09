import type { ParticipantOut, PoolCriteria } from '../../api/participants'
import { t } from '../../i18n/participants'

const dateFormat = new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit' })
const dateTimeFormat = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

export function formatDate(value: string | null | undefined): string {
  if (!value) return '–'
  const date = new Date(value.length === 10 ? `${value}T12:00:00` : value)
  return Number.isNaN(date.getTime()) ? '–' : dateFormat.format(date)
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '–'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '–' : dateTimeFormat.format(date)
}

export function availabilityRanges(
  summary: ParticipantOut['availability_summary'],
): string[] {
  if (!summary || summary.any_time) {
    return []
  }
  const seen = new Set<string>()
  const ranges: string[] = []
  for (const interval of summary.intervals) {
    const range = `${interval.start_time.slice(0, 5)}–${interval.end_time.slice(0, 5)}`
    if (!seen.has(range)) {
      seen.add(range)
      ranges.push(range)
    }
  }
  return ranges
}

/** Weekday intervals (ISO 1 to 5) and weekend intervals (6 and 7), ready to display. */
export function availabilityGroups(summary: ParticipantOut['availability_summary']): {
  anyTime: boolean
  weekdays: string[]
  weekend: string[]
} {
  if (!summary) {
    return { anyTime: false, weekdays: [], weekend: [] }
  }
  if (summary.any_time) {
    return { anyTime: true, weekdays: [], weekend: [] }
  }
  const weekdays: string[] = []
  const weekend: string[] = []
  for (const interval of summary.intervals) {
    const range = `${interval.start_time.slice(0, 5)} às ${interval.end_time.slice(0, 5)}`
    if (interval.weekdays.some((day) => day >= 1 && day <= 5) && !weekdays.includes(range)) {
      weekdays.push(range)
    }
    if (interval.weekdays.some((day) => day >= 6) && !weekend.includes(range)) {
      weekend.push(range)
    }
  }
  return { anyTime: false, weekdays, weekend }
}

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

export function emailDisplayName(email: string): string {
  const localPart = email.split('@')[0] ?? email
  const words = localPart.split(/[._-]+/).filter(Boolean)
  if (words.length === 0) {
    return email
  }
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

export function emailInitials(email: string): string {
  const words = emailDisplayName(email).split(' ').filter(Boolean)
  return (
    words
      .slice(0, 2)
      .map((word) => word.charAt(0))
      .join('')
      .toUpperCase() || '?'
  )
}

export function nextAlias(aliases: (string | null)[]): string {
  let highest = 0
  for (const alias of aliases) {
    const match = /^P-(\d+)$/.exec(alias ?? '')
    if (match) {
      highest = Math.max(highest, Number(match[1]))
    }
  }
  return `P-${String(highest + 1).padStart(2, '0')}`
}

type AgeBand = NonNullable<PoolCriteria['age_band']>
type Occupation = NonNullable<PoolCriteria['occupation']>
type Gender = NonNullable<PoolCriteria['gender']>
type Transport = NonNullable<PoolCriteria['usual_transport']>
type Language = NonNullable<PoolCriteria['language']>

export const occupationOptions: { id: Occupation; label: string }[] = [
  { id: 'student', label: 'Estudante' },
  { id: 'employee', label: 'Trabalhador por conta de outrem' },
  { id: 'self_employed', label: 'Trabalhador por conta própria' },
  { id: 'unemployed', label: 'Desempregado' },
  { id: 'retired', label: 'Reformado' },
  { id: 'other', label: 'Outra' },
]

export const ageOptions: { id: AgeBand; label: string }[] = [
  { id: '18-24', label: '18-24' },
  { id: '25-34', label: '25-34' },
  { id: '35-44', label: '35-44' },
  { id: '45-54', label: '45-54' },
  { id: '55-64', label: '55-64' },
  { id: '65+', label: '65 ou mais' },
]

export const genderOptions: { value: '' | Gender; label: string }[] = [
  { value: '', label: 'Qualquer' },
  { value: 'female', label: 'Feminino' },
  { value: 'male', label: 'Masculino' },
  { value: 'other', label: 'Outro' },
]

export const transportOptions: { value: '' | Transport; label: string }[] = [
  { value: '', label: 'Qualquer' },
  { value: 'walking', label: 'A pé' },
  { value: 'public_transport', label: 'Transporte público' },
  { value: 'car', label: 'Carro' },
  { value: 'bicycle', label: 'Bicicleta' },
  { value: 'scooter', label: 'Trotinete' },
  { value: 'other', label: 'Outro' },
]

export const languageOptions: { value: '' | Language; label: string }[] = [
  { value: '', label: 'Qualquer' },
  { value: 'pt', label: 'Português' },
  { value: 'en', label: 'Inglês' },
]

function labelFor<T extends string>(
  value: T | null | undefined,
  options: readonly { value?: string; id?: string; label: string }[],
): string | null {
  if (!value) {
    return null
  }
  const match = options.find((item) => (item.id ?? item.value) === value)
  return match ? match.label : value
}

// Examples:
// - {} -> []
// - { concelho: 'Lisboa', occupation: 'student' } -> ['Concelho: Lisboa', 'Situação: Estudante']
// - { age_band: '65+', language: 'pt' } -> ['Faixa etária: 65 ou mais', 'Línguas: Português']
export function describePoolCriteria(criteria: PoolCriteria): string[] {
  const lines: string[] = []
  if (criteria.concelho) {
    lines.push(`${t('recruit.county')}: ${criteria.concelho}`)
  }
  const occupation = labelFor(criteria.occupation, occupationOptions)
  if (occupation) {
    lines.push(`${t('recruit.situation')}: ${occupation}`)
  }
  const age = labelFor(criteria.age_band, ageOptions)
  if (age) {
    lines.push(`${t('recruit.age')}: ${age}`)
  }
  const gender = labelFor(criteria.gender, genderOptions)
  if (gender) {
    lines.push(`Género: ${gender}`)
  }
  const transport = labelFor(criteria.usual_transport, transportOptions)
  if (transport) {
    lines.push(`Como se desloca: ${transport}`)
  }
  const language = labelFor(criteria.language, languageOptions)
  if (language) {
    lines.push(`Línguas: ${language}`)
  }
  if (criteria.freguesia) {
    lines.push(`Freguesia: ${criteria.freguesia}`)
  }
  return lines
}
