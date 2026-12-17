// "Conversa · 01:34 · 3 marcas" card line: distinguishes conversation notes in the diary list.
// The recording duration is stored locally in SQLite with the media row; older recordings
// without it fall back to probing the local audio file, then to just the mark count.

import { Ionicons } from '@expo/vector-icons';
import { createAudioPlayer } from 'expo-audio';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  formatMarkOffset,
  getLocalNote,
  listLocalMediaForNote,
  subscribeDiary,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

type ConversationCardMetaProps = {
  noteId: string;
  marksCount: number;
};

type LocalAudioInfo = {
  noteId: string;
  uri: string | null;
  durationMs: number;
};

type DurationReading = {
  uri: string;
  ms: number;
};

/** Finds the note's local audio file and any stored duration saved with its media row. */
function useLocalAudioInfo(noteId: string): { uri: string | null; durationMs: number } {
  const [info, setInfo] = useState<LocalAudioInfo | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      void Promise.all([
        listLocalMediaForNote(noteId),
        getLocalNote(noteId).catch(() => null),
      ])
        .then(([items, note]) => {
          if (!active) {
            return;
          }
          const audio = items.find((item) => item.mimeType.startsWith('audio/'));
          const serverAudio = note?.media
            .slice()
            .sort((a, b) => a.position - b.position)
            .find((item) => item.mime_type.startsWith('audio/'));
          setInfo({
            noteId,
            uri: audio?.localUri ?? serverAudio?.url ?? null,
            durationMs:
              typeof audio?.durationMs === 'number' && audio.durationMs > 0
                ? audio.durationMs
                : 0,
          });
        })
        .catch(() => {
          // Leave the info empty; the card simply omits the duration.
        });
    };

    load();
    // Media rows are staged after the note row and updated by sync, so reload on diary changes.
    const unsubscribe = subscribeDiary(() => {
      load();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [noteId]);

  if (!info || info.noteId !== noteId) {
    return { uri: null, durationMs: 0 };
  }
  return { uri: info.uri, durationMs: info.durationMs };
}

/** Reads a local audio file's duration without starting playback, cleaning the player up afterwards. */
function useLocalAudioDurationMs(localUri: string | null): number {
  const [reading, setReading] = useState<DurationReading | null>(null);

  useEffect(() => {
    if (!localUri) {
      return;
    }

    let active = true;
    let player: ReturnType<typeof createAudioPlayer> | null = null;
    let interval: ReturnType<typeof setInterval> | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
      if (timeout !== null) {
        clearTimeout(timeout);
        timeout = null;
      }
      if (player !== null) {
        try {
          player.remove();
        } catch {
          // Already released by the native layer.
        }
        player = null;
      }
    };

    try {
      player = createAudioPlayer({ uri: localUri });
      const readDuration = () => {
        const seconds = player?.duration ?? 0;
        if (Number.isFinite(seconds) && seconds > 0) {
          if (active) {
            setReading({ uri: localUri, ms: Math.round(seconds * 1000) });
          }
          cleanup();
        }
      };
      const isRemote = /^https?:\/\//i.test(localUri);
      interval = setInterval(readDuration, 150);
      timeout = setTimeout(cleanup, isRemote ? 8000 : 4000);
      readDuration();
    } catch {
      cleanup();
    }

    return () => {
      active = false;
      cleanup();
    };
  }, [localUri]);

  return reading && reading.uri === localUri ? reading.ms : 0;
}

/** Compact pill with a mic icon and "Conversa · duration · marks" summary for a conversation card. */
export function ConversationCardMeta({ noteId, marksCount }: ConversationCardMetaProps) {
  const localAudio = useLocalAudioInfo(noteId);
  const probedDurationMs = useLocalAudioDurationMs(
    localAudio.durationMs > 0 ? null : localAudio.uri,
  );
  const durationMs =
    localAudio.durationMs > 0 ? localAudio.durationMs : probedDurationMs;
  const markLabel =
    marksCount === 1
      ? tt('diary.markCountOne')
      : tt('diary.markCount', { count: marksCount });
  const durationLabel = durationMs > 0 ? formatMarkOffset(durationMs) : null;

  let label: string;
  if (durationLabel && marksCount > 0) {
    label = tt('diary.conversationSummary', {
      duration: durationLabel,
      marks: markLabel,
    });
  } else if (durationLabel) {
    label = tt('diary.conversationSummaryDuration', { duration: durationLabel });
  } else if (marksCount > 0) {
    label = tt('diary.conversationSummaryMarks', { marks: markLabel });
  } else {
    label = tt('diary.conversation');
  }

  return (
    <View style={styles.line}>
      <Ionicons name="mic" size={13} color={colors.primaryDark} />
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    backgroundColor: colors.primarySoft,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
});
