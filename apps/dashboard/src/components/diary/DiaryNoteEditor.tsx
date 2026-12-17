// Create/edit/read-only view for a team diary note with media uploads, lightbox,
// conversation mark seeking, and optimistic concurrency conflict resolution.

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  DiaryApiError,
  diaryErrorMessage,
  uploadDiaryMedia,
  useDeleteDiaryNote,
  useSaveDiaryNote,
  type DiaryMark,
  type DiaryMedia,
  type DiaryNote,
  type DiaryTab,
} from '../../api/diary'
import { useAuth } from '../../auth/useAuth'
import { t } from '../../i18n/diary'
import { XIcon } from '../activities/ActivityIcons'
import { weatherDescription } from '../entries/weatherCodes'
import { WeatherIcon } from './DiaryIcons'
import { DiaryConfirmDialog } from './DiaryModal'

type NewMediaFile = {
  key: string
  file: File
  previewUrl: string
  mediaObjectId?: string
  state: 'ready' | 'uploading' | 'uploaded' | 'failed'
}

type Props = {
  studyId: string
  initialNote: DiaryNote | null
  tabs: DiaryTab[]
  defaultTabId?: string
  writable: boolean
  readOnlyMessage?: string
  onReloadCurrent?: () => Promise<DiaryNote | undefined>
}

const numberFormat = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 })

// Format a Date for an HTML datetime-local input in the browser's local timezone.
function localDateTime(value = new Date()): string {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

// Format millisecond offset as mm:ss below one hour, or h:mm:ss when it reaches an hour.
function formatOffsetMs(offsetMs: number): string {
  const safeMs = Number.isFinite(offsetMs) && offsetMs > 0 ? Math.floor(offsetMs) : 0
  const totalSeconds = Math.floor(safeMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

// Format taken_at timestamp for display in header metadata.
function formatFullStamp(iso: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))
}

// Render Open-Meteo weather snapshot when available, falling back cleanly for other JSON shapes.
function formatWeatherSummary(weather: Record<string, unknown>): {
  line: string
  isOpenMeteo: boolean
} {
  const temp = weather.temperature_c
  const precip = weather.precipitation_mm
  const wind = weather.wind_kmh
  const code = weather.weather_code
  if (
    typeof temp === 'number' &&
    typeof precip === 'number' &&
    typeof wind === 'number' &&
    typeof code === 'number'
  ) {
    const precipitationText =
      precip === 0
        ? t('editor.weather.noPrecipitation')
        : t('editor.weather.precipitation', { value: numberFormat.format(precip) })
    return {
      line: t('editor.weather.line', {
        temperature: numberFormat.format(temp),
        precipitation: precipitationText,
        wind: numberFormat.format(wind),
        condition: weatherDescription(code),
      }),
      isOpenMeteo: true,
    }
  }
  const summary = Object.entries(weather)
    .filter(([, value]) => value !== null && value !== undefined && typeof value !== 'object')
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(' · ')
  return { line: summary || t('editor.weather.raw'), isOpenMeteo: false }
}

// Main diary note editor and detail view.
export default function DiaryNoteEditor({
  studyId,
  initialNote,
  tabs,
  defaultTabId,
  writable,
  readOnlyMessage,
  onReloadCurrent,
}: Props) {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const isNew = !initialNote

  // Keep a mutable client-generated UUID so staged uploads attach to this note before saving.
  const [noteId] = useState(() => initialNote?.id ?? crypto.randomUUID())
  const [version, setVersion] = useState<number | null>(initialNote?.version ?? null)
  const [authorUserId, setAuthorUserId] = useState<string | null>(
    initialNote?.author_user_id ?? user?.id ?? null,
  )

  // Tabs available for this note: backend requires tab_id to belong to the note's author.
  const authorTabs = tabs.filter((tab) =>
    authorUserId ? tab.owner_user_id === authorUserId : tab.id === initialNote?.tab_id,
  )
  const myTabs = tabs.filter((tab) => tab.owner_user_id === user?.id)

  const initialTabId = (() => {
    if (initialNote) {
      return initialNote.tab_id
    }
    if (defaultTabId && myTabs.some((tab) => tab.id === defaultTabId)) {
      return defaultTabId
    }
    return myTabs[0]?.id ?? ''
  })()

  const [tabId, setTabId] = useState(initialTabId)
  const [title, setTitle] = useState(initialNote?.title ?? '')
  const [body, setBody] = useState(initialNote?.body ?? '')
  const [takenAt, setTakenAt] = useState(() =>
    initialNote ? localDateTime(new Date(initialNote.taken_at)) : localDateTime(),
  )
  const [latInput, setLatInput] = useState(() =>
    initialNote?.latitude !== null && initialNote?.latitude !== undefined
      ? String(initialNote.latitude)
      : '',
  )
  const [lonInput, setLonInput] = useState(() =>
    initialNote?.longitude !== null && initialNote?.longitude !== undefined
      ? String(initialNote.longitude)
      : '',
  )
  const [accuracyM, setAccuracyM] = useState<number | null>(initialNote?.accuracy_m ?? null)
  const [weather, setWeather] = useState<Record<string, unknown> | null>(
    initialNote?.weather ?? null,
  )
  const [marks, setMarks] = useState<DiaryMark[]>(initialNote?.marks ?? [])
  const [existingMedia, setExistingMedia] = useState<DiaryMedia[]>(initialNote?.media ?? [])
  const [newMedia, setNewMedia] = useState<NewMediaFile[]>([])
  const [uploadsRunning, setUploadsRunning] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [savingCopy, setSavingCopy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [savedNotice, setSavedNotice] = useState(
    () => Boolean((location.state as { diaryNoteSaved?: boolean } | null)?.diaryNoteSaved),
  )
  const [confirmReload, setConfirmReload] = useState(false)
  const [pendingLeave, setPendingLeave] = useState<
    { kind: 'link'; to: string } | { kind: 'back' } | null
  >(null)

  const saveNote = useSaveDiaryNote(studyId)
  const deleteNote = useDeleteDiaryNote(studyId)
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({})
  const filesRef = useRef(newMedia)
  const dirtyRef = useRef(dirty)
  const guardPushedRef = useRef(false)
  const allowLeaveRef = useRef(false)

  useEffect(() => {
    filesRef.current = newMedia
  }, [newMedia])

  // Clear the save confirmation as soon as the researcher edits again.
  useEffect(() => {
    if (dirty) {
      setSavedNotice(false)
    }
  }, [dirty])

  // Warn before closing tab if there are unsaved changes.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty])

  // Keep a duplicate history entry while dirty so browser Back can be intercepted, and
  // drop it again once the note is saved cleanly.
  useEffect(() => {
    dirtyRef.current = dirty
    if (!dirty && guardPushedRef.current && !allowLeaveRef.current) {
      guardPushedRef.current = false
      window.history.back()
    }
  }, [dirty])

  useEffect(() => {
    if (dirty && !guardPushedRef.current) {
      window.history.pushState(
        { ...(window.history.state ?? {}), __diaryUnsavedGuard: true },
        '',
        window.location.href,
      )
      guardPushedRef.current = true
    }
  }, [dirty])

  // Intercept browser Back/Forward while there are unsaved changes.
  useEffect(() => {
    function handlePopState() {
      if (!dirtyRef.current || allowLeaveRef.current) {
        return
      }
      setPendingLeave({ kind: 'back' })
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  // Intercept in-app link clicks (sidebar, back link, cancel link) while dirty; useBlocker is
  // unavailable because the portal uses the declarative BrowserRouter.
  useEffect(() => {
    if (!dirty) {
      return
    }
    function handleClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      const target = event.target as Element | null
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!anchor) {
        return
      }
      if (anchor.target && anchor.target !== '_self') {
        return
      }
      if (anchor.hasAttribute('download')) {
        return
      }
      const hrefAttr = anchor.getAttribute('href')
      if (!hrefAttr || hrefAttr.startsWith('#') || /^(mailto|tel):/i.test(hrefAttr)) {
        return
      }
      const url = new URL(anchor.href, window.location.href)
      if (url.origin !== window.location.origin) {
        return
      }
      const next = `${url.pathname}${url.search}${url.hash}`
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
      if (next === current) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setPendingLeave({ kind: 'link', to: next })
    }
    document.addEventListener('click', handleClick, true)
    return () => document.removeEventListener('click', handleClick, true)
  }, [dirty])

  // Revoke staged blob URLs when leaving the editor.
  useEffect(
    () => () => {
      for (const item of filesRef.current) {
        URL.revokeObjectURL(item.previewUrl)
      }
    },
    [],
  )

  // Close image lightbox on Escape.
  useEffect(() => {
    if (!lightboxUrl) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLightboxUrl(null)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [lightboxUrl])

  function applyLoadedNote(fresh: DiaryNote) {
    for (const item of filesRef.current) {
      URL.revokeObjectURL(item.previewUrl)
    }
    setVersion(fresh.version)
    setAuthorUserId(fresh.author_user_id)
    setTabId(fresh.tab_id)
    setTitle(fresh.title)
    setBody(fresh.body)
    setTakenAt(localDateTime(new Date(fresh.taken_at)))
    setLatInput(
      fresh.latitude !== null && fresh.latitude !== undefined ? String(fresh.latitude) : '',
    )
    setLonInput(
      fresh.longitude !== null && fresh.longitude !== undefined ? String(fresh.longitude) : '',
    )
    setAccuracyM(fresh.accuracy_m)
    setWeather(fresh.weather ?? null)
    setMarks(fresh.marks ?? [])
    setExistingMedia(fresh.media ?? [])
    setNewMedia([])
    setConflict(false)
    setErrorMessage('')
    setDirty(false)
  }

  function addFiles(files: FileList | null) {
    if (!files?.length) {
      return
    }
    const added: NewMediaFile[] = Array.from(files).map((file) => ({
      key: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      state: 'ready',
    }))
    setNewMedia((current) => [...current, ...added])
    setDirty(true)
    setErrorMessage('')
  }

  function removeNewFile(key: string) {
    setNewMedia((current) => {
      const removed = current.find((item) => item.key === key)
      if (removed) {
        URL.revokeObjectURL(removed.previewUrl)
      }
      return current.filter((item) => item.key !== key)
    })
    setDirty(true)
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    addFiles(event.currentTarget.files)
    event.currentTarget.value = ''
  }

  async function uploadOne(targetNoteId: string, key: string): Promise<string> {
    const item = filesRef.current.find((candidate) => candidate.key === key)
    if (!item) {
      throw new Error('The selected file is no longer available.')
    }
    if (item.mediaObjectId && targetNoteId === noteId) {
      return item.mediaObjectId
    }
    setUploadsRunning(true)
    setErrorMessage('')
    setNewMedia((current) =>
      current.map((candidate) =>
        candidate.key === key ? { ...candidate, state: 'uploading' } : candidate,
      ),
    )
    try {
      const mediaObjectId = await uploadDiaryMedia(studyId, targetNoteId, item.file)
      setNewMedia((current) =>
        current.map((candidate) =>
          candidate.key === key
            ? {
                ...candidate,
                mediaObjectId: targetNoteId === noteId ? mediaObjectId : candidate.mediaObjectId,
                state: 'uploaded',
              }
            : candidate,
        ),
      )
      return mediaObjectId
    } catch (error) {
      setNewMedia((current) =>
        current.map((candidate) =>
          candidate.key === key ? { ...candidate, state: 'failed' } : candidate,
        ),
      )
      setErrorMessage(diaryErrorMessage(error))
      throw error
    } finally {
      setUploadsRunning(false)
    }
  }

  function parseCoordinates():
    | { ok: true; latitude: number | null; longitude: number | null }
    | { ok: false; message: string } {
    const latStr = latInput.trim()
    const lonStr = lonInput.trim()
    if (!latStr && !lonStr) {
      return { ok: true, latitude: null, longitude: null }
    }
    if (!latStr || !lonStr) {
      return { ok: false, message: t('editor.location.invalidPair') }
    }
    const latitude = Number(latStr.replace(',', '.'))
    const longitude = Number(lonStr.replace(',', '.'))
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return { ok: false, message: t('editor.location.invalidRange') }
    }
    return { ok: true, latitude, longitude }
  }

  function clearLocation() {
    setLatInput('')
    setLonInput('')
    setAccuracyM(null)
    setWeather(null)
    setDirty(true)
  }

  function useBrowserLocation() {
    setErrorMessage('')
    if (!navigator.geolocation) {
      setErrorMessage(t('editor.location.unavailable'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLatInput(position.coords.latitude.toFixed(6))
        setLonInput(position.coords.longitude.toFixed(6))
        setAccuracyM(position.coords.accuracy ?? null)
        setWeather(null)
        setDirty(true)
      },
      () => setErrorMessage(t('editor.location.unavailable')),
    )
  }

  function seekAudio(mark: DiaryMark) {
    const firstAudioId = existingMedia.find((item) => item.mime_type.startsWith('audio/'))?.id
    const element =
      (mark.media_id ? audioRefs.current[mark.media_id] : null) ??
      (firstAudioId ? audioRefs.current[firstAudioId] : null)
    if (!element) {
      return
    }
    element.currentTime = Math.max(0, mark.offset_ms / 1000)
    void element.play().catch(() => undefined)
  }

  function updateMarkText(index: number, nextText: string) {
    setMarks((current) =>
      current.map((item, position) => (position === index ? { ...item, text: nextText } : item)),
    )
    setDirty(true)
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!writable) {
      return
    }
    setErrorMessage('')
    setConflict(false)

    const effectiveTabId = tabId || authorTabs[0]?.id || myTabs[0]?.id || ''
    if (!effectiveTabId) {
      setErrorMessage(t('editor.invalidTab'))
      return
    }
    if (!takenAt || Number.isNaN(new Date(takenAt).getTime())) {
      setErrorMessage(t('editor.invalidDate'))
      return
    }
    const coords = parseCoordinates()
    if (coords.ok === false) {
      setErrorMessage(coords.message)
      return
    }

    try {
      const uploadedIds: string[] = []
      for (const item of newMedia) {
        uploadedIds.push(item.mediaObjectId ?? (await uploadOne(noteId, item.key)))
      }
      const mediaIds = [...existingMedia.map((item) => item.id), ...uploadedIds]
      const saved = await saveNote.mutateAsync({
        noteId,
        body: {
          tab_id: effectiveTabId,
          kind: initialNote?.kind ?? 'note',
          title: title.trim(),
          body,
          taken_at: new Date(takenAt).toISOString(),
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy_m: coords.latitude === null ? null : accuracyM,
          weather,
          marks,
          media_ids: mediaIds,
          base_version: isNew ? null : version,
        },
      })
      if (isNew) {
        guardPushedRef.current = false
        setDirty(false)
        navigate(`/estudos/${studyId}/diario/${saved.id}`, {
          replace: true,
          state: { diaryNoteSaved: true },
        })
      } else {
        applyLoadedNote(saved)
        setSavedNotice(true)
      }
    } catch (error) {
      if (error instanceof DiaryApiError && error.code === 'diary_conflict') {
        setConflict(true)
        setErrorMessage('')
        return
      }
      setErrorMessage(diaryErrorMessage(error))
    }
  }

  async function handleReloadCurrent() {
    if (!onReloadCurrent) {
      return
    }
    setReloading(true)
    setErrorMessage('')
    try {
      const fresh = await onReloadCurrent()
      if (fresh) {
        applyLoadedNote(fresh)
      }
    } catch (error) {
      setErrorMessage(diaryErrorMessage(error))
    } finally {
      setReloading(false)
    }
  }

  async function handleSaveAsNewNote() {
    if (!writable) {
      return
    }
    setSavingCopy(true)
    setErrorMessage('')
    const copyId = crypto.randomUUID()
    const ownTabId = myTabs.some((tab) => tab.id === tabId) ? tabId : myTabs[0]?.id ?? ''
    if (!ownTabId) {
      setErrorMessage(t('editor.invalidTab'))
      setSavingCopy(false)
      return
    }
    if (!takenAt || Number.isNaN(new Date(takenAt).getTime())) {
      setErrorMessage(t('editor.invalidDate'))
      setSavingCopy(false)
      return
    }
    const coords = parseCoordinates()
    if (coords.ok === false) {
      setErrorMessage(coords.message)
      setSavingCopy(false)
      return
    }

    try {
      const uploadedForCopy: string[] = []
      for (const item of newMedia) {
        uploadedForCopy.push(await uploadOne(copyId, item.key))
      }
      const saved = await saveNote.mutateAsync({
        noteId: copyId,
        body: {
          tab_id: ownTabId,
          kind: initialNote?.kind ?? 'note',
          title: title.trim(),
          body,
          taken_at: new Date(takenAt).toISOString(),
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy_m: coords.latitude === null ? null : accuracyM,
          weather,
          marks,
          media_ids: uploadedForCopy,
          base_version: null,
        },
      })
      guardPushedRef.current = false
      setDirty(false)
      setConflict(false)
      navigate(`/estudos/${studyId}/diario/${saved.id}`, {
        replace: true,
        state: { diaryNoteSaved: true },
      })
    } catch (error) {
      setErrorMessage(diaryErrorMessage(error))
    } finally {
      setSavingCopy(false)
    }
  }

  async function handleDelete() {
    if (!initialNote || !writable) {
      return
    }
    setDeleteError('')
    try {
      await deleteNote.mutateAsync(initialNote.id)
      setConfirmDelete(false)
      allowLeaveRef.current = true
      guardPushedRef.current = false
      setDirty(false)
      navigate(`/estudos/${studyId}/diario`, { replace: true })
    } catch (error) {
      setDeleteError(diaryErrorMessage(error))
    }
  }

  const audioAttachments = existingMedia.filter((item) => item.mime_type.startsWith('audio/'))
  const hasPlayableAudio = audioAttachments.some((item) => Boolean(item.url))
  const isConversation = initialNote?.kind === 'conversation' || marks.length > 0
  const weatherSummary = weather ? formatWeatherSummary(weather) : null
  const hasCoordinates = latInput.trim() !== '' && lonInput.trim() !== ''
  const editedByOther = Boolean(
    initialNote?.updated_by_name &&
      (initialNote.updated_by_user_id !== initialNote.author_user_id ||
        initialNote.updated_by_name !== initialNote.author_name),
  )

  return (
    <div className="dy-page">
      <header className="dy-header">
        <div className="dy-header-copy">
          <Link className="st-link" to={`/estudos/${studyId}/diario`}>
            {t('editor.back')}
          </Link>
          <div className="dy-note-badges">
            <h1 className="dy-title">
              {isNew
                ? t('editor.newTitle')
                : writable
                  ? title || t('editor.editTitle')
                  : title || t('editor.readOnlyTitle')}
            </h1>
            {isConversation ? (
              <span className="pill pr">{t('note.kind.conversation')}</span>
            ) : null}
          </div>
          {initialNote ? (
            <p className="dy-subtitle">
              {t('editor.authorMeta', {
                author: initialNote.author_name ?? t('note.unknownAuthor'),
                date: formatFullStamp(initialNote.taken_at),
              })}
              {editedByOther && initialNote.updated_by_name
                ? ` · ${t('editor.editedByMeta', { name: initialNote.updated_by_name })}`
                : ''}
            </p>
          ) : null}
        </div>
        {!isNew && writable ? (
          <div className="dy-header-actions">
            <button
              type="button"
              className="btn btn-d"
              onClick={() => {
                setDeleteError('')
                setConfirmDelete(true)
              }}
            >
              {t('editor.delete')}
            </button>
          </div>
        ) : null}
      </header>

      {!writable && readOnlyMessage ? (
        <div className="dy-alert dy-alert-info" role="status">
          {readOnlyMessage}
        </div>
      ) : null}

      {savedNotice ? (
        <div className="dy-alert dy-alert-success" role="status">
          {t('editor.saved')}
        </div>
      ) : null}

      {conflict ? (
        <div className="dy-conflict" role="alert">
          <p>{t('editor.conflictMessage')}</p>
          {existingMedia.length > 0 ? (
            <span className="dy-muted">{t('editor.conflictMediaNote')}</span>
          ) : null}
          <div className="dy-btn-group">
            <button
              type="button"
              className="btn"
              disabled={reloading || savingCopy}
              onClick={() => {
                if (dirty) {
                  setConfirmReload(true)
                } else {
                  void handleReloadCurrent()
                }
              }}
            >
              {t('editor.conflictReload')}
            </button>
            <button
              type="button"
              className="btn btn-p"
              disabled={reloading || savingCopy}
              onClick={() => void handleSaveAsNewNote()}
            >
              {t('editor.conflictSaveCopy')}
            </button>
          </div>
        </div>
      ) : null}

      <form className="dy-editor-form" onSubmit={(event) => void handleSave(event)}>
        <section className="card">
          <div className="dy-field">
            <label htmlFor="diary-note-title">{t('editor.field.title')}</label>
            <input
              id="diary-note-title"
              className="dy-input"
              type="text"
              maxLength={200}
              placeholder={t('editor.field.titlePlaceholder')}
              value={title}
              disabled={!writable}
              onChange={(event) => {
                setTitle(event.target.value)
                setDirty(true)
              }}
            />
          </div>

          <div className="dy-editor-grid">
            <div className="dy-field">
              <label htmlFor="diary-note-tab">{t('editor.field.tab')}</label>
              <select
                id="diary-note-tab"
                className="dy-select"
                value={tabId}
                disabled={!writable || authorTabs.length === 0}
                onChange={(event) => {
                  setTabId(event.target.value)
                  setDirty(true)
                }}
              >
                {authorTabs.map((tab) => (
                  <option key={tab.id} value={tab.id}>
                    {tab.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="dy-field">
              <label htmlFor="diary-note-taken-at">{t('editor.field.takenAt')}</label>
              <input
                id="diary-note-taken-at"
                className="dy-input"
                type="datetime-local"
                value={takenAt}
                disabled={!writable}
                required
                onChange={(event) => {
                  setTakenAt(event.target.value)
                  setDirty(true)
                }}
              />
            </div>
          </div>

          <div className="dy-field">
            <label htmlFor="diary-note-body">{t('editor.field.body')}</label>
            <textarea
              id="diary-note-body"
              className="dy-textarea"
              maxLength={50_000}
              value={body}
              disabled={!writable}
              onChange={(event) => {
                setBody(event.target.value)
                setDirty(true)
              }}
            />
            <span className="dy-muted">
              {t('editor.field.bodyHint', { count: body.length })}
            </span>
          </div>
        </section>

        {isConversation ? (
          <section className="card" aria-label={t('editor.marks.title')}>
            <h2 className="h2">{t('editor.marks.title')}</h2>
            <p className="sub">{t('editor.marks.hint')}</p>

            {audioAttachments.length > 0 ? (
              <div className="dy-media-list">
                {audioAttachments.map((item) => (
                  <div className="dy-media-item" key={item.id}>
                    {item.url ? (
                      <audio
                        controls
                        src={item.url}
                        ref={(element) => {
                          audioRefs.current[item.id] = element
                        }}
                      />
                    ) : (
                      <span className="dy-muted">
                        {item.status === 'failed'
                          ? t('editor.media.failed')
                          : t('editor.media.processing')}
                      </span>
                    )}
                    {writable ? (
                      <div className="dy-media-foot">
                        <span className="dy-media-name">{item.mime_type}</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={t('editor.media.removeAria', { name: item.mime_type })}
                          onClick={() => {
                            setExistingMedia((current) =>
                              current.filter((mediaItem) => mediaItem.id !== item.id),
                            )
                            setDirty(true)
                          }}
                        >
                          {t('editor.media.remove')}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="dy-muted">{t('editor.marks.noAudio')}</p>
            )}

            {marks.length === 0 ? (
              <p className="dy-muted">{t('editor.marks.empty')}</p>
            ) : (
              <ol className="dy-marks-list">
                {marks.map((mark, index) => {
                  const formatted = formatOffsetMs(mark.offset_ms)
                  const markAudioAvailable = Boolean(
                    (mark.media_id &&
                      audioAttachments.some((item) => item.id === mark.media_id && item.url)) ||
                      hasPlayableAudio,
                  )
                  return (
                    <li className="dy-mark-row" key={`${mark.offset_ms}-${index}`}>
                      <button
                        type="button"
                        className="dy-mark-time"
                        disabled={!markAudioAvailable}
                        aria-label={t('editor.marks.seekAria', { time: formatted })}
                        onClick={() => seekAudio(mark)}
                      >
                        {formatted}
                      </button>
                      {writable ? (
                        <input
                          type="text"
                          className="dy-input"
                          maxLength={2000}
                          aria-label={t('editor.marks.textLabel', { time: formatted })}
                          value={mark.text}
                          onChange={(event) => updateMarkText(index, event.target.value)}
                        />
                      ) : (
                        <span className="dy-mark-text">{mark.text}</span>
                      )}
                    </li>
                  )
                })}
              </ol>
            )}
          </section>
        ) : null}

        <section className="card" aria-label={t('editor.location.title')}>
          <h2 className="h2">{t('editor.location.title')}</h2>
          <div className="dy-location-summary">
            {hasCoordinates ? (
              <p className="dy-location-coords">
                <span className="dy-muted">
                  {t('editor.location.latitude')} / {t('editor.location.longitude')}
                </span>
                <span className="mono">
                  {latInput.trim()}, {lonInput.trim()}
                </span>
              </p>
            ) : (
              <p className="dy-muted">{t('editor.location.empty')}</p>
            )}

            {weatherSummary ? (
              <div className="dy-weather-box">
                <span className="dy-muted">{t('editor.weather.title')}</span>
                <span className="dy-weather-line">
                  <WeatherIcon />
                  <span>{weatherSummary.line}</span>
                </span>
                {weatherSummary.isOpenMeteo ? (
                  <span className="dy-muted">{t('editor.weather.source')}</span>
                ) : null}
              </div>
            ) : null}
          </div>

          {writable ? (
            <details className="dy-location-disclosure">
              <summary className="dy-disclosure-summary">{t('editor.location.editCoords')}</summary>
              <div className="dy-editor-grid">
                <div className="dy-field">
                  <label htmlFor="diary-note-lat">{t('editor.location.latitude')}</label>
                  <input
                    id="diary-note-lat"
                    className="dy-input mono"
                    type="text"
                    inputMode="decimal"
                    placeholder="38.722300"
                    value={latInput}
                    disabled={!writable}
                    onChange={(event) => {
                      setLatInput(event.target.value)
                      setAccuracyM(null)
                      setWeather(null)
                      setDirty(true)
                    }}
                  />
                </div>
                <div className="dy-field">
                  <label htmlFor="diary-note-lon">{t('editor.location.longitude')}</label>
                  <input
                    id="diary-note-lon"
                    className="dy-input mono"
                    type="text"
                    inputMode="decimal"
                    placeholder="-9.139300"
                    value={lonInput}
                    disabled={!writable}
                    onChange={(event) => {
                      setLonInput(event.target.value)
                      setAccuracyM(null)
                      setWeather(null)
                      setDirty(true)
                    }}
                  />
                </div>
              </div>
              <div className="dy-btn-group">
                <button type="button" className="btn btn-sm" onClick={useBrowserLocation}>
                  {t('editor.location.useMine')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!latInput && !lonInput}
                  onClick={clearLocation}
                >
                  {t('editor.location.clear')}
                </button>
              </div>
            </details>
          ) : null}
        </section>

        <section className="card" aria-label={t('editor.media.title')}>
          <h2 className="h2">{t('editor.media.title')}</h2>
          {writable ? (
            <div className="dy-field">
              {/* The native file input is visually hidden; its label is styled as a button so the
                  control matches the rest of the editor while staying keyboard accessible. */}
              <input
                id="diary-note-files"
                className="dy-visually-hidden"
                type="file"
                accept="image/*,audio/*,video/*"
                multiple
                onChange={onFileChange}
              />
              <label htmlFor="diary-note-files" className="btn btn-sm dy-attach-button">
                {t('editor.media.choose')}
              </label>
              <span className="dy-muted">{t('editor.media.hint')}</span>
            </div>
          ) : null}

          {existingMedia.length === 0 && newMedia.length === 0 ? (
            <p className="dy-muted">{t('editor.media.empty')}</p>
          ) : (
            <div className="dy-media-list">
              {existingMedia
                .filter((item) => !(isConversation && item.mime_type.startsWith('audio/')))
                .map((item) => {
                  const isImage = item.mime_type.startsWith('image/')
                  const isAudio = item.mime_type.startsWith('audio/')
                  const isVideo = item.mime_type.startsWith('video/')
                  return (
                    <div className="dy-media-item" key={item.id}>
                      {isImage ? (
                        item.url || item.thumbnail_url ? (
                          <button
                            type="button"
                            className="dy-thumb-btn"
                            aria-label={t('editor.media.openFull')}
                            onClick={() => setLightboxUrl(item.url ?? item.thumbnail_url ?? null)}
                          >
                            <img
                              src={item.thumbnail_url ?? item.url ?? ''}
                              alt={t('editor.media.photoAlt')}
                            />
                          </button>
                        ) : (
                          <span className="dy-muted">
                            {item.status === 'failed'
                              ? t('editor.media.failed')
                              : t('editor.media.processing')}
                          </span>
                        )
                      ) : isAudio ? (
                        item.url ? (
                          <audio
                            controls
                            src={item.url}
                            ref={(element) => {
                              audioRefs.current[item.id] = element
                            }}
                          />
                        ) : (
                          <span className="dy-muted">
                            {item.status === 'failed'
                              ? t('editor.media.failed')
                              : t('editor.media.processing')}
                          </span>
                        )
                      ) : isVideo ? (
                        item.url ? (
                          <video
                            controls
                            src={item.url}
                            poster={item.thumbnail_url ?? undefined}
                          />
                        ) : (
                          <span className="dy-muted">
                            {item.status === 'failed'
                              ? t('editor.media.failed')
                              : t('editor.media.processing')}
                          </span>
                        )
                      ) : null}

                      <div className="dy-media-foot">
                        <span className="dy-media-name">{item.mime_type}</span>
                        {writable ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-label={t('editor.media.removeAria', { name: item.mime_type })}
                            onClick={() => {
                              setExistingMedia((current) =>
                                current.filter((mediaItem) => mediaItem.id !== item.id),
                              )
                              setDirty(true)
                            }}
                          >
                            {t('editor.media.remove')}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )
                })}

              {newMedia.map((item) => {
                const isImage = item.file.type.startsWith('image/')
                const isAudio = item.file.type.startsWith('audio/')
                const isVideo = item.file.type.startsWith('video/')
                return (
                  <div className="dy-media-item" key={item.key}>
                    {isImage ? (
                      <button
                        type="button"
                        className="dy-thumb-btn"
                        aria-label={t('editor.media.openFull')}
                        onClick={() => setLightboxUrl(item.previewUrl)}
                      >
                        <img src={item.previewUrl} alt={item.file.name} />
                      </button>
                    ) : isAudio ? (
                      <audio controls src={item.previewUrl} />
                    ) : isVideo ? (
                      <video controls src={item.previewUrl} />
                    ) : null}

                    <span className="dy-media-name">{item.file.name}</span>
                    <span className="dy-muted">
                      {item.state === 'ready'
                        ? t('editor.media.uploadPending')
                        : item.state === 'uploading'
                          ? t('editor.media.uploading')
                          : item.state === 'uploaded'
                            ? t('editor.media.uploaded')
                            : t('editor.media.uploadFailed')}
                    </span>

                    <div className="dy-media-foot">
                      {item.state === 'failed' ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={uploadsRunning}
                          onClick={() => void uploadOne(noteId, item.key).catch(() => undefined)}
                        >
                          {t('editor.media.retryUpload')}
                        </button>
                      ) : (
                        <span />
                      )}
                      {writable ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={t('editor.media.removeAria', { name: item.file.name })}
                          onClick={() => removeNewFile(item.key)}
                        >
                          {t('editor.media.remove')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {errorMessage ? (
          <div className="dy-alert dy-alert-danger" role="alert">
            {errorMessage}
          </div>
        ) : null}

        <div className="dy-action-row">
          <Link className="btn" to={`/estudos/${studyId}/diario`}>
            {t('editor.cancel')}
          </Link>
          {writable ? (
            <button
              type="submit"
              className="btn btn-p"
              disabled={saveNote.isPending || uploadsRunning || savingCopy}
            >
              {saveNote.isPending ? t('editor.saving') : t('editor.save')}
            </button>
          ) : null}
        </div>
      </form>

      {lightboxUrl ? (
        <div
          className="dy-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('editor.media.photoAlt')}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setLightboxUrl(null)
            }
          }}
        >
          <div className="dy-lightbox-dialog">
            <button
              type="button"
              className="btn btn-sm"
              aria-label={t('editor.media.closeLightbox')}
              onClick={() => setLightboxUrl(null)}
            >
              <XIcon width={16} height={16} />
              {t('devices.modalClose')}
            </button>
            <img src={lightboxUrl} alt={t('editor.media.photoAlt')} />
          </div>
        </div>
      ) : null}

      {confirmDelete && initialNote ? (
        <DiaryConfirmDialog
          title={t('editor.deleteTitle')}
          confirmLabel={deleteNote.isPending ? t('editor.deleting') : t('editor.delete')}
          cancelLabel={t('diary.tabCancel')}
          tone="danger"
          submitting={deleteNote.isPending}
          error={deleteError}
          onClose={() => {
            setConfirmDelete(false)
            setDeleteError('')
          }}
          onConfirm={() => void handleDelete()}
        >
          {t('editor.deleteConfirm', { title: initialNote.title.trim() || t('note.untitled') })}
        </DiaryConfirmDialog>
      ) : null}

      {confirmReload ? (
        <DiaryConfirmDialog
          title={t('editor.conflictReloadTitle')}
          confirmLabel={t('editor.conflictReload')}
          cancelLabel={t('editor.unsavedStay')}
          tone="danger"
          submitting={reloading}
          onClose={() => setConfirmReload(false)}
          onConfirm={() => {
            setConfirmReload(false)
            void handleReloadCurrent()
          }}
        >
          {t('editor.conflictReloadMessage')}
        </DiaryConfirmDialog>
      ) : null}

      {pendingLeave ? (
        <DiaryConfirmDialog
          title={t('editor.unsavedTitle')}
          confirmLabel={t('editor.unsavedLeave')}
          cancelLabel={t('editor.unsavedStay')}
          tone="danger"
          onClose={() => {
            if (pendingLeave.kind === 'back') {
              window.history.pushState(
                { ...(window.history.state ?? {}), __diaryUnsavedGuard: true },
                '',
                window.location.href,
              )
              guardPushedRef.current = true
            }
            setPendingLeave(null)
          }}
          onConfirm={() => {
            const leave = pendingLeave
            setPendingLeave(null)
            allowLeaveRef.current = true
            guardPushedRef.current = false
            setDirty(false)
            if (leave.kind === 'link') {
              navigate(leave.to, { replace: true })
            } else {
              navigate(-1)
            }
          }}
        >
          {t('editor.unsavedMessage')}
        </DiaryConfirmDialog>
      ) : null}
    </div>
  )
}
