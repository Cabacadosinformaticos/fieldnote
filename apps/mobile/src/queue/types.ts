// Shared TypeScript models for activities, entry payloads, outbox records, and queue summary counts.
export type CaptureType = 'text' | 'photo' | 'video' | 'audio' | 'scale' | 'choice' | 'drawing';
export type ScaleType = 'numbers' | 'faces' | 'text' | 'slider';
export type WarningId = 'privacy' | 'locationOn' | 'locationOff' | 'routeOn';

/** Single GPS breadcrumb captured while a route-tracking activity screen stays open. */
export type RoutePoint = {
  lat: number;
  lon: number;
  t: string;
  acc: number | null;
};

/** Weather snapshot fetched from Open-Meteo using rounded coordinates when saving online. */
export type WeatherPayload = {
  temperature_c: number;
  precipitation_mm: number;
  wind_kmh: number;
  weather_code: number;
  source: 'open-meteo';
  fetched_at: string;
};

export type ScaleConfig = {
  type: ScaleType;
  points: number | null;
  startLabel: string | null;
  middleLabel: string | null;
  endLabel: string | null;
};

/** Snapshot of the scale labels and bounds actually shown to the participant at capture time. */
export type ScaleShown = {
  scale_type: ScaleType;
  points?: number;
  start_label?: string;
  middle_label?: string;
  end_label?: string;
  labels?: string[];
};

export type PromptSourceKind = 'server' | 'local_plan';

/** Activity model used by Today and recording screens, whether prompted or free-entry. */
export type PromptActivity = {
  id: string;
  promptId: string | null;
  studyId: string;
  studyTitle: string;
  title: string;
  instructions: string;
  captureTypes: CaptureType[];
  warnings: WarningId[];
  expectedMinutes: number;
  captureLocation: boolean;
  trackRoute: boolean;
  scale: ScaleConfig | null;
  choices: string[] | null;
  scheduledAt: string | null;
  sentAt: string | null;
  closesAt: string;
  source?: PromptSourceKind;
};

/** An activity the study lets participants use without a request (FR-13). */
export type FreeEntryActivity = {
  id: string;
  studyId: string;
  studyTitle: string;
  title: string;
  instructions: string;
  captureTypes: CaptureType[];
  warnings: WarningId[];
  captureLocation: boolean;
  trackRoute: boolean;
  scale: ScaleConfig | null;
  choices: string[] | null;
  maxFreeEntriesPerDay: number | null;
  freeEntriesUsedToday: number;
};

/** Immutable entry content serialized into SQLite and hashed as contentSha256. */
export type EntryPayload = {
  activityId: string;
  promptId: string | null;
  entryType: CaptureType;
  recordedAt: string;
  body: string | null;
  value: number | null;
  scaleShown: ScaleShown | null;
  choice: string | null;
  latitude: number | null;
  longitude: number | null;
  route: RoutePoint[] | null;
  weather: WeatherPayload | null;
  fromGallery: boolean;
  capturedAt: string | null;
};

/** Local media file metadata; `mediaObjectId` is populated once the presigned upload succeeds. */
export type MediaAttachment = {
  localPath: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  mediaObjectId?: string;
};

export type OutboxState = 'queued' | 'sending' | 'sent' | 'failed';

/** Full SQLite outbox row representing a captured entry through queued/sending/sent/failed states. */
export type OutboxEntry = {
  id: string;
  studyId: string;
  activityId: string;
  activityTitle: string;
  promptId: string | null;
  entryType: CaptureType;
  recordedAt: string;
  payload: EntryPayload;
  media: MediaAttachment[];
  contentSha256: string;
  state: OutboxState;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  sentAt: string | null;
  serverReceivedAt: string | null;
};

export type NewOutboxEntry = {
  id: string;
  studyId: string;
  activityId: string;
  activityTitle: string;
  promptId: string | null;
  entryType: CaptureType;
  recordedAt: string;
  payload: EntryPayload;
  media: MediaAttachment[];
  contentSha256: string;
  createdAt: string;
};

export type OutboxSummary = {
  waiting: number;
  failed: number;
};

/** Counts waiting (queued or sending) and permanently failed entries in the outbox. */
export function summaryOf(entries: OutboxEntry[]): OutboxSummary {
  let waiting = 0;
  let failed = 0;

  for (const entry of entries) {
    if (entry.state === 'queued' || entry.state === 'sending') {
      waiting += 1;
    } else if (entry.state === 'failed') {
      failed += 1;
    }
  }

  return { waiting, failed };
}
