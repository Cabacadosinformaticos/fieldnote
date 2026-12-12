// Portuguese (PT-PT) copy for the study onboarding flow (consent, questions, hours, waiting) and API errors.
const join = {
  'step.accessibility': 'Passo {step} de {total}',

  'consent.step': 'Passo {step} de {total} · Consentimento',
  'consent.title': 'Consentimento informado',
  'consent.subtitle': '{title} · versão {version} · Português',
  'consent.scrollLabel': 'Texto do consentimento, deslize para ler tudo',
  'consent.footerNote': 'Guardamos a versão do texto e o momento em que aceitou.',
  'consent.accept': 'Aceito participar',
  'consent.decline': 'Não aceito',
  'consent.declineTitle': 'Não aceitar o consentimento?',
  'consent.declineBody':
    'Sem o seu consentimento, não lhe enviamos nenhum pedido nem recolhemos nenhum dado. Pode ler o texto outra vez ou sair do estudo.',
  'consent.declineBack': 'Voltar ao texto',
  'consent.declineLeave': 'Sair do estudo',

  'consent.objective.title': 'Objetivo',
  'consent.requests.title': 'O que lhe vamos pedir',
  'consent.location.title': 'Localização',
  'consent.contact.title': 'Contacto',
  'consent.fallback.provisional':
    'Texto provisório da aplicação: a equipa ainda não escreveu o consentimento completo.',
  'consent.fallback.aboutBody': 'Consentimento informado do estudo «{title}».',
  'consent.fallback.period': 'Duração do estudo: {period}.',
  'consent.fallback.recorded': 'O que regista: {types}.',
  'consent.fallback.locationYes':
    'A localização é recolhida apenas nas atividades que a pedem.',
  'consent.fallback.locationNo': 'A localização não é recolhida neste estudo.',
  'consent.fallback.recordingTitle': 'Cuidados ao registar',
  'consent.fallback.recordingBody':
    'Evite fotografar, filmar ou gravar pessoas que não tenham aceitado participar, documentos ou números de porta.',
  'consent.fallback.approvalTitle': 'Aprovação pela equipa',
  'consent.fallback.approvalBody':
    'Quando a entrada é feita por um código de estudo com aprovação, a equipa confirma cada entrada antes de enviar pedidos. Se a entrada não for aprovada, o consentimento e as respostas são apagados de imediato.',
  'consent.fallback.deviceAccountTitle':
    'Identificador do telemóvel e conta opcional',
  'consent.fallback.eraseTitle': 'Sair e apagar os seus dados',
  'consent.fallback.team': 'Equipa: {team}.',
  'consent.closing':
    'Ao tocar em «Aceito participar», confirma que leu e compreendeu este texto e que aceita participar.',

  'questions.step': 'Passo {step} de {total} · Perguntas do estudo',
  'questions.title': 'Algumas perguntas da equipa',
  'questions.study': '{title}',
  'questions.body':
    'Ajudam a equipa a perceber as respostas. Ficam ligadas ao seu pseudónimo, não ao seu nome.',
  'questions.count': '{answered} de {total} respondidas',
  'questions.optionalNote': 'Pode deixar perguntas por responder.',
  'questions.hintSingle': 'Escolha uma resposta.',
  'questions.hintMultiple': 'Pode escolher mais do que uma.',
  'questions.hintYesNo': 'Escolha uma resposta.',
  'questions.hintShort': 'Resposta curta, até 300 caracteres.',
  'questions.shortPlaceholder': 'Escreva a sua resposta',
  'questions.yes': 'Sim',
  'questions.no': 'Não',

  'availability.step': 'Passo {step} de {total} · As suas horas',
  'availability.title': 'Em que horas pode receber pedidos?',
  'availability.body':
    'O estudo nunca lhe pede nada fora destas horas. Não lhe mostramos antes a que horas chegam os pedidos, para que as respostas sejam espontâneas.',
  'availability.any': 'Qualquer altura',
  'availability.anyBody':
    'Com esta opção, os pedidos chegam em qualquer altura, dentro das horas do estudo.',
  'availability.empty': 'Ainda não tem nenhum intervalo. Adicione um abaixo.',
  'availability.range': '{from} às {to}',
  'availability.editRange': 'Alterar o intervalo {range}',
  'availability.removeRange': 'Remover o intervalo {range}',
  'availability.quickLabel': 'Adicionar já feito',
  'availability.quickMorning': 'Manhã',
  'availability.quickAfternoon': 'Tarde',
  'availability.quickEvening': 'Noite',
  'availability.addQuick': 'Adicionar {label}, {range}',
  'availability.addInterval': 'Adicionar intervalo',
  'availability.dailyNote':
    'Este estudo faz até {count} pedidos por dia. Quanto mais horas deixar, mais fácil é distribuí-los.',
  'availability.dailyNoteOne':
    'Este estudo faz 1 pedido por dia. Quanto mais horas deixar, mais fácil é distribuí-lo.',
  'availability.dailyNoteUnknown':
    'Este estudo envia-lhe pedidos ao longo do dia. Quanto mais horas deixar, mais fácil é distribuí-los.',
  'availability.caption':
    'Pode mudar estas horas quando quiser, no separador Horas. As alterações valem a partir do próximo pedido planeado.',
  'availability.sheetNew': 'Novo intervalo',
  'availability.sheetEdit': 'Alterar o intervalo',
  'availability.closeSheet': 'Fechar sem guardar',
  'availability.start': 'Início',
  'availability.end': 'Fim',
  'availability.weekdays': 'Dias da semana',
  'availability.save': 'Guardar intervalo',
  'availability.saving': 'A guardar…',
  'availability.invalidInterval': 'O início tem de ser antes do fim.',
  'availability.emptyError':
    'Adicione pelo menos um intervalo ou escolha «Qualquer altura».',
  'availability.noDays': 'Escolha pelo menos um dia em cada intervalo.',
  'availability.daysEvery': 'Todos os dias',
  'availability.daysWeekdays': 'De segunda a sexta',
  'availability.daysWeekend': 'Sábado e domingo',
  'availability.daysNone': 'Nenhum dia escolhido',
  'weekday.mon': 'Seg',
  'weekday.tue': 'Ter',
  'weekday.wed': 'Qua',
  'weekday.thu': 'Qui',
  'weekday.fri': 'Sex',
  'weekday.sat': 'Sáb',
  'weekday.sun': 'Dom',
  'weekday.monFull': 'segunda-feira',
  'weekday.tueFull': 'terça-feira',
  'weekday.wedFull': 'quarta-feira',
  'weekday.thuFull': 'quinta-feira',
  'weekday.friFull': 'sexta-feira',
  'weekday.satFull': 'sábado',
  'weekday.sunFull': 'domingo',

  'waiting.title': 'À espera da confirmação da equipa',
  'waiting.body':
    'A equipa do estudo vai confirmar a sua entrada. Receberá um aviso na app.',
  'waiting.studyLabel': 'Estudo',
  'waiting.studyTitle': '{title}',
  'waiting.entryNote': 'Entrada {kind} pedida a {date}',
  'waiting.entryNoteDate': 'Entrada pedida a {date}',
  'waiting.kindStudy': 'pelo cartaz do estudo',
  'waiting.kindPersonal': 'por código pessoal',
  'waiting.offline': 'Sem ligação. Voltamos a tentar.',
  'waiting.serverError': 'O servidor não respondeu. Voltamos a tentar.',
  'waiting.httpError':
    'Não foi possível confirmar o estado desta participação. A entrada pode ter sido recusada ou removida pela equipa.',
  'waiting.pollPaused':
    'A verificação automática parou. Toque abaixo para verificar agora.',
  'waiting.checkNow': 'Verificar agora',
  'waiting.noToken':
    'Este telemóvel não guardou a chave desta participação. Peça à equipa do estudo para confirmar a entrada.',
  'waiting.declinedTitle': 'A equipa não aceitou a sua entrada',
  'waiting.declinedBody':
    'A equipa não aceitou a sua entrada. Os seus dados e respostas foram apagados.',
  'waiting.removedTitle': 'A equipa removeu a sua participação',
  'waiting.removedBody':
    'A equipa do estudo removeu a sua participação neste telemóvel. Se quiser que os seus dados sejam apagados, abra os detalhes do estudo ou contacte a equipa.',
  'waiting.erasureTitle': 'Apagamento dos dados agendado',
  'waiting.erasureBody':
    'O apagamento dos seus dados neste estudo está agendado para {date}. Pode cancelá-lo nos detalhes do estudo até essa data.',
  'waiting.erasureBodyNoDate':
    'O apagamento dos seus dados neste estudo está agendado. Pode cancelá-lo nos detalhes do estudo.',
  'waiting.removeTitle': 'Remover este estudo do telemóvel',
  'waiting.removeBody':
    'Como a entrada não foi aceite, pode apagar este cartão da lista de estudos.',
  'waiting.removeButton': 'Remover do telemóvel',
  'waiting.removing': 'A remover…',
  'waiting.nextTitle': 'O que acontece a seguir',
  'waiting.acceptTitle': 'Se a equipa aceitar',
  'waiting.acceptBody':
    'Recebe um aviso na app e os pedidos começam a chegar ao telemóvel.',
  'waiting.declineTitle': 'Se a equipa recusar',
  'waiting.declineBody': 'É informado de forma clara e nada fica registado.',
  'waiting.untilTitle': 'Até lá',
  'waiting.untilBody':
    'Nenhum pedido é enviado e a equipa não vê nenhum registo seu.',
  'waiting.note':
    'Já fez o que lhe cabia: o consentimento, as horas e os avisos ficam guardados neste telemóvel. Pode fechar a app.',
  'waiting.openStudies': 'Ver os meus estudos',

  'study.title': '{title}',
  'study.period': '{period}',
  'study.teamLabel': 'Equipa',
  'study.team': '{team}',
  'code.note': 'O código que leu não foi usado e continua válido.',

  'already.title': 'Já participa neste estudo',
  'already.body':
    'Este telemóvel já está neste estudo, por isso não precisa de entrar outra vez.',
  'already.enteredLabel': 'Entrou neste estudo',
  'already.entered': '{date}',
  'already.enteredUnknown': 'Data não disponível',
  'already.open': 'Voltar a usar o estudo neste telemóvel',
  'already.opening': 'A abrir o estudo…',
  'already.backHome': 'Voltar ao início',

  'return.title': 'Saiu deste estudo a {date}. Quer voltar?',
  'return.titleUnknown': 'Saiu deste estudo. Quer voltar?',
  'return.info':
    'Volta com o mesmo pseudónimo e os registos que já tinha. Os pedidos recomeçam a partir do plano da noite.',
  'return.confirm': 'Voltar ao estudo',
  'return.confirming': 'A voltar…',
  'return.decline': 'Agora não',

  'invitation.teamEmpty': 'Equipa do estudo',
  'invitation.requestsValue': 'Até {count} pedidos por dia, cerca de {minutes} min por dia',
  'invitation.requestsValueOne': 'Até 1 pedido por dia, cerca de {minutes} min por dia',
  'invitation.locationValue': 'Só em algumas atividades, que o indicam',
  'invitation.locationNone': 'Não é recolhida',
  'invitation.studyCodeNote': 'Entrada pelo cartaz do estudo.',
  'invitation.studyCodeImmediate':
    'Entrada pelo cartaz do estudo. A participação começa de imediato.',
  'invitation.approvalNotice':
    'A equipa confirma cada entrada antes de começar. Até lá, nenhum pedido lhe é enviado.',
  'invitation.loading': 'A ler o convite…',
  'invitation.loadErrorTitle': 'Não foi possível abrir o convite',
  'invitation.codeExpiredTitle': 'Este código já expirou',
  'invitation.codeUsedTitle': 'Este código já foi usado',
  'invitation.studyClosedTitle': 'Este estudo já terminou',
  'invitation.removedTitle': 'Participação removida pela equipa',
  'invitation.removedBody':
    'A equipa do estudo removeu a sua participação neste telemóvel. Se quiser que os seus dados sejam apagados, peça-o à equipa do estudo.',
  'invitation.erasureTitle': 'Apagamento dos dados agendado',
  'invitation.erasureBody':
    'O apagamento dos seus dados neste estudo está agendado para {date}. Para o cancelar, use o telemóvel onde fez o pedido ou contacte a equipa.',
  'invitation.erasureBodyNoDate':
    'O apagamento dos seus dados neste estudo está agendado. Para o cancelar, use o telemóvel onde fez o pedido ou contacte a equipa.',
  'invitation.declinedTitle': 'Entrada não aceite',
  'invitation.declinedBody': 'A equipa não aceitou a sua entrada neste estudo.',
  'invitation.retry': 'Tentar outra vez',
  'invitation.later': 'Decidir mais tarde',
  'invitation.laterTitle': 'Convite guardado',
  'invitation.laterBody':
    'O convite continua válido. Guardámos o código neste telemóvel e voltamos a preenchê-lo em «Escrever o código».',
  'invitation.laterOk': 'Entendido',
  'invitation.declineTitle': 'Não participar neste estudo?',
  'invitation.declineBodyPersonal':
    'Nada fica registado e nenhum pedido lhe é enviado. Se mudar de ideias, peça um novo código à equipa do estudo.',
  'invitation.declineBodyPoster':
    'Nada fica registado e nenhum pedido lhe é enviado. A equipa do estudo não é informada. Se mudar de ideias, volte a ler o código do cartaz.',
  'invitation.declineConfirm': 'Não participar',
  'invitation.declineBack': 'Voltar ao convite',

  'entryType.text': 'texto',
  'entryType.photo': 'fotos',
  'entryType.video': 'vídeo',
  'entryType.audio': 'áudio',
  'entryType.scale': 'escala',
  'entryType.choice': 'escolha',
  'entryType.drawing': 'desenho',
  'entryType.empty': 'Ainda não definido',

  'date.unknown': 'Datas a anunciar',
  'date.periodSameMonth': '{from} a {to} {month} {year} ({days} dias)',
  'date.periodSameYear': '{fromDay} {fromMonth} a {toDay} {toMonth} {year} ({days} dias)',
  'date.periodFull': '{from} a {to} ({days} dias)',

  'scan.permissionTitle': 'Precisamos da câmara para ler o código',
  'scan.permissionBody':
    'A câmara só serve para ler o código QR do convite. Não guardamos nenhuma imagem.',
  'scan.enableCamera': 'Ativar câmara',
  'scan.permissionDenied':
    'Sem acesso à câmara não conseguimos ler o código. Pode escrevê-lo ou abrir as definições.',
  'scan.openSettings': 'Abrir definições',
  'scan.cameraUnavailable':
    'Não foi possível abrir a câmara neste telemóvel. Escreva o código.',
  'scan.invalid':
    'Não reconhecemos um código de convite neste QR. Tente outra vez ou escreva o código.',

  'joinAccount.title': 'Este código pede uma conta',
  'joinAccount.body':
    'Para entrar neste estudo com este código, precisa de uma conta Fieldnote. A conta permite recuperar os estudos num telemóvel novo e evita que a mesma pessoa entre com vários telemóveis. A equipa do estudo nunca vê a sua conta.',
  'joinAccount.create': 'Criar conta',
  'joinAccount.restore': 'Já tenho conta',
  'joinAccount.continue': 'Já criei a conta',
  'joinAccount.hint':
    'Depois de criar ou recuperar a conta, volte a este convite para continuar.',
  'joinAccount.missing':
    'Ainda não há uma conta neste telemóvel. Crie uma ou entre numa que já tenha.',
  'joinAccount.unconfirmed':
    'A conta neste telemóvel ainda não foi confirmada. Guarde o código de recuperação ou recomece em Conta.',
  'joinAccount.study': 'Estudo: {title}',

  'error.network':
    'Não foi possível ligar-nos. Verifique a ligação à internet e tente outra vez.',
  'error.generic': 'Não foi possível concluir o pedido. Tente outra vez.',
  'error.invalidCode':
    'Este código não é válido, já expirou ou já foi usado. Confirme as letras e os números ou peça um novo código à equipa do estudo.',
  'error.codeExpired': 'Este código já expirou. Peça um novo código à equipa do estudo.',
  'error.codeUsed':
    'Este código já foi usado. Se precisa de entrar novamente, peça um novo código à equipa do estudo.',
  'error.studyClosed': 'Este estudo já está encerrado e não aceita novas entradas.',
  'error.tooManyAttempts':
    'Demasiadas tentativas seguidas. Aguarde um pouco e tente outra vez.',
  'error.invalidStudyAnswer':
    'Uma das respostas não é válida. Volte às perguntas e confirme.',
  'error.invalidAvailability':
    'Diga pelo menos um intervalo válido ou escolha «Qualquer altura».',
  'error.accountRequired':
    'Este código exige uma conta Fieldnote. Crie uma conta ou entre na sua e tente outra vez.',
  'error.accountUnconfirmed':
    'Confirme primeiro que guardou o código de recuperação da conta.',
  'error.tooManyCodes':
    'Pediu demasiados códigos para este e-mail. Aguarde antes de tentar outra vez.',
  'error.codeRequestedTooSoon':
    'Aguarde 60 segundos antes de pedir outro código.',
  'error.invalidSignInCode':
    'O código não é válido ou já expirou. Tente outra vez.',
  'error.emailInUse':
    'Este e-mail já está associado a outra conta.',
  'error.mailUnavailable':
    'Não foi possível enviar o e-mail agora. Tente mais tarde.',
  'error.erasureAlreadyScheduled':
    'O apagamento destes dados já está agendado.',
  'error.erasureNotApplicable':
    'Não existem dados para apagar nesta participação.',
  'error.alreadyParticipating':
    'Este telemóvel ou conta já participa neste estudo.',
  'error.invitationExpired': 'Este convite já expirou.',
  'error.invitationAlreadyAnswered': 'Este convite já foi respondido.',
  'error.participationRemoved':
    'A equipa do estudo removeu a sua participação neste telemóvel. Se quiser que os seus dados sejam apagados, peça-o à equipa do estudo.',
  'error.erasureScheduled':
    'O apagamento dos seus dados neste estudo está agendado. Para o cancelar, use o telemóvel onde fez o pedido ou contacte a equipa.',
  'error.entryDeclined': 'A equipa não aceitou a sua entrada neste estudo.',
} as const;

export type JoinKey = keyof typeof join;

export { join };
