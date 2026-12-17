// Immutable audit log viewer at /admin/auditoria.
// Supports filtering by actor type, action code, Lisbon calendar dates, and text search with cursor pagination.
import { useMemo, useState } from 'react'
import {
  useAuditLog,
  useStudies,
  type AuditActorType,
  type AuditEvent,
} from '../../api/admin'
import {
  formatDateTime,
  formatDayWithYear,
  formatTime,
  isUuid,
  lisbonDayToIso,
  shortId,
} from '../../components/admin/format'
import { LockIcon, SearchIcon } from '../../components/admin/icons'
import { t, type AdminKey } from '../../i18n/admin'
import '../../styles/admin.css'

// 22 rows looked right on a 1080p screen without pushing the pager off.
const PAGE_SIZE = 22

const actorFilters: { key: 'all' | AuditActorType; labelKey: AdminKey }[] = [
  { key: 'all', labelKey: 'audit.actor.all' },
  { key: 'user', labelKey: 'audit.actor.user' },
  { key: 'participant', labelKey: 'audit.actor.participant' },
  { key: 'system', labelKey: 'audit.actor.system' },
]

const actorLabel: Record<AuditActorType, AdminKey> = {
  user: 'audit.actor.user',
  participant: 'audit.actor.participant',
  system: 'audit.actor.system',
}

const originClientLabels: Record<NonNullable<AuditEvent['origin_client']>, AdminKey> = {
  portal: 'audit.origin.portal',
  app_android: 'audit.origin.app_android',
  app_ios: 'audit.origin.app_ios',
  scheduled_task: 'audit.origin.scheduled_task',
  automatic_task: 'audit.origin.automatic_task',
}

// Separates IP/origin metadata from background task entries that have no client address.
function originLines(item: AuditEvent): { address: string | null; via: string } {
  if (item.origin_client === 'scheduled_task' || item.origin_client === 'automatic_task') {
    return {
      address: t(originClientLabels[item.origin_client]),
      via: t('audit.origin.noAddress'),
    }
  }
  if (item.origin_client === null) {
    return { address: t('audit.origin.none'), via: t('audit.origin.noAddress') }
  }
  const label = t(originClientLabels[item.origin_client])
  return {
    address: item.origin_ip,
    via:
      item.origin_client === 'portal' && item.origin_browser
        ? `${label} · ${item.origin_browser}`
        : label,
  }
}

// Falls back to a short UUID prefix when the user/participant has no display name.
function actorName(item: AuditEvent): string {
  if (item.actor_type === 'system') {
    return t('audit.actor.system')
  }
  if (item.actor_name) {
    return item.actor_name
  }
  return item.actor_id ? shortId(item.actor_id) : t('audit.actorUnknown')
}

// Formats large event totals with Portuguese grouping separators.
function formatCount(value: number): string {
  return value.toLocaleString('pt-PT')
}

const auditActions: { codes: string[]; labelKey: AdminKey }[] = [
  { codes: ['login'], labelKey: 'audit.action.login' },
  { codes: ['login_failed'], labelKey: 'audit.action.login_failed' },
  { codes: ['logout'], labelKey: 'audit.action.logout' },
  { codes: ['refresh_reuse_detected'], labelKey: 'audit.action.refresh_reuse_detected' },
  { codes: ['totp_enrolment'], labelKey: 'audit.action.totp_enrolment' },
  { codes: ['totp_enrolment_confirmed'], labelKey: 'audit.action.totp_enrolment_confirmed' },
  { codes: ['totp_reset'], labelKey: 'audit.action.totp_reset' },
  { codes: ['account_created'], labelKey: 'audit.action.account_created' },
  { codes: ['account_email_codes_deleted'], labelKey: 'audit.action.account_email_codes_deleted' },
  { codes: ['account_signed_in'], labelKey: 'audit.action.account_signed_in' },
  { codes: ['account_link_sent'], labelKey: 'audit.action.account_link_sent' },
  { codes: ['account_link_failed'], labelKey: 'audit.action.account_link_failed' },
  { codes: ['account_role_changed'], labelKey: 'audit.action.account_role_changed' },
  { codes: ['account_updated'], labelKey: 'audit.action.account_updated' },
  { codes: ['account_deactivated'], labelKey: 'audit.action.account_deactivated' },
  { codes: ['account_reactivated'], labelKey: 'audit.action.account_reactivated' },
  { codes: ['account_locked'], labelKey: 'audit.action.account_locked' },
  { codes: ['account_unlocked'], labelKey: 'audit.action.account_unlocked' },
  { codes: ['account_deleted'], labelKey: 'audit.action.account_deleted' },
  { codes: ['account_signed_in'], labelKey: 'audit.action.account_signed_in' },
  { codes: ['account_method_added'], labelKey: 'audit.action.account_method_added' },
  { codes: ['account_method_removed'], labelKey: 'audit.action.account_method_removed' },
  { codes: ['unconfirmed_accounts_deleted'], labelKey: 'audit.action.unconfirmed_accounts_deleted' },
  { codes: ['study_created'], labelKey: 'audit.action.study_created' },
  { codes: ['study_updated'], labelKey: 'audit.action.study_updated' },
  { codes: ['study_started'], labelKey: 'audit.action.study_started' },
  { codes: ['study_closed'], labelKey: 'audit.action.study_closed' },
  { codes: ['study_member_added'], labelKey: 'audit.action.study_member_added' },
  { codes: ['study_member_removed'], labelKey: 'audit.action.study_member_removed' },
  { codes: ['study_member_role_changed'], labelKey: 'audit.action.study_member_role_changed' },
  { codes: ['study_question_created'], labelKey: 'audit.action.study_question_created' },
  { codes: ['study_question_updated'], labelKey: 'audit.action.study_question_updated' },
  { codes: ['study_question_deleted'], labelKey: 'audit.action.study_question_deleted' },
  { codes: ['study_questions_reordered'], labelKey: 'audit.action.study_questions_reordered' },
  { codes: ['study_code_created'], labelKey: 'audit.action.study_code_created' },
  { codes: ['study_code_regenerated'], labelKey: 'audit.action.study_code_regenerated' },
  { codes: ['study_code_entry'], labelKey: 'audit.action.study_code_entry' },
  { codes: ['study_code_switched_off'], labelKey: 'audit.action.study_code_switched_off' },
  { codes: ['study_code_switched_on'], labelKey: 'audit.action.study_code_switched_on' },
  { codes: ['study_code_updated'], labelKey: 'audit.action.study_code_updated' },
  { codes: ['tag_created'], labelKey: 'audit.action.tag_created' },
  { codes: ['tag_deleted'], labelKey: 'audit.action.tag_deleted' },
  { codes: ['activity_created'], labelKey: 'audit.action.activity_created' },
  { codes: ['activity_updated'], labelKey: 'audit.action.activity_updated' },
  { codes: ['activity_deleted'], labelKey: 'audit.action.activity_deleted' },
  { codes: ['activity_created_from_template'], labelKey: 'audit.action.activity_created_from_template' },
  { codes: ['activity_template_saved'], labelKey: 'audit.action.activity_template_saved' },
  { codes: ['activity_template_deleted'], labelKey: 'audit.action.activity_template_deleted' },
  { codes: ['field_note_created'], labelKey: 'audit.action.field_note_created' },
  { codes: ['field_note_updated'], labelKey: 'audit.action.field_note_updated' },
  { codes: ['field_note_deleted'], labelKey: 'audit.action.field_note_deleted' },
  { codes: ['diary_note_created'], labelKey: 'audit.action.diary_note_created' },
  { codes: ['diary_note_updated'], labelKey: 'audit.action.diary_note_updated' },
  { codes: ['diary_note_deleted'], labelKey: 'audit.action.diary_note_deleted' },
  { codes: ['diary_tab_created'], labelKey: 'audit.action.diary_tab_created' },
  { codes: ['diary_tab_updated'], labelKey: 'audit.action.diary_tab_updated' },
  { codes: ['diary_tab_deleted'], labelKey: 'audit.action.diary_tab_deleted' },
  { codes: ['team_pairing_created'], labelKey: 'audit.action.team_pairing_created' },
  { codes: ['team_device_paired'], labelKey: 'audit.action.team_device_paired' },
  { codes: ['team_device_revoked'], labelKey: 'audit.action.team_device_revoked' },
  { codes: ['participant_added'], labelKey: 'audit.action.participant_added' },
  { codes: ['participant_approved'], labelKey: 'audit.action.participant_approved' },
  { codes: ['participant_declined'], labelKey: 'audit.action.participant_declined' },
  { codes: ['participant_removed'], labelKey: 'audit.action.participant_removed' },
  { codes: ['participant_invite_issued'], labelKey: 'audit.action.participant_invite_issued' },
  { codes: ['participant_identity_read'], labelKey: 'audit.action.participant_identity_read' },
  { codes: ['participant_erased'], labelKey: 'audit.action.participant_erased' },
  { codes: ['entry_created'], labelKey: 'audit.action.entry_created' },
  { codes: ['entry_location_read'], labelKey: 'audit.action.entry_location_read' },
  { codes: ['entry_route_read'], labelKey: 'audit.action.entry_route_read' },
  { codes: ['media_upload_url_issued'], labelKey: 'audit.action.media_upload_url_issued' },
  { codes: ['media_urls_issued'], labelKey: 'audit.action.media_urls_issued' },
  { codes: ['thumbnail_urls_issued'], labelKey: 'audit.action.thumbnail_urls_issued' },
  { codes: ['prompt_requests_created'], labelKey: 'audit.action.prompt_requests_created' },
  { codes: ['export'], labelKey: 'audit.action.export' },
  { codes: ['erasure_requested'], labelKey: 'audit.action.erasure_requested' },
  { codes: ['erasure_cancelled'], labelKey: 'audit.action.erasure_cancelled' },
  { codes: ['erasure_request_created'], labelKey: 'audit.action.erasure_request_created' },
  { codes: ['erasure_request_linked'], labelKey: 'audit.action.erasure_request_linked' },
  { codes: ['erasure_request_cancelled'], labelKey: 'audit.action.erasure_request_cancelled' },
  { codes: ['erasure_request_done'], labelKey: 'audit.action.erasure_request_done' },
  { codes: ['pool_invitations_sent'], labelKey: 'audit.action.pool_invitations_sent' },
  { codes: ['pool_invitation_expired'], labelKey: 'audit.action.pool_invitation_expired' },
  { codes: ['pending_media_deleted'], labelKey: 'audit.action.pending_media_deleted' },
  { codes: ['outbox_events_pruned'], labelKey: 'audit.action.outbox_events_pruned' },
  { codes: ['password_reset_requested'], labelKey: 'audit.action.password_reset_requested' },
  { codes: ['password_reset_completed'], labelKey: 'audit.action.password_reset_completed' },
  { codes: ['password_changed'], labelKey: 'audit.action.password_changed' },
  { codes: ['entry_tags_changed'], labelKey: 'audit.action.entry_tags_changed' },
  { codes: ['media_retry_requested'], labelKey: 'audit.action.media_retry_requested' },
  // Two codes describe the same outcome to the administrator and share one filter option.
  { codes: ['media_processing_failed', 'media_failed'], labelKey: 'audit.action.media_failed' },
  { codes: ['plan_completed'], labelKey: 'audit.action.plan_completed' },
  { codes: ['erasure_failed'], labelKey: 'audit.action.erasure_failed' },
]

// Reverse lookup from raw backend action code to its i18n label key.
const actionLabels = new Map(
  auditActions.flatMap((item) =>
    item.codes.map((code) => [code, item.labelKey] as const),
  ),
)

// Serialises grouped codes into a single <option> value for the action dropdown.
function actionValue(item: { codes: string[] }): string {
  return item.codes.join(',')
}

// Actions highlighted with a danger pill in the log table.
const failedActions = new Set(['login_failed', 'refresh_reuse_detected', 'erasure_failed'])

const detailLabels: Record<string, AdminKey> = {
  email: 'audit.detail.email',
  reason: 'audit.detail.reason',
  role: 'audit.detail.role',
  fields: 'audit.detail.fields',
  study_id: 'audit.detail.study_id',
  title: 'audit.detail.title',
  name: 'audit.detail.name',
  due_at: 'audit.detail.due_at',
  entries: 'audit.detail.entries',
  files: 'audit.detail.files',
  format: 'audit.detail.format',
  include_location: 'audit.detail.include_location',
  include_identity: 'audit.detail.include_identity',
  criteria: 'audit.detail.criteria',
  sent: 'audit.detail.sent',
  kind: 'audit.detail.kind',
  order: 'audit.detail.order',
  mime_type: 'audit.detail.mime_type',
  size_bytes: 'audit.detail.size_bytes',
  count: 'audit.detail.count',
  received_at: 'audit.detail.received_at',
  done_at: 'audit.detail.done_at',
  entry_type: 'audit.detail.entry_type',
  entry_count: 'audit.detail.entry_count',
  filter: 'audit.detail.filter',
  scope: 'audit.detail.scope',
  include_media: 'audit.detail.include_media',
  planned: 'audit.detail.planned',
  unplanned: 'audit.detail.unplanned',
  seconds: 'audit.detail.seconds',
  search: 'audit.detail.search',
  version: 'audit.detail.version',
  media_count: 'audit.detail.media_count',
  label: 'audit.detail.label',
}

const reasonLabels: Record<string, AdminKey> = {
  unknown_email: 'audit.detail.reason.unknown_email',
  locked: 'audit.detail.reason.locked',
  bad_password: 'audit.detail.reason.bad_password',
  totp_enrolment_required: 'audit.detail.reason.totp_enrolment_required',
  totp_missing: 'audit.detail.reason.totp_missing',
  bad_totp: 'audit.detail.reason.bad_totp',
}

const fieldLabels: Record<string, AdminKey> = {
  name: 'audit.detail.field.name',
  email: 'audit.detail.field.email',
  title: 'audit.detail.field.title',
  description: 'audit.detail.field.description',
  starts_on: 'audit.detail.field.starts_on',
  ends_on: 'audit.detail.field.ends_on',
  timezone: 'audit.detail.field.timezone',
  consent_text: 'audit.detail.field.consent_text',
  schedule_style: 'audit.detail.field.schedule_style',
  max_prompts_per_day: 'audit.detail.field.max_prompts_per_day',
  max_prompts_per_slot: 'audit.detail.field.max_prompts_per_slot',
}

const kindLabels: Record<string, AdminKey> = {
  single_choice: 'audit.detail.kind.single_choice',
  multiple_choice: 'audit.detail.kind.multiple_choice',
  yes_no: 'audit.detail.kind.yes_no',
  short_text: 'audit.detail.kind.short_text',
  conversation: 'audit.detail.kind.conversation',
  note: 'audit.detail.kind.note',
}

const entryTypeLabels: Record<string, AdminKey> = {
  text: 'audit.detail.entry_type.text',
  photo: 'audit.detail.entry_type.photo',
  video: 'audit.detail.entry_type.video',
  audio: 'audit.detail.entry_type.audio',
  scale: 'audit.detail.entry_type.scale',
  choice: 'audit.detail.entry_type.choice',
}

type DetailRow = { label: string; value: string }

// Fallback for nested stuff we didn't write a specific formatter for.
function formatObjectValue(value: Record<string, unknown>): string {
  const parts = Object.entries(value)
    .filter(([, item]) => item !== null && item !== undefined && item !== '')
    .map(([key, item]) => `${key}: ${Array.isArray(item) ? item.join(', ') : String(item)}`)
  return parts.length > 0 ? parts.join(', ') : JSON.stringify(value)
}

// Formats a single event.details field using key-specific translations and study title lookups.
function detailValue(
  key: string,
  value: unknown,
  studyTitles: Map<string, string>,
): string | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'boolean') {
    return t(value ? 'audit.detail.value.yes' : 'audit.detail.value.no')
  }
  if (key === 'reason' && typeof value === 'string') {
    const label = reasonLabels[value]
    return label ? t(label) : value
  }
  if (key === 'search' && typeof value === 'string') {
    if (value === 'complete') {
      return t('audit.detail.value.complete')
    }
    if (value === 'cut') {
      return t('audit.detail.value.cut')
    }
    return value
  }
  if (key === 'seconds' && typeof value === 'number') {
    return `${value.toLocaleString('pt-PT', { maximumFractionDigits: 1 })} s`
  }
  if (key === 'role' && typeof value === 'string') {
    if (value === 'admin') {
      return t('acct.role.admin')
    }
    if (value === 'researcher') {
      return t('acct.role.researcher')
    }
    return value
  }
  if (key === 'format' && value === 'zip') {
    return t('audit.detail.value.zip')
  }
  if (key === 'kind' && typeof value === 'string') {
    const label = kindLabels[value]
    return label ? t(label) : value
  }
  if (key === 'entry_type' && typeof value === 'string') {
    const label = entryTypeLabels[value]
    return label ? t(label) : value
  }
  if (key === 'study_id' && typeof value === 'string') {
    return studyTitles.get(value) ?? shortId(value)
  }
  if ((key === 'due_at' || key === 'received_at' || key === 'done_at') && typeof value === 'string') {
    return formatDateTime(value)
  }
  if (key === 'fields' && Array.isArray(value)) {
    const labels = value.map((item) => {
      if (typeof item !== 'string') {
        return String(item)
      }
      const label = fieldLabels[item]
      return label ? t(label) : item
    })
    return labels.join(', ')
  }
  if (key === 'size_bytes' && typeof value === 'number') {
    return `${value.toLocaleString('pt-PT')} bytes`
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item))).join(', ')
  }
  if (typeof value === 'object') {
    return formatObjectValue(value as Record<string, unknown>)
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
  }
  return String(value)
}

// Converts the raw JSON details object into labelled rows for the expanded event drawer.
function detailRows(event: AuditEvent, studyTitles: Map<string, string>): DetailRow[] {
  if (!event.details) {
    return []
  }
  return Object.entries(event.details).flatMap(([key, value]) => {
    const labelKey = detailLabels[key]
    const label = labelKey ? t(labelKey) : key
    const formatted = detailValue(key, value, studyTitles)
    return formatted === null ? [] : [{ label, value: formatted }]
  })
}

// Normalises role strings inside audit payloads into localised role names.
function roleText(role: unknown): string | null {
  if (role === 'admin') {
    return t('acct.role.admin')
  }
  if (role === 'researcher') {
    return t('acct.role.researcher')
  }
  if (typeof role === 'string' && role) {
    return role
  }
  return null
}

// Extracts the trailing filename from an object key, falling back to MIME type.
function fileLabel(details: Record<string, unknown>): string | null {
  const objectKey = typeof details.object_key === 'string' ? details.object_key : null
  if (objectKey) {
    const parts = objectKey.split('/')
    return parts[parts.length - 1] || objectKey
  }
  if (typeof details.mime_type === 'string') {
    return details.mime_type
  }
  return null
}

// Big switch, we know, but every action reads slightly differently in Portuguese.
// Examples:
// describeEvent({ action: 'login', details: { role: 'admin' }, ... }, map) -> 'Sessão iniciada com perfil Administrador.'
// describeEvent({ action: 'totp_reset', details: { email: 'a@b.pt' }, ... }, map) -> 'Código TOTP reposto para a@b.pt.'
// describeEvent({ action: 'custom_action', details: { note: 'ok' }, ... }, map) -> 'note: ok'
function describeEvent(event: AuditEvent, studyTitles: Map<string, string>): string {
  const d = (event.details ?? {}) as Record<string, unknown>
  const email = typeof d.email === 'string' ? d.email : null
  const title = typeof d.title === 'string' ? d.title : null
  const name = typeof d.name === 'string' ? d.name : null
  const study =
    typeof d.study_id === 'string' ? (studyTitles.get(d.study_id) ?? shortId(d.study_id)) : null
  const target = event.target_label ?? event.target_name

  switch (event.action) {
    case 'login': {
      const role = roleText(d.role)
      return role ? `Sessão iniciada com perfil ${role}.` : 'Sessão iniciada no portal.'
    }
    case 'login_failed': {
      const reason = detailValue('reason', d.reason, studyTitles)
      const who = email ? ` para ${email}` : ''
      return reason ? `Início de sessão falhado${who}: ${reason}.` : `Início de sessão falhado${who}.`
    }
    case 'logout':
      return 'Sessão terminada.'
    case 'refresh_reuse_detected':
      return 'Reutilização de token de atualização detetada; família revogada.'
    case 'totp_enrolment':
      return 'Configuração do código TOTP iniciada.'
    case 'totp_enrolment_confirmed':
      return 'Código TOTP confirmado e ativado.'
    case 'totp_reset':
      return email
        ? `Código TOTP reposto para ${email}; novo registo exigido no próximo acesso.`
        : 'Código TOTP reposto; novo registo exigido no próximo acesso.'
    case 'account_created': {
      const role = roleText(d.role)
      return email
        ? `Conta criada para ${email}${role ? ` (${role})` : ''}.`
        : 'Nova conta criada.'
    }
    case 'account_link_sent':
      return email ? `Ligação de definição de palavra-passe enviada para ${email}.` : 'Ligação de conta enviada.'
    case 'account_link_failed':
      return email ? `Falha ao enviar ligação de palavra-passe para ${email}.` : 'Falha no envio da ligação.'
    case 'account_role_changed': {
      const role = roleText(d.role)
      return `Perfil alterado${role ? ` para ${role}` : ''}${email ? ` em ${email}` : ''}.`
    }
    case 'account_updated':
      return name ? `Nome da conta alterado para ${name}.` : 'Dados da conta atualizados.'
    case 'account_deactivated':
      return email ? `Conta de ${email} desativada.` : 'Conta desativada.'
    case 'account_reactivated':
      return email ? `Conta de ${email} reativada.` : 'Conta reativada.'
    case 'account_locked':
      return email ? `Conta de ${email} bloqueada.` : 'Conta bloqueada.'
    case 'account_unlocked':
      return email ? `Conta de ${email} desbloqueada.` : 'Conta desbloqueada.'
    case 'account_deleted':
      return 'Conta eliminada.'
    case 'account_signed_in':
      return 'Início de sessão na aplicação móvel.'
    case 'account_method_added':
      return 'Método de início de sessão adicionado.'
    case 'account_method_removed':
      return 'Método de início de sessão removido.'
    case 'unconfirmed_accounts_deleted': {
      const count = typeof d.count === 'number' ? d.count : 0
      return `${count} contas por confirmar apagadas pelo sistema.`
    }
    case 'study_created':
      return title ? `Estudo «${title}» criado.` : 'Estudo criado.'
    case 'study_updated': {
      const fields = detailValue('fields', d.fields, studyTitles)
      return fields ? `Campos alterados: ${fields}.` : 'Definições do estudo atualizadas.'
    }
    case 'study_started':
      return 'Estudo iniciado.'
    case 'study_closed':
      return 'Estudo terminado.'
    case 'study_member_added':
    case 'study_member_removed':
    case 'study_member_role_changed': {
      const verb =
        event.action === 'study_member_added'
          ? 'adicionado à equipa'
          : event.action === 'study_member_removed'
            ? 'removido da equipa'
            : 'com perfil alterado'
      const role = roleText(d.role)
      return `${email ?? 'Membro'} ${verb}${role ? ` (${role})` : ''}.`
    }
    case 'study_question_created':
    case 'study_question_updated':
    case 'study_question_deleted':
    case 'study_questions_reordered': {
      const kind = detailValue('kind', d.kind, studyTitles)
      const count = typeof d.count === 'number' ? d.count : null
      if (event.action === 'study_questions_reordered') {
        return count !== null ? `${count} perguntas reordenadas.` : 'Perguntas reordenadas.'
      }
      const verb =
        event.action === 'study_question_created'
          ? 'Pergunta criada'
          : event.action === 'study_question_updated'
            ? 'Pergunta alterada'
            : 'Pergunta eliminada'
      return kind ? `${verb} (${kind}).` : `${verb}.`
    }
    case 'study_code_created':
    case 'study_code_regenerated':
    case 'study_code_entry':
    case 'study_code_switched_off':
    case 'study_code_switched_on':
    case 'study_code_updated': {
      const key = actionLabels.get(event.action)
      const label = key ? t(key) : event.action
      return study ? `${label} em ${study}.` : `${label}.`
    }
    case 'tag_created':
      return name ? `Etiqueta «${name}» criada.` : 'Etiqueta criada.'
    case 'tag_deleted':
      return name ? `Etiqueta «${name}» eliminada.` : 'Etiqueta eliminada.'
    case 'activity_created':
      return title ? `Atividade «${title}» criada.` : 'Atividade criada.'
    case 'activity_updated':
      return title ? `Atividade «${title}» alterada.` : 'Atividade alterada.'
    case 'activity_deleted':
      return title ? `Atividade «${title}» eliminada.` : 'Atividade eliminada.'
    case 'participant_added':
    case 'participant_approved':
    case 'participant_declined':
    case 'participant_removed':
    case 'participant_invite_issued':
    case 'participant_identity_read': {
      const key = actionLabels.get(event.action)
      const label = key ? t(key) : event.action
      return target ? `${label}: ${target}.` : `${label}.`
    }
    case 'participant_erased': {
      const entries = typeof d.entries === 'number' ? d.entries : 0
      const files = typeof d.files === 'number' ? d.files : 0
      const alias = typeof d.alias === 'string' && d.alias ? d.alias : target
      const who = alias ? `${alias} · ` : ''
      return `${who}${entries} registos e ${files} ficheiros apagados.`
    }
    case 'entry_created': {
      const kind = detailValue('entry_type', d.entry_type, studyTitles)
      return kind ? `Registo de ${kind.toLowerCase()} recebido.` : 'Registo recebido.'
    }
    case 'entry_tags_changed': {
      const count = typeof d.count === 'number' ? d.count : null
      return count !== null ? `${count} etiquetas associadas ao registo.` : 'Etiquetas do registo alteradas.'
    }
    case 'media_upload_url_issued':
    case 'media_urls_issued':
    case 'thumbnail_urls_issued':
    case 'media_retry_requested':
    case 'media_failed':
    case 'media_processing_failed': {
      const file = fileLabel(d)
      const size = detailValue('size_bytes', d.size_bytes, studyTitles)
      const key = actionLabels.get(event.action)
      const label = key ? t(key) : event.action
      return [label, file, size].filter(Boolean).join(' · ')
    }
    case 'export': {
      const format = detailValue('format', d.format, studyTitles) ?? 'ZIP'
      const extras: string[] = []
      if (d.include_location) {
        extras.push('com localização')
      }
      if (d.include_identity) {
        extras.push('com identidade')
      }
      if (d.include_media) {
        extras.push('com media')
      }
      const suffix = extras.length > 0 ? ` (${extras.join(', ')})` : ''
      return `Exportação ${format}${suffix}.`
    }
    case 'erasure_requested': {
      const due = detailValue('due_at', d.due_at, studyTitles)
      return due ? `Apagamento pedido na app; previsto para ${due}.` : 'Apagamento pedido na app.'
    }
    case 'erasure_cancelled':
      return 'Apagamento agendado cancelado pelo participante.'
    case 'erasure_request_created': {
      const received = detailValue('received_at', d.received_at, studyTitles)
      return received ? `Pedido recebido em ${received} passado à administração.` : 'Pedido passado à administração.'
    }
    case 'erasure_request_cancelled':
      return 'Pedido de apagamento retirado pela equipa.'
    case 'erasure_request_done': {
      const entries = typeof d.entries === 'number' ? d.entries : 0
      const files = typeof d.files === 'number' ? d.files : 0
      return `Pedido concluído: ${entries} registos e ${files} ficheiros apagados.`
    }
    case 'erasure_failed': {
      const reason = detailValue('reason', d.reason, studyTitles)
      return reason ? `Apagamento recusado: ${reason}.` : 'Apagamento recusado.'
    }
    case 'pool_invitations_sent': {
      const sent = typeof d.sent === 'number' ? d.sent : 0
      const criteria = detailValue('criteria', d.criteria, studyTitles)
      return criteria ? `${sent} convites enviados (${criteria}).` : `${sent} convites enviados pela bolsa.`
    }
    case 'password_reset_requested':
      return email ? `Pedido de recuperação de palavra-passe para ${email}.` : 'Pedido de recuperação de palavra-passe.'
    case 'password_reset_completed':
      return email ? `Palavra-passe redefinida para ${email}.` : 'Palavra-passe redefinida.'
    case 'password_changed':
      return email ? `Palavra-passe alterada em ${email}.` : 'Palavra-passe alterada.'
    case 'plan_completed': {
      const planned = typeof d.planned === 'number' ? d.planned : 0
      const unplanned = typeof d.unplanned === 'number' ? d.unplanned : 0
      const seconds = detailValue('seconds', d.seconds, studyTitles)
      return `${planned} pedidos planeados, ${unplanned} sem plano${seconds ? ` em ${seconds}` : ''}.`
    }
    default: {
      // Unknown future actions still surface their raw details instead of a blank cell.
      const rows = detailRows(event, studyTitles)
      return rows.map((row) => `${row.label}: ${row.value}`).join(' · ') || t('audit.detailsEmpty')
    }
  }
}

// Resolves the target column label across typed targets, email details, and study IDs.
function targetLabel(event: AuditEvent, studyTitles: Map<string, string>): string {
  if (event.target_kind && event.target_name) {
    switch (event.target_kind) {
      case 'account':
        return t('audit.target.account', { name: event.target_name })
      case 'study':
        return event.target_name
      case 'participant':
        return t('audit.target.participant', { alias: event.target_name })
    }
  }
  if (event.target_label) {
    return event.target_label
  }
  const email = event.details?.email
  if (typeof email === 'string' && email.includes('@')) {
    return email
  }
  // The actor column shows the participant alias, so the target column carries their study.
  if (event.actor_type === 'participant' && event.actor_study_title) {
    return event.actor_study_title
  }
  if (!event.target) {
    return '—'
  }
  const studyTitle = studyTitles.get(event.target)
  if (studyTitle) {
    return studyTitle
  }
  return isUuid(event.target) ? shortId(event.target) : event.target
}

// Main audit log page with filter controls, expandable JSON rows, and cursor-stack paging.
export default function AdminAuditPage() {
  const [actor, setActor] = useState<'all' | AuditActorType>('all')
  const [action, setAction] = useState('all')
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  // Keep visited cursors in an array so "Previous" steps back without reverse-cursor API support.
  const [cursors, setCursors] = useState<(number | null)[]>([null])
  const [pageIndex, setPageIndex] = useState(0)
  const [openId, setOpenId] = useState<number | null>(null)

  // Convert date pickers to Europe/Lisbon boundaries so day filters match local operations.
  const filters = useMemo(
    () => ({
      actorType: actor === 'all' ? null : actor,
      action: action === 'all' ? null : action,
      q: query.trim() || null,
      since: lisbonDayToIso(from, false),
      until: lisbonDayToIso(to, true),
      cursor: cursors[pageIndex] ?? null,
      limit: PAGE_SIZE,
    }),
    [actor, action, query, from, to, cursors, pageIndex],
  )

  const auditQuery = useAuditLog(filters)
  const studiesQuery = useStudies()
  const events = auditQuery.data?.items ?? []
  const nextCursor = auditQuery.data?.next_cursor ?? null
  const total = auditQuery.data?.total ?? 0
  const pageCount = Math.max(auditQuery.data?.page_count ?? 0, 1)
  const rangeFrom = from ? formatDayWithYear(lisbonDayToIso(from, false)) : null
  const rangeTo = to ? formatDayWithYear(lisbonDayToIso(to, true)) : null
  const totalsLabel =
    rangeFrom && rangeTo
      ? t('audit.totals', { count: formatCount(total), from: rangeFrom, to: rangeTo })
      : total === 1
        ? t('audit.totalsOne')
        : t('audit.totalsPlain', { count: formatCount(total) })
  // Lookup map reused by row formatters when an event only stores a study UUID.
  const studyTitles = useMemo(
    () => new Map((studiesQuery.data ?? []).map((study) => [study.id, study.title])),
    [studiesQuery.data],
  )

  // Clears the cursor stack whenever any filter changes so paging restarts from page 1.
  function resetPaging() {
    setCursors([null])
    setPageIndex(0)
  }

  // Stores the next cursor at pageIndex + 1 and advances the page pointer.
  function goNext() {
    if (nextCursor === null) {
      return
    }
    setCursors((current) => {
      const next = [...current]
      next[pageIndex + 1] = nextCursor
      return next
    })
    setPageIndex((index) => index + 1)
  }

  return (
    <div className="ad-page">
      <header className="ad-page-head">
        <div className="ad-head-copy">
          <h1 className="ad-title">{t('audit.title')}</h1>
          <p className="ad-subtitle">{t('audit.subtitle')}</p>
        </div>
      </header>

      <div className="ad-banner">
        <LockIcon width={20} height={20} />
        <p>
          <strong>{t('audit.immutableStrong')}</strong>
          {t('audit.immutableBody')}
        </p>
      </div>

      <section className="ad-filter-card" aria-label={t('audit.filtersLabel')}>
        <div className="ad-filter-row">
          <div className="ad-field ad-field-auto">
            <span id="ad-audit-actor-label" className="ad-label">
              {t('audit.actorType')}
            </span>
            <div
              className="ad-filters ad-filters-actor"
              role="group"
              aria-labelledby="ad-audit-actor-label"
            >
              {actorFilters.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={actor === item.key ? 'ad-filter is-active' : 'ad-filter'}
                  aria-pressed={actor === item.key}
                  onClick={() => {
                    setActor(item.key)
                    resetPaging()
                  }}
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="ad-field ad-field-action">
            <label className="ad-label" htmlFor="ad-audit-action">
              {t('audit.action')}
            </label>
            <select
              id="ad-audit-action"
              className="ad-input ad-select"
              value={action}
              onChange={(event) => {
                setAction(event.target.value)
                resetPaging()
              }}
            >
              <option value="all">{t('audit.action.all')}</option>
              {auditActions.map((item) => (
                <option key={actionValue(item)} value={actionValue(item)}>
                  {t(item.labelKey)}
                </option>
              ))}
            </select>
          </div>

          <div className="ad-field ad-field-date">
            <label className="ad-label" htmlFor="ad-audit-from">
              {t('audit.from')}
            </label>
            <input
              id="ad-audit-from"
              type="date"
              className="ad-input"
              value={from}
              onChange={(event) => {
                setFrom(event.target.value)
                resetPaging()
              }}
            />
          </div>

          <div className="ad-field ad-field-date">
            <label className="ad-label" htmlFor="ad-audit-to">
              {t('audit.to')}
            </label>
            <input
              id="ad-audit-to"
              type="date"
              className="ad-input"
              value={to}
              onChange={(event) => {
                setTo(event.target.value)
                resetPaging()
              }}
            />
          </div>

          <div className="ad-field ad-field-grow">
            <label className="ad-label" htmlFor="ad-audit-q">
              {t('audit.search')}
            </label>
            <div className="ad-search ad-search-full">
              <SearchIcon />
              <input
                id="ad-audit-q"
                type="search"
                className="ad-input"
                placeholder={t('audit.searchPlaceholder')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  resetPaging()
                }}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="ad-events-card" aria-label={t('audit.title')}>
        <div className="ad-events-head">
          <h2 className="ad-events-title">{totalsLabel}</h2>
          <span className="ad-muted">{t('audit.order')}</span>
        </div>

        <div className="ad-table-scroll">
          <div className="ad-audit-grid ad-table-head">
            <span>{t('audit.col.date')}</span>
            <span>{t('audit.col.actor')}</span>
            <span>{t('audit.col.action')}</span>
            <span>{t('audit.col.target')}</span>
            <span>{t('audit.col.detail')}</span>
            <span>{t('audit.col.origin')}</span>
          </div>

          {auditQuery.isPending ? (
            <div className="ad-empty" aria-busy="true">
              {t('audit.loading')}
            </div>
          ) : null}

          {auditQuery.isError ? (
            <div className="ad-empty">
              <p>{t('audit.loadError')}</p>
              <button type="button" className="ad-btn-sm" onClick={() => void auditQuery.refetch()}>
                {t('common.retry')}
              </button>
            </div>
          ) : null}

          {!auditQuery.isPending && !auditQuery.isError
            ? events.map((item) => {
                const isOpen = openId === item.id
                const rows = detailRows(item, studyTitles)
                const labelKey = actionLabels.get(item.action)
                const source = originLines(item)
                const roleAtTime = roleText(item.details?.role)
                return (
                  <div key={item.id} className={isOpen ? 'ad-event is-open' : 'ad-event'}>
                    <button
                      type="button"
                      className="ad-event-toggle"
                      // Expose row expansion state for keyboard and screen-reader users.
                      aria-expanded={isOpen}
                      onClick={() => setOpenId(isOpen ? null : item.id)}
                    >
                      <div className="ad-audit-grid ad-event-grid">
                        <div className="ad-stack">
                          <span className="ad-cell-strong">{formatDayWithYear(item.at)}</span>
                          <span className="ad-mono ad-time">{formatTime(item.at)}</span>
                        </div>

                        <div className="ad-actor">
                          <span className={`ad-actor-badge is-${item.actor_type}`}>
                            {t(actorLabel[item.actor_type])}
                          </span>
                          <span className="ad-cell-strong">{actorName(item)}</span>
                        </div>

                        <div className="ad-actor">
                          <span className="ad-action-name">
                            {labelKey ? t(labelKey) : t('audit.actionUnknown')}
                          </span>
                          {failedActions.has(item.action) ? (
                            <span className="pill da ad-failed-pill">{t('audit.failed')}</span>
                          ) : null}
                        </div>

                        <span className="ad-event-target">
                          {targetLabel(item, studyTitles)}
                        </span>
                        <span className="ad-event-detail">
                          {describeEvent(item, studyTitles)}
                        </span>
                        <div className="ad-origin">
                          {source.address ? (
                            <span className="ad-mono ad-ip">{source.address}</span>
                          ) : null}
                          <span className="ad-cell-note">{source.via}</span>
                        </div>
                      </div>
                    </button>

                    {isOpen ? (
                      <div className="ad-event-expanded">
                        <div className="ad-event-fields">
                          <div className="ad-event-field">
                            <span className="ad-event-field-key">{t('audit.detail.id')}</span>
                            <span className="ad-event-field-value ad-mono">#{item.id}</span>
                          </div>
                          {roleAtTime ? (
                            <div className="ad-event-field">
                              <span className="ad-event-field-key">
                                {t('audit.detail.roleAtTime')}
                              </span>
                              <span className="ad-event-field-value">{roleAtTime}</span>
                            </div>
                          ) : null}
                          {rows.map((row) => (
                            <div key={row.label} className="ad-event-field">
                              <span className="ad-event-field-key">{row.label}</span>
                              <span className="ad-event-field-value">{row.value}</span>
                            </div>
                          ))}
                        </div>
                        <div className="ad-event-json-block">
                          <span className="ad-event-field-key">{t('audit.detail.rawJson')}</span>
                          <pre className="ad-event-json">
                            {JSON.stringify(item.details ?? {}, null, 2)}
                          </pre>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })
            : null}

          {!auditQuery.isPending && !auditQuery.isError && events.length === 0 ? (
            <div className="ad-empty">{t('audit.empty')}</div>
          ) : null}
        </div>

        <div className="ad-events-foot">
          <span className="ad-muted">
            {t('audit.showing', { shown: events.length, total: formatCount(total) })}
          </span>
          <div className="ad-pager">
            <button
              type="button"
              className="ad-btn-sm ad-btn-muted"
              disabled={pageIndex === 0}
              onClick={() => setPageIndex((index) => Math.max(0, index - 1))}
            >
              {t('audit.previous')}
            </button>
            <span className="ad-page-label">
              {t('audit.page', { page: pageIndex + 1, pages: pageCount })}
            </span>
            <button
              type="button"
              className="ad-btn-sm"
              disabled={nextCursor === null}
              onClick={goNext}
            >
              {t('audit.next')}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
