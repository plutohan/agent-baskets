// Mainnet SIMULATION of copying a basket. Nothing is signed or sent: the node runs the unsigned transactions with
// signature checks off. The "copier" and "creator" are public accounts that already hold USDC, used only so the
// simulation has balances to work with.  Usage: node scripts/simulate-copy.mjs <category> <usd>
import { solanaMints, categoryMembers, USDC } from "../lib/engine.mjs";
import { resolve, basketCost } from "../lib/basket.mjs";
import { buildBuyTransactions } from "../lib/copy.mjs";
import { MAINNET_RPC } from "../lib/registry.mjs";
const [category = "pump-fun", usdArg = "50"] = process.argv.slice(2);
const rpc = async (method, params) => (await (await fetch(MAINNET_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
// well-known exchange wallets (public addresses); keep the first two that hold SOL and at least $100 of USDC
const CANDIDATES = ["H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS", "AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2", "ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ", "2AQdpHJ2JpcEgPiATUXjQxA8QmafFegfQwSLWSprPicm"];
const owners = [];
for (const owner of CANDIDATES) {
  const sol = (await rpc("getBalance", [owner])).result?.value || 0;
  const accts = (await rpc("getTokenAccountsByOwner", [owner, { mint: USDC }, { encoding: "jsonParsed" }])).result?.value || [];
  if (accts.some((a) => a.account.data.parsed.info.state !== "initialized")) continue; // a frozen account would fail the simulation
  const usdc = accts.reduce((x, a) => x + Number(a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
  if (sol > 5e7 && usdc >= 100) owners.push(owner);
  if (owners.length === 2) break;
}
if (owners.length < 2) throw new Error("could not find two wallets holding SOL and USDC");
const [copier, creator] = owners;
const rule = { name: "Pump volume leaders", category, ranks: [1, 60], count: 3, sort: "volume", feeBps: 50, creator };
const resolved = await resolve(rule, { members: await categoryMembers(category), mints: await solanaMints() });
console.log("basket:", resolved.tokens.map((t) => t.symbol).join(", "), "| round trip at $" + usdArg + ":", (basketCost(resolved.tokens, Number(usdArg)) * 100).toFixed(2) + "%");
const plan = await buildBuyTransactions(resolved, copier, Number(usdArg));
console.log("creator fee:", plan.creatorFee ? plan.creatorFee.bps + " bps to the creator's USDC account" : "none");
let pass = plan.steps.length === 3 && !!plan.creatorFee;
const before = (await rpc("getTokenAccountBalance", [plan.creatorFee.account])).result.value.amount;
console.log("creator fee account USDC before:", before);
let feeSeen = true;
for (const s of plan.steps) {
  if (!s.transaction) { console.log(s.symbol, "not built:", s.status); pass = false; continue; }
  const sim = (await rpc("simulateTransaction", [s.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    accounts: { encoding: "jsonParsed", addresses: [plan.creatorFee.account] } }])).result?.value;
  const feeBal = sim?.accounts?.[0]?.data?.parsed?.info?.tokenAmount?.amount;
  console.log(s.symbol.padEnd(10), "spend $" + s.spendUsd, "| creator fee account USDC after:", feeBal, "| simulation:", sim?.err ? "FAILED " + JSON.stringify(sim.err) : "ok", "| units", sim?.unitsConsumed);
  if (!sim || sim.err) { pass = false; (sim?.logs || []).slice(-4).forEach((l) => console.log("   ", l)); }
  if (!(BigInt(feeBal || 0) - BigInt(before) === BigInt(Math.floor(s.spendUsd * 1e6 * 50 / 1e4)))) feeSeen = false;
}
pass = pass && feeSeen;
console.log("fee of exactly 0.5% of each spend arrives in the creator account:", feeSeen);
console.log(pass ? "PASS: every swap simulates on mainnet with the creator fee attached" : "FAIL");
process.exit(pass ? 0 : 1);
