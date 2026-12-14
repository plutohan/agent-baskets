// Serverless form of /registry.json: the basket list, held by the CDN for a few seconds.
import { baskets } from "../server/routes.mjs";
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "method not allowed" });
  try {
    const r = await baskets();
    res.setHeader("cache-control", "public, s-maxage=10, stale-while-revalidate=30");
    res.status(r.status).setHeader("content-type", "application/json").send(r.body);
  } catch (e) { res.setHeader("cache-control", "no-store"); res.status(502).json({ error: String(e.message || e) }); }
}
