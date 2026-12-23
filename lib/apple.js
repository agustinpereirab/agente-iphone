// Shazam en Atajos solo entrega el Apple Music ID. Con la API pública de búsqueda de Apple
// (sin clave) se obtiene el nombre y el artista. Se prueba primero la tienda de tu país y después la de EE.UU.
import { AgentError } from "./spotify.js";

export async function lookupSong(rawId) {
  const id = String(rawId ?? "").replace(/\D/g, "");
  if (!id) throw new AgentError("Shazam did not send a song ID.");
  const countries = [...new Set([(process.env.COUNTRY || "").toLowerCase(), "us"].filter(Boolean))];
  for (const country of countries) {
    let data;
    try {
      const res = await fetch(`https://itunes.apple.com/lookup?id=${id}&country=${country}`);
      if (!res.ok) continue;
      data = await res.json();
    } catch {
      continue;
    }
    const song = (data?.results || []).find((r) => r.wrapperType === "track" || r.kind === "song");
    if (song?.trackName) return { name: song.trackName, artist: song.artistName || "" };
  }
  throw new AgentError("Shazam recognized the song but Apple did not return its name.");
}

// "Song (feat. X)" o "Song [feat. X]" → "Song": Spotify encuentra mejor sin los invitados.
export function cleanTitle(name) {
  return name.replace(/\s*[([](feat\.|featuring|with)[^)\]]*[)\]]/gi, "").trim();
}
