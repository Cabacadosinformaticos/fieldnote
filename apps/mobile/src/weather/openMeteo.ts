import type { WeatherPayload } from '@/queue/types';

import { parseOpenMeteo } from './parse';

const REQUEST_TIMEOUT_MS = 3_000;

export async function fetchCurrentWeather(
  latitude: number,
  longitude: number,
): Promise<WeatherPayload | null> {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const query = new URLSearchParams({
      latitude: latitude.toFixed(2),
      longitude: longitude.toFixed(2),
      current: 'temperature_2m,precipitation,wind_speed_10m,weather_code',
      wind_speed_unit: 'kmh',
      timezone: 'UTC',
    });
    const response = await fetch(
      `https://api.open-meteo.com/v1/forecast?${query.toString()}`,
      { signal: controller.signal },
    );
    if (!response.ok) {
      return null;
    }
    const reading = parseOpenMeteo(await response.json());
    if (!reading) {
      return null;
    }
    return {
      ...reading,
      source: 'open-meteo',
      fetched_at: new Date().toISOString(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
