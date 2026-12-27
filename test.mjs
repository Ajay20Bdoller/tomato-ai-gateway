import { test } from "node:test";
import assert from "node:assert/strict";
import { create, traces } from "./state.mjs";
import { chat } from "./gateway.mjs";
import { agent } from "./jobs.mjs";
import { redact, validator } from "./guard.mjs";
import { providers } from "./providers.mjs";
const ask = (k, content = "hello", chaos) =>
  chat(k, { model: "auto", messages: [{ role: "user", content }] }, chaos);
const team = async (opts) => (await create(opts)).api_key;
test("PII, including Hindi digits", () => {
  assert.equal(
    redact("9876543210 abc@test.com ABCDE1234K १२३४ ५६७८ ९०१२"),
    "[PHONE] [EMAIL] [PAN] [AADHAAR]",
  );
});
test("auth, budget and blocked topics", async () => {
  await assert.rejects(ask("invalid"), { status: 401 });
  await assert.rejects(ask(await team({ budget_inr: 0 })), { status: 429 });
  await assert.rejects(ask(await team({ blocked_topics: ["hello"] })), {
    status: 403,
  });
});
test("schema validation", () => {
  const check = validator({
    json_schema: { schema: { type: "object", required: ["ok"] } },
  });
  assert.equal(check({}), false);
  assert.equal(check({ ok: true }), true);
});
test(
  "fallback, semantic hit, tenant isolation, rpm and tools",
  { skip: !!providers[0].key },
  async () => {
    const k = await team({ rpm: 3 });
    const r = await ask(k, "hello", "fail-provider=demo-fast");
    assert.equal(r.model, "sim-1");
    await ask(k);
    assert.equal((await ask(k, "Hi")).usage.total_tokens, 0);
    await assert.rejects(ask(k), { status: 429 });
    assert.ok((await ask(await team(), "Hi")).usage.total_tokens > 0);
    assert.equal((await agent(await team(), "T101")).steps.length, 2);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok((await traces()).some((t) => t.fallback));
  },
);
