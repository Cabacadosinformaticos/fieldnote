// Side inspector panel for a selected entry: full-res media, prompt timeline, GPS/route, and tags.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { t } from '../../i18n/entries'
import { CheckIcon } from '../icons'
import { EntryErrorState } from './EntryStates'
import EntryContextSection from './EntryContextSection'
import RouteMap from './RouteMap'
import {
  entryAlias,
  entryKindMeta,
  entryStatusMeta,
  entryStatusOf,
  formatPromptDuration,
  formatReceived,
  formatStamp,
  isFree,
  scaleAnswer,
  scaleTypeKey,
  paletteFor,
  zonedParts,
  type EntryOut,
  type TagOut,
} from './entryMeta'
import {
  AlertTriangleIcon,
  FullscreenIcon,
  InfoIcon,
  MapPinIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  TagIcon,
} from './EntryIcons'
import { ScenicFrame, ScaleDots, Waveform } from './EntryArtwork'
import DrawingComposite from './DrawingComposite'

type EntryDetailPanelProps = {
  entry: EntryOut
  tags: TagOut[]
  knownTags: TagOut[]
  timeZone: string
  busy?: boolean
  detailLoaded?: boolean
  detailError?: unknown
  tagError?: boolean
  onLoadDetail?: () => void
  onRefreshDetail?: () => void
  onAddTag: (name: string) => void
  onRemoveTag: (tagId: string) => void
}

/**
 * Detailed entry inspector rendered beside the entries list.
 * Defers sensitive/heavy fields (full media, coordinates, route) until detailLoaded is true,
 * and proactively refreshes expiring signed media URLs before they 403.
 */
export default function EntryDetailPanel({
  entry,
  tags,
  knownTags,
  timeZone,
  busy,
  detailLoaded = true,
  detailError,
  tagError,
  onLoadDetail,
  onRefreshDetail,
  onAddTag,
  onRemoveTag,
}: EntryDetailPanelProps) {
  const [playing, setPlaying] = useState(false)
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const [copiedCoords, setCopiedCoords] = useState(false)
  const [copyCoordsFailed, setCopyCoordsFailed] = useState(false)
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const lastRefreshedExpiryRef = useRef<string | null>(null)
  const retriedUrlRef = useRef<string | null>(null)
  const [newTag, setNewTag] = useState('')
  const kind = entryKindMeta[entry.entry_type]
  const status = entryStatusOf(entry)
  const statusMeta = entryStatusMeta[status]
  const scale = scaleAnswer(entry)
  // nos desenhos o PNG são os traços e a foto de fundo vem noutro ficheiro
  const drawingMedia =
    entry.entry_type === 'drawing'
      ? entry.media?.find((item) => item.mime_type === 'image/png')
      : undefined
  const backgroundMedia =
    entry.entry_type === 'drawing'
      ? entry.media?.find((item) => item.mime_type !== 'image/png')
      : undefined
  // Sometimes entries carry extra attachments, so match the mime prefix first before falling back to [0].
  const mediaPrefix =
    entry.entry_type === 'photo'
      ? 'image/'
      : entry.entry_type === 'video'
        ? 'video/'
        : entry.entry_type === 'audio'
          ? 'audio/'
          : null
  const media =
    drawingMedia ??
    (mediaPrefix
      ? entry.media?.find((item) => item.mime_type.startsWith(mediaPrefix))
      : undefined) ?? entry.media?.[0]
  const availableTags = knownTags.filter(
    (tag) => !tags.some((current) => current.name === tag.name),
  )
  const activity = entry.activity_title ?? t('activity.unknown')
  const alias = entryAlias(entry)
  const mediaExpiresAt =
    drawingMedia?.url_expires_at ??
    backgroundMedia?.url_expires_at ??
    media?.url_expires_at ??
    null

  // Schedule a silent detail refetch 60 s before the signed media URL expires;
  // re-runs whenever detailLoaded flips or the server gives us a fresh url_expires_at.
  useEffect(() => {
    if (!detailLoaded || !mediaExpiresAt || !onRefreshDetail) {
      return
    }
    const expiresMs = Date.parse(mediaExpiresAt)
    if (!Number.isFinite(expiresMs)) {
      return
    }
    const delay = Math.max(0, expiresMs - 60_000 - Date.now())
    // If the server hands back an already-expired URL, don't DDOS ourselves in a 0ms loop.
    if (delay === 0 && lastRefreshedExpiryRef.current === mediaExpiresAt) {
      return
    }
    const timer = setTimeout(() => {
      lastRefreshedExpiryRef.current = mediaExpiresAt
      onRefreshDetail()
    }, delay)
    return () => clearTimeout(timer)
  }, [detailLoaded, mediaExpiresAt, onRefreshDetail])

  // On the first load error for a given URL, ask for a fresh signed URL; only mark broken on a second failure.
  function handleMediaError(url: string) {
    if (onRefreshDetail && retriedUrlRef.current !== url) {
      retriedUrlRef.current = url
      onRefreshDetail()
      return
    }
    setBrokenUrl(url)
  }

  /** Copy GPS coordinates formatted to 6 decimal places (~11 cm precision) to clipboard. */
  async function copyCoordinates(lat: number, lon: number) {
    const text = `${lat.toFixed(6)}, ${lon.toFixed(6)}`
    setCopyCoordsFailed(false)
    try {
      await navigator.clipboard.writeText(text)
      setCopiedCoords(true)
      setTimeout(() => setCopiedCoords(false), 2000)
    } catch {
      setCopyCoordsFailed(true)
    }
  }

  /** Toggle the hidden/custom play button in sync with the native <audio> element. */
  function toggleAudio() {
    const audio = audioRef.current
    if (!audio) {
      return
    }
    if (audio.paused) {
      void audio.play().catch(() => setPlaying(false))
    } else {
      audio.pause()
    }
  }

  /** Ask the browser for fullscreen video playback when supported. */
  async function openVideoFullscreen() {
    const video = videoRef.current
    if (!video) {
      return
    }
    try {
      await video.requestFullscreen()
    } catch {
      // The browser may refuse fullscreen; the inline controls still work.
    }
  }

  /** Add a trimmed tag when the user presses Enter in the quick-tag input. */
  function submitTag(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') {
      return
    }
    event.preventDefault()
    const value = newTag.trim()
    if (!value) {
      return
    }
    onAddTag(value)
    setNewTag('')
  }

  /** Pick the right media/content preview for the entry's status, type, and audit load state. */
  function renderMedia() {
    if (status === 'processing') {
      return (
        <div className="en-detail-media en-detail-state">
          <RefreshIcon width={28} height={28} />
          <span>{t('list.processingTitle')}</span>
          <small>{t('detail.mediaProcessing')}</small>
        </div>
      )
    }

    if (status === 'failed') {
      return (
        <div className="en-detail-media en-detail-state en-detail-state-failed">
          <AlertTriangleIcon width={28} height={28} />
          <span>{t('list.failedTitle')}</span>
          <small>{t('detail.mediaFailed')}</small>
        </div>
      )
    }

    if (entry.entry_type === 'text') {
      return (
        <div className="en-detail-text">
          <p>{entry.body ?? t('detail.mediaUnavailable')}</p>
        </div>
      )
    }

    if (entry.entry_type === 'choice') {
      return (
        <div className="en-detail-text">
          <p>{entry.choice ?? t('detail.mediaUnavailable')}</p>
        </div>
      )
    }

    if (entry.entry_type === 'scale' && scale) {
      return (
        <div className="en-detail-scale">
          <span className="en-scale-number">
            {scale.value}
            {scale.points > 0 ? <span> de {scale.points}</span> : null}
          </span>
          <ScaleDots scale={scale} />
          <div className="en-scale-meta">
            <span className="en-scale-meta-label">{t('detail.scaleShown')}</span>
            <strong>
              {t(scaleTypeKey(scale.type))}
              {scale.points > 0 ? ` · ${scale.points}` : ''}
            </strong>
            <span className="en-scale-labels">
              {scale.labels.map((label, index) => (
                <span
                  key={`${label}-${index}`}
                  className={index + 1 === scale.value ? 'is-chosen' : undefined}
                >
                  {label}
                </span>
              ))}
            </span>
            <span className="en-scale-ordinal">{t('detail.scaleOrdinal')}</span>
          </div>
        </div>
      )
    }

    if (entry.entry_type === 'drawing') {
      const drawingUrl = detailLoaded
        ? drawingMedia?.url
        : drawingMedia?.thumbnail_url
      const photoUrl = detailLoaded
        ? backgroundMedia?.url
        : backgroundMedia?.thumbnail_url
      const brokenImage =
        Boolean(drawingUrl && brokenUrl === drawingUrl) ||
        Boolean(photoUrl && brokenUrl === photoUrl)
      if (drawingUrl && !brokenImage) {
        return (
          <div className={`en-detail-media${detailLoaded ? '' : ' en-detail-load'}`}>
            <DrawingComposite
              alias={alias}
              className="dw-detail-composite"
              drawingUrl={drawingUrl}
              photoUrl={photoUrl}
              onImageError={handleMediaError}
            />
            {!detailLoaded && onLoadDetail ? (
              <div className="en-detail-load-overlay">
                <button type="button" className="btn btn-dk" onClick={onLoadDetail}>
                  <PlayIcon width={16} height={16} />
                  {t('list.loadFiles')}
                </button>
              </div>
            ) : null}
          </div>
        )
      }
      if (!detailLoaded && onLoadDetail) {
        return (
          <div className="en-detail-media en-detail-load">
            <ScenicFrame palette={paletteFor(entry.id)} className="en-detail-scenic" />
            <div className="en-detail-load-overlay">
              <button type="button" className="btn btn-dk" onClick={onLoadDetail}>
                <PlayIcon width={16} height={16} />
                {t('list.loadFiles')}
              </button>
            </div>
          </div>
        )
      }
      return (
        <div className="en-detail-media en-detail-state">
          <ScenicFrame palette={paletteFor(entry.id)} className="en-detail-scenic" />
          <small>{t('detail.mediaUnavailable')}</small>
        </div>
      )
    }

    if (!detailLoaded && onLoadDetail) {
      return (
        <div className="en-detail-media en-detail-load">
          {media?.thumbnail_url ? (
            <img
              src={media.thumbnail_url}
              alt={
                entry.entry_type === 'video'
                  ? t('detail.videoAlt', { alias })
                  : t('detail.photoAlt', { alias })
              }
              className="en-detail-media-file"
            />
          ) : (
            <ScenicFrame palette={paletteFor(entry.id)} className="en-detail-scenic" />
          )}
          <div className="en-detail-load-overlay">
            <button type="button" className="btn btn-dk" onClick={onLoadDetail}>
              <PlayIcon width={16} height={16} />
              {t('list.loadFiles')}
            </button>
          </div>
        </div>
      )
    }

    if (!media || !media.url || brokenUrl === media.url) {
      return (
        <div className="en-detail-media en-detail-state">
          <ScenicFrame palette={paletteFor(entry.id)} className="en-detail-scenic" />
          <small>{t('detail.mediaUnavailable')}</small>
        </div>
      )
    }

    const mediaUrl = media.url

    if (entry.entry_type === 'audio') {
      return (
        <div className="en-detail-media en-detail-audio">
          <button
            type="button"
            className="en-audio-play"
            aria-label={playing ? t('detail.pause') : t('detail.play')}
            onClick={toggleAudio}
          >
            {playing ? <PauseIcon width={20} height={20} /> : <PlayIcon width={20} height={20} />}
          </button>
          <Waveform color="#7FD3BF" />
          <audio
            ref={audioRef}
            controls
            src={mediaUrl}
            className="en-detail-media-file"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => handleMediaError(mediaUrl)}
          />
        </div>
      )
    }

    if (entry.entry_type === 'video') {
      return (
        <div className="en-detail-media">
          <video
            ref={videoRef}
            controls
            playsInline
            preload="metadata"
            src={mediaUrl}
            className="en-detail-media-file"
            onError={() => handleMediaError(mediaUrl)}
          />
          <div className="en-video-controls">
            <button
              type="button"
              aria-label={t('detail.fullscreen')}
              onClick={() => void openVideoFullscreen()}
            >
              <FullscreenIcon width={20} height={20} />
            </button>
          </div>
        </div>
      )
    }

    return (
      <div className="en-detail-media">
        <img
          src={mediaUrl}
          alt={t('detail.photoAlt', { alias })}
          className="en-detail-media-file"
          onError={() => handleMediaError(mediaUrl)}
        />
      </div>
    )
  }

  const latitude = entry.latitude
  const longitude = entry.longitude
  // Build the prompt lifecycle summary (sent -> opened -> answered + response latency).
  const promptParts = (() => {
    if (isFree(entry)) {
      return []
    }
    const parts: string[] = []
    if (entry.prompt_sent_at) {
      parts.push(
        t('detail.requestSentAt', { time: zonedParts(entry.prompt_sent_at, timeZone).time }),
      )
    }
    if (entry.prompt_opened_at) {
      parts.push(
        t('detail.requestOpenedAt', { time: zonedParts(entry.prompt_opened_at, timeZone).time }),
      )
    }
    parts.push(
      t('detail.requestAnsweredAt', { time: zonedParts(entry.recorded_at, timeZone).time }),
    )
      // Pick the earliest known prompt timestamp as the start of the participant's response latency.
      const durationStart = entry.prompt_opened_at ?? entry.prompt_shown_at ?? entry.prompt_sent_at
    if (durationStart) {
      parts.push(formatPromptDuration(durationStart, entry.recorded_at))
    }
    return parts
  })()

  return (
    <aside className="card en-detail" aria-label={t('detail.selected')}>
      <div className="en-detail-head">
        <div className="en-detail-heading">
          <span className="en-detail-kicker">{t('detail.selected')}</span>
          <span className="en-detail-title">
            <span className="mono">{alias}</span> · {t(kind.labelKey)}
          </span>
          <span className="en-detail-activity">{activity}</span>
        </div>
        <span className={`pill ${statusMeta.tone}`}>
          {status === 'ready' ? <CheckIcon width={14} height={14} /> : null}
          {t(statusMeta.labelKey)}
        </span>
      </div>

      {detailError ? (
        <EntryErrorState error={detailError} onRetry={onRefreshDetail} />
      ) : busy ? (
        <div className="en-detail-media en-detail-state" aria-busy="true">
          <RefreshIcon width={28} height={28} />
          <span>{t('list.loading')}</span>
        </div>
      ) : (
        renderMedia()
      )}

      {entry.entry_type !== 'text' && entry.entry_type !== 'scale' && entry.body ? (
        <p className="en-detail-quote">{entry.body}</p>
      ) : null}

      <div className="en-detail-rows">
        <div>
          <span>{t('detail.recorded')}</span>
          <span className="mono">{formatStamp(entry.recorded_at, timeZone)}</span>
        </div>
        <div>
          <span>{t('detail.received')}</span>
          <span className="mono">{formatReceived(entry, timeZone)}</span>
        </div>
      </div>

      <div className="en-detail-section">
        <span className="en-detail-h3">{t('detail.requestTitle')}</span>
        {isFree(entry) ? (
          <p className="sub">{t('detail.noRequest')}</p>
        ) : (
          <p className="en-request-summary">{promptParts.join(' · ')}</p>
        )}
      </div>

      <div className="en-detail-section">
        <span className="en-detail-h3">{t('detail.location')}</span>
        {latitude !== null && longitude !== null ? (
          <div className="en-location-box">
            <div className="en-location-head">
              <span className="en-detail-location">
                <MapPinIcon width={16} height={16} />
                <span>{t('detail.locationRecorded')}</span>
              </span>
              {detailLoaded ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void copyCoordinates(latitude, longitude)}
                >
                  {copiedCoords ? t('detail.locationCopied') : t('detail.locationCopy')}
                </button>
              ) : onLoadDetail ? (
                <button type="button" className="btn btn-sm" onClick={onLoadDetail}>
                  {t('list.loadFiles')}
                </button>
              ) : null}
            </div>
            {detailLoaded ? (
              <span className="mono en-location-coords">
                {latitude.toFixed(6)}, {longitude.toFixed(6)}
              </span>
            ) : null}
            <p className="sub en-location-audit">{t('detail.locationAudit')}</p>
            {copyCoordsFailed ? (
              <p className="sub" role="alert">
                {t('detail.locationCopyError')}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="sub">{t('detail.locationNone')}</p>
        )}
        {entry.route_point_count != null ? (
          <div className="en-route">
            <span className="en-detail-location">
              {t('detail.route.title', { count: entry.route_point_count })}
            </span>
            {detailLoaded && entry.route ? (
              <RouteMap points={entry.route} />
            ) : !detailLoaded && onLoadDetail ? (
              <button type="button" className="btn btn-sm" onClick={onLoadDetail}>
                {t('list.loadFiles')}
              </button>
            ) : null}
            <p className="sub en-location-audit">{t('detail.route.audit')}</p>
          </div>
        ) : null}
      </div>

      <EntryContextSection entry={entry} />

      <div className="en-detail-section">
        <span className="en-detail-h3">{t('detail.tags')}</span>
        <div className="en-detail-tags">
          {tags.map((tag) => (
            <span key={tag.id} className="en-tag en-tag-removable">
              {tag.name}
              <button
                type="button"
                aria-label={t('detail.removeTag', { tag: tag.name })}
                onClick={() => onRemoveTag(tag.id)}
              >
                ×
              </button>
            </span>
          ))}
          <button
            type="button"
            className="en-tag-add"
            onClick={() => setTagMenuOpen((value) => !value)}
            aria-expanded={tagMenuOpen}
          >
            <PlusIcon width={14} height={14} />
            {t('detail.addTag')}
          </button>
        </div>
        {tagMenuOpen ? (
          <div className="en-tag-menu">
            {availableTags.length > 0 ? (
              availableTags.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => {
                    onAddTag(tag.name)
                    setTagMenuOpen(false)
                  }}
                >
                  <TagIcon width={14} height={14} />
                  {tag.name}
                </button>
              ))
            ) : (
              <span className="sub">{t('detail.allTagsUsed')}</span>
            )}
          </div>
        ) : null}
        <label className="en-tag-input">
          <TagIcon width={16} height={16} />
          <input
            value={newTag}
            placeholder={t('detail.tagInput')}
            onChange={(event) => setNewTag(event.target.value)}
            onKeyDown={submitTag}
          />
        </label>
        {tagError ? (
          <p className="sub en-detail-note" role="alert">
            <AlertTriangleIcon width={16} height={16} />
            {t('detail.tagsError')}
          </p>
        ) : (
          <p className="sub en-detail-note">{t('detail.tagsSaved')}</p>
        )}
      </div>

      {status === 'failed' ? (
        <p className="sub en-detail-failed-note">
          <AlertTriangleIcon width={16} height={16} />
          {t('detail.mediaFailed')}
        </p>
      ) : null}

      <p className="sub en-detail-note">
        <InfoIcon width={16} height={16} />
        <span>{t('detail.auditNote')}</span>
      </p>
    </aside>
  )
}
