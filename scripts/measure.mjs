// Measurement: for one mixed basket, how well can the cost at a size be predicted from two sampled sizes,
// and does one token dominate the basket's cost? Usage: node scripts/measure.mjs <category> <out.json>
import { solanaMints, categoryMembers, costCurve } from "../lib/engine.mjs";
import { writeFileSync } from "node:fs";
const [category, out] = process.argv.slice(2);
const t0 = Date.now();
const mints = await solanaMints();
const members = (await categoryMembers(category)).filter((m) => mints[m.id] && m.marketCap >= 150000);
const basket = [...members].sort((a, b) => b.volume24h - a.volume24h).slice(0, 10);
console.log(category, "members", members.length, "| basket = top 10 by 24h volume | setup", ((Date.now() - t0) / 1000).toFixed(1), "s");
const sizes = [50, 100, 200, 400, 800];
const rows = [];
for (const m of basket) {
  const t = Date.now();
  const curve = await costCurve(mints[m.id], sizes);
  rows.push({ ...m, mint: mints[m.id], curve });
  console.log(m.symbol.padEnd(10), "mcap $" + Math.round(m.marketCap).toLocaleString().padStart(12), curve.map((p) => p.cost == null ? p.status : (p.cost * 100).toFixed(2) + "%").join("  "), "|", ((Date.now() - t) / 1000).toFixed(0), "s");
}
writeFileSync(out, JSON.stringify({ category, sizes, rows }));
// Predict 100, 200 and 400 from the 50 and 800 samples with a straight line in size (fee + impact proportional to size).
let errs = [];
for (const r of rows) {
  const p = Object.fromEntries(r.curve.filter((x) => x.cost != null).map((x) => [x.usd, x.cost]));
  if (p[50] == null || p[800] == null) continue;
  for (const s of [100, 200, 400]) if (p[s] != null) errs.push(Math.abs(p[50] + (p[800] - p[50]) * (s - 50) / 750 - p[s]) * 100);
}
errs.sort((a, b) => a - b);
console.log("straight-line prediction error (percentage points): median", errs[Math.floor(errs.length / 2)]?.toFixed(2), "max", errs.at(-1)?.toFixed(2), "n", errs.length);
for (const s of sizes) {
  const cs = rows.map((r) => r.curve.find((x) => x.usd === s)?.cost).filter((c) => c != null);
  const mean = cs.reduce((a, b) => a + b, 0) / cs.length, worst = Math.max(...cs);
  const without = (cs.reduce((a, b) => a + b, 0) - worst) / (cs.length - 1);
  console.log(`$${s} per token: basket ${(mean * 100).toFixed(2)}% | worst token ${(worst * 100).toFixed(2)}% | basket without it ${(without * 100).toFixed(2)}%`);
}
console.log("total", ((Date.now() - t0) / 1000).toFixed(0), "s");
