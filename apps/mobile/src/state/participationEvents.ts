// Tiny pub/sub bus so screens refresh when the cached participation list changes.
// Kept out of participations.ts to avoid circular imports with join and actions.

type ParticipationChangedListener = () => void;

// Set deduplicates callbacks if a screen re-subscribes.
const listeners = new Set<ParticipationChangedListener>();

// Notifies every mounted listener that a participation was added, updated or removed.
export function emitParticipationChanged(): void {
  for (const listener of listeners) {
    listener();
  }
}

// Registers a listener and returns an unsubscribe cleanup for useEffect.
export function subscribeParticipationChanged(
  callback: ParticipationChangedListener,
): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
