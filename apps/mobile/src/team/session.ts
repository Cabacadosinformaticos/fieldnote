// SecureStore persistence for paired team diary sessions (one entry per study).

import * as SecureStore from 'expo-secure-store';

import type { components } from '@/api/schema';

export type TeamStudyStatus = components['schemas']['StudyStatus'];
export type TeamMember = components['schemas']['DiaryMemberOut'];

export type TeamSession = {
  device_token: string;
  device_id: string;
  study: components['schemas']['TeamStudySummaryOut'];
  user: components['schemas']['TeamUserSummaryOut'];
  members?: TeamMember[];
};

const TEAM_INDEX_KEY = 'fieldnote.team.index';
const TEAM_SESSION_PREFIX = 'fieldnote.team.session.';

const listeners = new Set<() => void>();

function sessionKey(studyId: string): string {
  return `${TEAM_SESSION_PREFIX}${studyId}`;
}

/** Subscribes to team session additions, updates, and removals. */
export function subscribeTeamSessions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyTeamSessions(): void {
  for (const listener of listeners) {
    listener();
  }
}

async function readIndex(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(TEAM_INDEX_KEY).catch(() => null);
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

async function writeIndex(studyIds: readonly string[]): Promise<void> {
  const unique = Array.from(new Set(studyIds));
  if (unique.length === 0) {
    await SecureStore.deleteItemAsync(TEAM_INDEX_KEY).catch(() => undefined);
    return;
  }
  await SecureStore.setItemAsync(TEAM_INDEX_KEY, JSON.stringify(unique));
}

function parseSession(raw: string | null): TeamSession | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const candidate = parsed as Partial<TeamSession>;
    if (
      typeof candidate.device_token !== 'string' ||
      typeof candidate.device_id !== 'string' ||
      typeof candidate.study?.id !== 'string' ||
      typeof candidate.study?.title !== 'string' ||
      typeof candidate.user?.id !== 'string' ||
      typeof candidate.user?.name !== 'string'
    ) {
      return null;
    }
    const members = Array.isArray(candidate.members)
      ? candidate.members.filter(
          (m): m is TeamMember =>
            typeof m === 'object' &&
            m !== null &&
            typeof m.user_id === 'string' &&
            typeof m.name === 'string',
        )
      : undefined;

    return {
      device_token: candidate.device_token,
      device_id: candidate.device_id,
      study: {
        id: candidate.study.id,
        title: candidate.study.title,
        status: candidate.study.status ?? 'running',
      },
      user: {
        id: candidate.user.id,
        name: candidate.user.name,
      },
      ...(members ? { members } : {}),
    };
  } catch {
    return null;
  }
}

/** Stores or updates a paired team study session in SecureStore. */
export async function saveTeamSession(session: TeamSession): Promise<void> {
  await SecureStore.setItemAsync(sessionKey(session.study.id), JSON.stringify(session));
  const index = await readIndex();
  if (!index.includes(session.study.id)) {
    await writeIndex([...index, session.study.id]);
  }
  notifyTeamSessions();
}

/** Reads one paired team study session from SecureStore, or null if absent. */
export async function getTeamSession(studyId: string): Promise<TeamSession | null> {
  const raw = await SecureStore.getItemAsync(sessionKey(studyId)).catch(() => null);
  return parseSession(raw);
}

/** Lists all paired team study sessions stored on this phone. */
export async function listTeamSessions(): Promise<TeamSession[]> {
  const index = await readIndex();
  if (index.length === 0) {
    return [];
  }
  const sessions = await Promise.all(index.map((studyId) => getTeamSession(studyId)));
  const valid = sessions.filter((item): item is TeamSession => item !== null);
  if (valid.length !== index.length) {
    await writeIndex(valid.map((item) => item.study.id)).catch(() => undefined);
  }
  return valid;
}

/** Removes one paired team study session from SecureStore. */
export async function removeTeamSession(studyId: string): Promise<void> {
  await SecureStore.deleteItemAsync(sessionKey(studyId)).catch(() => undefined);
  const index = await readIndex();
  const next = index.filter((id) => id !== studyId);
  if (next.length !== index.length) {
    await writeIndex(next).catch(() => undefined);
  }
  notifyTeamSessions();
}

/** Finds and removes any paired session matching the given bearer token (used on 401 invalid_team_token). */
export async function removeTeamSessionByToken(token: string): Promise<string | null> {
  const sessions = await listTeamSessions();
  const matched = sessions.find((item) => item.device_token === token);
  if (!matched) {
    return null;
  }
  await removeTeamSession(matched.study.id);
  return matched.study.id;
}
