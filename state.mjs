import { Redis } from "@upstash/redis";
import { get, put } from "@vercel/blob";
import { randomUUID, createHash } from "node:crypto";
import { waitUntil } from "@vercel/functions";
export const env = process.env;
export const hash = (s) => createHash("sha256").update(s).digest("hex");
const redis = env.UPSTASH_REDIS_REST_URL
  ? new Redis({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
      automaticDeserialization: false,
    })
  : null;
const blob = !redis && !!env.BLOB_READ_WRITE_TOKEN;
export const storage = redis
  ? "Redis"
  : blob
    ? "Private Blob"
    : "Instance memory";
async function snapshot(k) {
  const r = await get(hash(k) + ".json", {
    access: "private",
    useCache: false,
  });
  return r
    ? { raw: await new Response(r.stream).text(), etag: r.blob.etag }
    : {};
}
const memory = new Map();
export async function read(k, init = null) {
  const raw = blob
    ? (await snapshot(k)).raw
    : redis
      ? await redis.get(k)
      : memory.get(k);
  return raw ? JSON.parse(raw) : structuredClone(init);
}
// Atomic mutation of one partition. Retry only on concurrent modification.
export async function edit(k, init, change) {
  for (let i = 0; i < 80; i++) {
    const { raw, etag } = blob
      ? await snapshot(k)
      : { raw: redis ? await redis.get(k) : memory.get(k) };
    const data = raw ? JSON.parse(raw) : structuredClone(init);
    const value = change(data);
    const next = JSON.stringify(data);
    if (blob) {
      if (raw === next) return value;
      try {
        await put(hash(k) + ".json", next, {
          access: "private",
          addRandomSuffix: false,
          allowOverwrite: !!etag,
          ifMatch: etag,
          contentType: "application/json",
        });
        return value;
      } catch (e) {
        if (
          i > 10 ||
          !/precondition|already exists|etag|condition failed/i.test(
            e.name + " " + e.message,
          )
        )
          throw e;
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 100));
        continue;
      }
    }
    if (!redis) {
      memory.set(k, next);
      return value;
    }
    if (
      await redis.eval(
        "if (redis.call('get',KEYS[1]) or '') == ARGV[1] then redis.call('set',KEYS[1],ARGV[2]); return 1 end return 0",
        [k],
        [raw || "", next],
      )
    )
      return value;
    await new Promise((r) => setTimeout(r, Math.random() * 20));
  }
  fail(503, "Store busy");
}
export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
export const keyId = (key) => "key:" + hash(key);
export async function create(opts = {}, key = "tm_" + randomUUID()) {
  const id = hash(key).slice(0, 12);
  const team = {
    id,
    name: "Team " + id.slice(0, 4),
    rpm: 60,
    budget_inr: 10,
    token_budget: 100000,
    policy: "cheapest",
    blocked_topics: [],
    ttl: 300,
    threshold: 0.93,
    spent: 0,
    tokens: 0,
    times: [],
    holds: {},
  };
  configure(team, opts);
  await edit(keyId(key), team, () => {});
  await edit("teams", {}, (index) => {
    index[id] = keyId(key);
  });
  return { api_key: key, id };
}
export function configure(t, o) {
  for (const k of ["rpm", "budget_inr", "token_budget", "threshold", "ttl"]) {
    if (o[k] !== undefined) {
      if (!Number.isFinite(o[k]) || o[k] < 0 || (k === "threshold" && o[k] > 1))
        fail(400, "Invalid " + k);
      t[k] = o[k];
    }
  }
  if (o.policy !== undefined) {
    if (!["cheapest", "fastest", "quality", "best_quality"].includes(o.policy))
      fail(400, "Invalid policy");
    t.policy = o.policy;
  }
  if (o.blocked_topics !== undefined) {
    if (
      !Array.isArray(o.blocked_topics) ||
      o.blocked_topics.some((x) => typeof x !== "string" || !x.trim())
    )
      fail(400, "Invalid topics");
    t.blocked_topics = o.blocked_topics;
  }
  if (typeof o.name === "string") t.name = o.name.slice(0, 40);
  return t;
}
export function background(p) {
  const safe = p.catch(() => console.error("Worker failed"));
  if (env.VERCEL) waitUntil(safe);
}
const queue = [];
let draining;
export function trace(event) {
  // Keep each Blob flush in the originating request's waitUntil context.
  if (blob) {
    background(Promise.resolve().then(() =>
      edit("traces", [], (a) => {
        a.unshift(event);
        a.length = Math.min(a.length, 1000);
      })
    ));
    return;
  }
  queue.push(event);
  if (!draining) {
    draining = new Promise((resolve) => setImmediate(resolve))
      .then(async () => {
        while (queue.length) {
          const batch = queue.splice(0);
          if (redis) {
            await redis.lpush("traces", ...batch.map((x) => JSON.stringify(x)));
            await redis.ltrim("traces", 0, 999);
          } else
            await edit("traces", [], (a) => {
              a.unshift(...batch.reverse());
              a.length = Math.min(a.length, 1000);
            });
        }
      })
      .finally(() => {
        draining = null;
        if (queue.length) trace(queue.pop());
      });
  }
  background(draining);
}
export async function traces() {
  return redis
    ? (await redis.lrange("traces", 0, 999)).map((x) => JSON.parse(x))
    : read("traces", []);
}
