const DATE_PATTERN = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const OFFSET_PATTERN = /^([+-])(\d{2}):(\d{2})$/;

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
  const offsetMs = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  return new Date(utcDate.getTime() - offsetMs).toISOString();
}
