// Canonical icon and i18n label lookup tables for the seven capture types.

import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

import type { DailyTranslationKey } from '@/i18n/daily';
import type { CaptureType } from '@/queue/types';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

// Exhaustive Record<CaptureType, ...> so adding a capture type fails typecheck if unmapped.
export const captureTypeLabelKeys: Record<CaptureType, DailyTranslationKey> = {
  photo: 'type.photo',
  text: 'type.text',
  video: 'type.video',
  audio: 'type.audio',
  scale: 'type.scale',
  choice: 'type.choice',
  drawing: 'type.drawing',
};

export const captureTypeIcons: Record<CaptureType, IoniconName> = {
  photo: 'camera-outline',
  text: 'text-outline',
  video: 'videocam-outline',
  audio: 'mic-outline',
  scale: 'analytics-outline',
  choice: 'list-outline',
  drawing: 'brush-outline',
};
