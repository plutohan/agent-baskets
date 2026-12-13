// The registry is not a program. A basket is published as one transaction signed by its creator that
//   1. names the registry address as a read-only account (so one RPC call lists every basket), and
//   2. carries the rule in a memo.
// Anyone can publish; nothing is held in custody; the chain records who published what and when.
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { encodeRule, decodeRule } from "./basket.mjs";

export const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
// A fixed address nobody holds a key for: the SHA-256 of a label. It only tags transactions.
export const REGISTRY = new PublicKey(createHash("sha256").update("agent-baskets registry v0").digest());
export const MAINNET_RPC = "https://api.mainnet-beta.solana.com";

/** The two instructions that publish a rule: a zero-lamport self-transfer tagged with the registry, and the memo. */
export function publishInstructions(rule, payer = new PublicKey(rule.creator)) {
  const memo = encodeRule(rule);
  const tag = SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 0 });
  tag.keys.push({ pubkey: REGISTRY, isSigner: false, isWritable: false }); // extra read-only key, ignored by the system program
  const note = new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [{ pubkey: payer, isSigner: true, isWritable: false }], data: Buffer.from(memo, "utf8") });
  return { instructions: [tag, note], memo };
}

/**
 * Unsigned transaction that publishes a rule. The creator signs and sends it (wallet, CLI or agent wallet).
 * Returns { transaction (base64, unsigned), memo }.
 */
export function buildPublishTransaction(rule, recentBlockhash) {
  const creator = new PublicKey(rule.creator);
  const { instructions, memo } = publishInstructions(rule, creator);
  const tx = new Transaction({ feePayer: creator, recentBlockhash }).add(...instructions);
  return { transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), memo };
}

async function rpc(url, method, params) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "agent-baskets" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

export const latestBlockhash = async (url = MAINNET_RPC) => (await rpc(url, "getLatestBlockhash", [{ commitment: "finalized" }])).value.blockhash;

/**
 * Every published basket, newest first: { id (transaction signature), rule, publishedAt, slot }.
 * A basket counts only if the transaction succeeded and its fee payer is the creator named in the rule,
 * so nobody can publish a basket in someone else's name.
 */
export async function listBaskets(url = MAINNET_RPC, { limit = 200, registry = REGISTRY } = {}) {
  const sigs = await rpc(url, "getSignaturesForAddress", [registry.toBase58(), { limit, commitment: "confirmed" }]);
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
