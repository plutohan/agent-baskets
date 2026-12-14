// Exit Budget engine: CoinGecko category -> Solana basket -> real round-trip cost by position size (Jupiter quotes).
// Plain ES module with no dependencies, so the same code runs in the snapshot script and in a server route.
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "https://lite-api.jup.ag/swap/v1/quote";
const inNode = typeof process !== "undefined" && !!process.versions?.node;
// CoinGecko base URL. A page served by server.mjs sets this to "/cg" so the server can add the API key.
const settings = { cgBase: "https://api.coingecko.com/api/v3" };
export function configure(opts) { Object.assign(settings, opts); }
// Jupiter replies that mean "this amount cannot be routed now" (counted as untradable, never as a network error).
const NO_ROUTE = new Set(["NO_ROUTES_FOUND", "COULD_NOT_FIND_ANY_ROUTE", "TOKEN_NOT_TRADABLE", "ROUTE_PLAN_DOES_NOT_CONSUME_ALL_THE_AMOUNT"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cgHeaders() {
  const h = { accept: "application/json" };
  if (inNode) { // browsers may not set these; there the key is added by the server's /cg route
    h["user-agent"] = "agent-baskets";
    if (process.env.COINGECKO_DEMO_API_KEY) h["x-cg-demo-api-key"] = process.env.COINGECKO_DEMO_API_KEY;
  }
  return h;
}

async function getJson(url, headers, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(40000) });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { /* not JSON */ }
      if (res.status === 429 || res.status >= 500) { last = `http ${res.status}`; await sleep(4000 * (i + 1)); continue; }
      return { status: res.status, body };
    } catch (e) { last = String(e); await sleep(2000 * (i + 1)); }
  }
  return { status: null, body: null, error: last };
}

/** CoinGecko id -> Solana mint, for every coin CoinGecko lists on Solana. */
export async function solanaMints() {
  if (settings.mintsUrl) { // a server route that already holds the reduced map (about 440 KB, not the 3.8 MB list)
    const { status, body } = await getJson(settings.mintsUrl, {});
    if (status !== 200 || !body || typeof body !== "object") throw new Error(`Solana mint map failed (${status})`);
    return body;
  }
  const { status, body } = await getJson(`${settings.cgBase}/coins/list?include_platform=true`, cgHeaders());
  if (status !== 200 || !Array.isArray(body)) throw new Error(`CoinGecko coins/list failed (${status})`);
  const map = {};
  for (const c of body) if (c.platforms && c.platforms.solana) map[c.id] = c.platforms.solana;
  return map;
}

/** Members of a CoinGecko category, largest market cap first (first 250). */
export async function categoryMembers(category) {
  const url = `${settings.cgBase}/coins/markets?vs_currency=usd&category=${encodeURIComponent(category)}&order=market_cap_desc&per_page=250&page=1&price_change_percentage=24h`;
  const { status, body } = await getJson(url, cgHeaders());
  if (status !== 200 || !Array.isArray(body)) throw new Error(`CoinGecko coins/markets failed for ${category} (${status})`);
  return body.map((m) => ({ id: m.id, symbol: (m.symbol || "").toUpperCase(), name: m.name, price: m.current_price, marketCap: m.market_cap || 0,
    volume24h: m.total_volume || 0, change24h: m.price_change_percentage_24h, image: m.image }));
}

/** One Jupiter quote. Returns {kind: "ok", out} | {kind: "noroute"} | {kind: "error"}. Amounts are raw integers as strings. */
export async function quote(inputMint, outputMint, amountRaw) {
  const url = `${JUP}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=300`;
  const { status, body } = await getJson(url, { accept: "application/json" });
  if (status === 200 && body && body.outAmount) return { kind: "ok", out: body.outAmount };
  if (body && NO_ROUTE.has(body.errorCode)) return { kind: "noroute" };
  return { kind: "error", detail: body && (body.errorCode || body.error) || status };
}

/**
 * Round trip for one token at one size: buy with `usd` USDC, then sell everything bought back to USDC at once.
 * Returns {usd, back, cost} where cost is the fraction lost (0.025 = 2.5%), or {usd, status} when it cannot be quoted.
 */
export async function roundTrip(mint, usd, gapMs = 1100) {
  const buy = await quote(USDC, mint, String(Math.round(usd * 1e6)));
  await sleep(gapMs);
  if (buy.kind !== "ok") return { usd, status: buy.kind === "noroute" ? "no buy route" : "quote error" };
  const sell = await quote(mint, USDC, buy.out);
  await sleep(gapMs);
  if (sell.kind !== "ok") return { usd, status: sell.kind === "noroute" ? "no sell route" : "quote error" };
  const back = Number(sell.out) / 1e6;
  return { usd, back, cost: 1 - back / usd };
}

/** Cost curve of one token over several sizes. */
export async function costCurve(mint, sizes) {
  const points = [];
  for (const usd of sizes) points.push(await roundTrip(mint, usd));
  return points;
}
