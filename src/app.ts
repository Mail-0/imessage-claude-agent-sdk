import {
  completeWithRetry,
  createTurnClient,
  KeikiSignatureError,
  verifyKeikiRequest,
  type CompleteInput,
  type KeikiTurn,
  type TurnClientOptions,
} from '@onkeiki/channels'
import type { RunClaude } from './claude'

type AppOptions = {
  agentId: string
  signingSecret: string
  apiOrigin: string
  runClaude: RunClaude
  fetch?: TurnClientOptions['fetch']
}

type ActiveTurn = {
  conversationId: string
  controller: AbortController
}

export function createApp({ agentId, signingSecret, apiOrigin, runClaude, fetch: fetcher = fetch }: AppOptions) {
  const activeTurns = new Map<string, ActiveTurn>()

  async function runTurn(turn: KeikiTurn, turnToken: string, controller: AbortController) {
    const client = createTurnClient({
      turnUrl: turn.keiki.turnUrl,
      turnToken,
      fetch: (url, init) => fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5_000) }),
    })
    const remainingMs = Date.parse(turn.deadline) - Date.now()
    const timer = setTimeout(() => controller.abort(), Math.min(600_000, Math.max(0, remainingMs)))
    const { signal } = controller
    let outcome: CompleteInput = { status: 'completed' }

    try {
      if (!turn.silent && turn.messages.some(({ content, text }) => (content ?? text).trim())) {
        signal.throwIfAborted()
        const text = await runClaude(turn, controller)
        signal.throwIfAborted()
        if (text) {
          const latest = turn.messages.findLast((message) => !('notice' in message) && !message.silent && message.messageId)
          const result = await client.message(text, {
            idempotencyKey: `${turn.turnId}:reply`,
            ...(turn.channel.channel === 'imessage' && latest ? { replyToMessageId: latest.messageId } : {}),
          })
          if (!result.ok && result.code !== 'turn_closed') {
            outcome = { status: 'failed', error: 'message_delivery_failed:reply' }
          }
        }
      }
    } catch {
      outcome = { status: 'failed', error: signal.aborted ? 'turn_aborted' : 'claude_run_failed' }
    } finally {
      clearTimeout(timer)
    }

    const result = await completeWithRetry(client, outcome)
    if (!result.ok && result.code !== 'turn_closed') console.error('Keiki turn completion failed', result.status)
  }

  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname
    if (request.method === 'GET' && path === '/health') return Response.json({ ok: true })
    if (path !== '/keiki/turn') return new Response(null, { status: 404 })
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })

    let rawBody: string
    try {
      rawBody = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await request.arrayBuffer())
    } catch {
      return Response.json({ error: 'invalid_body' }, { status: 400 })
    }

    let verified
    try {
      verified = verifyKeikiRequest({ rawBody, headers: request.headers }, { signingSecret })
    } catch (error) {
      if (!(error instanceof KeikiSignatureError)) throw error
      return Response.json({ error: error.code }, { status: error.code === 'malformed_payload' ? 400 : 401 })
    }

    if (verified.kind === 'cancelled') {
      if (verified.cancelled.agentId !== agentId) return Response.json({ error: 'unknown_agent' }, { status: 403 })
      const active = activeTurns.get(verified.cancelled.turnId)
      if (active?.conversationId === verified.cancelled.conversationId) active.controller.abort()
      return new Response(null, { status: 202 })
    }

    if (verified.kind === 'turn') {
      const { turn, turnToken } = verified
      if (turn.agentId !== agentId) return Response.json({ error: 'unknown_agent' }, { status: 403 })
      const deadline = Date.parse(turn.deadline)
      if (
        !/^[A-Za-z0-9_-]+$/.test(turn.turnId)
        || turn.keiki.turnUrl !== `${apiOrigin}/api/v1/turns/${turn.turnId}`
        || !Number.isFinite(deadline)
      ) {
        return Response.json({ error: 'invalid_turn' }, { status: 400 })
      }
      if (deadline <= Date.now()) return Response.json({ error: 'expired_turn' }, { status: 400 })

      if (!activeTurns.has(turn.turnId)) {
        const controller = new AbortController()
        activeTurns.set(turn.turnId, { conversationId: turn.conversationId, controller })
        void runTurn(turn, turnToken, controller)
          .catch(() => console.error('Keiki turn could not be settled'))
          .finally(() => activeTurns.delete(turn.turnId))
      }
    }

    return new Response(null, { status: 202 })
  }
}
