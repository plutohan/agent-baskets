// Serverless form of the /cg/* route. vercel.json rewrites /cg/<path>?<query> to /api/cg?path=<path>&<query>.
import { coingecko, cgMaxAge } from "../server/routes.mjs";
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "method not allowed" });
  const { path, ...rest } = req.query;
  const p = "/" + (Array.isArray(path) ? path.join("/") : String(path || ""));
  const qs = new URLSearchParams(Object.entries(rest).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])).toString();
  try {
    const r = await coingecko(p + (qs ? "?" + qs : ""));
    // Functions keep no memory between cold starts, so let the CDN hold good answers. Errors are never cached.
    res.setHeader("cache-control", r.status === 200 ? `public, s-maxage=${cgMaxAge(p)}, stale-while-revalidate=600` : "no-store");
    res.status(r.status).setHeader("content-type", "application/json").send(r.body);
  }
  catch (e) { res.status(502).json({ error: String(e.message || e) }); }
}
