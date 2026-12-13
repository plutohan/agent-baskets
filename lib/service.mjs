// One place that the CLI, the MCP server and a web route all call. Adds caching so CoinGecko and Jupiter are not hammered.
import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { solanaMints, categoryMembers } from "./engine.mjs";
import { validateRule, resolve, basketCost, maxSizeForCost, totalLoss, marketCapForTotal } from "./basket.mjs";
import { listBaskets, buildPublishTransaction, latestBlockhash, MAINNET_RPC, REGISTRY_ADDRESS } from "./registry.mjs";
import { buildBuyTransactions, buildSellTransactions, creatorFeeAccount } from "./copy.mjs";

const CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", ".cache");
export const rpcUrl = () => process.env.SOLANA_RPC_URL || MAINNET_RPC;
// Where baskets are published and listed. Default: devnet, where the example baskets live and publishing costs nothing.
// Set REGISTRY_RPC_URL to a mainnet endpoint to use a mainnet registry.
export const DEVNET_RPC = "https://api.devnet.solana.com";
export const registryRpcUrl = () => process.env.REGISTRY_RPC_URL || DEVNET_RPC;
const mem = new Map();
async function cached(key, ttlMs, make) {
  const hit = mem.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await make();
  mem.set(key, { at: Date.now(), value });
  return value;
}

async function mints() {
  return cached("mints", 12 * 3600e3, async () => {
    const file = join(CACHE_DIR, "solana-mints.json");
    try { if (Date.now() - statSync(file).mtimeMs < 12 * 3600e3) return JSON.parse(readFileSync(file, "utf8")); } catch { /* no cache yet */ }
    const map = await solanaMints();
    try { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(file, JSON.stringify(map)); } catch { /* read-only disk: keep it in memory */ }
    return map;
  });
}
const members = (category) => cached("members:" + category, 5 * 60e3, () => categoryMembers(category));

const pct = (x) => Math.round(x * 1e4) / 100; // fraction -> percent with 2 decimals

/** What a basket holds now and what it really costs to get in and out, for the given totals (USD). */
export async function preview(rule, { sizes = [100, 500, 2000], capBps = 300 } = {}) {
  validateRule(rule);
  const r = await cached("resolve:" + JSON.stringify(rule), 60e3, async () => resolve(rule, { members: await members(rule.category), mints: await mints() }));
  if (!r.tokens.length) return { rule, complete: false, tokens: [], dropped: r.dropped, note: "No token in this rule can be bought and sold right now." };
  // The creator fee is charged only when the creator has a USDC account to receive it.
  const feeBps = rule.feeBps && (await cached("fee:" + rule.creator, 60e3, () => creatorFeeAccount(rule, rpcUrl()).catch(() => null))) ? rule.feeBps : 0;
  const loss = (usd) => totalLoss(basketCost(r.tokens, usd), feeBps);
  const marketCap = marketCapForTotal(capBps, feeBps);
  const max = marketCap <= 0 ? 0 : maxSizeForCost(r.tokens, marketCap);
  return {
    rule, complete: r.complete, resolvedAt: r.resolvedAt,
    tokens: r.tokens.map((t) => ({ symbol: t.symbol, name: t.name, mint: t.mint, categoryRank: t.rank, priceUsd: t.price, marketCapUsd: Math.round(t.marketCap),
      volume24hUsd: Math.round(t.volume24h), change24hPct: t.change24h == null ? null : Math.round(t.change24h * 100) / 100,
      marketRoundTripPctAt100: pct(t.line.a + t.line.b * 100), marketRoundTripPctAt1000: pct(t.line.a + t.line.b * 1000) })),
    dropped: r.dropped,
    roundTrip: sizes.map((usd) => ({ totalUsd: usd, lostPct: pct(loss(usd)), ofWhichCreatorFeePct: pct(loss(usd) - basketCost(r.tokens, usd)), youGetBackUsd: Math.round(usd * (1 - loss(usd)) * 100) / 100 })),
    sizeLimit: { maxLossPct: capBps / 100, maxTotalUsd: max === Infinity ? null : Math.floor(max), note: max === 0 ? "Even a small buy loses more than this." : max === Infinity ? "No limit found in the sampled range." : undefined },
    creatorFee: { pctPerTrade: rule.feeBps / 100, charged: feeBps > 0, note: rule.feeBps && !feeBps ? "The creator has no USDC account yet, so copies carry no fee and the losses above include none." : undefined },
    basis: "CoinGecko category data for membership; Jupiter quotes for buying with USDC and selling straight back, plus the creator fee on both trades when it is charged. Quotes are estimates at this moment, not executed trades. Sizes above $800 per token are extrapolated.",
    _feeBps: feeBps,
    _resolved: r,
  };
}

const strip = (p) => { const { _resolved, _feeBps, ...rest } = p; return rest; };

export const api = {
  registry: () => ({ address: REGISTRY_ADDRESS }),
  async listBaskets() {
    const all = await cached("list:" + registryRpcUrl(), 30e3, () => listBaskets(registryRpcUrl()));
    return all.map((b) => ({ id: b.id, name: b.rule.name, creator: b.rule.creator, publishedAt: b.publishedAt, rule: b.rule }));
  },
  async getRule(id) {
    const b = (await this.listBaskets()).find((x) => x.id === id);
    if (!b) throw new Error(`no published basket with id ${id}`);
    return b.rule;
  },
  async previewRule(rule, opts) { return strip(await preview(rule, opts)); },
  async previewBasket(id, opts) { return { id, ...strip(await preview(await this.getRule(id), opts)) }; },
  async publish(rule) {
    validateRule(rule);
    const { transaction, memo } = buildPublishTransaction(rule, await latestBlockhash(registryRpcUrl()));
    return { unsignedTransaction: transaction, encoding: "base64", memo, signer: rule.creator, registry: REGISTRY_ADDRESS,
      next: "Sign with the creator wallet and send. The transaction signature becomes the basket id." };
  },
  async buy(id, wallet, usd) {
    const p = await preview(await this.getRule(id));
    if (!p._resolved) throw new Error("this basket holds no tradable token right now");
    const plan = await buildBuyTransactions(p._resolved, wallet, usd, rpcUrl());
    return { id, ...plan, expectedLossPctIfSoldNow: pct(totalLoss(basketCost(p._resolved.tokens, usd), p._feeBps)), next: "Sign and send each transaction with the buyer wallet. Each is independent." };
  },
  async sell(id, wallet, position) {
    return { id, ...(await buildSellTransactions(await this.getRule(id), position, wallet, rpcUrl())), next: "Sign and send each transaction with the holder wallet." };
  },
};
