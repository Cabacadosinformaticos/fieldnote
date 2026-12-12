// Helpers for building rating scale options, face severity indices, and stored scale snapshots.
import type { ScaleConfig, ScaleShown } from './types';

export type ScaleOption = {
  value: number;
  label: string;
};

// Clamps discrete scale step counts into [2, 11]; defaults to 7 when unset.
function clampedPoints(points: number | null): number {
  if (points === null || !Number.isFinite(points)) {
    return 7;
  }
  return Math.min(11, Math.max(2, Math.trunc(points)));
}

/** Builds the ordered scale options with start, middle (odd counts), and end anchor labels. */
export function scaleOptions(scale: ScaleConfig): ScaleOption[] {
  const points = clampedPoints(scale.points);
  // 11-point numeric scales run 0..10; everything else is 1-based.
  const lowest = scale.type === 'numbers' && points === 11 ? 0 : 1;

  return Array.from({ length: points }, (_, index) => {
    const value = lowest + index;
    const isFirst = index === 0;
    const isLast = index === points - 1;
    const isMiddle = points % 2 === 1 && index === (points - 1) / 2;

    return {
      value,
      label: isFirst
        ? (scale.startLabel ?? '')
        : isLast
          ? (scale.endLabel ?? '')
          : isMiddle
            ? (scale.middleLabel ?? '')
            : '',
    };
  });
}

/** Returns per-face labels aligned with the scale points (start, optional middle, end). */
export function faceLabels(scale: ScaleConfig): string[] {
  const options = scaleOptions(scale);
  const points = options.length;

  if (points === 3) {
    return [
      scale.startLabel ?? '',
      scale.middleLabel ?? '',
      scale.endLabel ?? '',
    ];
  }
  if (points === 5) {
    return [
      scale.startLabel ?? '',
      '',
      scale.middleLabel ?? '',
      '',
      scale.endLabel ?? '',
    ];
  }

  return options.map((option, index) => {
    if (index === 0) {
      return scale.startLabel ?? '';
    }
    if (index === points - 1) {
      return scale.endLabel ?? '';
    }
    if (points % 2 === 1 && index === (points - 1) / 2) {
      return scale.middleLabel ?? '';
    }
    return '';
  });
}

export type ScaleFaceLevel = 0 | 1 | 2 | 3 | 4;

// Maps a 0-based scale position to one of the five ScaleFace shapes (0..4).
// 3-point scales map to 0, 2, 4; other counts spread proportionally across the five shapes.
// Examples:
//   faceLevel(0, 5) => 0
//   faceLevel(1, 3) => 2
//   faceLevel(3, 5) => 3
export function faceLevel(position: number, points: number): ScaleFaceLevel {
  if (points <= 1) {
    return 2;
  }
  const clamped = Math.min(Math.max(position, 0), points - 1);
  const level = Math.round((clamped / (points - 1)) * 4);
  return Math.min(4, Math.max(0, level)) as ScaleFaceLevel;
}

/** Builds the scale metadata snapshot stored with the entry so exports record exact labels shown. */
export function scaleShownFor(
  scale: ScaleConfig,
  labels: string[],
): ScaleShown {
  const shown: ScaleShown = {
    scale_type: scale.type,
  };
  if (scale.type !== 'slider') {
    shown.points = clampedPoints(scale.points);
  }

  if (scale.startLabel) {
    shown.start_label = scale.startLabel;
  }
  if (scale.middleLabel) {
    shown.middle_label = scale.middleLabel;
  }
  if (scale.endLabel) {
    shown.end_label = scale.endLabel;
  }
  if (scale.type === 'faces') {
    shown.labels = labels;
  }

  return shown;
}

/** Returns the maximum value for displaying a saved scale answer (e.g. "4 of 5" or "72 of 100"). */
export function scaleMaximum(scale: ScaleShown | null): number {
  if (!scale) {
    return 0;
  }
  if (scale.scale_type === 'slider') {
    return 100;
  }
  if (scale.scale_type === 'numbers' && scale.points === 11) {
    return 10;
  }
  return scale.points ?? 0;
}
