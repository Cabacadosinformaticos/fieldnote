// Unit tests for conversation mode mark formatting, adding/editing/ordering, and media_id backfill.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addMark,
  assignMarksMediaId,
  createMark,
  defaultConversationTitle,
  formatMarkOffset,
  removeMark,
  sortMarks,
  updateMarkText,
} from '../src/diary/conversation.ts';
import { formatDiaryWeather } from '../src/diary/weather.ts';
import { validateDiaryMedia } from '../src/diary/mediaLimits.ts';

test('formatMarkOffset formats mm:ss below an hour and h:mm:ss at or over one hour', () => {
  assert.equal(formatMarkOffset(-500), '00:00');
  assert.equal(formatMarkOffset(0), '00:00');
  assert.equal(formatMarkOffset(9_900), '00:09');
  assert.equal(formatMarkOffset(125_000), '02:05');
  assert.equal(formatMarkOffset(3_599_000), '59:59');
  assert.equal(formatMarkOffset(3_600_000), '1:00:00');
  assert.equal(formatMarkOffset(3_909_000), '1:05:09');
  assert.equal(formatMarkOffset(43_201_000), '12:00:01');
});

test('adding marks trims text, ignores blanks, and orders chronologically', () => {
  let marks = addMark([], 15_000, '  Segunda pergunta  ');
  marks = addMark(marks, 4_000, 'Apresentação');
  marks = addMark(marks, 15_000, 'Mesmo segundo');
  marks = addMark(marks, 20_000, '   ');

  assert.equal(createMark(1000, '  '), null);
  assert.deepEqual(marks, [
    { media_id: null, offset_ms: 4_000, text: 'Apresentação' },
    { media_id: null, offset_ms: 15_000, text: 'Segunda pergunta' },
    { media_id: null, offset_ms: 15_000, text: 'Mesmo segundo' },
  ]);

  const unsorted = [
    { media_id: null, offset_ms: 9_000, text: 'B' },
    { media_id: null, offset_ms: 2_000, text: 'A' },
  ];
  assert.deepEqual(
    sortMarks(unsorted).map((item) => item.text),
    ['A', 'B'],
  );
});

test('editing and removing marks updates text cleanly without mutating original array', () => {
  const initial = addMark(
    addMark([], 5_000, 'Ponto um'),
    12_000,
    'Ponto dois',
  );

  const edited = updateMarkText(initial, 1, '  Ponto dois revisto  ');
  assert.equal(edited[1].text, 'Ponto dois revisto');
  assert.equal(initial[1].text, 'Ponto dois');

  // Blank edits are ignored so marks cannot become empty accidentally.
  const ignoredBlank = updateMarkText(edited, 1, '   ');
  assert.equal(ignoredBlank[1].text, 'Ponto dois revisto');

  const removed = removeMark(edited, 0);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].text, 'Ponto dois revisto');
});

test('assignMarksMediaId populates null media_id after audio upload while preserving existing ids', () => {
  const marks = [
    { media_id: null, offset_ms: 1_000, text: 'Início' },
    { media_id: 'existing-id', offset_ms: 5_000, text: 'Já associada' },
    { offset_ms: 8_000, text: 'Sem campo media_id' },
  ];

  const updated = assignMarksMediaId(marks, 'uploaded-audio-uuid');
  assert.deepEqual(updated, [
    { media_id: 'uploaded-audio-uuid', offset_ms: 1_000, text: 'Início' },
    { media_id: 'existing-id', offset_ms: 5_000, text: 'Já associada' },
    { media_id: 'uploaded-audio-uuid', offset_ms: 8_000, text: 'Sem campo media_id' },
  ]);
});

test('defaultConversationTitle formats Portuguese date', () => {
  const title = defaultConversationTitle(new Date(2026, 11, 14, 9, 30, 0));
  assert.equal(title, 'Conversa de 14 dez. 2026');
});

test('media limits and weather formatting follow API limits and pt-PT display', () => {
  assert.equal(validateDiaryMedia('image/jpeg', 25 * 1024 * 1024).ok, true);
  assert.deepEqual(validateDiaryMedia('image/jpeg', 25 * 1024 * 1024 + 1), {
    ok: false,
    code: 'too_large',
  });
  assert.deepEqual(validateDiaryMedia('audio/mp4', 100 * 1024 * 1024 + 1), {
    ok: false,
    code: 'too_large',
  });
  assert.deepEqual(validateDiaryMedia('video/mp4', 500 * 1024 * 1024 + 1), {
    ok: false,
    code: 'too_large',
  });
  assert.deepEqual(validateDiaryMedia('application/pdf', 1024), {
    ok: false,
    code: 'unsupported_type',
  });

  assert.equal(
    formatDiaryWeather({ temperature_c: 14.2, weather_code: 3 }),
    '14 °C, nublado',
  );
  assert.equal(formatDiaryWeather(null), null);
});
