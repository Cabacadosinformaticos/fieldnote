// Foreground-only GPS breadcrumb recorder: samples every ~30s, prunes >6h, thins above 2000 pts.
import * as Location from 'expo-location';

import type { RoutePoint } from './types';

const MAX_ROUTE_POINTS = 2000;
const MAX_POINT_AGE_MS = 6 * 60 * 60 * 1000; // Drop breadcrumbs older than 6 hours.
const INITIAL_MIN_SPACING_MS = 30_000;

export type RouteTrackerState = {
  status: 'tracking' | 'permission-required' | 'permission-denied' | 'error';
  canAskAgain: boolean;
};

const routes = new Map<string, RoutePoint[]>();
const minimumSpacing = new Map<string, number>();
const listeners = new Set<(state: RouteTrackerState) => void>();
let state: RouteTrackerState = {
  status: 'permission-required',
  canAskAgain: true,
};
let subscription: Location.LocationSubscription | null = null;
let activeKey: string | null = null;
let generation = 0;
let startingKey: string | null = null;
let starting: Promise<void> | null = null;

/** Builds the map key separating concurrent activity routes (or free entries) in memory. */
export function routeKeyFor(activityId: string, promptId: string | null): string {
  return `${activityId}:${promptId ?? 'free'}`;
}

/** Drops every other point to keep memory bounded when a long session exceeds MAX_ROUTE_POINTS. */
export function thin(points: readonly RoutePoint[]): RoutePoint[] {
  return points.filter((_point, index) => index % 2 === 0);
}

/**
 * Appends a GPS point if it is recent and respects the minimum spacing interval.
 * Prunes points older than 6 hours and halves resolution when hitting MAX_ROUTE_POINTS.
 */
export function append(
  points: readonly RoutePoint[],
  point: RoutePoint,
  minSpacingMs = INITIAL_MIN_SPACING_MS,
  nowMs = Date.now(),
): RoutePoint[] {
  let recent = points.filter((item) => Date.parse(item.t) >= nowMs - MAX_POINT_AGE_MS);
  const pointTime = Date.parse(point.t);
  if (!Number.isFinite(pointTime) || pointTime < nowMs - MAX_POINT_AGE_MS) {
    return recent;
  }
  let spacing = minSpacingMs;
  if (recent.length >= MAX_ROUTE_POINTS) {
    recent = thin(recent);
    spacing *= 2;
  }
  const last = recent[recent.length - 1];
  if (last && Date.parse(point.t) - Date.parse(last.t) < spacing) {
    return [...recent];
  }
  return [...recent, point];
}

// Updates the shared tracker state and notifies mounted recording screens.
function updateState(next: RouteTrackerState): void {
  state = next;
  for (const listener of listeners) {
    listener(state);
  }
}

/** Returns a shallow copy of the current route tracker permission/tracking state. */
export function routeState(): RouteTrackerState {
  return { ...state };
}

/** Subscribes to route tracker permission/status changes; returns an unsubscribe callback. */
export function subscribeRouteState(
  listener: (next: RouteTrackerState) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Marks location permission as permanently denied so the UI can offer OS settings. */
export function setRoutePermissionDenied(canAskAgain: boolean): void {
  updateState({ status: 'permission-denied', canAskAgain });
}

/** Marks location permission as needed before route tracking can start. */
export function setRoutePermissionRequired(canAskAgain: boolean): void {
  updateState({ status: 'permission-required', canAskAgain });
}

/**
 * Starts foreground-only location watching for `key`.
 * Uses a monotonic `generation` counter so any async permission/watch callback that finishes
 * after `stopRouteTracking` tears itself down cleanly instead of leaking a listener.
 */
export async function startRouteTracking(key: string): Promise<void> {
  if (activeKey === key && subscription) {
    return;
  }
  if (startingKey === key && starting) {
    return starting;
  }

  stopRouteTracking();
  const currentGeneration = generation;
  activeKey = key;
  startingKey = key;
  const task = (async () => {
    const permission = await Location.getForegroundPermissionsAsync();
    if (currentGeneration !== generation) {
      return;
    }
    if (!permission.granted) {
      activeKey = null;
      if (permission.status === 'denied') {
        setRoutePermissionDenied(permission.canAskAgain);
      } else {
        setRoutePermissionRequired(permission.canAskAgain);
      }
      return;
    }

    const nextSubscription = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: 30_000,
        distanceInterval: 0,
      },
      (position) => {
        if (currentGeneration !== generation || activeKey !== key) {
          return;
        }
        const accuracy = position.coords.accuracy;
        // descartar pontos com mais de 200 m de imprecisão
        if (accuracy !== null && accuracy > 200) {
          return;
        }

        const now = Date.now();
        if (
          !Number.isFinite(position.timestamp) ||
          position.timestamp < now - MAX_POINT_AGE_MS ||
          !Number.isFinite(position.coords.latitude) ||
          !Number.isFinite(position.coords.longitude) ||
          position.coords.latitude < -90 ||
          position.coords.latitude > 90 ||
          position.coords.longitude < -180 ||
          position.coords.longitude > 180
        ) {
          return;
        }
        const current = routes.get(key) ?? [];
        const spacing = minimumSpacing.get(key) ?? INITIAL_MIN_SPACING_MS;
        if (current.length >= MAX_ROUTE_POINTS) {
          minimumSpacing.set(key, spacing * 2);
        }
        const point: RoutePoint = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          t: new Date(position.timestamp).toISOString(),
          acc: accuracy === null || !Number.isFinite(accuracy) ? null : Math.round(accuracy),
        };
        routes.set(key, append(current, point, spacing, now));
      },
    );
    if (currentGeneration !== generation) {
      nextSubscription.remove();
      return;
    }
    subscription = nextSubscription;
    updateState({ status: 'tracking', canAskAgain: true });
  })();
  starting = task;
  try {
    await task;
  } catch (error) {
    if (currentGeneration === generation) {
      activeKey = null;
      updateState({ status: 'error', canAskAgain: false });
    }
    throw error;
  } finally {
    if (starting === task) {
      starting = null;
      startingKey = null;
    }
  }
}

/** Stops the active GPS watcher and bumps generation so late callbacks are ignored. */
export function stopRouteTracking(): void {
  generation += 1;
  subscription?.remove();
  subscription = null;
  activeKey = null;
  startingKey = null;
  starting = null;
  updateState({ status: 'permission-required', canAskAgain: true });
}

/** Stops tracking and drains the valid (<6h) route points for `key`, or null if empty. */
export function takeRoute(key: string): RoutePoint[] | null {
  stopRouteTracking();
  const cutoff = Date.now() - MAX_POINT_AGE_MS;
  const points = (routes.get(key) ?? []).filter((point) => Date.parse(point.t) >= cutoff);
  routes.delete(key);
  minimumSpacing.delete(key);
  return points.length > 0 ? points : null;
}
