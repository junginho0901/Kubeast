import { afterEach, describe, expect, it, vi } from 'vitest'
import ANSWERS from './chatAnswer.cases.json'
import ACCESS_LINES from './toolAccess.cases.json'
import { appendToolBlock, ChatStreamManager, resultTarget, withToolAccess, withToolResult, type ChatStreamState } from './chatStreamManager'
import { stripToolDetails } from './chatTextUtils'
import { accessLine, accessSection, requestsBlock, type ToolAccess } from './toolAccess'

describe('pairing a tool result with its call', () => {
  const calls = [
    { function: 'prometheus_query', call_id: 0, result: '' },
    { function: 'issues', call_id: 1, result: '' },
    { function: 'prometheus_query', call_id: 2, result: '' },
  ]

  it('uses the call number when the server sends one', () => {
    expect(resultTarget(calls, 'prometheus_query', 2)).toBe(2)
    expect(resultTarget(calls, 'prometheus_query', 0)).toBe(0)
  })

  it('falls back to the oldest call of that tool still waiting', () => {
    const old = calls.map(({ call_id: _id, ...rest }) => rest)
    expect(resultTarget(old, 'prometheus_query', undefined)).toBe(0)
    old[0].result = 'done'
    expect(resultTarget(old, 'prometheus_query', undefined)).toBe(2)
    expect(resultTarget(old, 'logsearch', undefined)).toBe(-1)
  })

})

describe('one answer in the order it came', () => {
  const block = (n: string) => `<details>\n<summary>🔧 <strong>${n}</strong></summary>\n\nExecuting...\n\n</details>\n\n`

  it('puts a tool block on its own line below the text so far', () => {
    expect(appendToolBlock('', block('a'))).toBe(block('a'))
    expect(appendToolBlock('Checking.', block('a'))).toBe('Checking.\n\n' + block('a'))
    expect(appendToolBlock('Checking. \n', block('a'))).toBe('Checking.\n\n' + block('a'))
    expect(appendToolBlock(block('a'), block('b'))).toBe(block('a').trimEnd() + '\n\n' + block('b'))
  })

  it('fills the block at a position with its result and leaves the text around it', () => {
    const content = 'First.\n\n' + block('a') + 'Then.\n\n' + block('a') + 'Executing... is a word here.'
    const second = ('First.\n\n' + block('a') + 'Then.\n\n').length + block('a').indexOf('Executing...')
    const filled = withToolResult(content, second, '```\nsecond\n```')
    expect(filled).toBe('First.\n\n' + block('a') + 'Then.\n\n' + block('a').replace('Executing...', '```\nsecond\n```')
      + 'Executing... is a word here.')
  })

  it('leaves the text alone when nothing waits at the position', () => {
    const content = `Executing... ${block('a')}`
    expect(withToolResult(content, 1, 'x')).toBe(content)
  })
})

describe('an answer on screen is the answer saved', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function live(parts: (string | number)[][]) {
    const events = parts.flatMap(([kind, value]): unknown[] => (kind === 'text'
      ? [{ content: value }]
      : [{ function: 't', args: {}, call_id: value }, { function_result: 't', result: 'r', call_id: value }]))
    const body = [...events, '[DONE]'].map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'q')
    await vi.runAllTimersAsync()
    return manager.getState().content
  }

  // ai-service tests/test_answer_cases.py runs answer_markdown and strip_tool_blocks over the same cases.
  it.each(ANSWERS.cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const content = await live(c.parts)
    expect(content).toBe(c.answer.replaceAll('{block}', ANSWERS.block))
    if (c.stripped !== undefined) expect(stripToolDetails(content)).toBe(c.stripped)
  })

  it('has cases where a code block needs closing and where it does not', () => {
    const closes = ANSWERS.cases.filter((c) => c.answer.split('{block}')[0].length > String(c.parts[0][1]).trimEnd().length + 2)
    expect(closes.length).toBeGreaterThan(8)
    expect(ANSWERS.cases.length - closes.length).toBeGreaterThan(8)
  })
})

describe('a result goes to its own place in the tool block', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const RESULTS = '<summary><strong>📊 Results</strong></summary>\n\n'
  const inResults = (result: string) => `${RESULTS}\`\`\`\n${result}\n\`\`\`\n\n</details>`

  async function run(events: unknown[]) {
    const body = [...events, '[DONE]'].map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'q')
    await vi.runAllTimersAsync()
    return manager.getState().content
  }

  it('arguments holding the waiting word keep it', async () => {
    const c = await run([{ function: 't', args: { q: 'Executing...' }, call_id: 0 }, { function_result: 't', result: 'RESULT', call_id: 0 }])
    expect(c).toContain('"q": "Executing..."')
    expect(c).toContain(inResults('RESULT'))
    expect(c.split('RESULT').length - 1).toBe(1)
  })

  it('arguments holding the title of the results keep it too', async () => {
    const words = '<summary><strong>📊 Results</strong></summary> Executing...'
    const c = await run([{ function: 't', args: { q: words }, call_id: 0 }, { function_result: 't', result: 'RESULT', call_id: 0 }])
    expect(c).toContain(`"q": "${words}"`)
    expect(c).toContain(inResults('RESULT'))
    expect(c.split('RESULT').length - 1).toBe(1)
  })

  it('results that come in another order each find their block, whatever the arguments hold', async () => {
    const c = await run([
      { function: 'first', args: { q: 'Executing...' }, call_id: 0 },
      { function: 'second', args: { q: 'Executing...' }, call_id: 1 },
      { function_result: 'second', result: 'SECOND', call_id: 1 },
      { function_result: 'first', result: 'FIRST', call_id: 0 },
    ])
    expect(c.split('"q": "Executing..."').length - 1).toBe(2)
    expect(c.indexOf(inResults('FIRST'))).toBeGreaterThan(c.indexOf('<strong>first</strong>'))
    expect(c.indexOf(inResults('FIRST'))).toBeLessThan(c.indexOf('<strong>second</strong>'))
    expect(c.indexOf(inResults('SECOND'))).toBeGreaterThan(c.indexOf('<strong>second</strong>'))
  })

  it('a result holding the waiting word leaves the next call its own place', async () => {
    const c = await run([
      { function: 'first', args: {}, call_id: 0 },
      { function: 'second', args: {}, call_id: 1 },
      { function_result: 'first', result: 'Executing...', call_id: 0 },
      { function_result: 'second', result: 'SECOND', call_id: 1 },
    ])
    expect(c.indexOf(inResults('Executing...'))).toBeLessThan(c.indexOf('<strong>second</strong>'))
    expect(c.indexOf(inResults('SECOND'))).toBeGreaterThan(c.indexOf('<strong>second</strong>'))
  })

  it("a second result for a call does not take the next call's place", async () => {
    const c = await run([
      { function: 'first', args: {}, call_id: 0 },
      { function: 'second', args: {}, call_id: 1 },
      { function_result: 'first', result: 'FIRST', call_id: 0 },
      { function_result: 'first', result: 'AGAIN', call_id: 0 },
      { function_result: 'second', result: 'SECOND', call_id: 1 },
    ])
    expect(c.indexOf(inResults('FIRST'))).toBeLessThan(c.indexOf('<strong>second</strong>'))
    expect(c.indexOf(inResults('SECOND'))).toBeGreaterThan(c.indexOf('<strong>second</strong>'))
    expect(c).not.toContain('AGAIN')
    expect(c).not.toContain('Executing...')
  })

  it('a result whose call waits below an open code block goes to that call', async () => {
    const c = await run([
      { content: '```\nExecuting...' },
      { function: 't', args: {}, call_id: 0 },
      { function_result: 't', result: 'RESULT', call_id: 0 },
    ])
    expect(c.startsWith('```\nExecuting...\n```\n\n<details>')).toBe(true)
    expect(c).toContain(inResults('RESULT'))
  })
})

describe('the stream manager keeps text and tool blocks in arrival order', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function sseResponse(events: unknown[]) {
    const body = events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body))
        controller.close()
      },
    }))
  }

  async function run(events: unknown[]) {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(events)))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    return manager.getState()
  }

  it('text, a call, more text, a call whose result comes late, and the last text', async () => {
    const state = await run([
      { content: 'Checking ' }, { content: 'the clusters.' },
      { function: 'list_clusters', args: {}, call_id: 0 },
      { function_result: 'list_clusters', result: '["self"]', is_json: true, call_id: 0 },
      { content: 'Now the pods.' },
      { function: 'k8s_get_resources', args: { kind: 'pods' }, call_id: 1 },
      { content: '\n\nAll running.' },
      { function_result: 'k8s_get_resources', result: 'pod-a Running', call_id: 1 },
      '[DONE]',
    ])
    expect(state.status).toBe('completed')
    const c = state.content
    const order = ['Checking the clusters.', '<strong>list_clusters</strong>', '["self"]', 'Now the pods.',
      '<strong>k8s_get_resources</strong>', 'pod-a Running', 'All running.'].map((s) => c.indexOf(s))
    expect(order.every((at) => at !== -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(c.startsWith('Checking the clusters.\n\n<details>')).toBe(true)
    expect(c).toContain('Now the pods.\n\n<details>')
    expect(c).not.toContain('Executing...')
    expect(state.toolCalls.map((tc) => tc.result)).toEqual(['["self"]', 'pod-a Running'])
  })

  // The same text as ai-service tests/test_tool_result_fence.py: the saved answer and the live one must match.
  it.each([
    ['no backticks', 'pod-a Running', '```\npod-a Running\n```'],
    ['one or two backticks', 'a `b` ``c``', '```\na `b` ``c``\n```'],
    ['a line of three', 'a\n```\nb', '````\na\n```\nb\n````'],
    ['a line of five, and three', 'a\n`````\nb\n```\nc', '``````\na\n`````\nb\n```\nc\n``````'],
    ['a line of three, indented', 'a\n   ```\nb', '````\na\n   ```\nb\n````'],
    ['three in the middle of a line', 'a ``` b', '````\na ``` b\n````'],
  ])('a code block outlasts the backticks in its result: %s', async (_name, result, block) => {
    const state = await run([{ function: 'k8s_pod_logs', args: {}, call_id: 0 }, { function_result: 'k8s_pod_logs', result, call_id: 0 }, '[DONE]'])
    expect(state.content).toContain(`<summary><strong>📊 Results</strong></summary>\n\n${block}\n\n</details>`)
  })

  it('a longer code block keeps its language', async () => {
    const json = await run([{ function: 't', args: {}, call_id: 0 }, { function_result: 't', result: '```', is_json: true, call_id: 0 }, '[DONE]'])
    expect(json.content).toContain('````json\n```\n````')
    const yaml = await run([{ function: 't', args: {}, call_id: 0 }, { function_result: 't', result: '```', is_yaml: true, call_id: 0 }, '[DONE]'])
    expect(yaml.content).toContain('````yaml\n```\n````')
    const display = await run([{ function: 't', args: {}, call_id: 0 }, { function_result: 't', result: '{}', is_json: true, display: 'a\n```\nb', call_id: 0 }, '[DONE]'])
    expect(display.content).toContain('````\na\n```\nb\n````')
  })

  it('a result is put in word for word, whatever dollar signs it holds', async () => {
    const result = "cost $' and $` and $& and $$ and $1"
    const state = await run([{ function: 't', args: { a: 1 }, call_id: 0 }, { function_result: 't', result, call_id: 0 }, { content: 'After.' }, '[DONE]'])
    expect(state.content).toContain(`\`\`\`\n${result}\n\`\`\`\n\n</details>`)
    expect(state.content.split('📋 Arguments').length - 1).toBe(1)
  })

  it('an answer without tools is its text', async () => {
    const state = await run([{ content: 'Two clusters.' }, '[DONE]'])
    expect(state.content).toBe('Two clusters.')
  })

  it('puts the identity a call reached the cluster as under its name, and none on a call that reached no cluster', async () => {
    const access = { cluster: 'self', kind: 'person', user: 'a@example.com', groups: ['kubeast:authenticated', 'kubeast:viewer'], role: 'Read', impersonation: true, mode: 'read' }
    const requests = { requests: [{ source: 'api', verb: 'list', resource: 'pods', namespace: 'kube-system', status: 200, audit_id: 'kubeast-1', echoed: true }], total: 1 }
    const state = await run([
      { function: 'k8s_get_resources', args: { kind: 'pods' }, call_id: 0 },
      { function: 'list_clusters', args: {}, call_id: 1 },
      { function_result: 'list_clusters', result: '["self"]', call_id: 1 },
      { function_result: 'k8s_get_resources', result: 'pod-a Running', call_id: 0, access, requests },
      '[DONE]',
    ])
    const c = state.content
    expect(c.split('🔐 Ran as:').length - 1).toBe(1)
    expect(c).toContain(`<summary>🔧 <strong>k8s_get_resources</strong></summary>\n\n${accessLine(access)}\n\n${requestsBlock(requests)}\n\n<details>`)
    expect(c.indexOf('🔐')).toBeLessThan(c.indexOf('<strong>list_clusters</strong>'))
    expect(state.toolCalls.map((tc) => tc.access ?? null)).toEqual([access, null])
    expect(state.toolCalls.map((tc) => tc.requests ?? null)).toEqual([requests, null])
  })
})

describe('how an answer ends', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')

  async function ended(response: Response | (() => Response)) {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => (typeof response === 'function' ? response() : response)))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    return manager.getState()
  }

  it('an answer that ends with [DONE] is complete, with no error', async () => {
    const state = await ended(new Response(sse({ content: 'Two clusters.' }, '[DONE]')))
    expect(state).toMatchObject({ status: 'completed', isStreaming: false, content: 'Two clusters.', error: null, errorKey: null, streamingPhase: null })
  })

  it('a keepalive comment the server sends while the model is quiet adds no letter and ends nothing', async () => {
    const body = `: keepalive\n\n${sse({ content: 'Two ' })}: keepalive\n\n: keepalive\n\n${sse({ content: 'clusters.' })}: keepalive\n\n${sse('[DONE]')}`
    const state = await ended(new Response(body))
    expect(state).toMatchObject({ status: 'completed', isStreaming: false, content: 'Two clusters.', error: null, errorKey: null })
  })

  it('a [DONE] on the last line without its line end is still the end', async () => {
    const state = await ended(new Response(`${sse({ content: 'Two clusters.' })}data: [DONE]`))
    expect(state).toMatchObject({ status: 'completed', content: 'Two clusters.', error: null })
  })

  it('a refused request is an error that says the status and the reason', async () => {
    const state = await ended(new Response('{"detail":"audit unavailable"}', { status: 503 }))
    expect(state).toMatchObject({
      status: 'error',
      isStreaming: false,
      streamingPhase: null,
      content: '',
      userMessage: 'how many?',
      error: 'HTTP 503: audit unavailable',
      errorKey: 'streamHttp',
      errorArgs: { status: 503, detail: 'audit unavailable' },
    })
  })

  it('a refused request whose server names the words for it keeps that key', async () => {
    const state = await ended(new Response('{"detail":"the answer stream could not start","error_key":"streamStartFailed"}', { status: 500 }))
    expect(state).toMatchObject({
      status: 'error',
      error: 'HTTP 500: the answer stream could not start',
      errorKey: 'streamStartFailed',
      errorArgs: { status: 500, detail: 'the answer stream could not start' },
    })
  })

  it.each([
    ['a page from a proxy', '<html><body>Bad Gateway</body></html>', 502],
    ['no body', '', 500],
    ['a detail that is no sentence', '{"detail":[{"loc":["body"],"msg":"x"}]}', 422],
  ])('a refused request with %s says the status alone', async (_name, body, status) => {
    const state = await ended(new Response(body, { status }))
    expect(state).toMatchObject({ status: 'error', error: `HTTP ${status}`, errorKey: 'streamHttpStatus', errorArgs: { status } })
  })

  it('a long reason is cut', async () => {
    const state = await ended(new Response(JSON.stringify({ detail: 'x'.repeat(5000) }), { status: 500 }))
    expect(state.errorArgs).toEqual({ status: 500, detail: 'x'.repeat(300) })
  })

  it('a stream that closes without [DONE] is an error and keeps every letter it brought', async () => {
    const state = await ended(new Response(sse({ content: 'partial ' }, { content: 'answer' })))
    expect(state).toMatchObject({ status: 'error', isStreaming: false, streamingPhase: null, content: 'partial answer', userMessage: 'how many?', errorKey: 'streamCut' })
    expect(state.error).toContain('before the answer finished')
  })

  it('a stream that closes while a tool runs keeps the block', async () => {
    const state = await ended(new Response(sse({ content: 'Checking.' }, { function: 'list_clusters', args: {}, call_id: 0 })))
    expect(state).toMatchObject({ status: 'error', errorKey: 'streamCut' })
    expect(state.content.startsWith('Checking.\n\n<details>')).toBe(true)
    expect(state.content).toContain('<strong>list_clusters</strong>')
    expect(state.toolCalls.map((tc) => tc.function)).toEqual(['list_clusters'])
  })

  it.each([
    ['an empty body', ''],
    ['only the model and usage lines', sse({ model_info: { provider: 'p', model: 'm' } }, { usage: { total_tokens: 1 } })],
    ['a line that is no event', 'hello\n\n'],
    ['half an event', 'data: {"content":"par'],
    ['a sign-in page answered with 200', '<!doctype html><html></html>'],
  ])('a 200 with %s is an error, not an empty answer', async (_name, body) => {
    const state = await ended(new Response(body))
    expect(state).toMatchObject({ status: 'error', isStreaming: false, content: '', errorKey: 'streamEmpty' })
    expect(state.error).toContain('without an answer')
  })

  it("a server's refusal keeps its own text and the letters before it", async () => {
    const state = await ended(new Response(sse({ content: 'Checking.' }, { error: 'AI model call failed', error_key: 'modelCall', error_args: { provider: 'p', detail: 'd' } }, '[DONE]')))
    expect(state).toMatchObject({ status: 'error', content: 'Checking.', error: 'AI model call failed', errorKey: 'modelCall', errorArgs: { provider: 'p', detail: 'd' } })
  })

  // A read that broke (the browser's TypeError) said the browser's words in red, "TypeError: network error": it says
  // what a stream that closed early says.
  it('a connection that breaks part way keeps the letters and says the answer was cut', async () => {
    let reads = 0
    const state = await ended(new Response(new ReadableStream({
      pull(controller) {
        if (reads++ < 2) controller.enqueue(new TextEncoder().encode(sse({ content: reads === 1 ? 'partial ' : 'answer' })))
        else controller.error(new TypeError('network error'))
      },
    })))
    expect(state).toMatchObject({ status: 'error', isStreaming: false, streamingPhase: null, content: 'partial answer', userMessage: 'how many?', errorKey: 'streamCut' })
    expect(state.error).toContain('before the answer finished')
    expect(state.error).not.toContain('TypeError')
  })

  it('a connection that breaks before any letter says no answer came', async () => {
    const state = await ended(new Response(new ReadableStream({
      pull(controller) {
        controller.error(new TypeError('network error'))
      },
    })))
    expect(state).toMatchObject({ status: 'error', isStreaming: false, streamingPhase: null, content: '', userMessage: 'how many?', errorKey: 'streamEmpty' })
    expect(state.error).toContain('without an answer')
  })

  it('a connection that breaks after the model line and a tool call keeps the block and says the answer was cut', async () => {
    let reads = 0
    const state = await ended(new Response(new ReadableStream({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(new TextEncoder().encode(sse({ model_info: { provider: 'p', model: 'm' } }, { function: 'list_clusters', args: {}, call_id: 0 })))
        else controller.error(new TypeError('network error'))
      },
    })))
    expect(state).toMatchObject({ status: 'error', errorKey: 'streamCut' })
    expect(state.content).toContain('<strong>list_clusters</strong>')
  })

  it('a request that reaches no server says no answer came, not the browser\'s words', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject({ status: 'error', isStreaming: false, content: '', userMessage: 'how many?', errorKey: 'streamEmpty' })
    expect(manager.getState().error).not.toContain('Failed to fetch')
  })

  it('a stopped answer stays stopped, with no error, also when the stream ends right after', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse({ content: 'part of it' })))
        init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
      },
    }))))
    const manager = new ChatStreamManager({ bodyJson: true })
    const running = manager.startSessionChat('s1', 'how many?')
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.getState().status).toBe('streaming')
    await manager.stop()
    await running
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject({ status: 'aborted', isStreaming: false, content: 'part of it', error: null, errorKey: null })
  })

  it('a refusal whose body is still coming when the answer is stopped stays stopped', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
      },
    }), { status: 503 })))
    const manager = new ChatStreamManager({ bodyJson: true })
    const running = manager.startSessionChat('s1', 'how many?')
    await vi.advanceTimersByTimeAsync(0)
    await manager.stop()
    expect(await running, 'a stopped question does not go back in the input').toBeUndefined()
    expect(manager.getState()).toMatchObject({ status: 'aborted', isStreaming: false, error: null })
  })

  it.each([['a Stop', 'stopped'], ['another sign-in', 'reset']])('a refusal whose reason comes after %s puts nothing back', async (_name, how) => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    let reason!: (body: string) => void
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 413, text: () => new Promise<string>((resolve) => (reason = resolve)) })))
    const manager = new ChatStreamManager({ bodyJson: true })
    const running = manager.startSessionChat('s1', 'how many?')
    await vi.advanceTimersByTimeAsync(0)
    if (how === 'stopped') await manager.stop()
    else manager.reset()
    reason('{"detail":"a question may carry 8 images at most","error_key":"attachmentTooManyImages"}')
    expect(await running).toBeUndefined()
    expect(manager.getState()).toMatchObject({ status: how === 'stopped' ? 'aborted' : 'idle', error: null })
  })

  it('a request the server refuses resolves refused, so the chats put the question back in their input', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const outcome = async (response: Response) => {
      vi.stubGlobal('fetch', vi.fn(async () => response))
      const manager = new ChatStreamManager({ bodyJson: true })
      const result = await manager.startSessionChat('s1', 'how many?')
      await vi.runAllTimersAsync()
      return { result, state: manager.getState() }
    }
    const refused = (status: number, key: string) =>
      new Response(JSON.stringify({ detail: 'refused', error_key: key, error_args: { name: 'shot.png' } }), { status })
    for (const response of [refused(400, 'attachmentsOff'), refused(413, 'attachmentTooManyImages'),
      new Response('{"detail":"audit unavailable"}', { status: 503 }), new Response('<html>Bad Gateway</html>', { status: 502 })]) {
      const { result, state } = await outcome(response)
      expect(result, `HTTP ${response.status}`).toBe('refused')
      expect(state).toMatchObject({ status: 'error', userMessage: 'how many?', content: '' })
    }
    // a question the server took: an answer, one cut on the way, one an error event ended
    for (const response of [new Response(sse({ content: 'Two clusters.' }, '[DONE]')), new Response(sse({ content: 'Two' })),
      new Response(sse({ error: 'the model failed', error_key: 'modelCall' }, '[DONE]'))]) {
      expect((await outcome(response)).result).toBeUndefined()
    }
  })

  it('the next question starts clean after a failed one', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const answers = [new Response('{"detail":"audit unavailable"}', { status: 503 }), new Response(sse({ content: 'Two clusters.' }, '[DONE]'))]
    vi.stubGlobal('fetch', vi.fn(async () => answers.shift()))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    expect(manager.getState().status).toBe('error')
    await manager.startSessionChat('s1', 'and now?')
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject({ status: 'completed', content: 'Two clusters.', userMessage: 'and now?', error: null, errorKey: null, errorArgs: null })
  })
})

// ai-service saves an answer only when it sees the turn end; a stream cut on the way (its pod gone, a proxy's cut) it does
// not see, so the page saves what it shows. session-service adds that copy only while its question is the newest message.
describe('an answer whose stream was cut is saved as it shows', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')

  // The chat request answered with `answer`; every other request recorded, answered by `saved`.
  function requests(answer: (init: RequestInit) => Response, saved: () => Promise<Response> = async () => new Response('{"saved":1}')) {
    const sent: { url: string; method?: string; body: any }[] = []
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, method: init.method, body: JSON.parse(String(init.body)) })
      return url.includes('/ai/sessions/') ? answer(init) : saved()
    }))
    return { sent, saves: () => sent.filter((r) => !r.url.includes('/ai/sessions/')) }
  }

  async function asked(answer: () => Response) {
    const { saves } = requests(answer)
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    return { state: manager.getState(), saves: saves() }
  }

  it('a stream that closes without [DONE] saves the letters it brought, marked failed, as the answer to its question', async () => {
    const { state, saves } = await asked(() => new Response(sse({ content: 'partial ' }, { content: 'answer' })))
    expect(state).toMatchObject({ status: 'error', errorKey: 'streamCut', content: 'partial answer' })
    expect(saves).toEqual([{
      url: '/api/v1/sessions/s1/messages',
      method: 'POST',
      body: { messages: [{ role: 'assistant', content: 'partial answer', failed: true, answers: 'how many?' }] },
    }])
  })

  it('with the tool blocks and calls that came', async () => {
    const { state, saves } = await asked(() => new Response(sse({ content: 'Checking.' }, { function: 'list_clusters', args: {}, call_id: 0 })))
    expect(saves).toHaveLength(1)
    const [answer] = saves[0].body.messages
    expect(answer.content).toBe(state.content)
    expect(answer.content).toContain('<strong>list_clusters</strong>')
    expect(answer.tool_calls.map((tc: { function: string }) => tc.function)).toEqual(['list_clusters'])
  })

  it('a connection that breaks part way saves the letters that came', async () => {
    let reads = 0
    const { state, saves } = await asked(() => new Response(new ReadableStream({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(new TextEncoder().encode(sse({ content: 'partial' })))
        else controller.error(new TypeError('network error'))
      },
    })))
    expect(state).toMatchObject({ status: 'error', content: 'partial', errorKey: 'streamCut' })
    expect(saves.map((s) => s.body.messages[0])).toEqual([{ role: 'assistant', content: 'partial', failed: true, answers: 'how many?' }])
  })

  it('a connection that breaks before any letter saves nothing', async () => {
    const { state, saves } = await asked(() => new Response(new ReadableStream({
      pull(controller) {
        controller.error(new TypeError('network error'))
      },
    })))
    expect(state).toMatchObject({ status: 'error', content: '', errorKey: 'streamEmpty' })
    expect(saves).toEqual([])
  })

  it.each([
    ['an answer that ended', () => new Response(sse({ content: 'Two clusters.' }, '[DONE]'))],
    ["the server's error, which it saved with the answer", () => new Response(sse({ content: 'Checking.' }, { error: 'AI model call failed', error_key: 'modelCall' }))],
    ['a refused request', () => new Response('{"detail":"audit unavailable"}', { status: 503 })],
    ['a stream that brought nothing', () => new Response('')],
  ])('%s is not saved by the page', async (_name, answer) => {
    const { saves } = await asked(answer)
    expect(saves).toEqual([])
  })

  it('a stopped answer is left to the stop, which saves it', async () => {
    const { saves } = requests((init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse({ content: 'part of it' })))
        init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
      },
    })))
    const manager = new ChatStreamManager({ bodyJson: true })
    const running = manager.startSessionChat('s1', 'how many?')
    await vi.advanceTimersByTimeAsync(0)
    await manager.stop()
    await running
    await vi.runAllTimersAsync()
    expect(manager.getState().status).toBe('aborted')
    expect(saves()).toEqual([])
  })

  it('the next question is sent once that save has answered, so the answer is saved under its own question', async () => {
    let answerSave!: (response: Response) => void
    const answers = [new Response(sse({ content: 'partial' })), new Response(sse({ content: 'Two clusters.' }, '[DONE]'))]
    const { sent } = requests(() => answers.shift()!, () => new Promise((resolve) => (answerSave = resolve)))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    const next = manager.startSessionChat('s1', 'and now?')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.map((r) => r.body.message ?? 'save')).toEqual(['how many?', 'save'])
    answerSave(new Response('{"saved":1}'))
    await next
    await vi.runAllTimersAsync()
    expect(sent.map((r) => r.body.message ?? 'save')).toEqual(['how many?', 'save', 'and now?'])
    expect(manager.getState()).toMatchObject({ status: 'completed', content: 'Two clusters.', userMessage: 'and now?' })
  })

  it('a save that fails leaves the next question to go as usual', async () => {
    const answers = [new Response(sse({ content: 'partial' })), new Response(sse({ content: 'Two clusters.' }, '[DONE]'))]
    requests(() => answers.shift()!, async () => { throw new TypeError('network error') })
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    await manager.startSessionChat('s1', 'and now?')
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject({ status: 'completed', content: 'Two clusters.', error: null })
  })
})

// Signing out and signing in reset both chats (services/auth onSessionChange): the answer on its way is cancelled, and
// what its request still brings writes nothing, so the next person's chat starts as a new tab's.
describe('a reset when the person signed in changes', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
  const encode = (text: string) => new TextEncoder().encode(text)
  const NEW_TAB = { status: 'idle', isStreaming: false, sessionId: null, userMessage: null, content: '', toolCalls: [], streamingPhase: null, error: null, errorKey: null, failedTurns: [] }

  // Each chat request answered by `answer` with its signal; every request recorded.
  function server(answer: (signal: AbortSignal) => Response | Promise<Response>) {
    const sent: { url: string; signal: AbortSignal; message?: string }[] = []
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, signal: init.signal!, message: JSON.parse(String(init.body)).message })
      return answer(init.signal!)
    }))
    return sent
  }
  // A stream that stays open until its request is cancelled, as a browser's does.
  const openStream = (signal: AbortSignal, first = '') => new Response(new ReadableStream({
    start(controller) {
      if (first) controller.enqueue(encode(first))
      signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
    },
  }))

  it('cancels the answer on its way and leaves what a new tab has: no Stop, no letters, no earlier turns', async () => {
    const answers = [
      () => new Response('{"detail":"audit unavailable"}', { status: 503 }),
      (signal: AbortSignal) => openStream(signal, sse({ content: 'Checking team-a. ' }, { function: 'k8s_get_resources', args: { namespace: 'team-a' }, call_id: 0 })),
    ]
    const sent = server((signal) => answers.shift()!(signal))
    const manager = new ChatStreamManager({ bodyJson: true })
    const seen: ChatStreamState[] = []
    manager.subscribe((s) => seen.push(s))
    await manager.startSessionChat('s1', 'how many?')
    const running = manager.startSessionChat('s1', 'which pods restarted?', undefined, 2)
    await vi.advanceTimersByTimeAsync(50)
    expect(manager.getState()).toMatchObject({ status: 'streaming', isStreaming: true })
    expect(manager.getState().content).toContain('k8s_get_resources')
    expect(manager.getState().failedTurns).toHaveLength(1)

    manager.reset()
    expect(sent[1].signal.aborted).toBe(true)
    await running
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject(NEW_TAB)
    expect(seen.at(-1)).toBe(manager.getState())
  })

  it('what the cancelled request still brings is not written: no letters, no end', async () => {
    let push!: (text: string) => void
    let end!: () => void
    server(() => new Response(new ReadableStream({
      start(controller) {
        push = (text) => controller.enqueue(encode(text))
        end = () => controller.close()
        push(sse({ content: 'first ' }))
      },
    })))
    const manager = new ChatStreamManager({ bodyJson: true })
    const running = manager.startSessionChat('s1', 'q')
    await vi.advanceTimersByTimeAsync(200)
    expect(manager.getState().content).toBe('first ')

    manager.reset()
    push(sse({ content: 'second' }, '[DONE]'))
    end()
    await running
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject(NEW_TAB)
  })

  it('a refusal answering the cancelled request does not send the next person to the sign-in page', async () => {
    let answer!: (response: Response) => void
    server(() => new Promise<Response>((resolve) => (answer = resolve)))
    const assign = vi.fn()
    vi.stubGlobal('window', { location: { pathname: '/ai-chat', search: '', assign } })
    const manager = new ChatStreamManager({ bodyJson: true })
    const running = manager.startSessionChat('s1', 'q')
    await vi.advanceTimersByTimeAsync(0)

    manager.reset()
    answer(new Response('{"detail":"Unauthorized"}', { status: 401 }))
    await running
    expect(assign).not.toHaveBeenCalled()
    expect(manager.getState()).toMatchObject(NEW_TAB)
  })

  it('a question waiting for the save of a cut answer is not sent once the person changed', async () => {
    let answerSave!: (response: Response) => void
    const sent: string[] = []
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).message ?? 'save')
      if (url.includes('/ai/sessions/')) return new Response(sse({ content: 'partial' }))
      return new Promise<Response>((resolve) => (answerSave = resolve))
    }))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    expect(manager.getState().errorKey).toBe('streamCut')
    const next = manager.startSessionChat('s1', 'and now?')
    await vi.advanceTimersByTimeAsync(0)

    manager.reset()
    answerSave(new Response('{"saved":1}'))
    await next
    await vi.runAllTimersAsync()
    expect(sent).toEqual(['how many?', 'save'])
    expect(manager.getState()).toMatchObject(NEW_TAB)
  })

  it('the cancelled run ending after the next question started leaves that question its Stop', async () => {
    const sent = server((signal) => openStream(signal))
    const manager = new ChatStreamManager({ bodyJson: true })
    const first = manager.startSessionChat('s1', 'q1')
    await vi.advanceTimersByTimeAsync(0)

    manager.reset()
    const second = manager.startSessionChat('s2', 'q2')
    await first
    expect(manager.getState()).toMatchObject({ status: 'streaming', sessionId: 's2', userMessage: 'q2' })
    await manager.stop()
    expect(sent.map((r) => [r.message, r.signal.aborted])).toEqual([['q1', true], ['q2', true]])
    await second
    expect(manager.getState()).toMatchObject({ status: 'aborted', sessionId: 's2', isStreaming: false })
  })
})

describe('each tool result and 🔐 line goes to its own block', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const access = { cluster: 'self', kind: 'person', user: 'a@example.test', groups: [], role: 'Read', impersonation: true, mode: 'read' }
  const line = accessLine(access)
  const HEAD = '<summary>🔧 <strong>written</strong></summary>\n'

  async function run(events: unknown[]) {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const body = [...events, '[DONE]'].map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
    const manager = new ChatStreamManager({ bodyJson: true })
    await manager.startSessionChat('s1', 'q')
    await vi.runAllTimersAsync()
    return manager.getState().content
  }

  // the block of a tool as the stream fills it, from its name to its closing tag
  const blockOf = (content: string, name: string) => {
    const start = content.indexOf(`<details>\n<summary>🔧 <strong>${name}</strong>`)
    expect(start).not.toBe(-1)
    return content.slice(start, content.indexOf('</details>\n\n</details>', start))
  }

  it("a tool's name in an earlier result does not take the next call's 🔐 line", async () => {
    const earlier = `a log line\n${HEAD}another line`
    const c = await run([
      { function: 'first', args: {}, call_id: 0 },
      { function_result: 'first', result: earlier, call_id: 0 },
      { function: 'second', args: {}, call_id: 1 },
      { function_result: 'second', result: 'its result', call_id: 1, access },
    ])
    expect(blockOf(c, 'first')).toContain(`\`\`\`\n${earlier}\n\`\`\``)
    expect(blockOf(c, 'first')).not.toContain('🔐')
    expect(blockOf(c, 'second')).toContain(`<summary>🔧 <strong>second</strong></summary>\n\n${line}\n`)
    expect(blockOf(c, 'second')).toContain('```\nits result\n```')
    expect(c).not.toContain('Executing...')
  })

  it("a tool's name in the answer's own text does not take the first call's 🔐 line", async () => {
    const text = `Looking for ${HEAD}in the logs.`
    const c = await run([
      { content: text },
      { function: 'first', args: {}, call_id: 0 },
      { function_result: 'first', result: 'its result', call_id: 0, access },
    ])
    expect(c.startsWith(`${text}\n\n<details>`)).toBe(true)
    expect(blockOf(c, 'first')).toContain(`<summary>🔧 <strong>first</strong></summary>\n\n${line}\n`)
    expect(c.split('🔐').length - 1).toBe(1)
  })

  it("the answer's text after a call does not move the later blocks", async () => {
    const c = await run([
      { function: 'first', args: {}, call_id: 0 },
      { content: `Then ${HEAD}more.` },
      { function: 'second', args: {}, call_id: 1 },
      { function_result: 'second', result: `second result ${HEAD}`, call_id: 1, access },
      { function_result: 'first', result: `first result ${HEAD}`, call_id: 0, access: { ...access, user: 'b@example.test' } },
    ])
    expect(blockOf(c, 'first')).toContain('<code>b@example.test</code>')
    expect(blockOf(c, 'first')).toContain(`first result ${HEAD}`)
    expect(blockOf(c, 'second')).toContain('<code>a@example.test</code>')
    expect(blockOf(c, 'second')).toContain(`second result ${HEAD}`)
    expect(c.split('🔐').length - 1).toBe(2)
    expect(c).not.toContain('Executing...')
  })

  it('a result for no call leaves the answer alone', async () => {
    const c = await run([{ content: 'Text.' }, { function_result: 'nothing', result: 'x', access }])
    expect(c).toBe('Text.')
  })
})

describe('the 🔐 line', () => {
  const read = { cluster: 'prod', kind: 'person', user: 'a@example.com', groups: ['kubeast:authenticated', 'kubeast:viewer'], role: 'Read', impersonation: true }

  // The cases ai-service tests/test_tool_access.py runs too (toolAccess.cases.json): the saved answer and the live one
  // must match, a role of a built-in's name in other forms shown as stored and as giving no role group among them.
  it.each(ACCESS_LINES.cases.map((c): [string, ToolAccess, string] => [c.name, c.access as ToolAccess, c.line]))('%s', (_name, access, want) => {
    expect(accessLine(access)).toBe(want)
  })

  it('escapes what the token carries and is empty without an identity', () => {
    const out = accessLine({ ...read, user: '<b>x</b>', role: '<img src=x>', namespaces: ['<s>'] })
    expect(out).not.toMatch(/<b>|<img|<s>/)
    expect(out).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(accessLine(null)).toBe('')
  })

  it('goes under the name of the block at a position only', () => {
    const block = (n: string) => `<details>\n<summary>🔧 <strong>${n}</strong></summary>\n\n<p>args</p>\n\n</details>\n\n`
    const content = block('a') + block('b')
    expect(withToolAccess(content, block('a').length, '<p>L</p>')).toBe(block('a') + block('b').replace('</summary>\n', '</summary>\n\n<p>L</p>\n'))
    expect(withToolAccess(content, 0, '')).toBe(content)
  })
})

describe('the cluster requests under the 🔐 line', () => {
  const LIST = { source: 'api', verb: 'list', resource: 'pods', namespace: 'shop', status: 200, audit_id: 'kubeast-1', echoed: true }
  const SSAR = { source: 'api', verb: 'create', group: 'authorization.k8s.io', resource: 'selfsubjectaccessreviews', status: 201, audit_id: 'kubeast-2', echoed: true }
  const EXEC = { source: 'api', verb: 'create', resource: 'pods', subresource: 'exec', namespace: 'shop', name: 'web-1', status: 101, audit_id: 'kubeast-3' }
  const CACHE = { source: 'cache', cache: 'cache cluster_overview' }
  const VERSION = { source: 'api', verb: 'get', path: '/version', status: 200, audit_id: 'kubeast-4', echoed: true }

  // The same cases and text as ai-service tests/test_tool_access.py test_requests_block.
  it('lists each request with its Audit-ID, cache answers and the rest as a count', () => {
    expect(requestsBlock({ requests: [LIST, SSAR, EXEC, CACHE, VERSION], total: 7 })).toBe(
      '<details>\n<summary><strong>🧾 Cluster requests (7)</strong></summary>\n\n<ul>\n' +
      '<li>list pods in shop → 200 · Audit-ID <code>kubeast-1</code> ✓</li>\n' +
      '<li>create authorization.k8s.io/selfsubjectaccessreviews → 201 · Audit-ID <code>kubeast-2</code> ✓</li>\n' +
      '<li>create pods/exec web-1 in shop → 101 · Audit-ID <code>kubeast-3</code> (not echoed)</li>\n' +
      "<li>answered from Kubeast's own store (cache cluster_overview), no cluster request</li>\n" +
      '<li>get /version → 200 · Audit-ID <code>kubeast-4</code> ✓</li>\n' +
      '<li>and 2 more</li>\n</ul>\n\n</details>')
    expect(requestsBlock(null)).toBe('')
    expect(requestsBlock({ requests: [], total: 0 })).toBe('')
    expect(requestsBlock({ requests: [{ ...LIST, namespace: '<x>' }], total: 1 })).toContain('&lt;x&gt;')
  })

  it('goes under the 🔐 line, live as in the saved answer', () => {
    const access = { cluster: 'prod', kind: 'person', user: 'a@example.com', groups: ['kubeast:authenticated'], role: 'Read', impersonation: true, mode: 'read' }
    const both = accessSection(access, { requests: [LIST], total: 1 })
    expect(both).toBe(`${accessLine(access)}\n\n${requestsBlock({ requests: [LIST], total: 1 })}`)
    expect(accessSection(null, null)).toBe('')
  })
})

describe('an answer that waits for its turn', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')

  async function seen(body: string) {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
    const manager = new ChatStreamManager({ bodyJson: true })
    const queued: boolean[] = []
    manager.subscribe((state) => {
      if (queued[queued.length - 1] !== state.queued) queued.push(state.queued)
    })
    await manager.startSessionChat('s1', 'how many?')
    await vi.runAllTimersAsync()
    return { state: manager.getState(), queued }
  }

  it('is waiting from the server\'s queued true until its queued false, then the answer comes', async () => {
    const { state, queued } = await seen(sse({ queued: true }, { queued: false }, { content: 'Two clusters.' }, '[DONE]'))
    expect(queued).toEqual([false, true, false])
    expect(state).toMatchObject({ status: 'completed', queued: false, content: 'Two clusters.', error: null })
  })

  it('is not waiting when the server sends no queued event', async () => {
    const { queued } = await seen(sse({ content: 'Two clusters.' }, '[DONE]'))
    expect(queued).toEqual([false])
  })

  it('that waits past the server\'s limit ends with the busy error and stops waiting', async () => {
    const busy = { error: 'Claude Code is busy; ask again in a moment.', error_key: 'claudeCodeBusy', error_args: { provider: 'Claude subscription' } }
    const { state, queued } = await seen(sse({ queued: true }, busy, '[DONE]'))
    expect(queued).toEqual([false, true, false])
    expect(state).toMatchObject({ status: 'error', isStreaming: false, queued: false, errorKey: 'claudeCodeBusy', error: busy.error })
  })

  it('stops waiting when the person presses Stop', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse({ queued: true })))
        init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
      },
    }))))
    const manager = new ChatStreamManager({ bodyJson: true })
    void manager.startSessionChat('s1', 'how many?')
    await vi.advanceTimersByTimeAsync(100)
    expect(manager.getState().queued).toBe(true)
    await manager.stop()
    await vi.runAllTimersAsync()
    expect(manager.getState()).toMatchObject({ status: 'aborted', queued: false })
  })
})
