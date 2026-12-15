// Pairing code formatting, QR payload parsing, and POST /team/pair helper for team diaries.

import * as Device from 'expo-device';

import { api, teamClient } from '@/api/client';
import { readApiErrorCode } from '@/api/errors';
import { clearStudyDiaryData } from '@/diary/repo';
import { discardDiaryMediaFile } from '@/diary/media';
import { tt } from '@/i18n/tt';

import { getTeamSession, removeTeamSession, saveTeamSession } from './session';

const TEAM_QR_PREFIX = 'fieldnote-team:';
const TEAM_CODE_LENGTH = 12;

export type TeamPairResult =
  | { ok: true; studyId: string }
  | { ok: false; message: string; retryable: boolean };

/** Strips non-alphanumeric characters and groups into XXXX-XXXX-XXXX for manual input. */
export function formatTeamPairingCode(value: string): string {
  const characters = value
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, TEAM_CODE_LENGTH);

  return characters.replace(/(.{4})/g, '$1-').replace(/-$/, '');
}

/** Extracts the normalized pairing code from a `fieldnote-team:<code>` QR payload, or null. */
export function parseTeamQrPayload(data: string): string | null {
  const trimmed = data.trim();
  if (!trimmed.toLowerCase().startsWith(TEAM_QR_PREFIX)) {
    return null;
  }
  const raw = trimmed.slice(TEAM_QR_PREFIX.length);
  const cleaned = raw.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

/** Reads a human-readable device model label, falling back to "Telemóvel". */
export function devicePairingLabel(): string {
  try {
    const candidate = (Device.modelName || Device.deviceName || '').trim();
    if (candidate.length > 0) {
      return candidate.slice(0, 80);
    }
  } catch {
    // Some runtimes or restricted profiles can throw when querying device info.
  }
  return tt('team.pair.defaultLabel');
}

/** Exchanges a one-time pairing code for a Team device token and stores the session. */
export async function pairTeamDevice(rawCode: string): Promise<TeamPairResult> {
  const code = rawCode.replace(/[^a-z0-9]/gi, '').toUpperCase();
  const label = devicePairingLabel();

  try {
    const { data, error, response } = await api.POST('/api/v1/team/pair', {
      body: { code, label },
    });

    if (data) {
      await saveTeamSession({
        device_token: data.device_token,
        device_id: data.device_id,
        study: {
          id: data.study.id,
          title: data.study.title,
          status: data.study.status,
        },
        user: {
          id: data.user.id,
          name: data.user.name,
        },
      });
      return { ok: true, studyId: data.study.id };
    }

    const errorCode = readApiErrorCode(error);
    switch (errorCode) {
      case 'pairing_invalid':
        return { ok: false, message: tt('team.pair.invalid'), retryable: false };
      case 'study_closed':
        return { ok: false, message: tt('team.pair.closed'), retryable: false };
      case 'too_many_attempts':
        return { ok: false, message: tt('team.pair.tooMany'), retryable: true };
      default:
        return {
          ok: false,
          message: tt('team.pair.generic'),
          retryable: (response?.status ?? 500) >= 500,
        };
    }
  } catch {
    return {
      ok: false,
      message: tt('team.pair.network'),
      retryable: true,
    };
  }
}

export type TeamUnpairResult = { ok: true } | { ok: false; message: string };

/**
 * Revokes the device token on the API (`POST /team/me/unpair`), then removes the stored
 * session and all local SQLite diary data + copied media files for that study.
 */
export async function unpairTeamStudy(studyId: string): Promise<TeamUnpairResult> {
  const session = await getTeamSession(studyId);
  if (session) {
    try {
      const { response } = await teamClient(session.device_token).POST(
        '/api/v1/team/me/unpair',
      );
      const status = response?.status;
      if (status !== 204 && status !== 401) {
        return { ok: false, message: tt('team.device.unpairError') };
      }
    } catch {
      return { ok: false, message: tt('team.device.unpairError') };
    }
  }

  const mediaUris = await clearStudyDiaryData(studyId);
  for (const uri of mediaUris) {
    discardDiaryMediaFile(uri);
  }
  await removeTeamSession(studyId);
  return { ok: true };
}
