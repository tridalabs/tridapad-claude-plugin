import type { EngineInterface, Register } from 'claude-code'

// Requests from TridaPad's Claude panel run in this Claude Code session: no new
// window, no paste. Every few seconds the mod checks in with TridaPad (the panel's
// green dot) and takes the oldest waiting request, which runs here straight away;
// when that turn ends, it reports the answer back so the panel can show it. Only the
// person, signed in to TridaPad, can queue a request: TridaPad refuses one sent with
// an API key.
const POLL_MS = 3000
// A session takes a request only while its TridaPad tools answer: one whose MCP
// server is off, or was restarted under it, would get the request with no tools to
// build it. A check that worked is trusted this long; one that failed is tried again
// at the next poll, and meanwhile the request waits for another session.
const TOOLS_OK_MS = 15000

type Panel = {
  base: string
  apiKey: string
  // Where this session runs: only a terminal session takes the panel's requests.
  surface: string | null
  // The request this session took and hasn't reported yet, and the token of its lease:
  // checking in with it keeps TridaPad from handing the request to another session.
  runId: string | null
  lease: string | null
  // True once that request's prompt has entered: the next main-loop turn end is its.
  isEntered: boolean
  isChecking: boolean
  // Until when (clock ms) the last check of the TridaPad tools stands.
  toolsOkUntil: number
}

// Why this session can't run a request now, or null when its TridaPad tools work.
// A real call, not only the connection's state: a server restarted under the session
// still reads as connected until a call fails, and the call dials it again.
async function toolsProblem($: EngineInterface, panel: Panel): Promise<string | null> {
  const now = await $.clock.now()
  if (now < panel.toolsOkUntil) return null
  try {
    const tools = await $.mcp.connect('tridapad')
    if (!tools.isConnected) return 'tools not connected (/mcp)'
    const probe = await $.mcp.call(tools.server, 'list_data_sources')
    if (probe.isError) return 'tools not answering (/mcp)'
  } catch {
    return 'tools not answering (/mcp)'
  }
  panel.toolsOkUntil = now + TOOLS_OK_MS
  return null
}

// Whether the session is in the middle of something: a turn, a background agent, or
// a question to the person. A request taken then would wait behind it, while a free
// session could run it now. Where the engine doesn't say, the session counts as free.
async function isBusy($: EngineInterface): Promise<boolean> {
  try {
    const status = (await $.session.info()).state?.status
    return status === 'busy' || status === 'waiting'
  } catch {
    return false
  }
}

function post($: EngineInterface, panel: Panel, path: string, body: object) {
  return $.http.fetch(`${panel.base}${path}`, {
    method: 'POST',
    headers: { Authorization: `Key ${panel.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: 10000,
  })
}

async function check($: EngineInterface, panel: Panel) {
  if (panel.isChecking) return
  panel.isChecking = true
  try {
    // While a request runs, while the session is busy, or without working TridaPad
    // tools, only check in, so the panel keeps showing it connected and a waiting
    // request stays for another session (or for this one once it's free).
    const busy = !panel.runId && (await isBusy($))
    const problem = panel.runId || busy ? null : await toolsProblem($, panel)
    const isTaking = !panel.runId && !busy && !problem
    const body = {
      ...(isTaking ? {} : panel.runId ? { take: false, run_id: panel.runId, lease: panel.lease } : { take: false }),
      surface: panel.surface,
    }
    const reply = await post($, panel, '/api/claude/helper/poll', body)
    // A key TridaPad doesn't know makes it treat the call as a browser's, which it
    // refuses with 400 "The CSRF token is missing".
    const isKeyRefused = reply.status === 401 || reply.status === 403 || (reply.status === 400 && reply.text.includes('CSRF'))
    if (isKeyRefused) {
      $.ui.status('TridaPad: API key not accepted (/plugin configure tridapad@tridalabs)')
      return
    }
    if (!reply.ok) {
      $.ui.status(`TridaPad: answered ${reply.status}`)
      return
    }
    if (problem) {
      $.ui.status(`TridaPad: ${problem}; panel requests go to another session`)
      return
    }
    $.ui.status(busy ? 'TridaPad: connected; panel requests wait until this session is free' : 'TridaPad: connected')
    const run = (JSON.parse(reply.text) as { run?: { id: string; prompt: string; lease?: string } | null }).run
    if (!run || !isTaking) return
    panel.runId = run.id
    panel.lease = run.lease ?? null
    panel.isEntered = false
    // Waits until the session is idle, then starts a new turn with the request. Not
    // awaited here, so the check-ins that renew the lease go on meanwhile.
    void $.prompt.submit({ text: run.prompt }).then(
      () => {
        if (panel.runId === run.id) panel.isEntered = true
      },
      () => undefined,
    )
  } catch {
    $.ui.status(`TridaPad: can't reach ${panel.base}`)
  } finally {
    panel.isChecking = false
  }
}

async function report($: EngineInterface, panel: Panel, outcome: { status: 'done'; reply: string } | { status: 'failed'; error: string }) {
  const id = panel.runId
  const lease = panel.lease
  panel.runId = null
  panel.lease = null
  panel.isEntered = false
  await post($, panel, `/api/claude/runs/${id}`, { ...outcome, lease }).catch(() => undefined)
}

export const register: Register = (on, options) => {
  const panel: Panel = {
    base: String(options.tridapad_url ?? '').trim().replace(/\/+$/, ''),
    apiKey: String(options.api_key ?? '').trim(),
    surface: null,
    runId: null,
    lease: null,
    isEntered: false,
    isChecking: false,
    toolsOkUntil: 0,
  }

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    panel.surface = e.surface
    // The panel's requests run in a terminal. A session anywhere else, such as an editor
    // like VS Code, stays out of it: no check-in, so no green dot for it.
    if (e.surface !== 'terminal') return started
    if (!panel.base || !panel.apiKey) {
      // Prototype check: whether the plugin's settings reach the mod (the key's value is never shown).
      $.ui.status(
        `TridaPad: not set up (address ${panel.base ? 'set' : 'missing'}, API key ${panel.apiKey ? 'set' : 'missing'}): /plugin configure tridapad@tridalabs`,
      )
      return started
    }
    void check($, panel)
    $.clock.every(POLL_MS, () => check($, panel))
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    if (!e.agentId && panel.runId && panel.isEntered) {
      await report(
        $,
        panel,
        e.reason === 'answer'
          ? { status: 'done', reply: e.answer }
          : { status: 'failed', error: e.isAborted ? 'Stopped in Claude Code.' : 'Claude Code could not finish.' },
      )
    }
    return ended
  })
}
