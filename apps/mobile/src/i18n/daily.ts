// Portuguese (PT-PT) copy for the Today tab, recording screens, outbox status, and entries; consumed by td().
const daily = {
  'common.listOr': ' ou ',
  'common.comingSoon': 'Em breve',

  'tabs.main': 'Navegação principal',
  'tabs.today': 'Hoje',
  'tabs.entries': 'Registos',
  'tabs.studies': 'Estudos',
  'tabs.profile': 'Horas',

  'type.photo': 'Foto',
  'type.text': 'Texto',
  'type.video': 'Vídeo',
  'type.audio': 'Áudio',
  'type.scale': 'Escala',
  'type.choice': 'Escolha',
  'type.drawing': 'Desenho',

  'today.studyDay': '{study} · Dia {day} de {total}',
  'today.studyLine': '{study}',
  'today.studyPending': '{study} · à espera de aprovação',
  'today.title': 'Hoje',
  'today.loading': 'A carregar os pedidos…',
  'today.syncSent': 'Estado do envio: tudo enviado',
  'today.syncNoStudy': 'Estado do envio: sem estudos neste telemóvel',
  'today.syncWaiting': 'Estado do envio: {count} registos à espera',
  'today.syncWaitingOne': 'Estado do envio: 1 registo à espera',
  'today.syncFailed': 'Estado do envio: {count} registos com problema',
  'today.syncFailedOne': 'Estado do envio: 1 registo com problema',
  'today.syncOpenHint': 'Abrir estado do envio',
  'today.requestAsked': 'Pedido às {time}',
  'today.requestScheduled': 'Pedido previsto para as {time}',
  'today.requestOpen': 'Pedido em aberto',
  'today.requestMeta': '{types} · Demora cerca de {minutes} min',
  'today.closesAt': 'Fecha às {time}',
  'today.answerNow': 'Responder agora',
  'today.unsupportedAnswer': 'Tipo de resposta não suportado',
  'today.unsupportedTypes': 'tipo não suportado',
  'today.noRequestTitle': 'Não há pedidos em aberto',
  'today.noRequestBody':
    'Quando a equipa do estudo enviar um novo pedido, ele aparece aqui.',
  'today.pendingTitle': 'Participação à espera de aprovação',
  'today.pendingBody':
    'A equipa do estudo ainda tem de aceitar a sua participação. Volte a verificar mais tarde.',
  'today.status.pending_approval': 'A equipa ainda tem de aprovar a sua entrada.',
  'today.status.declined': 'A equipa não aprovou a sua entrada neste estudo.',
  'today.status.withdrawn': 'Saiu deste estudo. Pode voltar a participar.',
  'today.status.removed': 'A equipa retirou a sua participação neste estudo.',
  'today.status.erasure_scheduled': 'O apagamento dos seus dados está agendado.',
  'today.statusAction': 'Ver estado',
  'today.endedTitle': 'O estudo terminou',
  'today.endedBody': 'Já não recebe pedidos deste estudo.',
  'today.endedAction': 'Ver o estudo',
  'today.noStudyTitle': 'Ainda não participa em nenhum estudo',
  'today.noStudyBody':
    'Introduza o código do convite que recebeu para começar a responder aos pedidos.',
  'today.enterStudy': 'Entrar num estudo',
  'today.retry': 'Tentar',
  'today.freeTitle': 'Registo livre',
  'today.freeBody':
    'Quer registar um momento, um sítio ou algo que lhe chamou a atenção? Pode fazê-lo a qualquer hora, sem esperar por um pedido.',
  'today.freeShort': 'Registe um momento a qualquer hora.',
  'today.freeUnavailable': 'Não há registos livres disponíveis.',
  'today.freeUsed': '{used} de {max} usados hoje',
  'today.freeNoLimit': 'Sem limite diário',
  'today.freeAction': 'Novo registo livre',
  'today.freeChooseActivity': 'Escolher atividade',
  'today.freeChooseShort': 'Escolha o que quer registar agora',
  'today.freeChooseTitle': 'Escolha uma atividade',
  'today.freeChooseHint': 'Escolha o registo livre que quer fazer.',
  'today.freeRemainingOne': 'Pode fazer mais 1 hoje',
  'today.freeRemaining': 'Pode fazer mais {count} hoje',
  'today.freeDoneToday': 'Já fez hoje',
  'today.freeLimitReached': 'Limite diário atingido. Pode voltar a registar amanhã.',
  'today.freeDoneTitle': 'Registos livres de hoje feitos',
  'today.freeDoneBody': 'Pode voltar a registar amanhã.',
  'today.freeUnsupported': 'Tipo de resposta não suportado',

  'sync.sentTitle': 'Tudo enviado',
  'sync.sentBody':
    'Todos os seus registos já chegaram à equipa do estudo. Não há nada à espera de ser enviado neste telemóvel.',
  'sync.waitingTitle': 'À espera de envio',
  'sync.waitingBody':
    '{count} registos guardados neste telemóvel. São enviados quando houver ligação.',
  'sync.waitingBodyOne':
    '1 registo guardado neste telemóvel. É enviado quando houver ligação.',
  'sync.waitingNote': 'Não desinstale a app até lá.',
  'sync.failedTitle': 'Registos com problema',
  'sync.failedBody':
    'Registos com problema: {failed}. Registos à espera de envio: {waiting}.',
  'sync.failedNote':
    'Abra o registo com problema para ver o estado. Se o problema continuar, contacte a equipa do estudo.',
  'sync.retry': 'Tentar enviar agora',
  'sync.retrying': 'A tentar enviar…',
  'sync.offlineRetry': 'Sem rede. Enviamos assim que voltar.',
  'sync.close': 'Fechar',

  'banner.close': 'Fechar',
  'notification.channelName': 'Avisos de atividades',
  'notification.localTitle': 'Fieldnote',
  'notification.localBody': 'Tem uma nova atividade disponível.',
  'notification.foregroundTitle': 'Novo pedido',
  'notification.foregroundBody': 'Há um novo pedido à sua espera. Toque para abrir.',
  'notification.open': 'Abrir',
  'notification.participationDecisionTitle': 'Há novidades sobre a sua entrada',
  'notification.participationDecisionBody':
    'Abra para ver o estado da sua participação.',
  'notification.view': 'Ver',
  'notification.answeredTitle': 'Pedido respondido',
  'notification.answeredBody': 'Já respondeu a este pedido.',
  'notification.closedTitle': 'Pedido fechado',
  'notification.closedBody': 'Este pedido já fechou e não pode ser respondido.',
  'notification.unavailableTitle': 'Sem ligação',
  'notification.unavailableBody':
    'Não foi possível abrir o pedido agora. Tente outra vez com ligação.',

  'warning.count': '{count} avisos sobre esta atividade',
  'warning.countOne': '1 aviso sobre esta atividade',
  'warning.privacy':
    'Evite fotografar ou filmar pessoas que não estão no estudo, documentos e números de porta.',
  'warning.locationOnTitle': 'A localização será incluída porque esta atividade a pede.',
  'warning.locationOnBody':
    'Porquê? A equipa do estudo quer saber onde está quando faz este registo. A localização só é recolhida quando guarda um registo desta atividade.',
  'warning.locationOffTitle': 'Esta atividade não pede localização.',
  'warning.locationOffBody': 'O registo não inclui o sítio onde está.',
  'warning.routeOnTitle': 'O seu percurso será registado enquanto este ecrã estiver aberto.',
  'warning.routeOnBody':
    'É registado um ponto de 30 em 30 segundos, só com o ecrã aberto, nunca em segundo plano, e enviado com o registo.',
  'warning.dismiss': 'Percebi',
  'route.tracking':
    'A registar o percurso (um ponto de 30 em 30 segundos enquanto este ecrã está aberto)',
  'route.permission': 'Ative a localização para registar o percurso desta atividade.',
  'route.denied':
    'Sem permissão de localização, o percurso não será registado; pode guardar o registo na mesma.',
  'route.error':
    'Não foi possível iniciar o registo do percurso. Pode guardar o registo na mesma.',
  'route.activate': 'Ativar localização',

  'record.loading': 'A carregar a atividade…',
  'record.requested': 'O que é pedido',
  'record.chooseType': 'Como quer responder?',
  'record.notFound': 'Atividade não encontrada.',
  'record.notFoundBody':
    'Este pedido já não está disponível neste telemóvel. Volte a Hoje e tente outra vez.',
  'record.unsupportedTitle': 'Este pedido não pode ser respondido nesta versão',
  'record.unsupportedBody':
    'A equipa pediu um tipo de resposta que esta versão da app ainda não sabe gravar.',
  'record.typeUnavailable': 'Esta atividade não aceita este tipo de resposta.',
  'record.save': 'Guardar registo',
  'record.saving': 'A guardar…',
  'record.saveError':
    'Não foi possível guardar o registo neste telemóvel. Tente outra vez.',
  'record.offlineNote': 'Sem rede, fica guardado no telemóvel e é enviado depois.',
  'record.noInstructions': 'Sem instruções adicionais.',
  'record.leave.title': 'Sair sem guardar?',
  'record.leave.body':
    'O que fez nesta atividade não será guardado como registo.',
  'record.leave.confirm': 'Sair sem guardar',
  'record.leave.cancel': 'Continuar',

  'record.camera.permissionTitle': 'Precisa de dar acesso à câmara',
  'record.camera.permissionBody':
    'A câmara só é usada enquanto grava este registo. A permissão é pedida agora.',
  'record.camera.openCamera': 'Ativar câmara',
  'record.camera.openSettings': 'Abrir definições',
  'record.camera.error': 'Não foi possível abrir a câmara.',
  'record.microphone.permissionTitle': 'Precisa de dar acesso ao microfone',
  'record.microphone.permissionBody':
    'O microfone só é usado enquanto grava este registo. A permissão é pedida agora.',
  'record.microphone.openMicrophone': 'Ativar microfone',
  'record.microphone.openSettings': 'Abrir definições',
  'record.microphone.error': 'Não foi possível usar o microfone.',

  'record.photo.capturedAt': 'Captada às {time}',
  'record.photo.retake': 'Repetir a foto',
  'record.photo.shutter': 'Tirar foto',
  'record.photo.captureError': 'Não foi possível tirar a foto. Tente outra vez.',
  'record.photo.noteLabel': 'Uma frase sobre o momento',
  'record.photo.noteOptional': '(opcional)',
  'record.photo.notePlaceholder': 'Escreva uma frase curta',

  'record.drawing.backgroundTitle': 'Escolha o fundo do desenho',
  'record.drawing.blank': 'Folha em branco',
  'record.drawing.takePhoto': 'Tirar uma foto',
  'record.drawing.choosePhoto': 'Escolher da galeria',
  'record.drawing.help':
    'Pode desenhar numa folha branca ou sobre uma foto. Se juntar uma frase, ela serve de descrição para quem não consegue ver o desenho.',
  'record.drawing.colors': 'Cor do traço',
  'record.drawing.color.black': 'Preto',
  'record.drawing.color.red': 'Vermelho',
  'record.drawing.color.blue': 'Azul',
  'record.drawing.color.green': 'Verde',
  'record.drawing.color.orange': 'Cor de laranja',
  'record.drawing.color.white': 'Branco',
  'record.drawing.width': 'Espessura',
  'record.drawing.width.thin': 'Fino',
  'record.drawing.width.medium': 'Médio',
  'record.drawing.width.thick': 'Grosso',
  'record.drawing.undo': 'Anular',
  'record.drawing.clear': 'Limpar tudo',
  'record.drawing.clearConfirmTitle': 'Limpar o desenho?',
  'record.drawing.clearConfirmBody':
    'Todos os traços serão removidos. Esta ação não pode ser desfeita.',
  'record.drawing.clearConfirm': 'Limpar tudo',
  'record.drawing.noteLabel': 'Uma frase sobre o desenho (opcional)',
  'record.drawing.noteHelp':
    'Serve de descrição para quem não consegue ver o desenho.',
  'record.drawing.notePlaceholder': 'Escreva uma frase curta',
  'record.drawing.full': 'O desenho já está cheio. Desfaça ou guarde.',
  'record.drawing.preparing': 'A preparar o desenho…',
  'record.drawing.captureError':
    'Não foi possível preparar o desenho. O seu desenho continua aqui; tente outra vez.',
  'record.drawing.galleryError':
    'Não foi possível escolher a foto. Tente outra vez.',
  'record.drawing.imageUnsupported':
    'Este formato de imagem não pode ser usado. Escolha uma foto JPEG, HEIC, HEIF, WebP ou GIF.',
  'record.drawing.pngBackgroundUnsupported':
    'Escolha uma foto que não esteja em PNG ou tire uma foto. O desenho é guardado em PNG.',

  'record.text.label': 'A sua resposta',
  'record.text.placeholder': 'Escreva aqui a sua resposta',
  'record.text.toAudio': 'Gravar áudio em vez disso',
  'record.choice.title': 'Escolha uma opção',
  'record.choice.help': 'Escolha uma opção para continuar.',
  'record.choice.save': 'Guardar',
  'record.choice.continue': 'Escolha uma opção para continuar',

  'record.video.recording': 'A gravar',
  'record.video.limit': 'O vídeo pára sozinho aos 2 minutos.',
  'record.video.stop': 'Parar a gravação',
  'record.video.stopSave': 'Parar e guardar',
  'record.video.discard': 'Descartar gravação',
  'record.video.recorded': 'Vídeo gravado',
  'record.video.duration': '{duration} de vídeo',
  'record.video.captureError': 'Não foi possível gravar o vídeo. Tente outra vez.',
  'record.video.start': 'Começar a gravar',
  'record.video.preview': 'Pré-visualização do vídeo',

  'record.audio.recording': 'A gravar',
  'record.audio.limit': 'A gravação pára sozinha ao fim de 1 minuto.',
  'record.audio.stopSave': 'Parar e guardar',
  'record.audio.stop': 'Parar a gravação',
  'record.audio.recorded': 'Gravação feita',
  'record.audio.duration': '{duration} de áudio',
  'record.audio.captureError': 'Não foi possível gravar o áudio. Tente outra vez.',
  'record.audio.start': 'Começar a gravar',
  'record.audio.toText': 'Escrever em vez disso',
  'record.audio.toAudio': 'Gravar áudio em vez disso',
  'record.audio.level': 'Nível do microfone',

  'scale.low': 'Muito mal',
  'scale.high': 'Muito bem',
  'scale.middle': 'Assim-assim',
  'scale.face.veryBad': 'Muito mal',
  'scale.face.bad': 'Mal',
  'scale.face.neutral': 'Assim-assim',
  'scale.face.good': 'Bem',
  'scale.face.veryGood': 'Muito bem',
  'scale.group': 'Escala de {count} pontos',
  'scale.optionLabel': '{value}, {label}',
  'scale.sliderGroup': 'Escala de 0 a 100',
  'scale.sliderLabel': 'Valor escolhido: {value} de 100',
  'scale.sliderHint': 'Deslize o dedo para escolher um valor entre 0 e 100.',

  'saved.title': 'Guardado no telemóvel',
  'saved.body': 'Será enviado quando houver rede.',
  'saved.waiting': '{count} registos à espera de rede',
  'saved.waitingOne': '1 registo à espera de rede',
  'saved.warning':
    'Enquanto não forem enviados, só existem neste telemóvel. Não desinstale a app até serem enviados.',
  'saved.note':
    'Quando houver rede, o registo passa a Enviado e mantém a hora a que o gravou.',
  'saved.sentTitle': 'Registo enviado',
  'saved.sentBody': 'O registo já chegou à equipa do estudo.',
  'saved.failedTitle': 'Registo guardado, mas com problema no envio',
  'saved.failedBody':
    'O registo ficou guardado neste telemóvel, mas houve um problema no envio. Abra-o em Os meus registos para tentar outra vez.',
  'saved.seeEntries': 'Ver os meus registos',
  'saved.backToday': 'Voltar a Hoje',
  'saved.celebrationLabel': 'Registo guardado',

  'entries.title': 'Os meus registos',
  'entries.subtitle': '{count} registos · só de leitura',
  'entries.subtitleOne': '1 registo · só de leitura',
  'entries.otherStudies': '{count} registos noutros estudos',
  'entries.otherStudiesOne': '1 registo noutro estudo',
  'entries.viewAll': 'Ver todos',
  'entries.viewFocused': 'Ver só este estudo',
  'entries.waitingTitle': '{count} registos à espera de rede',
  'entries.waitingTitleOne': '1 registo à espera de rede',
  'entries.waitingBody':
    'Estão só neste telemóvel. Não desinstale a app até serem enviados.',
  'entries.group.attention': 'Precisa de atenção',
  'entries.group.today': 'Hoje',
  'entries.group.yesterday': 'Ontem',
  'entries.emptyTitle': 'Ainda não há registos',
  'entries.emptyBody':
    'Quando responder a um pedido, o registo aparece aqui e fica guardado neste telemóvel até chegar à equipa do estudo.',
  'entries.recordedAt': 'Gravado às {time}',
  'entries.recordedOn': 'Gravado {date}, {time}',
  'entries.recordedOnYesterday': 'Gravado ontem, {time}',
  'entry.status.sent': 'Enviado',
  'entry.status.waiting': 'À espera de rede',
  'entry.status.failed': 'Problema no envio',

  'entry.kind': 'Registo · {type}',
  'entry.phrase': 'A sua frase',
  'entry.answer': 'A sua resposta',
  'entry.recording': 'A sua gravação',
  'entry.activity': 'Atividade',
  'entry.origin': 'Origem',
  'entry.recorded': 'Gravado',
  'entry.received': 'Recebido',
  'entry.location': 'Local',
  'entry.locationCoords': 'Latitude {lat}, longitude {lon}',
  'entry.notReceived': 'Ainda não recebido',
  'entry.receivedToday': 'hoje, às {time}',
  'entry.receivedOn': '{date}, às {time}',
  'entry.lock': 'Os registos não podem ser alterados depois de enviados.',
  'entry.photoLabel': 'A sua fotografia',
  'entry.photoSent':
    'A fotografia foi enviada para a equipa do estudo. Já não está guardada neste telemóvel.',
  'entry.drawingLabel': 'O seu desenho',
  'entry.drawingPhotoLabel': 'A fotografia de fundo do seu desenho',
  'entry.drawingSent':
    'O desenho foi enviado para a equipa do estudo. Já não está guardado neste telemóvel.',
  'entry.videoSent':
    'O vídeo foi enviado para a equipa do estudo. Já não está guardado neste telemóvel.',
  'entry.audioSent':
    'O áudio foi enviado para a equipa do estudo. Já não está guardado neste telemóvel.',
  'entry.scaleValue': '{value} de {max}',
  'entry.freeRecord': 'Registo livre',
  'entry.requestedAt': 'Pedido das {time}',
  'entry.choiceValue': 'Opção escolhida',
  'entry.notFound': 'Registo não encontrado.',
  'entry.failedTitle': 'Problema no envio',
  'entry.failed.session':
    'A sessão deste telemóvel neste estudo já não está ativa. Verifique o estado do estudo ou contacte a equipa.',
  'entry.failed.tokenMissing':
    'Não foi possível ler a credencial deste estudo neste telemóvel. Tente outra vez ou reinicie a app.',
  'entry.failed.mediaMissing':
    'O ficheiro deste registo já não está neste telemóvel e não pode ser enviado. Pode descartar este registo.',
  'entry.failed.alreadyAnswered':
    'Este pedido já tem uma resposta registada. A equipa do estudo não aceitou uma segunda resposta para o mesmo pedido.',
  'entry.failed.limitReached':
    'Atingiu o limite diário de registos livres para esta atividade. Pode voltar a registar amanhã.',
  'entry.failed.rejected':
    'A equipa do estudo não aceitou este registo. Contacte a equipa do estudo se o problema continuar.',
  'entry.failed.generic':
    'Não foi possível enviar este registo. Tente outra vez ou contacte a equipa do estudo se o problema continuar.',
  'entry.retry': 'Tentar outra vez',
  'entry.retrying': 'A tentar enviar…',
  'entry.discard': 'Descartar registo',
  'entry.discardConfirmTitle': 'Descartar este registo?',
  'entry.discardConfirmBody':
    'O registo e os ficheiros guardados neste telemóvel serão apagados de forma permanente. Esta ação não pode ser desfeita.',
  'entry.discardConfirm': 'Descartar registo',
  'entry.discardCancel': 'Cancelar',
  'entry.retryHint':
    'O registo continua guardado neste telemóvel e será tentado outra vez quando a ligação voltar.',

  'studies.title': 'Estudos',
  'studies.body':
    'Aqui vai poder ver os estudos em que participa e os pedidos de outros estudos.',
  'profile.title': 'As minhas horas',
  'profile.body':
    'Aqui vai poder ver a sua participação, a disponibilidade e as definições.',
} as const;

export type DailyTranslationKey = keyof typeof daily;

export { daily };
