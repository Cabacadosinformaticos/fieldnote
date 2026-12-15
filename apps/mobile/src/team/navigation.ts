// Route helper for navigating to team diary routes before Expo Router regenerates typed paths.

import type { Href } from 'expo-router';

/** Casts a team diary route path to Expo Router's Href until typed routes include it. */
export function teamHref(path: string): Href {
  return path as unknown as Href;
}
