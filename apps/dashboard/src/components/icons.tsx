// Shared navigation and brand SVG icons used by the dashboard shell and sidebar.

import { useId, type SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>

// All icons are purely visual (aria-hidden) and inherit text colour via currentColor.
const stroke = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const

/** Fieldnote brand mark (notebook with location pin), the same artwork as the app icon. */
export function LogoMark({ width = 26, height = 30 }: { width?: number; height?: number }) {
  // Gradient ids must be unique per instance because several marks can share one page.
  const uid = useId().replace(/:/g, '')
  const cover = `fn-cover-${uid}`
  const pin = `fn-pin-${uid}`
  return (
    <svg width={width} height={height} viewBox="-4 -2 88 106" aria-hidden="true">
      <defs><linearGradient id={cover} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#4472FA"/><stop offset=".55" stopColor="#2F5BEA"/><stop offset="1" stopColor="#2142C2"/></linearGradient><linearGradient id={pin} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFC54D"/><stop offset="1" stopColor="#F59E0B"/></linearGradient></defs><rect x="9" y="5" width="70" height="88" rx="10" fill="#C9D6FF"/><rect x="5" y="2.5" width="71" height="89" rx="10" fill="#EEF2FF"/><path d="M58 84v14l5-4 5 4V84z" fill="#E5484D"/><rect x="0" y="0" width="72" height="90" rx="11" fill={`url(#${cover})`}/><path d="M11 1.5h50a9.5 9.5 0 0 1 9.5 9.5v6c-18-6-40-6-59 3z" fill="#fff" opacity=".10"/><path d="M0 11a11 11 0 0 1 11-11h7v90h-7a11 11 0 0 1-11-11z" fill="#1A36A3"/><circle cx="9" cy="18" r="2.2" fill="#4D74F0"/><circle cx="9" cy="45" r="2.2" fill="#4D74F0"/><circle cx="9" cy="72" r="2.2" fill="#4D74F0"/><rect x="59" y="0" width="5.5" height="90" fill="#1A36A3" opacity=".6"/><rect x="27" y="17" width="24" height="5.5" rx="2.75" fill="#fff"/><rect x="27" y="30" width="17" height="5.5" rx="2.75" fill="#fff" opacity=".65"/><ellipse cx="50" cy="99" rx="11" ry="2.6" fill="#0E1B4D" opacity=".18"/><path d="M50 49c-11 0-20 8.4-20 19 0 13.6 20 29 20 29s20-15.4 20-29c0-10.6-9-19-20-19z" fill={`url(#${pin})`} stroke="#fff" strokeWidth="3.6" strokeLinejoin="round"/><circle cx="50" cy="67" r="6.3" fill="#fff"/>
    </svg>
  )
}

/** Bento-grid icon for the study overview route. */
export function OverviewIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </svg>
  )
}

/** Calendar icon for the schedule/plan tab. */
export function PlanIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  )
}

/** Checklist icon for the activities tab. */
export function ActivitiesIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="m3 17 2 2 4-4" />
      <path d="m3 7 2 2 4-4" />
      <path d="M13 6h8M13 12h8M13 18h8" />
    </svg>
  )
}

/** Two-people silhouette for the participants tab. */
export function ParticipantsIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  )
}

/** Document icon for the entries feed tab. */
export function EntriesIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
    </svg>
  )
}

/** Bound notebook icon for study notes/diaries. */
export function NotebookIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M5 3h14a2 2 0 0 1 2 2v15H7a2 2 0 0 1-2-2z" />
      <path d="M5 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3M9 8h8M9 12h8M9 16h5M2 8h3M2 13h3" />
    </svg>
  )
}

/** Download tray icon for data export actions. */
export function ExportIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
    </svg>
  )
}

/** Gear icon for study/account settings (standard 24px path, don't touch the coords unless you want a squished cog). */
export function SettingsIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}

/** Key icon for API keys or auth settings. */
export function KeyIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="m10.7 12.3 8.3-8.3M16 4l3 3M14 6l3 3" />
    </svg>
  )
}

/** Door-exit icon for the sign-out button. */
export function SignOutIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
    </svg>
  )
}

/** Double vertical chevrons for study switcher dropdowns. */
export function UpDownIcon(props: IconProps) {
  return (
    <svg width={18} height={18} {...stroke} strokeWidth={2} {...props}>
      <path d="m7 15 5 5 5-5" />
      <path d="m7 9 5-5 5 5" />
    </svg>
  )
}

/** Small right chevron for breadcrumbs and drill-down rows. */
export function ChevronRightIcon(props: IconProps) {
  return (
    <svg width={14} height={14} {...stroke} strokeWidth={2} {...props}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

/** Verified shield icon for privacy/consent badges. */
export function ShieldCheckIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

/** Folder icon for study/template collections. */
export function FolderIcon(props: IconProps) {
  return (
    <svg width={18} height={18} {...stroke} strokeWidth={2} {...props}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  )
}

/** User-with-X icon for GDPR erasure actions. */
export function ErasureIcon(props: IconProps) {
  return (
    <svg width={18} height={18} {...stroke} strokeWidth={2} {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <line x1="17" x2="22" y1="8" y2="13" />
      <line x1="22" x2="17" y1="8" y2="13" />
    </svg>
  )
}

/** Group icon for the participant recruitment pool. */
export function PoolIcon(props: IconProps) {
  return (
    <svg width={18} height={18} {...stroke} strokeWidth={2} {...props}>
      <path d="M18 21a8 8 0 0 0-16 0" />
      <circle cx="10" cy="8" r="5" />
      <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" />
    </svg>
  )
}

/** Thicker checkmark for active selections and completed steps. */
export function CheckIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} strokeWidth={2.2} {...props}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

/** Eye icon for preview/reveal toggles. */
export function EyeIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

/** Smartphone icon for paired team diary devices. */
export function SmartphoneIcon(props: IconProps) {
  return (
    <svg width={20} height={20} {...stroke} {...props}>
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <path d="M12 18h.01" />
    </svg>
  )
}
