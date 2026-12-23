// GET /api/callback — Spotify vuelve acá después de que autorizás.
// Muestra el refresh token para que lo pegues en Vercel como SPOTIFY_REFRESH_TOKEN.
import { AgentError, exchangeCode, loginState } from "../lib/spotify.js";

const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(title, body) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5}
textarea{width:100%;height:120px;font-family:monospace;font-size:13px}</style></head>
<body><h1>${escape(title)}</h1>${body}</body></html>`;
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  try {
    const { code, state, error } = req.query || {};
    if (error) return res.status(400).send(page("Autorización cancelada", `<p>Spotify respondió: ${escape(error)}</p>`));
    if (!code || state !== loginState()) return res.status(400).send(page("Algo no coincide", "<p>Volvé a entrar por /api/login.</p>"));

    const tokens = await exchangeCode(code);
    return res.status(200).send(
      page(
        "Listo: copiá tu refresh token",
        `<ol>
<li>Copiá el texto de abajo completo.</li>
<li>En Vercel: Settings → Environment Variables → <b>SPOTIFY_REFRESH_TOKEN</b> → pegalo.</li>
<li>Hacé <b>Redeploy</b> para que tome el valor nuevo.</li>
</ol>
<textarea readonly onclick="this.select()">${escape(tokens.refresh_token || "")}</textarea>
<p>Este permiso dura 6 meses. Cuando venza, volvé a entrar a /api/login.</p>`
      )
    );
  } catch (err) {
    const msg = err instanceof AgentError ? err.mensaje : "Error inesperado.";
    return res.status(500).send(page("No se pudo completar", `<p>${escape(msg)}</p>`));
  }
}
