import { useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import './App.css'

import {
  WelcomeScreen,
  WorkspaceHeader,
  ModeSelector,
  TaskHistory,
} from './components/NeoWorkspace'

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
        <div className="neo-user-message max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-neutral-800 px-4 py-2.5 text-[15px] leading-6 text-neutral-100">
          {message.text}
        </div>
        <button
          type="button"
          onClick={copyText}
          aria-label="Copy command"
          title="Copy command"
          className="inline-flex items-center gap-1.5 px-1 text-[11px] text-neutral-500 opacity-0 transition hover:text-neutral-200 focus:opacity-100 group-hover:opacity-100"
        >
          <Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    )
  }

  const steps = message.steps || []

  return (
    <div className="flex gap-3">
      <div className="neo-assistant-avatar mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-neutral-800 via-neutral-900 to-black ring-1 ring-white/15">
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-white" fill="none" aria-hidden="true">
          <ellipse cx="12" cy="12" rx="9" ry="4.2" transform="rotate(-32 12 12)" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.4" />
          <path d="M12 7.2 15.2 12 12 16.8 8.8 12Z" fill="currentColor" className={message.running ? 'animate-pulse' : ''} />
          <circle cx="19.3" cy="7.4" r="1.4" fill="currentColor" />
        </svg>
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        {steps.length > 0 && (
          <ol className="space-y-2">
            {steps.map((label, index) => {
              const done = index < message.completed
              const active = message.running && index === message.currentIndex
              return (
                <li key={index} className="flex items-center gap-2.5 text-[13px]">
                  {done ? (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-neutral-200 text-black">
                      <Icon name="check" className="h-2.5 w-2.5" />
                    </span>
                  ) : active ? (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-neutral-700 border-t-white" />
                    </span>
                  ) : (
                    <span className="h-4 w-4 shrink-0 rounded-full border border-neutral-700" />
                  )}
                  <span className={done ? 'text-neutral-300' : active ? 'text-white' : 'text-neutral-600'}>
                    {label}
                  </span>
                </li>
              )
            })}
          </ol>
        )}

        {message.running && steps.length === 0 && (
          <p className="flex items-center gap-2.5 text-[13px] text-neutral-400">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-700 border-t-white" />
            Running command…
          </p>
        )}

        {message.paused && message.running && (
          <p className="text-[13px] text-neutral-400">Paused — the agent stops between steps until resumed.</p>
        )}

        {controls?.running && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={controls.paused ? controls.onResume : controls.onPause}
              className="rounded-lg border border-neutral-800 px-3 py-1.5 text-[12px] text-neutral-300 transition hover:border-neutral-600 hover:text-white"
            >
              {controls.paused ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              onClick={controls.onStop}
              disabled={controls.stopping}
              className="rounded-lg border border-neutral-800 px-3 py-1.5 text-[12px] text-neutral-300 transition hover:border-neutral-600 hover:text-white disabled:opacity-50"
            >
              {controls.stopping ? 'Stopping…' : 'Stop'}
            </button>
            <button
              type="button"
              onClick={controls.onTogglePreview}
              className={`rounded-lg border px-3 py-1.5 text-[12px] transition ${
                controls.previewOn
                  ? 'border-neutral-500 bg-neutral-800 text-white'
                  : 'border-neutral-800 text-neutral-300 hover:border-neutral-600 hover:text-white'
              }`}
            >
              {controls.previewOn ? 'Hide preview' : 'Live preview'}
            </button>
          </div>
        )}

        {controls?.previewOn && (
          <div className="neo-preview">
            {controls.previewFrame || controls.previewUrl ? (
              <div className="relative">
                <img
                  src={controls.previewFrame || controls.previewUrl}
                  alt="Live browser preview"
                  className="max-h-[420px] w-full object-contain object-top bg-black"
                />
                {controls.previewLive && (
                  <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-white">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />
                    Live
                  </span>
                )}
              </div>
            ) : (
              <p className="px-3 py-4 text-[13px] text-neutral-500">
                {controls.previewError || 'Connecting live preview…'}
              </p>
            )}
          </div>
        )}

        {controls?.approval && (
          <div className="neo-approval space-y-2 rounded-xl border border-neutral-600 bg-neutral-900/80 px-4 py-3">
            <p className="text-[13px] font-medium text-white">
              Confirmation needed: {controls.approval.label || 'sensitive action'}
            </p>
            {controls.approval.action && (
              <p className="break-all text-[12px] text-neutral-500">
                {JSON.stringify(controls.approval.action)}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={controls.onApprove}
                className="rounded-lg bg-white px-3 py-1.5 text-[12px] font-medium text-black transition hover:bg-neutral-200"
              >
                Approve
              </button>
              <button
                type="button"
                onClick={controls.onDecline}
                className="rounded-lg border border-neutral-700 px-3 py-1.5 text-[12px] text-neutral-300 transition hover:border-neutral-500 hover:text-white"
              >
                Decline
              </button>
            </div>
          </div>
        )}

        {/* Activity is only shown when the assistant actually used the browser. */}
        {(message.timeline || []).some((event) => event.type !== 'done') && (
          <div className="neo-activity rounded-xl border border-neutral-800 bg-neutral-950/70 px-3.5 py-2.5">
            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-neutral-500">Activity</p>
            <ul className="max-h-56 space-y-1 overflow-y-auto">
              {message.timeline.map((event, index) => (
                <li key={`${event.at}-${index}`} className="flex gap-2.5 text-[12px] leading-5">
                  <span className="shrink-0 tabular-nums text-neutral-600">{formatTime(event.at)}</span>
                  <span
                    className={
                      event.type === 'error'
                        ? 'text-neutral-400'
                        : event.type === 'approval'
                          ? 'text-white'
                          : event.type === 'result'
                            ? 'text-neutral-300'
                            : 'text-neutral-500'
                    }
                  >
                    {event.label}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {message.screenshot && (
          <a
            href={message.screenshot}
            target="_blank"
            rel="noreferrer"
            className="block w-fit max-w-full overflow-hidden rounded-xl border border-neutral-800"
          >
            <img
              src={message.screenshot}
              alt="Screenshot requested by the command"
              className="max-h-[420px] w-auto max-w-full object-contain"
            />
          </a>
        )}

        {message.url && !message.error && (
          <a
            href={message.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex max-w-full items-center gap-2 rounded-full border border-neutral-800 px-3 py-1.5 text-xs text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
          >
            <Icon name="globe" className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{message.title || message.url}</span>
          </a>
        )}

        {message.content && (
          <div className="rounded-xl border border-neutral-800 bg-neutral-900/50 px-3.5 py-2.5">
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-neutral-500">Page content</p>
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-5 text-neutral-300">
              {message.content}
            </p>
          </div>
        )}

        {message.answer && (
          <div className="neo-answer">
            {message.acted && (
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-neutral-500">Result</p>
            )}
            <p className="whitespace-pre-wrap break-words text-[14px] leading-6 text-neutral-200">{message.answer}</p>
            {message.links?.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {message.links.map((link, index) => (
                  <a
                    key={`${link.href}-${index}`}
                    href={link.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-neutral-800 px-3 py-1.5 text-xs text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
                  >
                    <Icon name="globe" className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{link.text || link.href}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}

        {message.error && (
          <p className="neo-message-error">
            {message.error}
          </p>
        )}
      </div>
    </div>
  )
}

export default function App() {
  const [connected, setConnected] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [executionMode, setExecutionMode] = useState('chat')
  const [chats, setChats] = useState(loadChats)
  const [activeChatId, setActiveChatId] = useState(null)
  const [input, setInput] = useState('')
  const [activeRun, setActiveRun] = useState(null)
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
    return 288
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

  useEffect(() => {
    if (!activeRun) setStopping(false)
  }, [activeRun])

  useEffect(() => () => recognitionRef.current?.abort(), [])

  // Live updates over Socket.IO: steps, activity events, approval requests
  // arrive in real time (HTTP polling below only runs if the socket drops).
  useEffect(() => {
    const socket = io({ transports: ['websocket', 'polling'] })
    socketRef.current = socket

    socket.on('connect', () => {
      socketOkRef.current = true
      setConnected(true)
      // Re-subscribe to the live preview after a (re)connect.
      if (previewIntentRef.current) socket.emit('neo:preview:start')
    })
    socket.on('disconnect', () => {
      setConnected(false)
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
      if (!previewIntentRef.current || !frame?.data) return
      setPreviewFrame(`data:image/jpeg;base64,${frame.data}`)
      setPreviewLive(true)
      setPreviewError('')
    })
    socket.on('neo:preview:status', (s) => {
      setPreviewLive(Boolean(s?.active))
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
      setPreviewLive(false)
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
        body: JSON.stringify({
          command: text,
          mode: executionMode,
          history,
        }),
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
          completed: data.completed === false
            ? 0
            : finalSteps.length,
          error: data.completed === false
            ? 'The task did not complete.'
            : '',
          title: data.title || '',
          url: data.url || '',
          screenshot: data.screenshot || null,
          content: data.content || '',
          answer: data.answer || '',
          links: data.links || [],
          mode: data.mode || executionMode,
          acted: Boolean(data.acted),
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
          error: error.message || 'The command failed.',
        }))
      )
    } finally {
      setPreviewOn(false)
      setPreviewFrame('')
      setPreviewLive(false)
      setActiveRun(null)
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
    if (window.matchMedia('(max-width: 1023px)').matches) {
      setSidebarOpen(false)
    }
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

    if (!window.confirm('Delete this chat from this browser?')) {
      return
    }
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
      return
    }
    setPreviewUrl('')
    setPreviewFrame('')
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

  const composer = (
    // One surface: input on top, controls in a footer row. Height comes from the
    // textarea alone (see the auto-grow effect), so there is no dead space and
    // the bar does not jump on the first keystroke.
    <div className="neo-composer group relative rounded-2xl border border-white/10 bg-[#161616] transition-colors duration-150 focus-within:border-white/25 focus-within:bg-[#1a1a1a]">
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
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault()
              send()
            }
          }}
          placeholder={
            executionMode === 'task'
              ? 'Describe a browser task for Neo…'
              : executionMode === 'rules'
                ? 'Enter a browser command…'
                : 'Ask Neo anything or give it a task…'
          }
          spellCheck={false}
          className="block w-full resize-none overflow-y-auto bg-transparent text-[15px] leading-6 text-neutral-100 placeholder:text-neutral-500"
        />
      </div>

      <div className="flex items-center justify-between gap-3 px-2.5 pb-2.5 pt-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={toggleVoice}
            disabled={Boolean(activeRun)}
            aria-label={listening ? 'Stop voice input' : 'Voice command (experimental)'}
            title={listening ? 'Stop voice input' : 'Voice command (experimental)'}
            className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors duration-150 disabled:opacity-40 sm:h-8 sm:w-8 ${
              listening
                ? 'bg-white text-black'
                : 'text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100'
            }`}
          >
            <Icon name="mic" className={`h-[15px] w-[15px] ${listening ? 'animate-pulse' : ''}`} />
          </button>
          <ModeSelector
            value={executionMode}
            onChange={setExecutionMode}
            disabled={Boolean(activeRun)}
          />

          <div className="relative">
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
            className="inline-flex h-11 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12px] text-neutral-400 sm:h-8 transition-colors duration-150 hover:bg-white/[0.06] hover:text-neutral-200 disabled:opacity-40"
          >
            <span className="max-w-[180px] truncate">{aiConfig.model}</span>
            {/* Down head marks the control as a dropdown, and flips when open. */}
            <Icon
              name="chevronDown"
              className={`h-3 w-3 shrink-0 text-neutral-500 transition-transform duration-150 ${modelOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {modelOpen && (() => {
            const providers = aiConfig.providers?.length ? aiConfig.providers : DEFAULT_PROVIDERS
            const selectedMeta = providers.find((p) => p.id === aiDraft.provider) || providers[0]
            const keyPlaceholder = selectedMeta?.hasApiKey
              ? (selectedMeta.apiKeySource === 'env' ? 'Using env var (override…)' : 'Saved (enter to replace)')
              : (selectedMeta?.requiresApiKey ? 'Paste API key' : 'Optional for local servers')
            return (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setModelOpen(false)} />
                <div className="neo-provider-menu absolute bottom-full left-0 z-20 mb-2 w-80 rounded-xl border border-neutral-800 bg-[#1b1b1b] p-3 shadow-2xl shadow-black/60">
                  <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-neutral-500">AI provider</p>
                  <label className="mb-2 block text-[12px] text-neutral-400">
                    Provider
                    <select
                      value={aiDraft.provider}
                      onChange={(event) => changeAiProvider(event.target.value)}
                      className="mt-1 w-full rounded-lg border border-neutral-800 bg-neutral-900 px-2.5 py-1.5 text-[13px] text-neutral-100 outline-none focus:border-neutral-600"
                    >
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="mb-2 block text-[12px] text-neutral-400">
                    Base URL
                    <input
                      value={aiDraft.baseUrl}
                      onChange={(event) => setAiDraft((draft) => ({ ...draft, baseUrl: event.target.value }))}
                      spellCheck={false}
                      className="mt-1 w-full rounded-lg border border-neutral-800 bg-neutral-900 px-2.5 py-1.5 text-[13px] text-neutral-100 outline-none focus:border-neutral-600"
                    />
                  </label>
                  <label className="mb-2 block text-[12px] text-neutral-400">
                    Model
                    <input
                      list="neo-ai-models"
                      value={aiDraft.model}
                      onChange={(event) => setAiDraft((draft) => ({ ...draft, model: event.target.value }))}
                      spellCheck={false}
                      className="mt-1 w-full rounded-lg border border-neutral-800 bg-neutral-900 px-2.5 py-1.5 text-[13px] text-neutral-100 outline-none focus:border-neutral-600"
                    />
                    {aiModels.length > 0 && (
                      <datalist id="neo-ai-models">
                        {aiModels.map((m) => <option key={m} value={m} />)}
                      </datalist>
                    )}
                  </label>
                  {aiDraft.provider === 'crowllm' && (
                    <label className="mb-2 block text-[12px] text-neutral-400">
                      Fallback models
                      <input
                        value={aiDraft.fallbackModels}
                        onChange={(event) => setAiDraft((draft) => ({ ...draft, fallbackModels: event.target.value }))}
                        placeholder="glm-4.7-flash:free"
                        title="Comma-separated free models tried, in order, when the main model is rate-limited (HTTP 429)."
                        spellCheck={false}
                        className="mt-1 w-full rounded-lg border border-neutral-800 bg-neutral-900 px-2.5 py-1.5 text-[13px] text-neutral-100 outline-none placeholder:text-neutral-600 focus:border-neutral-600"
                      />
                    </label>
                  )}
                  {aiDraft.provider !== 'ollama' && (
                    <label className="block text-[12px] text-neutral-400">
                      <span className="flex items-center justify-between">
                        <span>API key</span>
                        {selectedMeta?.apiKeySource === 'config' && (
                          <button
                            type="button"
                            onClick={() => saveAiSettings({ apiKey: '', clearApiKey: true })}
                            className="text-[11px] text-neutral-500 transition hover:text-neutral-200"
                          >
                            Clear
                          </button>
                        )}
                      </span>
                      <input
                        type="password"
                        value={aiDraft.apiKey}
                        onChange={(event) => setAiDraft((draft) => ({ ...draft, apiKey: event.target.value }))}
                        placeholder={keyPlaceholder}
                        autoComplete="off"
                        spellCheck={false}
                        className="mt-1 w-full rounded-lg border border-neutral-800 bg-neutral-900 px-2.5 py-1.5 text-[13px] text-neutral-100 outline-none placeholder:text-neutral-600 focus:border-neutral-600"
                      />
                    </label>
                  )}
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={async () => { if (await saveAiSettings()) setModelOpen(false) }}
                      className="rounded-lg bg-white px-3 py-1.5 text-[12px] font-medium text-black transition hover:bg-neutral-200"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={testAi}
                      disabled={testing}
                      className="rounded-lg border border-neutral-800 px-3 py-1.5 text-[12px] text-neutral-300 transition hover:border-neutral-600 hover:text-white disabled:opacity-50"
                    >
                      {testing ? 'Testing…' : 'Test'}
                    </button>
                  </div>
                  {aiTest && <p className="mt-2 break-words text-[12px] leading-5 text-neutral-500">{aiTest}</p>}
                </div>
              </>
            )
          })()}
          </div>
        </div>

        {/* One control that changes meaning, rather than two that swap places. */}
        {activeRun ? (
          <button
            type="button"
            onClick={stopRun}
            disabled={stopping}
            aria-label="Stop command"
            title="Stop command"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-neutral-600 text-white sm:h-8 sm:w-8 transition-colors duration-150 hover:bg-neutral-500 disabled:opacity-50"
          >
            <Icon name="stop" className="h-3 w-3" />
          </button>
        ) : (
          <button
            type="button"
            onClick={send}
            disabled={!input.trim()}
            aria-label="Send command"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-black sm:h-8 sm:w-8 transition-all duration-150 hover:bg-neutral-200 disabled:scale-95 disabled:cursor-not-allowed disabled:bg-neutral-800 disabled:text-neutral-500"
          >
            <Icon name="arrowUp" className="h-4 w-4" />
          </button>
        )}
      </div>
      {voiceNotice && <p className="px-3.5 pb-2.5 text-[12px] text-neutral-400">{voiceNotice}</p>}
    </div>
  )

  return (
    <div className={`neo-app relative flex h-screen overflow-hidden bg-[#141414] text-neutral-100 ${resizing ? 'select-none' : ''}`}>
      <button
        type="button"
        onClick={() => setSidebarOpen((open) => !open)}
        aria-label={sidebarOpen ? 'Close chat history' : 'Open chat history'}
        title={sidebarOpen ? 'Close chat history' : 'Open chat history'}
        style={{
          left: sidebarOpen
            ? `min(${sidebarWidth - 46}px, calc(100vw - 70px))`
            : 12,
        }}
        className="neo-sidebar-toggle fixed top-3 z-50 flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-800 bg-[#111]/95 text-neutral-400 transition-[left,colors] duration-150 hover:border-neutral-600 hover:text-white"
      >
        <Icon name={sidebarOpen ? 'x' : 'menu'} className="h-5 w-5" />
      </button>
      {sidebarOpen && (
        <>
          <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setSidebarOpen(false)} />
          <aside
            className="neo-sidebar relative z-40 flex shrink-0 flex-col border-r border-neutral-900 bg-[#0a0a0a] p-3"
            style={{ width: sidebarWidth }}
          >
            <div className="border-b border-neutral-800/70 px-1 pb-3 pt-1">
              <div className="flex items-center px-1">
                <img src="/neo-logo.svg" alt="NEO" className="h-7 w-auto max-w-[80%] object-contain object-left" />
              </div>
          <button
            type="button"
            onClick={startNewChat}
            className="mt-3 flex w-full items-center gap-2.5 rounded-xl border border-neutral-800/80 bg-neutral-900/40 px-3 py-2 text-sm text-neutral-200 shadow-[0_1px_0_rgba(255,255,255,0.03)_inset] transition hover:border-neutral-600 hover:bg-neutral-800/70 hover:text-white"
          >
            <Icon name="plus" className="h-4 w-4" />
            New chat
          </button>
        </div>

        <div className="px-2.5 pb-2 pt-4 text-[10px] font-medium uppercase tracking-[0.16em] text-neutral-600">
          Chats
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {orderedChats.length === 0 ? (
            <p className="px-2.5 py-2 text-xs text-neutral-600">No chats yet.</p>
          ) : (            <ul className="space-y-0.5">
              {orderedChats.map((chat) => {
                const isActive = chat.id === activeChatId
                const isEditing = chat.id === editingId
                return (
                  <li
                    key={chat.id}
                      aria-current={isActive ? 'true' : undefined}
                    className={`group relative flex items-center rounded-xl transition ${
                      isActive
                        ? 'bg-neutral-800/80 text-white'
                        : 'text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200'
                    }`}
                  >
                    {isEditing ? (
                      <input
                        autoFocus
                        value={draftTitle}
                        onChange={(event) => setDraftTitle(event.target.value)}
                        onBlur={() => commitRename(chat.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitRename(chat.id)
                          if (event.key === 'Escape') setEditingId(null)
                        }}
                        className="w-full rounded-xl bg-transparent px-2.5 py-2 text-sm text-white outline-none"
                      />
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => selectChat(chat.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left text-sm"
                        >
                          {chat.pinned && <Icon name="pin" filled className="h-3.5 w-3.5 shrink-0 text-neutral-200" />}
                          <span className="truncate">{chat.title}</span>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5 pr-1.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={() => togglePin(chat.id)}
                            title={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                            aria-label={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                            className="rounded-md p-1.5 text-neutral-500 transition hover:bg-neutral-700 hover:text-white"
                          >
                            <Icon name="pin" filled={Boolean(chat.pinned)} className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => startRename(chat)}
                            title="Rename chat"
                            aria-label="Rename chat"
                            className="rounded-md p-1.5 text-neutral-500 transition hover:bg-neutral-700 hover:text-white"
                          >
                            <Icon name="pencil" className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteChat(chat.id)}
                            title="Delete chat"
                            aria-label="Delete chat"
                            className="rounded-md p-1.5 text-neutral-500 transition hover:bg-neutral-700 hover:text-white"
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
          )}
        </div>

        <p className="border-t border-neutral-900 px-2.5 pb-1 pt-3 text-[11px] text-neutral-600">
          Chat history is saved in this browser.
        </p>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat history"
          title="Drag to resize"
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onLostPointerCapture={endResize}
          className={`absolute right-0 top-0 z-20 h-full w-2 -translate-x-1/2 cursor-col-resize transition ${
            resizing ? 'bg-neutral-600' : 'bg-transparent hover:bg-neutral-700/60'
          }`}
        />
          </aside>
        </>
      )}

      <main className="neo-main relative flex min-w-0 flex-1 flex-col">

        <WorkspaceHeader
          connected={connected}
          serverState={serverState}
          sidebarOpen={sidebarOpen}
          activeChat={activeChat}
          onHistory={() => setHistoryOpen(true)}
        />

        {activeRun && activeRun.chatId !== activeChatId && (
          <div className="flex items-center justify-between gap-3 border-b border-neutral-800 bg-neutral-900/70 px-5 py-3 text-sm text-neutral-200">
            <span>
              {serverState?.approval
                ? 'A task needs your approval.'
                : 'A command is running in another chat.'}
            </span>

            <button
              type="button"
              onClick={() => selectChat(activeRun.chatId)}
              className="shrink-0 rounded-lg border border-neutral-700 bg-neutral-800/80 px-3 py-1.5 text-neutral-100 transition hover:border-neutral-500 hover:bg-neutral-700"
            >
              View task
            </button>
          </div>
        )}

        {hasMessages ? (
          <>
            <div className="neo-transcript flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-3xl space-y-7 px-6 pb-6 pt-8">

                {activeChat.messages.map((message) => (
                  <MessageRow
                    key={message.id}
                    message={message}
                    controls={
                      activeRun?.messageId === message.id
                        ? runControls
                        : null
                    }
                  />
                ))}

                <div ref={endRef} />
              </div>
            </div>

            <div className="neo-chat-footer">
              <div className="mx-auto w-full max-w-3xl">
                {composer}
              </div>
            </div>
          </>
        ) : (
          <WelcomeScreen
            composer={composer}
            listening={listening}
            running={Boolean(activeRun)}
          />
        )}

        <TaskHistory
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          running={Boolean(activeRun)}
          onReuse={(command, mode) => {
            setInput(command)

            setExecutionMode(
              ['chat', 'task', 'rules'].includes(mode)
                ? mode
                : 'chat'
            )

            requestAnimationFrame(() => {
              inputRef.current?.focus()
            })
          }}
        />

      </main>
    </div>
  )
}
