// Canonical V1 role vocabulary for the portal (pt-PT).
// Study roles are fixed to "Investigador principal" and "Membro da equipa";
// account profiles use neutral labels ("Administração" and "Investigação").
// User-facing copy prefers neutral phrasing ("a equipa", "a administração",
// "quem investiga") instead of gendered nouns.

export const studyRoles = {
  principal_investigator: 'Investigador principal',
  member: 'Membro da equipa',
} as const

export type CanonicalStudyRole = keyof typeof studyRoles

export const accountRoles = {
  admin: 'Administração',
  researcher: 'Investigação',
} as const

export type AccountRoleKey = keyof typeof accountRoles

export const roles = {
  ...studyRoles,
  ...accountRoles,
} as const

export type RoleKey = keyof typeof roles

export function studyRoleLabel(role: string): string {
  if (role === 'principal_investigator') {
    return studyRoles.principal_investigator
  }
  return studyRoles.member
}
