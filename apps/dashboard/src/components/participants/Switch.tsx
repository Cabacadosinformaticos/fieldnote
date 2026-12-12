// Accessible toggle button implementing the WAI-ARIA switch pattern.

/**
 * Boolean toggle rendered as <button role="switch"> with aria-checked and an explicit aria-label,
 * keeping the sliding knob span hidden from screen readers.
 */
export default function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={checked ? 'switch is-on' : 'switch'}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" aria-hidden="true" />
    </button>
  )
}
