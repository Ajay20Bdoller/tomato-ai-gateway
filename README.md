# Tomato AI Platform

[Open the live dashboard](https://tomato-ai-gateway.vercel.app) · [Architecture and trade-offs](ARCHITECTURE.md)

Node.js gateway for OpenAI chat clients with SSE, tools, team limits, prompt versions, schema repair, an isolated semantic cache and background telemetry. Run the refund desk on T101, T102 or T103 to see the tool loop. Payments are simulated. The order database enforces eligibility and idempotence.

## Try the API

```bash
BASE=https://tomato-ai-gateway.vercel.app
KEY=$(curl -s "$BASE/api/eval/team" -H 'Content-Type: application/json' -d '{"rpm":20,"budget_inr":5,"blocked_topics":["gambling"]}' | jq -r .api_key)
curl "$BASE/api/eval/providers"
curl -N "$BASE/v1/chat/completions" -H "Authorization: Bearer $KEY" \
 -H 'Content-Type: application/json' -H 'X-Tomato-Chaos: fail-provider=groq' \
 -d '{"model":"auto","stream":true,"messages":[{"role":"user","content":"Say hello"}]}'
```

Use /v1 as the SDK base path. Unknown models follow team policy. Team creation also accepts token_budget, threshold, ttl and policy (cheapest, fastest, quality). Limits are lifetime budgets and a rolling 60-second RPM window. Public keys are capped at ₹10, 100k tokens and 120 RPM per team. Test hooks permit repeated team creation, so use only with quota-limited accounts.

## Setup

Copy [.env.example](.env.example) to .env and keep .env private. For a local simulation leave all provider and storage keys blank.

```sh
npm ci
npm test
node --env-file=.env server.mjs
```

### Test logins

No login is required for the dashboard or mock refund desk. Try T102 for a denied refund. Use the provisioning example above for a temporary test identity. The key remains valid until its budget is exhausted or its record is removed. For local admin testing, choose a private ADMIN_TOKEN in .env, restart and enter it under Admin. No production credentials are published.

### Feature status

| Area | Status |
|---|---|
| Chat, SSE, tools, chaos, team limits | Live. Both active models share Groq. |
| Guardrails and cache | Pattern redaction, topic checks, schema retry and sparse concept vectors implemented. |
| Registry, evals and agent | Live. Mock orders use lookup_order and issue_refund. |
| Observability and MCP | Dashboard and team_spend available. Some trace writes were missing in testing. |
| Load target | Above target. See Verification below. |

### AI usage log

On 27 December 2026, OpenAI Codex generated the gateway, dashboard, storage adapters, agent, tests and documentation from the assignment. Codex also ran tests, created the repository and deployed the application with user authorization. Groq hosted the two inference models used for live tests and evaluations. The results below cover a small test set.

Use Node 22+, npm ci, npm test and npm start. Local server listens on 127.0.0.1:3000. Set EVAL_ENABLED=true to enable provisioning and chaos. Set ADMIN_TOKEN for the dashboard controls. Configure GROQ_API_KEY plus OPENAI_API_KEY or GEMINI_API_KEY for separate upstreams. Without keys a deterministic simulator runs. The live build uses two real Groq models, GPT-OSS 20B and 120B. A second vendor credential is still needed for cross-provider failover.

Deploy with Vercel CLI from the repo root. Connect a private Blob store for persistence or set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN. USD_INR defaults to 85. Prices in providers.mjs are illustrative per million tokens. Costs use reported token counts.

## Operations

- POST /api/agent with {"order":"T103"} invokes the agent.
- POST /api/run with {} starts a baseline vs latest run. GET /api/status returns recent results, models, traces and prompt versions.
- Use the admin panel to create teams, adjust settings, add templates and promote a version. Send {"model":"auto","prompt_version":"live","variables":{"order":"T101","facts":"Delivery late"}} to chat with your team key.
- Connect a Streamable HTTP MCP client to /api/mcp and call team_spend with optional day YYYY-MM-DD. Results use retained traces only.

## Verification

Live T103 lookup and refund returned ₹520. Injecting groq failure produced a complete SSE response and the second call on a 1 RPM key returned 429.

|Version|GPT-OSS|Correct|Mean ms|Estimated INR|
|---|---|---:|---:|---:|
|1|20B|3/3|671|0.01638|
|1|120B|2/3|803|0.03301|
|2|20B|3/3|632|0.01130|
|2|120B|3/3|698|0.02011|

These are three illustrative cases per combination. Run node load.mjs with no provider or storage credentials to repeat the local 50 concurrent stream test. Windows Node 22.14, cold loopback HTTP with simulated inference and memory storage measured 93.12 ms p95 to completion. This includes client overhead and exceeds the 50 ms goal. No production latency guarantee.
