// The registry is not a program. A basket is published as one transaction signed by its creator that
//   1. names the registry address as a read-only account (so one RPC call lists every basket), and
//   2. carries the rule in a memo.
// Anyone can publish; nothing is held in custody; the chain records who published what and when.
import { web3 } from "./web3.mjs";
import { encodeRule, decodeRule } from "./basket.mjs";

export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
// A fixed address nobody holds a key for: the SHA-256 of the label "agent-baskets registry v0" (checked in the tests).
// It only tags transactions.
export const REGISTRY_ADDRESS = "2ozJk51LeynXXCiapu1nzbwtJqUNcLXjLKDiELJc9HQX";
export const REGISTRY = new web3.PublicKey(REGISTRY_ADDRESS);
export const MAINNET_RPC = "https://api.mainnet-beta.solana.com";

/** The two instructions that publish a rule: a zero-lamport self-transfer tagged with the registry, and the memo. */
export function publishInstructions(rule, payer = new web3.PublicKey(rule.creator)) {
  const memo = encodeRule(rule);
  const tag = web3.SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 0 });
  tag.keys.push({ pubkey: REGISTRY, isSigner: false, isWritable: false }); // extra read-only key, ignored by the system program
  const note = new web3.TransactionInstruction({ programId: new web3.PublicKey(MEMO_PROGRAM_ID), keys: [{ pubkey: payer, isSigner: true, isWritable: false }], data: new TextEncoder().encode(memo) });
  return { instructions: [tag, note], memo };
}

/** Unsigned publish transaction as a web3.js Transaction (for a browser wallet to sign). */
export function publishTransaction(rule, recentBlockhash) {
  const creator = new web3.PublicKey(rule.creator);
  const { instructions, memo } = publishInstructions(rule, creator);
  return { tx: new web3.Transaction({ feePayer: creator, recentBlockhash }).add(...instructions), memo };
}

/**
 * Unsigned transaction that publishes a rule, as base64. The creator signs and sends it (wallet, CLI or agent wallet).
 * Returns { transaction (base64, unsigned), memo }.
 */
export function buildPublishTransaction(rule, recentBlockhash) {
  const { tx, memo } = publishTransaction(rule, recentBlockhash);
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  return { transaction: btoa(String.fromCharCode(...bytes)), memo };
}

async function rpc(url, method, params) {
  let last;
  for (let i = 0; i < 4; i++) { // public RPC endpoints rate-limit; wait and retry
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) });
    if (res.status === 429 || res.status >= 500) { last = `${method}: the RPC endpoint answered ${res.status}`; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); continue; }
    const body = await res.json();
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result;
  }
  throw new Error(last);
}

export const latestBlockhash = async (url = MAINNET_RPC) => (await rpc(url, "getLatestBlockhash", [{ commitment: "finalized" }])).value.blockhash;
export { rpc };

/**
 * Every published basket, newest first: { id (transaction signature), rule, publishedAt, slot }.
 * A basket counts only if the transaction succeeded and its fee payer is the creator named in the rule,
 * so nobody can publish a basket in someone else's name.
 */
export async function listBaskets(url = MAINNET_RPC, { limit = 200, registry = REGISTRY_ADDRESS } = {}) {
  const sigs = await rpc(url, "getSignaturesForAddress", [String(registry), { limit, commitment: "confirmed" }]);
  const out = [];
  for (const s of sigs) {
    if (s.err) continue;
    const rule = decodeRule(s.memo);
    if (!rule) continue;
    const tx = await rpc(url, "getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
    const payer = tx?.transaction?.message?.accountKeys?.[0];
    if (payer !== rule.creator) continue;
    out.push({ id: s.signature, rule, publishedAt: s.blockTime ? new Date(s.blockTime * 1000).toISOString() : null, slot: s.slot });
  }
  return out;
}
