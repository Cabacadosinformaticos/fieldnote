// Translator helper for the join/onboarding dictionary.
import { join, type JoinKey } from './join';

/** Looks up a join-flow string and interpolates `{name}` placeholders in one pass. */
export function tj(key: JoinKey, values?: Record<string, string | number>): string {
  const template = join[key];

  if (!values) {
    return template;
  }

  // Single-pass regex so a substituted value containing `{foo}` won't get replaced again.
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name];
    // mantém o placeholder original se faltar algum valor
    return value === undefined ? match : String(value);
  });
}
