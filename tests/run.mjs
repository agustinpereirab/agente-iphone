import { fileURLToPath } from "node:url";
// Pruebas del endpoint con una API de Spotify simulada (sin red).
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
Object.assign(process.env, {
  AGENT_SECRET: "secreto-de-prueba-123",
  SPOTIFY_CLIENT_ID: "cid",
  SPOTIFY_CLIENT_SECRET: "csecret",
  SPOTIFY_REDIRECT_URI: "https://x.vercel.app/api/callback",
  SPOTIFY_REFRESH_TOKEN: "rt",
});

// ---- Spotify simulado ----
const state = {
  tokenError: false,
  playing: { type: "track", name: "Rio - 2009 Remaster", uri: "spotify:track:rio", artists: [{ name: "Duran Duran" }] },
  activeDevice: false,
  devices: [{ id: "mac1", type: "Computer", is_active: false }, { id: "iph1", type: "Smartphone", is_active: false }],
  calls: [],
};
const playlists = [
  { id: "p1", name: "Verano 2026 ☀️", uri: "spotify:playlist:p1", owner: { id: "agus" }, collaborative: false },
  { id: "p2", name: "Gym", uri: "spotify:playlist:p2", owner: { id: "agus" }, collaborative: false },
  { id: "p3", name: "Música para estudiar", uri: "spotify:playlist:p3", owner: { id: "agus" }, collaborative: false },
  { id: "p4", name: "Today's Top Hits", uri: "spotify:playlist:p4", owner: { id: "spotify" }, collaborative: false },
];

const json = (status, obj) => new Response(obj === undefined ? null : JSON.stringify(obj), { status });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const method = opts.method || "GET";
  state.calls.push(`${method} ${u.pathname}${u.search}`);
  if (u.hostname === "itunes.apple.com") {
    const id = u.searchParams.get("id"), c = u.searchParams.get("country");
    if (id === "111" || (id === "222" && c === "us")) return json(200, { resultCount: 1, results: [{ wrapperType: "track", kind: "song", trackName: "Hungry Like the Wolf (feat. Nobody)", artistName: "Duran Duran" }] });
    return json(200, { resultCount: 0, results: [] });
  }
  if (u.hostname === "accounts.spotify.com") {
    if (state.tokenError) return json(400, { error: "invalid_grant" });
    return json(200, { access_token: "at", expires_in: 3600 });
  }
  const p = u.pathname.replace("/v1", "");
  if (p === "/me") return json(200, { id: "agus" });
  if (p === "/me/playlists") return json(200, { items: playlists, next: null });
  if (p === "/me/player/currently-playing") return state.playing ? json(200, { item: state.playing }) : new Response(null, { status: 204 });
  if (p.startsWith("/playlists/") && p.endsWith("/items") && method === "POST") return json(201, { snapshot_id: "s" });
  if (p === "/search") {
    const q = u.searchParams.get("q");
    if (q === "nada") return json(200, { tracks: { items: [] } });
    return json(200, { tracks: { items: [{ type: "track", name: "Hungry Like the Wolf", uri: "spotify:track:hltw", artists: [{ name: "Duran Duran" }] }] } });
  }
  if (p === "/me/player/play") {
    if (!state.activeDevice && !u.searchParams.get("device_id")) return json(404, { error: { status: 404, message: "No active device", reason: "NO_ACTIVE_DEVICE" } });
    return new Response(null, { status: 204 });
  }
  if (p === "/me/player/devices") return json(200, { devices: state.devices });
  if (p === "/me/player/volume") return json(403, { error: { status: 403, message: "x", reason: "VOLUME_CONTROL_DISALLOW" } });
  if (["/me/player/pause", "/me/player/next", "/me/player/previous", "/me/player/queue"].includes(p)) return new Response(null, { status: 204 });
  return json(404, { error: { status: 404, message: "ruta no simulada " + p } });
};

function mockRes() {
  return {
    statusCode: 200, body: undefined, headers: {}, location: null,
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    send(s) { this.body = s; return this; },
    setHeader(k, v) { this.headers[k] = v; },
    redirect(c, u) { this.statusCode = c; this.location = u; return this; },
  };
}
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href).then((m) => m.default);
const spotify = await imp("api/spotify.js");
const login = await imp("api/login.js");

async function call(body, secret = process.env.AGENT_SECRET, method = "POST") {
  const res = mockRes();
  await spotify({ method, headers: { "x-secret": secret }, body }, res);
  return res;
}

let passed = 0;
async function t(name, fn) { await fn(); passed++; console.log("ok  -", name); }

// El token vencido va primero, antes de que quede un token en caché.
await t("token vencido avisa que hay que renovar", async () => {
  state.tokenError = true;
  const r = await call({ op: "now_playing" });
  assert.equal(r.body.ok, false);
  assert.match(r.body.mensaje, /expired/);
  state.tokenError = false;
});
await t("secreto incorrecto → 401", async () => {
  const r = await call({ op: "pause" }, "otro");
  assert.equal(r.statusCode, 401);
});
await t("GET → 405", async () => {
  const r = await call({}, undefined, "GET");
  assert.equal(r.statusCode, 405);
});
await t("op desconocida lista las opciones", async () => {
  const r = await call({ op: "bailar" });
  assert.equal(r.body.ok, false);
  assert.match(r.body.mensaje, /add_to_playlist/);
});
await t("now_playing", async () => {
  const r = await call({ op: "now_playing" });
  assert.equal(r.body.mensaje, "Now playing Rio - 2009 Remaster by Duran Duran.");
});
await t("add_to_playlist con nombre dictado sin tilde ni emoji", async () => {
  state.calls = [];
  const r = await call({ op: "add_to_playlist", playlist: "verano 2026" });
  assert.equal(r.body.ok, true, r.body.mensaje);
  assert.match(r.body.mensaje, /Verano 2026/);
  assert.ok(state.calls.some((c) => c.startsWith("POST /v1/playlists/p1/items")));
});
await t("add_to_playlist 'musica para estudiar' (sin tilde)", async () => {
  const r = await call({ op: "add_to_playlist", playlist: "musica para estudiar" });
  assert.match(r.body.mensaje, /Música para estudiar/);
});
await t("add_to_playlist no usa playlists ajenas", async () => {
  const r = await call({ op: "add_to_playlist", playlist: "today's top hits" });
  assert.equal(r.body.ok, false);
});
await t("add_to_playlist con nombre inexistente sugiere opciones", async () => {
  const r = await call({ op: "add_to_playlist", playlist: "reggaeton viejo" });
  assert.equal(r.body.ok, false);
  assert.match(r.body.mensaje, /Closest/);
});
await t("add_to_playlist sin nada sonando", async () => {
  const saved = state.playing; state.playing = null;
  const r = await call({ op: "add_to_playlist", playlist: "gym" });
  assert.match(r.body.mensaje, /Nothing is playing/);
  state.playing = saved;
});
await t("play sin dispositivo activo elige el celular", async () => {
  state.calls = [];
  const r = await call({ op: "play", query: "hungry like the wolf" });
  assert.equal(r.body.ok, true, r.body.mensaje);
  assert.ok(state.calls.some((c) => c.includes("/me/player/play?device_id=iph1")));
});
await t("play_playlist", async () => {
  const r = await call({ op: "play_playlist", playlist: "gym" });
  assert.equal(r.body.mensaje, "Playing your playlist Gym.");
});
await t("play de algo que no existe", async () => {
  const r = await call({ op: "play", query: "nada" });
  assert.match(r.body.mensaje, /Could not find "nada"/);
});
await t("queue, pause, next, previous, resume", async () => {
  for (const op of ["queue", "pause", "next", "previous", "resume"]) {
    const r = await call({ op, query: "rio" });
    assert.equal(r.body.ok, true, `${op}: ${r.body.mensaje}`);
  }
});
await t("volume en iPhone devuelve mensaje claro", async () => {
  const r = await call({ op: "volume", volume: 40 });
  assert.match(r.body.mensaje, /does not allow volume/);
});
await t("body como texto JSON también funciona", async () => {
  const r = await call(JSON.stringify({ op: "now_playing" }));
  assert.equal(r.body.ok, true);
});
await t("login redirige a Spotify con los permisos", async () => {
  const res = mockRes();
  login({ query: { key: process.env.AGENT_SECRET } }, res);
  assert.equal(res.statusCode, 302);
  assert.match(res.location, /accounts\.spotify\.com\/authorize/);
  assert.match(res.location, /playlist-modify-private/);
});
await t("login sin key → 401", async () => {
  const res = mockRes();
  login({ query: {} }, res);
  assert.equal(res.statusCode, 401);
});

console.log(`\n${passed} pruebas pasaron`);

const { score } = await import(pathToFileURL(path.join(root, "lib/spotify.js")).href);
await t("'mi playlist de verano' coincide con 'Verano 2026 ☀️'", async () => {
  assert.ok(score("mi playlist de verano", "Verano 2026 ☀️") >= 0.9);
});
await t("'gim' (mal dictado) coincide con 'Gym'", async () => {
  assert.ok(score("gim", "Gym") >= 0.5);
});
await t("'la de estudiar' coincide con 'Música para estudiar'", async () => {
  assert.ok(score("la de estudiar", "Música para estudiar") >= 0.9);
});
console.log(`\n${passed} pruebas pasaron en total`);

await t("params como texto JSON (lo que manda Atajos con Shortcut Input)", async () => {
  const r = await call({ params: '{"op":"now_playing"}' });
  assert.equal(r.body.ok, true, r.body.mensaje);
});
await t("params como objeto anidado", async () => {
  const r = await call({ params: { op: "add_to_playlist", playlist: "gym" } });
  assert.match(r.body.mensaje, /Gym/);
});
await t("op con el diccionario entero adentro", async () => {
  const r = await call({ op: '{"op":"pause"}' });
  assert.equal(r.body.mensaje, "Paused.");
});
await t("op con mayúsculas y espacio ('Now Playing')", async () => {
  const r = await call({ op: "Now Playing" });
  assert.equal(r.body.ok, true);
});
await t("campos vacíos de arriba no pisan los de params", async () => {
  const r = await call({ op: "", playlist: "", params: '{"op":"play_playlist","playlist":"gym"}' });
  assert.equal(r.body.mensaje, "Playing your playlist Gym.");
});
await t("op vacío muestra qué se recibió", async () => {
  const r = await call({ op: "" });
  assert.match(r.body.mensaje, /Received:/);
});
console.log(`\n${passed} pruebas pasaron (con las nuevas)`);

await t("'my summer playlist' (inglés) coincide con 'Verano 2026'? no: debe sugerir", async () => {
  const r = await call({ op: "add_to_playlist", playlist: "my gym playlist" });
  assert.match(r.body.mensaje, /Added .* to Gym/);
});
console.log(`\n${passed} pruebas pasaron (versión en inglés)`);

await t("add_song_to_playlist (lo que reconoce Shazam)", async () => {
  state.calls = [];
  const r = await call({ op: "add_song_to_playlist", query: "Hungry Like the Wolf Duran Duran", playlist: "gym" });
  assert.equal(r.body.mensaje, "Added Hungry Like the Wolf by Duran Duran to Gym.");
  assert.ok(state.calls.some((c) => c.startsWith("POST /v1/playlists/p2/items")));
});
console.log(`\n${passed} pruebas de spotify pasaron (con Shazam)`);

await t("shazam con ID y playlist → busca en Apple y agrega", async () => {
  process.env.COUNTRY = "UY";
  state.calls = [];
  const r = await call({ op: "shazam", apple_music_id: "111", playlist: "gym" });
  assert.equal(r.body.mensaje, "Added Hungry Like the Wolf by Duran Duran to Gym.");
  assert.ok(state.calls.includes("GET /lookup?id=111&country=uy"));
  assert.ok(state.calls.some((c) => c.startsWith("GET /v1/search?q=Hungry+Like+the+Wolf+Duran+Duran")), state.calls.join("\n"));
  assert.ok(state.calls.some((c) => c.startsWith("POST /v1/playlists/p2/items")));
});
await t("shazam sin playlist → solo dice qué tema es, sin tocar Spotify", async () => {
  state.calls = [];
  const r = await call({ op: "shazam", apple_music_id: 111 });
  assert.equal(r.body.mensaje, "That's Hungry Like the Wolf (feat. Nobody) by Duran Duran.");
  assert.ok(!state.calls.some((c) => c.includes("/v1/")));
});
await t("shazam: si no está en la tienda de UY, prueba la de EE.UU.", async () => {
  state.calls = [];
  const r = await call({ op: "shazam", apple_music_id: "id 222" });
  assert.equal(r.body.mensaje, "That's Hungry Like the Wolf (feat. Nobody) by Duran Duran.");
  assert.deepEqual(state.calls.filter((c) => c.includes("/lookup")), ["GET /lookup?id=222&country=uy", "GET /lookup?id=222&country=us"]);
});
await t("shazam con ID desconocido o vacío avisa", async () => {
  let r = await call({ op: "shazam", apple_music_id: "999" });
  assert.equal(r.body.ok, false);
  assert.match(r.body.mensaje, /Apple did not return/);
  r = await call({ op: "shazam", apple_music_id: "" });
  assert.match(r.body.mensaje, /did not send a song ID/);
});
console.log(`\n${passed} pruebas de spotify pasaron (con Shazam por Apple Music ID)`);
