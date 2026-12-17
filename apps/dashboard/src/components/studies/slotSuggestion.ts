// Suggested 15-minute slot cap for a new participants study.
// Pure helper used by StudyNewPage; never sent to the API.

export const SLOT_LIMIT_MIN = 1
export const SLOT_LIMIT_MAX = 12

const SLOTS_PER_HOUR = 4
const AVAILABILITY_MARGIN = 1.5

export type SlotSuggestionInput = {
  participants: number | null | undefined
  promptsPerDay: number | null | undefined
  hoursPerDay: number | null | undefined
}

// Participants do not all share the same available hours, so prompts tend to
// cluster in overlapping parts of the day instead of spreading evenly.
// A 1.5x margin over the mean load leaves room for that overlap.
export function suggestMaxPerSlot({
  participants,
  promptsPerDay,
  hoursPerDay,
}: SlotSuggestionInput): number | null {
  if (
    participants == null ||
    promptsPerDay == null ||
    hoursPerDay == null ||
    !Number.isFinite(participants) ||
    !Number.isFinite(promptsPerDay) ||
    !Number.isFinite(hoursPerDay) ||
    participants <= 0 ||
    promptsPerDay <= 0 ||
    hoursPerDay <= 0 ||
    hoursPerDay > 24
  ) {
    return null
  }

  const slotsPerDay = hoursPerDay * SLOTS_PER_HOUR
  const suggested = Math.ceil((participants * promptsPerDay * AVAILABILITY_MARGIN) / slotsPerDay)
  return Math.min(SLOT_LIMIT_MAX, Math.max(SLOT_LIMIT_MIN, suggested))
}
