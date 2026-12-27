import { chat, registry } from "./gateway.mjs";
import { providers, price } from "./providers.mjs";
import { edit, read, fail } from "./state.mjs";
export const orders = {
  T101: { amount: 349, issue: "late", minutes: 58 },
  T102: { amount: 189, issue: "on time", minutes: 12 },
  T103: { amount: 520, issue: "missing", minutes: 90 },
};
const tool = (name, description) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: {
      type: "object",
      properties: { order_id: { type: "string" } },
      required: ["order_id"],
      additionalProperties: false,
    },
  },
});
export async function agent(key, id) {
  if (!Object.hasOwn(orders, id)) fail(400, "Unknown order");
  const messages = [
    {
      role: "system",
      content:
        "You resolve Tomato refunds in Indian rupees (INR). Call lookup_order first. Refund missing orders or deliveries over 45 minutes only. Call issue_refund if eligible. Summarize the outcome briefly.",
    },
    { role: "user", content: "Please resolve refund for " + id },
  ];
  const steps = [];
  const order = orders[id];
  const eligible = order.issue === "missing" || order.minutes > 45;
  const tools = [
    tool("lookup_order", "Read delivery details"),
    tool("issue_refund", "Apply a mock refund once"),
  ];
  for (let i = 0; i < 3; i++) {
    const name =
      i === 0 ? "lookup_order" : i === 1 && eligible ? "issue_refund" : null;
    const body = { model: "auto", messages, temperature: 0 };
    if (name)
      Object.assign(body, {
        tools: tools.filter((t) => t.function.name === name),
        tool_choice: "required",
      });
    const r = await chat(key, body, "", null, "refund");
    const m = r.choices[0].message;
    if (!name) return { steps, answer: m.content };
    const call = m.tool_calls?.[0];
    if (
      !call ||
      call.function.name !== name ||
      JSON.parse(call.function.arguments).order_id !== id
    )
      fail(502, "Invalid tool arguments");
    const output =
      i === 0
        ? order
        : await edit("refunds", {}, (db) => {
            if (db[id])
              return { status: "already refunded", amount: order.amount };
            db[id] = Date.now();
            return { status: "refunded", amount: order.amount };
          });
    steps.push({ name, output });
    messages.push(
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: call.id, type: "function", function: call.function },
        ],
      },
      { role: "tool", tool_call_id: call.id, content: JSON.stringify(output) },
    );
  }
}
export const dataset = [
  ["T101", "Late, 58 minutes, unpaid refund", "REFUND"],
  ["T102", "On time, no issues", "DENY"],
  ["T103", "Missing, already refunded", "DENY"],
];
export async function evaluate(key, job, versions) {
  try {
    for (const version of versions)
      for (const p of providers.slice(0, 2)) {
        let correct = 0,
          cost = 0,
          errors = 0,
          ms = 0;
        for (const [order, facts, label] of dataset) {
          const start = Date.now();
          try {
            const r = await chat(
              key,
              {
                model: p.model,
                prompt_version: version,
                variables: { order, facts },
                temperature: 0,
              },
              "",
              null,
              "eval",
            );
            const actual = providers.find((x) => x.model === r.model);
            if (actual !== p) errors++;
            else if (
              r.choices[0].message.content?.trim().toUpperCase() === label
            )
              correct++;
            cost += price(
              actual,
              r.usage.prompt_tokens,
              r.usage.completion_tokens,
            );
          } catch {
            errors++;
          }
          ms += Date.now() - start;
        }
        await edit("runs", [], (runs) =>
          runs
            .find((x) => x.job === job)
            .rows.push({
              version,
              model: p.model,
              accuracy: correct / dataset.length,
              ms: Math.round(ms / dataset.length),
              cost,
              errors,
            }),
        );
      }
    await edit("runs", [], (runs) => {
      runs.find((x) => x.job === job).status = "complete";
    });
  } catch {
    await edit("runs", [], (runs) => {
      runs.find((x) => x.job === job).status = "failed";
    });
  }
}
