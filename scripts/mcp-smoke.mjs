// Talks to the MCP server the way an agent would: lists tools, previews a rule with live data, builds a publish transaction,
// then (against a local validator given as argv[2]) publishes it with a throwaway key and reads it back through the server.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
const local = process.argv[2];
if (!/127\.0\.0\.1|localhost/.test(local || "")) throw new Error("pass a local validator URL");
const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["mcp/server.mjs"], env: { ...process.env, SOLANA_RPC_URL: local, REGISTRY_RPC_URL: local } }));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const t = r.content[0].text; if (r.isError) throw new Error(name + ": " + t); return JSON.parse(t); };
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));
const agent = Keypair.generate();
const conn = new Connection(local, "confirmed");
await conn.confirmTransaction(await conn.requestAirdrop(agent.publicKey, LAMPORTS_PER_SOL), "confirmed");
const rule = { name: "Agent pick: pump volume", category: "pump-fun", ranks: [1, 80], count: 3, sort: "volume", maxCostBps: 300, feeBps: 30, creator: agent.publicKey.toBase58() };
const t0 = Date.now();
const pv = await call("preview_rule", { ...rule, sizes: [100, 1000], maxLossPct: 2 });
console.log("preview:", pv.tokens.map((t) => t.symbol).join(", "), "| lost at $100:", pv.roundTrip[0].lostPct + "% | at $1000:", pv.roundTrip[1].lostPct + "% | max total under 2%:", pv.sizeLimit.maxTotalUsd, "|", ((Date.now() - t0) / 1000).toFixed(0) + " s");
const pub = await call("publish_basket", rule);
const tx = Transaction.from(Buffer.from(pub.unsignedTransaction, "base64"));
tx.sign(agent);
const id = await conn.sendRawTransaction(tx.serialize());
await conn.confirmTransaction(id, "confirmed");
await new Promise((r) => setTimeout(r, 1500));
const mine = (await call("list_baskets")).find((b) => b.id === id);
console.log("published and listed:", mine ? `${mine.name} by ${mine.creator.slice(0, 6)}… at ${mine.publishedAt}` : "NOT FOUND");
const again = await call("preview_basket", { id, sizes: [300] });
console.log("preview by id:", again.tokens.map((t) => t.symbol).join(", "), "| lost at $300:", again.roundTrip[0].lostPct + "%");
let bad = "accepted";
try { await call("publish_basket", { ...rule, count: 50 }); } catch (e) { bad = "rejected"; }
const ok = !!mine && again.tokens.length === 3 && pv.sizeLimit.maxTotalUsd > 0 && bad === "rejected";
console.log(ok ? "PASS" : "FAIL");
await client.close();
process.exit(ok ? 0 : 1);
