import { fileURLToPath } from "node:url";
// Pruebas de /api/agent con Claude, Spotify y Open-Meteo simulados.
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
Object.assign(process.env, {
  AGENT_SECRET: "secreto-de-prueba-123",
  ANTHROPIC_API_KEY: "sk-test",
  SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "cs", SPOTIFY_REDIRECT_URI: "https://x/api/callback", SPOTIFY_REFRESH_TOKEN: "rt",
  HOME_CITY: "Montevideo",
});

// ---- Claude simulado: devuelve lo que diga "nextReply" ----
let nextReply = null;
let replyQueue = [];            // si tiene elementos, se usan en orden: { content, stop_reason }
let claudeCalls = [];
let lastClaudeRequest = null;
let claudeStatus = 200;
const tool = (name, input) => ({ type: "tool_use", id: "toolu_" + name, name, input });

// ---- Spotify simulado ----
const sp = { devices: [{ id: "iph1", type: "Smartphone", is_active: false }], active: false };
const playlists = ["A", "B", "C", "D", "E", "F"].map((n) => ({ id: "id" + n, name: n, uri: "spotify:playlist:id" + n, owner: { id: "agus" } }));

const J = (status, o) => new Response(o === undefined ? null : JSON.stringify(o), { status });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const method = opts.method || "GET";
  if (u.hostname === "api.anthropic.com") {
    lastClaudeRequest = { headers: opts.headers, body: JSON.parse(opts.body) };
    claudeCalls.push(lastClaudeRequest.body);
    if (claudeStatus !== 200) return J(claudeStatus, { error: { message: "overloaded" } });
    if (replyQueue.length) return J(200, replyQueue.shift());
    const hasTool = (nextReply || []).some((b) => b.type === "tool_use");
    return J(200, { content: nextReply, stop_reason: hasTool ? "tool_use" : "end_turn" });
  }
  if (u.hostname === "accounts.spotify.com") return J(200, { access_token: "at", expires_in: 3600 });
  if (u.hostname === "api.spotify.com") {
    const p = u.pathname.replace("/v1", "");
    if (p === "/me") return J(200, { id: "agus" });
    if (p === "/me/playlists") return J(200, { items: playlists, next: null });
    if (p === "/me/player/currently-playing") return J(200, { item: { type: "track", name: "Rio", uri: "spotify:track:rio", artists: [{ name: "Duran Duran" }] } });
    if (p.startsWith("/playlists/") && method === "POST") return J(201, { snapshot_id: "s" });
    if (p === "/search") return J(200, { tracks: { items: [{ type: "track", name: "Hungry Like the Wolf", uri: "spotify:track:h", artists: [{ name: "Duran Duran" }] }] } });
    if (p === "/me/player/devices") return J(200, { devices: sp.devices });
    if (p === "/me/player/play") {
      if (!sp.active && !u.searchParams.get("device_id")) return J(404, { error: { status: 404, message: "x", reason: "NO_ACTIVE_DEVICE" } });
      return new Response(null, { status: 204 });
    }
    if (p === "/me/player/pause") {
      if (!sp.active) return J(404, { error: { status: 404, message: "x", reason: "NO_ACTIVE_DEVICE" } });
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 204 });
  }
  if (u.hostname.startsWith("geocoding")) {
    return J(200, { results: [{ name: u.searchParams.get("name"), country: "Spain", latitude: 1, longitude: 2, timezone: "Europe/Madrid" }] });
  }
  if (u.hostname === "api.open-meteo.com") {
    const d = u.searchParams.get("start_date");
    const hrs = Array.from({ length: 24 }, (_, i) => i);
    return J(200, { hourly: { time: hrs.map((h) => `${d}T${String(h).padStart(2, "0")}:00`), temperature_2m: hrs.map(() => 10), precipitation_probability: hrs.map(() => 0), weather_code: hrs.map(() => 0) } });
  }
  return J(404, {});
};

const handler = (await import(pathToFileURL(path.join(root, "api/agent.js")).href)).default;
const mk = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } });
async function call(body, secret = process.env.AGENT_SECRET) {
  const r = mk(); await handler({ method: "POST", headers: { "x-secret": secret }, body }, r); return r;
}
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log("ok  -", name); };

await t("pregunta → texto, sin acciones, hablar=true", async () => {
  nextReply = [{ type: "text", text: "Canberra." }];
  const r = await call({ texto: "what's the capital of Australia" });
  assert.deepEqual([r.body.ok, r.body.mensaje, r.body.acciones.length, r.body.hablar], [true, "Canberra.", 0, true]);
});
await t("pedido a Claude: modelo rápido, esfuerzo bajo, sin razonamiento, versión 2026-10-21, 7 tools", async () => {
  const b = lastClaudeRequest.body;
  assert.equal(b.model, "claude-haiku-5-5");
  assert.deepEqual(b.output_config, { effort: "low" });
  assert.deepEqual(b.thinking, { type: "disabled" });
  assert.equal(lastClaudeRequest.headers["anthropic-version"], "2026-10-21");
  assert.equal(b.tools.length, 9);
  const ws = b.tools.find((x) => x.name === "web_search");
  assert.ok(!b.tools.find((x) => x.name === "spotify").input_schema.properties.op.enum.includes("shazam"));
  assert.equal(ws.type, "web_search_20250305");
  assert.equal(ws.max_uses, 2);
  assert.deepEqual(ws.user_location, { type: "approximate", timezone: "America/Montevideo", city: "Montevideo" });
  assert.equal(b.temperature, undefined);
  assert.match(b.messages[0].content, /User's current city: Montevideo/);
});
await t("spotify se resuelve en el servidor", async () => {
  nextReply = [tool("spotify", { op: "now_playing" })];
  const r = await call({ texto: "what's playing" });
  assert.equal(r.body.mensaje, "Now playing Rio by Duran Duran.");
  assert.equal(r.body.acciones.length, 0);
  assert.equal(r.body.hablar, false);
});
await t("add_to_playlist con nombre exacto B", async () => {
  nextReply = [tool("spotify", { op: "add_to_playlist", playlist: "B" })];
  const r = await call({ texto: "add this to bravo" });
  assert.equal(r.body.mensaje, "Added Rio by Duran Duran to B.");
});
await t("clima se resuelve en el servidor", async () => {
  nextReply = [tool("weather", { lugar: "Madrid", fecha: "2099-01-02", desde: 12, hasta: 19 })];
  const r = await call({ texto: "weather in madrid" });
  assert.match(r.body.mensaje, /^Madrid, Spain, .* 12h-19h: 10°C, clear sky, 0% chance of rain\.$/);
});
await t("varias acciones: servidor + celular en orden", async () => {
  sp.active = true;
  nextReply = [tool("spotify", { op: "pause" }), tool("start_timer", { minutos: 10 }), tool("add_alarm", { hora: "07:30", etiqueta: "class" })];
  const r = await call({ texto: "pause and timer 10 and alarm 7:30" });
  assert.equal(r.body.mensaje, "Paused.");
  assert.deepEqual(r.body.acciones, [
    { accion: "start_timer", params: { minutos: 10 } },
    { accion: "add_alarm", params: { hora: "07:30", etiqueta: "class" } },
  ]);
  sp.active = false;
});
await t("whatsapp y parked car pasan al celular", async () => {
  nextReply = [tool("whatsapp_message_recipient", { contact: "Fede", message: "llego en 10" }), tool("get_parked_car", {})];
  const r = await call({ texto: "x" });
  assert.deepEqual(r.body.acciones.map((a) => a.accion), ["whatsapp_message_recipient", "get_parked_car"]);
});
await t("play sin ningún dispositivo → el celular abre Spotify (acción de respaldo)", async () => {
  sp.devices = [];
  nextReply = [tool("spotify", { op: "play", query: "hungry like the wolf" })];
  const r = await call({ texto: "play hungry like the wolf" });
  assert.deepEqual(r.body.acciones, [{ accion: "spotify", params: { op: "play", query: "hungry like the wolf" } }]);
  assert.equal(r.body.mensaje, "");
  sp.devices = [{ id: "iph1", type: "Smartphone", is_active: false }];
});
await t("pause sin dispositivo → mensaje, sin respaldo", async () => {
  nextReply = [tool("spotify", { op: "pause" })];
  const r = await call({ texto: "pause" });
  assert.equal(r.body.mensaje, "No active Spotify device.");
  assert.equal(r.body.acciones.length, 0);
});
await t("'ahora' y 'aqui' del celular llegan al prompt", async () => {
  nextReply = [{ type: "text", text: "ok" }];
  await call({ params: '{"texto":"hi"}', ahora: "2026-12-20T16:17:00-03:00", aqui: "Punta del Este" });
  assert.match(lastClaudeRequest.body.messages[0].content, /Current time: 2026-12-20T16:17:00-03:00\nUser's current city: Punta del Este\nRequest: hi/);
});
await t("AGENT_EXTRA_PROMPT se agrega al sistema", async () => {
  process.env.AGENT_EXTRA_PROMPT = "Playlist A is the gym playlist.";
  nextReply = [{ type: "text", text: "ok" }];
  await call({ texto: "hi" });
  assert.match(lastClaudeRequest.body.system, /Playlist A is the gym playlist\./);
  delete process.env.AGENT_EXTRA_PROMPT;
});
await t("texto vacío", async () => {
  const r = await call({ texto: "  " });
  assert.equal(r.body.mensaje, "I did not hear anything.");
});
await t("error de la API de Claude → mensaje claro", async () => {
  claudeStatus = 529;
  const r = await call({ texto: "hi" });
  assert.equal(r.body.ok, false);
  assert.match(r.body.mensaje, /Claude API error 529: overloaded/);
  claudeStatus = 200;
});
await t("falta la API key → mensaje claro", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const r = await call({ texto: "hi" });
  assert.match(r.body.mensaje, /ANTHROPIC_API_KEY/);
  process.env.ANTHROPIC_API_KEY = "sk-test";
});
await t("con Sonnet no manda thinking disabled", async () => {
  process.env.ANTHROPIC_MODEL = "claude-sonnet-5-5";
  nextReply = [{ type: "text", text: "ok" }];
  await call({ texto: "hi" });
  assert.equal(lastClaudeRequest.body.thinking, undefined);
  delete process.env.ANTHROPIC_MODEL;
});
await t("secreto incorrecto", async () => {
  const r = await call({ texto: "hi" }, "nope");
  assert.equal(r.statusCode, 401);
});
console.log(`\n${n} pruebas del agente pasaron`);

// ---------- Búsqueda web y Shazam ----------
const search = (id, q) => [
  { type: "text", text: "Let me look that up." },
  { type: "server_tool_use", id, name: "web_search", input: { query: q } },
  { type: "web_search_tool_result", tool_use_id: id, content: [{ type: "web_search_result", url: "https://www.ovacion.com.uy/x", title: "t", encrypted_content: "e" }] },
];
await t("búsqueda web: respuesta sin el 'let me look', con fuente", async () => {
  claudeCalls = [];
  replyQueue = [{ stop_reason: "end_turn", content: [
    ...search("srv1", "peñarol result"),
    { type: "text", text: "Peñarol won 2-1 ", citations: [{ type: "web_search_result_location", url: "https://www.ovacion.com.uy/x", title: "t", cited_text: "..." }] },
    { type: "text", text: "against Nacional." },
  ] }];
  const r = await call({ texto: "who won the peñarol game" });
  assert.equal(r.body.mensaje, "Peñarol won 2-1 against Nacional.\nSource: ovacion.com.uy");
  assert.equal(r.body.hablar, true);
  assert.equal(r.body.tiempos.busquedas, 1);
  assert.equal(claudeCalls.length, 1);
});
await t("pause_turn: se reenvía y se junta la respuesta", async () => {
  claudeCalls = [];
  replyQueue = [
    { stop_reason: "pause_turn", content: search("srv2", "x") },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Opens at 8.", citations: [{ url: "https://tiendainglesa.com.uy/a" }] }] },
  ];
  const r = await call({ texto: "when does tienda inglesa open" });
  assert.equal(r.body.mensaje, "Opens at 8.\nSource: tiendainglesa.com.uy");
  assert.equal(claudeCalls.length, 2);
  assert.equal(claudeCalls[1].messages.at(-1).role, "assistant");
});
await t("búsqueda pendiente + tool nuestra → se mandan resultados y sigue", async () => {
  sp.active = true;
  claudeCalls = [];
  replyQueue = [
    { stop_reason: "tool_use", content: [
      { type: "server_tool_use", id: "srv3", name: "web_search", input: { query: "news" } },
      tool("spotify", { op: "pause" }),
    ] },
    { stop_reason: "end_turn", content: [...search("srv3", "news"), { type: "text", text: "Big news today.", citations: [{ url: "https://elpais.com.uy/n" }] }] },
  ];
  const r = await call({ texto: "pause and tell me the news" });
  assert.equal(r.body.mensaje, "Paused.\nBig news today.\nSource: elpais.com.uy");
  assert.equal(claudeCalls.length, 2);
  const last = claudeCalls[1].messages.at(-1);
  assert.equal(last.role, "user");
  assert.equal(last.content[0].type, "tool_result");
  assert.equal(last.content[0].content, "Paused.");
  sp.active = false;
});
await t("recognize_music va al celular con la playlist", async () => {
  nextReply = [tool("recognize_music", { playlist: "B" })];
  const r = await call({ texto: "what's this song, add it to bravo" });
  assert.deepEqual(r.body.acciones, [{ accion: "recognize_music", params: { playlist: "B" } }]);
});
console.log(`\n${n} pruebas del agente pasaron (con búsqueda y Shazam)`);
