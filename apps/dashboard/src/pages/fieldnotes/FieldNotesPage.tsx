// Researcher field notes list view (/caderno).
// Provides text search, date range filtering, media counters, and offset-based "load older" pagination.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { fieldNotesErrorMessage, useFieldNotes } from '../../api/fieldNotes'
import { t } from '../../i18n/fieldNotes'
import '../../styles/fieldnotes.css'

const PAGE_SIZE = 20

// Formats note timestamp in European Portuguese medium date + short time.
function formatTakenAt(value: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

// Quick 3-line slice; CSS line-clamp does the rest if lines are long.
function excerpt(value: string): string {
  return value.split(/\r?\n/).slice(0, 3).join(' ').trim()
}

// Main field notes list page; resets offset to 0 whenever search or date filters change.
export default function FieldNotesPage() {
  const [q, setQ] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [offset, setOffset] = useState(0)
  const notesQuery = useFieldNotes({
    q,
    date_from: dateFrom,
    date_to: dateTo,
    limit: PAGE_SIZE,
    offset,
  })
  const result = notesQuery.data
  const notes = result?.items ?? []
  const countText = result?.total === 1
    ? t('list.count.one')
    : t('list.count.many', { count: result?.total ?? 0 })

  return (
    <div className="fn-page">
      <header className="fn-header">
        <div>
          <h1 className="fn-title">{t('list.title')}</h1>
          <p className="fn-subtitle">{t('list.subtitle')}</p>
        </div>
        <Link className="btn btn-p" to="/caderno/nova">
          {t('list.new')}
        </Link>
      </header>

      <section className="fn-filters" aria-label={t('list.title')}>
        <label className="fn-field fn-search">
          <span>{t('list.search')}</span>
          <input
            type="search"
            value={q}
            onChange={(event) => {
              setQ(event.target.value)
              setOffset(0)
            }}
          />
        </label>
        <label className="fn-field">
          <span>{t('list.dateFrom')}</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(event) => {
              setDateFrom(event.target.value)
              setOffset(0)
            }}
          />
        </label>
        <label className="fn-field">
          <span>{t('list.dateTo')}</span>
          <input
            type="date"
            value={dateTo}
            onChange={(event) => {
              setDateTo(event.target.value)
              setOffset(0)
            }}
          />
        </label>
      </section>

      <p
        className="fn-count"
        // Announce filtered note count updates politely to screen readers.
        aria-live="polite"
      >
        {countText}
      </p>

      {notesQuery.isLoading ? <p className="fn-state">{t('list.loading')}</p> : null}
      {notesQuery.error ? (
        <div className="fn-state fn-error" role="alert">
          <span>{fieldNotesErrorMessage(notesQuery.error) || t('list.error')}</span>
          <button type="button" className="btn btn-sm" onClick={() => void notesQuery.refetch()}>
            {t('list.retry')}
          </button>
        </div>
      ) : null}

      {!notesQuery.isLoading && !notesQuery.error && notes.length === 0 ? (
        <p className="fn-state">
          {q || dateFrom || dateTo ? t('list.emptyFiltered') : t('list.empty')}
        </p>
      ) : null}

      {notes.length > 0 ? (
        <div className="fn-note-list">
          {notes.map((note) => {
            const photos = note.media?.filter((item) => item.mime_type.startsWith('image/')) ?? []
            const audios = note.media?.filter((item) => item.mime_type.startsWith('audio/')) ?? []
            const firstPhoto = photos[0]
            return (
              <article className="fn-note-card" key={note.id}>
                {firstPhoto?.thumbnail_url || firstPhoto?.url ? (
                  <img
                    className="fn-card-image"
                    src={firstPhoto.thumbnail_url ?? firstPhoto.url ?? ''}
                    // Decorative thumbnail; the adjacent Link aria-label carries the note title.
                    alt=""
                  />
                ) : null}
                <Link
                  className="fn-card-content"
                  to={`/caderno/${note.id}`}
                  aria-label={t('list.open', { title: note.title })}
                >
                  <h2>{note.title}</h2>
                  <time dateTime={note.taken_at}>{formatTakenAt(note.taken_at)}</time>
                  {note.body ? <p>{excerpt(note.body)}</p> : null}
                  {photos.length || audios.length ? (
                    <span className="fn-media-count">
                      {photos.length
                        ? photos.length === 1
                          ? t('list.photos.one')
                          : t('list.photos.many', { count: photos.length })
                        : null}
                      {photos.length && audios.length ? ' · ' : null}
                      {audios.length
                        ? audios.length === 1
                          ? t('list.audio.one')
                          : t('list.audio.many', { count: audios.length })
                        : null}
                    </span>
                  ) : null}
                </Link>
              </article>
            )
          })}
        </div>
      ) : null}

      {result && offset + notes.length < result.total ? (
        <button
          type="button"
          className="btn fn-older"
          onClick={() => setOffset((current) => current + notes.length)}
          disabled={notesQuery.isFetching}
        >
          {t('list.older')}
        </button>
      ) : null}
    </div>
  )
}
