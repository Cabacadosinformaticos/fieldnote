import type { WeatherPayload } from '@/queue/types';

type WeatherReading = {
  temperature_2m: number;
  precipitation: number;
  wind_speed_10m: number;
  weather_code: number;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function parseReading(current: unknown): WeatherReading | null {
  if (!isObject(current)) {
    return null;
  }
  const { temperature_2m, precipitation, wind_speed_10m, weather_code } = current;
  if (
    !inRange(temperature_2m, -90, 70) ||
    !inRange(precipitation, 0, 1000) ||
    !inRange(wind_speed_10m, 0, 500) ||
    !inRange(weather_code, 0, 99) ||
    !Number.isInteger(weather_code)
  ) {
    return null;
  }
  return { temperature_2m, precipitation, wind_speed_10m, weather_code };
}

export function parseOpenMeteo(json: unknown): Omit<WeatherPayload, 'source' | 'fetched_at'> | null {
  if (!isObject(json)) {
    return null;
  }
  const current = parseReading(json.current);
  if (!current) {
    return null;
  }
  return {
    temperature_c: current.temperature_2m,
    precipitation_mm: current.precipitation,
    wind_kmh: current.wind_speed_10m,
    weather_code: current.weather_code,
  };
}
