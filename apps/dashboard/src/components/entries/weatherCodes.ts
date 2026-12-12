// Maps WMO weather codes (stored by the API from Open-Meteo) to short European Portuguese labels.

/** Translate a numeric WMO weather code into a human-readable pt-PT condition string. */
export function weatherDescription(code: number): string {
  if (code === 0) return 'céu limpo'
  if (code === 1) return 'pouco nublado'
  if (code === 2) return 'nublado'
  if (code === 3) return 'encoberto'
  if (code === 45 || code === 48) return 'nevoeiro'
  if (code >= 51 && code <= 57) return 'chuvisco'
  if (code >= 61 && code <= 67) return 'chuva'
  if (code >= 71 && code <= 77) return 'neve'
  if (code >= 80 && code <= 82) return 'aguaceiros'
  if (code === 85 || code === 86) return 'aguaceiros de neve'
  if (code >= 95 && code <= 99) return 'trovoada'
  return 'tempo não classificado'
}
