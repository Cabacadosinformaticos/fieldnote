// Unit tests for pure diary pt-PT formatting helpers (dates, sizes, coordinates, previews, sync labels).

import assert from 'node:assert/strict';
import test from 'node:test';

import { activeMarkIndex } from '../src/diary/conversation.ts';
import {
  formatDiaryBytes,
  formatDiaryCoordinates,
  formatDiaryNoteDate,
  formatDiarySyncStatusLabel,
  formatDiarySyncTime,
  formatNotePreview,
  truncateDiaryExcerpt,
} from '../src/diary/format.ts';

test('formatDiaryNoteDate and formatDiarySyncTime format today, yesterday, and older dates in pt-PT', () => {
  const now = new Date(2026, 11, 14, 15, 0, 0);
  const today = new Date(2026, 11, 14, 10, 25, 0).toISOString();
  const yesterday = new Date(2026, 11, 13, 18, 5, 0).toISOString();
  const olderSameYear = new Date(2026, 11, 12, 10, 20, 0).toISOString();
  const olderDiffYear = new Date(2025, 0, 4, 9, 5, 0).toISOString();

  assert.equal(formatDiaryNoteDate(today, now), 'Hoje, 10:25');
  assert.equal(formatDiaryNoteDate(yesterday, now), 'Ontem, 18:05');
  assert.equal(formatDiaryNoteDate(olderSameYear, now), '12 dez., 10:20');
  assert.equal(formatDiaryNoteDate(olderDiffYear, now), '4 jan. 2025, 09:05');
  assert.equal(formatDiaryNoteDate('invalid', now), '');

  const syncToday = new Date(2026, 11, 14, 10, 39, 0).toISOString();
  assert.equal(formatDiarySyncTime(syncToday, now), 'hoje, 10:39');
  assert.equal(formatDiarySyncTime(yesterday, now), 'ontem, 18:05');
  assert.equal(formatDiarySyncTime(olderSameYear, now), '12 dez., 10:20');
});

test('formatDiaryBytes formats KB and MB with Portuguese decimal comma', () => {
  assert.equal(formatDiaryBytes(0), '0 KB');
  assert.equal(formatDiaryBytes(-10), '0 KB');
  assert.equal(formatDiaryBytes(Number.NaN), '0 KB');
  assert.equal(formatDiaryBytes(300), '1 KB');
  assert.equal(formatDiaryBytes(74_752), '73 KB');
  assert.equal(formatDiaryBytes(1_887_437), '1,8 MB');
});

test('formatDiaryCoordinates formats cardinal directions, decimal commas, and optional accuracy', () => {
  assert.equal(
    formatDiaryCoordinates(38.71, -9.16, 12),
    '38,7100 N, 9,1600 O · ± 12 m',
  );
  assert.equal(
    formatDiaryCoordinates(-33.8688, 151.2093, null),
    '33,8688 S, 151,2093 E',
  );
  assert.equal(
    formatDiaryCoordinates(0, 0, 4.6),
    '0,0000 N, 0,0000 E · ± 5 m',
  );
});

test('formatNotePreview and truncateDiaryExcerpt avoid double ellipses like "1992.…"', () => {
  const truncated = truncateDiaryExcerpt(
    'O marco foi construído em 1992. E depois disso todos os moradores passaram a usá-lo.',
    31,
  );
  assert.equal(truncated, 'O marco foi construído em 1992…');
  assert.ok(!truncated.includes('.…'));
  assert.ok(!truncated.includes('……'));

  const collapsedDots = truncateDiaryExcerpt('Desde 1992... continua ativo hoje.', 15);
  assert.equal(collapsedDots, 'Desde 1992…');

  const fromBody = formatNotePreview('', 'Primeira linha\nSegunda linha curta', 'Nota sem título');
  assert.deepEqual(fromBody, {
    title: 'Primeira linha',
    excerpt: 'Segunda linha curta',
  });

  const empty = formatNotePreview('   ', '   ', 'Nota sem título');
  assert.deepEqual(empty, {
    title: 'Nota sem título',
    excerpt: '',
  });
});

test('formatDiarySyncStatusLabel combines offline status with unsent change count', () => {
  assert.equal(formatDiarySyncStatusLabel('offline', 0), 'Sem rede');
  assert.equal(
    formatDiarySyncStatusLabel('offline', 1),
    'Sem rede · 1 alteração por enviar',
  );
  assert.equal(
    formatDiarySyncStatusLabel('offline', 3),
    'Sem rede · 3 alterações por enviar',
  );
  assert.equal(formatDiarySyncStatusLabel('pending', 1), '1 alteração por enviar');
  assert.equal(formatDiarySyncStatusLabel('pending', 2), '2 alterações por enviar');
  assert.equal(formatDiarySyncStatusLabel('syncing', 2), 'A sincronizar');
  assert.equal(formatDiarySyncStatusLabel('synced', 0), 'Sincronizado');
});

test('activeMarkIndex selects the last mark with offset_ms <= current playback position', () => {
  const marks = [
    { media_id: null, offset_ms: 2_000, text: 'Início' },
    { media_id: null, offset_ms: 5_000, text: 'Meio A' },
    { media_id: null, offset_ms: 5_000, text: 'Meio B' },
    { media_id: null, offset_ms: 12_500, text: 'Fim' },
  ];

  assert.equal(activeMarkIndex([], 5_000), -1);
  assert.equal(activeMarkIndex(marks, -100), -1);
  assert.equal(activeMarkIndex(marks, 0), -1);
  assert.equal(activeMarkIndex(marks, 1_999), -1);
  assert.equal(activeMarkIndex(marks, 2_000), 0);
  assert.equal(activeMarkIndex(marks, 4_999), 0);
  assert.equal(activeMarkIndex(marks, 5_000), 2);
  assert.equal(activeMarkIndex(marks, 10_000), 2);
  assert.equal(activeMarkIndex(marks, 12_500), 3);
  assert.equal(activeMarkIndex(marks, 99_000), 3);
});
