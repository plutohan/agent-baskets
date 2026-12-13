// An agent's buy and sell through the MCP server, against the public devnet registry and live mainnet prices.
// The buyer is a public exchange wallet used as a stand-in; every returned transaction is SIMULATED on mainnet. Nothing is signed or sent.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const MAINNET = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const rpc = async (method, params) => (await (await fetch(MAINNET, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
const client = new Client({ name: "devnet-check", version: "0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["mcp/server.mjs"], env: { ...process.env } }));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const t = r.content[0].text; if (r.isError) throw new Error(name + ": " + t); return JSON.parse(t); };
let buyer;
for (const c of ["H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS", "AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2", "ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ"]) {
  const r = await rpc("getTokenAccountsByOwner", [c, { mint: USDC }, { encoding: "jsonParsed" }]);
  if (r.result?.value?.some((a) => a.account.data.parsed.info.state === "initialized" && a.account.data.parsed.info.tokenAmount.uiAmount > 1000)) { buyer = c; break; }
}
if (!buyer) throw new Error("no stand-in wallet with usable USDC");
const list = await call("list_baskets");
const basket = list.find((b) => /blue chips/.test(b.name)) || list[0];
console.log(`registry lists ${list.length} baskets; using "${basket.name}"`);
const simulate = async (b64) => { const v = (await rpc("simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }])).result?.value; return !!v && !v.err; };
const buy = await call("buy_basket", { id: basket.id, wallet: buyer, usd: 60 });
let ok = buy.steps.length > 0, built = 0;
for (const s of buy.steps) { if (!s.transaction) { console.log(`buy ${s.symbol}: not built (${s.status})`); continue; } built++; const good = await simulate(s.transaction); ok = ok && good; console.log(`buy ${s.symbol}: simulation ${good ? "ok" : "FAILED"}`); await new Promise((r) => setTimeout(r, 600)); }
const sell = await call("sell_basket", { id: basket.id, wallet: buyer, position: buy.position });
let sold = 0;
for (const s of sell.steps) { if (!s.transaction) { console.log(`sell ${s.symbol}: ${s.status}`); continue; } sold++; const good = await simulate(s.transaction); ok = ok && good; console.log(`sell ${s.symbol}: ${s.cappedByBalance ? "capped at the wallet's balance, " : ""}simulation ${good ? "ok" : "FAILED"}`); await new Promise((r) => setTimeout(r, 600)); }
ok = ok && built === buy.steps.length;
console.log(ok ? `PASS: ${built} buys and ${sold} sells built through MCP simulate on mainnet (stand-in wallet held ${sold} of the ${buy.position.length} tokens)` : "FAIL");
await client.close(); process.exit(ok ? 0 : 1);
