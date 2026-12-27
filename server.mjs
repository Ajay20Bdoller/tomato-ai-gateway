import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import handler from "./api/index.mjs";
createServer((req, res) => {
  if (req.url !== "/") return handler(req, res);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(readFileSync("public/index.html"));
}).listen(process.env.PORT || 3000, "127.0.0.1");
