// Web app: the same modules the MCP server uses, running in the browser.
import { configure, solanaMints, categoryMembers, costCurve, USDC } from "/lib/engine.mjs";
import { validateRule, describeRule, resolve, selectCandidates, basketCost, maxSizeForCost, totalLoss, marketCapForTotal } from "/lib/basket.mjs";
import { listBaskets, publishTransaction, latestBlockhash, rpc } from "/lib/registry.mjs";
import { buyStep, buildSellTransactions, creatorFeeAccount } from "/lib/copy.mjs";

configure({ cgBase: "/cg", mintsUrl: "/cg/solana-mints" });
const RPC_MAIN = "/rpc/mainnet", RPC_REG = "/rpc/registry";
const NOBODY = "11111111111111111111111111111111"; // stands in for the creator while previewing without a wallet
const CATEGORIES = [["pump-fun", "pump.fun"], ["solana-meme-coins", "Solana meme coins"], ["letsbonk-fun-ecosystem", "LetsBonk.fun"]];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = (n, d = 0) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const big = (n) => n >= 1e9 ? "$" + (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? "$" + (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? "$" + (n / 1e3).toFixed(0) + "K" : "$" + Math.round(n);
const pc = (x, d = 2) => (x * 100).toFixed(d) + "%";
const short = (a) => a.slice(0, 4) + "…" + a.slice(-4);

const state = { cluster: "devnet", baskets: [], selected: null, wallet: null, amount: 250, maxLoss: 3, priced: new Map(), busy: false };

// ---------- data ----------
async function mints() {
  try {
    const c = JSON.parse(localStorage.getItem("ab.mints") || "null");
    if (c && Date.now() - c.at < 12 * 3600e3) return c.map;
  } catch { /* no cache */ }
  const map = await solanaMints();
  try { localStorage.setItem("ab.mints", JSON.stringify({ at: Date.now(), map })); } catch { /* storage full or off */ }
  return map;
}
const memberCache = new Map();
async function members(category) {
  const hit = memberCache.get(category);
  if (hit && Date.now() - hit.at < 120e3) return hit.value;
  const value = await categoryMembers(category);
  memberCache.set(category, { at: Date.now(), value });
  return value;
}
// One Jupiter quote at a time for the whole page, and each token's cost line is kept for three minutes.
let queue = Promise.resolve();
function curve(onToken) {
  return (mint, sizes) => (queue = queue.catch(() => {}).then(async () => {
    const key = "ab.line." + mint;
    try { const c = JSON.parse(sessionStorage.getItem(key) || "null"); if (c && Date.now() - c.at < 180e3) return c.points; } catch { /* no cache */ }
    onToken?.(mint);
    const points = await costCurve(mint, sizes);
    try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), points })); } catch { /* ignore */ }
    return points;
  }));
}

// ---------- wallet ----------
const provider = () => window.phantom?.solana || window.solflare || window.solana || null;
async function connect() {
  const p = provider();
  if (!p) { alertLine("No Solana wallet found in this browser. Install Phantom or Solflare, then reload."); return null; }
  try {
    const r = await p.connect();
    state.wallet = String(r?.publicKey || p.publicKey);
    $("connect").textContent = short(state.wallet);
    render();
    return state.wallet;
  } catch { alertLine("The wallet did not connect."); return null; }
}
function alertLine(text, warn = true) {
  const el = document.querySelector("#detail .status");
  if (el) { el.textContent = text; el.className = "note status" + (warn ? " warn" : ""); }
}
const posKey = (id) => `ab.pos.${state.wallet}.${id}`;
const getPosition = (id) => { try { return JSON.parse(localStorage.getItem(posKey(id)) || "[]"); } catch { return []; } };
function addToPosition(id, item) {
  const pos = getPosition(id), i = pos.findIndex((p) => p.mint === item.mint);
  if (i >= 0) pos[i].amountRaw = (BigInt(pos[i].amountRaw) + BigInt(item.amountRaw)).toString(); else pos.push(item);
  localStorage.setItem(posKey(id), JSON.stringify(pos));
}

// ---------- list ----------
function renderList() {
  const ol = $("baskets");
  if (!state.baskets.length) { ol.innerHTML = `<li class="muted">No basket is published on this registry yet. Publish the first one.</li>`; return; }
  ol.innerHTML = state.baskets.map((b) => {
    const p = state.priced.get(b.id);
    const stat = p?.tokens?.length ? `${p.tokens.map((t) => esc(t.symbol)).join(" · ")}` : `${b.rule.count} tokens from ${esc(b.rule.category)}, ranks ${b.rule.ranks[0]} to ${b.rule.ranks[1]}`;
    return `<li><button data-id="${esc(b.id)}" aria-current="${b.id === state.selected}">
      <span class="name">${esc(b.rule.name)}${b.rule.via === "mcp" ? ' <span class="chip agent">published by an agent</span>' : ""}</span>
      <span class="sub">${stat}</span>
      <span class="sub">by ${short(b.rule.creator)} · fee ${b.rule.feeBps / 100}% per trade</span></button></li>`;
  }).join("");
}

// ---------- detail ----------
function numbers(p) {
  const feeBps = p.feeBps, k = p.tokens.length;
  const loss = totalLoss(basketCost(p.tokens, state.amount), feeBps);
  const market = marketCapForTotal(state.maxLoss * 100, feeBps);
  const max = market <= 0 ? 0 : maxSizeForCost(p.tokens, market);
  return { loss, back: state.amount * (1 - loss), fee: loss - basketCost(p.tokens, state.amount), max, per: state.amount / k, extrapolated: state.amount / k > 800 };
}

function tokenRows(p, pricing) {
  const per = state.amount / Math.max(1, p.tokens.length);
  return p.tokens.map((t) => {
    const cost = t.line ? t.line.a + t.line.b * per : null;
    const ch = t.change24h;
    return `<tr><td><span class="sym">${esc(t.symbol)}</span><span class="nm">${esc(t.name)}</span></td><td>#${t.rank}</td><td>${big(t.marketCap)}</td><td>${big(t.volume24h)}</td>
      <td class="${ch == null ? "" : ch >= 0 ? "up" : "down"}">${ch == null ? "n/a" : (ch >= 0 ? "+" : "") + ch.toFixed(1) + "%"}</td>
      <td>${usd(per, 0)}</td><td class="${cost == null ? "pending" : ""}">${cost == null ? (pricing === t.mint ? "quoting…" : "waiting") : pc(cost)}</td></tr>`;
  }).join("");
}

function renderDetail() {
  const el = $("detail");
  const b = state.baskets.find((x) => x.id === state.selected);
  if (!b) return;
  const p = state.priced.get(b.id) || { tokens: [], dropped: [], pending: true };
  const ready = !p.pending && p.tokens.length > 0;
  const n = ready ? numbers(p) : null;
  const pos = state.wallet ? getPosition(b.id) : [];
  const when = b.publishedAt ? new Date(b.publishedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
  el.innerHTML = `
    <div><h2>${esc(b.rule.name)}</h2>
      <div class="meta"><span>by ${esc(short(b.rule.creator))}</span><span>published ${esc(when)}</span>
        <a href="https://explorer.solana.com/tx/${encodeURIComponent(b.id)}${state.cluster === "devnet" ? "?cluster=devnet" : ""}" target="_blank" rel="noopener">see the rule on Solana (${esc(state.cluster)})</a>
        ${b.rule.via === "mcp" ? '<span class="chip agent">published by an agent</span>' : ""}</div></div>
    <p class="rule">${esc(describeRule(b.rule))} Creator fee: ${b.rule.feeBps / 100}% of each copy trade.</p>
    <div class="answer">
      <div class="box"><label for="amount">You put in (USDC, split equally)</label><div class="field">$<input id="amount" type="number" min="${p.tokens.length || 2}" max="100000" step="10" value="${state.amount}"></div><small>${ready ? usd(n.per, 0) + " into each of " + p.tokens.length + " tokens" : "&nbsp;"}</small></div>
      <div class="box"><span class="lab">If you sold everything straight back</span><span class="big ${ready ? "loss" : ""}">${ready ? "−" + pc(n.loss) : "…"}</span><small>${ready ? "you would get back " + usd(n.back, 2) + (p.feeBps ? ", of which the creator's fee is " + pc(n.fee) : "") : "quoting real buy and sell prices"}</small></div>
      <div class="box"><label for="maxloss">Largest buy that keeps that loss under</label><div class="field"><input id="maxloss" type="number" min="0.5" max="30" step="0.5" value="${state.maxLoss}">%</div><span class="big">${ready ? (n.max === 0 ? "none" : n.max === Infinity ? "no limit found" : usd(Math.floor(n.max))) : "…"}</span></div>
    </div>
    ${ready && n.extrapolated ? '<p class="note warn">Above $800 per token the cost is extended in a straight line from smaller quotes. Treat it as a rough figure.</p>' : ""}
    ${ready && b.rule.feeBps && !p.feeBps ? '<p class="note">This creator has no USDC account yet, so copies carry no fee and the loss above includes none.</p>' : ""}
    <div class="tablewrap"><table><thead><tr><th>Token</th><th>Rank in category</th><th>Market cap</th><th>24h volume</th><th>24h</th><th>Your share</th><th>Lost on a round trip</th></tr></thead>
      <tbody>${p.tokens.length ? tokenRows(p, p.pricing) : `<tr><td colspan="7" class="pending">${p.error ? esc(p.error) : "Reading the category from CoinGecko…"}</td></tr>`}</tbody></table></div>
    ${p.dropped?.length ? `<p class="note">Left out by the rule: ${p.dropped.map((d) => `${esc(d.symbol)} (${esc(d.why)})`).join("; ")}.</p>` : ""}
    ${!p.pending && p.tokens.length && p.tokens.length < b.rule.count ? `<p class="note warn">Only ${p.tokens.length} of ${b.rule.count} tokens qualify right now.</p>` : ""}
    <div class="actions">
      <button class="primary" id="buy" ${ready && !state.busy ? "" : "disabled"}>${state.wallet ? "Buy this basket with " + usd(state.amount) : "Connect a wallet to buy"}</button>
      ${pos.length ? `<button class="ghost" id="sell" ${state.busy ? "disabled" : ""}>Sell my position (${pos.length} tokens)</button>` : ""}
      <button class="ghost" id="agent">Use from an AI agent</button>
    </div>
    <p class="note status">${ready ? "Buying sends one swap per token from your own wallet on Solana mainnet. You hold the tokens; nothing is pooled." : ""}</p>
    <ol class="steps" id="steps"></ol>
    <div id="agentbox" hidden><p class="note">The same basket through the MCP server (see the README to connect it):</p>
      <pre>preview_basket ${esc(JSON.stringify({ id: b.id, sizes: [state.amount], maxLossPct: state.maxLoss }))}
buy_basket     ${esc(JSON.stringify({ id: b.id, wallet: state.wallet || "<agent wallet address>", usd: state.amount }))}</pre></div>`;
  $("amount").addEventListener("change", (e) => { state.amount = Math.max(2, Number(e.target.value) || 250); renderDetail(); });
  $("maxloss").addEventListener("change", (e) => { state.maxLoss = Math.min(30, Math.max(0.5, Number(e.target.value) || 3)); renderDetail(); });
  $("buy").addEventListener("click", () => (state.wallet ? buy(b, p) : connect()));
  $("sell")?.addEventListener("click", () => sell(b));
  $("agent").addEventListener("click", () => { $("agentbox").hidden = !$("agentbox").hidden; });
}

async function price(b) {
  if (state.priced.get(b.id)?.at > Date.now() - 180e3) return;
  const entry = { tokens: [], dropped: [], pending: true };
  state.priced.set(b.id, entry);
  const show = () => { if (state.selected === b.id) renderDetail(); };
  try {
    const [mem, map] = await Promise.all([members(b.rule.category), mints()]);
    entry.tokens = selectCandidates(b.rule, mem, map).slice(0, b.rule.count).map((m) => ({ ...m, volume24h: m.volume24h, line: null }));
    show();
    const feeAccount = await creatorFeeAccount(b.rule, RPC_MAIN).catch(() => null);
    const r = await resolve(b.rule, { members: mem, mints: map, curve: curve((mint) => { entry.pricing = mint; show(); }) });
    Object.assign(entry, { tokens: r.tokens, dropped: r.dropped, pending: false, pricing: null, feeBps: feeAccount ? b.rule.feeBps : 0, feeAccount, at: Date.now() });
    if (!r.tokens.length) entry.error = "No token in this rule can be bought and sold right now.";
  } catch (e) {
    Object.assign(entry, { pending: false, error: "Could not price this basket: " + (e.message || e) });
  }
  show(); renderList();
}

// ---------- trade ----------
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let stepSeq = 0;
function step(text, status) {
  const id = "step-" + (++stepSeq);
  const li = document.createElement("li");
  li.id = id;
  li.innerHTML = `<span>${esc(text)}</span><span class="st">${esc(status)}</span>`;
  $("steps").appendChild(li);
  return (s, cls) => { const st = document.querySelector(`#${id} .st`); if (!st) return; st.textContent = s; if (cls) st.className = "st " + cls; };
}
// After a send, watch the transaction without blocking the next step. onFail runs if it failed on chain.
// One poller asks about every pending signature in a single request, so a five-token basket does not flood the RPC.
const pending = new Map();
let polling = false;
function watch(signature, set, label, onFail) {
  pending.set(signature, { set, label, onFail, until: Date.now() + 75e3 });
  if (!polling) poll();
}
async function poll() {
  polling = true;
  while (pending.size) {
    await new Promise((r) => setTimeout(r, 4000));
    const sigs = [...pending.keys()];
    let statuses = [];
    try { statuses = (await rpc(RPC_MAIN, "getSignatureStatuses", [sigs])).value; } catch { /* keep waiting */ }
    sigs.forEach((sig, i) => {
      const w = pending.get(sig), st = statuses[i];
      if (st?.err) { w.set(w.label + ": failed on chain", "down"); w.onFail?.(); pending.delete(sig); }
      else if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") { w.set(w.label + ": confirmed", "up"); pending.delete(sig); }
      else if (Date.now() > w.until) { w.set(w.label + ": not confirmed after a minute, check your wallet", "down"); pending.delete(sig); }
    });
  }
  polling = false;
}
function removeFromPosition(id, item) {
  const pos = getPosition(id), i = pos.findIndex((p) => p.mint === item.mint);
  if (i < 0) return;
  const left = BigInt(pos[i].amountRaw) - BigInt(item.amountRaw);
  if (left > 0n) pos[i].amountRaw = left.toString(); else pos.splice(i, 1);
  localStorage.setItem(posKey(id), JSON.stringify(pos));
}
async function usdcBalance(wallet) {
  const r = await rpc(RPC_MAIN, "getTokenAccountsByOwner", [wallet, { mint: USDC }, { encoding: "jsonParsed" }]);
  return r.value.reduce((s, a) => s + Number(a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
}
async function buy(b, p) {
  const prov = provider();
  if (!prov || !state.wallet || state.busy) return;
  state.busy = true; renderDetail();
  try {
    const have = await usdcBalance(state.wallet);
    if (have < state.amount) { alertLine(`This wallet holds ${usd(have, 2)} USDC on Solana mainnet, less than ${usd(state.amount)}.`); return; }
    const per = state.amount / p.tokens.length;
    for (const t of p.tokens) {
      const set = step(`${t.symbol}: buy with ${usd(per, 2)}`, "building…");
      const s = await buyStep(b.rule, t, state.wallet, per, p.feeAccount); // built right before signing: it expires in about a minute
      if (!s.transaction) { set("skipped: " + s.status, "down"); continue; }
      set("approve in your wallet…");
      try {
        const { signature } = await prov.signAndSendTransaction(solanaWeb3.VersionedTransaction.deserialize(b64(s.transaction)));
        const item = { symbol: t.symbol, mint: t.mint, amountRaw: s.outAmount };
        addToPosition(b.id, item);
        set("sent " + short(signature), "up");
        watch(signature, set, "sent " + short(signature), () => removeFromPosition(b.id, item));
      } catch (e) { set("not sent: " + (e.message || "rejected"), "down"); }
    }
    alertLine("Done. The position is saved in this browser so it can be sold back later.", false);
  } catch (e) { alertLine("Buying stopped: " + (e.message || e)); }
  finally { state.busy = false; const keep = $("steps").innerHTML, msg = document.querySelector("#detail .status")?.textContent; renderDetail(); $("steps").innerHTML = keep; if (msg) alertLine(msg, false); }
}
async function sell(b) {
  const prov = provider();
  if (!prov || !state.wallet || state.busy) return;
  state.busy = true; renderDetail();
  try {
    // Each item leaves the saved position at the moment it is sent (or found to be gone), and comes back only if the sale fails on chain.
    for (const item of getPosition(b.id)) {
      const set = step(`${item.symbol}: sell the position`, "building…");
      const plan = await buildSellTransactions(b.rule, [item], state.wallet, RPC_MAIN);
      const s = plan.steps[0];
      if (!s.transaction) {
        if (s.status === "nothing held") { removeFromPosition(b.id, item); set("nothing held", "down"); } else set("skipped: " + s.status, "down");
        continue;
      }
      set("approve in your wallet…");
      try {
        const { signature } = await prov.signAndSendTransaction(solanaWeb3.VersionedTransaction.deserialize(b64(s.transaction)));
        removeFromPosition(b.id, item);
        const label = `sent ${short(signature)}, about ${usd(s.receiveUsd, 2)}`;
        set(label, "up");
        watch(signature, set, label, () => addToPosition(b.id, item));
      } catch (e) { set("not sent: " + (e.message || "rejected"), "down"); }
    }
  } catch (e) { alertLine("Selling stopped: " + (e.message || e)); }
  finally { state.busy = false; const keep = $("steps").innerHTML; renderDetail(); $("steps").innerHTML = keep; }
}

// ---------- create ----------
function renderCreate() {
  state.selected = null; renderList();
  $("detail").innerHTML = `
    <div><h2>New basket</h2><p class="rule">A basket is a rule. Whoever copies it gets the tokens the rule picks on that day.</p></div>
    <form class="form" id="form">
      <label>Name<input id="f-name" maxlength="32" value="My basket" required></label>
      <label>CoinGecko category<select id="f-cat">${CATEGORIES.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join("")}</select></label>
      <label>Market-cap ranks in the category<span class="row2"><input id="f-from" type="number" min="1" max="250" value="20"> to <input id="f-to" type="number" min="1" max="250" value="80"></span></label>
      <label>Number of tokens<input id="f-count" type="number" min="2" max="10" value="5"></label>
      <label>Prefer<select id="f-sort"><option value="volume">most traded in 24 hours</option><option value="mcap">largest market cap</option><option value="gain">biggest 24-hour gain</option></select></label>
      <label>Minimum 24h volume in USD (optional)<input id="f-vol" type="number" min="0" step="10000" placeholder="100000"></label>
      <label>Leave out tokens that lose more than this % on a $100 round trip (optional)<input id="f-cost" type="number" min="0.1" max="50" step="0.5" placeholder="3"></label>
      <label>Your fee on each copy trade, %<input id="f-fee" type="number" min="0" max="1" step="0.05" value="0.5"></label>
    </form>
    <div class="actions"><button class="primary" id="f-preview">Preview what it holds today</button><button class="ghost" id="f-publish" disabled>Publish on Solana (${esc(state.cluster)})</button></div>
    <p class="note status">Preview first. Publishing asks your wallet to sign one memo; the rule cannot be changed afterwards.</p>
    <div id="f-out"></div>`;
  const read = () => {
    const v = (id) => $(id).value.trim();
    const rule = { name: v("f-name"), category: v("f-cat"), ranks: [Number(v("f-from")), Number(v("f-to"))], count: Number(v("f-count")), sort: v("f-sort"), feeBps: Math.round(Number(v("f-fee")) * 100), creator: state.wallet || NOBODY, via: "web" };
    if (v("f-vol")) rule.minVolume = Number(v("f-vol"));
    if (v("f-cost")) rule.maxCostBps = Math.round(Number(v("f-cost")) * 100);
    return validateRule(rule);
  };
  let previewed = null;
  $("f-preview").addEventListener("click", async () => {
    let rule;
    try { rule = read(); } catch (e) { return alertLine(String(e.message).replace("invalid basket rule: ", "Check the form: ")); }
    $("f-preview").disabled = true; alertLine("Reading CoinGecko and quoting real prices. This takes about 5 seconds per token.", false);
    try {
      const [mem, map] = await Promise.all([members(rule.category), mints()]);
      const r = await resolve(rule, { members: mem, mints: map, curve: curve((mint) => alertLine("Quoting " + (mem.find((m) => map[m.id] === mint)?.symbol || "token").toUpperCase() + "…", false)) });
      const p = { tokens: r.tokens, dropped: r.dropped, feeBps: 0 };
      const n = r.tokens.length ? numbers(p) : null;
      $("f-out").innerHTML = r.tokens.length ? `<p class="rule">${esc(describeRule(rule))}</p>
        <div class="tablewrap"><table><thead><tr><th>Token</th><th>Rank in category</th><th>Market cap</th><th>24h volume</th><th>24h</th><th>Share of ${usd(state.amount)}</th><th>Lost on a round trip</th></tr></thead><tbody>${tokenRows(p)}</tbody></table></div>
        <p class="note">A copier putting in ${usd(state.amount)} and selling straight back loses ${pc(n.loss)} before your fee. ${r.dropped.length ? "Left out: " + r.dropped.map((d) => `${esc(d.symbol)} (${esc(d.why)})`).join("; ") + "." : ""}</p>` : `<p class="note warn">No token qualifies. Widen the ranks or relax the filters.</p>`;
      previewed = r.tokens.length ? JSON.stringify({ ...rule, creator: NOBODY }) : null;
      $("f-publish").disabled = !previewed;
      alertLine(r.complete ? "This is what the rule holds today." : `Only ${r.tokens.length} of ${rule.count} tokens qualify today.`, !r.complete);
    } catch (e) { alertLine("Preview failed: " + (e.message || e)); }
    $("f-preview").disabled = false;
  });
  $("f-publish").addEventListener("click", async () => {
    const prov = provider();
    const wallet = state.wallet || (await connect());
    if (!wallet) return;
    let rule;
    try { rule = { ...read(), creator: wallet }; } catch (e) { return alertLine("Check the form: " + e.message); }
    if (JSON.stringify({ ...rule, creator: NOBODY }) !== previewed) return alertLine("The form changed after the preview. Preview again before publishing.");
    try {
      const bal = (await rpc(RPC_REG, "getBalance", [wallet])).value;
      if (bal < 10000) return alertLine(`This wallet has no SOL on ${state.cluster} to pay the fee (a fraction of a cent).` + (state.cluster === "devnet" ? " Get free devnet SOL at faucet.solana.com." : ""));
      const { tx } = publishTransaction(rule, await latestBlockhash(RPC_REG));
      alertLine("Approve the memo in your wallet…", false);
      const signed = await prov.signTransaction(tx);
      const sig = await rpc(RPC_REG, "sendTransaction", [btoa(String.fromCharCode(...signed.serialize())), { encoding: "base64" }]);
      alertLine("Published. Waiting for the registry to show it…", false);
      for (let i = 0; i < 12; i++) { await new Promise((r) => setTimeout(r, 2500)); await loadList(true); if (state.baskets.some((b) => b.id === sig)) break; }
      select(sig);
    } catch (e) { alertLine("Publishing failed: " + (e.message || e)); }
  });
}

// ---------- shell ----------
function render() { renderList(); if (state.selected) renderDetail(); }
function select(id) {
  const b = state.baskets.find((x) => x.id === id);
  if (!b) return;
  state.selected = id; renderList(); renderDetail(); price(b);
  location.hash = "b-" + id.slice(0, 12);
}
// The server keeps the list for a few seconds. After publishing, fresh = true reads the chain directly.
async function loadList(fresh = false) {
  try {
    let list = null;
    if (!fresh) { try { const r = await fetch("/registry.json"); if (r.ok) list = await r.json(); } catch { /* fall back to the chain */ } }
    state.baskets = Array.isArray(list) ? list : await listBaskets(RPC_REG);
    renderList();
  }
  catch (e) { $("baskets").innerHTML = `<li class="muted">Could not read the registry: ${esc(e.message || e)}</li>`; }
}
$("baskets").addEventListener("click", (e) => { const btn = e.target.closest("button[data-id]"); if (btn) select(btn.dataset.id); });
$("new").addEventListener("click", renderCreate);
$("connect").addEventListener("click", connect);
try { const c = await (await fetch("/config.json")).json(); state.cluster = c.registryCluster; } catch { /* default */ }
$("cluster").textContent = "registry on Solana " + state.cluster;
await loadList();
const want = location.hash.startsWith("#b-") ? state.baskets.find((b) => b.id.startsWith(location.hash.slice(3))) : null;
if (want || state.baskets[0]) select((want || state.baskets[0]).id);
