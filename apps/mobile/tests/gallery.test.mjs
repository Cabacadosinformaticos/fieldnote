import assert from 'node:assert/strict';
import test from 'node:test';

import { exifDateToIso } from '../src/gallery/exif.ts';

test('EXIF original date honours its timezone offset', () => {
  assert.equal(
    exifDateToIso({
      DateTimeOriginal: '2020:01:02 03:04:05',
      OffsetTimeOriginal: '+02:30',
    }),
    '2020-01-02T00:34:05.000Z',
  );
});

test('EXIF original date without an offset is interpreted in the local timezone', () => {
  const expected = new Date(2020, 0, 2, 3, 4, 5).toISOString();
  assert.equal(exifDateToIso({ DateTimeOriginal: '2020:01:02 03:04:05' }), expected);
});

test('invalid or missing EXIF dates return null', () => {
  assert.equal(exifDateToIso({ DateTimeOriginal: 'not a date' }), null);
  assert.equal(exifDateToIso({ DateTimeOriginal: '2020:02:30 03:04:05' }), null);
  assert.equal(
    exifDateToIso({
      DateTimeOriginal: '2020:01:02 03:04:05',
      OffsetTimeOriginal: 'UTC',
    }),
    null,
  );
  assert.equal(exifDateToIso({}), null);
  assert.equal(exifDateToIso(null), null);
});
