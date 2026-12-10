type ParticipationChangedListener = () => void;

const listeners = new Set<ParticipationChangedListener>();

export function emitParticipationChanged(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeParticipationChanged(
  callback: ParticipationChangedListener,
): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
