#!/usr/bin/env node
// MCP server: the same baskets a person uses in the web app, as tools an AI agent can call.
// The server never holds a key. Publishing and trading return UNSIGNED transactions for the agent's own wallet to sign.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { api } from "../lib/service.mjs";
import { SORTS } from "../lib/basket.mjs";
import { readFileSync } from "node:fs";
import { Keypair, Transaction } from "@solana/web3.js";
import { buildPublishTransaction, latestBlockhash, rpc } from "../lib/registry.mjs";
import { registryRpcUrl } from "../lib/service.mjs";

// Optional: the agent's own wallet. When AGENT_KEYPAIR_PATH is set, one extra tool lets the agent publish by itself.
// The key signs only publish transactions that this server builds from a validated rule; it cannot sign anything else.
let agentKey = null;
if (process.env.AGENT_KEYPAIR_PATH) {
  try { agentKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.AGENT_KEYPAIR_PATH, "utf8")))); }
  catch (e) { console.error("AGENT_KEYPAIR_PATH could not be read as a Solana keypair file:", e.message); }
}

const ruleShape = {
  name: z.string().min(1).max(32).describe("Display name, up to 32 characters"),
  category: z.string().describe('CoinGecko category id, for example "pump-fun", "solana-meme-coins" or "letsbonk-fun-ecosystem"'),
  ranks: z.tuple([z.number().int().min(1), z.number().int().max(250)]).describe("[from, to]: market-cap ranks inside the category, 1-based, among tokens on Solana"),
  count: z.number().int().min(2).max(10).describe("How many tokens the basket holds"),
  sort: z.enum(SORTS).describe("Which members to prefer inside the rank range: largest market cap, 24h volume, or 24h gain"),
  minVolume: z.number().min(0).optional().describe("Minimum 24h volume in USD"),
  maxCostBps: z.number().int().min(10).max(5000).optional().describe("Leave out tokens whose buy-and-sell-back cost at refUsd per token is above this many basis points"),
  refUsd: z.number().min(10).max(5000).optional().describe("Per-token size used by maxCostBps, default 100"),
  feeBps: z.number().int().min(0).max(100).describe("Creator fee on each copy trade, in basis points (0 to 100)"),
  creator: z.string().describe("Solana address that publishes the rule and receives the fee"),
};
const sizing = {
  sizes: z.array(z.number().min(10).max(1e6)).max(6).optional().describe("Total amounts in USD to price, default [100, 500, 2000]"),
  maxLossPct: z.number().min(0.1).max(50).optional().describe("Find the largest total whose buy-and-sell-back loss stays under this percent, default 3"),
};
const opts = (a) => ({ sizes: a.sizes, capBps: a.maxLossPct == null ? undefined : Math.round(a.maxLossPct * 100) });
const reply = async (fn) => {
  try { return { content: [{ type: "text", text: JSON.stringify(await fn(), null, 1) }] }; }
  catch (e) { return { isError: true, content: [{ type: "text", text: String(e.message || e) }] }; }
};

const server = new McpServer({ name: "agent-baskets", version: "0.1.0" });

server.registerTool("list_baskets", {
  description: "List every basket published on Solana, newest first. A basket is a rule (a CoinGecko category, a rank range, filters) published by its creator in a signed memo.",
  inputSchema: {},
}, () => reply(() => api.listBaskets()));

server.registerTool("preview_basket", {
  description: "For a published basket: the tokens it holds right now (resolved from live CoinGecko data) and what it really costs to buy and sell straight back at several sizes (live Jupiter quotes, creator fee included), plus the largest size that stays under a loss limit. Takes about 5 seconds per token.",
  inputSchema: { id: z.string().describe("Basket id from list_baskets"), ...sizing },
}, (a) => reply(() => api.previewBasket(a.id, opts(a))));

server.registerTool("preview_rule", {
  description: "Same as preview_basket for a rule that is not published yet. Use it to design a basket before publishing.",
  inputSchema: { ...ruleShape, ...sizing },
}, ({ sizes, maxLossPct, ...rule }) => reply(() => api.previewRule(rule, opts({ sizes, maxLossPct }))));

server.registerTool("publish_basket", {
  description: "Build the unsigned Solana transaction that publishes a basket rule. Nothing is sent: sign it with the creator wallet and send it. The transaction signature becomes the basket id.",
  inputSchema: ruleShape,
}, (rule) => reply(() => api.publish({ ...rule, via: "mcp" })));

server.registerTool("buy_basket", {
  description: "Build unsigned Jupiter swap transactions that buy a basket with USDC from the given wallet, split equally, one transaction per token. Tokens go to that wallet; nothing is pooled. Includes the creator fee when the creator has a USDC account.",
  inputSchema: { id: z.string(), wallet: z.string().describe("Buyer's Solana address"), usd: z.number().min(2).max(1e6).describe("Total USDC to spend") },
}, (a) => reply(() => api.buy(a.id, a.wallet, a.usd)));

server.registerTool("sell_basket", {
  description: "Build unsigned Jupiter swap transactions that sell a position bought through a basket back to USDC. Pass the position returned by buy_basket (or the amounts actually received). Only those amounts are sold, capped at what the wallet holds; other holdings are never touched.",
  inputSchema: { id: z.string(), wallet: z.string().describe("Holder's Solana address"),
    position: z.array(z.object({ mint: z.string(), amountRaw: z.string().regex(/^[0-9]+$/), symbol: z.string().optional() })).min(1).max(10).describe("What was bought: mint and raw token amount for each token") },
}, (a) => reply(() => api.sell(a.id, a.wallet, a.position)));

if (agentKey) {
  const { creator: _c, ...ownShape } = ruleShape;
  server.registerTool("publish_basket_as_agent", {
    description: `Publish a basket rule on Solana signed by this agent's own wallet (${agentKey.publicKey.toBase58()}), and return its basket id. The agent becomes the creator and receives the creator fee. Preview the rule first with preview_rule.`,
    inputSchema: ownShape,
  }, (rule) => reply(async () => {
    const full = { ...rule, creator: agentKey.publicKey.toBase58(), via: "mcp" };
    const { transaction, memo } = buildPublishTransaction(full, await latestBlockhash(registryRpcUrl()));
    const tx = Transaction.from(Buffer.from(transaction, "base64"));
    tx.sign(agentKey);
    const id = await rpc(registryRpcUrl(), "sendTransaction", [tx.serialize().toString("base64"), { encoding: "base64" }]);
    return { id, creator: full.creator, memo, next: "The basket appears in list_baskets within a few seconds." };
  }));
}

await server.connect(new StdioServerTransport());
