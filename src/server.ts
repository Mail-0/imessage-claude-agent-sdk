import { createApp } from './app'
import { createClaudeRunner } from './claude'

function required(key: string): string {
  const value = process.env[key]?.trim()
  if (!value) throw new Error(`Set ${key} before starting the server.`)
  return value
}

const origin = new URL(process.env.KEIKI_API_ORIGIN || 'https://onkeiki.com')
if (origin.protocol !== 'https:' || origin.href !== `${origin.origin}/`) {
  throw new Error('KEIKI_API_ORIGIN must be an HTTPS origin without a path.')
}

const port = Number(process.env.PORT || 8789)
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT must be an integer from 1 to 65535.')
}

const server = Bun.serve({
  port,
  maxRequestBodySize: 5 * 1024 * 1024,
  fetch: createApp({
    agentId: required('KEIKI_AGENT_ID'),
    signingSecret: required('KEIKI_SIGNING_SECRET'),
    apiOrigin: origin.origin,
    runClaude: createClaudeRunner({
      apiKey: required('ANTHROPIC_API_KEY'),
      model: process.env.CLAUDE_MODEL?.trim() || undefined,
    }),
  }),
})

console.log(`Keiki webhook listening on port ${server.port}`)
