// Unit tests for pure diary sync merge rules, conflict copies, and cursor handling.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildConflictCopy,
  formatConflictTitle,
  mergeNoteFromServer,
  mergeTabFromServer,
  nextBaseVersionForEdit,
  planServerMerge,
  resolveNextCursor,
} from '../src/diary/merge.ts';

function makeRemoteTab(overrides = {}) {
  return {
    id: 'tab-1',
    study_id: 'study-1',
    owner_user_id: 'user-1',
    owner_name: 'Ana',
    name: 'Entrevistas',
    position: 0,
    version: 1,
    updated_at: '2026-12-10T10:00:00Z',
    deleted_at: null,
    ...overrides,
  };
}

function makeLocalTab(overrides = {}) {
  return {
    id: 'tab-1',
    studyId: 'study-1',
    ownerUserId: 'user-1',
    ownerName: 'Ana',
    name: 'Entrevistas',
    position: 0,
    version: 1,
    deletedAt: null,
    updatedAt: '2026-12-10T10:00:00Z',
    dirty: false,
    pendingDelete: false,
    baseVersion: 1,
    ...overrides,
  };
}

function makeRemoteNote(overrides = {}) {
  return {
    id: 'note-1',
    study_id: 'study-1',
    tab_id: 'tab-1',
    author_user_id: 'user-1',
    author_name: 'Ana',
    kind: 'note',
    title: 'Nota de campo',
    body: 'Texto vindo do servidor.',
    taken_at: '2026-12-10T09:30:00Z',
    latitude: 38.72,
    longitude: -9.14,
    accuracy_m: 12,
    weather: { temperature_c: 18 },
    marks: [{ media_id: null, offset_ms: 1500, text: 'Início' }],
    media: [
      {
        id: 'media-1',
        mime_type: 'image/jpeg',
        size_bytes: 1234,
        status: 'processed',
        url: 'https://example.test/m1.jpg',
        position: 0,
      },
    ],
    version: 2,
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
    kind: 'note',
    title: 'Nota de campo',
    body: 'Texto local.',
    takenAt: '2026-12-10T09:30:00Z',
    latitude: 38.72,
    longitude: -9.14,
    accuracyM: 12,
    weather: { temperature_c: 18 },
    marks: [{ media_id: null, offset_ms: 1500, text: 'Início' }],
    media: [],
    version: 1,
    updatedAt: '2026-12-10T10:00:00Z',
    updatedByName: 'Ana',
    deletedAt: null,
    dirty: false,
    pendingDelete: false,
    baseVersion: 1,
    ...overrides,
  };
}

test('clean local note and tab are replaced by newer server rows', () => {
  const localNote = makeLocalNote({ version: 1, baseVersion: 1, dirty: false });
  const remoteNote = makeRemoteNote({ version: 2, body: 'Texto atualizado.' });
  const noteDecision = mergeNoteFromServer(localNote, remoteNote);

  assert.equal(noteDecision.action, 'upsert');
  assert.equal(noteDecision.row.body, 'Texto atualizado.');
  assert.equal(noteDecision.row.version, 2);
  assert.equal(noteDecision.row.baseVersion, 2);
  assert.equal(noteDecision.row.dirty, false);

  const localTab = makeLocalTab({ version: 1, baseVersion: 1, dirty: false });
  const remoteTab = makeRemoteTab({ version: 3, name: 'Observações' });
  const tabDecision = mergeTabFromServer(localTab, remoteTab);

  assert.equal(tabDecision.action, 'upsert');
  assert.equal(tabDecision.row.name, 'Observações');
  assert.equal(tabDecision.row.version, 3);
  assert.equal(tabDecision.row.baseVersion, 3);
  assert.equal(tabDecision.row.dirty, false);
});

test('clean local note ignores stale server snapshot from overlap window', () => {
  const localNote = makeLocalNote({ version: 4, baseVersion: 4, dirty: false });
  const staleRemote = makeRemoteNote({ version: 3, body: 'Versão antiga.' });
  assert.deepEqual(mergeNoteFromServer(localNote, staleRemote), {
    action: 'keep_local',
  });
});

test('dirty local rows are kept even when server has a higher version', () => {
  const dirtyNote = makeLocalNote({
    version: 1,
    baseVersion: 1,
    dirty: true,
    body: 'Edição por enviar.',
  });
  const remoteNote = makeRemoteNote({ version: 5, body: 'Versão no portal.' });
  assert.deepEqual(mergeNoteFromServer(dirtyNote, remoteNote), {
    action: 'keep_local',
  });

  const dirtyTab = makeLocalTab({ version: 1, baseVersion: 1, dirty: true });
  const remoteTab = makeRemoteTab({ version: 2, name: 'Outro nome' });
  assert.deepEqual(mergeTabFromServer(dirtyTab, remoteTab), {
    action: 'keep_local',
  });
});

test('deleted server rows remove clean local rows unless dirty', () => {
  const cleanNote = makeLocalNote({ dirty: false });
  const deletedRemoteNote = makeRemoteNote({
    version: 3,
    deleted_at: '2026-12-10T11:00:00Z',
  });
  assert.deepEqual(mergeNoteFromServer(cleanNote, deletedRemoteNote), {
    action: 'delete',
    id: 'note-1',
  });
  assert.deepEqual(mergeNoteFromServer(null, deletedRemoteNote), {
    action: 'noop',
  });

  const dirtyNote = makeLocalNote({ dirty: true });
  assert.deepEqual(mergeNoteFromServer(dirtyNote, deletedRemoteNote), {
    action: 'keep_local',
  });

  const cleanTab = makeLocalTab({ dirty: false });
  const deletedRemoteTab = makeRemoteTab({
    version: 2,
    deleted_at: '2026-12-10T11:00:00Z',
  });
  assert.deepEqual(mergeTabFromServer(cleanTab, deletedRemoteTab), {
    action: 'delete',
    id: 'tab-1',
  });

  const dirtyTab = makeLocalTab({ dirty: true });
  assert.deepEqual(mergeTabFromServer(dirtyTab, deletedRemoteTab), {
    action: 'keep_local',
  });
});

test('conflict copy preserves local text, tab, and metadata as a new dirty note', () => {
  const localNote = makeLocalNote({
    id: 'note-1',
    tabId: 'tab-7',
    title: 'Entrevista no mercado',
    body: 'Texto escrito offline antes do conflito.',
    kind: 'conversation',
    takenAt: '2026-12-10T08:15:00Z',
    latitude: 38.7,
    longitude: -9.1,
    accuracyM: 8,
    weather: { temperature_c: 20 },
    marks: [{ media_id: null, offset_ms: 4200, text: 'Pergunta 2' }],
    media: [
      {
        id: 'old-media',
        mime_type: 'image/jpeg',
        size_bytes: 500,
        status: 'processed',
        position: 0,
      },
    ],
    version: 2,
    baseVersion: 2,
    dirty: true,
  });

  const copy = buildConflictCopy(
    localNote,
    'note-conflict-uuid',
    '2026-12-10T12:00:00Z',
    { id: 'user-2', name: 'Bruno' },
  );

  assert.equal(copy.id, 'note-conflict-uuid');
  assert.equal(copy.studyId, 'study-1');
  assert.equal(copy.tabId, 'tab-7');
  assert.equal(copy.title, 'Entrevista no mercado (cópia em conflito)');
  assert.equal(copy.body, 'Texto escrito offline antes do conflito.');
  assert.equal(copy.kind, 'conversation');
  assert.equal(copy.takenAt, '2026-12-10T08:15:00Z');
  assert.equal(copy.latitude, 38.7);
  assert.equal(copy.longitude, -9.1);
  assert.equal(copy.accuracyM, 8);
  assert.deepEqual(copy.weather, { temperature_c: 20 });
  assert.deepEqual(copy.marks, [{ media_id: null, offset_ms: 4200, text: 'Pergunta 2' }]);
  assert.deepEqual(copy.media, []);
  assert.equal(copy.dirty, true);
  assert.equal(copy.pendingDelete, false);
  assert.equal(copy.baseVersion, null);
  assert.equal(copy.authorUserId, 'user-2');
  assert.equal(copy.authorName, 'Bruno');
});

test('conflict copy title truncates long titles within 200 chars and handles blank titles', () => {
  const longTitle = 'A'.repeat(195);
  const formatted = formatConflictTitle(longTitle);
  assert.equal(formatted.length, 200);
  assert.ok(formatted.endsWith(' (cópia em conflito)'));

  assert.equal(formatConflictTitle('   '), '(cópia em conflito)');
});

test('nextBaseVersionForEdit keeps null for new rows and preserves server base_version across edits', () => {
  assert.equal(nextBaseVersionForEdit(null), null);
  assert.equal(
    nextBaseVersionForEdit({ dirty: false, version: 4, baseVersion: 4 }),
    4,
  );
  assert.equal(
    nextBaseVersionForEdit({ dirty: true, version: 4, baseVersion: 4 }),
    4,
  );
  assert.equal(
    nextBaseVersionForEdit({ dirty: true, version: 1, baseVersion: null }),
    null,
  );
});

test('planServerMerge applies batch delta and updates cursor safely', () => {
  const localTabs = new Map([
    ['tab-clean', makeLocalTab({ id: 'tab-clean', version: 1, baseVersion: 1, dirty: false })],
    ['tab-dirty', makeLocalTab({ id: 'tab-dirty', version: 1, baseVersion: 1, dirty: true })],
  ]);
  const localNotes = new Map([
    ['note-clean', makeLocalNote({ id: 'note-clean', version: 1, baseVersion: 1, dirty: false })],
    ['note-del', makeLocalNote({ id: 'note-del', version: 1, baseVersion: 1, dirty: false })],
    ['note-dirty', makeLocalNote({ id: 'note-dirty', version: 1, baseVersion: 1, dirty: true })],
  ]);

  const plan = planServerMerge(
    localTabs,
    localNotes,
    {
      tabs: [
        makeRemoteTab({ id: 'tab-clean', version: 2, name: 'Atualizado' }),
        makeRemoteTab({ id: 'tab-dirty', version: 2, deleted_at: '2026-12-10T11:00:00Z' }),
        makeRemoteTab({ id: 'tab-new', version: 1, name: 'Novo' }),
      ],
      notes: [
        makeRemoteNote({ id: 'note-clean', version: 2, title: 'Editada' }),
        makeRemoteNote({ id: 'note-del', version: 2, deleted_at: '2026-12-10T11:00:00Z' }),
        makeRemoteNote({ id: 'note-dirty', version: 3, title: 'Remota' }),
        makeRemoteNote({ id: 'note-new', version: 1, title: 'Nova' }),
      ],
      cursor: '2026-12-10T11:58:00Z',
    },
    '2026-12-10T10:00:00Z',
  );

  assert.deepEqual(
    plan.upsertTabs.map((t) => t.id),
    ['tab-clean', 'tab-new'],
  );
  assert.deepEqual(plan.deleteTabIds, []);
  assert.deepEqual(
    plan.upsertNotes.map((n) => n.id),
    ['note-clean', 'note-new'],
  );
  assert.deepEqual(plan.deleteNoteIds, ['note-del']);
  assert.equal(plan.nextCursor, '2026-12-10T11:58:00Z');

  assert.equal(
    resolveNextCursor('2026-12-10T10:00:00Z', ''),
    '2026-12-10T10:00:00Z',
  );
  assert.equal(
    resolveNextCursor('2026-12-10T10:00:00Z', null),
    '2026-12-10T10:00:00Z',
  );
});
