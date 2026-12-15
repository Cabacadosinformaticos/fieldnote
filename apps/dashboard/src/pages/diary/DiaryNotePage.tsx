// Route loader for creating (/diario/nova) and viewing/editing (/diario/:noteId) a diary note.

import { Link, useParams, useSearchParams } from 'react-router-dom'
import { diaryErrorMessage, useDiary, useDiaryNote } from '../../api/diary'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import DiaryNoteEditor from '../../components/diary/DiaryNoteEditor'
import { t } from '../../i18n/diary'
import '../../styles/activities.css'
import '../../styles/diary.css'

// Loads tabs and the requested note before mounting DiaryNoteEditor keyed by noteId.
export default function DiaryNotePage() {
  const { studyId = '', noteId } = useParams<{ studyId: string; noteId?: string }>()
  const [searchParams] = useSearchParams()
  const defaultTabId = searchParams.get('tab_id') ?? undefined

  const writeAccess = useStudyWritable(studyId, 'member')
  const diaryQuery = useDiary(studyId, { limit: 1 })
  const noteQuery = useDiaryNote(studyId, noteId)

  const loading = writeAccess.isLoading || diaryQuery.isLoading || Boolean(noteId && noteQuery.isLoading)
  if (loading) {
    return (
      <div className="dy-page">
        <div className="dy-state" aria-busy="true">
          <span>{t('diary.loading')}</span>
        </div>
      </div>
    )
  }

  const error = diaryQuery.error ?? (noteId ? noteQuery.error : null)
  if (error) {
    return (
      <div className="dy-page">
        <Link className="st-link" to={`/estudos/${studyId}/diario`}>
          {t('editor.back')}
        </Link>
        <div className="dy-alert dy-alert-danger" role="alert">
          <span>{diaryErrorMessage(error) || t('editor.notFound')}</span>
        </div>
      </div>
    )
  }

  if (!noteId && !writeAccess.writable) {
    return (
      <div className="dy-page">
        <Link className="st-link" to={`/estudos/${studyId}/diario`}>
          {t('editor.back')}
        </Link>
        <div className="dy-alert dy-alert-info" role="status">
          {studyWriteReasonMessage(writeAccess.reason)}
        </div>
      </div>
    )
  }

  return (
    <DiaryNoteEditor
      key={noteId ?? 'new'}
      studyId={studyId}
      initialNote={noteId ? (noteQuery.data ?? null) : null}
      tabs={diaryQuery.data?.tabs ?? []}
      defaultTabId={defaultTabId}
      writable={writeAccess.writable}
      readOnlyMessage={studyWriteReasonMessage(writeAccess.reason)}
      onReloadCurrent={async () => {
        const result = await noteQuery.refetch()
        return result.data
      }}
    />
  )
}
