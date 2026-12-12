// Self-contained SVG route preview for GPS trails recorded alongside an entry (no external map tiles).

import type { EntryOut } from '../../api/entries'
import { t } from '../../i18n/entries'
import '../../styles/route.css'

type RoutePoint = NonNullable<EntryOut['route']>[number]

type ProjectedPoint = {
  x: number
  y: number
}

const WIDTH = 360
const HEIGHT = 210
const PADDING = 26
// Mean Earth radius in metres for haversine distance and scale-bar estimation.
const EARTH_RADIUS_M = 6_371_000

/** Great-circle distance in metres between two WGS84 points. */
function haversine(left: RoutePoint, right: RoutePoint): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180
  const latitudeDelta = toRadians(right.lat - left.lat)
  const longitudeDelta = toRadians(right.lon - left.lon)
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(left.lat)) *
      Math.cos(toRadians(right.lat)) *
      Math.sin(longitudeDelta / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** Sum segment lengths along the ordered GPS breadcrumbs. */
function distanceOf(points: RoutePoint[]): number {
  return points.slice(1).reduce((total, point, index) => {
    const previous = points[index]
    return previous ? total + haversine(previous, point) : total
  }, 0)
}

/** Format route length as rounded metres under 1 km, or 1-decimal km above. */
function formatDistance(metres: number): string {
  if (metres < 1000) {
    return t('detail.route.metres', { metres: Math.round(metres) })
  }
  return t('detail.route.kilometres', {
    kilometres: new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 }).format(
      metres / 1000,
    ),
  })
}

/** Elapsed time between the first and last recorded route point. */
function formatDuration(points: RoutePoint[]): string {
  const first = points[0]
  const last = points[points.length - 1]
  const elapsed = first && last ? Math.max(0, Date.parse(last.t) - Date.parse(first.t)) : 0
  const totalMinutes = Math.floor(elapsed / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return hours > 0
    ? t('detail.route.durationHours', { hours, minutes })
    : t('detail.route.durationMinutes', { minutes })
}

/** Format a point timestamp in short pt-PT date/time form. */
function formatTime(value: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value))
}

/** Snap a raw distance down to a clean 1/2/5 * 10^n step for the map scale bar. */
function niceDistance(maximum: number): number {
  if (!Number.isFinite(maximum) || maximum <= 0) {
    return 1
  }
  const power = 10 ** Math.floor(Math.log10(maximum))
  for (const factor of [5, 2, 1]) {
    const candidate = factor * power
    if (candidate <= maximum) {
      return candidate
    }
  }
  return power
}

/**
 * Project lat/lon breadcrumbs onto the 360x210 SVG canvas and compute metres-per-pixel for the scale bar.
 */
function project(points: RoutePoint[]): {
  projected: ProjectedPoint[]
  metresPerPixel: number
} {
  // Flat-earth equirectangular projection is plenty accurate for a city walk, Mercator would be overkill here.
  const meanLatitude = points.reduce((sum, point) => sum + point.lat, 0) / points.length
  const longitudeFactor = Math.cos((meanLatitude * Math.PI) / 180)
  const raw = points.map((point) => ({
    x: point.lon * longitudeFactor,
    y: -point.lat,
  }))
  const minX = Math.min(...raw.map((point) => point.x))
  const maxX = Math.max(...raw.map((point) => point.x))
  const minY = Math.min(...raw.map((point) => point.y))
  const maxY = Math.max(...raw.map((point) => point.y))
  // Clamp minimum span to 0.01 deg so stationary routes don't blow up to infinite scale.
  const spanX = Math.max(maxX - minX, 0.01)
  const spanY = Math.max(maxY - minY, 0.01)
  const scale = Math.min(
    (WIDTH - PADDING * 2) / spanX,
    (HEIGHT - PADDING * 2) / spanY,
  )

  return {
    projected: raw.map((point) => ({
      x: WIDTH / 2 + (point.x - (minX + maxX) / 2) * scale,
      y: HEIGHT / 2 + (point.y - (minY + maxY) / 2) * scale,
    })),
    metresPerPixel: (EARTH_RADIUS_M * Math.PI) / (180 * scale),
  }
}

/** Format one breadcrumb row for the accessible point-by-point <details> list. */
function pointLabel(point: RoutePoint): string {
  const accuracy =
    point.acc === null
      ? t('detail.route.accuracyUnknown')
      : t('detail.route.accuracy', { metres: point.acc })
  return t('detail.route.point', {
    time: formatTime(point.t),
    lat: point.lat.toFixed(6),
    lon: point.lon.toFixed(6),
    accuracy,
  })
}

/**
 * Draws the participant's GPS trail as an SVG polyline (circle = start, square = end) with
 * an accessible summary, scale bar, and collapsible coordinate list.
 */
export default function RouteMap({ points }: { points: RoutePoint[] }) {
  if (points.length === 0) {
    return null
  }

  const { projected, metresPerPixel } = project(points)
  const first = projected[0]
  const last = projected[projected.length - 1]
  if (!first || !last) {
    return null
  }

  const distance = distanceOf(points)
  const duration = formatDuration(points)
  const firstPoint = points[0]
  const lastPoint = points[points.length - 1]
  if (!firstPoint || !lastPoint) {
    return null
  }

  const formattedDistance = formatDistance(distance)
  const startTime = formatTime(firstPoint.t)
  const endTime = formatTime(lastPoint.t)
  const summary = t('detail.route.aria', {
    count: points.length,
    distance: formattedDistance,
    duration,
    start: startTime,
    end: endTime,
  })
  // Target roughly a quarter of the SVG width for the scale bar, then snap to a nice round distance.
  const scalePixels = niceDistance((WIDTH / 4) * metresPerPixel) / metresPerPixel
  const scaleLabel = formatDistance(scalePixels * metresPerPixel)

  return (
    <div className="rt-map">
      <p className="rt-summary">{summary}</p>
      <svg
        className="rt-svg"
        role="img"
        // Expose the full route summary to screen readers while hiding the decorative scale bar below.
        aria-label={summary}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <polyline
          className="rt-line"
          points={projected.map((point) => `${point.x},${point.y}`).join(' ')}
        />
        <circle className="rt-start" cx={first.x} cy={first.y} r="5" />
        <rect className="rt-end" x={last.x - 5} y={last.y - 5} width="10" height="10" />
        <g className="rt-scale" aria-hidden="true">
          <line x1={PADDING} y1={HEIGHT - 18} x2={PADDING + scalePixels} y2={HEIGHT - 18} />
          <line
            x1={PADDING}
            y1={HEIGHT - 22}
            x2={PADDING}
            y2={HEIGHT - 14}
          />
          <line
            x1={PADDING + scalePixels}
            y1={HEIGHT - 22}
            x2={PADDING + scalePixels}
            y2={HEIGHT - 14}
          />
          <text x={PADDING} y={HEIGHT - 4}>
            {scaleLabel}
          </text>
        </g>
      </svg>
      <details className="rt-points">
        <summary>{t('detail.route.pointsList', { count: points.length })}</summary>
        <ol>
          {points.map((point, index) => (
            <li key={`${point.t}-${index}`}>{pointLabel(point)}</li>
          ))}
        </ol>
      </details>
    </div>
  )
}
