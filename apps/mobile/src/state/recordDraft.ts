const drafts = new Map<string, string>();

function draftKey(activityId: string, promptId?: string | null): string {
  return `${activityId}:${promptId ?? ''}`;
}

export function getRecordDraft(
  activityId: string,
  promptId?: string | null,
): string {
  return drafts.get(draftKey(activityId, promptId)) ?? '';
}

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

export function clearRecordDraft(
  activityId: string,
  promptId?: string | null,
): void {
  drafts.delete(draftKey(activityId, promptId));
}

export function shouldConfirmLeave(content: {
  text?: string;
  recording?: boolean;
  taken?: boolean;
}): boolean {
  // Examples: { text: 'answer' } => true; { recording: true } => true; {} => false.
  return Boolean(content.text?.trim() || content.recording || content.taken);
}
