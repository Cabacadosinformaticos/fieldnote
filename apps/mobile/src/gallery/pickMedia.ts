// System gallery picker wrapper that validates MIME types, file sizes, and capture metadata.
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';

import { tg } from '@/i18n/dg';

import { exifDateToIso } from './exif';

const MIB = 1024 * 1024;
// Upload limits enforced client-side to fail fast before queueing (25 MiB images, 500 MiB video).
const MEDIA_LIMITS: Record<string, number> = {
  'image/jpeg': 25 * MIB,
  'image/png': 25 * MIB,
  'image/webp': 25 * MIB,
  'image/gif': 25 * MIB,
  'image/heic': 25 * MIB,
  'image/heif': 25 * MIB,
  'video/mp4': 500 * MIB,
  'video/quicktime': 500 * MIB,
  'video/webm': 500 * MIB,
  'video/3gpp': 500 * MIB,
};

export type GalleryPickErrorCode = 'unsupported_type' | 'too_large' | 'file_invalid';

const errorMessages: Record<GalleryPickErrorCode, string> = {
  unsupported_type: tg('gallery.error.unsupported'),
  too_large: tg('gallery.error.tooLarge'),
  file_invalid: tg('gallery.error.invalid'),
};

/** Typed error thrown when a picked file violates format, size, or readability checks. */
export class GalleryPickError extends Error {
  readonly code: GalleryPickErrorCode;

  constructor(code: GalleryPickErrorCode) {
    super(errorMessages[code]);
    this.name = 'GalleryPickError';
    this.code = code;
  }
}

export type PickedMedia = {
  uri: string;
  mimeType: string;
  capturedAt: string | null;
  durationMs: number | null;
};

/**
 * Opens the device gallery for a single photo or video and validates it against MEDIA_LIMITS.
 * Returns null if the user cancels; throws GalleryPickError on unsupported or unreadable files.
 */
export async function pickFromGallery(
  kind: 'photo' | 'video',
): Promise<PickedMedia | null> {
  // Expo returns quality: 1 untouched; resizing/compression happens elsewhere if needed.
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: [kind === 'photo' ? 'images' : 'videos'],
    allowsMultipleSelection: false,
    exif: true,
    quality: 1,
  });
  if (result.canceled || !result.assets[0]) {
    return null;
  }

  const asset = result.assets[0];
  // Some providers append parameters (e.g. "image/jpeg; charset=..."), so strip after ';'.
  const mimeType = asset.mimeType?.split(';', 1)[0]?.trim().toLowerCase();
  if (!mimeType) {
    throw new GalleryPickError('unsupported_type');
  }
  const maxBytes = MEDIA_LIMITS[mimeType];
  if (maxBytes === undefined) {
    throw new GalleryPickError('unsupported_type');
  }

  // Android gallery providers sometimes omit fileSize; fall back to reading the file URI directly.
  let sizeBytes = asset.fileSize;
  if (sizeBytes === null || sizeBytes === undefined) {
    try {
      sizeBytes = new File(asset.uri).info().size;
    } catch {
      sizeBytes = undefined;
    }
  }
  if (!Number.isFinite(sizeBytes) || !sizeBytes || sizeBytes <= 0) {
    throw new GalleryPickError('file_invalid');
  }
  if (sizeBytes > maxBytes) {
    throw new GalleryPickError('too_large');
  }

  return {
    uri: asset.uri,
    mimeType,
    capturedAt: kind === 'photo' ? exifDateToIso(asset.exif) : null,
    durationMs:
      kind === 'video' &&
      typeof asset.duration === 'number' &&
      Number.isFinite(asset.duration)
        ? asset.duration
        : null,
  };
}
