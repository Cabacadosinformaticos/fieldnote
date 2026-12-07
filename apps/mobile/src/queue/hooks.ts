import { useCallback, useEffect, useRef, useState } from 'react';

import { getOutboxEntry, listOutboxEntries, subscribeOutbox } from './outbox';
import { cachedActivity } from './prompts';
import { summaryOf } from './types';
import type { OutboxEntry, OutboxSummary, PromptActivity } from './types';

export function useOutboxEntries(): {
  entries: OutboxEntry[];
  loading: boolean;
} {
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const requestId = useRef(0);

  const load = useCallback(async (isMounted: () => boolean) => {
    // Discard slower reads so rapid requeue/discard updates never revert the list.
    const current = ++requestId.current;
    try {
      const next = await listOutboxEntries();
      if (isMounted() && current === requestId.current) {
        setEntries(next);
      }
    } catch {
      if (isMounted() && current === requestId.current) {
        setEntries([]);
      }
    } finally {
      if (isMounted() && current === requestId.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const isMounted = () => mounted;
    const unsubscribe = subscribeOutbox(() => {
      if (mounted) {
        void load(isMounted);
      }
    });
    const initial = setTimeout(() => {
      if (mounted) {
        void load(isMounted);
      }
    }, 0);

    return () => {
      mounted = false;
      clearTimeout(initial);
      unsubscribe();
    };
  }, [load]);

  return { entries, loading };
}

export function useOutboxSummary(): OutboxSummary {
  const { entries } = useOutboxEntries();
  return summaryOf(entries);
}

export function useOutboxEntry(id: string | undefined): {
  entry: OutboxEntry | null;
  loading: boolean;
} {
  const [entry, setEntry] = useState<OutboxEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const requestId = useRef(0);

  const load = useCallback(
    async (isMounted: () => boolean) => {
      const current = ++requestId.current;
      if (!id) {
        if (isMounted() && current === requestId.current) {
          setEntry(null);
          setLoading(false);
        }
        return;
      }
      try {
        const next = await getOutboxEntry(id);
        if (isMounted() && current === requestId.current) {
          setEntry(next);
        }
      } catch {
        if (isMounted() && current === requestId.current) {
          setEntry(null);
        }
      } finally {
        if (isMounted() && current === requestId.current) {
          setLoading(false);
        }
      }
    },
    [id],
  );

  useEffect(() => {
    let mounted = true;
    const isMounted = () => mounted;
    const unsubscribe = subscribeOutbox(() => {
      if (mounted) {
        void load(isMounted);
      }
    });
    const initial = setTimeout(() => {
      if (mounted) {
        void load(isMounted);
      }
    }, 0);

    return () => {
      mounted = false;
      clearTimeout(initial);
      unsubscribe();
    };
  }, [load]);

  return { entry, loading };
}

export function useCachedActivity(
  activityId: string | undefined,
  promptId?: string | null,
): {
  activity: PromptActivity | null;
  loading: boolean;
} {
  const [activity, setActivity] = useState<PromptActivity | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    cachedActivity(activityId, promptId)
      .then((next) => {
        if (mounted) {
          setActivity(next);
          setLoading(false);
        }
      })
      .catch(() => {
        if (mounted) {
          setActivity(null);
          setLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [activityId, promptId]);

  return { activity, loading };
}
