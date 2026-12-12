// pt-PT copy for the researcher's personal field-notes notebook (list, editor, media uploads).
// Kept separate from study entries since field notes are private to each researcher.

const pt = {
  'list.title': 'Caderno de campo',
  'list.subtitle': 'As suas notas de observação, fora dos estudos.',
  'list.new': 'Nova nota',
  'list.search': 'Pesquisar no título e no texto',
  'list.dateFrom': 'De',
  'list.dateTo': 'Até',
  'list.loading': 'A carregar as suas notas…',
  'list.error': 'Não foi possível carregar as notas.',
  'list.retry': 'Tentar novamente',
  'list.count.one': '1 nota',
  'list.count.many': '{count} notas',
  'list.empty': 'Ainda não tem notas no caderno de campo.',
  'list.emptyFiltered': 'Não foram encontradas notas com estes filtros.',
  'list.older': 'Mais antigas',
  'list.photos.one': '1 fotografia',
  'list.photos.many': '{count} fotografias',
  'list.audio.one': '1 áudio',
  'list.audio.many': '{count} áudios',
  'list.open': 'Abrir nota {title}',

  /* Note editor and browser media upload states */
  'edit.newTitle': 'Nova nota',
  'edit.title': 'Título',
  'edit.body': 'Observações',
  'edit.bodyHint': '{count}/20000 caracteres',
  'edit.takenAt': 'Data e hora',
  'edit.location': 'Localização (opcional)',
  'edit.useLocation': 'Usar a minha localização',
  'edit.removeLocation': 'Remover localização',
  'edit.locationUnavailable': 'Não foi possível obter a localização. Verifique as permissões do navegador.',
  'edit.locationCoordinates': 'Coordenadas: {latitude}, {longitude}',
  'edit.photos': 'Fotografias',
  'edit.audioFiles': 'Ficheiros de áudio',
  'edit.choosePhotos': 'Escolher fotografias',
  'edit.chooseAudio': 'Escolher ficheiros de áudio',
  'edit.record': 'Gravar áudio',
  'edit.stop': 'Parar',
  'edit.recording': 'A gravar · {time}',
  'edit.recordingUnsupported': 'A gravação de áudio não está disponível neste navegador.',
  'edit.recordingFailed': 'Não foi possível gravar áudio. Verifique a permissão do microfone; pode escolher um ficheiro.',
  'edit.removeFile': 'Remover {name}',
  'edit.remove': 'Remover',
  'edit.mediaProcessing': 'A processar',
  'edit.uploadPending': 'Por enviar',
  'edit.uploading': 'A enviar…',
  'edit.uploaded': 'Enviado',
  'edit.uploadFailed': 'Falha no envio. Tente novamente.',
  'edit.retryUpload': 'Tentar novamente',
  'edit.save': 'Guardar nota',
  'edit.saving': 'A guardar…',
  'edit.cancel': 'Voltar ao caderno',
  'edit.error': 'Não foi possível guardar a nota.',
  'edit.titleRequired': 'Escreva um título para a nota.',
  'edit.delete': 'Apagar nota',
  'edit.deleteTitle': 'Apagar nota?',
  'edit.deleteConfirm': 'Quer apagar «{title}»? Esta ação não se anula.',
  'edit.deleting': 'A apagar…',
  'edit.deleteError': 'Não foi possível apagar a nota.',
  'edit.notFound': 'Esta nota não existe ou já foi apagada.',
  'edit.unsaved': 'Tem alterações por guardar.',

  /* API validation and upload errors */
  'error.network': 'Não foi possível contactar a API. Verifique a ligação e tente novamente.',
  'error.notFound': 'Esta nota não existe ou já foi apagada.',
  'error.conflict': 'Já existe uma nota com este identificador.',
  'error.mediaNotUploaded': 'Um ficheiro ainda não foi carregado. Tente novamente.',
  'error.mediaType': 'Este tipo de ficheiro não é aceite.',
  'error.mediaTooLarge': 'O ficheiro é demasiado grande.',
  'error.tooManyMedia': 'Uma nota pode ter no máximo 10 ficheiros.',
  'error.session': 'A sessão expirou. Volte a entrar.',
  'error.unavailable': 'O serviço está temporariamente indisponível. Tente novamente.',
  'error.generic': 'Não foi possível concluir o pedido. Tente novamente.',
} as const

export type FieldNotesKey = keyof typeof pt

// Look up a field-notes string and replace `{name}` placeholders when provided.
export function t(key: FieldNotesKey, values?: Record<string, string | number>): string {
  const template = pt[key]
  if (!values) {
    return template
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name]
    return value === undefined ? match : String(value)
  })
}
