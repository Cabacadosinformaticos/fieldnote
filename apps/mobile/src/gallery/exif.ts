// Parses EXIF DateTimeOriginal and OffsetTimeOriginal metadata into UTC ISO timestamps.
// EXIF timestamps use colons for the date too, e.g. "2026:12:09 14:30:00".
const DATE_PATTERN = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const OFFSET_PATTERN = /^([+-])(\d{2}):(\d{2})$/;

// Checks component bounds and verifies Date doesn't roll over (rejecting e.g. Feb 30).
function validDateParts(parts: number[]): boolean {
  const [year, month, day, hour, minute, second] = parts;
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }

  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hour, minute, second, 0);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Extracts `DateTimeOriginal` from an EXIF dictionary and returns an ISO-8601 UTC string.
 * Uses `OffsetTimeOriginal` when present; otherwise falls back to the device's local timezone.
 */
export function exifDateToIso(exif: Record<string, unknown> | null | undefined): string | null {
  const value = exif?.DateTimeOriginal;
  if (typeof value !== 'string') {
    return null;
  }

  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const parts = match.slice(1).map(Number);
  if (!validDateParts(parts)) {
    return null;
  }

  const [year, month, day, hour, minute, second] = parts as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const offsetValue = exif?.OffsetTimeOriginal;
  if (offsetValue === undefined) {
    const localDate = new Date(0);
    localDate.setFullYear(year, month - 1, day);
    localDate.setHours(hour, minute, second, 0);
    // cuidado com a mudança da hora no fuso local (DST gap shifts hour/day)
    if (
      localDate.getFullYear() !== year ||
      localDate.getMonth() !== month - 1 ||
      localDate.getDate() !== day ||
      localDate.getHours() !== hour ||
      localDate.getMinutes() !== minute ||
      localDate.getSeconds() !== second
    ) {
      return null;
    }
    return localDate.toISOString();
  }

  if (typeof offsetValue !== 'string') {
    return null;
  }
  const offset = OFFSET_PATTERN.exec(offsetValue);
  if (!offset) {
    return null;
  }
  const offsetHours = Number(offset[2]);
  const offsetMinutes = Number(offset[3]);
  if (offsetHours > 23 || offsetMinutes > 59) {
    return null;
  }
  const sign = offset[1] === '+' ? 1 : -1;

  const utcDate = new Date(0);
  utcDate.setUTCFullYear(year, month - 1, day);
  utcDate.setUTCHours(hour, minute, second, 0);
  // Subtract the offset because local = UTC + offset (e.g. +01:00 means UTC is 1h earlier).
  const offsetMs = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  return new Date(utcDate.getTime() - offsetMs).toISOString();
}
