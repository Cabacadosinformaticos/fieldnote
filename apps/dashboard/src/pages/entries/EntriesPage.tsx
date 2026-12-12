// Study entries explorer (/estudos/:studyId/registos).
// Supports multi-facet filtering, cursor pagination, deep-linked detail preview, and tagging.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  useActivities,
  useCreateTag,
  useEntries,
  useEntry,
  useParticipants,
  useSetEntryTags,
  useStudy,
  useStudyEvents,
  useTags,
  type EntryFilters,
  type EntryType,
  type StudyOut,
} from '../../api/entries'
import EntryCard from '../../components/entries/EntryCard'
import EntryDetailPanel from '../../components/entries/EntryDetailPanel'
import {
  EntryEmptyState,
  EntryErrorState,
  EntryLoadingState,
} from '../../components/entries/EntryStates'
import FilterMenu from '../../components/entries/FilterMenu'
import {
  GridIcon,
  RowsIcon,
  SearchIcon,
  TagIcon,
  TimelineIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from '../../components/entries/EntryIcons'
import { ExportIcon } from '../../components/icons'
import {
  addDays,
  dayStartIso,
  entryKindMeta,
  formatShortDate,
} from '../../components/entries/entryMeta'
import { participantLabel } from '../../api/participants'
import { t, type EntriesKey } from '../../i18n/entries'
import '../../styles/entries.css'

const PAGE_SIZE = 12

type FilterState = {
  participant: string
  activity: string
  kind: string
  tag: string
  dates: string
}

type DateOption = { value: string; label: string; from?: string; to?: string }

// Builds daily ISO date buckets in the study timezone; cap at 60 days so a misconfigured 5-year study doesn't hang the menu.
function buildDateOptions(study: StudyOut | undefined, timeZone: string): DateOption[] {
  const all: DateOption = { value: 'all', label: t('dates.all') }
  if (!study?.starts_on) {
    return [all]
  }
  const end = study.ends_on ?? study.starts_on
  const days: DateOption[] = []
  let cursor = study.starts_on
  let guard = 0
  while (cursor <= end && guard < 60) {
    days.push({
      value: cursor,
      label: formatShortDate(cursor),
      from: dayStartIso(cursor, timeZone),
      to: dayStartIso(addDays(cursor, 1), timeZone),
    })
    cursor = addDays(cursor, 1)
    guard += 1
  }
  return [all, ...days]
}

const kindCountKeys: Record<EntryType, EntriesKey> = {
  photo: 'count.photo',
  text: 'count.text',
  audio: 'count.audio',
  video: 'count.video',
  scale: 'count.scale',
  choice: 'count.choice',
  drawing: 'count.drawing',
}

// Main entries list/grid view with live SSE status, filters, detail sidebar, and export forwarding.
export default function EntriesPage() {
  const params = useParams<{ studyId: string }>()
  const studyId = params.studyId ?? ''
  const base = `/estudos/${studyId}`
  const [searchParams] = useSearchParams()

  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [viewMode, setViewMode] = useState<'grid' | 'rows'>('grid')
  const [filters, setFilters] = useState<FilterState>({
    participant: 'all',
    activity: 'all',
    kind: 'all',
    tag: 'all',
    dates: 'all',
  })
  const [freeOnly, setFreeOnly] = useState(false)
  const [lateOnly, setLateOnly] = useState(false)
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null])
  // Keep initial ?registo= deep-link across the first list fetch so it isn't cleared prematurely.
  const initialRegistoRef = useRef<string | null>(searchParams.get('registo'))
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    searchParams.get('registo'),
  )

  const studyQuery = useStudy(studyId)
  const timeZone = studyQuery.data?.timezone ?? 'Europe/Lisbon'
  const activitiesQuery = useActivities(studyId)
  const participantsQuery = useParticipants(studyId)
  const tagsQuery = useTags(studyId)
  const createTag = useCreateTag(studyId)
  const setEntryTags = useSetEntryTags(studyId)
  const eventStatus = useStudyEvents(studyId)

  // Recompute date buckets only when study bounds or timezone change.
  const dateOptions = useMemo(
    () => buildDateOptions(studyQuery.data, timeZone),
    [studyQuery.data, timeZone],
  )
  const selectedDate = dateOptions.find((option) => option.value === filters.dates)
  const cursor = cursorStack[cursorStack.length - 1] ?? null

  // Debounce search text by 300 ms so typing doesn't spam the API; cleanup cancels stale timers on unmount/re-key.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  const baseFilters: EntryFilters = {
    participantId: filters.participant !== 'all' ? filters.participant : undefined,
    activityId: filters.activity !== 'all' ? filters.activity : undefined,
    entryType: filters.kind !== 'all' ? (filters.kind as EntryType) : undefined,
    tagId: filters.tag !== 'all' ? filters.tag : undefined,
    dateFrom: selectedDate?.from,
    dateTo: selectedDate?.to,
    q: debouncedQuery || undefined,
  }

  // The export page reads the filter the researcher set here and offers it as "o filtro atual".
  const exportParams = new URLSearchParams()
  if (baseFilters.participantId) exportParams.set('participant_id', baseFilters.participantId)
  if (baseFilters.activityId) exportParams.set('activity_id', baseFilters.activityId)
  if (baseFilters.entryType) exportParams.set('entry_type', baseFilters.entryType)
  if (baseFilters.tagId) exportParams.set('tag_id', baseFilters.tagId)
  if (baseFilters.dateFrom) exportParams.set('date_from', baseFilters.dateFrom)
  if (baseFilters.dateTo) exportParams.set('date_to', baseFilters.dateTo)
  if (baseFilters.q) exportParams.set('q', baseFilters.q)
  if (freeOnly) exportParams.set('free_only', 'true')
  if (lateOnly) exportParams.set('late_only', 'true')
  const exportSearch = exportParams.toString()
  const exportHref = exportSearch ? `${base}/exportar?${exportSearch}` : `${base}/exportar`

  const apiFilters: EntryFilters = {
    ...baseFilters,
    freeOnly,
    lateOnly,
    cursor,
    limit: PAGE_SIZE,
  }

  const entriesQuery = useEntries(studyId, apiFilters)
  const items = entriesQuery.data?.items ?? []
  const total = entriesQuery.data?.total ?? 0
  const nextCursor = entriesQuery.data?.next_cursor ?? null
  const freeCount = entriesQuery.data?.free_total ?? 0
  const lateCount = entriesQuery.data?.late_total ?? 0

  const hasActiveFilters = Boolean(
    filters.participant !== 'all' ||
      filters.activity !== 'all' ||
      filters.kind !== 'all' ||
      filters.tag !== 'all' ||
      filters.dates !== 'all' ||
      freeOnly ||
      lateOnly ||
      debouncedQuery ||
      query.trim(),
  )

  // Drop the current selection once fresh, non-placeholder data arrives without that entry.
  const shouldClearSelected =
    selectedId !== null &&
    entriesQuery.isSuccess &&
    !entriesQuery.isPlaceholderData &&
    !items.some((entry) => entry.id === selectedId) &&
    (items.length === 0 || selectedId !== initialRegistoRef.current)
  const effectiveSelectedId = shouldClearSelected ? null : selectedId

  // Sync React state to the derived clearing check; depends only on shouldClearSelected to avoid loops.
  useEffect(() => {
    if (shouldClearSelected) {
      setSelectedId(null)
    }
  }, [shouldClearSelected])

  // Only fetch the detail (which signs media URLs and audits location) when the user selects
  // an entry explicitly; otherwise preview the first card from the list payload.
  const displayedEntryId = effectiveSelectedId ?? items[0]?.id ?? null
  const detailQuery = useEntry(studyId, effectiveSelectedId, Boolean(effectiveSelectedId))
  const selectedEntry =
    (effectiveSelectedId ? detailQuery.data : undefined) ??
    items.find((entry) => entry.id === displayedEntryId) ??
    null
  const selectedTags = selectedEntry?.tags ?? []

  // Resets cursor paging when filters or search change so we don't query an old cursor on a new slice.
  function resetPagination() {
    // Any filter or page change drops the initial deep-link exemption so stale selections clear.
    initialRegistoRef.current = null
    setCursorStack([null])
  }

  // Restores every filter and search field back to defaults.
  function clearFilters() {
    setQuery('')
    setDebouncedQuery('')
    setFilters({
      participant: 'all',
      activity: 'all',
      kind: 'all',
      tag: 'all',
      dates: 'all',
    })
    setFreeOnly(false)
    setLateOnly(false)
    resetPagination()
  }

  // Updates one filter key and restarts cursor pagination from page 1.
  function updateFilter(key: keyof FilterState, value: string) {
    setFilters((current) => ({ ...current, [key]: value }))
    resetPagination()
  }

  // Creates-then-attaches a tag in two calls; if attach fails the tag stays in the study, which is harmless.
  async function addTag(name: string) {
    if (!selectedEntry) {
      return
    }
    const current = selectedEntry.tags ?? []
    if (current.some((tag) => tag.name.toLowerCase() === name.toLowerCase())) {
      return
    }
    const known = (tagsQuery.data ?? []).find(
      (tag) => tag.name.toLowerCase() === name.toLowerCase(),
    )
    try {
      const tag = known ?? (await createTag.mutateAsync(name))
      setEntryTags.mutate({
        entryId: selectedEntry.id,
        tagIds: [...current.map((item) => item.id), tag.id],
      })
    } catch {
      // The mutation error is rendered by the detail panel.
    }
  }

  // Detaches a single tag from the currently selected entry.
  function removeTag(tagId: string) {
    if (!selectedEntry) {
      return
    }
    setEntryTags.mutate({
      entryId: selectedEntry.id,
      tagIds: (selectedEntry.tags ?? [])
        .filter((tag) => tag.id !== tagId)
        .map((tag) => tag.id),
    })
  }

  const participantOptions = [
    { value: 'all', label: t('list.allParticipants') },
    ...(participantsQuery.data ?? []).map((participant) => ({
      value: participant.id,
      label: participantLabel(participant),
    })),
  ]

  const activityOptions = [
    { value: 'all', label: t('list.allActivities') },
    ...(activitiesQuery.data ?? []).map((activity) => ({
      value: activity.id,
      label: activity.title,
    })),
  ]

  // Only the types the study's activities record: a study without choices has no choice chip.
  const studyKinds = new Set(
    (activitiesQuery.data ?? []).flatMap((activity) => activity.entry_types),
  )
  const visibleKinds = activitiesQuery.data
    ? (Object.keys(entryKindMeta) as EntryType[]).filter((kind) => studyKinds.has(kind))
    : (Object.keys(entryKindMeta) as EntryType[])

  const kindOptions = [
    { value: 'all', label: t('list.allTypes') },
    ...visibleKinds.map((kind) => ({
      value: kind,
      label: t(entryKindMeta[kind].labelKey),
    })),
  ]

  const tagOptions = [
    { value: 'all', label: t('list.allTags') },
    ...(tagsQuery.data ?? []).map((tag) => ({ value: tag.id, label: tag.name })),
  ]

  const datesOptions = dateOptions.map((option) => ({
    value: option.value,
    label: option.label,
  }))

  // The API counts the whole filtered study, not the rows on this page.
  const kindTotals = entriesQuery.data?.type_totals ?? {}
  const kindCounts = Object.fromEntries(
    visibleKinds.map((kind) => [kind, kindTotals[kind] ?? 0]),
  ) as Record<EntryType, number>

  const tagTotals = entriesQuery.data?.tag_totals ?? {}
  const tagCounts = (tagsQuery.data ?? [])
    .map((tag) => ({
      tag,
      count: tagTotals[tag.id] ?? 0,
    }))
    .filter((item) => item.count > 0)
    .sort((left, right) => right.count - left.count)

  const taggedCount = entriesQuery.data?.tagged_total ?? 0
  const page = cursorStack.length

  return (
    <div className="en-page">
      <header className="en-page-header">
        <div className="en-header-copy">
          <h1 className="en-title">{t('list.title')}</h1>
          <p className="en-subtitle">
            {t('list.subtitle', { total, tagged: taggedCount })}
          </p>
        </div>
        <div className="en-header-actions">
          <div className="en-segmented" role="group" aria-label={t('list.viewModes')}>
            <span className="en-segment is-active" aria-current="true">
              <RowsIcon width={18} height={18} />
              {t('list.viewList')}
            </span>
            <Link className="en-segment" to={`${base}/registos/linha-do-tempo`}>
              <TimelineIcon width={18} height={18} />
              {t('list.viewTimeline')}
            </Link>
          </div>
          <span
            className={`en-live en-live-${eventStatus}`}
            // Live SSE connection indicator announced politely when status flips.
            aria-live="polite"
          >
            {eventStatus === 'live' ? t('list.live') : t('list.offline')}
          </span>
          <Link className="btn" to={exportHref}>
            <ExportIcon width={18} height={18} />
            {t('list.export')}
          </Link>
        </div>
      </header>

      <div className="en-layout">
        <div className="en-main">
          <section className="en-filters" aria-label={t('list.filters')}>
            <div className="en-search-row">
              <label className="en-search">
                <span className="en-visually-hidden">{t('list.searchLabel')}</span>
                <SearchIcon width={18} height={18} />
                <input
                  value={query}
                  placeholder={t('list.searchPlaceholder')}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    resetPagination()
                  }}
                />
              </label>
              <div className="en-view-toggle" role="group" aria-label={t('list.view')}>
                <button
                  type="button"
                  // Expose toggle state to assistive tech for grid vs row layout.
                  aria-pressed={viewMode === 'grid'}
                  aria-label={t('list.viewGrid')}
                  onClick={() => setViewMode('grid')}
                >
                  <GridIcon width={18} height={18} />
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'rows'}
                  aria-label={t('list.viewRows')}
                  onClick={() => setViewMode('rows')}
                >
                  <RowsIcon width={18} height={18} />
                </button>
              </div>
            </div>

            <div className="en-filter-row">
              <FilterMenu
                label={t('list.filterParticipant')}
                value={filters.participant}
                options={participantOptions}
                onChange={(value) => updateFilter('participant', value)}
              />
              <FilterMenu
                label={t('list.filterActivity')}
                value={filters.activity}
                options={activityOptions}
                onChange={(value) => updateFilter('activity', value)}
              />
              <FilterMenu
                label={t('list.filterType')}
                value={filters.kind}
                options={kindOptions}
                onChange={(value) => updateFilter('kind', value)}
              />
              <FilterMenu
                label={t('list.filterTag')}
                value={filters.tag}
                options={tagOptions}
                onChange={(value) => updateFilter('tag', value)}
              />
              <FilterMenu
                label={t('list.filterDates')}
                value={filters.dates}
                options={datesOptions}
                onChange={(value) => updateFilter('dates', value)}
              />
            </div>

            <div className="en-filter-row">
              <button
                type="button"
                className={`en-toggle${freeOnly ? ' is-on' : ''}`}
                aria-pressed={freeOnly}
                aria-label={t('list.freeToggleAria')}
                onClick={() => {
                  setFreeOnly((value) => !value)
                  resetPagination()
                }}
              >
                {t('list.freeOnly')}
                <span className="mono">{freeCount}</span>
              </button>
              <button
                type="button"
                className={`en-toggle${lateOnly ? ' is-on' : ''}`}
                aria-pressed={lateOnly}
                aria-label={t('list.lateToggleAria')}
                onClick={() => {
                  setLateOnly((value) => !value)
                  resetPagination()
                }}
              >
                {t('list.lateOnly')}
                <span className="mono">{lateCount}</span>
              </button>
              <span className="en-hint">{t('list.lateHint')}</span>
            </div>

            <div className="en-filter-row en-tag-row">
              <span className="en-tag-label">{t('list.tags')}</span>
              {tagCounts.map(({ tag, count }) => (
                <button
                  key={tag.id}
                  type="button"
                  className={`en-tag-pill${filters.tag === tag.id ? ' is-on' : ''}`}
                  aria-pressed={filters.tag === tag.id}
                  aria-label={t('list.tagFilterAria', { tag: tag.name })}
                  onClick={() =>
                    updateFilter('tag', filters.tag === tag.id ? 'all' : tag.id)
                  }
                >
                  <TagIcon width={14} height={14} />
                  {tag.name}
                  <span className="mono">{count}</span>
                </button>
              ))}
            </div>
          </section>

          <div className="en-results-meta">
            <span>
              {total === 0
                ? hasActiveFilters
                  ? t('list.showingNone')
                  : t('list.emptyStudy')
                : t('list.showing', {
                    from: (page - 1) * PAGE_SIZE + 1,
                    to: (page - 1) * PAGE_SIZE + items.length,
                    total,
                  })}
            </span>
            <span className="en-kind-counts">
              {visibleKinds.map((kind) => (
                <span key={kind}>
                  {t(kindCountKeys[kind])} {kindCounts[kind]}
                </span>
              ))}
            </span>
          </div>

          {entriesQuery.isError ? (
            <EntryErrorState
              error={entriesQuery.error}
              onRetry={() => void entriesQuery.refetch()}
            />
          ) : entriesQuery.isLoading ? (
            <EntryLoadingState />
          ) : items.length > 0 ? (
            <section
              className={viewMode === 'grid' ? 'en-grid' : 'en-rows'}
              aria-label={t('list.title')}
            >
              {items.map((entry) => (
                <EntryCard
                  key={entry.id}
                  entry={entry}
                  studyId={studyId}
                  tags={entry.tags ?? []}
                  timeZone={timeZone}
                  selected={entry.id === effectiveSelectedId}
                  layout={viewMode}
                  onSelect={() => {
                    initialRegistoRef.current = null
                    setSelectedId(entry.id)
                  }}
                />
              ))}
            </section>
          ) : (
            <EntryEmptyState
              filtered={hasActiveFilters}
              onClearFilters={hasActiveFilters ? clearFilters : undefined}
            />
          )}

          <div className="en-pagination">
            <button
              type="button"
              className="btn en-page-button"
              aria-label={t('list.prevPage')}
              disabled={cursorStack.length <= 1}
              onClick={() => {
                initialRegistoRef.current = null
                setCursorStack((current) =>
                  current.length > 1 ? current.slice(0, -1) : current,
                )
              }}
            >
              <ChevronLeftIcon width={18} height={18} />
            </button>
            <span>{t('list.page', { page })}</span>
            <button
              type="button"
              className="btn en-page-button"
              aria-label={t('list.nextPage')}
              disabled={!nextCursor}
              onClick={() => {
                if (nextCursor) {
                  initialRegistoRef.current = null
                  setCursorStack((current) => [...current, nextCursor])
                }
              }}
            >
              <ChevronRightIcon width={18} height={18} />
            </button>
          </div>
        </div>

        {selectedEntry ? (
          <EntryDetailPanel
            key={selectedEntry.id}
            entry={selectedEntry}
            tags={selectedTags}
            knownTags={tagsQuery.data ?? []}
            timeZone={timeZone}
            busy={Boolean(effectiveSelectedId && detailQuery.isLoading && !detailQuery.data)}
            detailLoaded={Boolean(effectiveSelectedId && detailQuery.data)}
            detailError={detailQuery.isError ? detailQuery.error : undefined}
            tagError={Boolean(createTag.error ?? setEntryTags.error)}
            onLoadDetail={() => {
              initialRegistoRef.current = null
              setSelectedId(selectedEntry.id)
            }}
            onRefreshDetail={() => void detailQuery.refetch()}
            onAddTag={addTag}
            onRemoveTag={removeTag}
          />
        ) : entriesQuery.isError || detailQuery.isError ? (
          <aside className="card en-detail">
            <EntryErrorState
              error={entriesQuery.error ?? detailQuery.error}
              onRetry={() => {
                if (entriesQuery.isError) {
                  void entriesQuery.refetch()
                }
                if (detailQuery.isError) {
                  void detailQuery.refetch()
                }
              }}
            />
          </aside>
        ) : entriesQuery.isLoading || (Boolean(effectiveSelectedId) && detailQuery.isLoading) ? (
          <aside className="card en-detail" aria-busy="true">
            <EntryLoadingState />
          </aside>
        ) : items.length === 0 ? (
          <aside className="card en-detail">
            <EntryEmptyState
              filtered={hasActiveFilters}
              onClearFilters={hasActiveFilters ? clearFilters : undefined}
            />
          </aside>
        ) : (
          <aside className="card en-detail">
            <div className="en-state">
              <span>{t('detail.selectPrompt')}</span>
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
