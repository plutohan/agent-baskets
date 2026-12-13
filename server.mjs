#!/usr/bin/env node
// Small local server for the web app: static files plus three pass-through routes.
//   /cg/*          CoinGecko API (adds COINGECKO_DEMO_API_KEY when set; short cache)
//   /rpc/mainnet   Solana RPC for trading reads (the public mainnet endpoint refuses browser origins)
//   /rpc/registry  Solana RPC where baskets are published and listed (default: devnet)
// Only the RPC methods the app uses are passed through.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 8790);
const MAINNET = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const REGISTRY = process.env.REGISTRY_RPC_URL || "https://api.devnet.solana.com";
const CG = "https://api.coingecko.com/api/v3";
const READS = ["getAccountInfo", "getBalance", "getTokenAccountsByOwner", "getTokenAccountBalance", "getLatestBlockhash", "getSignaturesForAddress", "getTransaction", "getSignatureStatuses"];
const ALLOWED = { mainnet: new Set(READS), registry: new Set([...READS, "sendTransaction"]) };
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml" };
const STATIC = [["/lib/", join(ROOT, "lib")], ["/vendor/web3.js", join(ROOT, "node_modules/@solana/web3.js/lib/index.iife.min.js")], ["/", join(ROOT, "web")]];
const cache = new Map(); // CoinGecko responses: url -> { at, status, body }
const rpcCache = new Map();

const send = (res, status, body, type = "application/json") => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
const readBody = (req) => new Promise((ok, bad) => { let d = ""; req.on("data", (c) => { d += c; if (d.length > 1e6) { bad(new Error("too large")); req.destroy(); } }); req.on("end", () => ok(d)); req.on("error", bad); });

async function coingecko(req, res, path) {
  if (!/^\/coins\/(markets|list|categories)(\?|$)/.test(path)) return send(res, 403, '{"error":"route not allowed"}');
  const ttl = path.startsWith("/coins/list") ? 12 * 3600e3 : 120e3;
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return send(res, hit.status, hit.body);
  const headers = { accept: "application/json", "user-agent": "agent-baskets" };
  if (process.env.COINGECKO_DEMO_API_KEY) headers["x-cg-demo-api-key"] = process.env.COINGECKO_DEMO_API_KEY;
  const r = await fetch(CG + path, { headers, signal: AbortSignal.timeout(40000) });
  const body = await r.text();
  if (r.status === 200) cache.set(path, { at: Date.now(), status: 200, body });
  send(res, r.status, body);
}

async function rpc(req, res, which) {
  let call;
  try { call = JSON.parse(await readBody(req)); } catch { return send(res, 400, '{"error":"bad json"}'); }
  if (!call || Array.isArray(call) || !ALLOWED[which].has(call.method)) return send(res, 403, JSON.stringify({ jsonrpc: "2.0", id: call?.id ?? null, error: { code: -32601, message: `method not allowed here: ${call?.method}` } }));
  // A confirmed transaction never changes, and the basket list changes rarely: keep both so page loads do not hit RPC rate limits.
  const key = which + JSON.stringify([call.method, call.params]);
  const ttl = call.method === "getTransaction" ? Infinity : call.method === "getSignaturesForAddress" ? 8e3 : 0;
  const hit = ttl && rpcCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return send(res, 200, JSON.stringify({ ...hit.body, id: call.id }));
  const r = await fetch(which === "mainnet" ? MAINNET : REGISTRY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call), signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  if (ttl && r.status === 200) { try { const body = JSON.parse(text); if (body.result) { rpcCache.set(key, { at: Date.now(), body }); if (rpcCache.size > 5000) rpcCache.delete(rpcCache.keys().next().value); } } catch { /* pass through */ } }
  send(res, r.status, text);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/cg/") && req.method === "GET") return await coingecko(req, res, url.pathname.slice(3) + url.search);
    if (url.pathname === "/rpc/mainnet" && req.method === "POST") return await rpc(req, res, "mainnet");
    if (url.pathname === "/rpc/registry" && req.method === "POST") return await rpc(req, res, "registry");
    if (url.pathname === "/config.json") return send(res, 200, JSON.stringify({ registryCluster: /devnet/.test(REGISTRY) ? "devnet" : /mainnet/.test(REGISTRY) ? "mainnet" : "custom", coingeckoKey: !!process.env.COINGECKO_DEMO_API_KEY }));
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
}).listen(PORT, "127.0.0.1", () => console.log(`Agent Baskets: http://localhost:${PORT}  (registry: ${REGISTRY.replace(/\/\/[^/]*@/, "//")})`));
