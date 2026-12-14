// The three pass-through routes, shared by the local server (server.mjs) and the serverless functions in api/.
// Only named CoinGecko routes and named RPC methods are passed through.
const CG = "https://api.coingecko.com/api/v3";
const MAINNET = () => process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const REGISTRY = () => process.env.REGISTRY_RPC_URL || "https://api.devnet.solana.com";
const READS = ["getAccountInfo", "getBalance", "getTokenAccountsByOwner", "getTokenAccountBalance", "getLatestBlockhash", "getSignaturesForAddress", "getTransaction", "getSignatureStatuses"];
const ALLOWED = { mainnet: new Set(READS), registry: new Set([...READS, "sendTransaction"]) };
import { listBaskets } from "../lib/registry.mjs";
const cgCache = new Map(), rpcCache = new Map();
let mintsCache = null, basketsCache = null;

/** Seconds a shared cache (a CDN in front of the functions) may keep a 200 answer for this CoinGecko path. */
export const cgMaxAge = (path) => (path.startsWith("/solana-mints") || path.startsWith("/coins/list") ? 6 * 3600 : 120);

/** { CoinGecko coin id: Solana mint } for every coin that exists on Solana, as JSON text. */
async function solanaMints() {
  if (mintsCache && Date.now() - mintsCache.at < 12 * 3600e3) return { status: 200, body: mintsCache.body };
  const r = await coingecko("/coins/list?include_platform=true");
  if (r.status !== 200) return r;
  const map = {};
  for (const c of JSON.parse(r.body)) if (c.platforms && c.platforms.solana) map[c.id] = c.platforms.solana;
  mintsCache = { at: Date.now(), body: JSON.stringify(map) };
  return { status: 200, body: mintsCache.body };
}

/** The basket list, read once on the server so a page load is one request and not one per basket. */
export async function baskets() {
  if (basketsCache && Date.now() - basketsCache.at < 10e3) return { status: 200, body: basketsCache.body };
  const list = await listBaskets(REGISTRY());
  basketsCache = { at: Date.now(), body: JSON.stringify(list) };
  return { status: 200, body: basketsCache.body };
}

export function config() {
  const r = REGISTRY();
  return { registryCluster: /devnet/.test(r) ? "devnet" : /mainnet/.test(r) ? "mainnet" : "custom", coingeckoKey: !!process.env.COINGECKO_DEMO_API_KEY };
}
export const registryLabel = () => REGISTRY().replace(/\/\/[^/]*@/, "//");

/** path like "/coins/markets?vs_currency=usd&category=pump-fun". Returns { status, body } with body as text. */
export async function coingecko(path) {
  if (path === "/solana-mints") return solanaMints();
  if (!/^\/coins\/(markets|list|categories)(\?|$)/.test(path)) return { status: 403, body: '{"error":"route not allowed"}' };
  const ttl = path.startsWith("/coins/list") ? 12 * 3600e3 : 120e3;
  const hit = cgCache.get(path);
  if (hit && Date.now() - hit.at < ttl) return { status: 200, body: hit.body };
  const headers = { accept: "application/json", "user-agent": "agent-baskets" };
  if (process.env.COINGECKO_DEMO_API_KEY) headers["x-cg-demo-api-key"] = process.env.COINGECKO_DEMO_API_KEY;
  const r = await fetch(CG + path, { headers, signal: AbortSignal.timeout(40000) });
  const body = await r.text();
  if (r.status === 200) cgCache.set(path, { at: Date.now(), body });
  return { status: r.status, body };
}

/** which: "mainnet" | "registry"; call: one JSON-RPC request object. Returns { status, body } with body as text. */
export async function rpc(which, call) {
  if (!ALLOWED[which]) return { status: 404, body: '{"error":"unknown rpc route"}' };
  if (!call || Array.isArray(call) || typeof call !== "object" || !ALLOWED[which].has(call.method))
    return { status: 403, body: JSON.stringify({ jsonrpc: "2.0", id: call?.id ?? null, error: { code: -32601, message: `method not allowed here: ${call?.method}` } }) };
  // A confirmed transaction never changes, and the basket list changes rarely: keep both so page loads do not hit RPC rate limits.
  const key = which + JSON.stringify([call.method, call.params]);
  const ttl = call.method === "getTransaction" ? Infinity : call.method === "getSignaturesForAddress" ? 8e3 : 0;
  const hit = ttl && rpcCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return { status: 200, body: JSON.stringify({ ...hit.body, id: call.id }) };
  const r = await fetch(which === "mainnet" ? MAINNET() : REGISTRY(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call), signal: AbortSignal.timeout(30000) });
  const body = await r.text();
  if (ttl && r.status === 200) {
    try { const parsed = JSON.parse(body); if (parsed.result) { rpcCache.set(key, { at: Date.now(), body: parsed }); if (rpcCache.size > 5000) rpcCache.delete(rpcCache.keys().next().value); } } catch { /* pass through */ }
  }
  return { status: r.status, body };
}
