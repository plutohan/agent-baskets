// A basket is a RULE, not a token list. The rule is a small JSON object that fits in one Solana memo.
// Anyone (a person or an AI agent) can publish one; anyone can resolve it against live CoinGecko data and copy it.
import { costCurve } from "./engine.mjs";

export const MEMO_PREFIX = "basket:v0:";
export const SORTS = ["mcap", "volume", "gain"];
export const SAMPLE_SIZES = [50, 800]; // USD per token; cost between and near these is a straight line (measured)
const MAX_MEMO_BYTES = 500;

/**
 * Rule fields:
 *   name     display name, up to 32 characters
 *   category CoinGecko category id, for example "pump-fun"
 *   ranks    [from, to], 1-based market-cap ranks inside the category (first 250 members)
 *   count    how many tokens the basket holds, 2 to 10
 *   sort     which members to prefer inside the rank range: "mcap" | "volume" | "gain" (24h)
 *   minVolume  optional, minimum 24h volume in USD
 *   maxCostBps optional, drop tokens whose buy-and-sell-back cost at refUsd per token is above this
 *   refUsd   optional, the per-token size used by maxCostBps (default 100)
 *   feeBps   creator fee on copies, 0 to 100
 *   creator  Solana address that published the rule and receives the fee
 *   via      optional, self-declared label of what published it, for example "web" or "mcp" (not verified)
 */
export function validateRule(r) {
  const err = (m) => { throw new Error("invalid basket rule: " + m); };
  if (!r || typeof r !== "object") err("not an object");
  if (typeof r.name !== "string" || !r.name.trim() || r.name.length > 32) err("name must be 1 to 32 characters");
  if (typeof r.category !== "string" || !/^[a-z0-9-]{2,64}$/.test(r.category)) err("category must be a CoinGecko category id");
  if (!Array.isArray(r.ranks) || r.ranks.length !== 2 || !r.ranks.every(Number.isInteger) || r.ranks[0] < 1 || r.ranks[1] > 250 || r.ranks[0] > r.ranks[1]) err("ranks must be [from, to] within 1 to 250");
  if (!Number.isInteger(r.count) || r.count < 2 || r.count > 10) err("count must be 2 to 10");
  if (r.ranks[1] - r.ranks[0] + 1 < r.count) err("the rank range holds fewer tokens than count");
  if (!SORTS.includes(r.sort)) err("sort must be one of " + SORTS.join(", "));
  if (r.minVolume != null && !(Number.isFinite(r.minVolume) && r.minVolume >= 0)) err("minVolume must be a non-negative number");
  if (r.maxCostBps != null && !(Number.isInteger(r.maxCostBps) && r.maxCostBps >= 10 && r.maxCostBps <= 5000)) err("maxCostBps must be 10 to 5000");
  if (r.refUsd != null && !(Number.isFinite(r.refUsd) && r.refUsd >= 10 && r.refUsd <= 5000)) err("refUsd must be 10 to 5000");
  if (!Number.isInteger(r.feeBps) || r.feeBps < 0 || r.feeBps > 100) err("feeBps must be 0 to 100");
  if (typeof r.creator !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.creator)) err("creator must be a Solana address");
  if (r.via != null && !(typeof r.via === "string" && /^[a-z0-9-]{1,16}$/.test(r.via))) err("via must be 1 to 16 lowercase letters, digits or dashes");
  return r;
}

/** Rule -> memo text. Short keys keep it inside one memo. */
export function encodeRule(rule) {
  const r = validateRule(rule);
  const o = { n: r.name.trim(), c: r.category, r: r.ranks, k: r.count, s: r.sort, f: r.feeBps, w: r.creator };
  if (r.minVolume != null) o.v = r.minVolume;
  if (r.maxCostBps != null) o.x = r.maxCostBps;
  if (r.refUsd != null) o.u = r.refUsd;
  if (r.via != null) o.a = r.via;
  const text = MEMO_PREFIX + JSON.stringify(o);
  if (new TextEncoder().encode(text).length > MAX_MEMO_BYTES) throw new Error("invalid basket rule: too long for one memo");
  return text;
}

/** Memo text -> rule, or null when the memo is not a valid basket rule. */
export function decodeRule(text) {
  if (typeof text !== "string") return null;
  const i = text.indexOf(MEMO_PREFIX); // RPC nodes return memos as "[length] text"
  if (i < 0) return null;
  try {
    const o = JSON.parse(text.slice(i + MEMO_PREFIX.length));
    const rule = { name: o.n, category: o.c, ranks: o.r, count: o.k, sort: o.s, feeBps: o.f, creator: o.w };
    if (o.v != null) rule.minVolume = o.v;
    if (o.x != null) rule.maxCostBps = o.x;
    if (o.u != null) rule.refUsd = o.u;
    if (o.a != null) rule.via = o.a;
    return validateRule(rule);
  } catch { return null; }
}

/** The rule in one plain sentence. Pure. */
export function describeRule(r) {
  const pick = { mcap: "largest by market cap", volume: "most traded in the last 24 hours", gain: "biggest 24-hour gainers" }[r.sort];
  const usd = (n) => "$" + Number(n).toLocaleString("en-US");
  let s = `The ${r.count} ${pick} among ranks ${r.ranks[0]} to ${r.ranks[1]} of CoinGecko's "${r.category}" category on Solana`;
  if (r.minVolume != null) s += `, with at least ${usd(r.minVolume)} traded in 24 hours`;
  if (r.maxCostBps != null) s += `, leaving out any token that loses more than ${r.maxCostBps / 100}% when ${usd(r.refUsd ?? 100)} is bought and sold straight back`;
  return s + ".";
}

/** Pick the rule's candidates from category members (already sorted by market cap, largest first). Pure. */
export function selectCandidates(rule, members, mints) {
  const ranked = members.filter((m) => mints[m.id] && m.marketCap > 0).map((m, i) => ({ ...m, rank: i + 1, mint: mints[m.id] }));
  let pool = ranked.filter((m) => m.rank >= rule.ranks[0] && m.rank <= rule.ranks[1]);
  if (rule.minVolume != null) pool = pool.filter((m) => m.volume24h >= rule.minVolume);
  const key = { mcap: (m) => m.marketCap, volume: (m) => m.volume24h, gain: (m) => m.change24h ?? -Infinity }[rule.sort];
  return pool.sort((a, b) => key(b) - key(a));
}

/** Straight line through the two sampled sizes: cost(usd) = a + b * usd. Null when a sample is missing. Pure. */
export function fitLine(points) {
  const ok = points.filter((p) => p.cost != null).sort((a, b) => a.usd - b.usd);
  if (ok.length < 2) return null;
  const [lo, hi] = [ok[0], ok[ok.length - 1]];
  const b = Math.max(0, (hi.cost - lo.cost) / (hi.usd - lo.usd));
  return { a: Math.max(0, lo.cost - b * lo.usd), b };
}

/** Basket cost (fraction lost on buying and selling straight back) for a total of `usd`, split equally. Pure. */
export function basketCost(tokens, usd) {
  const per = usd / tokens.length;
  return tokens.reduce((s, t) => s + t.line.a + t.line.b * per, 0) / tokens.length;
}

/**
 * What a copier really loses on buying and selling straight back: the creator fee is taken from the USDC going in
 * and again from the USDC coming out, around the market's own round-trip cost. Pure.
 */
export function totalLoss(marketCost, feeBps = 0) {
  const f = feeBps / 1e4;
  return 1 - (1 - f) * (1 - marketCost) * (1 - f);
}

/** The market cost (in bps) that, together with the fee on both trades, gives a total loss of `capBps`. Can be negative. Pure. */
export function marketCapForTotal(capBps, feeBps = 0) {
  const f = feeBps / 1e4;
  return (1 - (1 - capBps / 1e4) / ((1 - f) * (1 - f))) * 1e4;
}

/** Largest total (USD) whose round-trip cost stays at or under `capBps`. 0 when even a tiny size is over. Pure. */
export function maxSizeForCost(tokens, capBps) {
  const cap = capBps / 1e4, k = tokens.length;
  const a = tokens.reduce((s, t) => s + t.line.a, 0) / k, b = tokens.reduce((s, t) => s + t.line.b, 0) / k;
  if (a >= cap) return 0;
  if (b <= 0) return Infinity;
  return (k * (cap - a)) / b;
}

/**
 * Resolve a rule against live data: which tokens it holds now and what each really costs to enter and exit.
 * deps = { members, mints, curve } lets tests and servers pass cached data; curve(mint, sizes) defaults to live Jupiter quotes.
 */
export async function resolve(rule, deps) {
  validateRule(rule);
  const curve = deps.curve || costCurve;
  const candidates = selectCandidates(rule, deps.members, deps.mints);
  const tokens = [], dropped = [];
  const limit = Math.min(candidates.length, rule.count + 5); // bounded work: at most 5 replacements
  for (let i = 0; i < limit && tokens.length < rule.count; i++) {
    const m = candidates[i];
    const points = await curve(m.mint, SAMPLE_SIZES);
    const line = fitLine(points);
    if (!line) { dropped.push({ symbol: m.symbol, mint: m.mint, why: points.find((p) => p.status)?.status || "no quote" }); continue; }
    const ref = rule.refUsd ?? 100;
    if (rule.maxCostBps != null && line.a + line.b * ref > rule.maxCostBps / 1e4) {
      dropped.push({ symbol: m.symbol, mint: m.mint, why: `costs ${((line.a + line.b * ref) * 100).toFixed(1)}% to buy and sell back at $${ref}` }); continue;
    }
    tokens.push({ id: m.id, symbol: m.symbol, name: m.name, mint: m.mint, rank: m.rank, price: m.price, marketCap: m.marketCap, volume24h: m.volume24h, change24h: m.change24h, line, points });
  }
  return { rule, tokens, dropped, complete: tokens.length === rule.count, resolvedAt: new Date().toISOString() };
}
