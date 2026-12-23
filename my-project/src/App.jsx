import { useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'

import { ModeSelector, TaskHistory } from './components/NeoWorkspace'

const STORAGE_KEY = 'neo.chats.v1'

const DEFAULT_PROVIDERS = [
  { id: 'ollama', label: 'Ollama (Local)', defaultBaseUrl: 'http://localhost:11434', defaultModel: 'qwen2.5:7b', requiresApiKey: false },
  { id: 'openai', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', requiresApiKey: false },
  { id: 'openaicompatible', label: 'OpenAI-compatible (custom)', defaultBaseUrl: '', defaultModel: 'gpt-4o-mini', requiresApiKey: false },
  { id: 'anthropic', label: 'Anthropic (Claude)', defaultBaseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-sonnet-latest', requiresApiKey: true },
  { id: 'gemini', label: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-3.1-flash-lite', requiresApiKey: true },
  { id: 'crowllm', label: 'CrowLLM (GLM 5.3 Flash free)', defaultBaseUrl: 'https://crowllm.com/v1', defaultModel: 'glm-5.3-flash:free', defaultFallbackModels: ['glm-4.7-flash:free'], requiresApiKey: true },
]

const ICONS = {
  history: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </>
  ),
  edit: (
    <>
      <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.4 2.6a1 1 0 0 1 3 3l-9 9a2 2 0 0 1-.9.5l-2.8.8a.5.5 0 0 1-.6-.6l.8-2.9a2 2 0 0 1 .5-.8z" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </>
  ),
  window: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-4.5-4.5L6 21" />
    </>
  ),
  dots: (
    <>
      <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  pointer: <path d="M4 4l7 17 2.6-7.4L21 11z" />,
  scroll: (
    <>
      <path d="m7 6 5 5 5-5" />
      <path d="m7 13 5 5 5-5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  x: <path d="M18 6 6 18M6 6l12 12" />,
  pin: (
    <>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </>
  ),
  pencil: (
    <>
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
      <path d="m15 5 4 4" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </>
  ),
  arrowUp: (
    <>
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </>
  ),
  // Down head only: no `stroke-linecap` rounding, so the joint stays a point.
  chevronDown: (
    <>
      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  check: <path d="m20 6-11 11-5-5" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <path d="M12 17v5" />
      <path d="M8 22h8" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  menu: (
    <>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </>
  ),
  sparkle: (
    <>
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      <circle cx="19" cy="5" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v2.6m0 13.8v2.6M4.4 4.4l1.9 1.9m11.4 11.4 1.9 1.9M2.5 12h2.6m13.8 0h2.6M4.4 19.6l1.9-1.9M17.7 6.3l1.9-1.9" />
    </>
  ),
  stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />,
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  arrowLeft: (
    <>
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </>
  ),
}

function Icon({ name, className = 'h-4 w-4', filled = false }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  )
}

function loadChats() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function newId() {
  return globalThis.crypto?.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function makeTitle(text) {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 42 ? `${clean.slice(0, 42).trimEnd()}…` : clean
}

function formatTime(at) {
  try {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return ''
  }
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to the legacy copy command below.
  }
  try {
    const field = document.createElement('textarea')
    field.value = text
    field.setAttribute('readonly', '')
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.appendChild(field)
    field.select()
    const copied = document.execCommand('copy')
    field.remove()
    return copied
  } catch {
    return false
  }
}

function patchMessage(chats, chatId, messageId, updater) {
  return chats.map((chat) => {
    if (chat.id !== chatId) return chat
    return {
      ...chat,
      messages: chat.messages.map((message) => (message.id === messageId ? updater(message) : message)),
    }
  })
}

Object.assign(ICONS, {
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 12 9 5 9-5" />
      <path d="m3 16 9 5 9-5" />
    </>
  ),
  collapse: <path d="M4 5v14M20 12H8m5-5-5 5 5 5" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </>
  ),
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </>
  ),
  pause: <path d="M9 6v12M15 6v12" />,
  play: <path d="M8 5v14l11-7z" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
})

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function chatGroup(chat) {
  if (chat.pinned) return 'Pinned'
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  if (chat.updatedAt >= today.getTime()) return 'Today'
  if (chat.updatedAt >= yesterday.getTime()) return 'Yesterday'
  return 'Earlier'
}

function MessageRow({ message, controls = null }) {
  const [copied, setCopied] = useState(false)

  async function copyText() {
    if (await copyToClipboard(message.text)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    }
  }

  if (message.role === 'user') {
    return (
      <div className="group flex flex-col items-end gap-1.5">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-bubble px-5 py-3 text-[16px] leading-6 text-on-accent shadow-card">
          {message.text}
        </div>
        <button
          type="button"
          onClick={copyText}
          aria-label="Copy command"
          title="Copy command"
          className="inline-flex items-center gap-1.5 rounded-md bg-card px-2 py-0.5 text-[11px] text-muted opacity-0 shadow-card transition hover:text-ink focus:opacity-100 group-hover:opacity-100"
        >
          <Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    )
  }

  const steps = message.steps || []
  const timeline = message.timeline || []
  const hasLogs = timeline.some((event) => event.type !== 'done')
  const isDone = (index) =>
    index < message.completed || (message.running && index < message.currentIndex)
  const isFailed = (label) => String(label).endsWith('— failed')
  const doneCount = steps.filter((label, index) => isDone(index) && !isFailed(label)).length
  const allDone = steps.length > 0 && doneCount === steps.length && !message.error
  const hasReply =
    message.answer || message.error || message.screenshot || message.content || message.url

  return (
    <div className="space-y-6">
      {(steps.length > 0 || hasLogs) && (
        <section className="overflow-hidden rounded-2xl border border-line bg-card shadow-card">
          {steps.length > 0 && (
            <>
              <div className="flex items-center gap-2.5 border-b border-line px-5 py-3">
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full ${
                    allDone
                      ? 'bg-success/20 text-success-ink'
                      : message.running
                        ? 'bg-running text-running-ink'
                        : 'bg-warning text-ink'
                  }`}
                >
                  {allDone || message.running ? (
                    <Icon name={allDone ? 'check' : 'play'} className="h-3 w-3" />
                  ) : (
                    <span className="text-[12px] font-bold">!</span>
                  )}
                </span>
                <h2 className="text-[15px] font-semibold text-ink">
                  Execution plan ({steps.length} {steps.length === 1 ? 'step' : 'steps'})
                </h2>
                <span className="ml-auto font-mono text-[12px] text-muted">
                  {doneCount}/{steps.length} done
                </span>
              </div>
              <ol className="space-y-2 px-5 py-4">
                {steps.map((label, index) => {
                  const failed = isFailed(label)
                  const done = isDone(index)
                  const active = message.running && index === message.currentIndex
                  return (
                    <li key={index} className="flex items-start gap-3 text-[15px] leading-5">
                      <span className="w-5 shrink-0 font-mono text-[13px] text-muted">
                        {index + 1}.
                      </span>
                      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                        {failed ? (
                          <span className="font-bold text-warning-ink">!</span>
                        ) : done ? (
                          <Icon name="check" className="h-4 w-4 text-success" />
                        ) : active ? (
                          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-action/25 border-t-action" />
                        ) : (
                          <span className="h-3 w-3 rounded-full border border-line-strong" />
                        )}
                      </span>
                      <span
                        className={`min-w-0 break-words ${
                          done || active ? 'text-ink' : 'text-muted'
                        }`}
                      >
                        {label}
                      </span>
                    </li>
                  )
                })}
              </ol>
            </>
          )}

          {hasLogs && (
            <details className={steps.length > 0 ? 'border-t border-line' : ''}>
              <summary className="px-5 py-3 text-[13px] font-medium text-muted hover:text-ink">
                View technical logs
              </summary>
              <ul className="max-h-56 space-y-1 overflow-y-auto px-5 pb-4 font-mono">
                {timeline.map((event, index) => (
                  <li key={`${event.at}-${index}`} className="flex gap-3 text-[12px] leading-5">
                    <span className="shrink-0 tabular-nums text-muted">
                      {formatTime(event.at)}
                    </span>
                    <span
                      className={`min-w-0 break-words ${
                        event.type === 'error' || event.status === 'error'
                          ? 'text-danger'
                          : event.type === 'approval'
                            ? 'text-warning-ink'
                            : 'text-muted'
                      }`}
                    >
                      {event.label}
                      {event.error ? `: ${event.error}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {message.running && steps.length === 0 && !controls?.approval && (
        <p className="flex w-fit items-center gap-2.5 rounded-full border border-line bg-card px-3.5 py-1.5 text-[14px] text-muted">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-action/25 border-t-action" />
          Running command…
        </p>
      )}

      {message.paused && message.running && (
        <p className="w-fit max-w-full rounded-2xl border border-line bg-card px-3.5 py-1.5 text-[14px] text-muted">
          Paused. Neo waits between steps until you resume.
        </p>
      )}

      {controls?.approval && (
        <div className="space-y-3 rounded-2xl border border-warning bg-warning-tint px-5 py-4 shadow-card">
          <p className="text-[14px] font-semibold text-ink">
            Confirmation needed: {controls.approval.label || 'sensitive action'}
          </p>
          {controls.approval.action && (
            <p className="break-all font-mono text-[12px] text-ink">
              {JSON.stringify(controls.approval.action)}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={controls.onApprove}
              className="rounded-lg bg-action px-4 py-2 text-[13px] font-medium text-on-accent transition hover:bg-action-hover"
            >
              Approve
            </button>
            <button
              type="button"
              onClick={controls.onDecline}
              className="rounded-lg border border-line-strong bg-card px-4 py-2 text-[13px] font-medium text-ink transition hover:bg-selected"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {hasReply && (
        <div className="flex gap-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-action text-[13px] font-bold text-on-accent">
            N
          </div>
          <div className="min-w-0 flex-1 space-y-4">
            {message.answer && (
              <p className="w-fit max-w-full whitespace-pre-wrap break-words rounded-2xl rounded-tl-sm border border-line bg-card px-4 py-2.5 text-[16px] leading-7 text-ink shadow-card">
                {message.answer}
              </p>
            )}

            {message.error && (
              <p className="break-words rounded-xl border border-danger/40 bg-danger-tint px-4 py-3 text-[14px] text-danger shadow-card">
                {message.error}
              </p>
            )}

            {message.url && !message.error && (
              <a
                href={message.url}
                target="_blank"
                rel="noreferrer"
                className="flex max-w-xl items-center gap-4 rounded-2xl border border-line bg-card p-3 shadow-card transition hover:border-line-strong"
              >
                <span className="flex h-14 w-16 shrink-0 items-center justify-center rounded-xl bg-bubble text-warning">
                  <Icon name="globe" className="h-6 w-6" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold text-ink">
                    {message.title || message.url}
                  </span>
                  <span className="block truncate text-[13px] text-muted">
                    {hostOf(message.url)}
                  </span>
                </span>
                <Icon name="external" className="mr-2 h-4 w-4 shrink-0 text-muted" />
              </a>
            )}

            {message.screenshot && (
              <a
                href={message.screenshot}
                target="_blank"
                rel="noreferrer"
                className="block w-fit max-w-full overflow-hidden rounded-xl border border-line bg-card"
              >
                <img
                  src={message.screenshot}
                  alt="Screenshot requested by the command"
                  className="max-h-[420px] w-auto max-w-full object-contain"
                />
              </a>
            )}

            {message.content && (!message.acted || !message.answer) && (
              <div className="rounded-xl border border-line bg-card px-4 py-3">
                <p className="mb-1 text-[13px] font-semibold text-ink">Page content</p>
                <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-5 text-ink">
                  {message.content}
                </p>
              </div>
            )}

            {message.links?.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {message.links.map((link, index) => (
                  <a
                    key={`${link.href}-${index}`}
                    href={link.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-ink transition hover:border-line-strong"
                  >
                    <Icon name="globe" className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{link.text || link.href}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default function App() {
  const [chats, setChats] = useState(loadChats)
  const [activeChatId, setActiveChatId] = useState(null)
  const [input, setInput] = useState('')
  const [activeRun, setActiveRun] = useState(null)
  const [executionMode, setExecutionMode] = useState('chat')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(
    () => window.matchMedia('(min-width: 1024px)').matches
  )
  const [editingId, setEditingId] = useState(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('neo.sidebar.width'))
      if (Number.isFinite(saved) && saved >= 240 && saved <= 480) return saved
    } catch {
      // Storage unavailable.
    }
    return 256
  })
  const [resizing, setResizing] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [listening, setListening] = useState(false)
  const [voiceNotice, setVoiceNotice] = useState('')
  const [aiConfig, setAiConfig] = useState({
    provider: 'ollama',
    baseUrl: 'http://localhost:11434',
    model: 'qwen2.5:7b',
    hasApiKey: false,
    apiKeySource: 'none',
    providers: DEFAULT_PROVIDERS,
  })
  const [aiDraft, setAiDraft] = useState({ provider: 'ollama', baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b', apiKey: '', fallbackModels: '' })
  const [aiModels, setAiModels] = useState([])
  const [aiTest, setAiTest] = useState('')
  const [testing, setTesting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [serverState, setServerState] = useState(null)
  const [previewOn, setPreviewOn] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('')
  const [previewFrame, setPreviewFrame] = useState('')
  const [previewPageUrl, setPreviewPageUrl] = useState('')
  const [previewLive, setPreviewLive] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const progressSigRef = useRef('')
  const previewSigRef = useRef('')
  const socketRef = useRef(null)
  const previewIntentRef = useRef(false)
  const activeRunRef = useRef(null)
  const socketOkRef = useRef(false)
  const resizeStartRef = useRef({ x: 0, width: 288 })
  const recognitionRef = useRef(null)
  const voiceBaseRef = useRef('')

  // Follow the active run for socket callbacks (the effect below must not
  // reconnect on every run).
  useEffect(() => {
    activeRunRef.current = activeRun
  }, [activeRun])

  // Persist chat history in this browser.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(chats))
    } catch {
      // Storage unavailable or full.
    }
  }, [chats])

  useEffect(() => {
    try {
      localStorage.setItem('neo.sidebar.width', String(sidebarWidth))
    } catch {
      // Storage unavailable.
    }
  }, [sidebarWidth])

  function applyAiConfig(config) {
    const providers = config.providers?.length ? config.providers : DEFAULT_PROVIDERS
    setAiConfig({ ...config, providers })
    const selected = providers.find((p) => p.id === (config.provider || 'ollama'))
    setAiDraft({
      provider: config.provider || 'ollama',
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: '',
      fallbackModels: Array.isArray(config.fallbackModels)
        ? config.fallbackModels.join(', ')
        : (selected?.defaultFallbackModels?.join(', ') || ''),
    })
  }

  useEffect(() => {
    ;(async () => {
      try {
        const config = await (await fetch('/api/ai/config')).json()
        if (config.baseUrl) applyAiConfig(config)
      } catch {
        // The server may not be running yet.
      }
    })()
  }, [])

  useEffect(() => () => recognitionRef.current?.abort(), [])

  // Live updates over Socket.IO: steps, activity events, approval requests
  // arrive in real time (HTTP polling below only runs if the socket drops).
  useEffect(() => {
    const socket = io({ transports: ['websocket', 'polling'] })
    socketRef.current = socket

    socket.on('connect', () => {
      socketOkRef.current = true
      // Re-subscribe to the live preview after a (re)connect.
      if (previewIntentRef.current) socket.emit('neo:preview:start')
    })
    socket.on('disconnect', () => {
      socketOkRef.current = false
    })

    socket.on('neo:state', (state) => {
      setServerState(state)
      const run = activeRunRef.current
      if (!run) return
      const approvalLabel = state.approval?.label || ''
      const sig = `${(state.steps || []).length}:${state.currentIndex}:${approvalLabel}:${state.paused ? 1 : 0}`
      if (sig === progressSigRef.current) return
      progressSigRef.current = sig
      setChats((prev) =>
        patchMessage(prev, run.chatId, run.messageId, (message) => ({
          ...message,
          steps: state.steps || message.steps,
          currentIndex: state.currentIndex ?? message.currentIndex,
          paused: Boolean(state.paused),
          approval: state.approval || null,
        }))
      )
    })

    socket.on('neo:event', (event) => {
      const run = activeRunRef.current
      if (!run) return
      setChats((prev) =>
        patchMessage(prev, run.chatId, run.messageId, (message) => ({
          ...message,
          timeline: [...(message.timeline || []), event].slice(-80),
        }))
      )
    })

    // Live browser preview frames (CDP screencast of the task tab).
    socket.on('neo:frame', (frame) => {
      if (!frame?.data || !previewIntentRef.current) return
      setPreviewFrame(`data:image/jpeg;base64,${frame.data}`)
      setPreviewPageUrl(frame.url || '')
      setPreviewLive(true)
      setPreviewError('')
    })
    socket.on('neo:preview:status', (s) => {
      setPreviewLive(previewIntentRef.current && Boolean(s?.active))
    })

    return () => {
      socketOkRef.current = false
      socketRef.current = null
      socket.close()
    }
  }, [])

  // Live browser preview: a single CDP screencast of the task tab streams
  // frames over the socket while the preview is on. We subscribe on toggle and
  // unsubscribe on hide/unmount; the server rebinds the stream to whatever task
  // tab is active and never streams the Neo app tab.
  useEffect(() => {
    const socket = socketRef.current
    previewIntentRef.current = previewOn
    if (!previewOn) {
      socket?.emit('neo:preview:stop')
      return undefined
    }
    if (!socket) return undefined
    setPreviewError('')
    socket.emit('neo:preview:start')
    // Snapshot fallback in case screencast can't start (e.g. non-Chromium).
    const fallback = setTimeout(async () => {
      if (previewLive || previewFrame) return
      try {
        const data = await (await fetch('/api/preview')).json()
        if (data.ok) setPreviewUrl(data.url)
        else setPreviewError(data.error || 'Preview unavailable.')
      } catch {
        setPreviewError('Preview unavailable.')
      }
    }, 2500)
    return () => {
      clearTimeout(fallback)
      socket.emit('neo:preview:stop')
      setPreviewLive(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewOn])

  // Fallback for when the live socket is unavailable: follow the server's
  // reported steps by polling (skipped entirely while the socket is connected).
  useEffect(() => {
    if (!activeRun) return
    const { chatId, messageId } = activeRun
    const timer = setInterval(async () => {
      if (socketOkRef.current) return
      try {
        const data = await (await fetch('/api/status')).json()
        setServerState(data)
        if (!data.running) return
        const sig = `${(data.steps || []).length}:${data.currentIndex}`
        if (sig === progressSigRef.current) return
        progressSigRef.current = sig
        setChats((prev) =>
          patchMessage(prev, chatId, messageId, (message) => ({
            ...message,
            steps: data.steps || [],
            currentIndex: data.currentIndex ?? -1,
          }))
        )
      } catch {
        // Ignore transient polling errors; the POST response handles failures.
      }
    }, 800)
    return () => clearInterval(timer)
  }, [activeRun])

  // Grow to fit the draft, up to 152px, then scroll. This uses `field-sizing:
  // content` from index.css, where the browser measures the content itself.
  // The previous scrollHeight-based version is what made the bar jump: with
  // field-sizing in effect, `height: auto` resolves to the max-height, so an
  // empty box reported 152px and was pinned there until the first keystroke.
  // Keeping the measurement in CSS removes that whole class of bug. Browsers
  // without field-sizing fall back to the max-height cap and scroll instead.

  const activeChat = chats.find((chat) => chat.id === activeChatId) || null
  const hasMessages = Boolean(activeChat && activeChat.messages.length > 0)
  const lastMessage = activeChat?.messages[activeChat.messages.length - 1]

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [activeChatId, activeChat?.messages.length, lastMessage?.currentIndex, lastMessage?.running])

  const orderedChats = useMemo(
    () =>
      [...chats].sort(
        (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt
      ),
    [chats]
  )

  async function send() {
    const text = input.trim()
    if (!text || activeRun) return

    const existing = chats.find((chat) => chat.id === activeChatId)
    const chatId = existing ? existing.id : newId()
    const replyId = newId()
    const now = Date.now()

    const userMessage = { id: newId(), role: 'user', text, createdAt: now }
    const replyMessage = {
      id: replyId,
      role: 'assistant',
      running: true,
      steps: [],
      currentIndex: -1,
      completed: 0,
      error: '',
      title: '',
      url: '',
      screenshot: null,
      content: '',
      answer: '',
      links: [],
      mode: executionMode,
      acted: false,
      executionCompleted: null,
      stopped: false,
      timeline: [],
      paused: false,
      approval: null,
      createdAt: now,
    }

    setChats((prev) => {
      const base = existing
        ? prev
        : [{ id: chatId, title: makeTitle(text), pinned: false, createdAt: now, messages: [] }, ...prev]
      return base.map((chat) =>
        chat.id === chatId
          ? { ...chat, updatedAt: now, messages: [...chat.messages, userMessage, replyMessage] }
          : chat
      )
    })
    setActiveChatId(chatId)
    setInput('')
    setModelOpen(false)
    // Preview stays off for plain chat — it only turns on once the assistant
    // actually starts using the browser.
    setPreviewOn(false)
    setPreviewUrl('')
    setPreviewFrame('')
    setPreviewPageUrl('')
    setPreviewLive(false)
    setPreviewError('')
    progressSigRef.current = ''
    previewSigRef.current = ''
    setActiveRun({ chatId, messageId: replyId })

    // Prior turns of THIS chat are real context for the assistant — a greeting
    // or a question should be answered, not turned into a browser task.
    const history = existing
      ? existing.messages
          .filter((message) => message.role === 'user' || message.role === 'assistant')
          .map((message) => ({
            role: message.role,
            text: message.role === 'user' ? message.text || '' : message.answer || message.text || '',
          }))
          .filter((entry) => entry.text)
          .slice(-12)
      : []

    try {
      const res = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: text, mode: executionMode, history }),
      })
      let data
      try {
        data = await res.json()
      } catch {
        throw new Error('Cannot reach the Neo server on port 3001. Start it with "npm run server" (or run "npm run dev" to start both server and UI).')
      }
      if (!data.ok) {
        const failure = new Error(data.error || 'The command failed.')
        failure.data = data
        throw failure
      }

      const finalSteps = data.steps || []
      setChats((prev) =>
        patchMessage(prev, chatId, replyId, (message) => ({
          ...message,
          running: false,
          paused: false,
          approval: null,
          steps: finalSteps,
          timeline: data.timeline?.length ? data.timeline : message.timeline,
          currentIndex: -1,
          completed: finalSteps.length,
          error: data.completed === false ? 'The task did not complete.' : '',
          title: data.title || '',
          url: data.url || '',
          screenshot: data.screenshot || null,
          content: data.content || '',
          answer: data.answer || '',
          links: data.links || [],
          mode: data.mode || executionMode,
          acted: Boolean(data.acted),
          executionCompleted: data.completed !== false,
          stopped: false,
        }))
      )
    } catch (error) {
      const data = error.data
      setChats((prev) =>
        patchMessage(prev, chatId, replyId, (message) => ({
          ...message,
          running: false,
          paused: false,
          approval: null,
          steps: data?.steps?.length ? data.steps : message.steps,
          timeline: data?.timeline?.length ? data.timeline : message.timeline,
          currentIndex: -1,
          completed: Math.max(message.currentIndex, 0),
          executionCompleted: false,
          stopped: Boolean(data?.stopped),
          error: error.message || 'The command failed.',
        }))
      )
    } finally {
      setPreviewOn(false)
      setPreviewLive(false)
      setActiveRun(null)
      setStopping(false)
    }
  }

  function selectChat(id) {
    setActiveChatId(id)
    setEditingId(null)
    setInput('')
    setModelOpen(false)
    // On large screens the sidebar is a persistent column — keep it open when
    // switching chats. On small screens it overlays the chat, so close it to
    // reveal the selected conversation.
    if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(false)
  }

  function startNewChat() {
    if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(false)
    setActiveChatId(null)
    setInput('')
    setEditingId(null)
    setModelOpen(false)
    inputRef.current?.focus()
  }

  function deleteChat(id) {
    if (activeRun?.chatId === id) {
      window.alert('Stop the active command before deleting this chat.')
      return
    }
    if (!window.confirm('Delete this chat from this browser?')) return
    setChats((prev) => prev.filter((chat) => chat.id !== id))
    if (activeChatId === id) setActiveChatId(null)
    if (editingId === id) setEditingId(null)
  }

  function togglePin(id) {
    setChats((prev) => prev.map((chat) => (chat.id === id ? { ...chat, pinned: !chat.pinned } : chat)))
  }

  function startRename(chat) {
    setEditingId(chat.id)
    setDraftTitle(chat.title)
  }

  function commitRename(id) {
    const title = draftTitle.trim()
    if (title) {
      setChats((prev) => prev.map((chat) => (chat.id === id ? { ...chat, title: title.slice(0, 60) } : chat)))
    }
    setEditingId(null)
  }

  function startResize(event) {
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Some browsers/tests don't allow pointer capture; drag still works.
    }
    resizeStartRef.current = { x: event.clientX, width: sidebarWidth }
    setResizing(true)
  }

  function moveResize(event) {
    if (!resizing) return
    const { x, width } = resizeStartRef.current
    setSidebarWidth(Math.min(480, Math.max(240, width + event.clientX - x)))
  }

  function endResize() {
    setResizing(false)
  }

  function changeAiProvider(nextProvider) {
    const meta = (aiConfig.providers || []).find((p) => p.id === nextProvider)
    setAiDraft({
      provider: nextProvider,
      baseUrl: meta?.defaultBaseUrl || '',
      model: meta?.defaultModel || '',
      apiKey: '',
      fallbackModels: meta?.defaultFallbackModels?.join(', ') || '',
    })
    setAiModels([])
    setAiTest('')
  }

  async function saveAiSettings(extra = {}) {
    try {
      const payload = {
        provider: aiDraft.provider,
        baseUrl: aiDraft.baseUrl,
        model: aiDraft.model,
        ...extra,
      }
      if (aiDraft.provider === 'crowllm') {
        payload.fallbackModels = String(aiDraft.fallbackModels || '')
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean)
      }
      if (aiDraft.apiKey.trim()) payload.apiKey = aiDraft.apiKey.trim()
      const config = await (await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })).json()
      if (config.baseUrl) {
        applyAiConfig(config)
        setAiTest('Saved.')
        return true
      }
      setAiTest(config.error || 'Could not save settings.')
      return false
    } catch {
      setAiTest('Could not reach the Neo server.')
      return false
    }
  }

  async function testAi() {
    setTesting(true)
    setAiTest('Connecting…')
    try {
      const payload = {
        provider: aiDraft.provider,
        baseUrl: aiDraft.baseUrl,
        model: aiDraft.model,
      }
      if (aiDraft.apiKey.trim()) payload.apiKey = aiDraft.apiKey.trim()
      const result = await (await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })).json()
      if (result.ok) {
        setAiModels(result.models || [])
        setAiTest(`Connected. Models: ${(result.models || []).slice(0, 6).join(', ') || 'none found'}`)
      } else {
        setAiModels([])
        setAiTest(`Error: ${result.error || 'Could not connect.'}`)
      }
    } catch {
      setAiTest('Could not reach the Neo server.')
    } finally {
      setTesting(false)
    }
  }

  async function stopRun() {
    setStopping(true)
    try {
      await fetch('/api/stop', { method: 'POST' })
    } catch {
      // The run will finish on its own if the server is unreachable.
    }
  }

  async function postJson(url, body) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      })
    } catch {
      // The server will keep running the task; controls retry on next click.
    }
  }

  async function togglePreview() {
    if (previewOn) {
      setPreviewOn(false)
      setPreviewLive(false)
      return
    }
    setPreviewUrl('')
    setPreviewFrame('')
    setPreviewPageUrl('')
    setPreviewLive(false)
    setPreviewError('')
    setPreviewOn(true)
  }

  const runControls = activeRun
    ? {
        running: true,
        paused: Boolean(serverState?.paused),
        stopping,
        approval: serverState?.approval || null,
        previewOn,
        previewUrl,
        previewFrame,
        previewPageUrl,
        previewLive,
        previewError,
        onPause: () => postJson('/api/pause'),
        onResume: () => postJson('/api/resume'),
        onStop: stopRun,
        onApprove: () => postJson('/api/approve', { verdict: 'approved' }),
        onDecline: () => postJson('/api/approve', { verdict: 'rejected' }),
        onTogglePreview: togglePreview,
      }
    : null

  // Experimental: Web Speech API dictation. Speech is inserted into the draft.
  function toggleVoice() {
    if (listening) {
      recognitionRef.current?.stop()
      return
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRecognition) {
      setVoiceNotice('Voice input is not supported in this browser. Chrome is recommended.')
      return
    }

    const recognition = new SpeechRecognition()
    recognition.lang = navigator.language || 'en-US'
    recognition.interimResults = true
    recognition.continuous = false
    voiceBaseRef.current = input.trim()

    recognition.onresult = (event) => {
      let transcript = ''
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0].transcript
      }
      transcript = transcript.trim()
      const base = voiceBaseRef.current
      const joiner = base && !/[,.!?;]$/.test(base) ? ', ' : ' '
      setInput(base ? `${base}${joiner}${transcript}` : transcript)
    }
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setVoiceNotice('Microphone access was denied. Allow it in your browser to use voice commands.')
      } else if (event.error === 'no-speech') {
        setVoiceNotice('No speech detected. Try again.')
      } else {
        setVoiceNotice(`Voice input error: ${event.error}`)
      }
    }
    recognition.onend = () => {
      setListening(false)
      recognitionRef.current = null
    }

    recognitionRef.current = recognition
    setVoiceNotice('')
    try {
      recognition.start()
      setListening(true)
    } catch {
      setVoiceNotice('Voice input could not start. Try again.')
    }
  }

  const [connected, setConnected] = useState(false)
  const [chatQuery, setChatQuery] = useState('')
  const [previewChatId, setPreviewChatId] = useState(null)
  const [panelOpen, setPanelOpen] = useState(
    () => window.matchMedia('(min-width: 1280px)').matches
  )

  // Must stay below the socket effect, which creates socketRef.current.
  useEffect(() => {
    const socket = socketRef.current
    if (!socket) return undefined
    const up = () => setConnected(true)
    const down = () => setConnected(false)
    socket.on('connect', up)
    socket.on('disconnect', down)
    setConnected(socket.connected)
    return () => {
      socket.off('connect', up)
      socket.off('disconnect', down)
    }
  }, [])

  // Wait for a real step: the snapshot fallback would otherwise open a blank
  // task tab during plain chat.
  const runMessage = activeRun
    ? chats
        .find((chat) => chat.id === activeRun.chatId)
        ?.messages.find((message) => message.id === activeRun.messageId)
    : null
  const browsing = Boolean(runMessage?.steps?.length)
  const runChatId = activeRun?.chatId || null

  useEffect(() => {
    if (!panelOpen) {
      setPreviewOn(false)
    } else if (browsing) {
      setPreviewChatId(runChatId)
      setPreviewOn(true)
    }
  }, [panelOpen, browsing, runChatId])

  const urls = (activeChat?.messages || [])
    .flatMap((message) => [
      ...(message.timeline || []).map((event) => event.url),
      message.error ? '' : message.url,
    ])
    .filter((url) => url && url !== 'about:blank')
  const currentUrl = urls[urls.length - 1] || ''
  const visitedUrls = [...new Set([...urls].reverse())].slice(0, 6)
  const previewSrc = previewChatId === activeChatId ? previewFrame || previewUrl : ''
  // The frame knows which page it shows; timeline URLs only arrive after a step ends.
  const liveUrl = previewSrc && previewPageUrl !== 'about:blank' ? previewPageUrl : ''
  const pageUrl = liveUrl || currentUrl

  const query = chatQuery.trim().toLowerCase()
  const visibleChats = orderedChats.filter((chat) =>
    (chat.title || '').toLowerCase().includes(query)
  )
  const chatGroups = ['Pinned', 'Today', 'Yesterday', 'Earlier']
    .map((name) => ({ name, items: visibleChats.filter((chat) => chatGroup(chat) === name) }))
    .filter((group) => group.items.length > 0)

  const fieldClass =
    'mt-1 w-full rounded-lg border border-line-strong bg-canvas px-2.5 py-2 text-[13px] text-ink outline-none placeholder:text-muted focus:border-action'

  const composer = (
    <div className="relative rounded-2xl border border-line-strong bg-card shadow-card transition-colors focus-within:border-action">
      <label htmlFor="neo-command" className="sr-only">
        Command
      </label>
      <div className="px-5 pb-3 pt-4">
        <textarea
          id="neo-command"
          ref={inputRef}
          rows={1}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          placeholder={
            executionMode === 'task'
              ? 'Describe a browser task for Neo…'
              : executionMode === 'rules'
                ? 'Enter a browser command…'
                : 'Ask anything or describe a browser task…'
          }
          spellCheck={false}
          className="block w-full resize-none overflow-y-auto bg-transparent text-[16px] leading-6 text-ink placeholder:text-muted"
        />
      </div>

      <div className="flex items-center justify-between gap-3 px-3 pb-3 pt-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={toggleVoice}
            disabled={Boolean(activeRun)}
            aria-label={listening ? 'Stop voice input' : 'Voice command (experimental)'}
            title={listening ? 'Stop voice input' : 'Voice command (experimental)'}
            className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-40 sm:h-9 sm:w-9 ${
              listening
                ? 'bg-action text-on-accent'
                : 'text-muted hover:bg-selected hover:text-ink'
            }`}
          >
            <Icon name="mic" className={`h-[18px] w-[18px] ${listening ? 'animate-pulse' : ''}`} />
          </button>

          <ModeSelector
            value={executionMode}
            onChange={setExecutionMode}
            disabled={Boolean(activeRun)}
          />

          <div className="relative min-w-0">
            <button
              type="button"
              onClick={() => setModelOpen((open) => !open)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && modelOpen) setModelOpen(false)
              }}
              aria-expanded={modelOpen}
              disabled={Boolean(activeRun)}
              aria-label="Selected AI model"
              title="Change AI model"
              className="inline-flex h-11 max-w-full items-center gap-3 rounded-lg border border-line bg-card px-3 text-[14px] font-medium text-ink transition-colors hover:border-line-strong disabled:opacity-40 sm:h-9"
            >
              <span className="max-w-[180px] truncate">{aiConfig.model}</span>
              <Icon
                name="chevronDown"
                className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${
                  modelOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {modelOpen && (() => {
              const providers = aiConfig.providers?.length ? aiConfig.providers : DEFAULT_PROVIDERS
              const selectedMeta =
                providers.find((p) => p.id === aiDraft.provider) || providers[0]
              const keyPlaceholder = selectedMeta?.hasApiKey
                ? selectedMeta.apiKeySource === 'env'
                  ? 'Using env var (override…)'
                  : 'Saved (enter to replace)'
                : selectedMeta?.requiresApiKey
                  ? 'Paste API key'
                  : 'Optional for local servers'
              return (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setModelOpen(false)} />
                  <div className="absolute bottom-full left-0 z-20 mb-2 w-72 rounded-xl border border-line-strong bg-card p-4 shadow-lg sm:w-80">
                    <p className="mb-3 text-[14px] font-semibold text-ink">AI provider</p>
                    <label className="mb-3 block text-[12px] text-muted">
                      Provider
                      <select
                        value={aiDraft.provider}
                        onChange={(event) => changeAiProvider(event.target.value)}
                        className={fieldClass}
                      >
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>{p.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="mb-3 block text-[12px] text-muted">
                      Base URL
                      <input
                        value={aiDraft.baseUrl}
                        onChange={(event) => {
                          setAiDraft((draft) => ({ ...draft, baseUrl: event.target.value }))
                          setAiTest('')
                        }}
                        spellCheck={false}
                        className={fieldClass}
                      />
                    </label>
                    <label className="mb-3 block text-[12px] text-muted">
                      Model
                      <input
                        list="neo-ai-models"
                        value={aiDraft.model}
                        onChange={(event) => {
                          setAiDraft((draft) => ({ ...draft, model: event.target.value }))
                          setAiTest('')
                        }}
                        spellCheck={false}
                        className={fieldClass}
                      />
                      {aiModels.length > 0 && (
                        <datalist id="neo-ai-models">
                          {aiModels.map((m) => <option key={m} value={m} />)}
                        </datalist>
                      )}
                    </label>
                    {aiDraft.provider === 'crowllm' && (
                      <label className="mb-3 block text-[12px] text-muted">
                        Fallback models
                        <input
                          value={aiDraft.fallbackModels}
                          onChange={(event) => {
                            setAiDraft((draft) => ({ ...draft, fallbackModels: event.target.value }))
                            setAiTest('')
                          }}
                          placeholder="glm-4.7-flash:free"
                          title="Comma-separated free models tried, in order, when the main model is rate-limited (HTTP 429)."
                          spellCheck={false}
                          className={fieldClass}
                        />
                      </label>
                    )}
                    {aiDraft.provider !== 'ollama' && (
                      <label className="block text-[12px] text-muted">
                        <span className="flex items-center justify-between">
                          <span>API key</span>
                          {selectedMeta?.apiKeySource === 'config' && (
                            <button
                              type="button"
                              onClick={() => saveAiSettings({ apiKey: '', clearApiKey: true })}
                              className="text-[12px] text-muted hover:text-ink"
                            >
                              Clear
                            </button>
                          )}
                        </span>
                        <input
                          type="password"
                          value={aiDraft.apiKey}
                          onChange={(event) => {
                            setAiDraft((draft) => ({ ...draft, apiKey: event.target.value }))
                            setAiTest('')
                          }}
                          placeholder={keyPlaceholder}
                          autoComplete="off"
                          spellCheck={false}
                          className={fieldClass}
                        />
                      </label>
                    )}
                    <div className="mt-4 flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          if (await saveAiSettings()) setModelOpen(false)
                        }}
                        className="rounded-lg bg-action px-4 py-2 text-[13px] font-medium text-on-accent hover:bg-action-hover"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={testAi}
                        disabled={testing}
                        className="rounded-lg border border-line-strong px-4 py-2 text-[13px] font-medium text-ink hover:bg-selected disabled:opacity-50"
                      >
                        {testing ? 'Testing…' : 'Test'}
                      </button>
                    </div>
                    {aiTest && (
                      <p className="mt-3 break-words text-[12px] leading-5 text-muted">
                        {aiTest}
                      </p>
                    )}
                  </div>
                </>
              )
            })()}
          </div>
        </div>

        {activeRun ? (
          <button
            type="button"
            onClick={stopRun}
            disabled={stopping}
            aria-label="Stop command"
            title="Stop command"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sumi text-on-accent transition-colors hover:bg-ink disabled:opacity-50 sm:h-10 sm:w-10"
          >
            <Icon name="stop" className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={send}
            disabled={!input.trim()}
            aria-label="Send command"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-action text-on-accent transition-colors hover:bg-action-hover disabled:bg-selected disabled:text-muted sm:h-10 sm:w-10"
          >
            <Icon name="arrowUp" className="h-5 w-5" />
          </button>
        )}
      </div>
      {voiceNotice && <p className="px-5 pb-3 text-[13px] text-muted">{voiceNotice}</p>}
    </div>
  )

  return (
    <div
      className={`relative flex h-screen overflow-hidden bg-panel text-ink lg:p-[7px] ${
        resizing ? 'select-none' : ''
      }`}
    >
      <div aria-hidden="true" className="ink-frame hidden lg:block" />
      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-30 bg-sumi/40 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
          <aside
            className="fixed inset-y-0 left-0 z-40 flex max-w-[85vw] shrink-0 paper-grain flex-col border-r border-line bg-panel lg:relative"
            style={{ width: sidebarWidth }}
          >
            <div className="flex h-[70px] shrink-0 items-center gap-3 border-b border-line px-5">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-action text-on-accent">
                <Icon name="layers" className="h-5 w-5" />
              </span>
              <span className="text-[18px] font-bold">NEO</span>
              <span className="rounded bg-selected px-2 py-0.5 font-mono text-[12px] font-semibold text-action">
                AGENT
              </span>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Close chat history"
                title="Close chat history"
                className="ml-auto rounded-lg p-2 text-muted hover:bg-selected hover:text-ink"
              >
                <Icon name="collapse" className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 px-4 pt-4">
              <button
                type="button"
                onClick={startNewChat}
                className="flex h-10 w-full items-center justify-center gap-2.5 rounded-lg bg-cta text-[19px] font-bold text-on-accent shadow-card transition hover:bg-cta-hover"
              >
                <Icon name="plus" className="h-4 w-4" />
                New Task
              </button>
              <div className="relative">
                <Icon
                  name="search"
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                />
                <input
                  type="search"
                  value={chatQuery}
                  onChange={(event) => setChatQuery(event.target.value)}
                  aria-label="Search chats"
                  placeholder="Search chats…"
                  className="h-9 w-full rounded-lg border border-line bg-card pl-9 pr-3 text-[13px] outline-none placeholder:uppercase placeholder:tracking-wide placeholder:text-muted focus:border-action"
                />
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4">
              {chatGroups.length === 0 && (
                <p className="px-2.5 py-5 text-[13px] text-muted">
                  {query ? 'No matching chats.' : 'No chats yet.'}
                </p>
              )}
              {chatGroups.map((group) => (
                <section key={group.name}>
                  <h2 className="px-2.5 pb-2 pt-5 text-[11px] font-bold uppercase tracking-wider text-ink">
                    {group.name}
                  </h2>
                  <ul className="space-y-1">
                    {group.items.map((chat) => {
                      const isActive = chat.id === activeChatId
                      const isRunning = chat.id === activeRun?.chatId
                      const failed = Boolean(chat.messages[chat.messages.length - 1]?.error)
                      return (
                        <li
                          key={chat.id}
                          aria-current={isActive ? 'true' : undefined}
                          className={`group relative flex items-center rounded-lg border transition ${
                            isActive
                              ? 'border-transparent bg-selected text-action shadow-[inset_4px_0_0_var(--color-action)]'
                              : 'border-transparent text-ink hover:bg-selected/60'
                          }`}
                        >
                          {chat.id === editingId ? (
                            <input
                              autoFocus
                              aria-label="Chat title"
                              value={draftTitle}
                              onChange={(event) => setDraftTitle(event.target.value)}
                              onBlur={() => commitRename(chat.id)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') commitRename(chat.id)
                                if (event.key === 'Escape') setEditingId(null)
                              }}
                              className="w-full rounded-lg bg-card px-3 py-2.5 text-[14px] text-ink outline-none"
                            />
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => selectChat(chat.id)}
                                className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left text-[14px]"
                              >
                                <span className="flex w-4 shrink-0 justify-center">
                                  {isRunning ? (
                                    <Icon name="play" filled className="h-3 w-3 text-action" />
                                  ) : failed ? (
                                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-warning text-[11px] font-bold text-ink">!</span>
                                  ) : (
                                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success/20 text-success-ink">
                                      <Icon name="check" className="h-3 w-3" />
                                    </span>
                                  )}
                                </span>
                                <span className={`truncate ${isActive ? 'font-semibold' : ''}`}>
                                  {chat.title}
                                </span>
                              </button>
                              <div className="flex w-0 shrink-0 items-center overflow-hidden opacity-0 focus-within:w-auto focus-within:pr-1.5 focus-within:opacity-100 group-hover:w-auto group-hover:pr-1.5 group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => togglePin(chat.id)}
                                  title={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                                  aria-label={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                                  className="rounded-md p-1.5 text-muted hover:bg-card hover:text-ink"
                                >
                                  <Icon name="pin" filled={Boolean(chat.pinned)} className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => startRename(chat)}
                                  title="Rename chat"
                                  aria-label="Rename chat"
                                  className="rounded-md p-1.5 text-muted hover:bg-card hover:text-ink"
                                >
                                  <Icon name="pencil" className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteChat(chat.id)}
                                  title="Delete chat"
                                  aria-label="Delete chat"
                                  className="rounded-md p-1.5 text-muted hover:bg-card hover:text-danger"
                                >
                                  <Icon name="trash" className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
            </div>

            <div className="border-t border-line px-4 py-3">
              <p
                title="Chat history is saved in this browser."
                className="flex items-center gap-2.5 px-2 py-2 text-[13px] text-muted"
              >
                <Icon name="info" />
                Saved locally
              </p>
              <button
                type="button"
                onClick={() => {
                  if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(false)
                  setHistoryOpen(true)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-[14px] text-ink hover:bg-selected"
              >
                <Icon name="history" />
                Task history
              </button>
              <button
                type="button"
                disabled={Boolean(activeRun)}
                onClick={() => {
                  if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(false)
                  setModelOpen(true)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-[14px] text-ink hover:bg-selected disabled:opacity-40"
              >
                <Icon name="settings" />
                Settings
              </button>
            </div>

            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize chat history"
              title="Drag to resize"
              onPointerDown={startResize}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onLostPointerCapture={endResize}
              className={`absolute right-0 top-0 z-20 h-full w-2 translate-x-1/2 cursor-col-resize touch-none transition ${
                resizing ? 'bg-action/40' : 'bg-transparent hover:bg-action/20'
              }`}
            />
          </aside>
        </>
      )}

      <main className="relative flex min-w-0 flex-1 flex-col bg-canvas">
        <header className="paper-grain flex min-h-[70px] shrink-0 items-center gap-3 border-b border-line bg-panel px-4 py-3 sm:px-6">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open chat history"
              title="Open chat history"
              className="rounded-lg p-2 text-muted hover:bg-selected hover:text-ink"
            >
              <Icon name="menu" className="h-5 w-5" />
            </button>
          )}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <h1 className="truncate text-[17px] font-semibold">
                {activeChat?.title || 'New task'}
              </h1>
              <span
                className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-2.5 py-0.5 text-[13px] font-medium ${
                  connected
                    ? 'border-success/40 bg-success/15 text-success-ink'
                    : 'border-line-strong bg-card text-muted'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${connected ? 'bg-success' : 'bg-muted'}`}
                />
                {connected ? 'Connected' : 'Offline'}
              </span>
            </div>
            {runControls && (
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="rounded-md border border-running-ink/20 bg-running px-2.5 py-1 font-mono text-running-ink">
                  {runControls.approval
                    ? 'Waiting for approval'
                    : runControls.paused
                      ? 'Paused'
                      : browsing
                        ? `Running: Step ${Math.max(runMessage.currentIndex, 0) + 1}`
                        : 'Running'}
                </span>
                <button
                  type="button"
                  onClick={runControls.paused ? runControls.onResume : runControls.onPause}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-card px-2.5 py-1 font-medium hover:bg-selected"
                >
                  <Icon name={runControls.paused ? 'play' : 'pause'} className="h-3.5 w-3.5" />
                  {runControls.paused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={runControls.onStop}
                  disabled={stopping}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-card px-2.5 py-1 font-medium hover:bg-selected disabled:opacity-50"
                >
                  <Icon name="stop" className="h-3.5 w-3.5" />
                  {stopping ? 'Stopping…' : 'Stop'}
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen((open) => !open)}
            aria-expanded={panelOpen}
            aria-label="Live Panel"
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-[14px] font-medium text-ink hover:bg-selected"
          >
            <Icon name="panel" />
            <span className="hidden sm:inline">Live Panel</span>
          </button>
        </header>

        {activeRun && activeRun.chatId !== activeChatId && (
          <div className="flex items-center justify-between gap-3 border-b border-warning/50 bg-warning-tint px-4 py-2.5 text-[13px] text-ink sm:px-6">
            <span>
              {serverState?.approval
                ? 'A task needs your approval.'
                : 'A command is running in another chat.'}
            </span>
            <button
              type="button"
              onClick={() => selectChat(activeRun.chatId)}
              className="shrink-0 rounded-md border border-line-strong bg-card px-3 py-1 font-medium hover:bg-selected"
            >
              View task
            </button>
          </div>
        )}

        {hasMessages ? (
          <>
            <div className="chat-scene flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-[696px] space-y-7 px-4 py-8 sm:px-6">
                {activeChat.messages.map((message) => (
                  <MessageRow
                    key={message.id}
                    message={message}
                    controls={activeRun?.messageId === message.id ? runControls : null}
                  />
                ))}
                <div ref={endRef} />
              </div>
            </div>
            </div>
            <div className="paper-grain border-t border-line px-4 py-5 sm:px-6">
              <div className="mx-auto w-full max-w-[648px]">{composer}</div>
            </div>
          </>
        ) : (
          <div className="chat-scene flex flex-1 flex-col items-center justify-center px-4 sm:px-6">
            <div className="w-full max-w-[648px] translate-y-[7vh]">
              <h2 className="mb-6 text-center text-2xl font-semibold tracking-tight sm:text-3xl">
                What&apos;s on your mind today?
              </h2>
              {composer}
            </div>
          </div>
        )}
      </main>

      <TaskHistory
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        running={Boolean(activeRun)}
        onReuse={(command, mode) => {
          setInput(command)
          setExecutionMode(['chat', 'task', 'rules'].includes(mode) ? mode : 'chat')
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
      />

      {panelOpen && (
        <>
          <div
            className="fixed inset-0 z-30 bg-sumi/40 xl:hidden"
            onClick={() => setPanelOpen(false)}
          />
          <aside
            aria-label="Live browser"
            className="fixed inset-y-0 right-0 z-40 flex w-[320px] max-w-[90vw] 2xl:w-[400px] paper-grain shrink-0 flex-col border-l border-line bg-panel xl:relative"
          >
            <div className="flex h-[70px] shrink-0 items-center gap-2.5 border-b border-line px-5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  previewSrc && previewLive ? 'bg-success' : 'bg-line-strong'
                }`}
              />
              <h2 className="text-[13px] font-bold uppercase tracking-wider">Live browser</h2>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                aria-label="Close live panel"
                className="ml-auto rounded-lg p-2 text-muted hover:bg-selected hover:text-ink"
              >
                <Icon name="x" className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5">
              <div className="overflow-hidden rounded-xl border border-line-strong bg-card shadow-card">
                <div className="border-b border-line bg-panel p-2">
                  <p className="truncate rounded-md border border-line bg-card px-3 py-1.5 font-mono text-[12px] text-muted">
                    {pageUrl ? pageUrl.replace(/^https?:\/\/(www\.)?/, '') : 'No page open'}
                  </p>
                </div>
                {previewSrc ? (
                  <div className="relative bg-sumi">
                    <img
                      src={previewSrc}
                      alt="Live browser preview"
                      className="max-h-[420px] w-full object-contain object-top"
                    />
                    {previewLive && (
                      <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded-md bg-sumi/85 px-2 py-0.5 text-[11px] font-medium text-on-accent">
                        <span className="h-1.5 w-1.5 rounded-full bg-success" />
                        Live
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="px-5 py-14 text-center text-[13px] leading-5 text-muted">
                    {previewError ||
                      (browsing && runChatId === activeChatId
                        ? 'Connecting live preview…'
                        : 'The page appears here when Neo uses the browser.')}
                  </p>
                )}
              </div>

              {(runControls || pageUrl) && (
                <section>
                  <h3 className="mb-2.5 text-[12px] font-bold uppercase tracking-wider text-ink">
                    Quick controls
                  </h3>
                  <div className="flex gap-2.5">
                    {runControls && (
                      <button
                        type="button"
                        onClick={runControls.paused ? runControls.onResume : runControls.onPause}
                        className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-line-strong bg-card text-[14px] font-medium hover:bg-selected"
                      >
                        <Icon name={runControls.paused ? 'play' : 'pause'} />
                        {runControls.paused ? 'Resume' : 'Pause'}
                      </button>
                    )}
                    {pageUrl && (
                      <a
                        href={pageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-line-strong bg-card text-[14px] font-medium hover:bg-selected"
                      >
                        <Icon name="external" />
                        Open External
                      </a>
                    )}
                  </div>
                </section>
              )}

              {visitedUrls.length > 0 && (
                <section>
                  <h3 className="mb-2.5 text-[12px] font-bold uppercase tracking-wider text-ink">
                    Visited pages ({visitedUrls.length})
                  </h3>
                  <ul className="space-y-2">
                    {visitedUrls.map((url, index) => (
                      <li key={url}>
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          title={url}
                          className={`flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2.5 font-mono text-[13px] hover:border-line-strong ${
                            index === 0
                              ? 'border-action/40 text-action'
                              : 'border-line text-ink'
                          }`}
                        >
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              index === 0 ? 'bg-action' : 'bg-line-strong'
                            }`}
                          />
                          <span className="truncate">
                            {url.replace(/^https?:\/\/(www\.)?/, '')}
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </aside>
        </>
      )}
    </div>
  )
}
