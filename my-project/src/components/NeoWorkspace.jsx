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

  chevronDown: (
    <path d="m6 9 6 6 6-6" />
  ),
}

const MODE_LABELS = { chat: 'Chat', task: 'Agent', rules: 'Rules' }
const MODE_OPTIONS = [
  { value: 'chat', label: 'Chat' },
  { value: 'task', label: 'Agent' },
  { value: 'rules', label: 'Rules' },
]

const STATUS_STYLES = {
  completed: 'bg-success/15 text-success-ink',
  failed: 'bg-danger-tint text-danger',
  cancelled: 'bg-warning-tint text-warning-ink',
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
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const buttonRef = useRef(null)
  const optionRefs = useRef([])
  const selectedIndex = Math.max(
    0,
    MODE_OPTIONS.findIndex((option) => option.value === value)
  )

  useEffect(() => {
    if (!open || disabled) return
    optionRefs.current[activeIndex]?.focus()
  }, [open, activeIndex, disabled])

  function closeMenu(restoreFocus = false) {
    setOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }

  function selectMode(nextValue) {
    onChange(nextValue)
    closeMenu(true)
  }

  return (
    <div
      className="relative shrink-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (!open) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeMenu(true)
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActiveIndex((index) => (index + 1) % MODE_OPTIONS.length)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActiveIndex(
            (index) => (index - 1 + MODE_OPTIONS.length) % MODE_OPTIONS.length
          )
        } else if (event.key === 'Home') {
          event.preventDefault()
          setActiveIndex(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          setActiveIndex(MODE_OPTIONS.length - 1)
        } else if (event.key === 'Tab') {
          setOpen(false)
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label="Execution mode"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) {
            closeMenu()
          } else {
            setActiveIndex(selectedIndex)
            setOpen(true)
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          setActiveIndex(selectedIndex)
          setOpen(true)
        }}
        className="inline-flex h-11 shrink-0 items-center gap-1 rounded-lg bg-transparent px-2.5 text-[14px] font-medium text-ink outline-none transition-colors hover:bg-card focus-visible:bg-card disabled:opacity-40 sm:h-9"
      >
        <span>{MODE_LABELS[value] || value}</span>
        <WorkspaceIcon
          name="chevronDown"
          size={14}
        />
      </button>

      {open && !disabled && (
        <>
          <div
            aria-hidden="true"
            className="fixed inset-0 z-10"
            onClick={() => closeMenu(true)}
          />
          <div
            role="listbox"
            aria-label="Execution mode"
            className="absolute bottom-full left-0 z-20 mb-2 w-40 rounded-xl border border-line bg-card p-1.5 shadow-card"
          >
            {MODE_OPTIONS.map((option, index) => {
              const selected = option.value === value
              return (
                <button
                  key={option.value}
                  ref={(node) => {
                    optionRefs.current[index] = node
                  }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  onClick={() => selectMode(option.value)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors ${
                    selected
                      ? 'bg-selected font-semibold text-selected-ink'
                      : 'text-ink hover:bg-selected'
                  }`}
                >
                  <span>{option.label}</span>
                  {selected && <WorkspaceIcon name="check" size={15} />}
                </button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}


const LIGHT_SCREEN_THEMES = [
  { value: 'light', label: 'Light', hint: 'Blue & white' },
  { value: 'washi', label: 'Washi paper', hint: 'Warm cream · Original' },
]

const DARK_SCREEN_THEMES = [
  { value: 'dark', label: 'Dark', hint: 'Midnight blue' },
  { value: 'moonlit', label: 'Moonlit indigo', hint: 'Night illustration · Original' },
]

const SYSTEM_THEMES = [
  { value: 'system', label: 'System', hint: 'Follows your OS · Default' },
]

const RESOLVED_THEME_NAMES = {
  light: 'light',
  washi: 'washi paper',
  dark: 'dark',
  moonlit: 'moonlit indigo',
}

function ThemeChoice({ option, selected, onThemeChange }) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
        selected
          ? 'border-action bg-selected'
          : 'border-line hover:border-line-strong'
      }`}
    >
      <input
        type="radio"
        name="neo-theme"
        value={option.value}
        checked={selected}
        onChange={() => onThemeChange(option.value)}
        className="mt-0.5 h-3.5 w-3.5 accent-[var(--color-action)]"
      />
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-ink">
          {option.label}
        </span>
        <span className="block text-[12px] text-muted">
          {option.hint}
        </span>
      </span>
    </label>
  )
}

function SettingRow({ label, hint, children }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 py-3.5 [&+&]:border-t [&+&]:border-line">
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium text-ink">{label}</p>
        {hint && <p className="mt-0.5 text-[12.5px] leading-5 text-muted">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function SettingSection({ title, description, children }) {
  return (
    <section className="rounded-xl border border-line bg-card px-4 py-1 sm:px-5">
      <header className="border-b border-line py-3">
        <h3 className="text-[13px] font-semibold uppercase tracking-wider text-muted">
          {title}
        </h3>
        {description && (
          <p className="mt-1 text-[12.5px] leading-5 text-muted">{description}</p>
        )}
      </header>
      {children}
    </section>
  )
}

export function ProviderSettings({
  config,
  draft,
  onChange,
  onSave,
  onTest,
  status,
  testing,
  models,
  testSummary,
  modelsListId = 'neo-provider-models',
  compact = false,
}) {
  const isCurrent = draft.provider === config.provider
  const meta = (config.providers || []).find((p) => p.id === draft.provider) || {}
  const keyPlaceholder = isCurrent && meta.hasApiKey
    ? meta.apiKeySource === 'env'
      ? 'Using env var (type to override)'
      : 'Saved (type to replace)'
    : meta.requiresApiKey
      ? 'Required for this provider'
      : 'Optional for local servers'

  const field = `mt-1 w-full rounded-lg border border-line-strong bg-canvas px-2.5 ${
    compact ? 'py-1.5' : 'py-2'
  } text-[13px] text-ink outline-none placeholder:text-muted focus:border-action`
  const select = (
    <select
      aria-label="Provider"
      value={draft.provider}
      onChange={(event) => onChange({ ...draft, provider: event.target.value })}
      className={
        compact
          ? `${field} h-9`
          : 'h-9 w-48 rounded-lg border border-line-strong bg-canvas px-2 text-[13px] text-ink outline-none focus:border-action'
      }
    >
      {(config.providers || []).map((p) => (
        <option key={p.id} value={p.id}>{p.label}</option>
      ))}
    </select>
  )

  return (
    <>
      {compact ? (
        <label className="block pb-2.5 text-[12.5px] text-muted">
          Provider
          {select}
        </label>
      ) : (
        <SettingRow label="Provider" hint={meta.requiresApiKey ? 'Needs an API key.' : 'No key needed, or optional.'}>
          {select}
        </SettingRow>
      )}

      <div className={`border-t border-line ${compact ? 'pt-2.5' : 'py-3.5'}`}>
        <label className="block text-[12.5px] text-muted">
          Base URL
          <input
            value={draft.baseUrl}
            onChange={(event) => onChange({ ...draft, baseUrl: event.target.value })}
            spellCheck={false}
            className={field}
          />
        </label>
        <label className={`${compact ? 'mt-2' : 'mt-2.5'} block text-[12.5px] text-muted`}>
          Model
          <input
            list={modelsListId}
            value={draft.model}
            onChange={(event) => onChange({ ...draft, model: event.target.value })}
            spellCheck={false}
            className={field}
          />
          {models.length > 0 && (
            <datalist id={modelsListId}>
              {models.map((m) => <option key={m} value={m} />)}
            </datalist>
          )}
        </label>
        <label className={`${compact ? 'mt-2' : 'mt-2.5'} block text-[12.5px] text-muted`}>
          API key
          <input
            type="password"
            value={draft.apiKey}
            onChange={(event) => onChange({ ...draft, apiKey: event.target.value })}
            placeholder={keyPlaceholder}
            autoComplete="off"
            spellCheck={false}
            className={field}
          />
        </label>
        <div className={`${compact ? 'mt-2.5' : 'mt-3'} flex flex-wrap items-center gap-2`}>
          <button
            type="button"
            onClick={() => onSave()}
            className="rounded-lg bg-action px-3.5 py-1.5 text-[12.5px] font-semibold text-on-accent hover:bg-action-hover"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => onTest()}
            disabled={testing}
            className="rounded-lg border border-line-strong px-3.5 py-1.5 text-[12.5px] font-medium text-ink hover:bg-selected disabled:opacity-50"
          >
            {testing ? 'Testing…' : 'Test connection'}
          </button>
          {isCurrent && meta.hasApiKey && (
            <button
              type="button"
              onClick={() => onSave({ clearApiKey: true })}
              className="rounded-lg px-2 py-1.5 text-[12.5px] text-muted hover:text-danger"
            >
              Clear saved key
            </button>
          )}
        </div>
        {status && (
          <p
            role="status"
            className={`mt-2 break-words text-[12px] leading-5 ${status.error ? 'text-danger' : 'text-muted'}`}
          >
            {status.text}
          </p>
        )}
        {testSummary && !status && (
          <p className="mt-2 break-words text-[12px] leading-5 text-muted">{testSummary}</p>
        )}
      </div>
    </>
  )
}

export function SettingsDialog({
  open,
  onClose,
  theme,
  onThemeChange,
  resolvedTheme,
  sidebarWidth,
  onResetLayout,
  executionMode,
  modelName,
  connected,
  providerConfig,
  providerDraft,
  onProviderChange,
  onProviderSave,
  onProviderTest,
  providerStatus,
  providerTesting,
  providerModels,
}) {
  const dialogRef = useRef(null)

  useEffect(() => {
    const dialog = dialogRef.current

    if (!dialog) return

    if (!open) {
      if (dialog.open) dialog.close()
      return
    }

    if (!dialog.open) dialog.showModal()
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      className="m-auto w-[min(640px,calc(100vw-24px))] rounded-2xl border border-line bg-panel p-0 text-ink shadow-xl backdrop:bg-sumi/40"
      aria-labelledby="neo-settings-title"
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
      <div className="flex max-h-[85vh] flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 id="neo-settings-title" className="text-[16px] font-semibold text-ink">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-2 text-muted hover:bg-selected hover:text-ink"
          >
            <span aria-hidden="true" className="block text-[18px] leading-none">
              ×
            </span>
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-4">
          <SettingSection
            title="Appearance"
            description="System is the default and follows your OS. Pick a theme to override it."
          >
            <fieldset className="py-3.5">
              <legend className="sr-only">Theme</legend>
              <p
                id="neo-light-screen-themes"
                className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted"
              >
                Light screen choices
              </p>
              <div
                role="group"
                aria-labelledby="neo-light-screen-themes"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {LIGHT_SCREEN_THEMES.map((option) => (
                  <ThemeChoice
                    key={option.value}
                    option={option}
                    selected={theme === option.value}
                    onThemeChange={onThemeChange}
                  />
                ))}
              </div>
              <div className="mt-3 border-t border-line pt-3">
                <p
                  id="neo-dark-screen-themes"
                  className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted"
                >
                  Dark screen choices
                </p>
                <div
                  role="group"
                  aria-labelledby="neo-dark-screen-themes"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  {DARK_SCREEN_THEMES.map((option) => (
                    <ThemeChoice
                      key={option.value}
                      option={option}
                      selected={theme === option.value}
                      onThemeChange={onThemeChange}
                    />
                  ))}
                </div>
              </div>
              <div className="mt-3 border-t border-line pt-3">
                <p
                  id="neo-system-theme"
                  className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted"
                >
                  Automatic
                </p>
                <div
                  role="group"
                  aria-labelledby="neo-system-theme"
                  className="grid grid-cols-1 gap-2"
                >
                  {SYSTEM_THEMES.map((option) => (
                    <ThemeChoice
                      key={option.value}
                      option={option}
                      selected={theme === option.value}
                      onThemeChange={onThemeChange}
                    />
                  ))}
                </div>
              </div>
              <p className="mt-3 text-[12.5px] leading-5 text-muted">
                Currently showing the{' '}
                <span className="font-medium text-ink">
                  {RESOLVED_THEME_NAMES[resolvedTheme] || resolvedTheme}
                </span>{' '}
                theme.
              </p>
            </fieldset>
          </SettingSection>

          <SettingSection
            title="Workspace"
            description="How the task runs and how much of it you can see."
          >
            <SettingRow
              label="Default mode"
              hint="Chat answers questions. Agent drives the browser. Rules uses the plain command parser."
            >
              <span className="rounded-md border border-line bg-canvas px-2.5 py-1 text-[12.5px] font-medium text-ink">
                {executionMode === 'chat'
                  ? 'Chat'
                  : executionMode === 'task'
                    ? 'Agent'
                    : 'Rules'}
              </span>
            </SettingRow>
            <SettingRow label="Sidebar width" hint="Set by dragging the sidebar edge, not here.">
              <span className="tabular-nums text-[12.5px] text-ink">{sidebarWidth}px</span>
            </SettingRow>
            <SettingRow label="Reset panel sizes" hint="Puts the sidebar and live panel back to their defaults.">
              <button
                type="button"
                onClick={onResetLayout}
                className="rounded-lg border border-line-strong px-3 py-1.5 text-[12.5px] font-medium text-ink hover:bg-selected"
              >
                Reset
              </button>
            </SettingRow>
          </SettingSection>

          <SettingSection title="Connection">
            <SettingRow label="Neo server" hint="Status of the local server on port 3001.">
              <span className="inline-flex items-center gap-2 text-[12.5px] text-ink">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${connected ? 'bg-success' : 'bg-danger'}`}
                />
                {connected ? 'Connected' : 'Offline'}
              </span>
            </SettingRow>
          </SettingSection>

          <SettingSection
            title="Providers"
            description="The model Neo talks to. Keys are stored on the local server, never in this browser."
          >
            {providerConfig && providerDraft ? (
              <ProviderSettings
                config={providerConfig}
                draft={providerDraft}
                onChange={onProviderChange}
                onSave={onProviderSave}
                onTest={onProviderTest}
                status={providerStatus}
                testing={providerTesting}
                models={providerModels || []}
                testSummary={modelName ? `Model in use: ${modelName}` : ''}
              />
            ) : (
              <p className="py-3.5 text-[12.5px] text-muted">Loading provider settings…</p>
            )}
          </SettingSection>

          <SettingSection title="Data">
            <SettingRow
              label="Chat history"
              hint="Stored in this browser only. Deleting a chat removes it from this device."
            >
              <span className="text-[12.5px] text-muted">Local</span>
            </SettingRow>
          </SettingSection>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3.5">
          <p className="text-[12px] text-muted">Changes are saved as you go.</p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-action px-4 py-2 text-[13px] font-semibold text-on-accent hover:bg-action-hover"
          >
            Done
          </button>
        </div>
      </div>
    </dialog>
  )
}

export function ConfirmDeleteChat({
  chat,
  onCancel,
  onConfirm,
}) {
  const dialogRef = useRef(null)
  const confirmRef = useRef(null)

  useEffect(() => {
    const dialog = dialogRef.current

    if (!dialog) return

    if (!chat) {
      if (dialog.open) dialog.close()
      return
    }

    if (!dialog.open) dialog.showModal()

    const previous = document.activeElement
    confirmRef.current?.focus()

    return () => {
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [chat])

  return (
    <dialog
      ref={dialogRef}
      className="m-auto w-[min(420px,calc(100vw-24px))] rounded-2xl border border-line bg-panel p-0 text-ink shadow-xl backdrop:bg-sumi/40"
      aria-labelledby="neo-delete-title"
      aria-describedby="neo-delete-body"
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onCancel()
        }
      }}
    >
      <div className="px-5 py-4">
        <h2
          id="neo-delete-title"
          className="text-[15px] font-semibold text-ink"
        >
          Delete this chat?
        </h2>
        <p
          id="neo-delete-body"
          className="mt-2 text-[13px] leading-relaxed text-muted"
        >
          <span className="font-medium text-ink">
            {(chat?.title || 'This chat').slice(0, 60)}
          </span>{' '}
          and its messages are removed from this browser. This cannot be undone.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-line px-3.5 py-2 text-[13px] font-semibold text-ink hover:bg-selected"
          >
            Keep chat
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-danger px-3.5 py-2 text-[13px] font-semibold text-on-accent hover:opacity-90"
          >
            Delete chat
          </button>
        </div>
      </div>
    </dialog>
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
      className="m-auto w-[min(560px,calc(100vw-24px))] rounded-2xl border border-line-strong bg-card p-0 text-ink shadow-xl backdrop:bg-sumi/40"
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
      <div className="flex max-h-[80vh] flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 id="neo-history-title" className="text-[16px] font-semibold">Task history</h2>
            <p className="text-[13px] text-muted">Recent commands recorded by the Neo server.</p>
          </div>

          <button
            type="button"
            className="rounded-lg p-2 text-muted hover:bg-selected hover:text-ink"
            onClick={onClose}
            aria-label="Close task history"
          >
            <WorkspaceIcon name="close" />
          </button>
        </div>

        <div className="min-h-0 space-y-3 overflow-y-auto p-4">
          {loading && (
            <p className="py-8 text-center text-[13px] text-muted">Loading history…</p>
          )}

          {!loading && error && (
            <p className="py-8 text-center text-[13px] text-danger">{error}</p>
          )}

          {!loading && !error && history.length === 0 && (
            <p className="py-8 text-center text-[13px] text-muted">No tasks yet.</p>
          )}

          {!loading && !error && history.map((task) => (
            <article key={task.id} className="rounded-xl border border-line bg-canvas p-3">
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                <span
                  className={`rounded-md px-2 py-0.5 font-medium ${
                    STATUS_STYLES[task.status] || 'bg-selected text-ink'
                  }`}
                >
                  {task.status}
                </span>
                <span>{MODE_LABELS[task.mode] || task.mode}</span>
                <span>{formatDuration(task.durationMs)}</span>
              </div>

              <h3 className="mt-2 truncate text-[13.5px] leading-5 font-normal text-ink" title={task.command}>{task.command}</h3>

              {task.error && (
                <p className="mt-1 break-words text-[12px] text-danger">{task.error}</p>
              )}

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
                <time>{new Date(task.createdAt).toLocaleString()}</time>

                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    onReuse(task.command, task.mode)
                    onClose()
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-card px-2.5 py-1 font-medium text-ink hover:bg-selected disabled:opacity-40"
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
