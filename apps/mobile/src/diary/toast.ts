// Ephemeral one-shot confirmation shown on the diary list after saving a note or conversation.
// It also carries the saved note/tab so the returning list can select the tab and scroll to the card.

export type DiarySavedToastKind = 'note' | 'conversation';

export type DiarySavedToast = {
  kind: DiarySavedToastKind;
  studyId?: string;
  tabId?: string;
  noteId?: string;
};

let pendingSavedToast: DiarySavedToast | null = null;

/** Marks that a note was just saved before returning to the diary list. */
export function markNoteSavedToast(details: Omit<DiarySavedToast, 'kind'> = {}): void {
  pendingSavedToast = { kind: 'note', ...details };
}

/** Marks that a conversation was just saved before returning to the diary list. */
export function markConversationSavedToast(
  details: Omit<DiarySavedToast, 'kind'> = {},
): void {
  pendingSavedToast = { kind: 'conversation', ...details };
}

/** Reads and clears the one-shot saved confirmation for `studyId` (or any study when omitted). */
export function consumeNoteSavedToast(studyId?: string): DiarySavedToast | null {
  if (!pendingSavedToast) {
    return null;
  }
  if (studyId && pendingSavedToast.studyId && pendingSavedToast.studyId !== studyId) {
    return null;
  }
  const toast = pendingSavedToast;
  pendingSavedToast = null;
  return toast;
}
