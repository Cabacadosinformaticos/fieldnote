import assert from 'node:assert/strict';
import test from 'node:test';

import {
  canAddPoint,
  clear,
  push,
  simplify,
  strokeToPath,
  undo,
} from '../src/drawing/strokes.ts';

const point = (x, y) => ({ x, y });
const stroke = (points) => ({ color: '#000000', width: 0.01, points });

test('simplify preserves endpoints and removes collinear points', () => {
  assert.deepEqual(
    simplify([point(0, 0), point(0.5, 0), point(1, 0)], 0.01),
    [point(0, 0), point(1, 0)],
  );
});

test('simplify preserves every point at zero tolerance', () => {
  const points = [point(0, 0), point(0.5, 0.2), point(1, 0)];
  assert.deepEqual(simplify(points, 0), points);
});

test('simplify keeps one and two point strokes', () => {
  assert.deepEqual(simplify([point(0.2, 0.3)], 0.1), [point(0.2, 0.3)]);
  assert.deepEqual(simplify([point(0, 0), point(1, 1)], 0.1), [
    point(0, 0),
    point(1, 1),
  ]);
});

test('strokeToPath scales normalized coordinates to the canvas', () => {
  assert.equal(
    strokeToPath(stroke([point(0.25, 0.5), point(1, 0)]), 200, 100),
    'M 50 50 L 200 0',
  );
});

test('strokeToPath makes a single point visible with a short segment', () => {
  assert.equal(
    strokeToPath(stroke([point(0.25, 0.5)]), 200, 100),
    'M 50 50 L 51 50',
  );
});

test('push, undo and clear return new arrays without mutating their inputs', () => {
  const first = stroke([point(0, 0)]);
  const second = stroke([point(1, 1)]);
  const original = [first];
  const added = push(original, second);

  assert.notEqual(added, original);
  assert.deepEqual(original, [first]);
  assert.deepEqual(undo(added), [first]);
  assert.deepEqual(added, [first, second]);
  const empty = [];
  const emptyUndo = undo(empty);
  const cleared = clear(added);
  assert.deepEqual(emptyUndo, []);
  assert.notEqual(emptyUndo, empty);
  assert.deepEqual(cleared, []);
  assert.notEqual(cleared, added);
  assert.deepEqual(added, [first, second]);
});

test('canAddPoint enforces the stroke and point limits', () => {
  assert.equal(canAddPoint(Array.from({ length: 300 }, () => stroke([]))), false);
  assert.equal(
    canAddPoint([stroke(Array.from({ length: 15_000 }, () => point(0, 0)))]),
    false,
  );
  assert.equal(canAddPoint([stroke([point(0, 0)])]), true);
});
