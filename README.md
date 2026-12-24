# Ishtik API

Ishtik API is a self-hostable AI gateway with an Anthropic Messages API, an OpenAI Chat Completions API, encrypted provider credentials, exact model aliases, fallback routing, and a private workspace dashboard.

## What is included

- Email/password registration and login with scrypt password hashes and secure, HTTP-only sessions.
- SQLite persistence for accounts, provider credentials, model aliases, API keys, and real usage logs.
- AES-256-GCM encryption for upstream API keys; Ishtik client secrets are stored as SHA-256 hashes and shown only once.
- Anthropic `POST /v1/messages`, OpenAI-compatible `POST /v1/chat/completions`, and alias-backed `GET /v1/models`.
- Anthropic/OpenAI/Gemini request and response translation, including text, image blocks, tools, tool results, and SSE streams.
- Provider fallback on network failures, rate limits, and upstream server errors.
- Tested model discovery for OpenAI-compatible, Anthropic, Gemini, OpenRouter, and custom providers; select all models by default or choose individual models, then give each route a client-facing model name.
- Optional API-key-specific model names for Claude Code and other clients, mapped to a selected route and listed by that key's `/v1/models` endpoint.
- Dashboard route changes take effect immediately for new gateway requests.
- Per-key active/revoked status, per-minute request limits, optional estimated spend caps, and usage analytics.

## Requirements

- Node.js 22.13 or later (22 LTS or 24 LTS recommended).
- npm.
- A persistent local volume for SQLite and a stable encryption key.

## Run locally

```powershell
npm install
Copy-Item .env.example .env.local
```

Generate a 32-byte encryption key and set it in `.env.local` as 64 hex characters:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set `ENCRYPTION_KEY` in `.env.local`. Set `APP_URL` to the URL where the app is served. `DATABASE_PATH` defaults to `./data/ishtik.sqlite`; the directory and schema are created automatically.

```powershell
npm run dev
```

Visit `http://localhost:3000`, create an account, connect a provider, add an alias, and create an Ishtik API key. The account password must be at least 12 characters.

## Configure a provider and route

1. In **Provider vault**, add an upstream API key, then click **Test** on the saved provider. A successful test loads that key's model catalog. All models are selected by default; choose individual models if you prefer. Custom OpenAI-compatible endpoints must be HTTPS in production; redirects are rejected.
2. In **Model aliases**, choose a discovered provider model from the add-route dialog and set the client-facing model name your apps will send. Change a route any time to switch the upstream model for new requests.
3. Optionally add a fallback provider and model. The fallback is attempted after a connection error, upstream 429, or upstream 5xx.
4. Generate an Ishtik key. Optionally select a route and set a model name just for that key; requests using that name resolve to the selected route. Copy the secret immediately, then use **Quick connect** for Claude Code environment variables and a test request.

Provider credentials are never included in dashboard API responses. Keep `ENCRYPTION_KEY` private and backed up: changing or losing it makes existing provider credentials unreadable.

## API usage

Authenticate with either `x-api-key` or `Authorization: Bearer`:

```powershell
$env:ANTHROPIC_BASE_URL = "http://localhost:3000"
$env:ANTHROPIC_API_KEY = "ishtik_live_your_key"
$env:ANTHROPIC_MODEL = "your-configured-model-name"
```

Anthropic-compatible:

```powershell
curl.exe "$env:ANTHROPIC_BASE_URL/v1/messages" `
  -H "x-api-key: $env:ANTHROPIC_API_KEY" `
  -H "anthropic-version: 2023-06-01" `
  -H "content-type: application/json" `
  -d '{ "model": "your-configured-model-name", "max_tokens": 128, "messages": [{ "role": "user", "content": "Hello" }] }'
```

OpenAI-compatible:

```powershell
curl.exe "$env:ANTHROPIC_BASE_URL/v1/chat/completions" `
  -H "Authorization: Bearer $env:ANTHROPIC_API_KEY" `
  -H "content-type: application/json" `
  -d '{ "model": "your-configured-model-name", "messages": [{ "role": "user", "content": "Hello" }] }'
```

`GET /v1/models` lists enabled workspace aliases and any model name configured specifically for the authenticated key. Set `"stream": true` on either completion request to receive server-sent events.

## Production deployment

Build and run with:

```powershell
npm run build
npm start
```

Deploy as a long-running Node.js service/container with a **durable writable volume** mounted for `DATABASE_PATH`. The SQLite setup is intended for a single application instance; do not put its file on ephemeral serverless storage or share it across multiple app replicas. For multi-instance/high-volume deployments, use a PostgreSQL-backed persistence adapter and a shared session store before scaling out. Terminate TLS at a trusted load balancer, set `APP_URL=https://ishtik.com` and `NODE_ENV=production`, and provision independent backups of the database and encryption key. Add `ishtik.com` as a custom domain in your hosting provider and point its DNS records to that host; DNS and certificate provisioning must be completed there.

Use the dashboard's custom provider URL option only for trusted upstreams. Provider requests reject redirects, and provider base URLs must use HTTPS in production. Restrict outbound network access at the deployment firewall as an additional control.

## Pricing and limits

Request counts and token counts come from gateway activity and upstream usage fields. Spend figures are estimates, not provider invoices: the local price table contains only a small set of common model IDs. A spend-capped key is rejected before making a request when its configured target has no known estimate. Upstream price changes can make estimates stale; use provider-side budgets for billing controls. Rate limits are applied per key per UTC minute.

## Development checks

```powershell
npm run typecheck
npm run lint
npm run build
```

## Important limitations

This starter does not include email verification, password reset, organization/team membership, billing, or managed cloud provisioning. The dashboard and gateway are functional on a self-hosted single-node deployment; add those controls and a PostgreSQL persistence adapter before offering a multi-tenant managed service.
