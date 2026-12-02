import type { AgentInfo, EngineInterface, Register } from 'claude-code'

// Feeds Herdr's "agent-detail" panel. While this session runs in a Herdr
// terminal (HC_TERMINAL_ID is set), it writes the main agent and every
// sub-agent to ~/.claude/herdr-agents/<terminal>.json: when something changed
// (checked every TICK_MS), and at least every HEARTBEAT_MS so the panel can
// tell a live session from one that died. The file goes when the session ends.

const TICK_MS = 1500
const HEARTBEAT_MS = 15_000

type Activity = { text: string; at: number }
type Usage = NonNullable<AgentInfo['usage']>[number]

// This copy of the module's state; a reload starts it over.
const feed = {
  file: undefined as string | undefined,
  terminal: '',
  timer: undefined as { cancel(): void } | undefined,
  isPublishing: false,
  lastBody: '',
  lastWriteAt: 0,
  state: 'idle' as 'busy' | 'waiting' | 'idle',
  waitingFor: undefined as string | undefined,
  turnStartedAt: undefined as number | undefined,
  lastTurnMs: undefined as number | undefined,
  task: '',
  mainEffort: undefined as string | undefined,
  // Tool calls under way, per loop ('main' or an agent id), newest last.
  running: new Map<string, Activity[]>(),
  endedAt: new Map<string, number>(),
}

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

const fileName = (p: unknown): string =>
  typeof p === 'string' ? (p.split(/[\\/]/).pop() ?? p) : ''

// What a tool call is doing, in a few words.
function describe(tool: string, input: Record<string, unknown>): string {
  const s = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return `${tool}: ${oneLine(s('description') || s('command'), 90)}`
    case 'Read':
      return `Reading ${fileName(input.file_path)}`
    case 'Edit':
      return `Editing ${fileName(input.file_path)}`
    case 'Write':
      return `Writing ${fileName(input.file_path)}`
    case 'NotebookEdit':
      return `Editing ${fileName(input.notebook_path)}`
    case 'Grep':
      return `Searching for "${oneLine(s('pattern'), 60)}"`
    case 'Glob':
      return `Finding ${oneLine(s('pattern'), 60)}`
    case 'WebFetch':
      return `Fetching ${oneLine(s('url'), 80)}`
    case 'WebSearch':
      return `Web search: ${oneLine(s('query'), 70)}`
    case 'Agent':
      return `Running agent: ${oneLine(s('description'), 70)}`
    case 'Skill':
      return `Using skill ${s('skill')}`
    case 'TodoWrite':
      return 'Updating the todo list'
    default: {
      if (tool.startsWith('mcp__')) {
        const [, server = '', name = ''] = tool.split('__')
        return `${server}: ${name}`
      }
      return tool
    }
  }
}

const total = (a: AgentInfo, pick: (u: Usage) => number): number =>
  (a.usage ?? []).reduce((n, u) => n + pick(u), 0)

// A turn's text that a person typed, not a notice the engine wakes the loop with.
const isPrompt = (text: string): boolean => {
  const t = text.trim()
  return t !== '' && !/^<(task-notification|system-reminder|local-command|command-name|command-message)\b/.test(t)
}

const isActive = (status: AgentInfo['status']): boolean =>
  status === 'running' || status === 'pending' || status === 'waiting'

function doing(key: string): { activity: string | null; since: number | null; more: number } {
  const list = feed.running.get(key) ?? []
  const last = list.at(-1)
  return { activity: last?.text ?? null, since: last?.at ?? null, more: Math.max(0, list.length - 1) }
}

async function publish($: EngineInterface): Promise<void> {
  const file = feed.file
  if (file === undefined || feed.isPublishing) return
  feed.isPublishing = true
  try {
    // A `claude -p` started from a shell inside this terminal inherits
    // HC_TERMINAL_ID too; only the interactive session owns the file.
    const surfaces = await $.session.surfaces()
    if (!surfaces.includes('terminal')) return
    const [list, usage, model, sessionId, cwd, now] = await Promise.all([
      $.agent.list(),
      $.session.usage(),
      $.session.model(),
      $.session.id(),
      $.session.cwd(),
      $.clock.now(),
    ])
    const mainEffort = feed.mainEffort ?? null
    const agents = list.map(a => {
      const active = isActive(a.status)
      if (active) feed.endedAt.delete(a.id)
      else if (!feed.endedAt.has(a.id)) feed.endedAt.set(a.id, a.lastRequest?.at ?? now)
      const own = a.effort ?? a.lastRequest?.effort
      const label = a.label.trim()
      return {
        id: a.id,
        name: a.name ?? null,
        description: a.description,
        type: a.type,
        kind: a.kind,
        status: a.status,
        parentId: a.parentId ?? null,
        model: a.model ?? a.lastRequest?.model ?? null,
        effort: own ?? mainEffort,
        effortInherited: own === undefined,
        tokens: a.tokenCount,
        contextWindow: a.contextWindowSize ?? null,
        inputTokens: total(a, u => u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens),
        outputTokens: total(a, u => u.output_tokens),
        costUsd: a.cost?.usd ?? null,
        progress: label !== '' && label !== a.description ? oneLine(label, 400) : null,
        ...(active ? doing(a.id) : { activity: null, since: null, more: 0 }),
        startedAt: a.startTime,
        endedAt: active ? null : (feed.endedAt.get(a.id) ?? null),
      }
    })
    const body = {
      v: 1,
      app: 'claude-code',
      terminal: feed.terminal,
      sessionId,
      cwd,
      main: {
        model,
        effort: mainEffort,
        state: feed.state,
        waitingFor: feed.waitingFor ?? null,
        task: feed.task === '' ? null : feed.task,
        ...doing('main'),
        sessionStartedAt: usage.startedAt,
        turnStartedAt: feed.state === 'idle' ? null : (feed.turnStartedAt ?? null),
        lastTurnMs: feed.lastTurnMs ?? null,
        contextTokens: usage.context.tokens ?? null,
        contextWindow: usage.context.window,
        contextPercent: usage.context.percent ?? null,
        costUsd: usage.cost?.usd ?? null,
      },
      agents,
    }
    const text = JSON.stringify(body)
    if (text === feed.lastBody && now - feed.lastWriteAt < HEARTBEAT_MS) return
    // Write beside it, then swap it in, so the panel never reads half a file.
    await $.fs.write(`${file}.tmp`, JSON.stringify({ ...body, updatedAt: now }))
    await $.fs.rename(`${file}.tmp`, file)
    feed.lastBody = text
    feed.lastWriteAt = now
  } catch {
    // The next tick tries again (a reader may hold the file on Windows).
  } finally {
    feed.isPublishing = false
  }
}

// The main loop's effort: CLAUDE_CODE_EFFORT_LEVEL, else the saved setting,
// which `/effort` writes. Read at the start and at each of the person's turns.
async function readEffort($: EngineInterface): Promise<void> {
  const fromEnv = await $.env.get('CLAUDE_CODE_EFFORT_LEVEL')
  const saved = await $.settings.read({ key: 'effortLevel' }).catch(() => undefined)
  feed.mainEffort =
    fromEnv !== undefined && fromEnv !== 'auto' && fromEnv !== 'unset'
      ? fromEnv
      : typeof saved === 'string'
        ? saved
        : undefined
}

async function start($: EngineInterface): Promise<void> {
  feed.terminal = (await $.env.get('HC_TERMINAL_ID')) ?? ''
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (feed.terminal === '' || home === undefined) return
  feed.file = `${home.replace(/[\\/]+$/, '')}/.claude/herdr-agents/${feed.terminal}.json`
  await readEffort($)
  feed.timer?.cancel()
  feed.timer = $.clock.every(TICK_MS, () => void publish($))
  void publish($)
}

async function stop($: EngineInterface): Promise<void> {
  feed.timer?.cancel()
  feed.timer = undefined
  const gone = feed.file
  feed.file = undefined
  if (gone !== undefined) await $.fs.remove(gone).catch(() => undefined)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await start($)
    return started
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      feed.task = ''
      feed.lastTurnMs = undefined
      feed.endedAt.clear()
      feed.running.clear()
    } else {
      await stop($)
    }
    return next(e)
  })

  on('session.state', (_$, e, next) => {
    feed.state = e.status
    feed.waitingFor = e.waitingFor
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      feed.turnStartedAt = await $.clock.now()
      if (isPrompt(e.text)) feed.task = oneLine(e.text, 400)
      await readEffort($)
    } else {
      feed.endedAt.delete(e.agentId)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      feed.lastTurnMs = e.durationMs
      feed.running.delete('main')
    } else {
      feed.endedAt.set(e.agentId, await $.clock.now())
      feed.running.delete(e.agentId)
    }
    return next(e)
  })

  on('tool.call', async (_$, e, next) => {
    const key = e.agentId ?? 'main'
    const mine: Activity = {
      text: describe(String(e.tool), e as unknown as Record<string, unknown>),
      at: Date.now(),
    }
    feed.running.set(key, [...(feed.running.get(key) ?? []), mine])
    try {
      return await next(e)
    } finally {
      const left = (feed.running.get(key) ?? []).filter(x => x !== mine)
      if (left.length > 0) feed.running.set(key, left)
      else feed.running.delete(key)
    }
  }).catch((_$, e, next) => next(e))
}
