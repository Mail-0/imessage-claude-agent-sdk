# Claude Agent SDK on iMessage with Keiki

Run the [Anthropic Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview) on your own server and let customers text your product through Keiki's [iMessage API](https://onkeiki.com/imessage-api). Your app runs Claude with your Anthropic key. Keiki runs the iMessage line, message delivery, and team inbox.

## How do I run the starter?

You need [Bun](https://bun.com/) 1.5 or later, an Anthropic API key, and a Keiki agent with an [iMessage line](https://onkeiki.com/docs/channels#imessage-lines). Run the app on a host supported by the Claude Agent SDK's bundled CLI.

```bash
git clone https://github.com/Mail-0/imessage-claude-agent-sdk.git
cd imessage-claude-agent-sdk
bun install --frozen-lockfile
cp .env.example .env
```

1. In Keiki, configure the agent to use the [external harness](https://onkeiki.com/docs/external-harness#configure-an-agent) in Push mode. Generate a signing secret for this agent and put it in `.env` as `KEIKI_SIGNING_SECRET`. Set `KEIKI_AGENT_ID` and `ANTHROPIC_API_KEY` in the same file.
2. Run `bun run start`. Check `curl -fsS http://localhost:8789/health`; it should return `{"ok":true}`.
3. Run the app on an always-on host behind HTTPS or use an HTTPS tunnel for local testing. Set the agent's push URL to `https://YOUR_HOST/keiki/turn`. Point it directly at the handler, not a redirect.
4. Text the connected iMessage line with a question such as “Can you help with my order?” Claude should ask for the missing details in the same thread. Inspect the Keiki turn trace if a reply is missing.

For the signed request and setup API, see the [Keiki docs](https://onkeiki.com/docs) and the [Claude / Anthropic SDK integration](https://onkeiki.com/integrations/anthropic-claude).

## What happens when a customer sends an iMessage?

1. Keiki starts a turn and posts the messages, bounded conversation history, and deadline to `POST /keiki/turn`. The app verifies Keiki's timestamped HMAC-SHA256 signature before parsing the JSON, checks the agent and turn URL, and returns HTTP `202` without waiting for Claude.
2. The host calls Claude Agent SDK's `query()` using the signed turn's context. The starter disables built-in tools, filesystem settings, and session persistence. Edit the support prompt in `src/claude.ts` to describe your product.
3. The app posts the text to `{turnUrl}/messages` with the turn-scoped bearer token and a stable idempotency key, then settles the turn at `{turnUrl}/complete`. Keiki delivers the reply on the attached iMessage line. When the inbound turn identifies a customer message, the reply references it.

## Which environment variables do I set?

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Required. Your key for the Anthropic API. Keep it on your host. |
| `KEIKI_AGENT_ID` | Required. The Keiki agent ID this server accepts. |
| `KEIKI_SIGNING_SECRET` | Required. The agent's `whsec_` secret for verifying turn requests, not a Keiki API key. |
| `CLAUDE_MODEL` | Optional. An Anthropic model available to your key. If unset, use the Claude Agent SDK default. |
| `KEIKI_API_ORIGIN` | Optional. Trusted HTTPS origin for Keiki's turn API. Defaults to `https://onkeiki.com`. |
| `PORT` | Optional. HTTP port for the app. Defaults to `8789`. |

## How do I test changes?

```bash
bun run typecheck
bun test
```

The tests use signed fixtures and stub both Claude and the turn API. They do not need API keys, make paid requests, or send iMessages.

## FAQ

### Do I need a Claude subscription or to log in to Claude Code on my server?

No. This starter uses an Anthropic API key with the Claude Agent SDK. It does not use Keiki's Anthropic-compatible gateway or a Claude Code login.

### Does Claude keep a separate session for each iMessage thread?

No. Each run gets the recent history Keiki includes with the turn. The app does not resume Claude sessions or store its own transcript. Your Anthropic account's data terms still apply to the text you send to the model.

### Why did my webhook return 202 without sending a text?

`202` confirms the webhook was accepted, not that delivery succeeded. Silent turns and blank replies send no text. Check the Keiki trace for failures and confirm you are texting the iMessage line: dashboard playground turns are held back and do not send to a contact.

### Can a customer make Claude execute commands or request a payment in this starter?

No tools or payment actions are configured here. Keiki handles the team inbox and supports [in-thread checkout and approvals](https://onkeiki.com/docs), but this starter sends only text. Add narrowly scoped tools and any required approvals before making account changes or handling payments.

### What happens if the server restarts after a webhook is accepted?

This example tracks active turns in memory. If the server restarts, an accepted turn can be lost before completion. Use a durable queue keyed by turn ID before acknowledging webhooks if you need restart-safe processing. The example leaves mid-turn arrivals for Keiki to dispatch in a later turn.
