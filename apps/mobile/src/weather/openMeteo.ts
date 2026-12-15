// Best-effort Open-Meteo client used to attach current weather context to an observation.
// Validates coordinates, enforces a short timeout and returns null on any failure so recording never blocks.

import type { WeatherPayload } from '@/queue/types';

import { parseOpenMeteo } from './parse';

// 5 s cap so cold emulator/mobile TLS never prematurely drops weather while still failing fast offline.
const REQUEST_TIMEOUT_MS = 5_000;

// Queries Open-Meteo for current conditions at (lat, lon); returns null on bad coords, timeout or parse failure.
export async function fetchCurrentWeather(
  latitude: number,
  longitude: number,
): Promise<WeatherPayload | null> {
  // Reject NaN, Infinity and out-of-bounds coordinates before opening a request.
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

  // Manual AbortController timeout because React Native's fetch has no built-in timeout option.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const query = new URLSearchParams({
      // arredondar a 2 casas (~1 km) para não enviar a posição precisa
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
    // Weather is optional enrichment; swallow aborts/network drops and let the entry save.
    return null;
  } finally {
    // Clear the timer on fast responses so it doesn't linger in the event loop.
    clearTimeout(timer);
  }
}
