// Top-level router for the researcher and admin web portal.
// Public auth pages sit outside RequireAuth; researcher and admin trees are split by role guards.
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { useStudy } from './api/studies'
import RequireAuth from './auth/RequireAuth'
import { useAuth } from './auth/useAuth'
import TotpEnrolPage from './auth/TotpEnrolPage'
import TotpPage from './auth/TotpPage'
import AppLayout from './layout/AppLayout'
import ChangePasswordPage from './pages/account/ChangePasswordPage'
import ActivitiesListPage from './pages/activities/ActivitiesListPage'
import ActivityEditPage from './pages/activities/ActivityEditPage'
import StudySettingsPage from './pages/activities/StudySettingsPage'
import AdminAccountNewPage from './pages/admin/AdminAccountNewPage'
import AdminAccountsPage from './pages/admin/AdminAccountsPage'
import AdminAuditPage from './pages/admin/AdminAuditPage'
import AdminErasurePage from './pages/admin/AdminErasurePage'
import AdminPoolPage from './pages/admin/AdminPoolPage'
import AdminStudiesPage from './pages/admin/AdminStudiesPage'
import EntriesPage from './pages/entries/EntriesPage'
import EntriesTimelinePage from './pages/entries/EntriesTimelinePage'
import ExportPage from './pages/entries/ExportPage'
import DiaryNotePage from './pages/diary/DiaryNotePage'
import DiaryPage from './pages/diary/DiaryPage'
import TeamDevicesPage from './pages/diary/TeamDevicesPage'
import FieldNotesPage from './pages/fieldnotes/FieldNotesPage'
import FieldNoteEditPage from './pages/fieldnotes/FieldNoteEditPage'
import InviteCodeNewPage from './pages/participants/InviteCodeNewPage'
import NotFoundPage from './pages/NotFoundPage'
import InviteCodesPage from './pages/participants/InviteCodesPage'
import ParticipantAddPage from './pages/participants/ParticipantAddPage'
import ParticipantDetailPage from './pages/participants/ParticipantDetailPage'
import ParticipantsPage from './pages/participants/ParticipantsPage'
import PosterPage from './pages/participants/PosterPage'
import RecruitPage from './pages/participants/RecruitPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import SignInPage from './pages/SignInPage'
import StudiesListPage from './pages/studies/StudiesListPage'
import StudyNewPage from './pages/studies/StudyNewPage'
import StudyOverviewPage from './pages/studies/StudyOverviewPage'
import StudyPlanPage from './pages/studies/StudyPlanPage'

// Landing route that resolves "/" (and unknown paths via "*") to the right home screen per role.
function HomeRedirect() {
  const { status, user, sessionLost } = useAuth()

  // Wait until AuthProvider finishes the initial /auth/refresh check before redirecting.
  if (status === 'loading') {
    return null
  }
  // se já não está a carregar e não há utilizador, manda para /entrar com o aviso de sessão
  if (status === 'anonymous' || !user) {
    return (
      <Navigate
        to="/entrar"
        replace
        state={sessionLost ? { sessionLost: true } : undefined}
      />
    )
  }
  return <Navigate to={user.role === 'admin' ? '/admin/contas' : '/estudos'} replace />
}

// Redirects /estudos/:studyId to Diário for team studies or Visão geral for participants studies.
function StudyIndexRedirect() {
  const { studyId } = useParams<{ studyId: string }>()
  const studyQuery = useStudy(studyId)
  if (studyQuery.isLoading) {
    return null
  }
  const target = studyQuery.data?.kind === 'team' ? 'diario' : 'visao-geral'
  return <Navigate to={target} replace />
}

// Main route table; nested layouts keep the sidebar mounted while switching study sub-pages.
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomeRedirect />} />
      <Route path="/entrar" element={<SignInPage />} />
      <Route path="/entrar/codigo" element={<TotpPage />} />
      <Route path="/entrar/ativar" element={<TotpEnrolPage />} />
      <Route path="/recuperar" element={<ResetPasswordPage />} />

      <Route element={<RequireAuth />}>
        <Route path="/conta" element={<AppLayout />}>
          <Route path="palavra-passe" element={<ChangePasswordPage />} />
        </Route>

        <Route element={<RequireAuth researcher />}>
          <Route path="/estudos" element={<AppLayout />}>
            <Route index element={<StudiesListPage />} />
            <Route path="novo" element={<StudyNewPage />} />
          </Route>
        </Route>

        <Route element={<RequireAuth researcher />}>
          <Route path="/caderno" element={<AppLayout />}>
            <Route index element={<FieldNotesPage />} />
            <Route path="nova" element={<FieldNoteEditPage />} />
            <Route path=":noteId" element={<FieldNoteEditPage />} />
          </Route>
        </Route>

        <Route path="/estudos/:studyId" element={<AppLayout />}>
          <Route index element={<StudyIndexRedirect />} />
          <Route path="diario" element={<DiaryPage />} />
          <Route path="diario/nova" element={<DiaryNotePage />} />
          <Route path="diario/:noteId" element={<DiaryNotePage />} />
          <Route path="telemoveis" element={<TeamDevicesPage />} />
          <Route path="visao-geral" element={<StudyOverviewPage />} />
          <Route path="plano" element={<StudyPlanPage />} />
          <Route path="atividades" element={<ActivitiesListPage />} />
          <Route path="atividades/nova" element={<ActivityEditPage />} />
          <Route path="atividades/:activityId" element={<ActivityEditPage />} />
          <Route path="participantes" element={<ParticipantsPage />} />
          <Route path="participantes/adicionar" element={<ParticipantAddPage />} />
          <Route path="participantes/codigos" element={<InviteCodesPage />} />
          <Route path="participantes/codigos/novo" element={<InviteCodeNewPage />} />
          <Route path="participantes/codigos/cartaz" element={<PosterPage />} />
          <Route path="participantes/convidar" element={<RecruitPage />} />
          <Route path="participantes/:participantId" element={<ParticipantDetailPage />} />
          <Route path="registos" element={<EntriesPage />} />
          <Route path="registos/linha-do-tempo" element={<EntriesTimelinePage />} />
          <Route path="exportar" element={<ExportPage />} />
          <Route path="definicoes" element={<StudySettingsPage />} />
        </Route>

        <Route element={<RequireAuth admin />}>
          <Route path="/admin" element={<AppLayout />}>
            <Route index element={<Navigate to="contas" replace />} />
            <Route path="contas" element={<AdminAccountsPage />} />
            <Route path="contas/nova" element={<AdminAccountNewPage />} />
            <Route path="estudos" element={<AdminStudiesPage />} />
            <Route path="bolsa-de-voluntarios" element={<AdminPoolPage />} />
            <Route path="auditoria" element={<AdminAuditPage />} />
            <Route path="pedidos-de-apagamento" element={<AdminErasurePage />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
