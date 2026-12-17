// Card summary for a single team diary note in the Diário list.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { DiaryNote } from '../../api/diary'
import { t } from '../../i18n/diary'
import { AudioIcon, MapPinIcon, PhotoIcon, VideoIcon } from '../entries/EntryIcons'
import { ConversationIcon } from './DiaryIcons'

type Props = {
  studyId: string
  note: DiaryNote
  tabName?: string | null
  showAuthor?: boolean
}

// Format ISO timestamp as medium pt-PT date and short time.
function formatTakenAt(value: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

// Derive display heading (note title or first non-empty body line) and remaining excerpt.
function notePreview(note: DiaryNote): { heading: string; excerpt: string } {
  const title = note.title.trim()
  const lines = note.body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (title) {
    return { heading: title, excerpt: lines.slice(0, 3).join(' ') }
  }
  if (lines.length > 0) {
    const first = lines[0]
    const heading = first.length > 90 ? `${first.slice(0, 87)}…` : first
    return { heading, excerpt: lines.slice(1, 4).join(' ') }
  }
  return { heading: t('note.untitled'), excerpt: '' }
}

// Renders one diary note card with thumbnail, badges, attachment icons, and edit attribution.
export default function DiaryNoteCard({
  studyId,
  note,
  tabName,
  showAuthor = true,
}: Props) {
  const { heading, excerpt } = notePreview(note)
  const [failedThumbUrl, setFailedThumbUrl] = useState<string | null>(null)
  const media = note.media ?? []
  const photos = media.filter((item) => item.mime_type.startsWith('image/'))
  const audios = media.filter((item) => item.mime_type.startsWith('audio/'))
  const videos = media.filter((item) => item.mime_type.startsWith('video/'))
  const firstPhoto = photos[0]
  const thumbUrl = firstPhoto?.thumbnail_url ?? firstPhoto?.url ?? null
  const hasLocation = note.latitude !== null && note.longitude !== null
  const authorName = note.author_name ?? t('note.unknownAuthor')
  const editedByOther = Boolean(
    note.updated_by_name &&
      (note.updated_by_user_id !== note.author_user_id ||
        note.updated_by_name !== note.author_name),
  )

  return (
    <article className="dy-note-card">
      {thumbUrl && failedThumbUrl !== thumbUrl ? (
        <img
          className="dy-note-thumb"
          src={thumbUrl}
          alt=""
          loading="lazy"
          onError={() => setFailedThumbUrl(thumbUrl)}
        />
      ) : thumbUrl ? (
        <div className="dy-note-thumb dy-note-thumb-fallback" aria-hidden="true">
          <PhotoIcon width={32} height={32} />
        </div>
      ) : null}
      <Link
        className="dy-note-link"
        to={`/estudos/${studyId}/diario/${note.id}`}
        aria-label={t('note.openAria', { title: heading })}
      >
        <div className="dy-note-badges">
          {note.kind === 'conversation' ? (
            <span className="pill pr">
              <ConversationIcon />
              {t('note.kind.conversation')}
            </span>
          ) : null}
          {tabName ? <span className="pill ne">{tabName}</span> : null}
        </div>

        <h3 className="dy-note-title">{heading}</h3>

        {excerpt ? <p className="dy-note-excerpt">{excerpt}</p> : null}

        <div className="dy-note-footer">
          <div className="dy-note-meta">
            {showAuthor ? <span>{authorName}</span> : <span />}
            <time dateTime={note.taken_at}>{formatTakenAt(note.taken_at)}</time>
          </div>

          {editedByOther && note.updated_by_name ? (
            <span className="dy-note-edited">
              {t('note.editedBy', { name: note.updated_by_name })}
            </span>
          ) : null}

          {photos.length > 0 || audios.length > 0 || videos.length > 0 || hasLocation ? (
            <div className="dy-media-icons">
              {photos.length > 0 ? (
                <span className="dy-media-chip" title={t('note.photosCount', { count: photos.length })}>
                  <PhotoIcon width={15} height={15} />
                  <span>{photos.length}</span>
                </span>
              ) : null}
              {audios.length > 0 ? (
                <span className="dy-media-chip" title={t('note.audioCount', { count: audios.length })}>
                  <AudioIcon width={15} height={15} />
                  <span>{audios.length}</span>
                </span>
              ) : null}
              {videos.length > 0 ? (
                <span className="dy-media-chip" title={t('note.videoCount', { count: videos.length })}>
                  <VideoIcon width={15} height={15} />
                  <span>{videos.length}</span>
                </span>
              ) : null}
              {hasLocation ? (
                <span className="dy-media-chip" title={t('note.hasLocation')} aria-label={t('note.hasLocation')}>
                  <MapPinIcon width={15} height={15} />
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </Link>
    </article>
  )
}
