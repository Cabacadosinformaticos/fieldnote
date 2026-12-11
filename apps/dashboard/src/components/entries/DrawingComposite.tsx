import { t } from '../../i18n/drawing'
import '../../styles/drawing.css'

type DrawingCompositeProps = {
  drawingUrl: string
  photoUrl?: string | null
  alias: string
  className?: string
  onImageError?: (url: string) => void
}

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
