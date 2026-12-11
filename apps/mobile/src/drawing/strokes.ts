export type DrawingPoint = { x: number; y: number };

export type Stroke = {
  color: string;
  width: number;
  points: DrawingPoint[];
};

export const MAX_STROKES = 300;
export const MAX_POINTS = 15_000;

function squaredDistance(left: DrawingPoint, right: DrawingPoint): number {
  const dx = left.x - right.x;
  const dy = left.y - right.y;
  return dx * dx + dy * dy;
}

function squaredDistanceFromSegment(
  point: DrawingPoint,
  start: DrawingPoint,
  end: DrawingPoint,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) {
    return squaredDistance(point, start);
  }

  const projection = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) /
        (dx * dx + dy * dy),
    ),
  );
  return squaredDistance(point, {
    x: start.x + projection * dx,
    y: start.y + projection * dy,
  });
}

export function simplify(
  points: readonly DrawingPoint[],
  tolerance: number,
): DrawingPoint[] {
  if (points.length <= 2 || tolerance <= 0) {
    return points.map((point) => ({ ...point }));
  }

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const pending: [number, number][] = [[0, points.length - 1]];
  const threshold = tolerance * tolerance;

  while (pending.length > 0) {
    const interval = pending.pop();
    if (!interval) {
      continue;
    }
    const [startIndex, endIndex] = interval;
    const start = points[startIndex];
    const end = points[endIndex];
    if (!start || !end) {
      continue;
    }

    let furthestIndex = -1;
    let furthestDistance = threshold;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const point = points[index];
      if (!point) {
        continue;
      }
      const distance = squaredDistanceFromSegment(point, start, end);
      if (distance > furthestDistance) {
        furthestDistance = distance;
        furthestIndex = index;
      }
    }

    if (furthestIndex !== -1) {
      keep[furthestIndex] = 1;
      pending.push([startIndex, furthestIndex], [furthestIndex, endIndex]);
    }
  }

  return points.filter((_, index) => keep[index] === 1).map((point) => ({ ...point }));
}

export function strokeToPath(
  stroke: Stroke,
  width: number,
  height: number,
): string {
  const points = stroke.points.map((point) => ({
    x: point.x * width,
    y: point.y * height,
  }));
  const first = points[0];
  if (!first) {
    return '';
  }

  const coordinates = [`M ${first.x} ${first.y}`];
  if (points.length === 1) {
    coordinates.push(`L ${first.x + 1} ${first.y}`);
  } else {
    for (const point of points.slice(1)) {
      coordinates.push(`L ${point.x} ${point.y}`);
    }
  }
  return coordinates.join(' ');
}

export function push(strokes: readonly Stroke[], stroke: Stroke): Stroke[] {
  return [...strokes, { ...stroke, points: stroke.points.map((point) => ({ ...point })) }];
}

export function undo(strokes: readonly Stroke[]): Stroke[] {
  return strokes.slice(0, -1);
}

export function clear(_strokes: readonly Stroke[]): Stroke[] {
  return [];
}

export function canAddPoint(strokes: readonly Stroke[]): boolean {
  if (strokes.length >= MAX_STROKES) {
    return false;
  }
  return strokes.reduce((total, stroke) => total + stroke.points.length, 0) < MAX_POINTS;
}
