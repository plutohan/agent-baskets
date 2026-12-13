import { config } from "../server/routes.mjs";
export default function handler(req, res) { res.status(200).json(config()); }
