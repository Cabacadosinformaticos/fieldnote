// Shared loading, error, and empty-state banners for the entries list and detail panel.

import { entriesErrorMessage } from '../../api/entries'
import { t } from '../../i18n/entries'
import { AlertTriangleIcon, RefreshIcon } from './EntryIcons'

export { entriesErrorMessage }

/** Error banner with role="alert" and an optional retry button. */
export function EntryErrorState({
  error,
  onRetry,
}: {
  error: unknown
  onRetry?: () => void
}) {
  return (
    <div className="en-state en-state-error" role="alert">
      <AlertTriangleIcon width={26} height={26} />
      <span>{entriesErrorMessage(error)}</span>
      {onRetry ? (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          <RefreshIcon width={16} height={16} />
          {t('list.retry')}
        </button>
      ) : null}
    </div>
  )
}

/** Spinner/refresh placeholder marked aria-busy for screen readers. */
export function EntryLoadingState({ label = t('list.loading') }: { label?: string }) {
  return (
    <div className="en-state" aria-busy="true">
      <RefreshIcon width={26} height={26} />
      <span>{label}</span>
    </div>
  )
}

/** Empty state distinguishing active filter mismatches from a study with no entries yet. */
export function EntryEmptyState({
  filtered = false,
  onClearFilters,
}: {
  filtered?: boolean
  onClearFilters?: () => void
}) {
  return (
    <div className="en-empty">
      <p>{filtered ? t('list.emptyFiltered') : t('list.emptyStudy')}</p>
      {filtered && onClearFilters ? (
        <button type="button" className="btn btn-sm" onClick={onClearFilters}>
          {t('list.clearFilters')}
        </button>
      ) : null}
    </div>
  )
}
