# agente (Vercel)

El cerebro de tu agente de iPhone. El atajo manda lo que dictaste a `/api/agent`. Ahí:

1. Claude (Haiku 5.5, esfuerzo bajo, sin razonamiento) decide qué hacer.
2. El servidor ejecuta las tools que puede resolver solo: **Spotify**, **clima** y **búsqueda web**.
3. Al celular vuelven solo las acciones que necesita hacer el iPhone: alarma, timer, WhatsApp, Shazam y auto estacionado.

```
Antes:  celular → Ask Claude → celular → /api/spotify → Spotify      (2 llamadas de red desde el celu)
Ahora:  celular → /api/agent → Claude + Spotify + clima → celular    (1 llamada)
```

---

## 1. Objetivo

- **Qué resuelve:** que el agente responda más rápido y que los atajos del celular sean lo más simples posible. Toda la lógica vive en código.
- **Criterio de éxito:** una sola llamada por pedido, y que los tiempos (`tiempos` en la respuesta) muestren dónde se va cada milisegundo.
- **Qué necesitás:**
  - una API key de Anthropic (se cobra aparte de tu suscripción de Claude)
  - lo que ya tenías: Spotify, Vercel y `AGENT_SECRET`

## 2. Método

### Endpoints

| Endpoint | Para qué |
|---|---|
| `POST /api/agent` | **El principal.** Recibe `{texto, ahora, aqui}` y devuelve `{mensaje, acciones, hablar, tiempos}` |
| `POST /api/spotify` | Respaldo: el celular lo usa cuando hay que abrir Spotify antes de reproducir |
| `POST /api/weather` | Clima directo (el agente ya no lo necesita) |
| `GET /api/login`, `/api/callback` | Autorizar Spotify (cada 6 meses) |

### Tools que entiende Claude

| Tool | Dónde corre | Params |
|---|---|---|
| `spotify` | Servidor | `op` (now_playing, add_to_playlist, play, play_playlist, queue, pause, resume, next, previous, volume), `playlist`, `query`, `volume` |
| `weather` | Servidor | `lugar`, `fecha`, `desde`, `hasta` |
| `add_alarm` | iPhone | `hora`, `etiqueta` |
| `start_timer` | iPhone | `minutos` |
| `whatsapp_message_recipient` | iPhone | `contact`, `message` |
| `recognize_music` | iPhone (Shazam) | `playlist` (opcional) |
| `web_search` | Servidor (API de Claude) | La usa Claude solo, para preguntas sobre cosas actuales |
| `get_parked_car` | iPhone | – |
| `set_parked_car` | iPhone | – |

**Si Spotify no está abierto en ningún dispositivo** y pediste que suene algo, el endpoint devuelve la acción `spotify`. El celular abre Spotify y reintenta con `/api/spotify`; tu atajo spotitest ya hace eso.

### Variables de entorno en Vercel

| Variable | Obligatoria | Valor |
|---|---|---|
| `AGENT_SECRET` | sí | La que ya tenés |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI`, `SPOTIFY_REFRESH_TOKEN` | sí | Las que ya tenés |
| `ANTHROPIC_API_KEY` | **sí, nueva** | Tu key de platform.claude.com |
| `HOME_CITY` | no | Ciudad por defecto para el clima, por ejemplo `Montevideo` |
| `TIMEZONE` | no | Por defecto `America/Montevideo` |
| `ANTHROPIC_MODEL` | no | Por defecto `claude-haiku-5-5` |
| `AGENT_EXTRA_PROMPT` | no | Datos extra para Claude sin tocar el código, por ejemplo `Playlist A is the gym playlist.` |
| `COUNTRY` | no | Código de país, por ejemplo `UY`. Localiza las búsquedas web y la tienda de Apple que se consulta para Shazam (si no está ahí, prueba la de EE.UU.) |
| `WEB_SEARCH_MAX_USES` | no | Búsquedas máximas por pedido. Por defecto `2` |

---

## Instalación de esta versión

1. **Copiá los archivos nuevos encima de tu carpeta actual**, reemplazando. No borres la carpeta: adentro hay una carpeta oculta `.vercel` que conecta con tu proyecto.
2. **Cargá la API key:** en platform.claude.com → API Keys → Create Key, y en Vercel → Settings → Environment Variables → `ANTHROPIC_API_KEY`. Si querés, agregá también `HOME_CITY`.
3. **Desplegá:** `npx vercel --prod`.
4. **Probá desde PowerShell:**

```powershell
Invoke-RestMethod -Method Post -Uri "https://agente-spotify.vercel.app/api/agent" -Headers @{ "x-secret" = "TU_SECRETO" } -ContentType "application/json" -Body '{"texto":"what is playing on spotify and what is the weather in Madrid tomorrow afternoon"}'
```

Tendría que devolver `ok: True`, un `mensaje` con dos líneas (la canción y el clima) y `tiempos` con cuánto tardó cada parte.

---

## El atajo `agente` (versión nueva)

Se va todo lo de *Ask Claude*: el prompt, el *Replace Text* y el *If* de weather.

1. ***Dictate Text***, con Stop Listening en **After Short Pause**.
2. ***Get Contents of URL***
   - URL: `https://agente-spotify.vercel.app/api/agent`
   - Method: **POST**, con el header `x-secret`
   - Body **JSON** con dos campos Text:
     - `texto` = **Dictated Text**
     - `ahora` = **Current Date**
3. *Get Value* `mensaje` → *Set Variable* `mensaje`
4. *Get Value* `acciones` → *Set Variable* `acciones`
5. ***Repeat with Each*** en `acciones`. Adentro, igual que ahora:
   - *Get Value* `accion` in Repeat Item → *Text* → *Set Variable* `accion`
   - *Get Value* `params` in Repeat Item → *Set Variable* `params`
   - Los *If* de **add_alarm, start_timer, whatsapp_message_recipient, get_parked_car, set_parked_car y spotify** (el de respaldo → *Run* spotitest), cada uno con *Run* (Input = `params`) y *Add Shortcut Result to resultado*
6. ***End Repeat***
7. ***Text***: [mensaje], un Enter, [resultado] → ***Show Notification*** [Text]

Todo vuelve como notificación. El campo `hablar` existe por si algún día querés leer en voz alta las respuestas a preguntas, pero se puede ignorar.

Para que la notificación muestre la ciudad real cuando viajás, agregá un campo `aqui` = la **City** de *Get Current Location*. Ojo: el GPS suma 1–2 s. Si no lo mandás, el agente usa `HOME_CITY`.

---

## El atajo `recognize_music` (Shazam → playlist)

Shazam en Atajos solo entrega el **Apple Music ID**. El servidor busca con ese ID el nombre y el artista en la API pública de Apple, y después la canción en Spotify. Por eso el atajo no tiene *If*.

1. **Receive** · si no hay input → **Continue**
2. *Get dictionary from* Shortcut Input → *Get Value* `playlist` → *Set Variable* `playlist`
3. ***Recognize Music***
4. ***Get Contents of URL***:
   - URL `https://agente-spotify.vercel.app/api/spotify`
   - POST, con el header `x-secret`
   - Body JSON con tres campos Text:
     - `op` = `shazam`
     - `apple_music_id` = la pastilla de Shazam Media → Apple Music ID
     - `playlist` = [playlist]
5. *Get Value* `mensaje` → ***Stop and Output*** [Dictionary Value]

Las respuestas posibles:
- Sin playlist: "That's Song by Artist."
- Con playlist: "Added Song by Artist to B."
- Si no lo encuentra en Spotify: "That's Song by Artist, but I could not find it on Spotify."

Si Shazam no reconoce nada, el ID va vacío y el endpoint contesta "Shazam did not send a song ID."

En el agente: *If* [Text] *is* `recognize_music` → *Run* recognize_music, con Input = `params`.

---

## 3. Documentación

### Qué está probado y qué no

- **Probado:** la lógica, con 62 pruebas contra Claude, Spotify, Apple y Open-Meteo simulados (20 del agente, 33 de Spotify, 9 de clima). Se corren con `npm test`:
  - preguntas
  - búsqueda web, incluida la continuación cuando la API pausa
  - tools de servidor y de celular
  - varias acciones en orden
  - Spotify sin dispositivo
  - errores de la API de Claude
  - falta de API key
  - secreto incorrecto
- **Sin probar:**
  - contra la API real de Claude
  - con Spotify real en este flujo nuevo
  - en Vercel
  - el atajo nuevo en tu iPhone

  La primera prueba real es el `Invoke-RestMethod` de arriba.

### Latencia

`tiempos.claude_ms` y `tiempos.tools_ms` vienen en cada respuesta, y también quedan en Vercel → Logs.

- **Si Claude tarda mucho:** ya va con el modelo más rápido y esfuerzo bajo. Revisá que el prompt no haya crecido.
- **Si las tools tardan:** las playlists y tu perfil de Spotify se guardan en memoria 10 minutos, pero la primera llamada después de un rato sin uso es más lenta.

### Costos

Haiku 5.5 cobra desde US$0.10 por millón de tokens de entrada y US$0.50 por millón de salida. Un pedido usa del orden de 1.500 tokens de entrada y menos de 200 de salida. Cada búsqueda web cuesta US$10 cada 1.000 (un centavo por búsqueda), más los tokens de los resultados.

### Limitaciones

- La autorización de Spotify vence cada 6 meses: entrá a `/api/login?key=…`.
- En iPhone, el volumen no se puede cambiar desde la API: usá *Set Volume* en un atajo.
- Si Spotify no está abierto en ningún dispositivo, para reproducir el celular tiene que abrir la app (acción de respaldo `spotify`).

### Si algo falla

| Mensaje | Qué hacer |
|---|---|
| "Missing the ANTHROPIC_API_KEY…" | Cargala en Vercel y hacé Redeploy |
| "Claude API error 401" | La key está mal o no tiene saldo |
| "Claude API error 529" | Claude está saturado: probá de nuevo |
| "Spotify access expired…" | `/api/login?key=…` |
| "Wrong secret." | El header `x-secret` del atajo no coincide con `AGENT_SECRET` |
