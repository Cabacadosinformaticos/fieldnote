// Translator helper for team field diary and researcher pairing copy.

import { team, type TeamTranslationKey } from '@/i18n/team';

export type { TeamTranslationKey };

/** Looks up a team diary translation key and substitutes `{name}` placeholders. */
export function tt(
  key: TeamTranslationKey,
  values?: Record<string, string | number>,
): string {
  let text: string = team[key];

  if (values) {
    for (const [name, value] of Object.entries(values)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }

  return text;
}
