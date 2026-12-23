const fs = require('node:fs')
const path = require('node:path')

const source = path.join(
  __dirname,
  'my-project',
  'src',
  'App.jsx'
)

const backup = `${source}.backup`

let code = fs.readFileSync(source, 'utf8')
  .replace(/\r\n/g, '\n')

if (code.includes('NeoWorkspace')) {
  throw new Error('The NEO UI migration is already installed.')
}

function replace(oldText, newText) {
  if (!code.includes(oldText)) {
    throw new Error(
      `Could not locate expected code:\n${oldText.slice(0, 160)}`
    )
  }

  code = code.replace(oldText, () => newText)
}

function replaceSection(startText, endText, newText) {
  const start = code.indexOf(startText)

  if (start === -1) {
    throw new Error(`Missing section: ${startText}`)
  }

  const end = code.indexOf(
    endText,
    start + startText.length
  )

  if (end === -1) {
    throw new Error(`Missing end marker: ${endText}`)
  }

  code = code.slice(0, start) + newText + code.slice(end)
}

// Imports

replace(
  "import { io } from 'socket.io-client'",
  `import { io } from 'socket.io-client'
import './App.css'

import {
  WelcomeScreen,
  WorkspaceHeader,
  ModeSelector,
  TaskHistory,
} from './components/NeoWorkspace'`
)

// Workspace state

replace(
  'export default function App() {',
  `export default function App() {
  const [connected, setConnected] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [executionMode, setExecutionMode] = useState('chat')`
)

// Mobile sidebar starts closed.

replace(
  'const [sidebarOpen, setSidebarOpen] = useState(true)',
  `const [sidebarOpen, setSidebarOpen] = useState(
    () => window.matchMedia('(min-width: 1024px)').matches
  )`
)

// Connection status

replace(
  'socketOkRef.current = true',
  `socketOkRef.current = true
      setConnected(true)`
)

replace(
  "socket.on('disconnect', () => {",
  `socket.on('disconnect', () => {
      setConnected(false)`
)

// Ignore preview frames when preview is off.

replace(
  'if (!frame?.data) return',
  'if (!previewIntentRef.current || !frame?.data) return'
)

// Expose the backend execution modes.

replace(
  "mode: 'chat',\n      acted: false,",
  `mode: executionMode,
      acted: false,`
)

replace(
  "JSON.stringify({ command: text, mode: 'chat', history })",
  `JSON.stringify({
          command: text,
          mode: executionMode,
          history,
        })`
)

replace(
  "mode: data.mode || 'chat',",
  'mode: data.mode || executionMode,'
)

// Do not present an incomplete run as successful.

replace(
  'completed: finalSteps.length,',
  `completed: data.completed === false
            ? 0
            : finalSteps.length,
          error: data.completed === false
            ? 'The task did not complete.'
            : '',`
)

// Close preview after the run finishes.

replace(
  'setActiveRun(null)',
  `setPreviewOn(false)
      setPreviewFrame('')
      setPreviewLive(false)
      setActiveRun(null)`
)

// Restore status and approval state during polling fallback.

replace(
  `const data = await (await fetch('/api/status')).json()`,
  `const data = await (await fetch('/api/status')).json()
        setServerState(data)`
)

// Close mobile sidebar on a new conversation.

replace(
  'function startNewChat() {',
  `function startNewChat() {
    if (window.matchMedia('(max-width: 1023px)').matches) {
      setSidebarOpen(false)
    }`
)

// Confirm chat deletion.

replace(
  'function deleteChat(id) {',
  `function deleteChat(id) {
    if (activeRun?.chatId === id) {
      window.alert('Stop the active command before deleting this chat.')
      return
    }

    if (!window.confirm('Delete this chat from this browser?')) {
      return
    }`
)

// Composer

replace(
  'className="group relative rounded-2xl border border-white/10',
  'className="neo-composer group relative rounded-2xl border border-white/10'
)

replace(
  'placeholder="Ask anything..."',
  `placeholder={
            executionMode === 'task'
              ? 'Describe a browser task for Neo…'
              : executionMode === 'rules'
                ? 'Enter a browser command…'
                : 'Ask Neo anything or give it a task…'
          }`
)

// Avoid sending during IME composition.

replace(
  "if (event.key === 'Enter' && !event.shiftKey) {",
  `if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {`
)

// Insert execution mode control before model selector.

const modelIndex = code.indexOf(
  'aria-label="Selected AI model"'
)

if (modelIndex === -1) {
  throw new Error('AI model selector not found.')
}

const modelWrapper = code.lastIndexOf(
  '<div className="relative">',
  modelIndex
)

if (modelWrapper === -1) {
  throw new Error('AI model selector wrapper not found.')
}

code =
  code.slice(0, modelWrapper) +
  `<ModeSelector
            value={executionMode}
            onChange={setExecutionMode}
            disabled={Boolean(activeRun)}
          />

          ` +
  code.slice(modelWrapper)

// Provider settings menu

replace(
  'className="absolute bottom-full left-0 z-20 mb-2 w-80',
  'className="neo-provider-menu absolute bottom-full left-0 z-20 mb-2 w-80'
)

// Main shell

replace(
  'relative flex h-screen overflow-hidden bg-[#141414]',
  'neo-app relative flex h-screen overflow-hidden bg-[#141414]'
)

replace(
  'className="fixed top-3 z-50',
  'className="neo-sidebar-toggle fixed top-3 z-50'
)

replace(
  'style={{ left: sidebarOpen ? sidebarWidth - 46 : 12 }}',
  `style={{
          left: sidebarOpen
            ? \`min(\${sidebarWidth - 46}px, calc(100vw - 70px))\`
            : 12,
        }}`
)

// Sidebar styling

replace(
  'className="relative z-40 flex shrink-0 flex-col',
  'className="neo-sidebar relative z-40 flex shrink-0 flex-col'
)

replace(
  'key={chat.id}',
  `key={chat.id}
                      aria-current={isActive ? 'true' : undefined}`
)

// User message

replace(
  'className="max-w-[85%] whitespace-pre-wrap break-words',
  'className="neo-user-message max-w-[85%] whitespace-pre-wrap break-words'
)

// Assistant avatar

replace(
  'className="mt-0.5 flex h-7 w-7',
  'className="neo-assistant-avatar mt-0.5 flex h-7 w-7'
)

// Assistant response

replace(
  'className="rounded-2xl border border-neutral-800 bg-neutral-900/40 px-4 py-3"',
  'className="neo-answer"'
)

// Activity log

replace(
  'className="rounded-xl border border-neutral-800 bg-neutral-950/70',
  'className="neo-activity rounded-xl border border-neutral-800 bg-neutral-950/70'
)

// Approval card

replace(
  'className="space-y-2 rounded-xl border border-neutral-600 bg-neutral-900/80',
  'className="neo-approval space-y-2 rounded-xl border border-neutral-600 bg-neutral-900/80'
)

// Preview

replace(
  'className="overflow-hidden rounded-xl border border-neutral-800 bg-black"',
  'className="neo-preview"'
)

// Error message

replace(
  'className="rounded-xl border border-neutral-800 bg-neutral-900/60 px-3.5 py-2.5 text-[13px] text-neutral-300"',
  'className="neo-message-error"'
)

// Replace main workspace, retaining existing message component.

replaceSection(
  '<main className="relative flex min-w-0 flex-1 flex-col bg-[#141414]">',
  '</main>',
  `<main className="neo-main relative flex min-w-0 flex-1 flex-col">

        <WorkspaceHeader
          connected={connected}
          serverState={serverState}
          sidebarOpen={sidebarOpen}
          activeChat={activeChat}
          onHistory={() => setHistoryOpen(true)}
        />

        {activeRun && activeRun.chatId !== activeChatId && (
          <div className="flex items-center justify-between gap-3 border-b border-violet-400/20 bg-violet-500/10 px-5 py-3 text-sm text-violet-200">
            <span>
              {serverState?.approval
                ? 'A task needs your approval.'
                : 'A command is running in another chat.'}
            </span>

            <button
              type="button"
              onClick={() => selectChat(activeRun.chatId)}
              className="shrink-0 rounded-lg border border-violet-400/30 px-3 py-1.5"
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
            onSuggestion={(prompt) => {
              setInput(prompt)
              inputRef.current?.focus()
            }}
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

      `
)

// Create backup before writing anything.

if (fs.existsSync(backup)) {
  throw new Error(
    'App.jsx.backup already exists. Preserve or rename it first.'
  )
}

fs.copyFileSync(source, backup)

fs.writeFileSync(source, code, 'utf8')

console.log('')
console.log('NEO UI migration completed.')
console.log('')
console.log('Updated: my-project/src/App.jsx')
console.log('Backup:  my-project/src/App.jsx.backup')
console.log('')
console.log('Run npm run build to validate the changes.')
console.log('')