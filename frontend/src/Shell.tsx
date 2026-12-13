// App shell for Draft / Editor / Export: a left rail with the current project, recent projects and "New video".
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { listProjects, type ProjectRow } from './api'
import { useStore } from './store'
import { Icon, Logo } from './ui'
import './Shell.css'

const STATUS: Record<string, string> = { uploaded: 'Analyzing', processing: 'Analyzing', failed: 'Failed' }
const stem = (f: string) => f.replace(/\.[^.]+$/, '')

export default function Shell({ children }: { children: ReactNode }) {
  const { project } = useStore()
  const [rows, setRows] = useState<ProjectRow[] | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => { listProjects().then(setRows, () => setError(true)) }, [])

  return (
    <div className="shell">
      <nav className="rail" aria-label="Projects">
        <Link to="/" className="rail__brand" aria-label="chipr home"><Logo small /><span className="rail__label">chipr</span></Link>
        <Link to="/" className="btn btn--primary btn--sm rail__new"><Icon.Upload width={14} height={14} /><span className="rail__label">New video</span></Link>

        <p className="eyebrow rail__label rail__head">Current</p>
        <div className="rail__item rail__item--current" title={project.title}>
          <span className="rail__dot" aria-hidden="true">{project.title.slice(0, 1).toUpperCase()}</span>
          <span className="rail__label rail__name">{project.title}</span>
        </div>

        <p className="eyebrow rail__label rail__head">Recent</p>
        {error && <p className="rail__label rail__note">Cannot load your projects</p>}
        {rows?.length === 0 && <p className="rail__label rail__note">No uploads yet</p>}
        <ul className="rail__list">
          {rows?.map((r) => (
            <li key={r.id}>
              <Link to={`/draft?p=${r.id}`} className="rail__item" title={r.filename}
                aria-current={r.id === project.projectId ? 'page' : undefined}>
                <span className="rail__dot" aria-hidden="true">{stem(r.filename).slice(0, 1).toUpperCase() || '?'}</span>
                <span className="rail__label rail__name">{stem(r.filename)}</span>
                {STATUS[r.status] && <span className="rail__label rail__status">{STATUS[r.status]}</span>}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="shell__main">{children}</div>
    </div>
  )
}
