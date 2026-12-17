// Core pt-PT translation table for shared shell chrome, auth flows, password changes,
// and study write-access banners. Re-exported via i18n/index.ts.

import { roles } from './roles'

export const pt = {
  'app.name': 'Fieldnote',

  /* Sidebar navigation and topbar labels */
  'nav.studySections': 'Secções do estudo',
  'nav.account': 'Conta',
  'nav.administration': 'Administração',
  'nav.overview': 'Visão geral',
  'nav.plan': 'Plano',
  'nav.activities': 'Atividades',
  'nav.participants': 'Participantes',
  'nav.entries': 'Registos',
  'nav.diary': 'Diário',
  'nav.teamDevices': 'Telemóveis',
  'nav.fieldNotes': 'Caderno de campo',
  'nav.export': 'Exportar',
  'nav.settings': 'Definições',
  'nav.signOut': 'Sair',
  'nav.password': 'Palavra-passe',
  'nav.myStudies': 'Os meus estudos',
  'nav.admin.accounts': 'Contas',
  'nav.admin.studies': 'Estudos',
  'nav.admin.pool': 'Bolsa de voluntários',
  'nav.admin.audit': 'Auditoria',
  'nav.admin.erasure': 'Pedidos de apagamento',

  'breadcrumb.label': 'Localização',
  'breadcrumb.studies': 'Estudos',
  'topbar.realtime': 'Atualizado em tempo real',
  'topbar.totp': 'Sessão com código TOTP',

  'study.switcherLabel': 'Estudo',
  'study.switcherAria': 'Mudar de estudo. Estudo atual: {study}, {status}',
  'study.switcherLoading': 'A carregar…',
  'study.switcherEmpty': 'Estudo',
  'study.switcherNoStudies': 'Não há estudos para mostrar.',
  'study.switcherAll': 'Os meus estudos',
  'study.status.ongoing': 'Em curso',
  'study.status.draft': 'Rascunho',
  'study.status.finished': 'Terminado',

  'user.role.researcher': roles.researcher,
  'user.role.admin': roles.admin,

  'pages.studies.title': 'Os meus estudos',
  'pages.overview.title': 'Visão geral',
  'pages.plan.title': 'Plano',
  'pages.activities.title': 'Atividades',
  'pages.participants.title': 'Participantes',
  'pages.entries.title': 'Registos',
  'pages.export.title': 'Exportar',
  'pages.settings.title': 'Definições',
  'pages.admin.accounts.title': 'Contas',
  'pages.admin.studies.title': 'Todos os estudos',
  'pages.admin.pool.title': 'Bolsa de voluntários',
  'pages.admin.audit.title': 'Auditoria',
  'pages.admin.erasure.title': 'Pedidos de apagamento',

  /* Sign-in and forgot-password screens */
  'signIn.heroTitle': 'Acompanhe o dia a dia de quem participa no seu estudo.',
  'signIn.heroBody':
    'O Fieldnote é a plataforma onde equipas de investigação preparam estudos de diário e etnografia móvel e seguem os registos dos participantes, em tempo real.',
  'signIn.heroBullet1': 'Defina atividades e as horas dos pedidos',
  'signIn.heroBullet2': 'Veja fotos, textos, áudios e vídeos à medida que chegam',
  'signIn.heroBullet3': 'Organize com etiquetas e exporte os dados',
  'signIn.footer': 'Projeto académico, IADE, 2026-27',
  'signIn.title': 'Entrar',
  'signIn.subtitle': 'Área das equipas de investigação.',
  'signIn.email': 'E-mail',
  'signIn.emailPlaceholder': 'nome@instituicao.pt',
  'signIn.password': 'Palavra-passe',
  'signIn.showPassword': 'Mostrar palavra-passe',
  'signIn.submit': 'Entrar',
  'signIn.submitting': 'A entrar…',
  'signIn.forgot': 'Esqueci-me da palavra-passe',
  'signIn.forgotNote':
    'Se esqueceu a palavra-passe, enviamos para o seu e-mail uma ligação que funciona uma vez e expira em 1 hora.',
  'signIn.adminNote':
    'Contas de administração: depois da palavra-passe é pedido um código de 6 dígitos.',
  'signIn.error': 'Não foi possível entrar. Verifique o e-mail e a palavra-passe.',
  'signIn.accountLocked': 'Demasiadas tentativas falhadas. Tente novamente mais tarde.',
  'signIn.forgotTitle': 'Recuperar palavra-passe',
  'signIn.forgotSubtitle':
    'Indique o e-mail da conta de investigação. Enviamos uma ligação para definir uma nova palavra-passe.',
  'signIn.forgotSubmit': 'Enviar ligação',
  'signIn.forgotSubmitting': 'A enviar…',
  'signIn.forgotBack': 'Voltar a entrar',
  'signIn.forgotSent':
    'Se o e-mail pertencer a uma conta de investigação, enviámos uma mensagem de recuperação.',
  'signIn.forgotSentNote':
    'Verifique também o lixo eletrónico. A ligação funciona uma vez e expira ao fim de 1 hora.',
  'signIn.forgotError': 'Não foi possível pedir a recuperação. Tente novamente.',
  'signIn.forgotMailUnavailable':
    'O envio de e-mail está indisponível de momento. Tente novamente mais tarde.',
  'signIn.resetDone': 'Palavra-passe alterada. Entre com a nova palavra-passe.',
  'signIn.sessionLost': 'A sua sessão terminou. Entre outra vez.',

  /* First-password setup and password reset flow */
  'reset.heroTitle': 'Defina uma nova palavra-passe para voltar ao seu estudo.',
  'reset.heroBody':
    'A ligação que recebeu por email serve para uma única alteração. Depois de guardar, todas as sessões abertas são terminadas.',
  'reset.firstHeroTitle': 'Escolha a sua primeira palavra-passe para entrar no Fieldnote.',
  'reset.firstHeroBody':
    'A ligação que recebeu por email serve para definir a palavra-passe da sua conta pela primeira vez.',
  'reset.title': 'Nova palavra-passe',
  'reset.subtitle': 'Escolha uma palavra-passe com pelo menos 12 caracteres.',
  'reset.firstTitle': 'Primeira palavra-passe',
  'reset.firstSubtitle':
    'Escolha a palavra-passe que vai usar para entrar. Pelo menos 12 caracteres.',
  'reset.newPassword': 'Nova palavra-passe',
  'reset.repeatPassword': 'Repetir palavra-passe',
  'reset.showPassword': 'Mostrar palavra-passe',
  'reset.submit': 'Guardar palavra-passe',
  'reset.submitting': 'A guardar…',
  'reset.back': 'Voltar a entrar',
  'reset.invalidTitle': 'Ligação inválida',
  'reset.invalidBody':
    'Esta ligação de recuperação não é válida ou já expirou. Peça uma nova em «Esqueci-me da palavra-passe».',
  'reset.error.invalidToken': 'Esta ligação já não é válida. Peça uma nova recuperação.',
  'reset.error.tooShort': 'A palavra-passe tem de ter pelo menos 12 caracteres.',
  'reset.error.isEmail': 'A palavra-passe não pode ser igual ao seu e-mail.',
  'reset.error.mismatch': 'As duas palavras-passe não coincidem.',
  'reset.error.generic': 'Não foi possível guardar a palavra-passe. Tente novamente.',
  'auth.loading': 'A restaurar a sessão…',
  'totp.submitting': 'A verificar…',
  'totp.error.invalid': 'Código inválido. Verifique o código e tente novamente.',
  'totp.error.locked': 'Demasiadas tentativas falhadas. Tente novamente mais tarde.',

  /* Authenticated password change page */
  'password.title': 'Palavra-passe',
  'password.subtitle': 'Escolha uma nova palavra-passe para a sua conta.',
  'password.current': 'Palavra-passe atual',
  'password.new': 'Nova palavra-passe',
  'password.repeat': 'Repetir nova palavra-passe',
  'password.show': 'Mostrar palavras-passe',
  'password.hint': 'Pelo menos 12 caracteres. Não pode ser igual ao e-mail nem à atual.',
  'password.submit': 'Guardar palavra-passe',
  'password.submitting': 'A guardar…',
  'password.currentWrong': 'A palavra-passe atual está errada.',
  'password.locked': 'Demasiadas tentativas falhadas. Tente novamente mais tarde.',
  'password.tooShort': 'A palavra-passe tem de ter pelo menos 12 caracteres.',
  'password.tooLong': 'A palavra-passe é demasiado longa.',
  'password.isEmail': 'A palavra-passe não pode ser igual ao seu e-mail.',
  'password.unchanged': 'A nova palavra-passe tem de ser diferente da atual.',
  'password.mismatch': 'As duas palavras-passe não coincidem.',
  'password.error': 'Não foi possível guardar a palavra-passe. Tente novamente.',
  'password.changed': 'Palavra-passe alterada.',

  /* Read-only study access explanations */
  'studyAccess.reason.admin': 'A administração só consulta os estudos.',
  'studyAccess.reason.closed': 'O estudo terminou: já não aceita alterações.',
  'studyAccess.reason.role': 'O seu papel não permite esta ação.',

  /* Root error boundary and unknown routes */
  'errorBoundary.title': 'Algo correu mal nesta página.',
  'errorBoundary.reload': 'Recarregar',
  'notFound.title': 'Página não encontrada',
  'notFound.body': 'O endereço que abriu não existe ou já não está disponível.',
  'notFound.back': 'Estudos',
} as const
