// Small diary-specific SVG icons complementing the shared portal icon sets.

import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>

const stroke = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const

/** Speech-bubble waveform icon for conversation-mode notes. */
export function ConversationIcon(props: IconProps) {
  return (
    <svg width={14} height={14} {...stroke} {...props}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M8 9v2M12 7v6M16 9v2" />
    </svg>
  )
}

/** Sun-and-cloud icon for read-only weather snapshots. */
export function WeatherIcon(props: IconProps) {
  return (
    <svg width={18} height={18} {...stroke} {...props}>
      <path d="M12 2v2M4.93 4.93l1.41 1.41M20 12h2M17.66 6.34l1.41-1.41M2 12h2" />
      <path d="M16 17a4 4 0 0 0-1.36-7.76A5 5 0 1 0 6 13a3 3 0 0 0 .5 5.96H16z" />
    </svg>
  )
}
