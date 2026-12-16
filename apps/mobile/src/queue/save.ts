// Validates captured responses, collects optional context (GPS/weather/route), moves media, and queues entries.
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as Location from 'expo-location';

import { cancelLocalNotification } from '@/notifications/localPlan';

import { fetchCurrentWeather } from '../weather/openMeteo';
import { insertOutboxEntry } from './outbox';
import { routeKeyFor, takeRoute } from './routeTracker';
import { flushOutbox, scheduleOutboxRetry } from './sender';
import { canonicalContent } from './stable';
import type {
  CaptureType,
  EntryPayload,
  MediaAttachment,
  PromptActivity,
  ScaleShown,
  WeatherPayload,
} from './types';

const MEDIA_DIRECTORY = 'fieldnote-entries';
const LOCATION_TIMEOUT_MS = 2_000;
const OFFLINE_LOCATION_TIMEOUT_MS = 1_200;
const LAST_KNOWN_LOCATION_TIMEOUT_MS = 500;
const NETWORK_CHECK_TIMEOUT_MS = 500;
const WEATHER_TIMEOUT_MS = 2_000;

type Coordinates = {
  latitude: number;
  longitude: number;
};

/**
 * A fix that never arrives must not hold the entry: the participant saves without location
 * instead, as the activity allows. The permission is asked here, when the entry is saved, which
 * is the moment the warning describes.
 */
// Races `promise` against a timer, returning null on timeout or rejection so GPS never blocks saving.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

async function hasNetworkConnection(): Promise<boolean> {
  const network = await withTimeout(NetInfo.fetch(), NETWORK_CHECK_TIMEOUT_MS);
  if (!network) {
    return true;
  }
  return Boolean(network.isConnected) && network.isInternetReachable !== false;
}

// Requests a GPS fix if the activity collects location, time-boxing tightly offline so saving never blocks.
async function captureLocation(
  activity: PromptActivity,
  online: boolean,
): Promise<Coordinates | null> {
  if (!activity.captureLocation) {
    return null;
  }

  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) {
      return null;
    }

    let position = null;
    if (!online) {
      // Offline A-GPS lookups hang on Android; prefer cached last-known position and cap any hardware attempt.
      position =
        (await withTimeout(
          Location.getLastKnownPositionAsync(),
          LAST_KNOWN_LOCATION_TIMEOUT_MS,
        )) ??
        (await withTimeout(
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }),
          OFFLINE_LOCATION_TIMEOUT_MS,
        ));
    } else {
      const current = await withTimeout(
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        LOCATION_TIMEOUT_MS,
      );
      position =
        current ??
        (await withTimeout(
          Location.getLastKnownPositionAsync(),
          LAST_KNOWN_LOCATION_TIMEOUT_MS,
        ));
    }
    if (!position) {
      return null;
    }

    const { latitude, longitude } = position.coords;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return null;
    }
    return { latitude, longitude };
  } catch {
    return null;
  }
}

export type MediaSource = {
  uri: string;
  mimeType: string;
  copyOnly?: boolean;
};

export type SaveEntryInput = {
  activity: PromptActivity;
  type: CaptureType;
  body?: string;
  value?: number;
  scaleShown?: ScaleShown;
  choice?: string;
  mediaUris?: MediaSource[];
  fromGallery?: boolean;
  capturedAt?: string | null;
};

/** Infers MIME type from a file URI extension, falling back to a safe default for `type`. */
export function mimeTypeForUri(uri: string, type: CaptureType): string {
  const lower = uri.split('?')[0].toLowerCase();
  if (lower.endsWith('.mov')) {
    return 'video/quicktime';
  }
  if (lower.endsWith('.3gp')) {
    return type === 'audio' ? 'audio/3gpp' : 'video/3gpp';
  }
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) {
    return type === 'audio' ? 'audio/mp4' : 'video/mp4';
  }
  if (lower.endsWith('.aac')) {
    return 'audio/aac';
  }
  if (lower.endsWith('.wav')) {
    return 'audio/wav';
  }
  if (lower.endsWith('.webm')) {
    return type === 'audio' ? 'audio/webm' : 'video/webm';
  }
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  if (lower.endsWith('.heic')) {
    return 'image/heic';
  }

  switch (type) {
    case 'photo':
      return 'image/jpeg';
    case 'video':
      return 'video/mp4';
    case 'audio':
      return 'audio/mp4';
    default:
      return 'application/octet-stream';
  }
}

// Picks a canonical file extension when the source URI has none.
function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'image/heic':
      return '.heic';
    case 'image/heif':
      return '.heif';
    case 'video/quicktime':
      return '.mov';
    case 'video/3gpp':
      return '.3gp';
    case 'video/webm':
      return '.webm';
    case 'audio/3gpp':
      return '.3gp';
    case 'audio/aac':
      return '.aac';
    case 'audio/wav':
      return '.wav';
    case 'audio/webm':
      return '.webm';
    case 'audio/mp4':
      return '.m4a';
    default:
      return '.mp4';
  }
}

/**
 * Moves (camera/mic temp files) or copies (gallery picks) a media file into durable app
 * storage, verifies non-empty size, and computes its SHA-256 digest. Rolls back on failure.
 */
async function prepareMedia(
  entryId: string,
  source: MediaSource,
): Promise<MediaAttachment> {
  const folder = new Directory(Paths.document, MEDIA_DIRECTORY);
  if (!folder.exists) {
    folder.create({ intermediates: true, idempotent: true });
  }

  const original = new File(source.uri);
  if (!original.exists) {
    throw new Error('media_missing');
  }

  const extension =
    original.extension.length > 0
      ? original.extension
      : extensionForMime(source.mimeType);
  const target = new File(
    folder,
    `${entryId}-${Crypto.randomUUID()}${extension}`,
  );

  if (source.copyOnly) {
    try {
      await original.copy(target);
    } catch (error) {
      if (target.exists) {
        target.delete();
      }
      throw error;
    }
    if (!target.exists) {
      throw new Error('media_copy_failed');
    }
  } else {
    try {
      await original.move(target);
    } catch (error) {
      // Expo move can fail across filesystems on Android, so fall back to copy + delete.
      if (!target.exists || original.exists) {
        if (!original.exists) {
          throw error;
        }
        await original.copy(target);
        if (!target.exists) {
          throw new Error('media_copy_failed');
        }
        original.delete();
      }
    }
  }
  if (!target.exists) {
    throw new Error('media_move_failed');
  }

  try {
    const sizeBytes = target.info().size ?? target.size;
    if (sizeBytes <= 0) {
      throw new Error('media_empty');
    }
    const sha256 = await target.digest('SHA-256');
    return {
      localPath: target.uri,
      mimeType: source.mimeType,
      sizeBytes,
      sha256,
    };
  } catch (error) {
    if (!original.exists && target.exists) {
      try {
        await target.move(original);
      } catch {
        // Keep the only available copy if it cannot be restored to the cache.
      }
    } else if (target.exists) {
      target.delete();
    }
    throw error;
  }
}

/** Best-effort deletion of a temporary media file when discarding or retaking a capture. */
export function discardMedia(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Missing or already-removed cache media must not block a retake or discard.
  }
}

// Prepares all attachments for an entry, restoring earlier files to their source URIs if one fails.
async function prepareAllMedia(
  entryId: string,
  sources: MediaSource[],
): Promise<MediaAttachment[]> {
  const prepared: MediaAttachment[] = [];
  try {
    for (const source of sources) {
      prepared.push(await prepareMedia(entryId, source));
    }
    return prepared;
  } catch (error) {
    for (let index = 0; index < prepared.length; index += 1) {
      const media = prepared[index];
      const source = sources[index];
      if (!media || !source) {
        continue;
      }
      try {
        const file = new File(media.localPath);
        const original = new File(source.uri);
        if (file.exists && !original.exists) {
          await file.move(original);
        } else if (file.exists) {
          file.delete();
        }
      } catch {
        // Keep the only available copy if it cannot be restored to the cache.
      }
    }
    throw error;
  }
}

/**
 * Validates, enriches, and persists a new entry into the SQLite outbox, then triggers an
 * immediate background flush and arms the retry timer. Returns the generated entry UUID.
 */
export async function saveEntry(input: SaveEntryInput): Promise<string> {
  const { activity, type } = input;
  if (!activity.captureTypes.includes(type)) {
    throw new Error('entry_type_not_allowed');
  }

  const body = input.body?.trim() ? input.body.trim() : null;
  if (type === 'text' && !body) {
    throw new Error('body_required');
  }
  if (type === 'scale' && input.value === undefined) {
    throw new Error('value_required');
  }
  if (type === 'choice' && !input.choice?.trim()) {
    throw new Error('choice_required');
  }

  const sources = input.mediaUris ?? [];
  if (
    (type === 'photo' || type === 'video' || type === 'audio' || type === 'drawing') &&
    sources.length === 0
  ) {
    throw new Error('media_required');
  }

  const id = Crypto.randomUUID();
  const recordedAt = new Date().toISOString();
  const online = await hasNetworkConnection();
  const location = await captureLocation(activity, online);
  // Weather is purely opportunistic: skip offline and time-box online so saving never blocks on the network.
  let weather: WeatherPayload | null = null;
  if (location && online) {
    weather = await withTimeout(
      fetchCurrentWeather(location.latitude, location.longitude),
      WEATHER_TIMEOUT_MS,
    );
  }
  const media =
    sources.length > 0 ? await prepareAllMedia(id, sources) : [];
  const route = activity.trackRoute
    ? takeRoute(routeKeyFor(activity.id, activity.promptId))
    : null;

  try {
    const payload: EntryPayload = {
      activityId: activity.id,
      promptId: activity.promptId,
      entryType: type,
      recordedAt,
      body,
      value: type === 'scale' ? (input.value ?? null) : null,
      scaleShown: type === 'scale' ? (input.scaleShown ?? null) : null,
      choice: type === 'choice' ? (input.choice?.trim() ?? null) : null,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
      route,
      weather,
      fromGallery: input.fromGallery ?? false,
      capturedAt: input.fromGallery ? (input.capturedAt ?? null) : null,
    };
    const contentSha256 = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      canonicalContent(
        payload,
        media.map((item) => item.sha256),
      ),
    );

    await insertOutboxEntry({
      id,
      studyId: activity.studyId,
      activityId: activity.id,
      activityTitle: activity.title,
      promptId: activity.promptId,
      entryType: type,
      recordedAt,
      payload,
      media,
      contentSha256,
      createdAt: recordedAt,
    });
  } catch (error) {
    for (let index = 0; index < media.length; index += 1) {
      const item = media[index];
      const source = sources[index];
      if (!item || !source) {
        continue;
      }
      try {
        const file = new File(item.localPath);
        const original = new File(source.uri);
        if (file.exists && !original.exists) {
          await file.move(original);
        } else if (file.exists) {
          file.delete();
        }
      } catch {
        // Preserve the entry media if restoring it to the cache fails.
      }
    }
    throw error;
  }

  // Clear the scheduled local notification right away so an answered prompt stops nagging.
  if (activity.promptId) {
    void cancelLocalNotification(activity.promptId, { removeRow: true });
  }

  void flushOutbox().catch(() => undefined);
  scheduleOutboxRetry();
  return id;
}
