// Pure MIME-type and byte-size limits matching services/api/app/services/entries_upload.py.
// Kept free of Expo/RN imports so unit tests can import it directly.

const MIB = 1024 * 1024;

export const MAX_MEDIA_PER_DIARY_NOTE = 20;

export const DIARY_MEDIA_LIMITS: Record<string, number> = {
  'image/gif': 25 * MIB,
  'image/heic': 25 * MIB,
  'image/heif': 25 * MIB,
  'image/jpeg': 25 * MIB,
  'image/png': 25 * MIB,
  'image/webp': 25 * MIB,
  'audio/3gpp': 100 * MIB,
  'audio/aac': 100 * MIB,
  'audio/amr': 100 * MIB,
  'audio/mp4': 100 * MIB,
  'audio/mpeg': 100 * MIB,
  'audio/ogg': 100 * MIB,
  'audio/wav': 100 * MIB,
  'audio/webm': 100 * MIB,
  'audio/x-wav': 100 * MIB,
  'video/3gpp': 500 * MIB,
  'video/mp4': 500 * MIB,
  'video/quicktime': 500 * MIB,
  'video/webm': 500 * MIB,
};

export type MediaValidationErrorCode = 'unsupported_type' | 'too_large' | 'file_invalid';

export type MediaValidationResult =
  | { ok: true; mimeType: string; maxBytes: number }
  | { ok: false; code: MediaValidationErrorCode };

/** Normalizes MIME types by stripping optional parameters like `; charset=...`. */
export function normalizeMimeType(rawMimeType: string): string {
  return rawMimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

/** Validates an attachment's MIME type and size against the API's MEDIA_LIMITS. */
export function validateDiaryMedia(
  rawMimeType: string,
  sizeBytes: number | null | undefined,
): MediaValidationResult {
  const mimeType = normalizeMimeType(rawMimeType);
  const maxBytes = DIARY_MEDIA_LIMITS[mimeType];
  if (maxBytes === undefined) {
    return { ok: false, code: 'unsupported_type' };
  }
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, code: 'file_invalid' };
  }
  if (sizeBytes > maxBytes) {
    return { ok: false, code: 'too_large' };
  }
  return { ok: true, mimeType, maxBytes };
}
