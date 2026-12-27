import { traces } from "./state.mjs";
// Stateless Streamable HTTP, JSON response mode.
export async function mcp({ method, id, params }) {
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize")
    return reply({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "tomato", version: "1.0.0" },
    });
  if (method === "ping") return reply({});
  if (method === "tools/list")
    return reply({
      tools: [
        {
          name: "team_spend",
          description:
            "Rank team spend in INR for a UTC day, default yesterday. Limited to retained traces.",
          inputSchema: {
            type: "object",
            properties: { day: { type: "string", description: "YYYY-MM-DD" } },
          },
        },
      ],
    });
  if (method === "tools/call" && params?.name === "team_spend") {
    const day =
      params.arguments?.day ||
      new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const events = await traces();
    const totals = new Map();
    for (const x of events)
      if (x.team && new Date(x.at).toISOString().slice(0, 10) === day)
        totals.set(x.team, (totals.get(x.team) || 0) + x.cost);
    const teams = [...totals]
      .sort((a, b) => b[1] - a[1])
      .map(([team, inr]) => ({ team, inr }));
    return reply({
      content: [
        {
          type: "text",
          text: JSON.stringify({ day, teams, retained: events.length }),
        },
      ],
    });
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "Unknown method" },
  };
}
