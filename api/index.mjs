import { randomUUID } from "node:crypto";
import { mcp } from "../mcp.mjs";
import {
  create,
  edit,
  read,
  configure,
  storage,
  traces,
  fail,
  background,
  env,
} from "../state.mjs";
import { chat, registry } from "../gateway.mjs";
import { providers } from "../providers.mjs";
import { agent, evaluate, dataset, orders } from "../jobs.mjs";
import { redact } from "../guard.mjs";
const demoKey = "internal-" + (env.ADMIN_TOKEN || randomUUID());
async function internal() {
  await create(
    { name: "Refund desk", rpm: 40, budget_inr: 30, token_budget: 300000 },
    demoKey,
  );
  return demoKey;
}
export default async function handler(req, res) {
  const path = req.url.split("?")[0],
    post = req.method === "POST";
  const key = req.headers.authorization?.replace(/^Bearer /, "") || "";
  const admin = env.ADMIN_TOKEN && key === env.ADMIN_TOKEN.trim();
  res.setHeader("Cache-Control", "no-store");
  const json = (data, status = 200) => {
    res.setHeader("Content-Type", "application/json");
    res.statusCode = status;
    res.end(JSON.stringify(data));
  };
  const send = (data) => {
    if (!res.headersSent)
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.write(
      "data: " +
        (typeof data === "string" ? data : JSON.stringify(data)) +
        "\n\n",
    );
  };
  try {
    let b = req.body;
    if (!b && post) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      b = raw;
    }
    if (typeof b === "string" && b) b = JSON.parse(b);
    b = b || {};
    if (path === "/api/mcp") {
      if (!post) {
        res.statusCode = 405;
        return res.end();
      }
      if (b.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      return json(await mcp(b));
    }
    const hooks = env.EVAL_ENABLED?.trim() === "true";
    if (path === "/api/eval/providers" && hooks)
      return json({ providers: providers.map((x) => x.name) });
    if (path === "/api/eval/team" && post && (hooks || admin)) {
      if (!admin) {
        b.budget_inr = Math.min(b.budget_inr ?? 10, 10);
        b.rpm = Math.min(b.rpm ?? 60, 120);
        b.token_budget = Math.min(b.token_budget ?? 100000, 100000);
      }
      if (b.name) b.name = redact(String(b.name));
      return json(await create(b));
    }
    if (path === "/v1/chat/completions" && post) {
      const r = await chat(
        key,
        b,
        hooks ? req.headers["x-tomato-chaos"] : "",
        send,
      );
      if (!b.stream) return json(r);
      if (!r.streamed) {
        const { id, model, created, choices, usage } = r;
        const base = { id, model, created, object: "chat.completion.chunk" };
        const delta = choices[0].message;
        delta.tool_calls?.forEach((x, i) => (x.index = i));
        send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
        send({
          ...base,
          choices: [
            { index: 0, delta: {}, finish_reason: choices[0].finish_reason },
          ],
          usage,
        });
      }
      send("[DONE]");
      return res.end();
    }
    if (path === "/api/status") {
      const [events, prompt, runs, index] = await Promise.all([
        traces(),
        read("registry", registry),
        read("runs", []),
        admin ? read("teams", {}) : {},
      ]);
      const teams = await Promise.all(
        Object.values(index)
          .slice(-50)
          .map(async (k) => {
            const { holds, times, ...info } = await read(k);
            return info;
          }),
      );
      return json({
        events,
        teams,
        admin: !!admin,
        prompt,
        runs,
        dataset,
        orders,
        storage,
        models: providers.map(({ name, model }) => ({ name, model })),
      });
    }
    if (path === "/api/agent" && post)
      return json(await agent(await internal(), b.order));
    if (path === "/api/run" && post) {
      const job = randomUUID(),
        k = await internal();
      await edit("runs", [], (runs) => {
        if (runs[0]?.at > Date.now() - 60000) fail(429, "One run per minute");
        runs.unshift({ job, at: Date.now(), status: "running", rows: [] });
        runs.splice(10);
      });
      background(
        evaluate(k, job, [
          1,
          (await read("registry", registry)).versions.length,
        ]),
      );
      return json({ job }, 202);
    }
    if (!admin) fail(401, "Admin token required");
    if (path === "/api/team" && post) {
      const k = (await read("teams", {}))[b.id];
      if (typeof k !== "string") fail(404, "Unknown team");
      if (b.name) b.name = redact(b.name);
      await edit(k, null, (t) => configure(t, b));
      return json({ ok: true });
    }
    if (path === "/api/prompt" && post)
      return json(
        await edit("registry", registry, (r) => {
          if (typeof b.template === "string" && b.template.trim())
            r.versions.push(redact(b.template.slice(0, 2000)));
          if (b.live !== undefined) {
            if (!Number.isInteger(b.live) || !r.versions[b.live - 1])
              fail(400, "Unknown version");
            r.live = b.live;
          }
          return r;
        }),
      );
    fail(404, "Unknown endpoint");
  } catch (e) {
    const status = e.status || 500;
    const error = {
      error: {
        message: e.status ? e.message : "Request failed",
        type: status === 429 ? "rate_limit_error" : "gateway_error",
        code: status,
      },
    };
    if (!e.status) console.error(e.name, e.stack?.split("\n")[1]);
    if (res.headersSent) {
      send(error);
      send("[DONE]");
      return res.end();
    }
    json(error, status);
  }
}
