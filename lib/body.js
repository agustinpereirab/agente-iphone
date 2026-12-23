// Lectura del cuerpo de la llamada: acepta {"campo": ...} plano o todo adentro de "params"
// (como objeto o como texto JSON), que es lo más fácil de mandar desde Atajos.

export function toObject(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function parseBody(req) {
  const raw = toObject(req.body);
  const nested = toObject(raw.params);
  const flat = Object.fromEntries(
    Object.entries(raw).filter(([k, v]) => k !== "params" && v !== "" && v !== null && v !== undefined)
  );
  let body = { ...nested, ...flat };
  // Si "op" vino con el diccionario entero adentro, lo desarma.
  if (typeof body.op === "string" && body.op.trim().startsWith("{")) body = { ...body, ...toObject(body.op) };
  return body;
}
