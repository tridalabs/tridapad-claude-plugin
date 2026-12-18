import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const OPTIONS = { tridapad_url: 'http://tridapad.test/', api_key: 'test-key', mcp_url: 'http://tridapad.test:8090/mcp' }

type Sent = { url: string; method?: string; auth?: string; body?: unknown; surface?: unknown }

// Stands for TridaPad: the queue hands out `runs` one at a time, each leased with
// the token `lease-<id>`, and every request the mod makes is kept in `sent` (a
// check-in's `surface` apart from the rest of its body).
function tridapad(on: On, runs: { id: string; prompt: string }[], status = 200, refusal = '') {
  const sent: Sent[] = []
  on('http.fetch', (_, e) => {
    const headers = (e.init?.headers ?? {}) as Record<string, string>
    const isPoll = e.url.endsWith('/api/claude/helper/poll')
    const { surface, ...body } = e.init?.body ? JSON.parse(String(e.init.body)) : {}
    sent.push({ url: e.url, method: e.init?.method, auth: headers.Authorization,
      body: e.init?.body ? body : undefined, ...(isPoll ? { surface } : {}) })
    const next = isPoll && (sent.at(-1)?.body as { take?: boolean })?.take !== false ? runs.shift() : undefined
    const run = next ? { ...next, lease: `lease-${next.id}` } : null
    return { value: { status, ok: status < 300, headers: {}, text: refusal || JSON.stringify(isPoll ? { run } : { ok: true }) } }
  })
  return sent
}

// Stands for the session's TridaPad MCP server: `state.ok` says whether its tools
// answer; every probe the mod makes is counted.
function mcp(on: On, state: { ok: boolean | 'unconnected' } = { ok: true }) {
  const probes: { server: string; tool: string }[] = []
  on('mcp.connect', () => ({
    value: state.ok === 'unconnected'
      ? { isConnected: false, reason: 'failed', message: 'The server failed to connect.' }
      : { isConnected: true, server: 'plugin:tridapad:tridapad' },
  }))
  on('mcp.call', (_, e) => {
    probes.push({ server: e.server, tool: e.tool })
    return { value: { content: [{ type: 'text', text: state.ok ? '[]' : 'Session not found' }], isError: !state.ok } }
  })
  return { state, probes }
}

// Stands for the person: every question the mod asks is kept in `questions`, and
// answered with `person.answer`; `null` dismisses it.
function person(on: On, state: { answer: string | null } = { answer: 'Run it' }) {
  const questions: { question: string; options: string[] }[] = []
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const q = (e as unknown as { questions: { question: string; options: { label: string }[] }[] }).questions[0]
    questions.push({ question: q.question, options: q.options.map((o) => o.label) })
    if (state.answer === null) return { deny: 'Dismissed.' }
    return { result: { questions: [q], answers: { [q.question]: state.answer } } }
  })
  return { state, questions }
}

function record(on: On) {
  const statuses: (string | undefined)[] = []
  const prompts: string[] = []
  person(on)
  on('ui.status', (_, e) => { statuses.push(e.text); return { value: undefined } })
  on('prompt.submit', (_, e) => { prompts.push(e.text); return { text: e.text } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', () => ({ text: '' }))
  return { statuses, prompts }
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const ANSWERED = { reason: 'answer', answer: 'Built it: http://tridapad.test/dashboards/7', isAborted: false, turnId: 't1', durationMs: 5 } as const

test('a request from the panel runs in this session, and its answer goes back', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [{ id: 'r1', prompt: 'Build a sales dashboard' }])
  const { statuses, prompts } = record(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)

  expect(sent[0]).toEqual({ url: 'http://tridapad.test/api/claude/helper/poll', method: 'POST', auth: 'Key test-key', body: {}, surface: 'terminal' })
  expect(prompts).toEqual(['Build a sales dashboard'])
  expect(statuses.at(-1)).toBe('TridaPad: connected')

  // While the request runs, the mod only checks in, renewing the request's lease: it
  // takes no second one.
  await clock.advance(3000)
  expect(sent.at(-1)?.body).toEqual({ take: false, run_id: 'r1', lease: 'lease-r1' })

  await $.turn.complete(ANSWERED)
  expect(sent.at(-1)).toEqual({ url: 'http://tridapad.test/api/claude/runs/r1', method: 'POST', auth: 'Key test-key',
    body: { status: 'done', reply: ANSWERED.answer, lease: 'lease-r1' } })

  // Done: the next check takes the next request again.
  await clock.advance(3000)
  expect(sent.at(-1)?.body).toEqual({})
})

test('a request runs straight away, with no question to answer', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  tridapad(on, [{ id: 'r11', prompt: 'Chart revenue' }])
  const prompts: string[] = []
  on('ui.status', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => { prompts.push(e.text); return { text: e.text } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', () => ({ text: '' }))
  const { questions } = person(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)

  expect(questions).toEqual([])
  expect(prompts).toEqual(['Chart revenue'])
})

test('a request stopped in Claude Code is reported as failed', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [{ id: 'r2', prompt: 'Chart revenue' }])
  record(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)
  await $.turn.complete({ ...ANSWERED, reason: 'aborted', answer: '', isAborted: true })

  expect(sent.at(-1)?.body).toEqual({ status: 'failed', error: 'Stopped in Claude Code.', lease: 'lease-r2' })
})

test('a subagent finishing is not the request finishing', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [{ id: 'r3', prompt: 'Chart revenue' }])
  record(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)
  await $.turn.complete({ ...ANSWERED, agentId: 'sub-1' })

  expect(sent.some((s) => s.url.endsWith('/api/claude/runs/r3'))).toBe(false)
})

test('without the address or key it says so and calls nothing', { options: { mcp_url: OPTIONS.mcp_url } }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [])
  const { statuses } = record(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(9000)

  expect(sent).toEqual([])
  expect(statuses.at(-1)).toBe('TridaPad: not set up (address missing, API key missing): /plugin configure tridapad@tridalabs')
})

test('a key TridaPad refuses is shown in the status line', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  tridapad(on, [], 401)
  const { statuses, prompts } = record(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)

  expect(prompts).toEqual([])
  expect(statuses.at(-1)).toBe('TridaPad: API key not accepted (/plugin configure tridapad@tridalabs)')
})

test('a key TridaPad does not know (its 400 CSRF answer) is shown as a refused key', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  tridapad(on, [], 400, '{"message": "The CSRF token is missing."}')
  const { statuses } = record(on)
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)

  expect(statuses.at(-1)).toBe('TridaPad: API key not accepted (/plugin configure tridapad@tridalabs)')
})

test('without working TridaPad tools it only checks in, and leaves the request for another session', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const runs = [{ id: 'r4', prompt: 'Chart revenue' }]
  const sent = tridapad(on, runs)
  const { statuses, prompts } = record(on)
  const tools = mcp(on, { ok: false })

  await $.session.start(START)
  await clock.advance(0)

  expect(tools.probes).toEqual([{ server: 'plugin:tridapad:tridapad', tool: 'list_data_sources' }])
  expect(sent.map((s) => s.body)).toEqual([{ take: false }])
  expect(prompts).toEqual([])
  expect(runs).toHaveLength(1)
  expect(statuses.at(-1)).toBe('TridaPad: tools not answering (/mcp); panel requests go to another session')

  // The tools answer again (reconnected with /mcp, or the call dialed them): the next poll takes it
  tools.state.ok = true
  await clock.advance(3000)
  expect(sent.at(-1)?.body).toEqual({})
  expect(prompts).toEqual(['Chart revenue'])
  expect(statuses.at(-1)).toBe('TridaPad: connected')
})

test('a TridaPad server that is not connected leaves the request too', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [{ id: 'r5', prompt: 'Chart revenue' }])
  const { statuses, prompts } = record(on)
  const tools = mcp(on, { ok: 'unconnected' })

  await $.session.start(START)
  await clock.advance(0)

  expect(tools.probes).toEqual([])
  expect(sent.map((s) => s.body)).toEqual([{ take: false }])
  expect(prompts).toEqual([])
  expect(statuses.at(-1)).toBe('TridaPad: tools not connected (/mcp); panel requests go to another session')
})

test('a working check of the tools stands for 15 seconds, then is made again', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  tridapad(on, [])
  record(on)
  const tools = mcp(on)

  await $.session.start(START)
  await clock.advance(0)
  await clock.advance(3000)
  await clock.advance(3000)
  expect(tools.probes).toHaveLength(1)

  await clock.advance(12000)
  expect(tools.probes).toHaveLength(2)
})

test('a busy session only checks in, and takes the request once it is free', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const runs = [{ id: 'r6', prompt: 'Chart revenue' }]
  const sent = tridapad(on, runs)
  const { statuses, prompts } = record(on)
  const tools = mcp(on)
  const session = { status: 'busy' as 'busy' | 'waiting' | 'idle' }
  on('session.info', () => ({ value: { transcriptPath: '/t.jsonl', state: { status: session.status } } }))

  await $.session.start(START)
  await clock.advance(0)

  expect(tools.probes).toEqual([])
  expect(sent.map((s) => s.body)).toEqual([{ take: false }])
  expect(prompts).toEqual([])
  expect(runs).toHaveLength(1)
  expect(statuses.at(-1)).toBe('TridaPad: connected; panel requests wait until this session is free')

  // Waiting on the person counts as busy too
  session.status = 'waiting'
  await clock.advance(3000)
  expect(sent.at(-1)?.body).toEqual({ take: false })
  expect(prompts).toEqual([])

  session.status = 'idle'
  await clock.advance(3000)
  expect(sent.at(-1)?.body).toEqual({})
  expect(prompts).toEqual(['Chart revenue'])
  expect(statuses.at(-1)).toBe('TridaPad: connected')
})

test('while the request waits to enter, the lease is still renewed', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [{ id: 'r7', prompt: 'Chart revenue' }])
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', () => ({ text: '' }))
  person(on)
  // The session never frees up: the prompt never enters
  on('prompt.submit', () => new Promise(() => undefined))
  mcp(on)

  await $.session.start(START)
  await clock.advance(0)
  await clock.advance(3000)
  await clock.advance(3000)
  expect(sent.slice(1).map((s) => s.body)).toEqual([
    { take: false, run_id: 'r7', lease: 'lease-r7' },
    { take: false, run_id: 'r7', lease: 'lease-r7' },
  ])

  // A turn that ends before the request entered isn't the request's
  await $.turn.complete(ANSWERED)
  expect(sent.some((s) => s.url.endsWith('/api/claude/runs/r7'))).toBe(false)
})

test('outside a terminal, such as in VS Code, it never checks in, so the panel takes no requests there', { options: OPTIONS }, async ($, on) => {
  const clock = mock.clock(on)
  const sent = tridapad(on, [{ id: 'r10', prompt: 'Chart revenue' }])
  const { prompts } = record(on)
  mcp(on)

  await $.session.start({ ...START, surface: 'vscode' })
  await clock.advance(0)
  await clock.advance(9000)

  expect(sent).toEqual([])
  expect(prompts).toEqual([])
})
