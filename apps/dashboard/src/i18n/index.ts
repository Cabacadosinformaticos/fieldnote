// Core portal i18n entry point wrapping pt.ts (navigation, auth, password management).
// Domain-specific sections (studies, activities, entries, admin, participants) live in sibling files.

import { pt } from './pt'

export type TranslationKey = keyof typeof pt

// Resolve a core portal translation key and substitute any `{name}` placeholders.
export function t(key: TranslationKey, values?: Record<string, string | number>): string {
  const template = pt[key]
  if (!values) {
    return template
  }

  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name]
    return value === undefined ? match : String(value)
  })
}
