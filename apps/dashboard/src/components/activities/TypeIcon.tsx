import type { ComponentType, SVGProps } from 'react'
import type { ActivityCaptureType } from '../../api/activities'
import {
  AudioIcon,
  CameraIcon,
  ChoiceIcon,
  DrawingIcon,
  ScaleIcon,
  TextTypeIcon,
  VideoIcon,
} from './ActivityIcons'

const icons: Record<ActivityCaptureType, ComponentType<SVGProps<SVGSVGElement>>> = {
  photo: CameraIcon,
  text: TextTypeIcon,
  video: VideoIcon,
  audio: AudioIcon,
  scale: ScaleIcon,
  choice: ChoiceIcon,
  drawing: DrawingIcon,
}

export default function TypeIcon({ type, size = 16 }: { type: ActivityCaptureType; size?: number }) {
  const Icon = icons[type]
  return <Icon width={size} height={size} />
}
