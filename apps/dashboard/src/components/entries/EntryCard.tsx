// Entry list item rendered either as a grid card or a compact table-like row on the Entries page.

import type { KeyboardEvent } from 'react'
import { entriesErrorMessage, useRetryEntryMedia } from '../../api/entries'
import { t } from '../../i18n/entries'
import {
  entryAlias,
  entryKindMeta,
  entryStatusOf,
  formatReceived,
  formatStamp,
  isFree,
  isLate,
  lateMinutes,
  type EntryOut,
  type TagOut,
} from './entryMeta'
import { EntryTypeIcon, RefreshIcon } from './EntryIcons'
import EntryArtwork from './EntryArtwork'

type EntryCardProps = {
  entry: EntryOut
  studyId: string
  tags: TagOut[]
  timeZone: string
  selected: boolean
  layout: 'grid' | 'rows'
  onSelect: () => void
}

/**
 * Interactive card/row for a single participant entry, with inline media retry when processing failed.
 */
export default function EntryCard({
  entry,
  studyId,
  tags,
  timeZone,
  selected,
  layout,
  onSelect,
}: EntryCardProps) {
  const retryMedia = useRetryEntryMedia(studyId)
  const retrying = retryMedia.isPending
  const retryError = retryMedia.error ? entriesErrorMessage(retryMedia.error) : null
  const kind = entryKindMeta[entry.entry_type]
  const status = retrying ? 'processing' : entryStatusOf(entry)
  const failed = status === 'failed'
  // se demorou mais de 15 min a chegar já conta como atrasado
  const late = !retrying && isLate(entry)
  const activity = entry.activity_title ?? t('activity.unknown')
  const alias = entryAlias(entry)

  // Mirror native button activation for <article role="button">; preventDefault stops Space from scrolling.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSelect()
    }
  }

  const statusPill =
    status === 'processing' ? (
      <span className="pill wa">{t('status.processing')}</span>
    ) : failed ? (
      <span className="pill da">{t('status.failed')}</span>
    ) : null

  const latePill = late ? (
    <span className="pill wa en-late-pill">
      {t('list.lateBy', { minutes: lateMinutes(entry) })}
    </span>
  ) : null

  const retryButton = failed || retrying ? (
    <span className="en-retry-wrap">
      <button
        type="button"
        className="btn btn-sm en-retry"
        disabled={retrying}
        onClick={(event) => {
          // Don't open/select the card when the user only meant to retry media processing.
          event.stopPropagation()
          retryMedia.mutate(entry.id)
        }}
      >
        <RefreshIcon width={16} height={16} />
        {retrying ? t('list.retrying') : t('list.retry')}
      </button>
      {retryError ? (
        <span className="en-retry-error" role="alert">
          {retryError}
        </span>
      ) : null}
    </span>
  ) : null

  if (layout === 'rows') {
    return (
      <article
        className={`en-row${selected ? ' is-selected' : ''}`}
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        onClick={onSelect}
        onKeyDown={onKeyDown}
      >
        <div className="en-row-art">
          <EntryArtwork entry={entry} retrying={retrying} />
        </div>
        <span className="en-row-participant mono">{alias}</span>
        <span className="en-row-type">
          <EntryTypeIcon kind={entry.entry_type} width={14} height={14} />
          {t(kind.labelKey)}
        </span>
        <span className="en-row-activity">{activity}</span>
        <span className="en-row-times mono">
          {formatStamp(entry.recorded_at, timeZone)} → {formatReceived(entry, timeZone)}
        </span>
        <span className="en-row-tags">
          {isFree(entry) ? <span className="pill ne">{t('list.free')}</span> : null}
          {tags.map((tag) => (
            <span key={tag.id} className="en-tag">
              {tag.name}
            </span>
          ))}
        </span>
        <span className="en-row-status">
          {statusPill}
          {latePill}
        </span>
        {retryButton}
      </article>
    )
  }

  return (
    <article
      className={`en-card${selected ? ' is-selected' : ''}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      <EntryArtwork entry={entry} retrying={retrying} />
      <div className="en-card-body">
        <div className="en-card-top">
          <span className="mono en-card-participant">{alias}</span>
          <span className="en-card-type">
            <EntryTypeIcon kind={entry.entry_type} width={14} height={14} />
            {t(kind.labelKey)}
          </span>
        </div>
        <span className="en-card-activity">{activity}</span>
        <div className="en-card-times">
          <span>{t('list.recorded')}</span>
          <span className="mono">{formatStamp(entry.recorded_at, timeZone)}</span>
          <span>{t('list.received')}</span>
          <span className="mono">{formatReceived(entry, timeZone)}</span>
        </div>
        <div className="en-card-tags">
          {isFree(entry) ? <span className="pill ne">{t('list.free')}</span> : null}
          {tags.map((tag) => (
            <span key={tag.id} className="en-tag">
              {tag.name}
            </span>
          ))}
          {latePill}
          {statusPill}
        </div>
        {retryButton}
      </div>
    </article>
  )
}
