// Renders a participant drawing (transparent PNG strokes) optionally layered on top of a background photo.

import { t } from '../../i18n/drawing'
import '../../styles/drawing.css'

type DrawingCompositeProps = {
  drawingUrl: string
  photoUrl?: string | null
  alias: string
  className?: string
  onImageError?: (url: string) => void
}

/**
 * Composite view for drawing entries: mounts the background photo first (if any) and overlays
 * the PNG stroke layer on top via CSS positioning, forwarding load failures to refresh signed URLs.
 */
export default function DrawingComposite({
  drawingUrl,
  photoUrl,
  alias,
  className,
  onImageError,
}: DrawingCompositeProps) {
  return (
    <div className={`dw-composite${className ? ` ${className}` : ''}`}>
      {photoUrl ? (
        <img
          className="dw-photo"
          src={photoUrl}
          // Screen-reader description differentiates photo-backed vs blank-canvas drawings.
          alt={t('photoAlt', { alias })}
          onError={() => onImageError?.(photoUrl)}
        />
      ) : null}
      <img
        className="dw-drawing"
        src={drawingUrl}
        alt={t(photoUrl ? 'overPhotoAlt' : 'alt', { alias })}
        onError={() => onImageError?.(drawingUrl)}
      />
    </div>
  )
}
