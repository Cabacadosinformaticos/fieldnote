// Study data export builder (/estudos/:studyId/exportar).
// Configures scope (all vs URL-carried filters), sensitive options (location/media/identity), column preview, and download.
import { useMemo, useState, type ComponentType } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  downloadStudyExport,
  entriesErrorMessage,
  useActivities,
  useEntries,
  useExportColumns,
  useExportHistory,
  useParticipants,
  useStudy,
  useStudyPermissions,
  useTags,
  type EntryFilters,
  type EntryOut,
  type EntryType,
  type ExportHistoryItem,
  type ExportMediaType,
  type ExportScope,
} from '../../api/entries'
import { participantLabel } from '../../api/participants'
import { useStudyOverview } from '../../api/studies'
import {
  MapPinIcon,
  ShieldIcon,
  UserIcon,
  type IconProps,
} from '../../components/entries/EntryIcons'
import {
  EntryErrorState,
  EntryLoadingState,
} from '../../components/entries/EntryStates'
import { CheckIcon, ExportIcon } from '../../components/icons'
import {
  entryKindMeta,
  formatRange,
  formatReceived,
  formatShortDate,
  formatStamp,
  isFree,
  scaleAnswer,
  scaleMiddleLabel,
  scaleTypeKey,
  shortId,
  zonedParts,
} from '../../components/entries/entryMeta'
import { t, type EntriesKey } from '../../i18n/entries'
import DiaryExportPage from '../diary/DiaryExportPage'
import '../../styles/entries.css'

type OptionId = 'location' | 'media' | 'identity'

type OptionDefinition = {
  id: OptionId
  nameKey: EntriesKey
  descriptionKey: EntriesKey
  Icon: ComponentType<IconProps>
}

const ENTRY_TYPES: EntryType[] = ['text', 'photo', 'audio', 'video', 'scale', 'choice']
const MEDIA_TYPE_ORDER: ExportMediaType[] = ['photo', 'audio', 'video', 'drawing']

const mediaTypeKeys: Record<ExportMediaType, EntriesKey> = {
  photo: 'export.media.photo',
  audio: 'export.media.audio',
  video: 'export.media.video',
  drawing: 'export.media.drawing',
}

// Inline stacked-layers icon for the media archive export toggle.
function MediaIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      <path d="m12 2 10 5-10 5L2 7z" />
      <path d="m2 17 10 5 10-5M2 12l10 5 10-5" />
    </svg>
  )
}

const optionDefinitions: OptionDefinition[] = [
  {
    id: 'location',
    nameKey: 'export.option.location',
    descriptionKey: 'export.option.locationDesc',
    Icon: MapPinIcon,
  },
  {
    id: 'media',
    nameKey: 'export.option.media',
    descriptionKey: 'export.option.mediaDesc',
    Icon: MediaIcon,
  },
  {
    id: 'identity',
    nameKey: 'export.option.identity',
    descriptionKey: 'export.option.identityDesc',
    Icon: UserIcon,
  },
]

// Long lookup table; has to stay aligned with the backend CSV column definitions.
const columnMetaKeys: Record<string, { labelKey: EntriesKey; descKey: EntriesKey }> = {
  entry_id: { labelKey: 'export.column.entry_id.label', descKey: 'export.column.entry_id.desc' },
  participant_alias: {
    labelKey: 'export.column.participant_alias.label',
    descKey: 'export.column.participant_alias.desc',
  },
  activity_id: {
    labelKey: 'export.column.activity_id.label',
    descKey: 'export.column.activity_id.desc',
  },
  activity: { labelKey: 'export.column.activity.label', descKey: 'export.column.activity.desc' },
  prompt_id: { labelKey: 'export.column.prompt_id.label', descKey: 'export.column.prompt_id.desc' },
  prompt_plan_date: {
    labelKey: 'export.column.prompt_plan_date.label',
    descKey: 'export.column.prompt_plan_date.desc',
  },
  prompt_occurrence: {
    labelKey: 'export.column.prompt_occurrence.label',
    descKey: 'export.column.prompt_occurrence.desc',
  },
  prompt_scheduled_at: {
    labelKey: 'export.column.prompt_scheduled_at.label',
    descKey: 'export.column.prompt_scheduled_at.desc',
  },
  entry_type: {
    labelKey: 'export.column.entry_type.label',
    descKey: 'export.column.entry_type.desc',
  },
  content: { labelKey: 'export.column.content.label', descKey: 'export.column.content.desc' },
  recorded_at: {
    labelKey: 'export.column.recorded_at.label',
    descKey: 'export.column.recorded_at.desc',
  },
  received_at: {
    labelKey: 'export.column.received_at.label',
    descKey: 'export.column.received_at.desc',
  },
  from_gallery: {
    labelKey: 'export.column.from_gallery.label',
    descKey: 'export.column.from_gallery.desc',
  },
  captured_at: {
    labelKey: 'export.column.captured_at.label',
    descKey: 'export.column.captured_at.desc',
  },
  scale_type: {
    labelKey: 'export.column.scale_type.label',
    descKey: 'export.column.scale_type.desc',
  },
  scale_points: {
    labelKey: 'export.column.scale_points.label',
    descKey: 'export.column.scale_points.desc',
  },
  scale_label_start: {
    labelKey: 'export.column.scale_label_start.label',
    descKey: 'export.column.scale_label_start.desc',
  },
  scale_label_middle: {
    labelKey: 'export.column.scale_label_middle.label',
    descKey: 'export.column.scale_label_middle.desc',
  },
  scale_label_end: {
    labelKey: 'export.column.scale_label_end.label',
    descKey: 'export.column.scale_label_end.desc',
  },
  scale_labels: {
    labelKey: 'export.column.scale_labels.label',
    descKey: 'export.column.scale_labels.desc',
  },
  scale_value: {
    labelKey: 'export.column.scale_value.label',
    descKey: 'export.column.scale_value.desc',
  },
  tags: { labelKey: 'export.column.tags.label', descKey: 'export.column.tags.desc' },
  media_file: {
    labelKey: 'export.column.media_file.label',
    descKey: 'export.column.media_file.desc',
  },
  latitude: { labelKey: 'export.column.latitude.label', descKey: 'export.column.latitude.desc' },
  longitude: { labelKey: 'export.column.longitude.label', descKey: 'export.column.longitude.desc' },
  weather_temperature_c: {
    labelKey: 'export.column.weather_temperature_c.label',
    descKey: 'export.column.weather_temperature_c.desc',
  },
  weather_precipitation_mm: {
    labelKey: 'export.column.weather_precipitation_mm.label',
    descKey: 'export.column.weather_precipitation_mm.desc',
  },
  weather_wind_kmh: {
    labelKey: 'export.column.weather_wind_kmh.label',
    descKey: 'export.column.weather_wind_kmh.desc',
  },
  weather_code: {
    labelKey: 'export.column.weather_code.label',
    descKey: 'export.column.weather_code.desc',
  },
  weather_source: {
    labelKey: 'export.column.weather_source.label',
    descKey: 'export.column.weather_source.desc',
  },
  participant_name: {
    labelKey: 'export.column.participant_name.label',
    descKey: 'export.column.participant_name.desc',
  },
  participant_email: {
    labelKey: 'export.column.participant_email.label',
    descKey: 'export.column.participant_email.desc',
  },
}

// Parses entry filter parameters forwarded from EntriesPage in the query string.
function readFilter(searchParams: URLSearchParams): EntryFilters {
  const entryType = searchParams.get('entry_type')
  return {
    participantId: searchParams.get('participant_id') ?? undefined,
    activityId: searchParams.get('activity_id') ?? undefined,
    entryType: ENTRY_TYPES.includes(entryType as EntryType)
      ? (entryType as EntryType)
      : undefined,
    tagId: searchParams.get('tag_id') ?? undefined,
    dateFrom: searchParams.get('date_from') ?? undefined,
    dateTo: searchParams.get('date_to') ?? undefined,
    q: searchParams.get('q') ?? undefined,
    freeOnly: searchParams.get('free_only') === 'true',
    lateOnly: searchParams.get('late_only') === 'true',
  }
}

// True when at least one filter criterion is active in the URL query.
function hasAnyFilter(filters: EntryFilters): boolean {
  return Boolean(
    filters.participantId ||
      filters.activityId ||
      filters.entryType ||
      filters.tagId ||
      filters.dateFrom ||
      filters.dateTo ||
      filters.q ||
      filters.freeOnly ||
      filters.lateOnly,
  )
}

// Extracts a short sample value for the "content" preview cell.
function previewContent(entry: EntryOut): string {
  if (entry.entry_type === 'text') {
    return entry.body ?? t('export.preview.noFile')
  }
  if (entry.entry_type === 'choice') {
    return entry.choice ?? t('export.preview.noFile')
  }
  if (entry.entry_type === 'scale') {
    return entry.value === null ? t('export.preview.noFile') : String(entry.value)
  }
  return t('export.preview.noFile')
}

// Formats one cell of the sample export preview table locally without triggering an actual export.
function previewCell(entry: EntryOut, column: string, timeZone: string): string {
  const scale = scaleAnswer(entry)
  switch (column) {
    case 'entry_id':
      return shortId(entry.id)
    case 'participant_alias':
      return entry.participant_alias ?? shortId(entry.participant_id)
    case 'activity_id':
      return entry.activity_id ? shortId(entry.activity_id) : '–'
    case 'activity':
      return entry.activity_title ?? t('activity.unknown')
    case 'prompt_id':
      return isFree(entry) ? '–' : (entry.prompt_id ?? '–')
    case 'prompt_plan_date':
      return entry.prompt_plan_date ?? '–'
    case 'prompt_occurrence':
      return entry.prompt_occurrence === null || entry.prompt_occurrence === undefined
        ? '–'
        : String(entry.prompt_occurrence)
    case 'prompt_scheduled_at':
      return entry.prompt_scheduled_at
        ? formatStamp(entry.prompt_scheduled_at, timeZone)
        : '–'
    case 'entry_type':
      return t(entryKindMeta[entry.entry_type].labelKey)
    case 'content':
      return previewContent(entry)
    case 'recorded_at':
      return formatStamp(entry.recorded_at, timeZone)
    case 'received_at':
      return formatReceived(entry, timeZone)
    case 'from_gallery':
      return entry.from_gallery ? 'true' : 'false'
    case 'captured_at':
      return entry.captured_at ? formatStamp(entry.captured_at, timeZone) : '–'
    case 'scale_type':
      return scale ? t(scaleTypeKey(scale.type)) : '–'
    case 'scale_points':
      return scale && scale.points > 0 ? String(scale.points) : '–'
    case 'scale_label_start':
      return scale?.lowLabel || '–'
    case 'scale_label_middle':
      return scale ? scaleMiddleLabel(entry.scale_shown) || '–' : '–'
    case 'scale_label_end':
      return scale?.highLabel || '–'
    case 'scale_labels':
      return scale && scale.labels.length > 0 ? scale.labels.join(' | ') : '–'
    case 'scale_value':
      return entry.entry_type === 'scale' && entry.value !== null ? String(entry.value) : '–'
    case 'tags':
      return (entry.tags ?? []).length
        ? (entry.tags ?? []).map((tag) => tag.name).join(';')
        : '–'
    case 'media_file':
      return (entry.media ?? []).length > 0 ? `media/${entry.entry_type}/…` : '–'
    case 'latitude':
      return entry.latitude !== null ? entry.latitude.toFixed(6) : '–'
    case 'longitude':
      return entry.longitude !== null ? entry.longitude.toFixed(6) : '–'
    case 'weather_temperature_c':
      return entry.weather ? String(entry.weather.temperature_c) : '–'
    case 'weather_precipitation_mm':
      return entry.weather ? String(entry.weather.precipitation_mm) : '–'
    case 'weather_wind_kmh':
      return entry.weather ? String(entry.weather.wind_kmh) : '–'
    case 'weather_code':
      return entry.weather ? String(entry.weather.weather_code) : '–'
    case 'weather_source':
      return entry.weather?.source ?? '–'
    case 'participant_name':
    case 'participant_email':
      // Never leak real identities in the preview table even if the switch is on.
      return t('export.column.hiddenPreview')
    default:
      return '–'
  }
}

// Converts a past export's boolean flags into status pills for the history table.
function historyOptions(record: ExportHistoryItem): { key: string; label: string; tone: string }[] {
  const options: { key: string; label: string; tone: string }[] = []
  if (record.include_location) {
    options.push({ key: 'location', label: t('export.option.location'), tone: 'wa' })
  }
  if (record.include_media) {
    const allTypes = record.media_types.length === MEDIA_TYPE_ORDER.length
    options.push({
      key: 'media',
      label: allTypes
        ? t('export.option.media')
        : t('export.option.mediaTypes', {
            types: record.media_types.map((type) => t(mediaTypeKeys[type])).join(', '),
          }),
      tone: 'wa',
    })
    if (!record.include_csv) {
      options.push({ key: 'noCsv', label: t('export.previous.noCsv'), tone: 'ne' })
    }
  }
  if (record.include_identity) {
    options.push({ key: 'identity', label: t('export.option.identity'), tone: 'wa' })
  }
  return options
}

// Labels whether a historical export produced CSV only, media only, or a combined ZIP.
function historyFormat(record: ExportHistoryItem): string {
  if (!record.include_media) {
    return t('export.format.csv')
  }
  return record.include_csv ? t('export.format.csvMedia') : t('export.format.media')
}

// Study kind router: delegates team studies to DiaryExportPage and keeps participant export intact.
export default function ExportPage() {
  const params = useParams<{ studyId: string }>()
  const studyId = params.studyId ?? ''
  const studyQuery = useStudy(studyId)

  if (studyQuery.isLoading) {
    return (
      <div className="en-page">
        <EntryLoadingState />
      </div>
    )
  }

  if (studyQuery.isError) {
    return (
      <div className="en-page">
        <EntryErrorState
          error={studyQuery.error}
          onRetry={() => void studyQuery.refetch()}
        />
      </div>
    )
  }

  if (studyQuery.data?.kind === 'team') {
    return <DiaryExportPage />
  }

  return <ParticipantExportPage />
}

// Main export page: binds scope, privacy toggles, live column preview, and export history.
function ParticipantExportPage() {
  const params = useParams<{ studyId: string }>()
  const studyId = params.studyId ?? ''
  const base = `/estudos/${studyId}`
  const [searchParams] = useSearchParams()
  const filterKey = searchParams.toString()
  // Memoise on the serialised query string so object identity stays stable across renders.
  const filters = useMemo(() => readFilter(new URLSearchParams(filterKey)), [filterKey])
  const filtered = hasAnyFilter(filters)

  const permissions = useStudyPermissions(studyId)
  const studyQuery = useStudy(studyId)
  const timeZone = studyQuery.data?.timezone ?? 'Europe/Lisbon'
  const overviewQuery = useStudyOverview(studyId)
  const participantsQuery = useParticipants(studyId)
  const activitiesQuery = useActivities(studyId)
  const tagsQuery = useTags(studyId)
  const filteredCountQuery = useEntries(studyId, { ...filters, limit: 1 })
  const historyQuery = useExportHistory(studyId)

  const [scope, setScope] = useState<ExportScope>('all')
  const [toggles, setToggles] = useState<Record<OptionId, boolean>>({
    location: false,
    media: false,
    identity: false,
  })
  const [mediaTypes, setMediaTypes] = useState<Record<ExportMediaType, boolean>>({
    photo: true,
    audio: true,
    video: true,
    drawing: true,
  })
  const [includeCsv, setIncludeCsv] = useState(true)
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState<string | null>(null)
  const [exportError, setExportError] = useState<unknown>(null)

  const previewFilters: EntryFilters = scope === 'filtered' ? filters : {}
  const entriesQuery = useEntries(studyId, { ...previewFilters, limit: 4 })
  // Backend returns up to 4 anyway, slice is just belt-and-suspenders.
  const preview = (entriesQuery.data?.items ?? []).slice(0, 4)

  const total =
    scope === 'all' ? overviewQuery.data?.entries.total : filteredCountQuery.data?.total
  const countLabel = total === undefined ? '–' : String(total)
  const range =
    studyQuery.data?.starts_on && studyQuery.data.ends_on
      ? formatRange(studyQuery.data.starts_on, studyQuery.data.ends_on)
      : '—'

  // Resolves filter IDs into readable labels once study metadata queries finish loading.
  const filterDescription = useMemo(() => {
    const parts: string[] = []
    const participant = participantsQuery.data?.find(
      (item) => item.id === filters.participantId,
    )
    if (participant) {
      parts.push(t('export.filter.participant', { value: participantLabel(participant) }))
    }
    const activity = activitiesQuery.data?.find((item) => item.id === filters.activityId)
    if (activity) {
      parts.push(t('export.filter.activity', { value: activity.title }))
    }
    if (filters.entryType) {
      parts.push(
        t('export.filter.type', { value: t(entryKindMeta[filters.entryType].labelKey) }),
      )
    }
    const tag = tagsQuery.data?.find((item) => item.id === filters.tagId)
    if (tag) {
      parts.push(t('export.filter.tag', { value: tag.name }))
    }
    if (filters.dateFrom) {
      parts.push(
        t('export.filter.date', {
          value: formatShortDate(zonedParts(filters.dateFrom, timeZone).date),
        }),
      )
    } else if (filters.dateTo) {
      parts.push(
        t('export.filter.date', {
          value: formatShortDate(zonedParts(filters.dateTo, timeZone).date),
        }),
      )
    }
    if (filters.q) {
      parts.push(t('export.filter.q', { value: filters.q }))
    }
    if (filters.freeOnly) {
      parts.push(t('export.filter.freeOnly'))
    }
    if (filters.lateOnly) {
      parts.push(t('export.filter.lateOnly'))
    }
    return parts.join(', ')
  }, [
    filters,
    participantsQuery.data,
    activitiesQuery.data,
    tagsQuery.data,
    timeZone,
  ])

  const selectedMediaTypes = MEDIA_TYPE_ORDER.filter((type) => mediaTypes[type])
  const mediaOn = toggles.media && selectedMediaTypes.length > 0
  const mediaMissing = toggles.media && selectedMediaTypes.length === 0
  // Without the CSV tables there are no rows or columns to carry location or identity.
  const csvOff = mediaOn && !includeCsv
  const locationSelected = toggles.location && !csvOff
  const identitySelected = toggles.identity && permissions.canIncludeIdentity && !csvOff
  const selectedIds: OptionId[] = [
    ...(locationSelected ? (['location'] as const) : []),
    ...(mediaOn ? (['media'] as const) : []),
    ...(identitySelected ? (['identity'] as const) : []),
  ]
  const selectedNames = selectedIds.map((id) => {
    if (id === 'media') {
      return selectedMediaTypes.length === MEDIA_TYPE_ORDER.length
        ? t('export.option.media')
        : t('export.option.mediaTypes', {
            types: selectedMediaTypes.map((type) => t(mediaTypeKeys[type])).join(', '),
          })
    }
    const definition = optionDefinitions.find((option) => option.id === id)
    return definition ? t(definition.nameKey) : id
  })
  const optionsSummary =
    selectedNames.length === 0 ? t('export.summary.none') : selectedNames.join(', ')
  const formatLabel = !mediaOn
    ? t('export.format.csv')
    : includeCsv
      ? t('export.format.csvMedia')
      : t('export.format.media')
  const columnsQuery = useExportColumns(
    studyId,
    {
      includeLocation: locationSelected,
      includeIdentity: identitySelected,
      includeMedia: mediaOn,
    },
    !csvOff,
  )
  const columns = columnsQuery.data?.columns ?? []
  const columnCount = csvOff ? null : columnsQuery.data ? columns.length : null

  // Switches between full-study and filtered export and clears any prior download banner.
  function changeScope(next: ExportScope) {
    setScope(next)
    setSuccess(null)
    setExportError(null)
  }

  // Toggles an export option; blocks identity in the handler as well as the disabled switch.
  function toggleOption(id: OptionId) {
    if (id === 'identity' && !permissions.canIncludeIdentity) {
      return
    }
    setToggles((current) => ({ ...current, [id]: !current[id] }))
    setSuccess(null)
    setExportError(null)
  }

  // Toggles a single media bucket (photo/audio/video/drawing) inside the media export.
  function toggleMediaType(type: ExportMediaType) {
    setMediaTypes((current) => ({ ...current, [type]: !current[type] }))
    setSuccess(null)
    setExportError(null)
  }

  // Requests the export archive download and refreshes the audit-backed export history table.
  async function runExport() {
    setBusy(true)
    setSuccess(null)
    setExportError(null)
    try {
      const filename = await downloadStudyExport(studyId, {
        includeLocation: locationSelected,
        includeIdentity: identitySelected,
        scope,
        filter: filters,
        includeMedia: mediaOn,
        mediaTypes: selectedMediaTypes,
        includeCsv: mediaOn ? includeCsv : true,
      })
      setSuccess(filename)
      void historyQuery.refetch()
    } catch {
      setExportError(t('export.prepareError'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="en-page">
      <header className="en-page-header">
        <div className="en-header-copy">
          <h1 className="en-title">{t('export.title')}</h1>
          <p className="en-subtitle">{t('export.subtitle')}</p>
        </div>
        <div className="en-header-actions" />
      </header>

      <div className="en-export-layout">
        <div className="en-export-main">
          <section className="card en-export-section" aria-label={t('export.scope.title')}>
            <div className="en-export-section-head">
              <span className="en-step">1</span>
              <h2 className="h2">{t('export.scope.title')}</h2>
            </div>
            <div className="en-scope-grid" role="radiogroup" aria-label={t('export.scope.aria')}>
              <label
                className={`en-scope-card${scope === 'all' ? ' is-selected' : ''}`}
              >
                <input
                  // Visually hidden native radio keeps keyboard navigation intact for the custom scope card.
                  className="en-visually-hidden"
                  type="radio"
                  role="radio"
                  aria-checked={scope === 'all'}
                  name="export-scope"
                  checked={scope === 'all'}
                  onChange={() => changeScope('all')}
                />
                <span className="en-radio" aria-hidden="true">
                  <i />
                </span>
                <span className="en-scope-copy">
                  <span className="en-scope-name">{t('export.scope.all')}</span>
                  <span className="en-scope-meta">
                    {t(total === 1 ? 'export.scope.allMetaOne' : 'export.scope.allMeta', {
                      count: countLabel,
                      range,
                    })}
                  </span>
                </span>
              </label>
              <label
                className={`en-scope-card${scope === 'filtered' ? ' is-selected' : ''}`}
              >
                <input
                  className="en-visually-hidden"
                  type="radio"
                  role="radio"
                  aria-checked={scope === 'filtered'}
                  name="export-scope"
                  checked={scope === 'filtered'}
                  onChange={() => changeScope('filtered')}
                />
                <span className="en-radio" aria-hidden="true">
                  <i />
                </span>
                <span className="en-scope-copy">
                  <span className="en-scope-name">{t('export.scope.filtered')}</span>
                  <span className="en-scope-meta">
                    {t(
                      filteredCountQuery.data?.total === 1
                        ? 'export.scope.filteredMetaOne'
                        : 'export.scope.filteredMeta',
                      {
                        filter: filtered ? filterDescription : t('export.scope.noFilter'),
                        count:
                          filteredCountQuery.data === undefined
                            ? '–'
                            : String(filteredCountQuery.data.total),
                      },
                    )}{' '}
                    <Link to={`${base}/registos`}>{t('export.scope.entries')}</Link>.
                  </span>
                </span>
              </label>
            </div>
          </section>

          <section className="card en-export-section" aria-label={t('export.format.title')}>
            <div className="en-export-section-head">
              <span className="en-step">2</span>
              <h2 className="h2">{t('export.format.title')}</h2>
            </div>
            <div className="en-format-row">
              <span className="en-format-chip">
                <CheckIcon width={16} height={16} />
                {formatLabel}
              </span>
              <span className="sub">
                {!mediaOn
                  ? t('export.format.note')
                  : includeCsv
                    ? t('export.format.noteMediaCsv')
                    : t('export.format.noteMedia')}
              </span>
            </div>
            {!csvOff ? (
              <div className="en-export-table-wrap">
                <table className="en-export-table">
                  <thead>
                    <tr>
                      {columns.map((column) => {
                        const meta = columnMetaKeys[column]
                        const label = meta ? t(meta.labelKey) : column
                        const description = meta ? t(meta.descKey) : ''
                        return (
                          <th key={column} className="en-th" title={description || undefined}>
                            <span className="en-th-label">{label}</span>
                            <span className="en-th-raw mono">{column}</span>
                            {description ? (
                              <span className="en-th-desc">{description}</span>
                            ) : null}
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((entry) => (
                      <tr key={entry.id}>
                        {columns.map((column) => (
                          <td
                            key={column}
                            className={`en-td${
                              column === 'content'
                                ? ' en-export-content'
                                : column === 'entry_id' ||
                                    column === 'participant_alias' ||
                                    column === 'activity_id' ||
                                    column === 'prompt_id' ||
                                    column === 'recorded_at' ||
                                    column === 'received_at' ||
                                    column === 'latitude' ||
                                    column === 'longitude'
                                  ? ' mono'
                                  : ''
                            }`}
                          >
                            {previewCell(entry, column, timeZone)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {entriesQuery.isLoading || (!csvOff && columnsQuery.isLoading) ? (
              <EntryLoadingState />
            ) : null}
            {entriesQuery.isError ? (
              <EntryErrorState
                error={entriesQuery.error}
                onRetry={() => void entriesQuery.refetch()}
              />
            ) : !csvOff && columnsQuery.isError ? (
              <EntryErrorState
                error={columnsQuery.error}
                onRetry={() => void columnsQuery.refetch()}
              />
            ) : null}
            <p className="sub">
              {!mediaOn
                ? t('export.preview.note', {
                    shown: preview.length,
                    total: countLabel,
                  })
                : includeCsv
                  ? t('export.preview.noteMedia', {
                      shown: preview.length,
                      total: countLabel,
                    })
                  : t('export.preview.noteNoCsv', { shown: preview.length })}
            </p>
          </section>

          <section
            className="card en-export-section en-export-options"
            aria-label={t('export.options.title')}
          >
            <div className="en-export-section-head">
              <span className="en-step">3</span>
              <div className="en-export-section-copy">
                <h2 className="h2">{t('export.options.title')}</h2>
                <span className="sub">{t('export.options.sub')}</span>
              </div>
            </div>
            {optionDefinitions.map((option) => {
              const Icon = option.Icon
              const identityLocked = option.id === 'identity' && !permissions.canIncludeIdentity
              const withoutCsv = option.id !== 'media' && csvOff
              const locked = identityLocked || withoutCsv
              const on = toggles[option.id] && !locked
              const name = t(option.nameKey)
              const lockedNote = identityLocked
                ? t('export.option.identityLocked')
                : withoutCsv
                  ? t('export.option.csvOffNote')
                  : null
              return (
                <div className="en-export-option" key={option.id}>
                  <span className="en-export-option-icon">
                    <Icon width={22} height={22} />
                  </span>
                  <div className="en-export-option-copy">
                    <span className="en-export-option-name">
                      {name}
                      {option.id === 'identity' ? (
                        <span className="pill ne">{t('export.option.identityPill')}</span>
                      ) : null}
                    </span>
                    <span className="en-export-option-desc">{t(option.descriptionKey)}</span>
                    {lockedNote ? (
                      <span className="en-export-option-note">{lockedNote}</span>
                    ) : null}
                    {option.id === 'media' && on ? (
                      <div className="en-media-choices">
                        {MEDIA_TYPE_ORDER.map((type) => (
                          <label className="en-check" key={type}>
                            <input
                              type="checkbox"
                              checked={mediaTypes[type]}
                              onChange={() => toggleMediaType(type)}
                            />
                            <span>{t(mediaTypeKeys[type])}</span>
                          </label>
                        ))}
                        <label className="en-check en-check-csv">
                          <input
                            type="checkbox"
                            checked={includeCsv}
                            onChange={() => {
                              setIncludeCsv((current) => !current)
                              setSuccess(null)
                              setExportError(null)
                            }}
                          />
                          <span>{t('export.option.includeCsv')}</span>
                        </label>
                        {mediaMissing ? (
                          <span className="en-export-option-note">
                            {t('export.option.mediaNone')}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="en-export-option-switch">
                    <span>{on ? t('export.option.on') : t('export.option.off')}</span>
                    <button
                      type="button"
                      // Expose toggle semantics with dynamic on/off label for screen readers.
                      role="switch"
                      aria-checked={on}
                      disabled={locked}
                      aria-label={t('export.option.switchAria', {
                        name,
                        state: on ? t('export.option.on') : t('export.option.off'),
                      })}
                      className={`switch${on ? ' is-on' : ''}`}
                      onClick={() => toggleOption(option.id)}
                    >
                      <span className="switch-knob" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )
            })}
          </section>

          <section
            className="card en-export-section en-export-history"
            aria-label={t('export.previous.title')}
          >
            <div className="en-export-history-head">
              <h2 className="h2">{t('export.previous.title')}</h2>
              <p className="sub">{t('export.previous.sub')}</p>
            </div>
            <table className="en-export-table en-history-table">
              <thead>
                <tr>
                  <th className="en-th">{t('export.previous.who')}</th>
                  <th className="en-th">{t('export.previous.when')}</th>
                  <th className="en-th">{t('export.previous.scope')}</th>
                  <th className="en-th">{t('export.previous.options')}</th>
                  <th className="en-th">{t('export.previous.format')}</th>
                </tr>
              </thead>
              <tbody>
                {historyQuery.isLoading ? (
                  <tr>
                    <td className="en-td en-history-meta" colSpan={5}>
                      {t('export.previous.loading')}
                    </td>
                  </tr>
                ) : historyQuery.isError ? (
                  <tr>
                    <td className="en-td en-history-meta" colSpan={5}>
                      {t('export.previous.error')}
                    </td>
                  </tr>
                ) : (historyQuery.data ?? []).length === 0 ? (
                  <tr>
                    <td className="en-td en-history-meta" colSpan={5}>
                      {t('export.previous.empty')}
                    </td>
                  </tr>
                ) : (
                  (historyQuery.data ?? []).map((record) => {
                    const options = historyOptions(record)
                    return (
                      <tr key={record.id}>
                        <td className="en-td en-history-who">{record.who || '–'}</td>
                        <td className="en-td en-history-meta">
                          {formatStamp(record.when, timeZone)}
                        </td>
                        <td className="en-td en-history-meta">
                          {record.entry_count === null
                            ? '–'
                            : t(
                                record.entry_count === 1
                                  ? 'export.previous.entriesOne'
                                  : 'export.previous.entries',
                                { count: record.entry_count },
                              )}
                          {record.scope === 'filtered' ? (
                            <span className="pill ne">{t('export.previous.filtered')}</span>
                          ) : null}
                        </td>
                        <td className="en-td">
                          {options.length === 0 ? (
                            <span className="en-history-meta">
                              {t('export.previous.none')}
                            </span>
                          ) : (
                            options.map((option) => (
                              <span key={option.key} className={`pill ${option.tone}`}>
                                {option.label}
                              </span>
                            ))
                          )}
                        </td>
                        <td className="en-td en-history-meta">{historyFormat(record)}</td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </section>
        </div>

        <aside className="card en-export-summary" aria-label={t('export.summary.title')}>
          <h2 className="h2">{t('export.summary.title')}</h2>
          <div className="en-summary-rows">
            <div>
              <span>{t('export.summary.entries')}</span>
              <b>{total === undefined ? '–' : countLabel}</b>
            </div>
            <div>
              <span>{t('export.summary.format')}</span>
              <b>{formatLabel}</b>
            </div>
            <div>
              <span>{t('export.summary.columns')}</span>
              <b>{columnCount ?? '–'}</b>
            </div>
            <div>
              <span>{t('export.summary.options')}</span>
              <b>{optionsSummary}</b>
            </div>
          </div>
          <div className={`en-summary-note${identitySelected ? ' is-warning' : ''}`}>
            <span>
              {selectedNames.length === 0
                ? t('export.summary.safe')
                : t('export.summary.includes', { options: selectedNames.join(', ') })}
            </span>
            {identitySelected ? (
              <span>{t('export.summary.identityWarning')}</span>
            ) : null}
          </div>
          {success ? (
            <p className="en-export-success" role="status">
              <CheckIcon width={16} height={16} />
              {t('export.successFile', { file: success })}
            </p>
          ) : null}
          {exportError ? (
            <p className="en-export-error" role="alert">
              {typeof exportError === 'string'
                ? exportError
                : entriesErrorMessage(exportError, t('export.prepareError'))}
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn-dk en-export-button"
            disabled={
              busy ||
              mediaMissing ||
              overviewQuery.isLoading ||
              overviewQuery.isError ||
              filteredCountQuery.isLoading ||
              filteredCountQuery.isError ||
              entriesQuery.isLoading ||
              entriesQuery.isError
            }
            onClick={() => void runExport()}
          >
            <ExportIcon width={20} height={20} />
            {busy
              ? t('export.preparing')
              : t(total === 1 ? 'export.buttonOne' : 'export.button', { count: countLabel })}
          </button>
          <p className="sub en-detail-note">
            <ShieldIcon width={16} height={16} />
            <span>{t('export.auditNote')}</span>
          </p>
        </aside>
      </div>
    </div>
  )
}
