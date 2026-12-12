// Helper hook determining whether the current user can mutate a study at a given permission level.
import { useStudy, useStudyRole } from './studies'
import { t } from '../i18n'

export type StudyWriteReason = 'role' | 'closed' | 'admin'
export type StudyWriteLevel = 'design' | 'manage' | 'member'

export type StudyWritable = {
  writable: boolean
  reason: StudyWriteReason | null
  isLoading: boolean
}

// Single source of truth for study write access across activities, settings and
// participants. Administrators only inspect studies in read-only mode (UC15/FR-38):
// "Terminar estudo", "Exportar" and "Ver registos" remain reserved for the research team.
export function useStudyWritable(
  studyId: string | undefined,
  level: StudyWriteLevel = 'design',
): StudyWritable {
  const studyQuery = useStudy(studyId)
  const access = useStudyRole(studyId)
  const isLoading = studyQuery.isLoading || access.isLoading

  if (isLoading) {
    return { writable: false, reason: null, isLoading: true }
  }
  if (access.isAdmin) {
    return { writable: false, reason: 'admin', isLoading: false }
  }
  if (studyQuery.data?.status === 'closed') {
    return { writable: false, reason: 'closed', isLoading: false }
  }

  const hasRole =
    level === 'manage'
      ? access.canManage
      : level === 'member'
        ? access.isMember
        : access.canDesign
  if (!hasRole) {
    return { writable: false, reason: 'role', isLoading: false }
  }
  return { writable: true, reason: null, isLoading: false }
}

// Map a blocked-write reason to the European Portuguese message shown to the user.
// Examples:
// studyWriteReasonMessage('admin') -> 'A administração só consulta os estudos.'
// studyWriteReasonMessage('closed') -> 'O estudo terminou: já não aceita alterações.'
// studyWriteReasonMessage('role') -> 'O seu papel não permite esta ação.'
// studyWriteReasonMessage(null) -> ''
export function studyWriteReasonMessage(reason: StudyWriteReason | null): string {
  switch (reason) {
    case 'admin':
      return t('studyAccess.reason.admin')
    case 'closed':
      return t('studyAccess.reason.closed')
    case 'role':
      return t('studyAccess.reason.role')
    default:
      return ''
  }
}
