// Copying a basket: the copier buys (or sells) each token from their own wallet through Jupiter and holds the tokens directly.
// Nothing is pooled and nothing is held for them. The basket's creator is paid by a Jupiter platform fee on each swap.
import { PublicKey } from "@solana/web3.js";
import { USDC } from "./engine.mjs";
import { MAINNET_RPC } from "./registry.mjs";

const JUP = "https://lite-api.jup.ag/swap/v1";
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function usdcAccountOf(owner) {
  return PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), TOKEN_PROGRAM.toBuffer(), new PublicKey(USDC).toBuffer()], ATA_PROGRAM)[0];
}

async function rpc(url, method, params) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "agent-baskets" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

async function jup(path, init) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(JUP + path, { ...init, signal: AbortSignal.timeout(40000) });
    if (res.status === 429 || res.status >= 500) { await sleep(3000 * (i + 1)); continue; }
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  return { status: null, body: null };
}

/** The creator's fee account, or null when it does not exist yet (then copies carry no fee; nobody pays to create it). */
export async function creatorFeeAccount(rule, url = MAINNET_RPC) {
  if (!rule.feeBps) return null;
  const ata = usdcAccountOf(rule.creator);
  const info = await rpc(url, "getAccountInfo", [ata.toBase58(), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
  return info.value ? ata.toBase58() : null;
}

async function swapTx({ inputMint, outputMint, amountRaw, user, feeBps, feeAccount }) {
  const fee = feeAccount && feeBps ? `&platformFeeBps=${feeBps}` : "";
  const q = await jup(`/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=300${fee}`, { headers: { accept: "application/json" } });
  await sleep(1100);
  if (q.status !== 200 || !q.body?.outAmount) return { status: q.body?.errorCode || "no quote" };
  const body = { quoteResponse: q.body, userPublicKey: user, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: false };
  if (fee) body.feeAccount = feeAccount;
  const s = await jup("/swap", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  await sleep(1100);
  if (s.status !== 200 || !s.body?.swapTransaction) return { status: s.body?.error || s.body?.errorCode || "swap build failed" };
  return { transaction: s.body.swapTransaction, inAmount: q.body.inAmount, outAmount: q.body.outAmount };
}

/**
 * Unsigned transactions that buy a resolved basket with `usd` USDC split equally. One transaction per token,
 * so a token that fails does not undo the others. The copier signs each with their own wallet.
 */
export async function buildBuyTransactions(resolved, user, usd, url = MAINNET_RPC) {
  new PublicKey(user);
  if (!(usd >= resolved.tokens.length)) throw new Error("amount too small: at least $1 per token");
  const feeAccount = await creatorFeeAccount(resolved.rule, url);
  const per = Math.floor((usd / resolved.tokens.length) * 1e6);
  const steps = [];
  for (const t of resolved.tokens) {
    const r = await swapTx({ inputMint: USDC, outputMint: t.mint, amountRaw: String(per), user, feeBps: resolved.rule.feeBps, feeAccount });
    steps.push({ symbol: t.symbol, mint: t.mint, spendUsd: per / 1e6, ...r });
  }
  // The position is what this purchase is expected to deliver. Selling later takes a position, so it never touches
  // tokens the wallet got some other way, and still sells tokens that have since left the rule.
  const position = steps.filter((x) => x.outAmount).map((x) => ({ symbol: x.symbol, mint: x.mint, amountRaw: x.outAmount }));
  return { user, usd, creatorFee: feeAccount ? { bps: resolved.rule.feeBps, account: feeAccount } : null,
    note: feeAccount || !resolved.rule.feeBps ? undefined : "The creator has no USDC account yet, so these swaps carry no creator fee.", steps, position,
    positionNote: "Expected amounts from the quotes. After the swaps confirm, the amounts actually received are in the transactions; keep those as the position." };
}

/** How much of each mint `user` holds right now (raw amounts as strings). */
export async function balances(mintList, user, url = MAINNET_RPC) {
  const out = {};
  for (const mint of mintList) {
    const r = await rpc(url, "getTokenAccountsByOwner", [user, { mint }, { encoding: "jsonParsed" }]);
    out[mint] = r.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n).toString();
  }
  return out;
}

/**
 * Unsigned transactions that sell a POSITION ([{mint, amountRaw, symbol?}], as returned by a buy) back to USDC.
 * Each amount is capped at what the wallet holds now. Nothing outside the position is sold.
 */
export async function buildSellTransactions(rule, position, user, url = MAINNET_RPC) {
  new PublicKey(user);
  if (!Array.isArray(position) || !position.length) throw new Error("position is empty: pass the mints and raw amounts bought through the basket");
  for (const p of position) { new PublicKey(p.mint); if (!/^[0-9]+$/.test(String(p.amountRaw))) throw new Error("position amounts must be raw integer strings"); }
  const feeAccount = await creatorFeeAccount(rule, url);
  const held = await balances(position.map((p) => p.mint), user, url);
  const steps = [];
  for (const p of position) {
    const want = BigInt(p.amountRaw), have = BigInt(held[p.mint] || "0");
    const amount = want < have ? want : have;
    if (amount === 0n) { steps.push({ symbol: p.symbol, mint: p.mint, status: "nothing held" }); continue; }
    const r = await swapTx({ inputMint: p.mint, outputMint: USDC, amountRaw: amount.toString(), user, feeBps: rule.feeBps, feeAccount });
    steps.push({ symbol: p.symbol, mint: p.mint, sellRaw: amount.toString(), cappedByBalance: amount < want || undefined, ...r, receiveUsd: r.outAmount ? Number(r.outAmount) / 1e6 : undefined });
  }
  return { user, creatorFee: feeAccount ? { bps: rule.feeBps, account: feeAccount } : null, steps };
}
