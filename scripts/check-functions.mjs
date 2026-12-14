// Calls the serverless handlers in api/ with stand-in request and response objects (live CoinGecko and RPC).
// This checks the handlers' own logic. It does not prove the hosting platform's rewrites.
import cg from "../api/cg.js"; import rpc from "../api/rpc.js"; import config from "../api/config.js"; import registry from "../api/registry.js";
const run = (h, req) => new Promise((ok) => { const res = { code: 200, headers: {}, status(c) { this.code = c; return this; }, setHeader(k, v) { this.headers[k] = v; return this; }, send(b) { ok({ code: this.code, body: String(b) }); }, json(o) { ok({ code: this.code, body: JSON.stringify(o) }); } }; h(req, res); });
const a = await run(cg, { method: "GET", query: { path: ["coins", "markets"], vs_currency: "usd", category: "pump-fun", per_page: "3" } });
const b = await run(cg, { method: "GET", query: { path: "ping" } });
const c = await run(rpc, { method: "POST", query: { which: "registry" }, body: { jsonrpc: "2.0", id: 7, method: "getSignaturesForAddress", params: ["2ozJk51LeynXXCiapu1nzbwtJqUNcLXjLKDiELJc9HQX", { limit: 1, commitment: "confirmed" }] } });
const d = await run(rpc, { method: "POST", query: { which: "mainnet" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: ["x"] }) });
const e = await run(config, { method: "GET", query: {} });
const f = await run(cg, { method: "GET", query: { path: "solana-mints" } });
const g = await run(registry, { method: "GET", query: {} });
const mintCount = f.code === 200 ? Object.keys(JSON.parse(f.body)).length : 0, listed = g.code === 200 ? JSON.parse(g.body).length : 0;
console.log("mint map", f.code, mintCount, "coins,", (f.body.length / 1024).toFixed(0), "KB | basket list", g.code, listed, "baskets");
const ok = mintCount > 1000 && f.body.length < 1.5e6 && listed > 0 && a.code === 200 && JSON.parse(a.body).length === 3 && b.code === 403 && c.code === 200 && /basket:v0:/.test(c.body) && d.code === 403 && /devnet/.test(e.body);
console.log("markets", a.code, "| blocked route", b.code, "| registry read", c.code, "| blocked method", d.code, "| config", e.body);
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
