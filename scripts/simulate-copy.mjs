// Mainnet SIMULATION of copying a basket. Nothing is signed or sent: the node runs the unsigned transactions with
// signature checks off. The "copier" and "creator" are public accounts that already hold USDC, used only so the
// simulation has balances to work with.  Usage: node scripts/simulate-copy.mjs <category> <usd>
import { solanaMints, categoryMembers, USDC } from "../lib/engine.mjs";
import { resolve, basketCost } from "../lib/basket.mjs";
import { buildBuyTransactions, buildSellTransactions } from "../lib/copy.mjs";
import { MAINNET_RPC, buildPublishTransaction, latestBlockhash } from "../lib/registry.mjs";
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
// Sell path: a position is sold from a public wallet that already holds one of the basket's tokens.
let sellOk = false;
find: for (const step of plan.steps) {
  for (const owner of CANDIDATES) {
    const accts = (await rpc("getTokenAccountsByOwner", [owner, { mint: step.mint }, { encoding: "jsonParsed" }])).result?.value || [];
    const have = accts.reduce((x, a) => x + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
    if (have < BigInt(step.outAmount) || accts.some((a) => a.account.data.parsed.info.state !== "initialized")) continue;
    const sell = await buildSellTransactions(rule, [{ symbol: step.symbol, mint: step.mint, amountRaw: step.outAmount }], owner);
    const st = sell.steps[0];
    if (!st.transaction) { console.log("sell not built:", st.status); break find; }
    const feeBefore = BigInt((await rpc("getTokenAccountBalance", [sell.creatorFee.account])).result.value.amount);
    const sim = (await rpc("simulateTransaction", [st.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
      accounts: { encoding: "jsonParsed", addresses: [sell.creatorFee.account] } }])).result?.value;
    const gained = BigInt(sim?.accounts?.[0]?.data?.parsed?.info?.tokenAmount?.amount || feeBefore) - feeBefore;
    sellOk = !!sim && !sim.err && gained > 0n && st.sellRaw === step.outAmount;
    console.log(`sell ${step.symbol}: position of ${st.sellRaw} raw (wallet holds ${have}) -> about $${st.receiveUsd} | simulation: ${sim?.err ? "FAILED " + JSON.stringify(sim.err) : "ok"} | creator fee gained: ${Number(gained) / 1e6} USDC (${(Number(gained) / 1e6 / (st.receiveUsd + Number(gained) / 1e6) * 100).toFixed(2)}% of proceeds)`);
    if (sim?.err) (sim.logs || []).slice(-3).forEach((l) => console.log("   ", l));
    break find;
  }
}
if (!sellOk) console.log("sell path: not confirmed (no candidate wallet holds a basket token, or the simulation failed)");
// Publish path: the publish transaction for this rule, simulated on mainnet with the creator as payer.
const pub = buildPublishTransaction(rule, await latestBlockhash(MAINNET_RPC));
const psim = (await rpc("simulateTransaction", [pub.transaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }])).result?.value;
const pubOk = !!psim && !psim.err && (psim.logs || []).some((l) => l.includes("basket:v0:"));
console.log("publish transaction on mainnet: simulation", psim?.err ? "FAILED " + JSON.stringify(psim.err) : "ok", "| memo logged:", pubOk, "| units", psim?.unitsConsumed, "| memo bytes", Buffer.byteLength(pub.memo));
pass = pass && sellOk && pubOk;
console.log(pass ? "PASS: publish, buys and a sell all simulate on mainnet, with the creator fee arriving on both sides" : "FAIL");
process.exit(pass ? 0 : 1);
