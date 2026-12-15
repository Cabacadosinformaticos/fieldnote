// Ephemeral one-shot confirmation flag shown on the diary list after saving a note.

let pendingNoteSaved = false;

/** Marks that a note was just saved via the explicit "Guardar" button before returning to the list. */
export function markNoteSavedToast(): void {
  pendingNoteSaved = true;
}

/** Reads and clears the one-shot note-saved confirmation flag. */
export function consumeNoteSavedToast(): boolean {
  if (!pendingNoteSaved) {
    return false;
  }
  pendingNoteSaved = false;
  return true;
}
