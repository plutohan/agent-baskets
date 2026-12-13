// Serverless form of /rpc/mainnet and /rpc/registry. vercel.json rewrites /rpc/<which> to /api/rpc?which=<which>.
import { rpc } from "../server/routes.mjs";
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  let call = req.body;
  if (typeof call === "string") { try { call = JSON.parse(call); } catch { return res.status(400).json({ error: "bad json" }); } }
  try { const r = await rpc(String(req.query.which || ""), call); res.status(r.status).setHeader("content-type", "application/json").send(r.body); }
  catch (e) { res.status(502).json({ error: String(e.message || e) }); }
}
