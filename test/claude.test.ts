import { expect, mock, test } from 'bun:test'
import type { SDKResultSuccess } from '@anthropic-ai/claude-agent-sdk'
import { PROMPT_GUARD_NOTE } from '@onkeiki/channels'
import { createClaudeRunner } from '../src/claude'
import { makeTurn } from './fixtures'

const result = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '  Happy to help.  ',
  duration_ms: 30,
  duration_api_ms: 20,
  num_turns: 1,
  stop_reason: 'end_turn',
  total_cost_usd: 0,
  usage: {
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    fallback_credit: null,
    inference_geo: 'us',
    input_tokens: 20,
    iterations: [],
    output_tokens: 8,
    output_tokens_details: { thinking_tokens: 0 },
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
    service_tier: 'standard',
    speed: 'standard',
  },
  modelUsage: {},
  permission_denials: [],
  session_id: 'session-example',
  uuid: '00000000-0000-4000-8000-000000000000',
} satisfies SDKResultSuccess

type StartQuery = NonNullable<Parameters<typeof createClaudeRunner>[1]>

test('passes the turn history and screened message content to a tool-free, nonpersistent SDK query', async () => {
  const startQuery = mock<StartQuery>(async function* () { yield result })
  const controller = new AbortController()
  const turn = makeTurn({
    messages: [{ text: 'Quoted text', content: '[Message; message_id=42] Quoted text', screening: { flagged: true } }],
  })
  const config = { apiKey: 'test-key', model: 'test-model' }
  const reply = await createClaudeRunner(config, startQuery)(turn, controller)
  expect(reply).toBe(result.result.trim())

  const { prompt, options } = startQuery.mock.calls[0][0]
  expect(JSON.parse(String(prompt))).toEqual({
    history: turn.history,
    incomingMessages: `${PROMPT_GUARD_NOTE}\n${turn.messages[0].content}`,
  })
  expect(options).toMatchObject({
    abortController: controller,
    env: { ANTHROPIC_API_KEY: config.apiKey },
    model: config.model,
    persistSession: false,
    settingSources: [],
    strictMcpConfig: true,
    tools: [],
  })
  expect(Object.keys(options?.env ?? {}).sort()).toEqual(['ANTHROPIC_API_KEY', 'HOME', 'PATH'])
  expect(options?.systemPrompt).toContain(turn.instructions)
})

test('handles a blank Claude result without inventing a reply', async () => {
  const run = createClaudeRunner({ apiKey: 'test-key' }, async function* () {
    yield { ...result, result: '  ' }
  })
  expect(await run(makeTurn(), new AbortController())).toBe('')
})

test('rejects errored or missing SDK results', async () => {
  const broken = createClaudeRunner({ apiKey: 'test-key' }, async function* () {
    yield { ...result, subtype: 'error_during_execution' as const, is_error: true, errors: ['private error details'] }
  })
  const empty = createClaudeRunner({ apiKey: 'test-key' }, async function* () { return })
  await expect(broken(makeTurn(), new AbortController())).rejects.toThrow('claude_run_failed')
  await expect(empty(makeTurn(), new AbortController())).rejects.toThrow('claude_result_missing')
})
