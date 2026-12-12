// Thumbnail and visual-summary artwork rendered inside entry cards and detail fallbacks.

import { useState } from 'react'
import { t } from '../../i18n/entries'
import DrawingComposite from './DrawingComposite'
import {
  entryAlias,
  entryStatusOf,
  faceMouthIndex,
  isFree,
  paletteFor,
  scaleAnswer,
  scaleChosenIndex,
  type EntryOut,
  type ScaleAnswer,
} from './entryMeta'
import { AlertTriangleIcon, EntryTypeIcon, PlayIcon, RefreshIcon } from './EntryIcons'

type Palette = ReturnType<typeof paletteFor>

/** Decorative landscape SVG used as a calm placeholder when media is missing or gated behind "Load files". */
export function ScenicFrame({
  palette,
  className,
}: {
  palette?: Palette
  className?: string
}) {
  const colors = palette ?? paletteFor('default')

  return (
    <svg
      className={className}
      viewBox="0 0 240 128"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect width="240" height="128" fill={colors.sky} />
      <circle cx="192" cy="30.72" r="15.36" fill={colors.sun} />
      <path d="M0 79.36Q60 57.6 120 76.8T240 70.4V128H0z" fill={colors.far} />
      <path d="M0 102.4Q72 87.04 144 102.4T240 97.28V128H0z" fill={colors.near} />
      <rect x="33.6" y="38.4" width="7.2" height="51.2" fill={colors.trunk} />
      <circle cx="37.2" cy="38.4" r="21.76" fill={colors.tree} />
      <circle cx="64.8" cy="48.64" r="14.08" fill={colors.tree2} />
    </svg>
  )
}

// Fake waveform heights; decoding every audio file just for the grid would melt the browser.
const WAVE_BARS = [10, 22, 14, 30, 38, 20, 44, 28, 16, 34, 42, 24, 12, 30, 20, 36, 14, 26, 18, 10]

/** Static bar-chart waveform badge for audio entries. */
export function Waveform({ color = '#0E7C66' }: { color?: string }) {
  return (
    <span className="en-wave" aria-hidden="true">
      {WAVE_BARS.map((height, index) => (
        <i key={index} style={{ height, background: color }} />
      ))}
    </span>
  )
}

// Five mouth Bezier curves ordered from frowning (0) to beaming (4).
const FACE_MOUTHS = [
  'M8.5 16.5c1-1.6 2.1-2.3 3.5-2.3s2.5.7 3.5 2.3',
  'M8.5 16c1-.7 2.1-1.1 3.5-1.1s2.5.4 3.5 1.1',
  'M8.5 15.6h7',
  'M8.5 14.6c1 1.6 2.1 2.3 3.5 2.3s2.5-.7 3.5-2.3',
  'M8 14c1.2 2.4 2.6 3.5 4 3.5s2.8-1.1 4-3.5',
]

/** Single mood-face glyph used in 3- or 5-point face scales. */
function Face({ mood, chosen }: { mood: number; chosen: boolean }) {
  return (
    <svg className={`en-face${chosen ? ' is-chosen' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.12" />
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="8.8" cy="9.4" r="1.2" fill="currentColor" />
      <circle cx="15.2" cy="9.4" r="1.2" fill="currentColor" />
      <path
        d={FACE_MOUTHS[Math.min(mood, FACE_MOUTHS.length - 1)]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Renders a scale answer either as mood faces (3/5 points) or filled dots, exposed as a single accessible img. */
export function ScaleDots({ scale }: { scale: ScaleAnswer }) {
  if (scale.points <= 0) {
    return null
  }
  const chosenIndex = scaleChosenIndex(scale.value, scale.points, scale.type)

  if (scale.type === 'faces' && (scale.points === 3 || scale.points === 5)) {
    return (
      <span className="en-scale-faces" role="img" aria-label={`${scale.value} de ${scale.points}`}>
        {Array.from({ length: scale.points }, (_, index) => (
          <Face
            key={index}
            mood={faceMouthIndex(index, scale.points, FACE_MOUTHS.length)}
            chosen={index === chosenIndex}
          />
        ))}
      </span>
    )
  }

  return (
    <span className="en-scale-dots" role="img" aria-label={`${scale.value} de ${scale.points}`}>
      {Array.from({ length: scale.points }, (_, index) => (
        <i key={index} className={chosenIndex >= 0 && index <= chosenIndex ? 'is-filled' : ''} />
      ))}
    </span>
  )
}

/** Pick the display string for text or choice entries. */
function textOf(entry: EntryOut): string {
  if (entry.entry_type === 'choice') {
    return entry.choice ?? ''
  }
  return entry.body ?? ''
}

/**
 * Picks the card preview for an entry based on its processing state and type.
 * Tracks the last broken URL in state so refreshing a signed URL automatically retries rendering.
 */
export default function EntryArtwork({ entry, retrying }: { entry: EntryOut; retrying?: boolean }) {
  // Store the URL string (not a boolean) so a newly refreshed URL isn't stuck marked as failed.
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const status = retrying ? 'processing' : entryStatusOf(entry)
  const scale = scaleAnswer(entry)

  if (status === 'processing') {
    return (
      <div className="en-art en-art-state">
        <RefreshIcon width={26} height={26} />
        <span>{t('list.processingTitle')}</span>
      </div>
    )
  }

  if (status === 'failed') {
    return (
      <div className="en-art en-art-state en-art-state-failed">
        <AlertTriangleIcon width={26} height={26} />
        <span>{t('list.failedTitle')}</span>
      </div>
    )
  }

  if (entry.entry_type === 'text' || entry.entry_type === 'choice') {
    return (
      <div className="en-art en-art-text">
        <p>{textOf(entry) || t('detail.mediaUnavailable')}</p>
      </div>
    )
  }

  if (entry.entry_type === 'scale') {
    if (scale && scale.points > 0) {
      return (
        <div className="en-art en-art-scale">
          <span className="en-scale-number">
            {scale.value}
            <span> de {scale.points}</span>
          </span>
          <ScaleDots scale={scale} />
        </div>
      )
    }
    return (
      <div className="en-art en-art-scale">
        <span className="en-scale-number en-scale-value-only">
          {entry.value !== null && entry.value !== undefined
            ? t('scale.valueOnly', { value: entry.value })
            : t('detail.mediaUnavailable')}
        </span>
      </div>
    )
  }

  if (entry.entry_type === 'audio') {
    return (
      <div className="en-art en-art-audio">
        <Waveform />
      </div>
    )
  }

  if (entry.entry_type === 'drawing') {
    // Drawings store the transparent ink layer as PNG and any optional backdrop photo under another mime type.
    const drawing = (entry.media ?? []).find(
      (item) => item.status === 'processed' && item.mime_type === 'image/png',
    )
    const photo = (entry.media ?? []).find(
      (item) => item.status === 'processed' && item.mime_type !== 'image/png',
    )
    const drawingUrl = drawing?.thumbnail_url ?? drawing?.url
    const photoUrl = photo?.thumbnail_url ?? photo?.url
    if (drawingUrl && failedUrl !== drawingUrl && (!photoUrl || failedUrl !== photoUrl)) {
      return (
        <div className="en-art">
          <DrawingComposite
            alias={entryAlias(entry)}
            className="dw-artwork"
            drawingUrl={drawingUrl}
            photoUrl={photoUrl}
            onImageError={setFailedUrl}
          />
          {isFree(entry) ? <span className="pill ne en-art-free">{t('list.free')}</span> : null}
        </div>
      )
    }
    return (
      <div className="en-art en-art-state">
        <EntryTypeIcon kind={entry.entry_type} width={26} height={26} />
        <span>{t('list.noThumbnail')}</span>
      </div>
    )
  }

  // Cards use the thumbnail; the full-size file is only loaded in the detail panel.
  const media = (entry.media ?? []).find(
    (item) => item.status === 'processed' && (item.thumbnail_url || item.url),
  )
  const imageUrl = media?.thumbnail_url ?? media?.url
  const imageFailed = Boolean(imageUrl && failedUrl === imageUrl)

  if (imageUrl && !imageFailed) {
    return (
      <div className="en-art">
        <img
          className="en-art-img"
          src={imageUrl}
          alt={
            entry.entry_type === 'video'
              ? t('detail.videoAlt', { alias: entryAlias(entry) })
              : t('detail.photoAlt', { alias: entryAlias(entry) })
          }
          loading="lazy"
          onError={() => setFailedUrl(imageUrl)}
        />
        {entry.entry_type === 'video' ? (
          <span className="en-art-play">
            <PlayIcon width={18} height={18} />
          </span>
        ) : null}
        {isFree(entry) ? <span className="pill ne en-art-free">{t('list.free')}</span> : null}
      </div>
    )
  }

  return (
    <div className="en-art en-art-state">
      <EntryTypeIcon kind={entry.entry_type} width={26} height={26} />
      <span>{t('list.noThumbnail')}</span>
    </div>
  )
}
