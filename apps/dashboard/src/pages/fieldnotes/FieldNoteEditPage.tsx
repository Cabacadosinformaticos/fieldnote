// Create/edit page for researcher field notes (/caderno/nova and /caderno/:noteId).
// Supports geolocation, image attachments, and in-browser audio recording via MediaRecorder.
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  fieldNotesErrorMessage,
  uploadFieldNoteMedia,
  useDeleteFieldNote,
  useFieldNote,
  useSaveFieldNote,
  type FieldNote,
  type FieldNoteMedia,
} from '../../api/fieldNotes'
import ConfirmDialog from '../../components/admin/ConfirmDialog'
import { t } from '../../i18n/fieldNotes'
import '../../styles/fieldnotes.css'

type NewMediaFile = {
  key: string
  file: File
  previewUrl: string
  mediaObjectId?: string
  state: 'ready' | 'uploading' | 'uploaded' | 'failed'
}

// Formats a Date for an HTML datetime-local input in the browser's local timezone.
function localDateTime(value = new Date()): string {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

// Formats elapsed recording seconds as mm:ss.
function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, '0')
  const remainder = (seconds % 60).toString().padStart(2, '0')
  return `${minutes}:${remainder}`
}

// Outer route loader: waits for an existing note before mounting FieldNoteEditor with a fresh key.
export default function FieldNoteEditPage() {
  const { noteId } = useParams<{ noteId: string }>()
  const noteQuery = useFieldNote(noteId)

  if (noteId && noteQuery.isLoading) {
    return <p className="fn-state" aria-busy="true">{t('list.loading')}</p>
  }
  if (noteId && noteQuery.error) {
    return <p className="fn-alert" role="alert">{fieldNotesErrorMessage(noteQuery.error) || t('edit.notFound')}</p>
  }

  // Key by noteId so navigating between /nova and /:noteId resets all editor state cleanly.
  return <FieldNoteEditor key={noteId ?? 'new'} initialNote={noteQuery.data ?? null} />
}

// Stateful form editor for creating or updating a field note and its staged media files.
function FieldNoteEditor({ initialNote }: { initialNote: FieldNote | null }) {
  const noteId = initialNote?.id
  const navigate = useNavigate()
  const isNew = !noteId
  // Generate the UUID client-side up front so media uploads already have a parent id.
  const [id] = useState(() => initialNote?.id ?? crypto.randomUUID())
  const saveNote = useSaveFieldNote()
  const deleteNote = useDeleteFieldNote()
  const [title, setTitle] = useState(initialNote?.title ?? '')
  const [body, setBody] = useState(initialNote?.body ?? '')
  const [takenAt, setTakenAt] = useState(() =>
    initialNote ? localDateTime(new Date(initialNote.taken_at)) : localDateTime(),
  )
  const [latitude, setLatitude] = useState<number | null>(initialNote?.latitude ?? null)
  const [longitude, setLongitude] = useState<number | null>(initialNote?.longitude ?? null)
  const [existingMedia, setExistingMedia] = useState<FieldNoteMedia[]>(
    initialNote?.media ?? [],
  )
  const [newMedia, setNewMedia] = useState<NewMediaFile[]>([])
  const [recording, setRecording] = useState(false)
  const [recordSeconds, setRecordSeconds] = useState(0)
  const [recordingError, setRecordingError] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [uploadsRunning, setUploadsRunning] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<BlobPart[]>([])
  const timerRef = useRef<number | null>(null)
  // Mirror newMedia in a ref so unmount cleanup and async upload loops always see the latest list.
  const filesRef = useRef(newMedia)
  filesRef.current = newMedia

  // Warn before closing/reloading the browser tab when there are unsaved edits; re-binds when dirty flips.
  useEffect(() => {
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [dirty])

  // limpar os object URLs ao sair para não deixar lixo em memória
  // Empty deps: only runs on unmount to release blob URLs, active intervals, and open mic tracks.
  useEffect(
    () => () => {
      for (const item of filesRef.current) {
        URL.revokeObjectURL(item.previewUrl)
      }
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current)
      }
      streamRef.current?.getTracks().forEach((track) => track.stop())
    },
    [],
  )

  // Entry point from <input type="file"> FileList.
  function addFiles(files: FileList | null) {
    if (!files?.length) {
      return
    }
    addFileList(Array.from(files))
  }

  // Creates local object-URL previews for newly picked or recorded files and marks the form dirty.
  function addFileList(files: File[]) {
    const added = files.map((file) => ({
      key: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      state: 'ready' as const,
    }))
    setNewMedia((current) => [...current, ...added])
    setDirty(true)
    setErrorMessage('')
  }

  // Removes a staged file and immediately revokes its blob preview URL.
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

  // Uploads one staged file if not already uploaded, updating its per-file status badge.
  async function sendOneFile(key: string): Promise<string> {
    const item = filesRef.current.find((candidate) => candidate.key === key)
    if (!item) {
      throw new Error('The selected file is no longer available.')
    }
    if (item.mediaObjectId) {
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
      const mediaObjectId = await uploadFieldNoteMedia(id, item.file)
      setNewMedia((current) =>
        current.map((candidate) =>
          candidate.key === key
            ? { ...candidate, mediaObjectId, state: 'uploaded' }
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
      setErrorMessage(fieldNotesErrorMessage(error) || t('edit.uploadFailed'))
      throw error
    } finally {
      setUploadsRunning(false)
    }
  }

  // Opens the microphone via MediaRecorder, collects chunks, and turns the recording into a staged File on stop.
  async function startRecording() {
    setRecordingError('')
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setRecordingError(t('edit.recordingUnsupported'))
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      chunksRef.current = []
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data)
        }
      }
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        const type = recorder.mimeType || 'audio/webm'
        const file = new File(
          [new Blob(chunksRef.current, { type })],
          `gravacao-${new Date().toISOString().replace(/[:.]/g, '-')}.${type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'}`,
          { type },
        )
        addFileList([file])
        setRecording(false)
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current)
          timerRef.current = null
        }
      }
      recorder.onerror = () => {
        setRecordingError(t('edit.recordingFailed'))
        setRecording(false)
      }
      recorder.start()
      setRecording(true)
      setRecordSeconds(0)
      timerRef.current = window.setInterval(() => setRecordSeconds((seconds) => seconds + 1), 1000)
    } catch {
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      setRecordingError(t('edit.recordingFailed'))
    }
  }

  // Stops the active MediaRecorder, triggering onstop to finalise the audio blob.
  function stopRecording() {
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop()
    }
  }

  // Validates required fields, uploads any pending media sequentially, then saves the note.
  async function handleSave() {
    setErrorMessage('')
    if (!title.trim()) {
      setErrorMessage(t('edit.titleRequired'))
      return
    }
    if (!takenAt || Number.isNaN(new Date(takenAt).getTime())) {
      setErrorMessage(t('error.generic'))
      return
    }

    const uploadedIds: string[] = []
    try {
      for (const item of newMedia) {
        uploadedIds.push(item.mediaObjectId ?? (await sendOneFile(item.key)))
      }
      const mediaIds = [...existingMedia.map((item) => item.id), ...uploadedIds]
      const location = latitude === null || longitude === null
        ? { latitude: null, longitude: null }
        : { latitude, longitude }
      const values = {
        title: title.trim(),
        body,
        taken_at: new Date(takenAt).toISOString(),
        ...location,
        media_object_ids: mediaIds,
      }
      const saved = await saveNote.mutateAsync({
        noteId: id,
        isNew,
        body: isNew ? { id, ...values } : values,
      })
      setDirty(false)
      navigate(isNew ? '/caderno' : `/caderno/${saved.id}`)
    } catch (error) {
      setErrorMessage(fieldNotesErrorMessage(error) || t('edit.error'))
    }
  }

  // Retries a failed single-file upload; error state is handled inside sendOneFile.
  function retryUpload(key: string) {
    void sendOneFile(key).catch(() => undefined)
  }

  // Deletes the note after confirmation and navigates back to the notebook list.
  async function handleDelete() {
    if (!noteId) {
      return
    }
    setDeleteError('')
    try {
      await deleteNote.mutateAsync(noteId)
      setConfirmDelete(false)
      navigate('/caderno')
    } catch (error) {
      setDeleteError(fieldNotesErrorMessage(error) || t('edit.deleteError'))
    }
  }

  // Requests a one-shot browser geolocation fix and populates latitude/longitude.
  function useLocation() {
    setErrorMessage('')
    if (!navigator.geolocation) {
      setErrorMessage(t('edit.locationUnavailable'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLatitude(position.coords.latitude)
        setLongitude(position.coords.longitude)
        setDirty(true)
      },
      () => setErrorMessage(t('edit.locationUnavailable')),
    )
  }

  // Handles file picker selection; resets input value otherwise picking the same file again won't trigger onChange.
  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    addFiles(event.currentTarget.files)
    event.currentTarget.value = ''
  }

  return (
    <div className="fn-page">
      <header className="fn-header">
        <div>
          <h1 className="fn-title">{isNew ? t('edit.newTitle') : title || t('edit.newTitle')}</h1>
        </div>
        {!isNew ? (
          <button type="button" className="btn btn-d" onClick={() => setConfirmDelete(true)}>
            {t('edit.delete')}
          </button>
        ) : null}
      </header>

      <form
        className="fn-editor"
        onSubmit={(event) => {
          event.preventDefault()
          void handleSave()
        }}
      >
        <section className="fn-editor-card">
          <label className="fn-field">
            <span>{t('edit.title')}</span>
            <input
              type="text"
              maxLength={200}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value)
                setDirty(true)
              }}
              required
            />
          </label>
          <label className="fn-field">
            <span>{t('edit.takenAt')}</span>
            <input
              type="datetime-local"
              value={takenAt}
              onChange={(event) => {
                setTakenAt(event.target.value)
                setDirty(true)
              }}
              required
            />
          </label>
          <label className="fn-field">
            <span>{t('edit.body')}</span>
            <textarea
              maxLength={20_000}
              value={body}
              onChange={(event) => {
                setBody(event.target.value)
                setDirty(true)
              }}
            />
            <span className="fn-muted">{t('edit.bodyHint', { count: body.length })}</span>
          </label>
        </section>

        <section className="fn-editor-card">
          <h2 className="h2">{t('edit.location')}</h2>
          <div className="fn-action-group">
            <button type="button" className="btn" onClick={useLocation}>
              {t('edit.useLocation')}
            </button>
            {latitude !== null && longitude !== null ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setLatitude(null)
                  setLongitude(null)
                  setDirty(true)
                }}
              >
                {t('edit.removeLocation')}
              </button>
            ) : null}
          </div>
          {latitude !== null && longitude !== null ? (
            <p className="fn-coordinate">
              {t('edit.locationCoordinates', {
                latitude: latitude.toFixed(6),
                longitude: longitude.toFixed(6),
              })}
            </p>
          ) : null}
        </section>

        <section className="fn-editor-card">
          <h2 className="h2">{t('edit.photos')}</h2>
          <label className="fn-field">
            <span>{t('edit.choosePhotos')}</span>
            <input type="file" accept="image/*" multiple onChange={onFileChange} />
          </label>
          <div className="fn-files">
            {existingMedia.filter((item) => item.mime_type.startsWith('image/')).map((item) => (
              <div className="fn-file" key={item.id}>
                {item.url ? <img
                    src={item.thumbnail_url ?? item.url}
                    // Empty alt because the adjacent MIME/filename label and remove aria-label describe the attachment.
                    alt=""
                  /> : (
                  <span className="fn-muted">{t('edit.mediaProcessing')}</span>
                )}
                <span className="fn-file-name">{item.mime_type}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('edit.removeFile', { name: item.mime_type })}
                  onClick={() => {
                    setExistingMedia((current) => current.filter((file) => file.id !== item.id))
                    setDirty(true)
                  }}
                >
                  {t('edit.remove')}
                </button>
              </div>
            ))}
            {newMedia.filter((item) => item.file.type.startsWith('image/')).map((item) => (
              <div className="fn-file" key={item.key}>
                <img src={item.previewUrl} alt="" />
                <span className="fn-file-name">{item.file.name}</span>
                <span className="fn-muted">
                  {item.state === 'ready'
                    ? t('edit.uploadPending')
                    : item.state === 'uploading'
                      ? t('edit.uploading')
                      : item.state === 'uploaded'
                        ? t('edit.uploaded')
                        : t('edit.uploadFailed')}
                </span>
                {item.state === 'failed' ? (
                  <button type="button" className="btn btn-sm" disabled={uploadsRunning} onClick={() => retryUpload(item.key)}>
                    {t('edit.retryUpload')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('edit.removeFile', { name: item.file.name })}
                  onClick={() => removeNewFile(item.key)}
                >
                  {t('edit.remove')}
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="fn-editor-card">
          <h2 className="h2">{t('edit.audioFiles')}</h2>
          <label className="fn-field">
            <span>{t('edit.chooseAudio')}</span>
            <input type="file" accept="audio/*" multiple onChange={onFileChange} />
          </label>
          {recording ? (
            <p className="fn-muted" role="status">
              {t('edit.recording', { time: formatDuration(recordSeconds) })}
            </p>
          ) : (
            <button type="button" className="btn" onClick={() => void startRecording()}>
              {t('edit.record')}
            </button>
          )}
          {recording ? (
            <button type="button" className="btn" onClick={stopRecording}>
              {t('edit.stop')}
            </button>
          ) : null}
          {recordingError ? <p className="fn-alert" role="alert">{recordingError}</p> : null}
          <div className="fn-files">
            {existingMedia.filter((item) => item.mime_type.startsWith('audio/')).map((item) => (
              <div className="fn-file" key={item.id}>
                {item.url ? <audio controls src={item.url} /> : <span className="fn-muted">{t('edit.mediaProcessing')}</span>}
                <span className="fn-file-name">{item.mime_type}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('edit.removeFile', { name: item.mime_type })}
                  onClick={() => {
                    setExistingMedia((current) => current.filter((file) => file.id !== item.id))
                    setDirty(true)
                  }}
                >
                  {t('edit.remove')}
                </button>
              </div>
            ))}
            {newMedia.filter((item) => item.file.type.startsWith('audio/')).map((item) => (
              <div className="fn-file" key={item.key}>
                <audio controls src={item.previewUrl} />
                <span className="fn-file-name">{item.file.name}</span>
                <span className="fn-muted">
                  {item.state === 'ready'
                    ? t('edit.uploadPending')
                    : item.state === 'uploading'
                      ? t('edit.uploading')
                      : item.state === 'uploaded'
                        ? t('edit.uploaded')
                        : t('edit.uploadFailed')}
                </span>
                {item.state === 'failed' ? (
                  <button type="button" className="btn btn-sm" disabled={uploadsRunning} onClick={() => retryUpload(item.key)}>
                    {t('edit.retryUpload')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('edit.removeFile', { name: item.file.name })}
                  onClick={() => removeNewFile(item.key)}
                >
                  {t('edit.remove')}
                </button>
              </div>
            ))}
          </div>
        </section>

        {errorMessage ? <p className="fn-alert" role="alert">{errorMessage}</p> : null}
        <div className="fn-editor-actions">
          <Link className="btn" to="/caderno">{t('edit.cancel')}</Link>
          <button
            type="submit"
            className="btn btn-p"
            disabled={saveNote.isPending || uploadsRunning || recording}
          >
            {saveNote.isPending ? t('edit.saving') : t('edit.save')}
          </button>
        </div>
      </form>

      {confirmDelete && initialNote ? (
        <ConfirmDialog
          title={t('edit.deleteTitle')}
          confirmLabel={deleteNote.isPending ? t('edit.deleting') : t('edit.delete')}
          cancelLabel={t('edit.cancel')}
          tone="danger"
          submitting={deleteNote.isPending}
          error={deleteError}
          onClose={() => {
            setConfirmDelete(false)
            setDeleteError('')
          }}
          onConfirm={() => void handleDelete()}
        >
          {t('edit.deleteConfirm', { title: initialNote.title })}
        </ConfirmDialog>
      ) : null}
    </div>
  )
}
