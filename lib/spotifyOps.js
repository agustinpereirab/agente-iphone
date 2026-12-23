// Operaciones de Spotify. Las usan /api/spotify (desde Atajos) y /api/agent (el cerebro).
import { AgentError, api, currentItem, describe, findPlaylist, playOn, searchTrack } from "./spotify.js";
import { cleanTitle, lookupSong } from "./apple.js";

export const OPS = {
  async now_playing() {
    const item = await currentItem();
    return `Now playing ${describe(item)}.`;
  },

  async add_to_playlist({ playlist }) {
    const item = await currentItem();
    const target = await findPlaylist(playlist, { writableOnly: true });
    await api(`/playlists/${target.id}/items`, { method: "POST", body: { uris: [item.uri] } });
    return `Added ${describe(item)} to ${target.name}.`;
  },

  // Agrega un tema buscado por nombre (por ejemplo, lo que reconoció Shazam) a una playlist tuya
  async add_song_to_playlist({ query, playlist }) {
    const track = await searchTrack(query);
    const target = await findPlaylist(playlist, { writableOnly: true });
    await api(`/playlists/${target.id}/items`, { method: "POST", body: { uris: [track.uri] } });
    return `Added ${describe(track)} to ${target.name}.`;
  },

  // Lo usa el atajo recognize_music: recibe el Apple Music ID de Shazam (o título y artista)
  // y, si hay playlist, agrega el tema a esa playlist.
  async shazam({ apple_music_id, title, artist, playlist }) {
    const song = title ? { name: String(title), artist: String(artist || "") } : await lookupSong(apple_music_id);
    const label = song.artist ? `${song.name} by ${song.artist}` : song.name;
    if (!playlist || !String(playlist).trim()) return `That's ${label}.`;
    const target = await findPlaylist(playlist, { writableOnly: true });
    let track;
    try {
      track = await searchTrack(`${cleanTitle(song.name)} ${song.artist}`.trim());
    } catch (err) {
      if (err instanceof AgentError) return `That's ${label}, but I could not find it on Spotify.`;
      throw err;
    }
    await api(`/playlists/${target.id}/items`, { method: "POST", body: { uris: [track.uri] } });
    return `Added ${describe(track)} to ${target.name}.`;
  },

  async play({ query }) {
    const track = await searchTrack(query);
    await playOn({ uris: [track.uri] });
    return `Playing ${describe(track)}.`;
  },

  async play_playlist({ playlist }) {
    const target = await findPlaylist(playlist);
    await playOn({ context_uri: target.uri });
    return `Playing your playlist ${target.name}.`;
  },

  async queue({ query }) {
    const track = await searchTrack(query);
    await api("/me/player/queue", { method: "POST", query: { uri: track.uri } });
    return `Queued ${describe(track)}.`;
  },

  async pause() {
    await api("/me/player/pause", { method: "PUT" });
    return "Paused.";
  },

  async resume() {
    await playOn(undefined);
    return "Resumed.";
  },

  async next() {
    await api("/me/player/next", { method: "POST" });
    return "Skipped.";
  },

  async previous() {
    await api("/me/player/previous", { method: "POST" });
    return "Previous track.";
  },

  async volume({ volume }) {
    const n = Math.round(Number(volume));
    if (!Number.isFinite(n)) throw new AgentError("I did not get the volume.");
    const v = Math.min(100, Math.max(0, n));
    await api("/me/player/volume", { method: "PUT", query: { volume_percent: v } });
    return `Volume set to ${v} percent.`;
  },
};

export const OP_NAMES = Object.keys(OPS);
// Ops que Claude puede elegir. shazam la llama solo el atajo, con el ID que da el celular.
export const AGENT_OP_NAMES = OP_NAMES.filter((op) => op !== "shazam");

export function normalizeOp(op) {
  return String(op || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z_]/g, "");
}

// Devuelve la frase del resultado, o tira AgentError (con .reason si Spotify dio una).
export async function runSpotify(body) {
  const op = normalizeOp(body.op);
  const run = OPS[op];
  if (!run) {
    const err = new AgentError(`Unknown operation "${op}". Options: ${OP_NAMES.join(", ")}.`);
    err.reason = "UNKNOWN_OP";
    throw err;
  }
  return run(body);
}
