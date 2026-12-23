// POST /api/weather — clima directo desde Atajos (el agente nuevo lo resuelve solo, sin pasar por acá).
// Header: x-secret: <AGENT_SECRET>
// Body JSON: { "params": { "lugar": "Madrid", "fecha": "2026-12-21", "desde": 12, "hasta": 19 }, "aqui": "Montevideo" }
import { parseBody } from "../lib/body.js";
import { secretOk } from "../lib/spotify.js";
import { WeatherError, forecast } from "../lib/weather.js";

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ ok: false, mensaje: "Use POST." });
    if (!secretOk(req.headers["x-secret"])) return res.status(401).json({ ok: false, mensaje: "Wrong secret." });
    const mensaje = await forecast(parseBody(req));
    return res.status(200).json({ ok: true, mensaje });
  } catch (err) {
    if (err instanceof WeatherError) return res.status(200).json({ ok: false, mensaje: err.message });
    console.error(err);
    return res.status(500).json({ ok: false, mensaje: "Something failed in the weather endpoint." });
  }
}
