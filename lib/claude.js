// Llamada a la API de Claude (Messages API) con tools. Configurado para responder rápido.
import { AgentError, env } from "./spotify.js";

export const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-haiku-5-5";

export async function callClaude({ system, tools, messages, maxTokens = 600 }) {
  const model = MODEL();
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    tools,
    tool_choice: { type: "auto" },
    output_config: { effort: process.env.ANTHROPIC_EFFORT || "low" },
    messages,
  };
  // Haiku permite apagar el razonamiento con esfuerzo bajo: es lo más rápido.
  if (model.startsWith("claude-haiku")) body.thinking = { type: "disabled" };

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env("ANTHROPIC_API_KEY"),
      "anthropic-version": process.env.ANTHROPIC_VERSION || "2026-10-21",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AgentError(`Claude API error ${res.status}: ${data?.error?.message || "unknown"}`);
  return data;
}
