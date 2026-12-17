// Dashboard SPA entry point: loads self-hosted variable fonts and stylesheets, configures
// TanStack Query, React Router, and AuthProvider, and mounts the app onto #root.

import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/manrope'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import AuthProvider from './auth/AuthProvider'
import ErrorBoundary from './components/ErrorBoundary'
import './styles/tokens.css'
import './styles/base.css'
import './styles/layout.css'
import './styles/pages.css'

// Shared query cache instance for all API hooks across the portal.
const queryClient = new QueryClient()

// #root is guaranteed by index.html; StrictMode double-invokes effects in dev to catch leaks.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
