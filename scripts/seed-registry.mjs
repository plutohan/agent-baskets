// Publishes example baskets to the registry with a THROWAWAY key kept in .keys/ (never committed).
// Usage: node scripts/seed-registry.mjs [rpcUrl]   (default: devnet; refuses mainnet)
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { buildPublishTransaction, listBaskets, latestBlockhash } from "../lib/registry.mjs";
const url = process.argv[2] || "https://api.devnet.solana.com";
if (/mainnet/.test(url)) throw new Error("this script is for devnet or a local validator");
const file = new URL("../.keys/seed-devnet.json", import.meta.url);
let key;
if (existsSync(file)) key = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
else { key = Keypair.generate(); mkdirSync(new URL("../.keys/", import.meta.url), { recursive: true }); writeFileSync(file, JSON.stringify([...key.secretKey]), { mode: 0o600 }); }
const creator = key.publicKey.toBase58();
const conn = new Connection(url, "confirmed");
let bal = await conn.getBalance(key.publicKey);
if (bal < 0.01 * LAMPORTS_PER_SOL) {
  console.log("requesting a devnet airdrop for", creator);
  await conn.confirmTransaction(await conn.requestAirdrop(key.publicKey, LAMPORTS_PER_SOL), "confirmed");
  bal = await conn.getBalance(key.publicKey);
}
console.log("seed creator", creator, "| balance", bal / LAMPORTS_PER_SOL, "SOL");
const RULES = [
  { name: "Pump.fun blue chips", category: "pump-fun", ranks: [1, 20], count: 5, sort: "mcap", feeBps: 30 },
  { name: "Pump.fun volume leaders", category: "pump-fun", ranks: [1, 80], count: 5, sort: "volume", maxCostBps: 300, feeBps: 50 },
  { name: "Pump mid caps, exit under 3%", category: "pump-fun", ranks: [40, 120], count: 5, sort: "volume", minVolume: 100000, maxCostBps: 300, feeBps: 50 },
  { name: "Pump.fun deep tail", category: "pump-fun", ranks: [150, 250], count: 5, sort: "volume", feeBps: 50 },
  { name: "Solana memes: today's gainers", category: "solana-meme-coins", ranks: [1, 100], count: 5, sort: "gain", maxCostBps: 300, feeBps: 50 },
  { name: "Bonk launchpad leaders", category: "letsbonk-fun-ecosystem", ranks: [1, 40], count: 4, sort: "mcap", feeBps: 30 },
];
const have = new Set((await listBaskets(url)).filter((b) => b.rule.creator === creator).map((b) => b.rule.name));
for (const r of RULES) {
  if (have.has(r.name)) { console.log("already published:", r.name); continue; }
  const { transaction } = buildPublishTransaction({ ...r, creator }, await latestBlockhash(url));
  const tx = Transaction.from(Buffer.from(transaction, "base64"));
  tx.sign(key);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  console.log("published:", r.name, sig.slice(0, 12));
}
await new Promise((r) => setTimeout(r, 2000));
const all = await listBaskets(url);
console.log("registry now lists", all.length, "baskets:", all.map((b) => b.rule.name).join(" | "));
