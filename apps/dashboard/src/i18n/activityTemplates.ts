// European Portuguese copy dictionary and interpolator for the Activity Templates modals.

// Strings for saving an activity as a reusable template and picking/deleting saved templates.
const pt = {
  'save.title': 'Guardar como modelo',
  'save.button': 'Guardar como modelo',
  'save.nameRequired': 'Indique o nome do modelo.',
  'save.name': 'Nome do modelo',
  'save.submit': 'Guardar modelo',
  'save.cancel': 'Cancelar',
  'save.success': 'Modelo guardado com sucesso.',
  'save.viewTemplates': 'Ver os meus modelos',
  'picker.title': 'Criar a partir de modelo',
  'picker.empty':
    'Ainda não tem modelos. Abra uma atividade e use «Guardar como modelo».',
  'picker.loading': 'A carregar modelos…',
  'picker.loadError': 'Não foi possível carregar os modelos.',
  'picker.create': 'Usar este modelo',
  'picker.creating': 'A criar atividade…',
  'picker.delete': 'Apagar',
  'picker.deleteTitle': 'Apagar modelo',
  'picker.deleteConfirm': 'Tem a certeza de que pretende apagar o modelo «{name}»?',
  'picker.deleteAction': 'Apagar modelo',
  'picker.close': 'Fechar',
  'picker.requestsOne': '1 pedido por dia',
  'picker.requestsMany': '{count} pedidos por dia',
  'picker.minutes': '{count} min',
  'picker.types': 'Tipos: {types}',
  'picker.readOnly': 'Não é possível criar atividades neste estudo. {reason}',
  'type.photo': 'Fotografia',
  'type.text': 'Texto',
  'type.video': 'Vídeo',
  'type.audio': 'Áudio',
  'type.scale': 'Escala',
  'type.choice': 'Escolha',
  'type.drawing': 'Desenho',
  'error.nameTaken': 'Já existe um modelo com esse nome.',
  'error.limitReached': 'Atingiu o limite de 50 modelos.',
  'error.templateNotFound': 'Este modelo já não existe.',
  'error.templateInvalid': 'Este modelo já não pode ser utilizado.',
  'error.activityNotFound': 'A atividade já não existe.',
  'error.studyClosed': 'O estudo terminou e já não aceita alterações.',
  'error.forbidden': 'O seu papel não permite esta ação.',
  'error.notAuthenticated': 'A sessão terminou. Inicie sessão novamente.',
  'error.conflict': 'Não foi possível concluir a operação devido a um conflito.',
  'error.invalid': 'Os dados enviados não são válidos.',
  'error.network': 'Não foi possível contactar o servidor.',
  'error.generic': 'Não foi possível concluir a operação.',
} as const

export type ActivityTemplatesKey = keyof typeof pt

/** Look up an Activity Templates i18n string and replace `{name}` placeholders from `values`. */
export function t(
  key: ActivityTemplatesKey,
  values?: Record<string, string | number>,
): string {
  let message: string = pt[key]
  for (const [name, value] of Object.entries(values ?? {})) {
    message = message.replaceAll(`{${name}}`, String(value))
  }
  return message
}
