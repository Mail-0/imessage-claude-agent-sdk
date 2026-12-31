import { expect, test, mock } from 'bun:test'
import { createApp } from '../src/app'
import type { RunClaude } from '../src/claude'
import { agentId, apiOrigin, dispatch, makeTurn, signingSecret, turnToken } from './fixtures'

function testApp(
  runClaude: RunClaude = async () => 'I can help with that.',
  sendStatus = 200,
) {
  const calls: { url: string; authorization: string | null; body: unknown }[] = []
  const done = Promise.withResolvers<void>()
  const app = createApp({
    agentId,
    apiOrigin,
    signingSecret,
    runClaude,
    fetch: async (url, options) => {
      calls.push({
        url: String(url),
        authorization: new Headers(options?.headers).get('Authorization'),
        body: JSON.parse(String(options?.body)),
      })
      if (String(url).endsWith('/complete')) {
        done.resolve()
        return Response.json({ ok: true })
      }
      return Response.json(sendStatus === 200 ? { ok: true } : { error: 'delivery_failed' }, { status: sendStatus })
    },
  })
  return { app, calls, done: done.promise }
}

test('health and webhook routes have distinct methods', async () => {
  const { app, calls } = testApp()
  expect(await (await app(new Request('http://localhost/health'))).json()).toEqual({ ok: true })
  expect((await app(new Request('http://localhost/keiki/turn'))).status).toBe(405)
  expect((await app(new Request('http://localhost/other'))).status).toBe(404)
  expect(calls).toEqual([])
})

test('accepts exact signed bytes and sends a threaded reply before completing', async () => {
  const reply = 'What is your order number?'
  const runClaude = mock<RunClaude>(async () => reply)
  const { app, calls, done } = testApp(runClaude)
  const turn = makeTurn()
  expect((await app(dispatch(turn))).status).toBe(202)
  await done
  expect(runClaude.mock.calls[0][0]).toEqual(turn)
  expect(calls).toEqual([
    {
      url: `${turn.keiki.turnUrl}/messages`,
      authorization: `Bearer ${turnToken}`,
      body: { text: reply, idempotencyKey: `${turn.turnId}:reply`, replyToMessageId: turn.messages[0].messageId },
    },
    { url: `${turn.keiki.turnUrl}/complete`, authorization: `Bearer ${turnToken}`, body: { status: 'completed' } },
  ])
})

test('rejects missing, incorrect, modified and stale signatures without running Claude', async () => {
  const runClaude = mock<RunClaude>(async () => '')
  const { app, calls } = testApp(runClaude)
  const turn = makeTurn()
  const unsigned = new Request('http://localhost/keiki/turn', { method: 'POST', body: JSON.stringify(turn) })
  for (const [request, error] of [
    [unsigned, 'missing_signature'],
    [dispatch(turn, { secret: 'not-the-signing-secret' }), 'invalid_signature'],
    [dispatch(turn, { changeBody: (body) => body + '\n' }), 'invalid_signature'],
    [dispatch(turn, { timestamp: Math.floor(Date.now() / 1000) - 301 }), 'stale_signature'],
  ] as const) {
    const response = await app(request)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error })
  }
  expect(runClaude).not.toHaveBeenCalled()
  expect(calls).toEqual([])
})

test('rejects signed turns with an invalid payload, missing token, wrong agent, unsafe URL or expired deadline', async () => {
  const runClaude = mock<RunClaude>(async () => '')
  const { app, calls } = testApp(runClaude)
  const turn = makeTurn()
  for (const [request, status, error] of [
    [dispatch({ ...turn, messages: [null] }), 400, 'malformed_payload'],
    [dispatch(turn, { token: '' }), 401, 'missing_token'],
    [dispatch(makeTurn({ agentId: 'wrong-agent' })), 403, 'unknown_agent'],
    [dispatch(makeTurn({ keiki: { ...turn.keiki, turnUrl: 'https://other.example/turn' } })), 400, 'invalid_turn'],
    [dispatch(makeTurn({ deadline: new Date(Date.now() - 1).toISOString() })), 400, 'expired_turn'],
  ] as const) {
    const response = await app(request)
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error })
  }
  expect(runClaude).not.toHaveBeenCalled()
  expect(calls).toEqual([])
})

test.each([
  ['silent', makeTurn({ silent: true }), 0],
  ['empty input', makeTurn({ messages: [] }), 0],
  ['empty output', makeTurn(), 1],
] as const)('%s turns complete without sending a reply', async (_label, turn, expectedRuns) => {
  const runClaude = mock<RunClaude>(async () => '')
  const { app, calls, done } = testApp(runClaude)
  expect((await app(dispatch(turn))).status).toBe(202)
  await done
  expect(runClaude).toHaveBeenCalledTimes(expectedRuns)
  expect(calls.map(({ url, body }) => ({ url, body }))).toEqual([
    { url: `${turn.keiki.turnUrl}/complete`, body: { status: 'completed' } },
  ])
})

test('does not run an in-flight dispatch twice and stops on signed cancellation', async () => {
  const runClaude = mock<RunClaude>(async (_turn, { signal }) =>
    new Promise((resolve) => signal.addEventListener('abort', () => resolve('late reply'), { once: true })),
  )
  const { app, calls, done } = testApp(runClaude)
  const turn = makeTurn()
  expect((await app(dispatch(turn))).status).toBe(202)
  expect((await app(dispatch(turn))).status).toBe(202)
  const { turnId, conversationId } = turn
  const cancel = { type: 'keiki.turn.cancelled', turnId, agentId, conversationId }
  const cancellation = dispatch(cancel, { token: '' })
  expect((await app(cancellation)).status).toBe(202)
  await done
  expect(runClaude).toHaveBeenCalledTimes(1)
  expect(calls.map(({ body }) => body)).toEqual([{ status: 'failed', error: 'turn_aborted' }])
})

test('settles model failures without forwarding their sensitive error details', async () => {
  const { app, calls, done } = testApp(async () => { throw new Error('private SDK details') })
  expect((await app(dispatch(makeTurn()))).status).toBe(202)
  await done
  expect(calls.map(({ body }) => body)).toEqual([{ status: 'failed', error: 'claude_run_failed' }])
})

test('settles a refused reply as a delivery failure', async () => {
  const { app, calls, done } = testApp(async () => 'Can you share an order number?', 403)
  expect((await app(dispatch(makeTurn()))).status).toBe(202)
  await done
  expect(calls.map(({ url }) => url.split('/').at(-1))).toEqual(['messages', 'complete'])
  expect(calls[1].body).toEqual({ status: 'failed', error: 'message_delivery_failed:reply' })
})
