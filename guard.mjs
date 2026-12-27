import Ajv from "ajv";
import { fail, hash, edit, read } from "./state.mjs";
export function redact(s) {
  return s
    .replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 2406))
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[EMAIL]")
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[PAN]")
    .replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, "[AADHAAR]")
    .replace(/(?:\+?\d[\s().-]*){9,14}\d/g, "[PHONE]");
}
export function clean(obj, topics) {
  return JSON.parse(
    JSON.stringify(obj, (k, v) => {
      if (typeof v !== "string") return v;
      if (topics.some((topic) => v.toLowerCase().includes(topic.toLowerCase())))
        fail(403, "Topic blocked by team policy");
      return redact(v);
    }),
  );
}
export function validator(format) {
  if (!format || format.type === "text") return;
  if (format.type === "json_object")
    return (v) => !!v && typeof v === "object" && !Array.isArray(v);
  const schema = format.json_schema?.schema;
  if (
    !schema ||
    JSON.stringify(schema).length > 4096 ||
    /"(pattern|patternProperties|\$ref)"\s*:/.test(JSON.stringify(schema))
  )
    fail(400, "Unsupported JSON schema");
  try {
    return new Ajv({ strict: false }).compile(schema);
  } catch {
    fail(400, "Invalid JSON schema");
  }
}
// Sparse concept embeddings with a conservative ordered intent check.
const synonyms = {
  reimburse: "refund",
  reimbursement: "refund",
  refunds: "refund",
  purchase: "order",
  purchases: "order",
  orders: "order",
  delivery: "shipping",
  cost: "price",
  hi: "hello",
  hey: "hello",
  cancelled: "canceled",
  locate: "track",
};
export function embed(s) {
  const terms = (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter((t) => !["please", "kindly"].includes(t))
    .map((t) => (Object.hasOwn(synonyms, t) ? synonyms[t] : t));
  const v = Object.create(null);
  for (const term of terms) v[term] = (v[term] || 0) + 1;
  const norm = Math.hypot(...Object.values(v));
  return {
    v: Object.entries(v).map(([k, x]) => [k, x / norm]),
    intent: terms.join(" "),
  };
}
export async function cache(t, b) {
  if (
    !t.ttl ||
    b.messages.length !== 1 ||
    b.messages[0].role !== "user" ||
    b.tools ||
    b.stream ||
    b.response_format ||
    b.temperature > 0 ||
    b.n > 1
  )
    return;
  const s = b.messages[0].content;
  if (
    typeof s !== "string" ||
    s.length > 500 ||
    /[\d\[\]{}=+*/<>-]|today|now|current|latest|time|weather|translate|repeat|say |quote|exact/i.test(
      s,
    )
  )
    return;
  const { v, intent } = embed(s);
  if (!intent) return;
  const key =
    "cache:" +
    t.id +
    ":" +
    hash(JSON.stringify({ ...b, messages: [], policy: t.policy }));
  const list = await read(key, []);
  const hit = list.find((x) => {
    if (x.expires < Date.now() || x.intent !== intent) return false;
    const vector = new Map(x.v);
    return (
      v.reduce((sum, [k, w]) => sum + w * (vector.get(k) || 0), 0) + 1e-9 >=
      t.threshold
    );
  });
  return {
    hit,
    save: (result, provider) =>
      edit(key, [], (a) => {
        a.unshift({
          v,
          intent,
          result,
          provider,
          expires: Date.now() + 1000 * t.ttl,
        });
        a.splice(48);
      }),
  };
}
