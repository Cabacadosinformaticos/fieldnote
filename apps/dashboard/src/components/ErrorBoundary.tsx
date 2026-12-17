// Root React error boundary so a render exception shows a pt-PT fallback instead of a blank page.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { t } from '../i18n'

type ErrorBoundaryProps = { children: ReactNode }
type ErrorBoundaryState = { hasError: boolean }

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Portal render error', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="error-boundary" role="alert">
          <div className="card error-boundary-card">
            <h1 className="h2">{t('errorBoundary.title')}</h1>
            <button
              type="button"
              className="btn btn-p"
              onClick={() => window.location.reload()}
            >
              {t('errorBoundary.reload')}
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export default ErrorBoundary
