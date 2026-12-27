# Tomato architecture

## Component diagram

```mermaid
flowchart LR
  Client --> Gateway
  Dashboard --> Control
  Control --> Agent
  Control --> Eval
  Eval --> Gateway
  Agent --> Gateway
  Agent --> Orders
  Gateway --> Providers
  Gateway --> Store
  Control --> Store
  Gateway -.-> Queue
  Queue --> Traces
  Traces --> Dashboard
  Traces --> MCP
```

Queue represents in-process background work. Blob writes run in a request-scoped async task. Redis and memory use an in-process batch queue.

## Data model

| Record | Identifier and fields |
|---|---|
| Team | API key digest maps to ID, policy, budgets, usage, timestamps and pending reservations. A team index maps IDs back to storage keys. |
| Cache | Team and generation settings partition entries with concept vector, intent, expiry, model response and provider. |
| Registry | Ordered prompt templates use one-based version numbers and a live pointer. |
| Eval run | Job ID, start, status and model/version rows with accuracy, errors, latency and cost. |
| Refund | Mock order ID maps to a refund timestamp. Order facts and test cases are in jobs.mjs. |
| Trace | Request ID, team, time, source, route, provider attempts, status, usage, cost, latency and cache flags. |

## Trade-offs

One deployment simplifies setup but shares capacity between chat and evaluations. Conditional writes protect counters at the cost of extra storage round trips. Trace writes are best effort and some events were missing during live testing.

## Request path

OpenAI clients → Node function → key lookup and RPM → policy and input scrubbing → cache → reservation → provider → usage settlement → response.

The control API, gateway, agent and background workers are separate modules sharing one Vercel function deployment. The reference agent and eval worker call the same authenticated chat function in process. Only providers.mjs makes inference requests. The public dashboard reads aggregate metadata and recent traces. Admin changes require ADMIN_TOKEN. Each team has one random key, stored as a SHA-256 digest.

Private Blob persists team partitions using conditional ETag writes. An optional Upstash adapter uses Lua compare-and-set. A local Map supports offline testing. Each team stores a rolling minute of timestamps and outstanding token and rupee reservations. Reservations estimate prompt capacity conservatively from UTF-8 bytes and cap output. Actual provider usage replaces the hold on settlement. Stale reservations expire after 90 seconds. A disconnect before a final usage record can undercount billing. Rates and exchange values are configurable estimates.

## Failure boundaries

Known models get first preference. Otherwise static price, speed or quality rank determines the first target. Retry transient failures once with jitter. Three consecutive transient attempts open an instance-local circuit for 30 seconds. One probe tests recovery. A successful response resets the counter. Chaos skips the selected target without poisoning the breaker. A partial stream cannot safely restart, so it ends with an error. Structured responses buffer until schema validation succeeds, with one repair turn.

The demo routes to two models hosted by Groq. Both share an outage domain. Setting OPENAI_API_KEY or GEMINI_API_KEY alongside GROQ_API_KEY enables independent hosts. Provider credentials stay server-side.

## Cache and privacy

Sparse normalized word-concept vectors support a small synonym dictionary. Cosine similarity must clear the team's threshold and the ordered canonical terms must agree. This conservative rule sacrifices recall. Team ID, policy, model and generation options partition entries. Tools, multi-turn context, streaming, explicit randomness, schema constraints, numbers and several volatile intents bypass reuse. TTL defaults to 300 seconds. The method cannot establish semantic equivalence for every utterance. Disable caching for sensitive workloads with ttl=0.

Regexes scrub common identifiers before inference including Devanagari numerals. Trace records omit messages and keys. Redaction cannot detect arbitrary personal data. Public hooks and metadata are for isolated evaluation only.

## Workers and scale

After usage settlement the request enqueues metadata in memory. waitUntil allows the drain to continue after response completion. The last 1,000 traces back the dashboard and read-only MCP tool. A crash can lose pending events. Eval jobs use the same lifetime mechanism and persist each model/version result. A timeout can leave a run incomplete.

At 10× load, Blob conditional-write contention and shared provider quotas are likely bottlenecks. Move hot counters to Redis atomic scripts, use a durable stream and independent consumers for traces, and run evals in a separately scaled queue with checkpoints. Replace public test provisioning with SSO, global spend limits and tenant-scoped reporting before handling real customer data.
