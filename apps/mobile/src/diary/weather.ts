// Pure European Portuguese weather formatting helpers for Open-Meteo diary weather payloads.

/** Current weather only describes the moment: notes further than this from now get no weather. */
export const NOTE_WEATHER_WINDOW_MS = 60 * 60 * 1000;

/** Whether a note's timestamp is within one hour of now, so current weather is meaningful. */
export function isWithinWeatherWindow(
  iso: string,
  nowMs: number = Date.now(),
): boolean {
  const takenMs = Date.parse(iso);
  return (
    Number.isFinite(takenMs) &&
    Math.abs(nowMs - takenMs) <= NOTE_WEATHER_WINDOW_MS
  );
}

/** Maps WMO weather codes returned by Open-Meteo to short European Portuguese descriptions. */
export function wmoWeatherLabelPt(code: number): string | null {
  if (!Number.isInteger(code)) {
    return null;
  }
  if (code === 0) {
    return 'céu limpo';
  }
  if (code === 1) {
    return 'pouco nublado';
  }
  if (code === 2) {
    return 'parcialmente nublado';
  }
  if (code === 3) {
    return 'nublado';
  }
  if (code === 45 || code === 48) {
    return 'nevoeiro';
  }
  if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57) {
    return 'chuvisco';
  }
  if (code === 61 || code === 63 || code === 65 || code === 66 || code === 67) {
    return 'chuva';
  }
  if (code === 71 || code === 73 || code === 75 || code === 77) {
    return 'neve';
  }
  if (code === 80 || code === 81 || code === 82) {
    return 'aguaceiros';
  }
  if (code === 85 || code === 86) {
    return 'aguaceiros de neve';
  }
  if (code === 95 || code === 96 || code === 99) {
    return 'trovoada';
  }
  return null;
}

/** Formats a stored Open-Meteo weather payload into a compact line like "14 °C, nublado". */
export function formatDiaryWeather(
  weather: Record<string, unknown> | null | undefined,
): string | null {
  if (!weather || typeof weather !== 'object') {
    return null;
  }
  const temp = weather.temperature_c;
  if (typeof temp !== 'number' || !Number.isFinite(temp)) {
    return null;
  }
  const tempLabel = `${Math.round(temp)} °C`;
  const code = weather.weather_code;
  const condition = typeof code === 'number' ? wmoWeatherLabelPt(code) : null;
  return condition ? `${tempLabel}, ${condition}` : tempLabel;
}
