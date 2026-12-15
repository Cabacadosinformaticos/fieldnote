// OpenAPI fetch clients for the mobile app, wired to the configured gateway failover.

import Constants from 'expo-constants';
import createClient from 'openapi-fetch';

import { showTopBanner } from '@/components/TopBanner';
import { tt } from '@/i18n/tt';
import { getDeviceToken } from '@/state/participations';
import { removeTeamSessionByToken } from '@/team/session';

import { createFailoverFetch, gatewayOrigin } from './failover';
import type { paths } from './schema';
import type { TeamPaths } from './teamTypes';

type CombinedPaths = Omit<paths, keyof TeamPaths> & TeamPaths;

// Android emulator's alias for localhost; real devices need app.json extra overridden.
const DEFAULT_API_BASE_URL = 'http://10.0.2.2:8080/api/v1';

// Strip trailing slash so gatewayOrigin and openapi-fetch join paths cleanly.
function normaliseBaseUrl(value: string): string {
  return value.trim().replace(/\/$/, '');
}

// Reads the gateway list from Expo's app.json extra config, falling back to the single-URL key or emulator host.
function configuredApiBaseUrls(): string[] {
  const extra = Constants.expoConfig?.extra;
  const configured: unknown = extra?.apiBaseUrls;

  if (Array.isArray(configured)) {
    const urls = configured
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .map(normaliseBaseUrl)
      .filter((value) => value.length > 0);

    if (urls.length > 0) return urls;
  }

  // The single-address setting is still accepted so older builds keep working.
  const legacy: unknown = extra?.apiBaseUrl;
  if (typeof legacy === 'string' && legacy.length > 0) {
    return [normaliseBaseUrl(legacy)];
  }

  return [DEFAULT_API_BASE_URL];
}

/** The ordered gateways from app.json, each ending in the API base path. */
export const apiBaseUrls = configuredApiBaseUrls();

/** The first configured gateway, kept for callers that expect a single address. */
export const apiBaseUrl = apiBaseUrls[0];

// openapi-fetch concatenates the base URL with the schema paths, and the schema already carries
// `/api/v1`, so the client takes the origin only. The failover fetch redirects each request to
// the gateway that is currently preferred.
const apiOrigin = gatewayOrigin(apiBaseUrl);
const failoverFetch = createFailoverFetch(apiBaseUrls);

export const api = createClient<CombinedPaths>({ baseUrl: apiOrigin, fetch: failoverFetch });

/** A client that authenticates as the participant of one study. */
export function deviceClient(deviceToken: string) {
  return createClient<paths>({
    baseUrl: apiOrigin,
    fetch: failoverFetch,
    headers: { Authorization: `Device ${deviceToken}` },
  });
}

/** A client that authenticates with the participant account token. */
export function accountClient(accountToken: string) {
  return createClient<paths>({
    baseUrl: apiOrigin,
    fetch: failoverFetch,
    headers: { Authorization: `Account ${accountToken}` },
  });
}

/** A client that authenticates as a volunteer pool member. */
export function poolClient(credential: string) {
  return createClient<paths>({
    baseUrl: apiOrigin,
    fetch: failoverFetch,
    headers: { Authorization: `Pool ${credential}` },
  });
}

// Intercepts 401 invalid_team_token across all team endpoints to clean up the revoked session.
function createTeamFetch(deviceToken: string): (input: Request) => Promise<Response> {
  return async (input: Request): Promise<Response> => {
    const response = await failoverFetch(input);
    if (response.status === 401) {
      try {
        const body = (await response.clone().json()) as {
          error?: { code?: unknown };
        };
        if (body?.error?.code === 'invalid_team_token') {
          await removeTeamSessionByToken(deviceToken).catch(() => undefined);
          showTopBanner({
            icon: 'link-outline',
            iconColor: '#9B1C1C',
            iconBackground: '#FDECEC',
            title: tt('team.disconnectedTitle'),
            body: tt('team.disconnected'),
            key: 'team.disconnected',
          });
        }
      } catch {
        // Non-JSON 401 payloads leave the session intact for normal error handling.
      }
    }
    return response;
  };
}

/** A client that authenticates as a paired researcher's team diary device. */
export function teamClient(deviceToken: string) {
  return createClient<CombinedPaths>({
    baseUrl: apiOrigin,
    fetch: createTeamFetch(deviceToken),
    headers: { Authorization: `Team ${deviceToken}` },
  });
}

/** Looks up the study's stored device token and returns a scoped client, or null if not joined. */
export async function deviceClientForStudy(studyId: string) {
  const deviceToken = await getDeviceToken(studyId);

  return deviceToken ? deviceClient(deviceToken) : null;
}

export type { components, paths } from './schema';
