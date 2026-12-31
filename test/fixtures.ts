import { createHmac } from 'node:crypto'
import type { KeikiTurn } from '@onkeiki/channels'

export const apiOrigin = 'https://onkeiki.com'
export const agentId = 'agent-example'
export const signingSecret = 'whsec_test_fixture'
export const turnToken = 'ht_test_fixture'

export function makeTurn(overrides: Partial<KeikiTurn> = {}): KeikiTurn {
  return {
    type: 'keiki.turn',
    version: 1,
    turnId: 'turn-example',
    agentId,
    conversationId: 'conversation-example',
    heldBack: false,
    silent: false,
    quietLoop: false,
    channel: { channel: 'imessage' },
    messages: [{ messageId: 'msg-example', text: 'Can you help with my order? 🛍️' }],
    history: [{ role: 'assistant', content: 'What do you need help with?' }],
    context: {},
    instructions: 'Do not ask for payment details.',
    keiki: {
      apiBase: `${apiOrigin}/api/v1`,
      mcpUrl: `${apiOrigin}/api/v1/harness/mcp`,
      turnUrl: `${apiOrigin}/api/v1/turns/turn-example`,
    },
    deadline: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  }
}

export function dispatch<T extends { turnId: string }>(
  payload: T,
  options: { timestamp?: number; secret?: string; changeBody?: (body: string) => string; token?: string } = {},
): Request {
  const body = JSON.stringify(payload, null, 2)
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', options.secret ?? signingSecret).update(`${timestamp}.${body}`).digest('hex')
  const headers = new Headers({
    'Keiki-Signature': `t=${timestamp},v1=${signature}`,
    'Keiki-Turn-Id': payload.turnId,
  })
  if (options.token !== '') headers.set('Keiki-Turn-Token', options.token ?? turnToken)
  return new Request('http://localhost/keiki/turn', {
    method: 'POST',
    headers,
    body: options.changeBody?.(body) ?? body,
  })
}
