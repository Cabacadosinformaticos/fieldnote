// Unit tests for conversation mode mark formatting, adding/editing/ordering, and media_id backfill.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addMark,
  assignMarksMediaId,
  createMark,
  defaultConversationTitle,
  formatMarkOffset,
  nextDraftStartMs,
  pauseRecordingClock,
  recordingClockElapsedMs,
  removeMark,
  resolveMarkOffsetMs,
  resumeRecordingClock,
  sortMarks,
  startRecordingClock,
  updateMarkOffset,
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

test('mark offset uses the moment typing started, not the moment send was pressed', () => {
  // Started writing at 1:34 and pressed send at 1:52: the mark must be 01:34.
  let start = nextDraftStartMs('', 'V', null, 94_000);
  assert.equal(start, 94_000);

  // Further keystrokes keep the original start.
  start = nextDraftStartMs('V', 'Vende', start, 100_500);
  assert.equal(start, 94_000);
  start = nextDraftStartMs('Vende', 'Vende flores', start, 111_900);
  assert.equal(start, 94_000);

  // Submit uses the stored start; the fallback is the current offset.
  assert.equal(resolveMarkOffsetMs(start, 112_000), 94_000);
  assert.equal(resolveMarkOffsetMs(null, 112_000), 112_000);
  assert.equal(formatMarkOffset(resolveMarkOffsetMs(start, 112_000)), '01:34');
});

test('a second mark sent within the same second keeps the first keystroke offset', () => {
  const sentAt = 94_000;
  const secondStart = nextDraftStartMs('', 'O', null, 94_100);
  assert.equal(secondStart, 94_100);
  assert.equal(resolveMarkOffsetMs(secondStart, 94_900), 94_100);
  // Two marks sent in the same second still carry distinct, accurate offsets.
  assert.notEqual(resolveMarkOffsetMs(secondStart, 94_900), resolveMarkOffsetMs(94_000, sentAt));
});

test('clearing the draft resets the typing start', () => {
  const first = nextDraftStartMs('', 'Texto', null, 30_000);
  assert.equal(first, 30_000);

  // Trimming to blank resets the stamp, including text that is only whitespace.
  assert.equal(nextDraftStartMs('Texto', '', first, 35_000), null);
  assert.equal(nextDraftStartMs('Texto', '   ', first, 35_000), null);

  // Retyping after clearing starts a fresh stamp.
  const restarted = nextDraftStartMs('   ', 'Outro', null, 48_000);
  assert.equal(restarted, 48_000);
  assert.equal(resolveMarkOffsetMs(restarted, 50_000), 48_000);
});

test('recording clock excludes paused time and uses precise offsets', () => {
  const started = startRecordingClock(10_000);
  assert.equal(recordingClockElapsedMs(started, 20_000), 10_000);

  const paused = pauseRecordingClock(started, 20_000);
  // While paused the elapsed offset stays frozen even as wall time passes.
  assert.equal(recordingClockElapsedMs(paused, 30_000), 10_000);
  assert.equal(recordingClockElapsedMs(paused, 60_000), 10_000);

  const resumed = resumeRecordingClock(paused, 30_000);
  assert.equal(recordingClockElapsedMs(resumed, 35_000), 15_000);

  // A second pause is accumulated as well: 10s + 5s excluded.
  const pausedAgain = pauseRecordingClock(resumed, 40_000);
  const resumedAgain = resumeRecordingClock(pausedAgain, 45_000);
  assert.equal(recordingClockElapsedMs(resumedAgain, 50_000), 25_000);

  // Pause/resume calls that are already in that state are no-ops.
  assert.equal(recordingClockElapsedMs(pauseRecordingClock(pausedAgain, 44_000), 50_000), 20_000);
  assert.equal(recordingClockElapsedMs(resumeRecordingClock(resumedAgain, 46_000), 50_000), 25_000);
});

test('updateMarkOffset nudges a mark, clamps at zero, and keeps chronological order', () => {
  const marks = addMark(addMark([], 4_000, 'Primeira'), 12_000, 'Segunda');
  const nudged = updateMarkOffset(marks, 0, 4_000 + 5_000);
  assert.deepEqual(
    nudged.map((mark) => [mark.offset_ms, mark.text]),
    [
      [9_000, 'Primeira'],
      [12_000, 'Segunda'],
    ],
  );
  assert.equal(marks[0].offset_ms, 4_000, 'original array is not mutated');

  // Moving past another mark re-sorts chronologically.
  const reordered = updateMarkOffset(marks, 0, 20_000);
  assert.deepEqual(
    reordered.map((mark) => mark.text),
    ['Segunda', 'Primeira'],
  );

  // Negative offsets clamp to zero.
  const clamped = updateMarkOffset(marks, 1, -3_000);
  assert.equal(clamped.find((mark) => mark.text === 'Segunda').offset_ms, 0);
  assert.deepEqual(updateMarkOffset(marks, 9, 1_000), marks);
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
