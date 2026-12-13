// End-to-end check of publish and list against a LOCAL test validator, with throwaway keys made in memory.
// Usage: node scripts/local-registry-test.mjs http://127.0.0.1:8899
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
import { buildPublishTransaction, publishInstructions, listBaskets, latestBlockhash } from "../lib/registry.mjs";
const url = process.argv[2];
if (!/127\.0\.0\.1|localhost/.test(url || "")) throw new Error("local validator only");
const conn = new Connection(url, "confirmed");
const alice = Keypair.generate(), mallory = Keypair.generate();
for (const k of [alice, mallory]) await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, LAMPORTS_PER_SOL), "confirmed");
const base = { category: "pump-fun", ranks: [20, 60], count: 5, sort: "volume", feeBps: 50, minVolume: 500000, maxCostBps: 300 };
const A = alice.publicKey.toBase58();
async function publish(signer, rule) {
  const { transaction } = buildPublishTransaction(rule, await latestBlockhash(url));
  const tx = Transaction.from(Buffer.from(transaction, "base64")); // what a wallet receives
  tx.sign(signer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  return sig;
}
const s1 = await publish(alice, { ...base, name: "Pump mid caps", creator: A });
const s2 = await publish(alice, { ...base, name: "Pump top gainers", sort: "gain", creator: A });
// Forgery 1: Mallory signs the transaction built for Alice. It lacks Alice's signature, so the node refuses it.
let forged1 = "LANDED";
try { await publish(mallory, { ...base, name: "Fake Alice", creator: A }); } catch (e) { forged1 = "refused by the node"; }
// Forgery 2: Mallory pays for her own transaction whose memo names Alice as creator. It lands, and must not be listed.
const { instructions } = publishInstructions({ ...base, name: "Fake Alice 2", creator: A }, mallory.publicKey);
const ftx = new Transaction({ feePayer: mallory.publicKey, recentBlockhash: await latestBlockhash(url) }).add(...instructions);
ftx.sign(mallory);
const s3 = await conn.sendRawTransaction(ftx.serialize());
await conn.confirmTransaction(s3, "confirmed");
await new Promise((r) => setTimeout(r, 1500));
const all = await listBaskets(url);
const list = all.filter((b) => b.rule.creator === A); // the local chain may hold baskets from earlier runs
const fake = all.filter((b) => b.rule.name.startsWith("Fake"));
console.log("published by alice:", s1.slice(0, 8), s2.slice(0, 8), "| forgery 1:", forged1, "| forgery 2 landed on-chain:", s3.slice(0, 8));
console.log("listed:", list.map((b) => `${b.rule.name} (${b.id.slice(0, 8)}, ${b.publishedAt})`));
const ok = forged1 !== "LANDED" && fake.length === 0 && list.length === 2 && list[0].rule.name === "Pump top gainers" && list[1].rule.name === "Pump mid caps" && list.every((b) => b.rule.creator === A && b.publishedAt);
console.log(ok ? "PASS: two baskets listed newest first; both forgeries are kept out" : "FAIL");
process.exit(ok ? 0 : 1);
