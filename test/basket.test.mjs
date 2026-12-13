import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { describeRule, validateRule, encodeRule, decodeRule, selectCandidates, fitLine, basketCost, maxSizeForCost, totalLoss, marketCapForTotal, resolve } from "../lib/basket.mjs";

const W = Keypair.generate().publicKey.toBase58(); // a throwaway address
const rule = { name: "Pump mid caps", category: "pump-fun", ranks: [3, 8], count: 3, sort: "volume", feeBps: 50, creator: W };
const members = Array.from({ length: 10 }, (_, i) => ({ id: "c" + i, symbol: "T" + i, name: "Tok" + i, price: 1, marketCap: 1000 - i * 10, volume24h: i * 100, change24h: i }));
const mints = Object.fromEntries(members.map((m) => [m.id, "Mint" + m.id]));
delete mints.c5; // not on Solana

test("a rule survives the memo round trip, including the RPC length prefix", () => {
  const full = { ...rule, minVolume: 5e5, maxCostBps: 300, refUsd: 250 };
  assert.deepEqual(decodeRule("[123] " + encodeRule(full)), full);
  assert.deepEqual(decodeRule(encodeRule(rule)), rule);
});

test("memos that are not baskets, or hold a broken rule, decode to null", () => {
  assert.equal(decodeRule("[20] hello"), null);
  assert.equal(decodeRule("basket:v0:{not json"), null);
  assert.equal(decodeRule('basket:v0:{"n":"x","c":"pump-fun","r":[1,2],"k":9,"s":"mcap","f":0,"w":"' + W + '"}'), null);
  assert.equal(decodeRule(null), null);
});

test("validation rejects out-of-range fields", () => {
  for (const bad of [{ count: 1 }, { count: 11 }, { ranks: [5, 2] }, { ranks: [1, 300] }, { sort: "hype" }, { feeBps: 101 }, { creator: "nope" }, { name: "" }, { category: "Bad Id" }, { maxCostBps: 5 }])
    assert.throws(() => validateRule({ ...rule, ...bad }), /invalid basket rule/, JSON.stringify(bad));
});

test("candidates: ranks count only tokens with a Solana mint, then filter and sort", () => {
  // ranked (mint present): c0..c4, c6..c9 -> ranks 1..9; ranks 3..8 = c2,c3,c4,c6,c7,c8; by volume desc
  assert.deepEqual(selectCandidates(rule, members, mints).map((m) => m.id), ["c8", "c7", "c6", "c4", "c3", "c2"]);
  assert.deepEqual(selectCandidates({ ...rule, minVolume: 650 }, members, mints).map((m) => m.id), ["c8", "c7"]);
  assert.deepEqual(selectCandidates({ ...rule, sort: "mcap" }, members, mints).map((m) => m.id)[0], "c2");
});

test("cost line, basket cost and the size limit agree with each other", () => {
  const line = fitLine([{ usd: 50, back: 49.5, cost: 0.01 }, { usd: 800, back: 760, cost: 0.05 }]);
  assert.ok(Math.abs(line.b - 0.04 / 750) < 1e-12);
  assert.ok(Math.abs(line.a + line.b * 800 - 0.05) < 1e-12);
  assert.equal(fitLine([{ usd: 50, cost: 0.01 }, { usd: 800, status: "no sell route" }]), null);
  const tokens = [{ line }, { line: { a: 0.005, b: 0.00001 } }];
  const max = maxSizeForCost(tokens, 300);
  assert.ok(Math.abs(basketCost(tokens, max) - 0.03) < 1e-9);
  assert.equal(maxSizeForCost([{ line: { a: 0.04, b: 0.0001 } }], 300), 0);
  assert.equal(maxSizeForCost([{ line: { a: 0.01, b: 0 } }], 300), Infinity);
});

test("resolve fills the basket, replacing tokens that cannot be sold or cost too much", async () => {
  const curve = async (mint, sizes) => {
    if (mint === "Mintc8") return sizes.map((usd) => ({ usd, status: "no sell route" }));
    const c = mint === "Mintc7" ? 0.2 : 0.01;
    return sizes.map((usd) => ({ usd, back: usd * (1 - c), cost: c }));
  };
  const out = await resolve({ ...rule, maxCostBps: 300 }, { members, mints, curve });
  assert.deepEqual(out.tokens.map((t) => t.id), ["c6", "c4", "c3"]);
  assert.deepEqual(out.dropped.map((d) => d.symbol), ["T8", "T7"]);
  assert.match(out.dropped[0].why, /no sell route/);
  assert.match(out.dropped[1].why, /20\.0%/);
  assert.equal(out.complete, true);
  const short = await resolve({ ...rule, minVolume: 650 }, { members, mints, curve });
  assert.equal(short.complete, false);
});

test("the creator fee is charged on the way in and on the way out", () => {
  assert.ok(Math.abs(totalLoss(0.02, 0) - 0.02) < 1e-12);
  assert.ok(Math.abs(totalLoss(0.005, 100) - (1 - 0.99 * 0.995 * 0.99)) < 1e-12); // 0.5% market + 1% fee twice = about 2.48%
  assert.ok(totalLoss(0.005, 100) > 0.0247 && totalLoss(0.005, 100) < 0.0249);
  // the market allowance that makes the total equal the cap, and back again
  for (const [cap, fee] of [[300, 50], [500, 100], [300, 0]]) assert.ok(Math.abs(totalLoss(marketCapForTotal(cap, fee) / 1e4, fee) - cap / 1e4) < 1e-12);
  assert.ok(marketCapForTotal(150, 100) < 0); // two 1% fees already exceed a 1.5% limit
});

test("the registry address is the SHA-256 of its label", async () => {
  const { createHash } = await import("node:crypto");
  const { PublicKey } = await import("@solana/web3.js");
  const { REGISTRY_ADDRESS } = await import("../lib/registry.mjs");
  assert.equal(new PublicKey(createHash("sha256").update("agent-baskets registry v0").digest()).toBase58(), REGISTRY_ADDRESS);
});

test("the optional via label round-trips, and the rule reads as a sentence", () => {
  assert.deepEqual(decodeRule(encodeRule({ ...rule, via: "mcp" })), { ...rule, via: "mcp" });
  assert.throws(() => validateRule({ ...rule, via: "Not OK" }), /via/);
  assert.equal(describeRule({ ...rule, minVolume: 500000, maxCostBps: 300 }),
    'The 3 most traded in the last 24 hours among ranks 3 to 8 of CoinGecko\'s "pump-fun" category on Solana, with at least $500,000 traded in 24 hours, leaving out any token that loses more than 3% when $100 is bought and sold straight back.');
});
