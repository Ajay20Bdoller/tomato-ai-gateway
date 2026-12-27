import { randomUUID } from "node:crypto";
import { read, edit, keyId, fail, trace, background } from "./state.mjs";
import { route, invoke, price } from "./providers.mjs";
import { clean, validator, cache, redact } from "./guard.mjs";

export const registry = {
  live: 1,
  versions: [
    "Decide REFUND or DENY for order {{order}}. Output only the label. {{facts}}",
    "Only refund late or missing orders that have not been refunded. Answer with exactly REFUND or DENY. Order {{order}}. {{facts}}",
  ],
};
export async function chat(key, input, chaos = "", send, source = "chat") {
  const start = Date.now(),
    id = randomUUID(),
    k = keyId(key);
  const log = {
    id,
    at: start,
    source,
    status: 200,
    cache: false,
    fallback: false,
    cost: 0,
    tokens: 0,
    attempts: [],
  };
  let held = false;
  try {
    const t = await edit(k, null, (t) => {
      if (!t) fail(401, "Invalid API key");
      log.team = t.id;
      t.times = t.times.filter((x) => x > start - 60000);
      if (t.times.length >= t.rpm) fail(429, "Requests per minute exceeded");
      if (t.spent >= t.budget_inr || t.tokens >= t.token_budget)
        fail(429, "Team budget exhausted");
      t.times.push(start);
      return t;
    });
    let { prompt_version, variables = {}, ...body } = input;
    if (prompt_version) {
      const reg = await read("registry", registry);
      log.version =
        prompt_version === "live" ? reg.live : Number(prompt_version);
      const template = reg.versions[log.version - 1];
      if (!template) fail(400, "Unknown prompt version");
      body.messages = [
        {
          role: "user",
          content: template.replace(
            /\{\{(\w+)\}\}/g,
            (_, x) => variables[x] ?? "",
          ),
        },
      ];
    }
    if (
      !Array.isArray(body.messages) ||
      !body.messages.length ||
      JSON.stringify(body).length > 32000
    )
      fail(400, "Supply messages within 32 KB");
    const fields = [
      "model",
      "messages",
      "temperature",
      "max_tokens",
      "max_completion_tokens",
      "tools",
      "tool_choice",
      "parallel_tool_calls",
      "stream",
      "stream_options",
      "response_format",
      "top_p",
      "stop",
      "seed",
      "frequency_penalty",
      "presence_penalty",
      "n",
      "reasoning_effort",
    ];
    body = clean(
      Object.fromEntries(
        Object.entries(body).filter(([k]) => fields.includes(k)),
      ),
      t.blocked_topics,
    );
    const check = validator(body.response_format);
    const limit = body.max_completion_tokens ?? body.max_tokens ?? 512;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 2048 ||
      (body.n && body.n !== 1)
    )
      fail(400, "Use n=1 and 1–2048 output tokens");
    if (!body.max_completion_tokens) body.max_tokens = limit;
    log.route = t.policy;
    const memo = chaos ? null : await cache(t, body);
    const base = {
      id: "chatcmpl-" + id,
      object: "chat.completion",
      created: Math.floor(start / 1000),
    };
    if (memo?.hit) {
      log.cache = true;
      log.provider = memo.hit.provider;
      return {
        ...memo.hit.result,
        ...base,
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    }
    const candidates = route(body.model, t.policy);
    for (let repair = 0; repair <= (check ? 1 : 0); repair++) {
      let result, p;
      for (p of candidates) {
        const prompt = Buffer.byteLength(JSON.stringify(body)) + 64;
        const amount = price(p, prompt, limit);
        await edit(k, null, (x) => {
          for (const [rid, h] of Object.entries(x.holds))
            if (h.at < Date.now() - 90000) delete x.holds[rid];
          const others = Object.entries(x.holds)
            .filter(([rid]) => rid !== id)
            .map(([, h]) => h);
          if (
            x.tokens +
              log.tokens +
              prompt +
              limit +
              others.reduce((a, b) => a + b.tokens, 0) >
              x.token_budget ||
            x.spent +
              log.cost +
              amount +
              others.reduce((a, b) => a + b.cost, 0) >
              x.budget_inr
          )
            fail(429, "Insufficient budget for requested tokens");
          x.holds[id] = {
            tokens: log.tokens + prompt + limit,
            cost: log.cost + amount,
            at: start,
          };
        });
        held = true;
        log.provider = p.name;
        log.model = p.model;
        log.attempts.push(p.name);
        try {
          result = await invoke(
            p,
            body,
            chaos,
            body.stream && !check ? send : null,
          );
          break;
        } catch (e) {
          if (e.message === "Stream interrupted") throw e;
          log.fallback = true;
        }
      }
      if (!result) fail(503, "All providers unavailable");
      const u = result.usage;
      log.tokens += u.total_tokens;
      log.cost += price(p, u.prompt_tokens, u.completion_tokens);
      if (result.streamed) return result;
      const message = result.choices[0].message;
      if (check) {
        let valid = false;
        try {
          valid = check(JSON.parse(message.content));
        } catch {}
        if (!valid) {
          if (repair) fail(422, "Schema validation failed after repair");
          log.repaired = true;
          body.messages.push(
            { role: "assistant", content: redact(message.content || "") },
            {
              role: "user",
              content:
                "Correct the last response to match the requested JSON schema exactly.",
            },
          );
          continue;
        }
      }
      const response = { ...base, model: p.model, ...result };
      if (memo && result.choices[0].finish_reason === "stop" && !log.fallback)
        background(memo.save(response, p.name));
      return response;
    }
  } catch (e) {
    log.status = e.status || 500;
    throw e;
  } finally {
    try {
      if (held)
        await edit(k, null, (t) => {
          delete t.holds[id];
          t.spent += log.cost;
          t.tokens += log.tokens;
        });
    } finally {
      log.ms = Date.now() - start;
      trace(log);
    }
  }
}
