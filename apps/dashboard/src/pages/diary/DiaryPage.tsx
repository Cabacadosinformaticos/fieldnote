// Team field diary page (/estudos/:studyId/diario).
// Supports filtering by member/search, per-member tabs (create, rename, delete empty),
// grouped-by-person view when viewing the whole team, and pagination.

import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  diaryErrorMessage,
  useDeleteDiaryTab,
  useDiary,
  useSaveDiaryTab,
  type DiaryNote,
  type DiaryTab,
} from '../../api/diary'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { useStudyRole } from '../../api/studies'
import { useAuth } from '../../auth/useAuth'
import { PencilIcon, PlusIcon, TrashIcon } from '../../components/activities/ActivityIcons'
import { DiaryConfirmDialog } from '../../components/diary/DiaryModal'
import DiaryNoteCard from '../../components/diary/DiaryNoteCard'
import DiaryTabModal from '../../components/diary/DiaryTabModal'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from '../../components/entries/EntryIcons'
import { ExportIcon } from '../../components/icons'
import { t } from '../../i18n/diary'
import '../../styles/activities.css'
import '../../styles/diary.css'

const PAGE_SIZE = 50

// Compute two-letter uppercase initials for a team member group header.
function authorInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return (
    parts
      .slice(0, 2)
      .map((part) => part.charAt(0))
      .join('')
      .toUpperCase() || '?'
  )
}

// Group a page of notes by author while preserving newest-first order inside each group.
function groupNotesByAuthor(notes: DiaryNote[]): {
  key: string
  authorUserId: string | null
  authorName: string
  notes: DiaryNote[]
}[] {
  const map = new Map<
    string,
    { key: string; authorUserId: string | null; authorName: string; notes: DiaryNote[] }
  >()
  for (const note of notes) {
    const authorName = note.author_name ?? t('note.unknownAuthor')
    const key = note.author_user_id ?? `anon:${authorName}`
    const existing = map.get(key)
    if (existing) {
      existing.notes.push(note)
    } else {
      map.set(key, {
        key,
        authorUserId: note.author_user_id,
        authorName,
        notes: [note],
      })
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    a.authorName.localeCompare(b.authorName, 'pt-PT'),
  )
}

// Main team diary workspace: member filter, tabs, search, and note cards.
export default function DiaryPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const { user } = useAuth()
  const writeAccess = useStudyWritable(studyId, 'member')
  const writable = writeAccess.writable
  const access = useStudyRole(studyId)
  const isAdmin = user?.role === 'admin'
  const isPrincipal = !access.isAdmin && access.role === 'principal_investigator'

  const [selectedMember, setSelectedMember] = useState<string>('all')
  const [selectedTabId, setSelectedTabId] = useState<string>('all')
  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [offset, setOffset] = useState(0)

  const [tabModal, setTabModal] = useState<
    { mode: 'create' } | { mode: 'rename'; tab: DiaryTab } | null
  >(null)
  const [deletingTab, setDeletingTab] = useState<DiaryTab | null>(null)
  const [deleteTabError, setDeleteTabError] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
      setOffset(0)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  const authorFilter = selectedMember !== 'all' ? selectedMember : undefined
  const tabFilter =
    selectedMember !== 'all' && selectedTabId !== 'all' ? selectedTabId : undefined

  const diaryQuery = useDiary(studyId, {
    author_user_id: authorFilter,
    tab_id: tabFilter,
    q: debouncedQuery || undefined,
    limit: PAGE_SIZE,
    offset,
  })

  const saveTab = useSaveDiaryTab(studyId)
  const deleteTab = useDeleteDiaryTab(studyId)

  const members = diaryQuery.data?.members ?? []
  const tabs = useMemo(() => diaryQuery.data?.tabs ?? [], [diaryQuery.data?.tabs])
  const notes = useMemo(() => diaryQuery.data?.notes ?? [], [diaryQuery.data?.notes])
  const total = diaryQuery.data?.total ?? 0

  const tabsById = useMemo(() => {
    const map = new Map<string, DiaryTab>()
    for (const tab of tabs) {
      map.set(tab.id, tab)
    }
    return map
  }, [tabs])

  const selectedMemberObj = members.find((member) => member.user_id === selectedMember)
  const memberTabs = useMemo(
    () =>
      selectedMember === 'all'
        ? []
        : tabs.filter((tab) => tab.owner_user_id === selectedMember),
    [selectedMember, tabs],
  )
  const myTabs = useMemo(
    () => tabs.filter((tab) => tab.owner_user_id === user?.id),
    [tabs, user?.id],
  )

  const groupedNotes = useMemo(
    () => (selectedMember === 'all' ? groupNotesByAuthor(notes) : []),
    [notes, selectedMember],
  )

  const hasFilters = Boolean(
    selectedMember !== 'all' || selectedTabId !== 'all' || debouncedQuery || searchInput.trim(),
  )

  const exportParams = new URLSearchParams()
  if (authorFilter) exportParams.set('author_user_id', authorFilter)
  if (tabFilter) exportParams.set('tab_id', tabFilter)
  if (debouncedQuery) exportParams.set('q', debouncedQuery)
  const exportQueryString = exportParams.toString()
  const exportHref = `/estudos/${studyId}/exportar${exportQueryString ? `?${exportQueryString}` : ''}`

  const newNoteTabParam =
    selectedTabId !== 'all' && myTabs.some((tab) => tab.id === selectedTabId)
      ? `?tab_id=${encodeURIComponent(selectedTabId)}`
      : ''

  function selectMember(nextMember: string) {
    setSelectedMember(nextMember)
    setSelectedTabId('all')
    setOffset(0)
  }

  function clearFilters() {
    setSelectedMember('all')
    setSelectedTabId('all')
    setSearchInput('')
    setDebouncedQuery('')
    setOffset(0)
  }

  function openCreateTab() {
    saveTab.reset()
    setTabModal({ mode: 'create' })
  }

  function openRenameTab(tab: DiaryTab) {
    saveTab.reset()
    setTabModal({ mode: 'rename', tab })
  }

  function handleSaveTab(name: string) {
    if (!tabModal) {
      return
    }
    if (tabModal.mode === 'create') {
      const nextPosition =
        myTabs.reduce((max, item) => Math.max(max, item.position), -1) + 1
      const tabId = crypto.randomUUID()
      saveTab.mutate(
        {
          tabId,
          body: {
            name,
            position: nextPosition,
            base_version: null,
          },
        },
        {
          onSuccess: (created) => {
            setTabModal(null)
            if (user?.id) {
              setSelectedMember(user.id)
              setSelectedTabId(created.id)
              setOffset(0)
            }
          },
        },
      )
      return
    }

    const target = tabModal.tab
    saveTab.mutate(
      {
        tabId: target.id,
        body: {
          name,
          position: target.position,
          base_version: target.version,
        },
      },
      {
        onSuccess: () => {
          setTabModal(null)
        },
      },
    )
  }

  async function handleConfirmDeleteTab() {
    if (!deletingTab) {
      return
    }
    setDeleteTabError('')
    try {
      await deleteTab.mutateAsync(deletingTab.id)
      if (selectedTabId === deletingTab.id) {
        setSelectedTabId('all')
        setOffset(0)
      }
      setDeletingTab(null)
    } catch (error) {
      setDeleteTabError(diaryErrorMessage(error))
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1
  const readOnlyReason = !writeAccess.isLoading && !writable ? writeAccess.reason : null

  return (
    <div className="dy-page">
      <header className="dy-header">
        <div className="dy-header-copy">
          <h1 className="dy-title">{t('diary.title')}</h1>
          <p className="dy-subtitle">{t('diary.subtitle')}</p>
        </div>
        <div className="dy-header-actions">
          {!isAdmin ? (
            <Link className="btn" to={exportHref}>
              <ExportIcon width={18} height={18} />
              {t('diary.export')}
            </Link>
          ) : null}
          {writable ? (
            <Link className="btn btn-p" to={`/estudos/${studyId}/diario/nova${newNoteTabParam}`}>
              <PlusIcon width={18} height={18} />
              {t('diary.newNote')}
            </Link>
          ) : null}
        </div>
      </header>

      {readOnlyReason ? (
        <div className="dy-alert dy-alert-info" role="status">
          {studyWriteReasonMessage(readOnlyReason)}
        </div>
      ) : null}

      <section className="dy-toolbar" aria-label={t('diary.title')}>
        <div className="dy-field">
          <label htmlFor="diary-member-select">{t('diary.memberLabel')}</label>
          <select
            id="diary-member-select"
            className="dy-select"
            value={selectedMember}
            onChange={(event) => selectMember(event.target.value)}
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
          <label htmlFor="diary-search-input">{t('diary.searchLabel')}</label>
          <div className="dy-search-wrap">
            <SearchIcon className="dy-search-icon" width={18} height={18} />
            <input
              id="diary-search-input"
              className="dy-input dy-search-input"
              type="search"
              placeholder={t('diary.searchPlaceholder')}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
          </div>
        </div>
      </section>

      {selectedMember !== 'all' || writable ? (
        <div className="dy-tabs-bar">
          {selectedMember !== 'all' ? (
            <div
              className="dy-tabs"
              role="tablist"
              aria-label={t('diary.tabsLabel', {
                name: selectedMemberObj?.name ?? '',
              })}
            >
              <div className={`dy-tab-group${selectedTabId === 'all' ? ' is-active' : ''}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedTabId === 'all'}
                  className="dy-tab-btn"
                  onClick={() => {
                    setSelectedTabId('all')
                    setOffset(0)
                  }}
                >
                  {t('diary.tabAll')}
                </button>
              </div>

              {memberTabs.map((tab) => {
                const active = selectedTabId === tab.id
                const canManageTab =
                  writable &&
                  (tab.owner_user_id === user?.id ||
                    (tab.owner_user_id === null && isPrincipal))
                return (
                  <div
                    key={tab.id}
                    className={`dy-tab-group${active ? ' is-active' : ''}`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className="dy-tab-btn"
                      onClick={() => {
                        setSelectedTabId(tab.id)
                        setOffset(0)
                      }}
                    >
                      {tab.name}
                    </button>
                    {canManageTab ? (
                      <>
                        <button
                          type="button"
                          className="dy-tab-action"
                          aria-label={t('diary.tabRename', { name: tab.name })}
                          title={t('diary.tabRename', { name: tab.name })}
                          onClick={() => openRenameTab(tab)}
                        >
                          <PencilIcon width={14} height={14} />
                        </button>
                        <button
                          type="button"
                          className="dy-tab-action dy-tab-action-danger"
                          aria-label={t('diary.tabDelete', { name: tab.name })}
                          title={t('diary.tabDelete', { name: tab.name })}
                          onClick={() => {
                            setDeleteTabError('')
                            setDeletingTab(tab)
                          }}
                        >
                          <TrashIcon width={14} height={14} />
                        </button>
                      </>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : (
            <span />
          )}

          {writable ? (
            <button type="button" className="dy-tab-add" onClick={openCreateTab}>
              <PlusIcon width={16} height={16} />
              {t('diary.tabAdd')}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="dy-count-row">
        <p className="dy-count" aria-live="polite">
          {total === 1 ? t('diary.countOne') : t('diary.countMany', { count: total })}
        </p>
      </div>

      {diaryQuery.isLoading ? (
        <div className="dy-state" aria-busy="true">
          <span>{t('diary.loading')}</span>
        </div>
      ) : null}

      {diaryQuery.error ? (
        <div className="dy-alert dy-alert-danger" role="alert">
          <span>{diaryErrorMessage(diaryQuery.error)}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void diaryQuery.refetch()}
          >
            {t('diary.retry')}
          </button>
        </div>
      ) : null}

      {!diaryQuery.isLoading && !diaryQuery.error && notes.length === 0 ? (
        <div className="dy-state dy-state-empty">
          <p>{hasFilters ? t('diary.emptyFiltered') : t('diary.empty')}</p>
          {hasFilters ? (
            <button type="button" className="btn btn-sm" onClick={clearFilters}>
              {t('diary.clearFilters')}
            </button>
          ) : null}
        </div>
      ) : null}

      {!diaryQuery.isLoading && !diaryQuery.error && notes.length > 0 ? (
        selectedMember === 'all' ? (
          <div className="dy-groups">
            {groupedNotes.map((group) => (
              <section className="dy-group" key={group.key} aria-label={group.authorName}>
                <header className="dy-group-header">
                  <div className="dy-group-author">
                    <span className="dy-avatar" aria-hidden="true">
                      {authorInitials(group.authorName)}
                    </span>
                    <h2 className="dy-group-name">{group.authorName}</h2>
                    <span className="pill ne">
                      {group.notes.length === 1
                        ? t('diary.groupCountOne')
                        : t('diary.groupCountMany', { count: group.notes.length })}
                    </span>
                  </div>
                  {group.authorUserId ? (
                    <button
                      type="button"
                      className="dy-group-link"
                      onClick={() => selectMember(group.authorUserId as string)}
                    >
                      {t('diary.tabsLabel', { name: group.authorName })}
                    </button>
                  ) : null}
                </header>
                <div className="dy-note-grid">
                  {group.notes.map((note) => (
                    <DiaryNoteCard
                      key={note.id}
                      studyId={studyId}
                      note={note}
                      tabName={tabsById.get(note.tab_id)?.name}
                      showAuthor={false}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="dy-note-grid">
            {notes.map((note) => (
              <DiaryNoteCard
                key={note.id}
                studyId={studyId}
                note={note}
                tabName={tabsById.get(note.tab_id)?.name}
                showAuthor
              />
            ))}
          </div>
        )
      ) : null}

      {total > PAGE_SIZE ? (
        <nav className="dy-pagination" aria-label={t('diary.page', { page: currentPage, pages: totalPages })}>
          <button
            type="button"
            className="btn btn-sm"
            aria-label={t('diary.prevPage')}
            disabled={offset === 0 || diaryQuery.isFetching}
            onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
          >
            <ChevronLeftIcon width={16} height={16} />
            {t('diary.prevPage')}
          </button>
          <span className="dy-muted">
            {t('diary.page', { page: currentPage, pages: totalPages })}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            aria-label={t('diary.nextPage')}
            disabled={offset + notes.length >= total || diaryQuery.isFetching}
            onClick={() => setOffset((current) => current + PAGE_SIZE)}
          >
            {t('diary.nextPage')}
            <ChevronRightIcon width={16} height={16} />
          </button>
        </nav>
      ) : null}

      {tabModal ? (
        <DiaryTabModal
          mode={tabModal.mode}
          initialName={tabModal.mode === 'rename' ? tabModal.tab.name : ''}
          saving={saveTab.isPending}
          error={saveTab.error}
          onClose={() => setTabModal(null)}
          onSubmit={handleSaveTab}
        />
      ) : null}

      {deletingTab ? (
        <DiaryConfirmDialog
          title={t('diary.tabDeleteTitle')}
          confirmLabel={deleteTab.isPending ? t('diary.tabDeleting') : t('diary.tabDeleteConfirmAction')}
          tone="danger"
          submitting={deleteTab.isPending}
          error={deleteTabError}
          onClose={() => {
            setDeletingTab(null)
            setDeleteTabError('')
          }}
          onConfirm={() => void handleConfirmDeleteTab()}
        >
          {t('diary.tabDeleteConfirm', { name: deletingTab.name })}
        </DiaryConfirmDialog>
      ) : null}
    </div>
  )
}
