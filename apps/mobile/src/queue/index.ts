// Public entrypoint for the offline queue: manages foreground retry timers, NetInfo/AppState hooks, and exports.
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';

import { listOutboxEntries } from './outbox';
import { flushOutbox, registerRetryScheduler, retryOutbox } from './sender';
import { nextRetryDelay } from './stable';

let started = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryGeneration = 0;
let inBackground = false;

// Disarms the pending retry timeout and invalidates any in-flight scheduleRetry read.
function clearRetryTimer(): void {
  retryGeneration += 1;
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

/**
 * Arms a single timer for the earliest queued entry's nextAttemptAt. Any previous timer or
 * in-flight read is invalidated first so two timers can never coexist.
 */
async function scheduleRetry(): Promise<void> {
  if (!started || inBackground) {
    return;
  }
  const generation = ++retryGeneration;
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  const entries = await listOutboxEntries().catch(() => []);
  // Bail out if another schedule call or a background transition raced with the SQLite read.
  if (generation !== retryGeneration || inBackground) {
    return;
  }

  const delay = nextRetryDelay(entries, Date.now());
  if (delay === null) {
    return;
  }

  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushOutbox().catch(() => undefined);
  }, delay);
}

/**
 * Starts the outbox at app start: retries pending entries, retries when the network comes back,
 * and keeps one self-rescheduling timer while the app is in the foreground. Safe to call twice.
 */
export function startQueue(): void {
  if (started) {
    return;
  }
  started = true;
  inBackground = AppState.currentState === 'background';

  registerRetryScheduler(() => {
    void scheduleRetry();
  });

  // Pause timer-driven retries in the background; flush immediately on return to foreground.
  AppState.addEventListener('change', (nextState) => {
    if (nextState === 'background') {
      inBackground = true;
      clearRetryTimer();
    } else if (nextState === 'active') {
      inBackground = false;
      void flushOutbox().catch(() => undefined);
    }
  });

  // Network recovery bypasses backoff so queued entries go out right away.
  NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) {
      void retryOutbox().catch(() => undefined);
    }
  });

  void flushOutbox(true).catch(() => undefined);
}

export { classifyFailure, flushOutbox, retryOutbox, type FailureClass } from './sender';
export { deleteOutboxEntry, requeueEntry } from './outbox';
export {
  needsSecondFlushPass,
  nextRetryDelay,
  uploadTimeoutMs,
} from './stable';
export { useCachedActivity, useOutboxEntries, useOutboxEntry, useOutboxSummary } from './hooks';
export { loadTodayPrompts, usedToday } from './prompts';
export { saveEntry, type MediaSource, type SaveEntryInput } from './save';
export { scaleShownFor } from './scale';
export type {
  CaptureType,
  OutboxEntry,
  OutboxState,
  PromptActivity,
  ScaleConfig,
  ScaleShown,
  ScaleType,
  WarningId,
} from './types';
