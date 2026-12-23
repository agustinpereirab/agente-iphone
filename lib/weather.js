// Clima con Open-Meteo (gratis, sin API key). Lo usan /api/weather y /api/agent.
//   lugar: ciudad que dijo el usuario. Si viene vacío se usa "aqui" (ciudad actual) o HOME_CITY.
//   fecha: YYYY-MM-DD. Si falta, hoy en esa ciudad.
//   desde / hasta: horas 0-23. Si faltan: hoy desde la hora actual, otro día el día entero.

const GEO = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST = "https://api.open-meteo.com/v1/forecast";

const WMO = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
  45: "fog", 48: "fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
  80: "rain showers", 81: "rain showers", 82: "heavy rain showers", 85: "snow showers", 86: "snow showers",
  95: "thunderstorms", 96: "thunderstorms with hail", 99: "thunderstorms with hail",
};

export class WeatherError extends Error {}

async function getJson(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

async function geocode(place) {
  const url = new URL(GEO);
  url.search = new URLSearchParams({ name: place, count: "1", language: "en", format: "json" }).toString();
  const { ok, data } = await getJson(url);
  const hit = ok && data?.results?.[0];
  if (!hit) throw new WeatherError(`I could not find "${place}".`);
  return hit;
}

function nowIn(timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date()).map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

function dayLabel(date, today) {
  const diff = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  const weekday = new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  return `${weekday} ${date.slice(8)}/${date.slice(5, 7)}`;
}

function hourOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Math.round(Number(String(v).replace(/[^0-9.]/g, "")));
  return Number.isFinite(n) ? Math.min(23, Math.max(0, n)) : null;
}

function mostCommon(values) {
  const count = new Map();
  for (const v of values) count.set(v, (count.get(v) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export async function forecast(body) {
  const place = String(body.lugar || body.aqui || process.env.HOME_CITY || "").trim();
  if (!place) throw new WeatherError("Where? I could not get your location.");

  const loc = await geocode(place);
  const tz = loc.timezone || "UTC";
  const now = nowIn(tz);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.fecha || "")) ? body.fecha : now.date;
  if (date < now.date) throw new WeatherError("That date is in the past.");

  let from = hourOrNull(body.desde);
  let to = hourOrNull(body.hasta);
  if (from === null && to === null) {
    from = date === now.date ? now.hour : 0;
    to = 23;
  } else if (to === null) {
    to = from;
  } else if (from === null) {
    from = to;
  }
  if (to < from) [from, to] = [to, from];

  const url = new URL(FORECAST);
  url.search = new URLSearchParams({
    latitude: String(loc.latitude),
    longitude: String(loc.longitude),
    hourly: "temperature_2m,precipitation_probability,weather_code",
    timezone: "auto",
    start_date: date,
    end_date: date,
  }).toString();
  const { ok, data } = await getJson(url);
  if (!ok || !data?.hourly?.time) {
    throw new WeatherError(data?.reason?.includes("out of allowed range")
      ? "I can only forecast up to 16 days ahead."
      : "The weather service did not answer. Try again in a minute.");
  }

  const h = data.hourly;
  const idx = h.time
    .map((t, i) => ({ hour: Number(t.slice(11, 13)), i }))
    .filter(({ hour }) => hour >= from && hour <= to)
    .map(({ i }) => i);
  if (!idx.length) throw new WeatherError("No forecast for that time.");

  const temps = idx.map((i) => h.temperature_2m[i]).filter((v) => v !== null);
  const rain = idx.map((i) => h.precipitation_probability?.[i]).filter((v) => v !== null && v !== undefined);
  const code = mostCommon(idx.map((i) => h.weather_code[i]));

  const tmin = Math.round(Math.min(...temps));
  const tmax = Math.round(Math.max(...temps));
  const temp = tmin === tmax ? `${tmin}°C` : `${tmin} to ${tmax}°C`;
  const sky = WMO[code] || "mixed conditions";
  const rainText = rain.length ? `, ${Math.max(...rain)}% chance of rain` : "";
  const where = loc.country ? `${loc.name}, ${loc.country}` : loc.name;
  const span = from === 0 && to === 23 ? "" : from === to ? ` at ${from}h` : ` ${from}h-${to}h`;

  return `${where}, ${dayLabel(date, now.date)}${span}: ${temp}, ${sky}${rainText}.`;
}
