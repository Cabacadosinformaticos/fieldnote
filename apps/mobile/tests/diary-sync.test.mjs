// Unit tests for pure diary sync failure classification, conflict/recovery copy plans, and sync labels.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildConflictCopy,
  buildRecoveredCopy,
  classifyDiaryResponse,
  classifyDiaryUploadStatus,
  classifyDiaryUploadUrlFailure,
  formatConflictTitle,
  formatRecoveredTitle,
  planConflictCopy,
  planRecoveredNote,
} from '../src/diary/merge.ts';
import {
  formatDiarySyncErrorSummary,
  formatDiarySyncStatusLabel,
} from '../src/diary/format.ts';

function makeRemoteNote(overrides = {}) {
  return {
    id: 'note-1',
    study_id: 'study-1',
    tab_id: 'tab-1',
    author_user_id: 'user-1',
    author_name: 'Ana',
    kind: 'conversation',
    title: 'Entrevista',
    body: 'Texto do servidor.',
    taken_at: '2026-12-10T09:30:00Z',
    latitude: null,
    longitude: null,
    accuracy_m: null,
    weather: null,
    marks: [],
    media: [],
    version: 3,
    updated_at: '2026-12-10T10:05:00Z',
    updated_by_name: 'Ana',
    deleted_at: null,
    ...overrides,
  };
}

function makeLocalNote(overrides = {}) {
  return {
    id: 'note-1',
    studyId: 'study-1',
    tabId: 'tab-1',
    authorUserId: 'user-1',
    authorName: 'Ana',
    kind: 'conversation',
    title: 'Entrevista',
    body: 'Texto local online.',
    takenAt: '2026-12-10T09:30:00Z',
    latitude: null,
    longitude: null,
    accuracyM: null,
    weather: null,
    marks: [
      { media_id: 'old-media-1', offset_ms: 1200, text: 'Pergunta' },
      { media_id: 'old-media-2', offset_ms: 4500, text: 'Resposta' },
    ],
    media: [
      {
        id: 'old-media-1',
        mime_type: 'audio/mp4',
        size_bytes: 800,
        status: 'processed',
        position: 0,
      },
    ],
    version: 2,
    updatedAt: '2026-12-10T10:00:00Z',
    updatedByName: 'Ana',
    deletedAt: null,
    dirty: true,
    pendingDelete: false,
    baseVersion: 2,
    ...overrides,
  };
}

function makeLocalMedia(overrides = {}) {
  return {
    id: 'lm-1',
    noteId: 'note-1',
    localUri: 'file:///docs/fieldnote-diary/note-1-audio.m4a',
    mimeType: 'audio/mp4',
    sizeBytes: 800,
    sha256: 'abc123',
    state: 'local',
    mediaObjectId: null,
    kind: 'audio',
    ...overrides,
  };
}

test('classifyDiaryResponse separates ok, transient, session, special conflicts, and item errors', () => {
  assert.deepEqual(classifyDiaryResponse(200, null), { action: 'ok' });
  assert.deepEqual(classifyDiaryResponse(201, null), { action: 'ok' });
  assert.deepEqual(classifyDiaryResponse(undefined, null), { action: 'transient' });
  assert.deepEqual(classifyDiaryResponse(500, null), { action: 'transient' });
  assert.deepEqual(classifyDiaryResponse(503, 'service_unavailable'), {
    action: 'transient',
  });
  assert.deepEqual(classifyDiaryResponse(408, null), { action: 'transient' });
  assert.deepEqual(classifyDiaryResponse(429, null), { action: 'transient' });

  assert.deepEqual(classifyDiaryResponse(401, 'invalid_team_token'), {
    action: 'disconnected',
  });
  assert.deepEqual(classifyDiaryResponse(409, 'study_closed'), {
    action: 'study_closed',
  });
  assert.deepEqual(classifyDiaryResponse(409, 'diary_conflict'), {
    action: 'conflict',
  });
  assert.deepEqual(classifyDiaryResponse(410, 'diary_deleted'), {
    action: 'deleted',
  });
  assert.deepEqual(classifyDiaryResponse(410, null), { action: 'deleted' });

  assert.deepEqual(classifyDiaryResponse(422, 'invalid_diary_tab'), {
    action: 'failed',
    code: 'invalid_diary_tab',
  });
  assert.deepEqual(classifyDiaryResponse(403, 'diary_tab_not_owner'), {
    action: 'failed',
    code: 'diary_tab_not_owner',
  });
  assert.deepEqual(classifyDiaryResponse(404, 'diary_tab_not_found'), {
    action: 'failed',
    code: 'diary_tab_not_found',
  });
  assert.deepEqual(classifyDiaryResponse(404, null), {
    action: 'failed',
    code: 'http_404',
  });
  assert.deepEqual(classifyDiaryResponse(409, 'diary_id_conflict'), {
    action: 'failed',
    code: 'diary_id_conflict',
  });
  assert.deepEqual(classifyDiaryResponse(422, null), {
    action: 'failed',
    code: 'http_422',
  });
});

test('classifyDiaryUploadUrlFailure and classifyDiaryUploadStatus classify attachment failures', () => {
  assert.deepEqual(classifyDiaryUploadUrlFailure(201, null), { action: 'transient' });
  assert.deepEqual(classifyDiaryUploadUrlFailure(422, 'unsupported_media_type'), {
    action: 'failed',
    code: 'unsupported_media_type',
  });
  assert.deepEqual(classifyDiaryUploadUrlFailure(422, 'media_too_large'), {
    action: 'failed',
    code: 'media_too_large',
  });
  assert.deepEqual(classifyDiaryUploadUrlFailure(503, null), { action: 'transient' });
  assert.deepEqual(classifyDiaryUploadUrlFailure(401, 'invalid_team_token'), {
    action: 'disconnected',
  });
  assert.deepEqual(classifyDiaryUploadUrlFailure(409, 'study_closed'), {
    action: 'study_closed',
  });

  assert.deepEqual(classifyDiaryUploadStatus(200), { action: 'ok' });
  assert.deepEqual(classifyDiaryUploadStatus(204), { action: 'ok' });
  assert.deepEqual(classifyDiaryUploadStatus(500), { action: 'transient' });
  assert.deepEqual(classifyDiaryUploadStatus(408), { action: 'transient' });
  assert.deepEqual(classifyDiaryUploadStatus(403), { action: 'transient' });
  assert.deepEqual(classifyDiaryUploadStatus(401), { action: 'transient' });
  assert.deepEqual(classifyDiaryUploadStatus(413), {
    action: 'failed',
    code: 'upload_http_413',
  });
  assert.deepEqual(classifyDiaryUploadStatus(400), {
    action: 'failed',
    code: 'upload_http_400',
  });
});

test('planConflictCopy keeps staged attachments and resets mark media ids to surviving media', () => {
  const localNote = makeLocalNote({ marks: [
    { media_id: 'old-media-1', offset_ms: 1200, text: 'Pergunta' },
    { media_id: 'old-media-2', offset_ms: 4500, text: 'Resposta' },
  ] });
  const staged = [
    makeLocalMedia(),
    makeLocalMedia({
      id: 'lm-2',
      localUri: 'file:///docs/fieldnote-diary/note-1-photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 2400,
      sha256: 'def456',
      state: 'uploaded',
      mediaObjectId: 'old-media-1',
      kind: 'photo',
    }),
  ];

  const plan = planConflictCopy(
    localNote,
    makeRemoteNote(),
    staged,
    'note-conflict',
    '2026-12-10T12:00:00Z',
    (_media, index) => `copy-media-${index + 1}`,
    { id: 'user-2', name: 'Bruno' },
    'tab-9',
  );

  assert.equal(plan.serverNote.id, 'note-1');
  assert.equal(plan.serverNote.body, 'Texto do servidor.');
  assert.equal(plan.serverNote.dirty, false);

  assert.equal(plan.copy.id, 'note-conflict');
  assert.equal(plan.copy.tabId, 'tab-9');
  assert.equal(plan.copy.title, 'Entrevista (cópia em conflito)');
  assert.equal(plan.copy.body, 'Texto local online.');
  assert.equal(plan.copy.dirty, true);
  assert.deepEqual(plan.copy.media, []);
  assert.deepEqual(
    plan.copy.marks.map((mark) => mark.media_id),
    [null, null],
  );
  assert.deepEqual(
    plan.copy.marks.map((mark) => mark.text),
    ['Pergunta', 'Resposta'],
  );

  assert.equal(plan.mediaCopies.length, 2);
  assert.equal(plan.mediaCopies[0].source, staged[0]);
  assert.deepEqual(plan.mediaCopies[0].row, {
    id: 'copy-media-1',
    noteId: 'note-conflict',
    localUri: staged[0].localUri,
    mimeType: 'audio/mp4',
    sizeBytes: 800,
    sha256: 'abc123',
    state: 'local',
    mediaObjectId: null,
    kind: 'audio',
  });
  assert.deepEqual(plan.mediaCopies[1].row, {
    id: 'copy-media-2',
    noteId: 'note-conflict',
    localUri: staged[1].localUri,
    mimeType: 'image/jpeg',
    sizeBytes: 2400,
    sha256: 'def456',
    state: 'local',
    mediaObjectId: null,
    kind: 'photo',
  });
});

test('planRecoveredNote builds a "(cópia recuperada)" note with staged attachments', () => {
  const localNote = makeLocalNote({ title: '   ', marks: [
    { media_id: 'old-media-1', offset_ms: 100, text: 'Início' },
  ] });
  const staged = [makeLocalMedia()];

  assert.equal(formatRecoveredTitle('Entrevista'), 'Entrevista (cópia recuperada)');
  assert.equal(formatRecoveredTitle('   '), '(cópia recuperada)');
  assert.equal(formatRecoveredTitle('A'.repeat(195)).length, 200);

  const plan = planRecoveredNote(
    localNote,
    staged,
    'note-recovered',
    '2026-12-10T12:00:00Z',
    () => 'recovered-media-1',
    { id: 'user-2', name: 'Bruno' },
    'tab-9',
  );

  assert.equal(plan.copy.id, 'note-recovered');
  assert.equal(plan.copy.title, '(cópia recuperada)');
  assert.equal(plan.copy.body, 'Texto local online.');
  assert.equal(plan.copy.tabId, 'tab-9');
  assert.equal(plan.copy.dirty, true);
  assert.equal(plan.copy.baseVersion, null);
  assert.deepEqual(plan.copy.media, []);
  assert.deepEqual(plan.copy.marks, [
    { media_id: null, offset_ms: 100, text: 'Início' },
  ]);
  assert.equal(plan.mediaCopies.length, 1);
  assert.equal(plan.mediaCopies[0].row.id, 'recovered-media-1');
  assert.equal(plan.mediaCopies[0].row.noteId, 'note-recovered');
  assert.equal(plan.mediaCopies[0].row.state, 'local');
  assert.equal(plan.mediaCopies[0].row.mediaObjectId, null);

  const copy = buildRecoveredCopy(localNote, 'note-recovered', '2026-12-10T12:00:00Z');
  assert.equal(copy.title, '(cópia recuperada)');
  const conflict = buildConflictCopy(
    localNote,
    'note-conflict',
    '2026-12-10T12:00:00Z',
  );
  assert.equal(conflict.title, '(cópia em conflito)');
  assert.equal(formatConflictTitle('  '), '(cópia em conflito)');
});

test('formatDiarySyncStatusLabel surfaces stuck note and tab error summaries', () => {
  assert.equal(
    formatDiarySyncStatusLabel('pending', 2, undefined, { notes: 2, tabs: 0 }),
    '2 notas não enviadas',
  );
  assert.equal(
    formatDiarySyncStatusLabel('pending', 1, undefined, { notes: 1, tabs: 0 }),
    '1 nota não enviada',
  );
  assert.equal(
    formatDiarySyncStatusLabel('pending', 1, undefined, { notes: 0, tabs: 1 }),
    '1 separador não enviado',
  );
  assert.equal(
    formatDiarySyncStatusLabel('offline', 3, undefined, { notes: 2, tabs: 0 }),
    'Sem rede · 2 notas não enviadas',
  );
  assert.equal(
    formatDiarySyncStatusLabel('pending', 3, undefined, { notes: 2, tabs: 1 }),
    '2 notas não enviadas · 1 separador não enviado',
  );
  assert.equal(
    formatDiarySyncStatusLabel('pending', 2, undefined, { notes: 0, tabs: 0 }),
    '2 alterações por enviar',
  );
  assert.equal(
    formatDiarySyncErrorSummary({ notes: 2, tabs: 0 }),
    '2 notas não enviadas',
  );
  assert.equal(formatDiarySyncErrorSummary({ notes: 0, tabs: 0 }), null);
});
