// Ephemeral in-memory store for unsent text drafts while moving around the record screen.
// if the OS kills the app, the half-typed draft goes with it on purpose

const drafts = new Map<string, string>();

// Empty promptId separates free-entry drafts from scheduled prompt drafts on the same activity.
function draftKey(activityId: string, promptId?: string | null): string {
  return `${activityId}:${promptId ?? ''}`;
}

// Returns the unsent draft text for this activity/prompt pair, or an empty string.
export function getRecordDraft(
  activityId: string,
  promptId?: string | null,
): string {
  return drafts.get(draftKey(activityId, promptId)) ?? '';
}

// Saves draft text, or deletes the key when empty so the Map doesn't keep blank entries.
export function setRecordDraft(
  activityId: string,
  promptId: string | null | undefined,
  text: string,
): void {
  const key = draftKey(activityId, promptId);
  if (text.length > 0) {
    drafts.set(key, text);
  } else {
    drafts.delete(key);
  }
}

// Drops the draft once the response is queued or explicitly discarded.
export function clearRecordDraft(
  activityId: string,
  promptId?: string | null,
): void {
  drafts.delete(draftKey(activityId, promptId));
}

// True when backing out of the record screen would discard unsent text, audio or a photo.
export function shouldConfirmLeave(content: {
  text?: string;
  recording?: boolean;
  taken?: boolean;
}): boolean {
  // Examples: { text: 'answer' } => true; { recording: true } => true; {} => false.
  return Boolean(content.text?.trim() || content.recording || content.taken);
}
