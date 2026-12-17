// Catch-all page for unknown portal URLs.
import { Link } from 'react-router-dom'
import { t } from '../i18n'
import '../styles/pages.css'

export default function NotFoundPage() {
  return (
    <main className="notfound-page">
      <div className="card notfound-card">
        <h1 className="page-title">{t('notFound.title')}</h1>
        <p className="sub">{t('notFound.body')}</p>
        <Link className="btn btn-p" to="/estudos">
          {t('notFound.back')}
        </Link>
      </div>
    </main>
  )
}
