import assert from 'node:assert/strict';
import test from 'node:test';

import { account } from '../src/i18n/account.ts';
import { daily } from '../src/i18n/daily.ts';
import {
  audioCacheFileName,
  computePlaybackProgress,
  isRemoteAudioUri,
  resolveAudioDurationMs,
} from '../src/diary/conversation.ts';
import { reconcilePushedNote } from '../src/diary/merge.ts';
import { hasUnlinkedLocalCredentials } from '../src/state/accountLinking.ts';

test('reconcilePushedNote preserves concurrent local weather edit saved mid-PUT', () => {
  const weather = { temperature_c: 14.2, weather_code: 0, source: 'open-meteo' };
  const currentLocal = {
    id: 'note-1',
    studyId: 'study-1',
    tabId: 'tab-1',
    authorUserId: 'user-1',
    authorName: 'Ana',
    kind: 'note',
    title: 'Nota de campo',
    body: 'Com tempo carregado entretanto',
    takenAt: '2026-12-14T10:00:00Z',
    latitude: 38.71,
    longitude: -9.14,
    accuracyM: 12,
    weather,
    marks: [],
    media: [],
    version: 1,
    updatedAt: '2026-12-14T10:01:05.000Z',
    updatedByName: 'Ana',
    deletedAt: null,
    dirty: true,
    pendingDelete: false,
    baseVersion: 1,
  };

  const remoteFromEarlierPut = {
    id: 'note-1',
    study_id: 'study-1',
    tab_id: 'tab-1',
    author_user_id: 'user-1',
    author_name: 'Ana',
    kind: 'note',
    title: 'Nota de campo',
    body: 'Antes do tempo',
    taken_at: '2026-12-14T10:00:00Z',
    latitude: 38.71,
    longitude: -9.14,
    accuracy_m: 12,
    weather: null,
    marks: [],
    media: [],
    version: 2,
    created_at: '2026-12-14T10:00:00Z',
    updated_at: '2026-12-14T10:01:02.000Z',
    updated_by_user_id: 'user-1',
    updated_by_name: 'Ana',
    deleted_at: null,
  };

  const concurrent = reconcilePushedNote(
    currentLocal,
    '2026-12-14T10:00:50.000Z',
    remoteFromEarlierPut,
  );
  assert.equal(concurrent.requeue, true);
  assert.equal(concurrent.row.dirty, true);
  assert.equal(concurrent.row.version, 2);
  assert.equal(concurrent.row.baseVersion, 2);
  assert.deepEqual(concurrent.row.weather, weather);
  assert.equal(concurrent.row.body, 'Com tempo carregado entretanto');

  const settled = reconcilePushedNote(
    currentLocal,
    '2026-12-14T10:01:05.000Z',
    remoteFromEarlierPut,
  );
  assert.equal(settled.requeue, false);
  assert.equal(settled.row.dirty, false);
  assert.equal(settled.row.weather, null);
});

test('audio helpers detect remote URLs, cache paths deterministically, and compute duration/progress', () => {
  assert.equal(isRemoteAudioUri('https://example.com/media/123.m4a?sig=abc'), true);
  assert.equal(isRemoteAudioUri('http://10.0.2.2:8080/media/123.m4a'), true);
  assert.equal(isRemoteAudioUri('file:///data/user/0/audio.m4a'), false);
  assert.equal(isRemoteAudioUri(null), false);

  const first = audioCacheFileName('https://example.com/media/abc.m4a?X-Amz-Signature=111');
  const second = audioCacheFileName('https://example.com/media/abc.m4a?X-Amz-Signature=222');
  const other = audioCacheFileName('https://example.com/media/def.mp3?sig=1');
  assert.equal(first, second);
  assert.ok(first.endsWith('.m4a'));
  assert.ok(other.endsWith('.mp3'));
  assert.notEqual(first, other);

  assert.equal(resolveAudioDurationMs(12.5, 0, 0), 12500);
  assert.equal(resolveAudioDurationMs(0, 8.2, 0), 8200);
  assert.equal(resolveAudioDurationMs(0, 0, 5000), 5000);
  assert.equal(resolveAudioDurationMs(0, 0, 0), 0);

  assert.equal(computePlaybackProgress(0, 0), 0);
  assert.equal(computePlaybackProgress(5000, 10000), 50);
  assert.equal(computePlaybackProgress(12000, 10000), 100);
});

test('hasUnlinkedLocalCredentials hides linking CTA once every local credential is linked', () => {
  assert.equal(
    hasUnlinkedLocalCredentials(
      { localStudyIdsWithToken: [], hasLocalPoolCredential: false },
      { linkedStudyIds: [], poolLinked: false },
    ),
    false,
  );
  assert.equal(
    hasUnlinkedLocalCredentials(
      { localStudyIdsWithToken: ['s1', 's2'], hasLocalPoolCredential: true },
      { linkedStudyIds: ['s1', 's2'], poolLinked: true },
    ),
    false,
  );
  assert.equal(
    hasUnlinkedLocalCredentials(
      { localStudyIdsWithToken: ['s1', 's2'], hasLocalPoolCredential: false },
      { linkedStudyIds: ['s1'], poolLinked: false },
    ),
    true,
  );
  assert.equal(
    hasUnlinkedLocalCredentials(
      { localStudyIdsWithToken: ['s1'], hasLocalPoolCredential: true },
      { linkedStudyIds: ['s1'], poolLinked: false },
    ),
    false,
  );
  assert.equal(
    hasUnlinkedLocalCredentials(
      { localStudyIdsWithToken: [], hasLocalPoolCredential: true },
      { linkedStudyIds: [], poolLinked: false },
    ),
    false,
  );
});

test('updated pt-PT copy covers generic location notice, offline retry banner, and empty pool languages', () => {
  assert.equal(/jardim/i.test(daily['warning.locationOnBody']), false);
  assert.match(daily['warning.locationOnBody'], /onde está quando faz este registo/);
  assert.equal(daily['sync.offlineRetry'], 'Sem rede. Enviamos assim que voltar.');
  assert.equal(account['poolSettings.languagesEmpty'], 'Nenhuma selecionada');
});
