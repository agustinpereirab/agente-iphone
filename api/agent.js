// POST /api/agent — el cerebro del agente.
// El atajo manda lo que dictaste; acá Claude decide qué hacer, se ejecutan las tools de servidor
// (Spotify, clima y búsqueda web) y se devuelven al celular solo las acciones que tiene que hacer el iPhone.
//
// Header: x-secret: <AGENT_SECRET>
// Body JSON: { "texto": "pause the music and set a timer for 10 minutes", "ahora": "2026-12-20T16:17:00-03:00", "aqui": "Montevideo" }
//   ahora y aqui son opcionales (si faltan: hora de TIMEZONE y ciudad HOME_CITY).
// Respuesta:
//   { "ok": true,
//     "mensaje": "Paused.",                       ← resultados de Spotify/clima o la respuesta a una pregunta
//     "acciones": [ { "accion": "start_timer", "params": { "minutos": 10 } } ],   ← para el iPhone
//     "hablar": false,                            ← true si es solo una respuesta a una pregunta
//     "tiempos": { "claude_ms": 900, "tools_ms": 300 } }
import { parseBody } from "../lib/body.js";
import { callClaude } from "../lib/claude.js";
import { AgentError, secretOk } from "../lib/spotify.js";
import { OP_NAMES, normalizeOp, runSpotify, AGENT_OP_NAMES } from "../lib/spotifyOps.js";
import { WeatherError, forecast } from "../lib/weather.js";

const SYSTEM = `You are a voice assistant that runs on the user's iPhone. The user dictates a request and you act by calling tools.

Rules:
- Call one tool per thing the user asked for, in the order they asked. Several tool calls in one reply is fine.
- If the user asks a question instead of an action, answer in plain text in one or two short sentences.
- For questions about current or changing information (news, scores, results, prices, opening hours, events, people's current roles), use web_search first. For stable knowledge, math or definitions, answer directly without searching.
- Answers are read on a phone notification: no lists, no links, no markdown.
- Never ask follow-up questions. If something is missing, choose the most reasonable default.
- When you call tools, write no text.
- Reply in English. WhatsApp message text goes in Rioplatense Spanish unless the user asks for another language.
- Dictation often mishears words: interpret the request by its meaning.

Spotify playlists: always pass the EXACT name: A, B, C, D, E, F.
The user may say letters or NATO words, and dictation mishears them:
"a / alpha" → A, "b / be / bee / bravo" → B, "c / see / sea / charlie" → C,
"d / dee / the d / delta" → D, "e / echo" → E, "f / eff / foxtrot" → F.

Weather: morning = 6-12, afternoon = 12-19, evening = 19-23. Omit desde/hasta if no time of day is mentioned.
Use the current time below to resolve dates like "tomorrow" or "Friday".`;

const TOOLS = [
  {
    name: "spotify",
    description: "Control Spotify: what is playing, add the current song to a playlist, play a song or one of the user's playlists, queue a song, pause, resume, next, previous, volume.",
    input_schema: {
      type: "object",
      properties: {
        op: { type: "string", enum: AGENT_OP_NAMES },
        playlist: { type: "string", description: "Exact playlist name (A-F), for add_to_playlist and play_playlist" },
        query: { type: "string", description: "Song and artist, for play and queue" },
        volume: { type: "integer", minimum: 0, maximum: 100 },
      },
      required: ["op"],
    },
  },
  {
    name: "weather",
    description: "Weather forecast for a city and time window, up to 16 days ahead.",
    input_schema: {
      type: "object",
      properties: {
        lugar: { type: "string", description: "City as the user said it. Omit for the user's current city." },
        fecha: { type: "string", description: "YYYY-MM-DD" },
        desde: { type: "integer", minimum: 0, maximum: 23 },
        hasta: { type: "integer", minimum: 0, maximum: 23 },
      },
    },
  },
  {
    name: "add_alarm",
    description: "Create an alarm on the phone.",
    input_schema: {
      type: "object",
      properties: {
        hora: { type: "string", description: "HH:mm, 24h" },
        etiqueta: { type: "string", description: "Short label" },
      },
      required: ["hora"],
    },
  },
  {
    name: "start_timer",
    description: "Start a countdown timer on the phone.",
    input_schema: {
      type: "object",
      properties: { minutos: { type: "number", description: "Minutes, decimals allowed (90 seconds = 1.5)" } },
      required: ["minutos"],
    },
  },
  {
    name: "whatsapp_message_recipient",
    description: "Open WhatsApp with a message ready to send to a contact.",
    input_schema: {
      type: "object",
      properties: {
        contact: { type: "string", description: "Contact name exactly as the user said it" },
        message: { type: "string", description: "Message text, in Rioplatense Spanish unless the user asks otherwise" },
      },
      required: ["contact", "message"],
    },
  },
  {
    name: "recognize_music",
    description: "Identify the song playing around the user with Shazam. If the user wants it saved, set playlist to the exact playlist name (A-F).",
    input_schema: {
      type: "object",
      properties: { playlist: { type: "string", description: "Exact playlist name to add the song to. Omit to only identify it." } },
    },
  },
  {
    name: "get_parked_car",
    description: "Tell the user where they parked the car.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "set_parked_car",
    description: "Save the current location as where the car is parked.",
    input_schema: { type: "object", properties: {} },
  },
];

const DEVICE_TOOLS = new Set(["add_alarm", "start_timer", "whatsapp_message_recipient", "recognize_music", "get_parked_car", "set_parked_car"]);
const PLAY_OPS = new Set(["play", "play_playlist", "resume"]);

function nowString(timeZone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date());
}

function systemPrompt() {
  const extra = process.env.AGENT_EXTRA_PROMPT ? `\n\nAlso:\n${process.env.AGENT_EXTRA_PROMPT}` : "";
  return SYSTEM + extra;
}

// Búsqueda web de la API de Claude. La versión básica es la más rápida (sin filtrado con código).
function webSearchTool(aqui) {
  const tool = { type: "web_search_20250305", name: "web_search", max_uses: Number(process.env.WEB_SEARCH_MAX_USES || 2) };
  const loc = { type: "approximate", timezone: process.env.TIMEZONE || "America/Montevideo" };
  const city = aqui || process.env.HOME_CITY;
  if (city) loc.city = city;
  if (!aqui && process.env.COUNTRY) loc.country = process.env.COUNTRY;
  tool.user_location = loc;
  return tool;
}

// Texto final de Claude: lo que viene después del último resultado de búsqueda (sin el "voy a buscar…"),
// más las fuentes citadas, que hay que mostrar.
function finalAnswer(blocks) {
  let last = -1;
  blocks.forEach((b, i) => { if (b.type === "web_search_tool_result") last = i; });
  const textBlocks = blocks.slice(last + 1).filter((b) => b.type === "text");
  const text = textBlocks.map((b) => b.text).join("").replace(/\s+/g, " ").trim();
  const hosts = [];
  for (const b of textBlocks) {
    for (const c of b.citations || []) {
      try {
        const h = new URL(c.url).hostname.replace(/^www\./, "");
        if (!hosts.includes(h)) hosts.push(h);
      } catch { /* url rara: se ignora */ }
    }
  }
  return { text, sources: hosts.slice(0, 2) };
}

async function ask(messages, tools) {
  let reply = await callClaude({ system: systemPrompt(), tools, messages });
  const blocks = [...(reply.content || [])];
  // Si la API pausa una búsqueda larga, se le devuelve el mensaje tal cual para que siga.
  for (let i = 0; i < 2 && reply.stop_reason === "pause_turn"; i++) {
    messages = [...messages, { role: "assistant", content: reply.content }];
    reply = await callClaude({ system: systemPrompt(), tools, messages });
    blocks.push(...(reply.content || []));
  }
  return { reply, blocks, messages };
}

export async function runAgent({ texto, ahora, aqui }) {
  const tz = process.env.TIMEZONE || "America/Montevideo";
  const city = aqui || process.env.HOME_CITY || "unknown";
  const user = `Current time: ${ahora || nowString(tz)}\nUser's current city: ${city}\nRequest: ${texto}`;
  const tools = [...TOOLS, webSearchTool(aqui)];

  const t0 = Date.now();
  let { reply, blocks, messages } = await ask([{ role: "user", content: user }], tools);
  let t1 = Date.now();

  const toolUses = blocks.filter((b) => b.type === "tool_use");
  const lines = [];
  const acciones = [];
  const toolResults = [];
  for (const { id, name, input = {} } of toolUses) {
    let result = "Done.";
    if (DEVICE_TOOLS.has(name)) {
      acciones.push({ accion: name, params: input });
      result = "Will run on the phone.";
    } else if (name === "spotify") {
      try {
        result = await runSpotify(input);
        lines.push(result);
      } catch (err) {
        if (!(err instanceof AgentError)) throw err;
        // Sin dispositivo activo: el celular abre Spotify y reintenta con /api/spotify.
        const noDevice = err.reason === "NO_DEVICE" || err.reason === "NO_ACTIVE_DEVICE";
        if (noDevice && PLAY_OPS.has(normalizeOp(input.op))) {
          acciones.push({ accion: "spotify", params: input });
          result = "Will run on the phone.";
        } else {
          lines.push(err.mensaje);
          result = err.mensaje;
        }
      }
    } else if (name === "weather") {
      try {
        result = await forecast({ ...input, aqui });
      } catch (err) {
        if (!(err instanceof WeatherError)) throw err;
        result = err.message;
      }
      lines.push(result);
    }
    toolResults.push({ type: "tool_result", tool_use_id: id, content: result });
  }
  const tools_ms = Date.now() - t1;

  // Búsqueda pendiente: si Claude pidió buscar en el mismo grupo que una tool nuestra,
  // la API no busca hasta recibir los resultados de esas tools. Se los mandamos y sigue.
  const searchIds = blocks.filter((b) => b.type === "server_tool_use" && b.name === "web_search").map((b) => b.id);
  const doneIds = new Set(blocks.filter((b) => b.type === "web_search_tool_result").map((b) => b.tool_use_id));
  let answerBlocks = blocks;
  if (reply.stop_reason === "tool_use" && searchIds.some((id) => !doneIds.has(id)) && toolResults.length) {
    const t2 = Date.now();
    const followUp = [...messages, { role: "assistant", content: reply.content }, { role: "user", content: toolResults }];
    ({ blocks: answerBlocks } = await ask(followUp, tools));
    t1 += Date.now() - t2; // se suma al tiempo de Claude
  }

  const searched = answerBlocks.some((b) => b.type === "web_search_tool_result");
  if (!toolUses.length || searched) {
    const { text, sources } = finalAnswer(answerBlocks);
    if (text) lines.push(sources.length ? `${text}\nSource: ${sources.join(", ")}` : text);
    else if (!toolUses.length) lines.push("I did not understand that.");
  }

  const tiempos = { claude_ms: t1 - t0, tools_ms, busquedas: searchIds.length };
  console.log("agente:", JSON.stringify({ texto, tools: toolUses.map((t) => t.name), tiempos }));
  return { mensaje: lines.join("\n"), acciones, hablar: toolUses.length === 0, tiempos };
}

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ ok: false, mensaje: "Use POST." });
    if (!secretOk(req.headers["x-secret"])) return res.status(401).json({ ok: false, mensaje: "Wrong secret." });

    const body = parseBody(req);
    const texto = String(body.texto || body.text || "").trim();
    if (!texto) return res.status(200).json({ ok: false, mensaje: "I did not hear anything.", acciones: [] });

    const result = await runAgent({ texto, ahora: body.ahora, aqui: body.aqui });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof AgentError) return res.status(200).json({ ok: false, mensaje: err.mensaje, acciones: [] });
    console.error(err);
    return res.status(500).json({ ok: false, mensaje: "Something failed in the agent.", acciones: [] });
  }
}
