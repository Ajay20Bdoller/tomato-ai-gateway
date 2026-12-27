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
