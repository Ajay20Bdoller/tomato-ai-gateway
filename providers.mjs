import { env, fail } from "./state.mjs";
const catalog = [
  [
    "groq",
    "https://api.groq.com/openai/v1",
    "openai/gpt-oss-20b",
    0.075,
    0.3,
    1,
    1,
  ],
  ["openai", "https://api.openai.com/v1", "gpt-4o-mini", 0.15, 0.6, 3, 3],
  [
    "gemini",
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "gemini-2.5-flash",
    0.3,
    2.5,
    2,
    4,
  ],
];
export const providers = catalog
  .map(([name, url, model, input, output, speed, quality]) => ({
    name,
    url,
    model,
    input,
    output,
    speed,
    quality,
    key: env[name.toUpperCase() + "_API_KEY"],
  }))
  .filter((p) => p.key);
if (providers.length === 1 && providers[0].name === "groq")
  providers.push({
    ...providers[0],
    name: "groq-large",
    model: "openai/gpt-oss-120b",
    input: 0.15,
    output: 0.6,
    quality: 3,
    speed: 2,
  });
if (!providers.length)
  for (let i = 0; i < 2; i++)
    providers.push({
      name: "demo-" + (i ? "quality" : "fast"),
      model: "sim-" + i,
      input: 1 + i,
      output: 3 + i,
      speed: 5 + i,
      quality: i - 2,
    });
export const price = (p, a, b) =>
  ((a * p.input + b * p.output) * Number(env.USD_INR || 85)) / 1e6;
export function route(model, policy) {
  return [...providers].sort(
    (a, b) =>
      Number(b.model === model) - Number(a.model === model) ||
      (policy === "fastest"
        ? a.speed - b.speed
        : policy === "cheapest"
          ? a.output - b.output
          : b.quality - a.quality),
  );
}
function simulate(body, p) {
  const last = body.messages.at(-1),
    s = last.content || "";
  const tool =
    body.tools?.find(
      (x) => x.function.name === body.tool_choice?.function?.name,
    ) || body.tools?.[0];
  let message = { role: "assistant", content: "Simulator • " + s };
  if (last.role === "tool" && !tool) message.content = s;
  else if (tool && body.tool_choice !== "none") {
    const props = tool.function.parameters?.properties || {};
    const args = Object.fromEntries(
      Object.entries(props).map(([k, v]) => [
        k,
        k === "order_id"
          ? JSON.stringify(body.messages).match(/T\d+/)?.[0] || "unknown"
          : v.type === "number"
            ? 0
            : "demo",
      ]),
    );
    message = {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_demo",
          type: "function",
          function: {
            name: tool.function.name,
            arguments: JSON.stringify(args),
          },
        },
      ],
    };
  } else if (body.response_format) {
    const props = body.response_format.json_schema?.schema.properties || {};
    message.content = JSON.stringify(
      Object.fromEntries(
        Object.entries(props).map(([k, v]) => [
          k,
          v.enum?.[0] ??
            { integer: 1, number: 1, boolean: true }[v.type] ??
            "demo",
        ]),
      ),
    );
  } else if (/^(refund|deny)/i.test(s))
    message.content = s.split(" ")[0].toUpperCase();
  else if (/(?:say|reply with|respond with)\s+["']?(\w+)/i.test(s))
    message.content = RegExp.$1;
  const a = Math.ceil(JSON.stringify(body.messages).length / 4),
    b = Math.ceil(JSON.stringify(message).length / 4);
  return {
    choices: [
      {
        index: 0,
        message,
        finish_reason: message.tool_calls ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: a, completion_tokens: b, total_tokens: a + b },
  };
}
const circuits = new Map();
export async function invoke(p, body, chaos, onChunk) {
  if (chaos === "fail-provider=" + p.name) fail(503, "Injected failure");
  const c = circuits.get(p.name) || { errors: 0, until: 0 };
  circuits.set(p.name, c);
  if (c.until > Date.now() || c.probe) fail(503, "Circuit open");
  if (c.until) c.probe = true;
  try {
    for (let i = 0; i < 2; i++) {
      let emitted = false;
      try {
        if (!p.key) return simulate(body, p);
        const streaming = !!onChunk;
        const resp = await fetch(p.url + "/chat/completions", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + p.key,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(9000),
          body: JSON.stringify({
            ...body,
            model: p.model,
            stream: streaming,
            stream_options:
              streaming && !p.name.startsWith("groq")
                ? { include_usage: true }
                : undefined,
          }),
        });
        if (!resp.ok) fail(resp.status, "Upstream rejected request");
        let data;
        if (streaming) {
          let pending = "",
            usage;
          for await (const part of resp.body.pipeThrough(
            new TextDecoderStream(),
          )) {
            const lines = (pending + part).split("\n");
            pending = lines.pop();
            for (const line of lines) {
              if (!line.startsWith("data:") || line.includes("[DONE]"))
                continue;
              const chunk = JSON.parse(line.slice(5));
              if (chunk.error) throw Error();
              usage = chunk.usage || chunk.x_groq?.usage || usage;
              emitted = true;
              onChunk(chunk);
            }
          }
          data = { usage, streamed: true };
        } else data = await resp.json();
        if (!data.usage || (!streaming && !data.choices?.[0]?.message))
          throw Error();
        c.errors = c.until = 0;
        return data;
      } catch (e) {
        if (emitted) fail(502, "Stream interrupted");
        if (e.status < 500 && e.status !== 429 && e.status !== 408) throw e;
        if (++c.errors >= 3) {
          c.until = Date.now() + 30000;
          break;
        }
        if (!i)
          await new Promise((r) => setTimeout(r, 120 + Math.random() * 80));
      }
    }
    fail(503, "Provider unavailable");
  } finally {
    c.probe = false;
  }
}
