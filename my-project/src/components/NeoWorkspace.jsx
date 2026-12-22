import { useEffect, useRef, useState } from 'react'

const paths = {
  history: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </>
  ),

  arrow: (
    <>
      <path d="M6 18 18 6M7 6h11v11" />
    </>
  ),

  close: (
    <path d="M6 6 18 18M18 6 6 18" />
  ),

  check: (
    <path d="m5 12 4 4L19 6" />
  ),
}

function WorkspaceIcon({ name, size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}

function getGreeting() {
  const hour = new Date().getHours()

  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'

  return 'Good evening'
}

function getStatus(state, connected) {
  if (!connected) return 'Reconnecting'
  if (state?.stopRequested && state?.running) return 'Stopping'
  if (state?.approval) return 'Approval needed'
  if (state?.paused && state?.running) return 'Paused'
  if (state?.status === 'planning') return 'Planning'
  if (state?.running) return 'Running'

  return 'Connected'
}

function formatDuration(ms) {
  if (ms == null) return ''

  if (ms < 1000) return `${ms} ms`

  if (ms < 60000) {
    return `${(ms / 1000).toFixed(1)}s`
  }

  return `${Math.floor(ms / 60000)}m ${Math.floor(
    (ms % 60000) / 1000
  )}s`
}

export function NeoOrb({ listening = false, running = false }) {
  return (
    <div
      className={`neo-orb ${
        listening ? 'is-listening' : running ? 'is-running' : ''
      }`}
      aria-hidden="true"
    >
      <div className="neo-orb-glow" />

      <div className="neo-orbit neo-orbit-one">
        <span />
      </div>

      <div className="neo-orbit neo-orbit-two">
        <span />
      </div>

      <div className="neo-orbit neo-orbit-three" />

      <div className="neo-orb-core">
        <svg
          width="58"
          height="58"
          viewBox="0 0 64 64"
          fill="none"
        >
          <ellipse
            cx="32"
            cy="32"
            rx="26"
            ry="12"
            transform="rotate(-32 32 32)"
            stroke="currentColor"
            strokeWidth="1.7"
            opacity=".65"
          />

          <path
            d="M32 15 43 32 32 49 21 32Z"
            fill="currentColor"
          />

          <path
            d="M32 15 32 49 21 32Z"
            fill="#a3a3a3"
          />

          <circle
            cx="52"
            cy="19"
            r="3"
            fill="#d4d4d4"
          />
        </svg>
      </div>
    </div>
  )
}

export function WelcomeScreen({
  composer,
  listening,
  running,
}) {
  return (
    <section className="neo-welcome">
      <div className="neo-welcome-inner">

        <NeoOrb listening={listening} running={running} />

        <div className="neo-welcome-copy">
          <h1>
            {getGreeting()}, <span>Sameer.</span>
          </h1>

          <p>
            {listening
              ? 'Listening…'
              : 'What would you like to automate?'}
          </p>
        </div>

        <div className="neo-welcome-composer">
          {composer}
        </div>

      </div>
    </section>
  )
}

export function WorkspaceHeader({
  connected,
  serverState,
  sidebarOpen,
  activeChat,
  onHistory,
}) {
  const status = getStatus(serverState, connected)

  const indicator = !connected
    ? 'offline'
    : serverState?.approval || serverState?.paused
      ? 'waiting'
      : serverState?.running
        ? 'running'
        : 'online'

  return (
    <header
      className={`neo-header ${
        sidebarOpen ? '' : 'sidebar-closed'
      }`}
    >
      <div className="neo-header-left">
        <h2>{activeChat?.title || 'Assistant'}</h2>
      </div>

      <div className="neo-header-right">
        <div
          className={`neo-status ${indicator}`}
          role="status"
          aria-live="polite"
        >
          <span className="neo-status-dot" />
          {status}
        </div>

        <button
          type="button"
          className="neo-header-button"
          onClick={onHistory}
          aria-label="Open task history"
          title="Task history"
        >
          <WorkspaceIcon name="history" size={17} />
          <span>History</span>
        </button>
      </div>
    </header>
  )
}

export function ModeSelector({ value, onChange, disabled }) {
  return (
    <select
      className="neo-mode-selector"
      aria-label="Execution mode"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="chat">Chat</option>
      <option value="task">Agent</option>
      <option value="rules">Rules</option>
    </select>
  )
}

export function TaskHistory({
  open,
  onClose,
  onReuse,
  running,
}) {
  const dialogRef = useRef(null)

  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current

    if (!dialog) return

    if (!open) {
      if (dialog.open) dialog.close()
      return
    }

    if (!dialog.open) dialog.showModal()

    const controller = new AbortController()

    async function loadHistory() {
      setLoading(true)
      setError('')

      try {
        const response = await fetch('/api/tasks', {
          signal: controller.signal,
        })

        if (!response.ok) {
          throw new Error('Could not load task history.')
        }

        const data = await response.json()

        if (!controller.signal.aborted) {
          setHistory(
            Array.isArray(data.history) ? data.history : []
          )
        }
      } catch (error) {
        if (error.name !== 'AbortError') {
          setError('Unable to reach the Neo server.')
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }

    loadHistory()

    return () => controller.abort()
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      className="neo-history-dialog"
      aria-labelledby="neo-history-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className="neo-history-content">

        <div className="neo-history-header">
          <div>
            <h2 id="neo-history-title">Task history</h2>
            <p>Recent commands recorded by the Neo server.</p>
          </div>

          <button
            type="button"
            className="neo-close-button"
            onClick={onClose}
            aria-label="Close task history"
          >
            <WorkspaceIcon name="close" />
          </button>
        </div>

        <div className="neo-history-list">
          {loading && (
            <p className="neo-empty-history">
              Loading history…
            </p>
          )}

          {!loading && error && (
            <p className="neo-empty-history">{error}</p>
          )}

          {!loading && !error && history.length === 0 && (
            <div className="neo-empty-history">
              <WorkspaceIcon name="history" size={32} />
              <p>No tasks yet.</p>
            </div>
          )}

          {!loading && !error && history.map((task) => (
            <article key={task.id} className="neo-history-item">

              <div className="neo-history-meta">
                <span className={`neo-task-badge ${task.status}`}>
                  {task.status}
                </span>

                <span>{task.mode}</span>

                <span>{formatDuration(task.durationMs)}</span>
              </div>

              <h3>{task.command}</h3>

              {task.error && (
                <p className="neo-history-error">
                  {task.error}
                </p>
              )}

              <div className="neo-history-footer">
                <time>
                  {new Date(task.createdAt).toLocaleString()}
                </time>

                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    onReuse(task.command, task.mode)
                    onClose()
                  }}
                >
                  Use command
                  <WorkspaceIcon name="arrow" size={13} />
                </button>
              </div>
            </article>
          ))}
        </div>

      </div>
    </dialog>
  )
}