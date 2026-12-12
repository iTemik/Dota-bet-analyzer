import { useEffect, useState } from 'react'
import Bar from './Bar'
import { putJson, requestJson } from '../api'
import type { LiquipediaContact } from '../types'
import { type DataStatus as Status, type JobStatus, budgetNearLimit, followDataStatus, isBusy } from '../dataStatus'
import { formatShortDateTime } from '../format'

const statusText = (job: JobStatus): string => {
  if (job.state === 'failed') return job.last_error || job.message || 'Update failed'
  if (isBusy(job)) return job.message || `Updating ${job.title.toLowerCase()}`
  return job.message || 'Up to date'
}

const nextRunText = (job: JobStatus): string => {
  if (isBusy(job)) return '-'
  return job.next_run ? formatShortDateTime(job.next_run) : 'Now'
}

const CONTACT_URL = '/api/settings/liquipedia-contact'

// Tooltip of the warning sign; no sign once an email (saved here or LIQUIPEDIA_CONTACT) is sent
const contactWarning = (contact: LiquipediaContact | null): string | null => {
  if (!contact) return null
  if (contact.source === 'none') {
    return (
      'Gathering data from Liquipedia requires a contact: their API terms ask for one in every request, and ' +
      'without it the app risks being blocked. Set your email in Details.'
    )
  }
  if (contact.source === 'steam') {
    return (
      'Your Steam profile is sent to Liquipedia as a placeholder contact. Set your email in Details so ' +
      'Liquipedia can reach you instead of blocking the app.'
    )
  }
  return null
}

/** Details row: the contact sent to Liquipedia and a form to save or remove the email. */
function ContactForm({ contact, onChange }: { contact: LiquipediaContact; onChange: (c: LiquipediaContact) => void }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const warning = contactWarning(contact)

  const send = async (request: () => Promise<LiquipediaContact>) => {
    setError(null)
    try {
      onChange(await request())
      setEmail('')
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not save the contact: ${err}`)
    }
  }

  let current: string
  if (contact.source === 'env') current = `${contact.contact ?? 'Set'} (LIQUIPEDIA_CONTACT)`
  else if (contact.source === 'email') current = contact.contact ?? 'Email set'
  else if (contact.source === 'steam') current = `${contact.contact ?? 'Steam profile'} (placeholder)`
  else current = 'None'

  return (
    <form
      className="data-contact"
      aria-label="Liquipedia contact"
      onSubmit={(event) => {
        event.preventDefault()
        void send(() => putJson<LiquipediaContact>(CONTACT_URL, { email: email.trim() }))
      }}
    >
      <span>
        {warning && (
          <span className="data-contact-warn" title={warning} aria-label="Liquipedia contact warning">
            ⚠{' '}
          </span>
        )}
        Liquipedia contact: {current}
      </span>
      {contact.editable && (
        <>
          <input
            type="email"
            required
            placeholder="you@example.com"
            aria-label="Contact email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button type="submit" className="data-status-button">
            Save
          </button>
          {contact.source === 'email' && (
            <button
              type="button"
              className="data-status-button"
              onClick={() => void send(() => requestJson<LiquipediaContact>(CONTACT_URL, { method: 'DELETE' }))}
            >
              Remove
            </button>
          )}
        </>
      )}
      {error && <span className="data-status-failed">{error}</span>}
    </form>
  )
}

/**
 * "Data" status line under the tab bar: the state of the background cache jobs and today's OpenDota requests,
 * from GET /api/jobs/stream. Failed jobs get a Retry button; Details lists every job with a Run button and the
 * Liquipedia contact form. A warning sign shows while Liquipedia gets no contact email.
 */
export default function DataStatus() {
  const [status, setStatus] = useState<Status | null>(null)
  const [open, setOpen] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [contact, setContact] = useState<LiquipediaContact | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    followDataStatus(controller.signal, setStatus)
    return () => controller.abort()
  }, [])

  // The contact is read once the line shows (the first status); no sign without an answer
  const shown = status !== null
  useEffect(() => {
    if (!shown) return
    let cancelled = false
    requestJson<LiquipediaContact>(CONTACT_URL)
      .then((result) => !cancelled && setContact(result))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [shown])

  if (!status) return null

  // Queue jobs now; the stream shows their progress, the answer marks them queued right away
  const runJobs = async (names: string[]) => {
    setRunError(null)
    for (const name of names) {
      try {
        const data = await requestJson<JobStatus>(`/api/jobs/${name}/run`, { method: 'POST' })
        setStatus((current) =>
          current && { ...current, jobs: current.jobs.map((job) => (job.name === name ? data : job)) }
        )
      } catch (err) {
        setRunError(err instanceof Error ? err.message : `Could not start the update: ${err}`)
      }
    }
  }

  const failed = status.jobs.filter((job) => job.state === 'failed')
  const busy = status.jobs.filter(isBusy)
  const running = busy.find((job) => job.state === 'running') ?? busy[0]
  const { used, limit } = status.budget
  const nearLimit = budgetNearLimit(status.budget)

  let summary: string
  let summaryClass = 'data-status-summary'
  if (failed.length > 0) {
    summary = `${failed.map((job) => job.title).join(', ')} update failed`
    summaryClass += ' data-status-failed'
  } else if (running) {
    summary = statusText(running)
    if (running.state === 'running' && running.progress > 0) summary += ` ${Math.round(running.progress)}%`
  } else {
    summary = 'Data up to date'
  }
  const warning = contactWarning(contact)
  const lastUpdates = status.jobs
    .map((job) => `${job.title}: ${job.last_success ? formatShortDateTime(job.last_success) : 'never'}`)
    .join('\n')

  return (
    <div className="data-status" role="region" aria-label="Data status">
      <div className="data-status-line">
        <span className="data-status-label">Data</span>
        <span className={summaryClass} title={lastUpdates} data-testid="data-status-summary">
          {summary}
        </span>
        {running && running.state === 'running' && running.progress > 0 && (
          <Bar value={running.progress} />
        )}
        {failed.length > 0 && (
          <button type="button" className="data-status-button" onClick={() => runJobs(failed.map((job) => job.name))}>
            Retry
          </button>
        )}
        {used !== null && (
          <span className={`data-budget${nearLimit ? ' data-budget-warn' : ''}`} data-testid="data-budget">
            <span>OpenDota today: {limit > 0 ? `${used} / ${limit}` : used}</span>
            {limit > 0 && (
              <span
                className="data-bar"
                role="progressbar"
                aria-label="OpenDota requests today"
                aria-valuemin={0}
                aria-valuemax={limit}
                aria-valuenow={used}
              >
                <span className="data-bar-fill" style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
              </span>
            )}
          </span>
        )}
        {warning && (
          <span className="data-contact-warn" title={warning} data-testid="contact-warning">
            ⚠ Liquipedia
          </span>
        )}
        <button
          type="button"
          className="data-status-button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide details' : 'Details'}
        </button>
      </div>
      {runError && <div className="data-status-failed">{runError}</div>}
      {open && (
        <table className="data-jobs" aria-label="Data jobs">
          <thead>
            <tr>
              <th>Data</th>
              <th>Status</th>
              <th>Last update</th>
              <th>Next update</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {status.jobs.map((job) => (
              <tr key={job.name}>
                <td>{job.title}</td>
                <td className={job.state === 'failed' ? 'data-status-failed' : undefined}>{statusText(job)}</td>
                <td>{job.last_success ? formatShortDateTime(job.last_success) : 'Never'}</td>
                <td>{nextRunText(job)}</td>
                <td>
                  <button
                    type="button"
                    className="data-status-button"
                    disabled={isBusy(job)}
                    aria-label={`Run ${job.title}`}
                    onClick={() => runJobs([job.name])}
                  >
                    Run
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && contact && <ContactForm contact={contact} onChange={setContact} />}
    </div>
  )
}
