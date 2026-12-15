// Team field diary export page (/estudos/:studyId/exportar for team studies).
// Downloads filtered diary notes as JSON (with signed media URLs and marks) or CSV.

import { useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { diaryErrorMessage, downloadDiaryExport, useDiary } from '../../api/diary'
import { ExportIcon } from '../../components/icons'
import { t } from '../../i18n/diary'
import '../../styles/diary.css'

// Export view for team studies; preserves filters forwarded from Diário via URL params.
export default function DiaryExportPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const [searchParams] = useSearchParams()

  const [authorUserId, setAuthorUserId] = useState(
    () => searchParams.get('author_user_id') ?? 'all',
  )
  const [tabId, setTabId] = useState(() => searchParams.get('tab_id') ?? 'all')
  const [q, setQ] = useState(() => searchParams.get('q') ?? '')
  const [downloading, setDownloading] = useState<'json' | 'csv' | null>(null)
  const [downloadedFile, setDownloadedFile] = useState('')
  const [exportError, setExportError] = useState('')

  const effectiveAuthor = authorUserId !== 'all' ? authorUserId : undefined
  const effectiveTab = authorUserId !== 'all' && tabId !== 'all' ? tabId : undefined
  const effectiveQuery = q.trim() || undefined

  const diaryQuery = useDiary(studyId, {
    author_user_id: effectiveAuthor,
    tab_id: effectiveTab,
    q: effectiveQuery,
    limit: 1,
    offset: 0,
  })

  const members = diaryQuery.data?.members ?? []
  const tabs = useMemo(() => diaryQuery.data?.tabs ?? [], [diaryQuery.data?.tabs])
  const memberTabs = useMemo(
    () =>
      authorUserId === 'all'
        ? []
        : tabs.filter((tab) => tab.owner_user_id === authorUserId),
    [authorUserId, tabs],
  )
  const total = diaryQuery.data?.total ?? 0

  async function runDownload(format: 'json' | 'csv') {
    setDownloading(format)
    setDownloadedFile('')
    setExportError('')
    try {
      const filename = await downloadDiaryExport(studyId, format, {
        author_user_id: effectiveAuthor,
        tab_id: effectiveTab,
        q: effectiveQuery,
      })
      setDownloadedFile(filename)
    } catch (error) {
      setExportError(diaryErrorMessage(error))
    } finally {
      setDownloading(null)
    }
  }

  return (
    <div className="dy-page">
      <header className="dy-header">
        <div className="dy-header-copy">
          <h1 className="dy-title">{t('export.title')}</h1>
          <p className="dy-subtitle">{t('export.subtitle')}</p>
        </div>
      </header>

      <section className="card" aria-label={t('export.filtersTitle')}>
        <div>
          <h2 className="h2">{t('export.filtersTitle')}</h2>
          <p className="sub">{t('export.filtersHint')}</p>
        </div>

        <div className="dy-editor-grid">
          <div className="dy-field">
            <label htmlFor="diary-export-member">{t('export.filter.member')}</label>
            <select
              id="diary-export-member"
              className="dy-select"
              value={authorUserId}
              onChange={(event) => {
                setAuthorUserId(event.target.value)
                setTabId('all')
              }}
            >
              <option value="all">{t('diary.memberAll')}</option>
              {members.map((member) => (
                <option key={member.user_id} value={member.user_id}>
                  {member.name}
                </option>
              ))}
            </select>
          </div>

          <div className="dy-field">
            <label htmlFor="diary-export-tab">{t('export.filter.tab')}</label>
            <select
              id="diary-export-tab"
              className="dy-select"
              value={tabId}
              disabled={authorUserId === 'all'}
              onChange={(event) => setTabId(event.target.value)}
            >
              <option value="all">{t('export.filter.tabAll')}</option>
              {memberTabs.map((tab) => (
                <option key={tab.id} value={tab.id}>
                  {tab.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="dy-field">
          <label htmlFor="diary-export-q">{t('export.filter.search')}</label>
          <input
            id="diary-export-q"
            className="dy-input"
            type="search"
            placeholder={t('export.filter.searchPlaceholder')}
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        </div>

        <p className="dy-count" aria-live="polite">
          {diaryQuery.isLoading
            ? t('diary.loading')
            : total === 1
              ? t('export.countOne')
              : t('export.countMany', { count: total })}
        </p>
      </section>

      {downloadedFile ? (
        <div className="dy-alert dy-alert-success" role="status">
          {t('export.success', { file: downloadedFile })}
        </div>
      ) : null}

      {exportError ? (
        <div className="dy-alert dy-alert-danger" role="alert">
          {exportError}
        </div>
      ) : null}

      <div className="dy-export-grid">
        <section className="card dy-export-card">
          <div>
            <h2 className="h2">{t('export.jsonTitle')}</h2>
            <p className="sub">{t('export.jsonDesc')}</p>
          </div>
          <div>
            <button
              type="button"
              className="btn btn-p"
              disabled={downloading !== null}
              onClick={() => void runDownload('json')}
            >
              <ExportIcon width={18} height={18} />
              {downloading === 'json' ? t('export.downloading') : t('export.jsonButton')}
            </button>
          </div>
        </section>

        <section className="card dy-export-card">
          <div>
            <h2 className="h2">{t('export.csvTitle')}</h2>
            <p className="sub">{t('export.csvDesc')}</p>
          </div>
          <div>
            <button
              type="button"
              className="btn btn-dk"
              disabled={downloading !== null}
              onClick={() => void runDownload('csv')}
            >
              <ExportIcon width={18} height={18} />
              {downloading === 'csv' ? t('export.downloading') : t('export.csvButton')}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
