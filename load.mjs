import { create } from "./state.mjs";
import { createServer } from "node:http";
import handler from "./api/index.mjs";
import { providers } from "./providers.mjs";
if (
  providers[0].key ||
  process.env.BLOB_READ_WRITE_TOKEN ||
  process.env.UPSTASH_REDIS_REST_URL
)
  throw Error("Use local simulator only");
const server = createServer(handler);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { api_key } = await create();
const times = await Promise.all(
  Array.from({ length: 50 }, async () => {
    const start = performance.now();
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + "/v1/chat/completions",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + api_key },
        body: JSON.stringify({
          stream: true,
          messages: [{ role: "user", content: "hello" }],
        }),
      },
    );
    if (!(await response.text()).includes("[DONE]"))
      throw Error("stream failed");
    return performance.now() - start;
  }),
);
console.log("50 concurrent p95 ms", times.sort((a, b) => a - b)[47]);
server.close();
