#!/usr/bin/env node
// Small local server for the web app: static files plus three pass-through routes (see server/routes.mjs).
//   /cg/*          CoinGecko API (adds COINGECKO_DEMO_API_KEY when set; short cache)
//   /rpc/mainnet   Solana RPC for trading reads (the public mainnet endpoint refuses browser origins)
//   /rpc/registry  Solana RPC where baskets are published and listed (default: devnet)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { coingecko, rpc, baskets, config, registryLabel } from "./server/routes.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 8790);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml" };
const STATIC = [["/lib/", join(ROOT, "lib")], ["/vendor/web3.js", join(ROOT, "node_modules/@solana/web3.js/lib/index.iife.min.js")], ["/", join(ROOT, "web")]];

const send = (res, status, body, type = "application/json") => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
const readBody = (req) => new Promise((ok, bad) => { let d = ""; req.on("data", (c) => { d += c; if (d.length > 1e6) { bad(new Error("too large")); req.destroy(); } }); req.on("end", () => ok(d)); req.on("error", bad); });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/cg/") && req.method === "GET") { const r = await coingecko(url.pathname.slice(3) + url.search); return send(res, r.status, r.body); }
    if (url.pathname.startsWith("/rpc/") && req.method === "POST") {
      let call;
      try { call = JSON.parse(await readBody(req)); } catch { return send(res, 400, '{"error":"bad json"}'); }
      const r = await rpc(url.pathname.slice(5), call);
      return send(res, r.status, r.body);
    }
    if (url.pathname === "/config.json") return send(res, 200, JSON.stringify(config()));
    if (url.pathname === "/registry.json") { const r = await baskets(); return send(res, r.status, r.body); }
    if (req.method !== "GET") return send(res, 405, '{"error":"method not allowed"}');
    for (const [prefix, dir] of STATIC) {
      if (!url.pathname.startsWith(prefix)) continue;
      const rel = prefix === "/vendor/web3.js" ? "" : normalize(decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html");
      if (rel.startsWith("..") || rel.includes("\0")) break;
      const file = rel ? join(dir, rel) : dir;
      try { return send(res, 200, await readFile(file), TYPES[extname(file)] || "application/octet-stream"); } catch { /* try the next root */ }
    }
    send(res, 404, '{"error":"not found"}');
  } catch (e) { send(res, 502, JSON.stringify({ error: String(e.message || e) })); }
}).listen(PORT, "127.0.0.1", () => console.log(`Agent Baskets: http://localhost:${PORT}  (registry: ${registryLabel()})`));
