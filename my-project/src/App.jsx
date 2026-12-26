import { useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'

import {
  ConfirmDeleteChat,
  ModeSelector,
  ProviderSettings,
  SettingsDialog,
  TaskHistory,
} from './components/NeoWorkspace'

const STORAGE_KEY = 'neo.chats.v1'
const ACTIVE_CHAT_KEY = 'neo.activeChat.v1'

const DEFAULT_PROVIDERS = [
  { id: 'ollama', label: 'Ollama (Local)', defaultBaseUrl: 'http://localhost:11434', defaultModel: 'qwen2.5:7b', requiresApiKey: false },
  { id: 'openai', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', requiresApiKey: false },
  { id: 'openaicompatible', label: 'OpenAI-compatible (custom)', defaultBaseUrl: '', defaultModel: 'gpt-4o-mini', requiresApiKey: false },
  { id: 'anthropic', label: 'Anthropic (Claude)', defaultBaseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-sonnet-latest', requiresApiKey: true },
  { id: 'gemini', label: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-3.1-flash-lite', requiresApiKey: true },
  { id: 'crowllm', label: 'CrowLLM (GLM 5.3 Flash free)', defaultBaseUrl: 'https://crowllm.com/v1', defaultModel: 'glm-5.3-flash:free', defaultFallbackModels: ['glm-4.7-flash:free'], requiresApiKey: true },
  { id: 'groq', label: 'Groq (GPT-OSS 120B)', defaultBaseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'openai/gpt-oss-120b', requiresApiKey: true },
  { id: 'openrouter', label: 'OpenRouter (Free Models)', defaultBaseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'prime-intellect/intellect-4:free', requiresApiKey: true },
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
  arrowRight: (
    <>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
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

function NeoLogo({ className = 'h-8 w-auto' }) {
  return (
    <svg viewBox="0 0 330 102" role="img" aria-label="NEO" className={className}>
      <title>NEO</title>
      <g fill="#000000">
        <rect width="102" height="102" rx="16" />
        <rect x="114" width="102" height="102" rx="16" />
        <rect x="228" width="102" height="102" rx="16" />
      </g>
      <g fill="#ffffff">
        <path d="M22 77V25h9l39 34V25h9v52h-9L31 43v34z" />
        <path d="M136 25h55v9h-46v13h38v9h-38v12h46v9h-55z" />
        <path
          fillRule="evenodd"
          d="M279 25a26 26 0 1 0 0 52 26 26 0 0 0 0-52zm0 9a17 17 0 1 1 0 34 17 17 0 0 1 0-34z"
        />
      </g>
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
  const [answerCopied, setAnswerCopied] = useState(false)

  async function copyText() {
    if (await copyToClipboard(message.text)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    }
  }

  async function copyAnswer() {
    if (await copyToClipboard(message.answer || '')) {
      setAnswerCopied(true)
      window.setTimeout(() => setAnswerCopied(false), 1600)
    }
  }

  if (message.role === 'user') {
    return (
      <div className="group flex flex-col items-end gap-1">
        <div className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-line/70 bg-selected px-4 py-2.5 text-[16px] leading-[1.55] text-ink">
          {message.text}
        </div>
        <button
          type="button"
          onClick={copyText}
          aria-label="Copy command"
          title="Copy command"
          className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted opacity-0 transition hover:text-ink focus:opacity-100 group-hover:opacity-100"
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
    <div className="space-y-3">
      {(steps.length > 0 || hasLogs) && (
        <section className="overflow-hidden rounded-xl border border-line bg-card">
          {steps.length > 0 && (
            <>
              <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
                <span
                  className={`flex h-[18px] w-[18px] items-center justify-center rounded-full ${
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
                    <span className="text-[11px] font-bold">!</span>
                  )}
                </span>
                <h2 className="text-[13px] font-medium text-ink">
                  Execution plan ({steps.length} {steps.length === 1 ? 'step' : 'steps'})
                </h2>
                <span className="neo-mono ml-auto tabular-nums text-muted">
                  {doneCount}/{steps.length} done
                </span>
              </div>
              <ol className="space-y-1 px-3.5 py-2">
                {steps.map((label, index) => {
                  const failed = isFailed(label)
                  const done = isDone(index)
                  const active = message.running && index === message.currentIndex
                  return (
                    <li key={index} className="flex items-start gap-2 text-[13px] leading-[1.55]">
                      <span className="w-4 shrink-0 text-[12px] font-normal tabular-nums text-muted">
                        {index + 1}.
                      </span>
                      <span className="flex h-5 w-3.5 shrink-0 items-center justify-center">
                        {failed ? (
                          <span className="font-bold text-warning-ink">!</span>
                        ) : done ? (
                          <Icon name="check" className="h-3.5 w-3.5 text-success" />
                        ) : active ? (
                          <span className="h-3 w-3 animate-spin rounded-full border-2 border-action/25 border-t-action" />
                        ) : (
                          <span className="h-2.5 w-2.5 rounded-full border border-line-strong" />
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
              <summary className="px-3.5 py-2 text-[12px] font-medium text-muted hover:text-ink">
                View technical logs
              </summary>
              <ul className="neo-mono max-h-48 space-y-0.5 overflow-y-auto px-3.5 pb-3">
                {timeline.map((event, index) => (
                  <li key={`${event.at}-${index}`} className="flex gap-2.5 leading-5">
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
        <p className="flex w-fit items-center gap-2 text-[13px] text-muted">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-action/25 border-t-action" />
          Running command…
        </p>
      )}

      {message.paused && message.running && (
        <p className="w-fit max-w-full rounded-lg border border-line bg-card px-3 py-1.5 text-[12.5px] text-muted">
          Paused. Neo waits between steps until you resume.
        </p>
      )}

      {controls?.approval && (
        <div className="space-y-2 rounded-xl border border-warning bg-warning-tint px-3.5 py-3">
          <p className="text-[13px] font-medium text-ink">
            Confirmation needed: {controls.approval.label || 'sensitive action'}
          </p>
          {controls.approval.action && (
            <p className="break-all text-[12px] leading-[1.55] text-ink">
              {JSON.stringify(controls.approval.action)}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={controls.onApprove}
              className="neo-btn neo-btn-primary neo-btn-sm"
            >
              Approve
            </button>
            <button
              type="button"
              onClick={controls.onDecline}
              className="neo-btn neo-btn-secondary neo-btn-sm"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {hasReply && (
        <div className="group/reply flex gap-3">
          <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-action text-[10.5px] font-bold text-on-accent">
            N
          </div>
          <div className="min-w-0 flex-1 space-y-2.5">
            {message.answer && (
              <p className="whitespace-pre-wrap break-words text-[16px] leading-[1.55] text-ink">
                {message.answer}
              </p>
            )}

            {message.error && (
              <p className="break-words rounded-lg border border-danger/40 bg-danger-tint px-3.5 py-2.5 text-[13px] text-danger">
                {message.error}
              </p>
            )}

            {message.url && !message.error && (
              <a
                href={message.url}
                target="_blank"
                rel="noreferrer"
                className="flex max-w-lg items-center gap-3 rounded-xl border border-line bg-card p-2 transition hover:border-line-strong"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-canvas text-muted">
                  <Icon name="globe" className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">
                    {message.title || message.url}
                  </span>
                  <span className="neo-mono block truncate text-muted">
                    {hostOf(message.url)}
                  </span>
                </span>
                <Icon name="external" className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted" />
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
                  className="max-h-[360px] w-auto max-w-full object-contain"
                />
              </a>
            )}

            {message.content && (!message.acted || !message.answer) && (
              <div className="rounded-xl border border-line bg-card px-3.5 py-2.5">
                <p className="mb-1 text-[12px] font-medium text-muted">Page content</p>
                <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-[1.55] text-ink">
                  {message.content}
                </p>
              </div>
            )}

            {message.links?.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {message.links.map((link, index) => (
                  <a
                    key={`${link.href}-${index}`}
                    href={link.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1 text-[12px] text-ink transition hover:border-line-strong"
                  >
                    <Icon name="globe" className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="truncate">{link.text || link.href}</span>
                  </a>
                ))}
              </div>
            )}

            {message.answer && (
              <div className="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/reply:opacity-100">
                <button
                  type="button"
                  onClick={copyAnswer}
                  aria-label="Copy answer"
                  title="Copy answer"
                  className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted transition hover:text-ink"
                >
                  <Icon name={answerCopied ? 'check' : 'copy'} className="h-3.5 w-3.5" />
                  {answerCopied ? 'Copied' : 'Copy'}
                </button>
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
  const [activeChatId, setActiveChatId] = useState(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_CHAT_KEY)
      if (!saved) return null
      const stored = loadChats()
      return stored.some((chat) => chat.id === saved) ? saved : null
    } catch {
      return null
    }
  })
  const [input, setInput] = useState('')
  const [activeRun, setActiveRun] = useState(null)
  const [executionMode, setExecutionMode] = useState('chat')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [pendingDeleteId, setPendingDeleteId] = useState(null)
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
  const [panelWidth, setPanelWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('neo.panel.width'))
      if (Number.isFinite(saved) && saved >= 320 && saved <= 900) return saved
    } catch {
      // Storage unavailable.
    }
    return 420
  })
  const [panelResizing, setPanelResizing] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [modelError, setModelError] = useState('')
  const [modelMenuPos, setModelMenuPos] = useState({ maxHeight: 560, left: 0 })
  const modelButtonRef = useRef(null)

  function toggleModelMenu() {
    if (modelOpen) {
      setModelOpen(false)
      return
    }
    const rect = modelButtonRef.current?.getBoundingClientRect()
    if (rect) {
      setModelMenuPos({
        maxHeight: Math.max(260, Math.min(620, Math.floor(rect.top - 16))),
        left: Math.min(
          0,
          window.innerWidth - 12 - Math.min(340, window.innerWidth - 24) - rect.left
        ),
      })
    }
    setModelOpen(true)
  }
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('neo.theme')
      if (['light', 'washi', 'dark', 'moonlit', 'system'].includes(saved)) return saved
    } catch {
      // Storage unavailable.
    }
    return 'system'
  })
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches
  )
  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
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
  const [stopping, setStopping] = useState(false)
  const [providerDraft, setProviderDraft] = useState(null)
  const [providerStatus, setProviderStatus] = useState(null)
  const [providerTesting, setProviderTesting] = useState(false)
  const [providerModels, setProviderModels] = useState([])
  const [serverState, setServerState] = useState(null)
  const [previewOn, setPreviewOn] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('')
  const [previewFrame, setPreviewFrame] = useState('')
  const [previewPageUrl, setPreviewPageUrl] = useState('')
  const [previewLive, setPreviewLive] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const searchRef = useRef(null)
  const progressSigRef = useRef('')
  const previewSigRef = useRef('')
  const socketRef = useRef(null)
  const previewIntentRef = useRef(false)
  const previewSeenRef = useRef(false)
  const previewFrameAtRef = useRef(0)
  const previewShotSeqRef = useRef(0)
  const previewSelectedUrlRef = useRef('')
  const previewBrowsingRef = useRef(false)
  const activeRunRef = useRef(null)
  const socketOkRef = useRef(false)
  const resizeStartRef = useRef({ x: 0, width: 256 })
  const panelResizeStartRef = useRef({ x: 0, width: 420 })
  const recognitionRef = useRef(null)
  const voiceBaseRef = useRef('')

  // Follow the active run for socket callbacks (the effect below must not
  // reconnect on every run).
  useEffect(() => {
    activeRunRef.current = activeRun
  }, [activeRun])

  // Command-surface shortcut: Cmd/Ctrl+K opens the chat rail and focuses search.
  useEffect(() => {
    function onKeyDown(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSidebarOpen(true)
        window.setTimeout(() => searchRef.current?.focus(), 60)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Persist chat history in this browser.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(chats))
    } catch {
      // Storage unavailable or full.
    }
  }, [chats])

  // Reopen the same chat after a reload instead of the empty new-task screen.
  useEffect(() => {
    try {
      if (activeChatId) localStorage.setItem(ACTIVE_CHAT_KEY, activeChatId)
      else localStorage.removeItem(ACTIVE_CHAT_KEY)
    } catch {
      // Storage unavailable.
    }
  }, [activeChatId])

  useEffect(() => {
    try {
      localStorage.setItem('neo.sidebar.width', String(sidebarWidth))
    } catch {
      // Storage unavailable.
    }
  }, [sidebarWidth])

  // Persist the theme choice, follow the OS while set to System, and reflect the
  // result on <html data-theme> so the CSS token override applies.
  useEffect(() => {
    try {
      localStorage.setItem('neo.theme', theme)
    } catch {
      // Storage unavailable.
    }
  }, [theme])

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = (event) => setSystemDark(event.matches)
    setSystemDark(query.matches)
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
    const themeColor =
      resolvedTheme === 'dark'
        ? '#111216'
        : resolvedTheme === 'moonlit'
          ? '#151924'
          : resolvedTheme === 'washi'
            ? '#efe7d4'
            : '#dcdee6'
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', themeColor)
  }, [resolvedTheme])

  useEffect(() => {
    try {
      localStorage.setItem('neo.panel.width', String(panelWidth))
    } catch {
      // Storage unavailable.
    }
  }, [panelWidth])

  function applyAiConfig(config) {
    const providers = config.providers?.length ? config.providers : DEFAULT_PROVIDERS
    const next = { ...config, providers }
    setAiConfig(next)
    const meta = providers.find((p) => p.id === next.provider) || providers[0]
    setProviderDraft({
      provider: next.provider || 'ollama',
      baseUrl: next.baseUrl || meta?.defaultBaseUrl || '',
      model: next.model || meta?.defaultModel || '',
      apiKey: '',
    })
  }

  // Switching models writes the same server config the provider section used to.
  // The provider travels with the model: changing provider also rebases the URL.
  function changeProviderDraft(next) {
    const changedProvider = next.provider !== providerDraft?.provider
    const meta = (aiConfig.providers || []).find((p) => p.id === next.provider)
    setProviderDraft(
      changedProvider
        ? {
            ...next,
            baseUrl: meta?.defaultBaseUrl || '',
            model: meta?.defaultModel || '',
            apiKey: '',
          }
        : next
    )
    setProviderStatus(null)
    setProviderModels([])
  }

  async function saveModel({ provider, model }) {
    if (!model) return
    if (provider === aiConfig.provider && model === aiConfig.model) {
      setModelOpen(false)
      return
    }
    setModelError('')
    try {
      const response = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, model }),
      })
      const config = await response.json()
      if (!response.ok || !config.model) {
        setModelError(config.error || 'Could not switch the model.')
        return
      }
      applyAiConfig(config)
      setModelOpen(false)
    } catch {
      setModelError('Could not reach the Neo server.')
    }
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

    // Live preview frames (CDP screencast of the task tab).
    socket.on('neo:frame', (frame) => {
      if (!frame?.data || !previewIntentRef.current) return
      // Ignore frames from a tab other than the selected preview tab: after
      // switching tabs, the old tab's screencast can keep emitting frames
      // for a moment and would overwrite the newly selected tab's preview.
      if (previewSelectedUrlRef.current && frame.url && frame.url !== previewSelectedUrlRef.current) return
      previewSeenRef.current = true
      previewFrameAtRef.current = Date.now()
      setPreviewFrame(`data:image/jpeg;base64,${frame.data}`)
      setPreviewPageUrl(frame.url || '')
      setPreviewLive(true)
      setPreviewError('')
    })
    socket.on('neo:preview:status', (s) => {
      if (s?.active) previewSeenRef.current = true
      setPreviewLive(previewIntentRef.current && Boolean(s?.active))
    })
    socket.on('neo:preview:tabs', (payload) => {
      if (!previewIntentRef.current) return
      applyPreviewTabs(payload?.tabs)
    })

    return () => {
      socketOkRef.current = false
      socketRef.current = null
      socket.close()
    }
  }, [])

  // Live preview: a single CDP screencast of the task tab streams
  // frames over the socket while the preview is on. We subscribe on toggle and
  // unsubscribe on hide/unmount; the server rebinds the stream to whatever task
  // tab is active and never streams the Neo app tab.
  useEffect(() => {
    const socket = socketRef.current
    previewIntentRef.current = previewOn
    previewSeenRef.current = false
    if (!previewOn) {
      socket?.emit('neo:preview:stop')
      return undefined
    }
    if (!socket) return undefined
    setPreviewError('')
    socket.emit('neo:preview:start')
    // Snapshot fallback in case screencast can't start (e.g. non-Chromium).
    // Only during an active browser run: a finished chat may point at a page
    // whose task tab no longer exists, and a snapshot would spawn a blank tab.
    const fallback = setTimeout(async () => {
      if (previewSeenRef.current || !previewIntentRef.current || !previewBrowsingRef.current) return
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

  // Stop active dictation and invalidate its callbacks so a late speech result
  // cannot put the just-sent command back into the command bar.
  function stopVoiceCapture() {
    const recognition = recognitionRef.current
    recognitionRef.current = null
    if (recognition) {
      try {
        recognition.abort()
      } catch {
        // Already stopped.
      }
    }
    setListening(false)
    voiceBaseRef.current = ''
  }

  async function send() {
    const text = input.trim()
    if (!text || activeRun) return

    stopVoiceCapture()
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
        body: JSON.stringify({ command: text, mode: executionMode, history, conversationId: chatId }),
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
      // Keep the live preview running after the task finishes; it is only
      // stopped when the panel closes or a chat with no browser page is shown.
      setActiveRun(null)
      setStopping(false)
    }
  }

  function selectChat(id) {
    setActiveChatId(id)
    setEditingId(null)
    setInput('')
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
    inputRef.current?.focus()
  }

  function requestDeleteChat(chat) {
    if (activeRun?.chatId === chat.id) {
      window.alert('Stop the active command before deleting this chat.')
      return
    }
    setPendingDeleteId(chat.id)
  }

  function confirmDeleteChat() {
    const id = pendingDeleteId
    setPendingDeleteId(null)
    if (!id) return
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

  // The live panel sits on the right, so dragging left widens it.
  function startPanelResize(event) {
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Some browsers/tests don't allow pointer capture; drag still works.
    }
    panelResizeStartRef.current = { x: event.clientX, width: panelWidth }
    setPanelResizing(true)
  }

  function movePanelResize(event) {
    if (!panelResizing) return
    const { x, width } = panelResizeStartRef.current
    setPanelWidth(Math.min(900, Math.max(320, width + x - event.clientX)))
  }

  function endPanelResize() {
    setPanelResizing(false)
  }

  function nudgePanelWidth(event) {
    const step = event.shiftKey ? 64 : 16
    if (event.key === 'ArrowLeft') setPanelWidth((w) => Math.min(900, w + step))
    else if (event.key === 'ArrowRight') setPanelWidth((w) => Math.max(320, w - step))
    else if (event.key === 'Home') setPanelWidth(320)
    else if (event.key === 'End') setPanelWidth(900)
    else return
    event.preventDefault()
  }

  async function testProvider() {
    if (!providerDraft) return
    setProviderTesting(true)
    setProviderStatus({ text: 'Connecting…' })
    setProviderModels([])
    try {
      const payload = {
        provider: providerDraft.provider,
        baseUrl: providerDraft.baseUrl,
        model: providerDraft.model,
      }
      if (providerDraft.apiKey.trim()) payload.apiKey = providerDraft.apiKey.trim()
      const result = await (await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })).json()
      if (result.ok) {
        const found = result.models || []
        setProviderModels(found)
        setProviderStatus({
          text: found.length
            ? `Connected. ${found.length} model${found.length === 1 ? '' : 's'} available.`
            : 'Connected. No models reported.',
        })
      } else {
        setProviderStatus({ error: true, text: result.error || 'Could not connect.' })
      }
    } catch {
      setProviderStatus({ error: true, text: 'Could not reach the Neo server.' })
    } finally {
      setProviderTesting(false)
    }
  }

  async function saveProvider(extra = {}) {
    if (!providerDraft) return
    setProviderStatus({ text: 'Saving…' })
    try {
      const payload = {
        provider: providerDraft.provider,
        baseUrl: providerDraft.baseUrl,
        model: providerDraft.model,
        ...extra,
      }
      if (providerDraft.apiKey.trim()) payload.apiKey = providerDraft.apiKey.trim()
      const response = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const config = await response.json()
      if (!response.ok || !config.model) {
        setProviderStatus({ error: true, text: config.error || 'Could not save provider settings.' })
        return
      }
      applyAiConfig(config)
      setProviderStatus({ text: extra.clearApiKey ? 'Saved. Key cleared.' : 'Saved.' })
    } catch {
      setProviderStatus({ error: true, text: 'Could not reach the Neo server.' })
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
      if (recognitionRef.current !== recognition) return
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
      if (recognitionRef.current !== recognition) return
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setVoiceNotice('Microphone access was denied. Allow it in your browser to use voice commands.')
      } else if (event.error === 'no-speech') {
        setVoiceNotice('No speech detected. Try again.')
      } else {
        setVoiceNotice(`Voice input error: ${event.error}`)
      }
    }
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return
      recognitionRef.current = null
      setListening(false)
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
  // Closed until the user clicks Live preview; opening it is also what starts
  // the live page preview.
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return localStorage.getItem('neo.panel.open') === '1'
    } catch {
      return false
    }
  })
  const [previewTabs, setPreviewTabs] = useState([])
  const [previewTabsLoaded, setPreviewTabsLoaded] = useState(false)

  // Keep the live preview open across reloads if the user left it open.
  useEffect(() => {
    try {
      localStorage.setItem('neo.panel.open', panelOpen ? '1' : '0')
    } catch {
      // Storage unavailable.
    }
  }, [panelOpen])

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
    previewBrowsingRef.current = browsing
  }, [browsing])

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
  const selectedPreviewTab = previewTabs.find((tab) => tab.isPreview) || null
  const selectedTabUrl =
    selectedPreviewTab && selectedPreviewTab.url !== 'about:blank' ? selectedPreviewTab.url : ''
  // Once tabs are known, only an open task tab counts as a live page: after the
  // user closes it, don't fall back to a URL from chat history or keep its frame.
  const pageUrl = previewTabsLoaded ? liveUrl || selectedTabUrl : liveUrl || currentUrl
  const hasBrowserPage = Boolean(pageUrl)

  // Reflect the open task tabs in the preview. When the previewed tab is gone,
  // clear its last frame at once; if other tabs remain, show one of them.
  function applyPreviewTabs(tabs) {
    const list = Array.isArray(tabs) ? tabs : []
    setPreviewTabs(list)
    setPreviewTabsLoaded(true)
    const selected = list.find((tab) => tab.isPreview) || null
    const nextUrl = selected?.url || ''
    const previousUrl = previewSelectedUrlRef.current
    previewSelectedUrlRef.current = nextUrl

    if (!selected) {
      previewFrameAtRef.current = 0
      previewShotSeqRef.current += 1
      setPreviewFrame('')
      setPreviewUrl('')
      setPreviewPageUrl('')
      setPreviewLive(false)
      setPreviewError('')
      return
    }

    if (previousUrl && nextUrl !== previousUrl) {
      // Previewed tab closed/switched: drop the old frame now and fetch the
      // newly selected tab's screenshot as a fallback for throttled streams.
      previewFrameAtRef.current = 0
      const seq = ++previewShotSeqRef.current
      setPreviewFrame('')
      setPreviewUrl('')
      setPreviewPageUrl('')
      setPreviewLive(false)
      setPreviewError('')
      fetch(`/api/preview?tab=${selected.index}`)
        .then((res) => res.json())
        .then((shot) => {
          if (!shot?.data || previewShotSeqRef.current !== seq) return
          setPreviewFrame(`data:image/jpeg;base64,${shot.data}`)
          setPreviewPageUrl(shot.pageUrl || '')
          setPreviewError('')
        })
        .catch(() => {})
      return
    }

    // Screencast frames can stall on background tabs; take a snapshot when
    // the last frame for this same tab is stale.
    if (Date.now() - previewFrameAtRef.current > 4000) {
      const seqAtStart = previewShotSeqRef.current
      fetch(`/api/preview?tab=${selected.index}`)
        .then((res) => res.json())
        .then((shot) => {
          if (!shot?.data || previewShotSeqRef.current !== seqAtStart) return
          setPreviewFrame(`data:image/jpeg;base64,${shot.data}`)
          setPreviewPageUrl(shot.pageUrl || '')
          setPreviewError('')
        })
        .catch(() => {})
    }
  }

  useEffect(() => {
    if (!panelOpen) {
      setPreviewOn(false)
      setPreviewLive(false)
      setPreviewTabs([])
      setPreviewTabsLoaded(false)
      previewSelectedUrlRef.current = ''
      previewFrameAtRef.current = 0
      previewShotSeqRef.current += 1
      setPreviewFrame('')
      setPreviewUrl('')
      setPreviewPageUrl('')
      setPreviewError('')
      return
    }
    if (browsing) {
      setPreviewChatId(runChatId)
      setPreviewOn(true)
      return
    }
    if (hasBrowserPage) {
      // Task finished: keep streaming the page it left (and resume if the
      // panel was reopened after completion).
      setPreviewChatId(activeChatId)
      setPreviewOn(true)
      return
    }
    // Plain chat / fresh chat with no page: do not subscribe (the snapshot
    // fallback could spawn a blank task tab) and clear stale frames.
    setPreviewOn(false)
    setPreviewLive(false)
    setPreviewFrame('')
    setPreviewUrl('')
    setPreviewPageUrl('')
    setPreviewError('')
  }, [panelOpen, browsing, runChatId, activeChatId, hasBrowserPage])

  // Tab switcher for the live preview: refresh the open task tabs while the
  // panel is open, and let the user choose which tab the preview mirrors.
  useEffect(() => {
    if (!panelOpen) return undefined
    let cancelled = false
    const load = () => {
      fetch('/api/preview/tabs')
        .then((res) => res.json())
        .then((data) => {
          if (cancelled || !Array.isArray(data.tabs)) return
          applyPreviewTabs(data.tabs)
        })
        .catch(() => {})
    }
    load()
    const timer = setInterval(load, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelOpen])

  async function selectPreviewTab(body) {
    // Force a fresh screenshot for the newly selected tab right away instead
    // of showing the previous tab's last screencast frame.
    const seq = ++previewShotSeqRef.current
    previewFrameAtRef.current = 0
    try {
      const res = await fetch('/api/preview/tab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (previewShotSeqRef.current !== seq) return
      if (Array.isArray(data.tabs)) applyPreviewTabs(data.tabs)
      else if (data.error) setPreviewError(data.error)
    } catch {
      // Preview tab switching is best-effort; the stream itself keeps working.
    }
  }

  const query = chatQuery.trim().toLowerCase()
  const visibleChats = orderedChats.filter((chat) =>
    (chat.title || '').toLowerCase().includes(query)
  )
  const chatGroups = ['Pinned', 'Today', 'Yesterday', 'Earlier']
    .map((name) => ({ name, items: visibleChats.filter((chat) => chatGroup(chat) === name) }))
    .filter((group) => group.items.length > 0)

  // Clicking any blank space in the command bar focuses the prompt, unless the
  // click landed on a control or one of its popovers.
  function focusComposerFromBlank(event) {
    if (event.button !== 0) return
    if (
      event.target.closest(
        'button, a, input, textarea, select, label, summary, [role="listbox"], [role="option"], [data-composer-ignore]'
      )
    ) {
      return
    }
    event.preventDefault()
    const field = inputRef.current
    if (!field || document.activeElement === field) return
    field.focus()
    const end = field.value.length
    field.setSelectionRange(end, end)
  }

  const composer = (
    <div
      onMouseDown={focusComposerFromBlank}
      className="relative rounded-2xl border border-line bg-card shadow-card transition-colors focus-within:border-line-strong"
    >
      <label htmlFor="neo-command" className="sr-only">
        Command
      </label>
      <div className="px-4 pb-1 pt-3.5">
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
          className="block w-full resize-none overflow-y-auto bg-transparent text-[16px] leading-[1.55] text-ink placeholder:text-muted"
        />
      </div>

      <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-0.5">
        <div className="flex min-w-0 items-center gap-0.5">
          <button
            type="button"
            onClick={toggleVoice}
            disabled={Boolean(activeRun)}
            aria-label={listening ? 'Stop voice input' : 'Voice command (experimental)'}
            title={listening ? 'Stop voice input' : 'Voice command (experimental)'}
            className={`neo-btn neo-btn-icon neo-btn-xs shrink-0 ${
              listening ? 'neo-btn-ghost is-active' : 'neo-btn-ghost'
            }`}
          >
            <Icon name="mic" className={`h-4 w-4 ${listening ? 'animate-pulse' : ''}`} />
          </button>

          <ModeSelector
            value={executionMode}
            onChange={setExecutionMode}
            disabled={Boolean(activeRun)}
          />
          <div
            className="relative min-w-0"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && modelOpen) {
                event.stopPropagation()
                setModelOpen(false)
              }
            }}
          >
            <button
              ref={modelButtonRef}
              type="button"
              onClick={toggleModelMenu}
              aria-expanded={modelOpen}
              aria-haspopup="dialog"
              disabled={Boolean(activeRun)}
              aria-label={`Model: ${aiConfig.model || 'not set'}`}
              title={aiConfig.model}
              className="neo-btn neo-btn-ghost neo-btn-xs max-w-[190px] px-2 text-[12px] disabled:opacity-40"
            >
              <span className="block min-w-0 max-w-full truncate py-0.5 leading-4">{aiConfig.model || 'No model'}</span>
              <Icon name="chevronDown" className="h-3 w-3 shrink-0 opacity-60" />
            </button>

            {modelOpen && (
              <>
                <div className="fixed inset-0 z-10" data-composer-ignore onClick={() => setModelOpen(false)} />
                <div
                  className="absolute bottom-full z-20 mb-2 flex w-[min(340px,calc(100vw-24px))] flex-col overflow-y-auto rounded-xl border border-line bg-card shadow-card"
                  data-composer-ignore
                  style={modelMenuPos}
                >
                  <div
                    role="listbox"
                    aria-label="Choose model"
                    className="max-h-24 shrink-0 overflow-y-auto p-1.5 sm:max-h-40"
                  >
                    {(aiConfig.providers || DEFAULT_PROVIDERS).map((provider, index) => {
                      const isCurrentProvider = provider.id === aiConfig.provider
                      const models = [
                        isCurrentProvider ? aiConfig.model : '',
                        provider.defaultModel,
                        ...(isCurrentProvider ? aiConfig.fallbackModels || [] : []),
                      ]
                        .filter(Boolean)
                        .filter((m, i, all) => all.indexOf(m) === i)
                      return (
                        <div key={provider.id}>
                          <p
                            className={`neo-section-label px-2.5 pb-1 pt-2 ${
                              index === 0 ? '' : 'mt-1 border-t border-line'
                            }`}
                          >
                            {provider.label}
                          </p>
                          {models.map((name) => {
                            const selected = isCurrentProvider && name === aiConfig.model
                            return (
                              <button
                                key={`${provider.id}-${name}`}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onClick={() => saveModel({ provider: provider.id, model: name })}
                                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-selected ${
                                  selected ? 'font-semibold text-ink' : 'text-muted'
                                }`}
                              >
                                <span className="min-w-0 flex-1 truncate py-0.5">{name}</span>
                                {selected && (
                                  <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-selected-ink" />
                                )}
                              </button>
                            )
                          })}
                        </div>
                      )
                    })}
                    <p className="mt-1 border-t border-line px-2.5 py-2 text-[12px] leading-4 text-muted">
                      Extra model names can be set in neo-ai-config.json.
                    </p>
                    {modelError && (
                      <p role="alert" className="px-2.5 pb-2 text-[12px] leading-4 text-danger">
                        {modelError}
                      </p>
                    )}
                  </div>

                  {providerDraft && (
                    <div className="border-t border-line px-3.5 pb-3 pt-2.5">
                      <p className="neo-section-label mb-0.5">
                        Provider settings
                      </p>
                      <ProviderSettings
                        compact
                        config={aiConfig}
                        draft={providerDraft}
                        onChange={changeProviderDraft}
                        onSave={saveProvider}
                        onTest={testProvider}
                        status={providerStatus}
                        testing={providerTesting}
                        models={providerModels}
                        modelsListId="neo-bar-provider-models"
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {activeRun ? (
          <button
            type="button"
            onClick={stopRun}
            disabled={stopping}
            aria-label="Stop command"
            title="Stop command"
            className="neo-btn neo-btn-primary neo-btn-square shrink-0"
          >
            <Icon name="stop" className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={send}
            disabled={!input.trim()}
            aria-label="Send command"
            className="neo-btn neo-btn-send shrink-0"
          >
            <Icon name="arrowUp" className="h-[18px] w-[18px]" />
          </button>
        )}
      </div>
      {voiceNotice && <p className="px-4 pb-2.5 text-[12px] text-muted">{voiceNotice}</p>}
    </div>
  )

  return (
    <div
      className={`neo-shell relative flex h-screen overflow-hidden bg-panel text-ink ${
        resizing ? 'select-none' : ''
      }`}
    >
      <div
        aria-hidden="true"
        className={`fixed inset-0 z-30 bg-sumi/40 transition-opacity duration-300 lg:hidden ${
          sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={() => setSidebarOpen(false)}
      />
      <aside
        aria-label="Chat history"
        aria-hidden={!sidebarOpen}
        inert={!sidebarOpen}
        className={`neo-sidebar-left ${sidebarOpen ? 'is-open' : ''} ${
          resizing ? 'is-resizing' : ''
        }`}
        style={{ '--sidebar-width': `${sidebarWidth}px` }}
      >
        <div className="neo-sidebar-clip">
          <div className="neo-sidebar-content paper-grain border-r border-line bg-panel">
            <div className="flex h-12 shrink-0 items-center gap-2 px-3">
              <NeoLogo className="h-6 w-auto shrink-0" />
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Close chat history"
                title="Close chat history"
                className="neo-btn neo-btn-ghost neo-btn-icon neo-btn-xs ml-auto"
              >
                <Icon name="collapse" className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-0.5 px-2 pb-1 pt-1">
              <button
                type="button"
                onClick={startNewChat}
                className="neo-btn neo-btn-ghost h-8 w-full justify-start gap-2 rounded-lg px-2 text-[14px] text-ink"
              >
                <Icon name="plus" className="h-4 w-4 shrink-0" />
                <span className="flex-1 text-left">New Task</span>
              </button>
              <div className="relative">
                <Icon
                  name="search"
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                />
                <input
                  ref={searchRef}
                  type="search"
                  value={chatQuery}
                  onChange={(event) => setChatQuery(event.target.value)}
                  aria-label="Search chats"
                  placeholder="Search chats…"
                  className="h-8 w-full rounded-lg border border-transparent bg-transparent pl-7 pr-2 text-[14px] text-ink outline-none transition-colors placeholder:text-muted hover:bg-card/60 focus:border-line focus:bg-card"
                />
              </div>
            </div>

            <hr className="mx-2 border-t border-line" />

            <div className="neo-chat-list min-h-0 flex-1 overflow-y-auto pt-2 pb-3">
              {chatGroups.length === 0 && (
                <p className="px-2 py-4 text-[14px] text-muted">
                  {query ? 'No matching chats.' : 'No chats yet.'}
                </p>
              )}
              {chatGroups.map((group) => (
                <section key={group.name}>
                  <h2 className="px-2 pb-1 pt-4 text-[11px] font-semibold tracking-normal text-sidebar-label">
                    {group.name}
                  </h2>
                  <ul className="space-y-px">
                    {group.items.map((chat) => {
                      const isActive = chat.id === activeChatId
                      const isRunning = chat.id === activeRun?.chatId
                      return (
                        <li
                          key={chat.id}
                          aria-current={isActive ? 'true' : undefined}
                          className={`group relative flex items-center rounded-[7px] transition-colors ${
                            isActive
                              ? 'bg-card text-ink shadow-[0_1px_2px_rgb(20_23_32/0.06)]'
                              : 'text-muted hover:bg-card/60 hover:text-ink'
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
                              className="w-full rounded-[7px] bg-transparent px-2 py-1.5 text-[14px] text-ink outline-none"
                            />
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => selectChat(chat.id)}
                                className="flex min-w-0 flex-1 items-center gap-1 py-[7px] pl-2 pr-2 text-left transition-[padding] group-hover:pr-[4.75rem] focus-within:pr-[4.75rem]"
                              >
                                <span className={`min-w-0 truncate text-[14px] leading-[20px] ${isActive ? 'font-medium text-selected-ink' : 'font-normal'}`}>
                                  {isRunning && (
                                    <Icon name="play" filled className="mr-1 inline h-2.5 w-2.5 align-middle text-action" />
                                  )}
                                  {chat.title}
                                </span>
                              </button>
                              <div className="pointer-events-none absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-px rounded-md bg-card/90 px-0.5 opacity-0 backdrop-blur-[2px] transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => togglePin(chat.id)}
                                  title={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                                  aria-label={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                                  className="rounded p-1 text-muted hover:bg-selected hover:text-ink"
                                >
                                  <Icon name="pin" filled={Boolean(chat.pinned)} className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => startRename(chat)}
                                  title="Rename chat"
                                  aria-label="Rename chat"
                                  className="rounded p-1 text-muted hover:bg-selected hover:text-ink"
                                >
                                  <Icon name="pencil" className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => requestDeleteChat(chat)}
                                  title="Delete chat"
                                  aria-label="Delete chat"
                                  className="rounded p-1 text-muted hover:bg-danger-tint hover:text-danger"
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

            <div className="space-y-px border-t border-line/80 px-2 py-2">
              <p
                title="Chat history is saved in this browser."
                className="flex items-center gap-1.5 px-2 pb-1 pt-0.5 text-[11px] text-muted"
              >
                <Icon name="info" className="h-3 w-3" />
                Saved locally
              </p>
              <button
                type="button"
                onClick={() => {
                  if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(false)
                  setHistoryOpen(true)
                }}
                className="neo-btn neo-btn-ghost h-8 w-full justify-start gap-2 rounded-lg px-2 text-[14px] text-ink"
              >
                <Icon name="history" className="h-4 w-4" />
                Task history
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(false)
                  setSettingsOpen(true)
                }}
                className="neo-btn neo-btn-ghost h-8 w-full justify-start gap-2 rounded-lg px-2 text-[14px] text-ink"
              >
                <Icon name="settings" className="h-4 w-4" />
                Settings
              </button>
            </div>

          </div>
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
          } ${sidebarOpen ? '' : 'pointer-events-none'}`}
        />
      </aside>

      <main className="neo-main relative flex min-w-0 flex-1 flex-col bg-canvas">
        <header className="paper-grain flex min-h-[48px] shrink-0 items-center gap-2.5 border-b border-line bg-header px-3 py-1.5 sm:px-5">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open chat history"
            title="Open chat history"
            tabIndex={sidebarOpen ? -1 : 0}
            aria-hidden={sidebarOpen}
            className={`neo-btn neo-btn-ghost neo-btn-icon neo-btn-xs shrink-0 overflow-hidden transition-[width,padding,opacity,margin-left] duration-300 ease-out ${
              sidebarOpen
                ? 'pointer-events-none -ml-2 w-0 p-0 opacity-0'
                : 'ml-0 w-7 opacity-100'
            }`}
          >
            <Icon name="menu" className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">
                {activeChat?.title || 'New task'}
              </h1>
            </div>
            {runControls && (
              <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] font-medium ${
                    runControls.approval
                      ? 'border-warning/60 bg-warning-tint text-warning-ink'
                      : 'border-line bg-card text-ink'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      runControls.approval || runControls.paused
                        ? 'bg-warning'
                        : 'animate-pulse bg-action'
                    }`}
                  />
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
                  className="neo-btn neo-btn-secondary neo-btn-xs"
                >
                  <Icon name={runControls.paused ? 'play' : 'pause'} className="h-3 w-3" />
                  {runControls.paused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={runControls.onStop}
                  disabled={stopping}
                  className="neo-btn neo-btn-secondary neo-btn-xs"
                >
                  <Icon name="stop" className="h-3 w-3" />
                  {stopping ? 'Stopping…' : 'Stop'}
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen((open) => !open)}
            aria-expanded={panelOpen}
            aria-label="Live preview"
            className="neo-btn neo-btn-secondary neo-btn-sm shrink-0 px-2.5"
          >
            <Icon name="panel" className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Live preview</span>
          </button>
        </header>

        {activeRun && activeRun.chatId !== activeChatId && (
          <div className="flex items-center justify-between gap-3 border-b border-warning/50 bg-warning-tint px-4 py-1.5 text-[12.5px] text-ink sm:px-6">
            <span>
              {serverState?.approval
                ? 'A task needs your approval.'
                : 'A command is running in another chat.'}
            </span>
            <button
              type="button"
              onClick={() => selectChat(activeRun.chatId)}
              className="neo-btn neo-btn-secondary neo-btn-xs shrink-0"
            >
              View task
            </button>
          </div>
        )}

        {hasMessages ? (
          <div className="chat-scene flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-[740px] space-y-6 px-4 py-6 sm:px-6">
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
            <div className="shrink-0 px-4 pb-4 pt-1 sm:px-6">
              <div className="mx-auto w-full max-w-[740px]">{composer}</div>
            </div>
          </div>
        ) : (
          <div className="chat-scene flex flex-1 flex-col items-center justify-center px-4 sm:px-6">
            <div className="w-full max-w-[740px] -translate-y-[3vh]">
              <h2 className="mb-5 text-center text-[26px] font-semibold tracking-[-0.025em] sm:text-[30px]">
                What&apos;s on your mind today?
              </h2>
              {composer}
            </div>
          </div>
        )}
      </main>

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onThemeChange={setTheme}
        resolvedTheme={resolvedTheme}
        sidebarWidth={sidebarWidth}
        executionMode={executionMode}
        modelName={aiConfig.model}
        connected={connected}
        providerConfig={aiConfig}
        providerDraft={providerDraft}
        onProviderChange={changeProviderDraft}
        onProviderSave={saveProvider}
        onProviderTest={testProvider}
        providerStatus={providerStatus}
        providerTesting={providerTesting}
        providerModels={providerModels}
        onResetLayout={() => {
          setSidebarWidth(256)
          setPanelWidth(420)
        }}
      />

      <ConfirmDeleteChat
        chat={chats.find((chat) => chat.id === pendingDeleteId) || null}
        onCancel={() => setPendingDeleteId(null)}
        onConfirm={confirmDeleteChat}
      />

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

      <div
        aria-hidden="true"
        className={`fixed inset-0 z-30 bg-sumi/40 transition-opacity duration-300 xl:hidden ${
          panelOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={() => setPanelOpen(false)}
      />
      <aside
        aria-label="Live preview"
        aria-hidden={!panelOpen}
        inert={!panelOpen}
        className={`neo-sidebar-right ${panelOpen ? 'is-open' : ''} ${
          panelResizing ? 'is-resizing select-none' : ''
        }`}
        style={{ '--sidebar-width': `${panelWidth}px` }}
      >
        <div className="neo-sidebar-clip">
          <div className="neo-sidebar-content bg-canvas p-2">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line bg-panel-raised shadow-card">
              <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-card text-muted">
                  <Icon name="globe" className="h-3 w-3" />
                </span>
                <h2 className="neo-section-label">
                  Live preview
                </h2>
                <button
                  type="button"
                  onClick={() => setPanelOpen(false)}
                  aria-label="Close live panel"
                  className="neo-btn neo-btn-ghost neo-btn-icon neo-btn-xs -mr-1 ml-auto"
                >
                  <Icon name="x" className="h-4 w-4" />
                </button>
              </div>

              {previewTabs.length > 0 && (
                <div className="border-b border-line px-3 py-2">
                  <div
                    role="group"
                    aria-label="Task tabs"
                    className="grid grid-cols-[repeat(auto-fit,minmax(84px,1fr))] gap-1"
                  >
                    {previewTabs.map((tab) => (
                      <button
                        key={tab.index}
                        type="button"
                        aria-pressed={tab.isPreview}
                        onClick={() => selectPreviewTab({ index: tab.index })}
                        title={tab.title || tab.url}
                        className={`flex h-7 min-w-0 items-center rounded-lg border px-2 text-left text-[11.5px] transition-colors ${
                          tab.isPreview
                            ? 'border-line-strong bg-transparent font-medium text-ink'
                            : 'border-transparent bg-transparent font-normal text-muted hover:border-line hover:text-ink'
                        }`}
                      >
                        <span className="min-w-0 truncate">{tab.title || tab.url}</span>
                      </button>
                    ))}
                  </div>
                  {previewTabs.some((tab) => tab.isPreview && !tab.isTaskPage) && (
                    <button
                      type="button"
                      onClick={() => selectPreviewTab({ follow: true })}
                      title="Mirror the tab the running task is using"
                      className="neo-btn neo-btn-ghost neo-btn-xs -mb-0.5 -ml-2 mt-1 px-2 text-[11.5px] text-link"
                    >
                      <Icon name="arrowRight" className="h-3.5 w-3.5" />
                      Follow task
                    </button>
                  )}
                </div>
              )}

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                <div className="overflow-hidden rounded-xl border border-line-strong bg-card shadow-card">
                  <div className="flex items-center gap-2 border-b border-line bg-panel-raised px-3 py-1.5">
                    <Icon name="globe" className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <p className="neo-mono min-w-0 flex-1 truncate text-muted">
                      {pageUrl ? pageUrl.replace(/^https?:\/\/(www\.)?/, '') : 'No page open'}
                    </p>
                    {previewLive && (
                      <span className="flex shrink-0 items-center gap-1 rounded-full bg-success/15 px-1.5 py-px text-[9.5px] font-medium text-success-ink">
                        <span className="h-1 w-1 rounded-full bg-success" />
                        Live
                      </span>
                    )}
                  </div>
                  {previewSrc ? (
                    <div className="relative bg-sumi">
                      <img
                        src={previewSrc}
                        alt="Live preview"
                        className="max-h-[340px] w-full object-contain object-top"
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2.5 px-4 py-9 text-center">
                      <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-panel-raised text-muted">
                        <Icon name="globe" className="h-4 w-4" />
                      </span>
                      <p className="text-[12px] leading-5 text-muted">
                        {previewError ||
                          (browsing && runChatId === activeChatId
                            ? 'Connecting live preview…'
                            : 'The page appears here when Neo uses the browser.')}
                      </p>
                    </div>
                  )}
                </div>

                {(runControls || pageUrl) && (
                  <section>
                    <h3 className="neo-section-label mb-1.5">
                      Quick controls
                    </h3>
                    <div className="flex gap-1.5">
                      {runControls && (
                        <button
                          type="button"
                          onClick={runControls.paused ? runControls.onResume : runControls.onPause}
                          className="neo-btn neo-btn-secondary neo-btn-sm flex-1"
                        >
                          <Icon name={runControls.paused ? 'play' : 'pause'} className="h-3.5 w-3.5" />
                          {runControls.paused ? 'Resume' : 'Pause'}
                        </button>
                      )}
                      {pageUrl && (
                        <a
                          href={pageUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="neo-btn neo-btn-secondary neo-btn-sm flex-1"
                        >
                          <Icon name="external" className="h-3.5 w-3.5" />
                          Open External
                        </a>
                      )}
                    </div>
                  </section>
                )}

                {visitedUrls.length > 0 && (
                  <section>
                    <h3 className="neo-section-label mb-1.5 flex items-center gap-1.5">
                      Visited pages
                      <span className="rounded-full border border-line bg-card px-1.5 text-[9.5px] font-medium leading-4 tabular-nums">
                        {visitedUrls.length}
                      </span>
                    </h3>
                    <ul className="space-y-1">
                      {visitedUrls.map((url, index) => (
                        <li key={url}>
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            title={url}
                            className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] transition-colors ${
                              index === 0
                                ? 'bg-link-tint text-link'
                                : 'text-muted hover:bg-card hover:text-ink'
                            }`}
                          >
                            <Icon name="globe" className="h-3 w-3 shrink-0 opacity-70" />
                            <span className="neo-mono min-w-0 flex-1 truncate">
                              {url.replace(/^https?:\/\/(www\.)?/, '')}
                            </span>
                            <Icon
                              name="external"
                              className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-70"
                            />
                          </a>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </div>
          </div>
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize live preview panel"
          aria-valuemin={320}
          aria-valuemax={900}
          aria-valuenow={panelWidth}
          aria-hidden={!panelOpen}
          tabIndex={panelOpen ? 0 : -1}
          title="Drag or use arrow keys to resize"
          onPointerDown={startPanelResize}
          onPointerMove={movePanelResize}
          onPointerUp={endPanelResize}
          onLostPointerCapture={endPanelResize}
          onKeyDown={nudgePanelWidth}
          className={`absolute left-0 top-0 z-20 h-full w-2 -translate-x-1/2 cursor-col-resize touch-none transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action ${
            panelResizing ? 'bg-action/40' : 'bg-transparent hover:bg-action/20'
          } ${panelOpen ? '' : 'pointer-events-none'}`}
        />
      </aside>
    </div>
  )
}
