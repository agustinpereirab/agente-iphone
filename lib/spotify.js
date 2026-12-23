// Funciones compartidas: tokens, llamadas a la API y búsqueda de playlists por nombre.
import crypto from "node:crypto";

export const SCOPES = [
  "user-read-currently-playing",
  "user-read-playback-state",
  "user-modify-playback-state",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
].join(" ");

const API = "https://api.spotify.com/v1";
const TOKEN_URL = "https://accounts.spotify.com/api/token";

// Error con un mensaje listo para leer en voz alta.
export class AgentError extends Error {
  constructor(mensaje, status = 200) {
    super(mensaje);
    this.mensaje = mensaje;
    this.status = status;
  }
}

export function env(name) {
  const value = process.env[name];
  if (!value) throw new AgentError(`Missing the ${name} environment variable in Vercel.`, 500);
  return value;
}

// Compara el secreto sin filtrar información por el tiempo de respuesta.
export function secretOk(received) {
  const expected = Buffer.from(env("AGENT_SECRET"));
  const got = Buffer.from(String(received || ""));
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

// Valor fijo para el parámetro "state" del login, derivado del secreto.
export function loginState() {
  return crypto.createHash("sha256").update(env("AGENT_SECRET")).digest("hex").slice(0, 24);
}

function basicAuth() {
  return "Basic " + Buffer.from(`${env("SPOTIFY_CLIENT_ID")}:${env("SPOTIFY_CLIENT_SECRET")}`).toString("base64");
}

export async function exchangeCode(code) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: env("SPOTIFY_REDIRECT_URI"),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AgentError(`Spotify rejected the code: ${data.error_description || data.error || res.status}`, 400);
  return data;
}

// El token de acceso dura 1 hora; se guarda en memoria mientras la función siga "caliente".
let cached = { token: null, expiresAt: 0 };

export async function accessToken() {
  if (cached.token && Date.now() < cached.expiresAt - 60_000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: env("SPOTIFY_REFRESH_TOKEN") }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.error === "invalid_grant") {
      throw new AgentError("Spotify access expired. Open /api/login on your endpoint to renew it.");
    }
    throw new AgentError(`Could not refresh the Spotify token (${data.error || res.status}).`);
  }
  cached = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cached.token;
}

const REASONS = {
  NO_ACTIVE_DEVICE: "No active Spotify device.",
  PREMIUM_REQUIRED: "Spotify says this needs Premium.",
  VOLUME_CONTROL_DISALLOW: "This device does not allow volume changes from the API.",
};

// Llamada a la API. Devuelve el JSON, o null si la respuesta no trae cuerpo.
export async function api(path, { method = "GET", body, query } = {}) {
  const url = new URL(API + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const reason = data?.error?.reason;
    const err = new AgentError(REASONS[reason] || `Spotify returned ${res.status}: ${data?.error?.message || "error"}`);
    err.httpStatus = res.status;
    err.reason = reason;
    throw err;
  }
  return data;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------- Búsqueda de playlists por nombre ----------

export function normalize(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function levenshtein(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

// Palabras de relleno que se dicen pero no son parte del nombre ("mi playlist de verano").
const FILLER = new Set(["mi", "mis", "la", "el", "los", "las", "de", "del", "a", "playlist", "lista", "my", "the", "to", "of", "list"]);

function core(s) {
  const n = normalize(s);
  const stripped = n.split(" ").filter((w) => !FILLER.has(w)).join(" ");
  return stripped || n;
}

// Puntaje de 0 a 1 entre lo que dijo el usuario y el nombre de una playlist.
export function score(said, name) {
  const a = core(said);
  const b = core(name);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.includes(a) || a.includes(b)) return 0.9;
  const wa = new Set(a.split(" "));
  const wb = new Set(b.split(" "));
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const overlap = shared / Math.max(wa.size, wb.size);
  const edit = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  return Math.max(overlap * 0.85, edit);
}

export function bestMatch(said, playlists) {
  const ranked = playlists
    .map((p) => ({ playlist: p, score: score(said, p.name) }))
    .sort((x, y) => y.score - x.score);
  return { best: ranked[0], ranked };
}

// Caché en memoria mientras la función siga "caliente": ahorra 2-3 llamadas a Spotify por pedido.
const CACHE_MS = 10 * 60 * 1000;
let meCache = { value: null, at: 0 };
let playlistsCache = { value: null, at: 0 };

export async function me() {
  if (meCache.value && Date.now() - meCache.at < CACHE_MS) return meCache.value;
  meCache = { value: await api("/me"), at: Date.now() };
  return meCache.value;
}

// Todas las playlists del usuario (paginadas de a 50, tope de 1000).
export async function myPlaylists() {
  if (playlistsCache.value && Date.now() - playlistsCache.at < CACHE_MS) return playlistsCache.value;
  const all = [];
  for (let offset = 0; offset < 1000; offset += 50) {
    const page = await api("/me/playlists", { query: { limit: 50, offset } });
    all.push(...(page?.items || []).filter(Boolean));
    if (!page?.next) break;
  }
  playlistsCache = { value: all, at: Date.now() };
  return all;
}

// Busca una playlist por nombre. Con writableOnly, solo las que el usuario puede modificar.
export async function findPlaylist(said, { writableOnly = false } = {}) {
  if (!said) throw new AgentError("You did not say which playlist.");
  let playlists = await myPlaylists();
  if (writableOnly) {
    const user = await me();
    playlists = playlists.filter((p) => p.owner?.id === user.id || p.collaborative);
  }
  if (!playlists.length) throw new AgentError("I could not find any of your playlists.");
  const { best, ranked } = bestMatch(said, playlists);
  if (best.score < 0.5) {
    const top = ranked.slice(0, 3).map((r) => r.playlist.name).join(", ");
    throw new AgentError(`No playlist matches "${said}". Closest ones: ${top}.`);
  }
  return best.playlist;
}

// ---------- Canciones ----------

export function describe(item) {
  if (!item) return "";
  if (item.type === "episode") return `${item.name} (${item.show?.name || "podcast"})`;
  const artists = (item.artists || []).map((a) => a.name).join(", ");
  return artists ? `${item.name} by ${artists}` : item.name;
}

export async function currentItem() {
  const data = await api("/me/player/currently-playing", { query: { additional_types: "episode" } });
  if (!data?.item) throw new AgentError("Nothing is playing on Spotify.");
  return data.item;
}

export async function searchTrack(query) {
  if (!query) throw new AgentError("You did not say which song.");
  const data = await api("/search", { query: { q: query, type: "track", limit: 1 } });
  const track = data?.tracks?.items?.[0];
  if (!track) throw new AgentError(`Could not find "${query}" on Spotify.`);
  return track;
}

// Elige dispositivo cuando no hay uno activo: activo, después celular, después el primero.
export async function pickDevice() {
  const data = await api("/me/player/devices");
  const devices = data?.devices || [];
  if (!devices.length) {
    const err = new AgentError("No device has Spotify open. Open Spotify and try again.");
    err.reason = "NO_DEVICE";
    throw err;
  }
  return devices.find((d) => d.is_active) || devices.find((d) => d.type === "Smartphone") || devices[0];
}

// Reproduce, y si no hay dispositivo activo reintenta eligiendo uno.
export async function playOn(body) {
  try {
    await api("/me/player/play", { method: "PUT", body });
  } catch (err) {
    if (err.reason !== "NO_ACTIVE_DEVICE" && err.httpStatus !== 404) throw err;
    const device = await pickDevice();
    await api("/me/player/play", { method: "PUT", body, query: { device_id: device.id } });
  }
}
