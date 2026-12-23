// GET /api/login?key=<AGENT_SECRET>
// Te manda a Spotify a autorizar la app. Se usa una vez, y de nuevo cada 6 meses.
import { AgentError, SCOPES, env, loginState, secretOk } from "../lib/spotify.js";

export default function handler(req, res) {
  try {
    if (!secretOk(req.query?.key)) return res.status(401).send("Falta ?key=<AGENT_SECRET> o es incorrecta.");
    const url = new URL("https://accounts.spotify.com/authorize");
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: env("SPOTIFY_CLIENT_ID"),
      scope: SCOPES,
      redirect_uri: env("SPOTIFY_REDIRECT_URI"),
      state: loginState(),
      show_dialog: "true",
    }).toString();
    return res.redirect(302, url.toString());
  } catch (err) {
    const msg = err instanceof AgentError ? err.mensaje : "Error inesperado.";
    return res.status(500).send(msg);
  }
}
