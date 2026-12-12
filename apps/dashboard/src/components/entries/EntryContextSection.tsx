// Contextual metadata block inside EntryDetailPanel (weather snapshot + gallery upload note).

import type { EntryOut } from '../../api/entries'
import { t } from '../../i18n/entries'
import { weatherDescription } from './weatherCodes'

const numberFormat = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 })

/** Format the photo EXIF/capture timestamp in short pt-PT locale format. */
function formatCapturedAt(value: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value))
}

/**
 * Shows optional environmental context (Open-Meteo weather and whether media was picked from the gallery
 * long after capture) below the entry metadata.
 */
export default function EntryContextSection({ entry }: { entry: EntryOut }) {
  const weather = entry.weather
  const fromGallery = entry.from_gallery
  if (!weather && !fromGallery) {
    return null
  }

  const precipitation =
    weather?.precipitation_mm === 0
      ? t('detail.weather.noPrecipitation')
      : weather
        ? t('detail.weather.precipitation', {
            value: numberFormat.format(weather.precipitation_mm),
          })
        : null
  const weatherLine = weather
    ? t('detail.weather.line', {
        temperature: numberFormat.format(weather.temperature_c),
        precipitation: precipitation ?? '',
        wind: numberFormat.format(weather.wind_kmh),
        condition: weatherDescription(weather.weather_code),
      })
    : null
  const capturedAt = entry.captured_at ?? null
  // Flag gallery photos captured more than 15 minutes before the participant submitted the entry.
  const delayedCapture =
    capturedAt !== null &&
    Date.parse(entry.recorded_at) - Date.parse(capturedAt) > 15 * 60 * 1000

  return (
    <section className="en-detail-section en-context-section">
      {weatherLine ? (
        <div className="en-context-weather">
          <p className="en-context-line">{weatherLine}</p>
          <small className="en-context-source">{t('detail.weather.source')}</small>
        </div>
      ) : null}
      {fromGallery ? (
        <div className="en-context-gallery">
          <p className="en-context-line">{t('detail.gallery.chosen')}</p>
          {capturedAt ? (
            <p className="en-context-subline">
              {t('detail.gallery.captured', { date: formatCapturedAt(capturedAt) })}
            </p>
          ) : null}
          {delayedCapture ? (
            <p className="en-context-note">{t('detail.gallery.late')}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
