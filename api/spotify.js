// POST /api/spotify — la tool "spotify" llamada directo desde Atajos.
// El agente nuevo (/api/agent) la usa solo como respaldo, cuando hay que abrir Spotify en el celular primero.
// Header: x-secret: <AGENT_SECRET>
// Body JSON: { "params": { "op": "...", "playlist": "...", "query": "...", "volume": 0-100 } } (o los campos sueltos)
// Respuesta: { "ok": true|false, "mensaje": "..." }
import { parseBody } from "../lib/body.js";
import { AgentError, secretOk } from "../lib/spotify.js";
import { runSpotify } from "../lib/spotifyOps.js";

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ ok: false, mensaje: "Use POST." });
    if (!secretOk(req.headers["x-secret"])) return res.status(401).json({ ok: false, mensaje: "Wrong secret." });

    console.log("body recibido:", JSON.stringify(req.body));
    const mensaje = await runSpotify(parseBody(req));
    return res.status(200).json({ ok: true, mensaje });
  } catch (err) {
    if (err instanceof AgentError) {
      const extra = err.reason === "UNKNOWN_OP" ? ` Received: ${JSON.stringify(req.body ?? null).slice(0, 200)}.` : "";
      return res.status(err.status || 200).json({ ok: false, mensaje: err.mensaje + extra });
    }
    console.error(err);
    return res.status(500).json({ ok: false, mensaje: "Something failed in the Spotify endpoint." });
  }
}
