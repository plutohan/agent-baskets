// Is cost still a straight line in size for small tokens, and does the fitted size limit hold when quoted directly?
// Usage: node scripts/measure-tail.mjs <category> <fromRank> <toRank> <count>
import { solanaMints, categoryMembers, costCurve, roundTrip } from "../lib/engine.mjs";
import { fitLine, basketCost, maxSizeForCost, SAMPLE_SIZES } from "../lib/basket.mjs";
const [category, from, to, count] = process.argv.slice(2);
const mints = await solanaMints();
const ranked = (await categoryMembers(category)).filter((m) => mints[m.id] && m.marketCap > 0);
const picks = ranked.slice(Number(from) - 1, Number(to)).sort((a, b) => b.volume24h - a.volume24h).slice(0, Number(count));
const tokens = [], errs = [];
for (const m of picks) {
  const pts = await costCurve(mints[m.id], [50, 150, 400, 800]);
  const line = fitLine(pts.filter((p) => SAMPLE_SIZES.includes(p.usd)));
  if (!line) { console.log(m.symbol, "no line:", pts.map((p) => p.status || "ok").join(",")); continue; }
  for (const p of pts) if (!SAMPLE_SIZES.includes(p.usd) && p.cost != null) errs.push(Math.abs(line.a + line.b * p.usd - p.cost) * 100);
  tokens.push({ symbol: m.symbol, mint: mints[m.id], line });
  console.log(m.symbol.padEnd(12), "mcap $" + Math.round(m.marketCap).toLocaleString().padStart(10), pts.map((p) => p.cost == null ? p.status : (p.cost * 100).toFixed(1) + "%").join("  "));
}
errs.sort((a, b) => a - b);
console.log("line vs direct quote at $150 and $400 (percentage points): median", errs[Math.floor(errs.length / 2)]?.toFixed(2), "max", errs.at(-1)?.toFixed(2), "n", errs.length);
for (const cap of [300, 500]) {
  const max = maxSizeForCost(tokens, cap);
  if (!(max > 0) || max === Infinity) { console.log(`limit for ${cap / 100}%:`, max); continue; }
  const per = max / tokens.length;
  let back = 0, n = 0;
  for (const t of tokens) { const r = await roundTrip(t.mint, per); if (r.cost != null) { back += r.back; n++; } }
  console.log(`limit for ${cap / 100}%: total $${Math.floor(max)} ($${per.toFixed(0)} per token) | predicted loss ${(basketCost(tokens, max) * 100).toFixed(2)}% | quoted directly at that size: ${n === tokens.length ? ((1 - back / max) * 100).toFixed(2) + "%" : "incomplete"}`);
}
