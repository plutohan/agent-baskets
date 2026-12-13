// Creates (once) a wallet for an AI agent at .keys/agent.json and prints its address. The file is never committed.
// With "fund" and a devnet seed key present, moves a little devnet SOL to it so the agent can publish.
// Usage: node scripts/agent-wallet.mjs [fund]
import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../.keys/", import.meta.url), file = new URL("agent.json", dir);
const load = (u) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(u, "utf8"))));
let agent;
if (existsSync(file)) agent = load(file);
else { agent = Keypair.generate(); mkdirSync(dir, { recursive: true }); writeFileSync(file, JSON.stringify([...agent.secretKey]), { mode: 0o600 }); }
console.log("agent wallet:", agent.publicKey.toBase58());
if (process.argv[2] === "fund") {
  const seedFile = new URL("seed-devnet.json", dir);
  if (!existsSync(seedFile)) throw new Error("no devnet seed key; fund the agent wallet with devnet SOL yourself (faucet.solana.com)");
  const conn = new Connection("https://api.devnet.solana.com", "confirmed");
  if ((await conn.getBalance(agent.publicKey)) < 0.002 * LAMPORTS_PER_SOL) {
    const seed = load(seedFile);
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: seed.publicKey, toPubkey: agent.publicKey, lamports: 0.01 * LAMPORTS_PER_SOL })), [seed]);
  }
  console.log("devnet balance:", (await conn.getBalance(agent.publicKey)) / LAMPORTS_PER_SOL, "SOL");
}
