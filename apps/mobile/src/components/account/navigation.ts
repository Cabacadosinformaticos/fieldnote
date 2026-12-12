// Helper for navigating to newly added account routes before Expo Router regenerates typed paths.

import type { Href } from 'expo-router';

// Typed routes only know the screens generated when the dev server last ran.
// New screens in this block are reached through this helper until that cache
// catches up.
/** Casts an account route path to Expo Router's Href until typed routes include it. */
export function accountHref(path: string): Href {
  return path as unknown as Href;
}
