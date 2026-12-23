import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
process.env.AGENT_SECRET = "secreto-de-prueba-123";

let forecastCalls = [];
let forecastMode = "ok";
const hours = Array.from({ length: 24 }, (_, i) => i);
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (u.hostname.startsWith("geocoding")) {
    const name = u.searchParams.get("name");
    if (name === "Nowhereville") return new Response(JSON.stringify({}), { status: 200 });
    const tz = name === "Madrid" ? "Europe/Madrid" : "America/Montevideo";
    const country = name === "Madrid" ? "Spain" : "Uruguay";
    return new Response(JSON.stringify({ results: [{ name, country, latitude: 1, longitude: 2, timezone: tz }] }), { status: 200 });
  }
  forecastCalls.push(u.search);
  if (forecastMode === "range") return new Response(JSON.stringify({ error: true, reason: "Parameter 'start_date' is out of allowed range from 2026-12-20 to 2027-01-04" }), { status: 400 });
  const date = u.searchParams.get("start_date");
  return new Response(JSON.stringify({ hourly: {
    time: hours.map((h) => `${date}T${String(h).padStart(2, "0")}:00`),
    temperature_2m: hours.map((h) => 5 + h / 2),          // 5 .. 16.5
    precipitation_probability: hours.map((h) => (h >= 12 && h <= 19 ? 30 : 5)),
    weather_code: hours.map((h) => (h >= 12 && h <= 19 ? 2 : 0)),
  } }), { status: 200 });
};

const handler = (await import(pathToFileURL(path.join(root, "api/weather.js")).href)).default;
const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; } });
async function call(body, secret = process.env.AGENT_SECRET) {
  const r = res(); await handler({ method: "POST", headers: { "x-secret": secret }, body }, r); return r;
}
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log("ok  -", name); };

await t("Madrid, fecha futura, tarde 12-19 (params como texto)", async () => {
  const r = await call({ params: '{"lugar":"Madrid","fecha":"2099-01-02","desde":12,"hasta":19}', aqui: "Montevideo" });
  assert.equal(r.body.ok, true, r.body.mensaje);
  assert.equal(r.body.mensaje, "Madrid, Spain, Friday 02/01 12h-19h: 11 to 15°C, partly cloudy, 30% chance of rain.");
  assert.match(forecastCalls.at(-1), /start_date=2099-01-02/);
});
await t("sin lugar usa 'aqui'", async () => {
  const r = await call({ params: { fecha: "2099-01-02" }, aqui: "Montevideo" });
  assert.match(r.body.mensaje, /^Montevideo, Uruguay, Friday 02\/01: 5 to 17°C, clear sky, 30% chance of rain\.$/);
});
await t("una sola hora", async () => {
  const r = await call({ params: { lugar: "Madrid", fecha: "2099-01-02", desde: "15" } });
  assert.match(r.body.mensaje, / at 15h: 13°C, partly cloudy, 30% chance of rain\./);
});
await t("lugar inexistente", async () => {
  const r = await call({ params: { lugar: "Nowhereville" } });
  assert.equal(r.body.ok, false); assert.match(r.body.mensaje, /could not find "Nowhereville"/);
});
await t("sin lugar ni ubicación", async () => {
  const r = await call({ params: {} });
  assert.match(r.body.mensaje, /could not get your location/);
});
await t("fecha pasada", async () => {
  const r = await call({ params: { lugar: "Madrid", fecha: "2000-01-01" } });
  assert.match(r.body.mensaje, /in the past/);
});
await t("más de 16 días", async () => {
  forecastMode = "range";
  const r = await call({ params: { lugar: "Madrid", fecha: "2099-06-01" } });
  assert.match(r.body.mensaje, /16 days/);
  forecastMode = "ok";
});
await t("hoy sin hora arranca desde la hora actual", async () => {
  const r = await call({ params: { lugar: "Madrid" } });
  assert.equal(r.body.ok, true, r.body.mensaje);
  assert.match(r.body.mensaje, /today/);
});
await t("secreto incorrecto", async () => {
  const r = await call({ params: { lugar: "Madrid" } }, "x");
  assert.equal(r.statusCode, 401);
});
console.log(`\n${n} pruebas de weather pasaron`);
