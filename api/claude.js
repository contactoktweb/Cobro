// Función de Vercel: llama a Claude (texto e imágenes) y devuelve el JSON del documento.
// La key puede venir de dos sitios:
//   1. Escrita en «Ajustes de IA»: llega en el encabezado X-Claude-Key, se usa para esa solicitud y no se guarda aquí.
//   2. Variables de Vercel (Project → Settings → Environment Variables):
//        ANTHROPIC_API_KEY  tu key de console.anthropic.com
//        CLAVE_APP          obligatoria con ANTHROPIC_API_KEY: la app es pública y Claude se cobra por uso
const Anthropic = require("@anthropic-ai/sdk");

const MODELOS = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"];
const TIPOS = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_IMAGENES = 5;

module.exports = async function handler(req, res) {
  const fallo = (status, message, code) => res.status(status).json({ error: { code, message } });
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return fallo(405, "Usa POST.");

  let apiKey = String(req.headers["x-claude-key"] || "").trim();
  if (!apiKey) {
    apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return fallo(400, "Falta la API key de Claude. Pégala en «Ajustes de IA».", "sin_key");
    const clave = process.env.CLAVE_APP;
    if (!clave) return fallo(500, "Para usar ANTHROPIC_API_KEY de Vercel agrega también CLAVE_APP, así nadie más gasta tu saldo.", "clave");
    if (req.headers["x-clave-app"] !== clave) return fallo(401, "La clave de la app no coincide con CLAVE_APP. Escríbela en «Ajustes de IA».", "clave");
  }

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const { sistema = "", texto, imagenes = [], modelo = MODELOS[0] } = body || {};
  const ok = typeof sistema === "string" && typeof texto === "string" && texto && texto.length + sistema.length < 80000 &&
    MODELOS.includes(modelo) && Array.isArray(imagenes) && imagenes.length <= MAX_IMAGENES &&
    imagenes.every(i => i && TIPOS.includes(i.tipo) && typeof i.datos === "string" && i.datos);
  if (!ok) return fallo(400, "Solicitud no válida.");

  try {
    const client = new Anthropic({ apiKey });
    const r = await client.messages.create({
      model: modelo,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      ...(sistema ? { system: sistema } : {}),
      messages: [{
        role: "user",
        content: [
          ...imagenes.map(i => ({ type: "image", source: { type: "base64", media_type: i.tipo, data: i.datos } })),
          { type: "text", text: texto }
        ]
      }]
    });
    if (r.stop_reason === "refusal") return fallo(502, "Claude no quiso procesar esta solicitud. Prueba con otra imagen u otro texto.");
    if (r.stop_reason === "max_tokens") return fallo(502, "La respuesta de Claude quedó cortada. Prueba con menos imágenes o menos texto.");
    return res.status(200).json({ content: r.content.filter(b => b.type === "text").map(b => b.text).join("") });
  } catch (e) {
    const detalle = (e && e.error && e.error.error && e.error.error.message) || "";
    if (e instanceof Anthropic.AuthenticationError) return fallo(502, "La API key de Claude no es válida. Revísala.");
    if (e instanceof Anthropic.PermissionDeniedError) return fallo(502, "Tu API key de Claude no tiene permiso para usar este modelo.");
    if (e instanceof Anthropic.NotFoundError) return fallo(502, "Tu cuenta de Claude no tiene acceso a este modelo. Elige otro en «Ajustes de IA».");
    if (e instanceof Anthropic.RateLimitError) return fallo(429, "Claude dice que hiciste muchas solicitudes. Espera un minuto.");
    if (e instanceof Anthropic.APIConnectionError) return fallo(502, "No se pudo conectar con Claude.");
    if (/credit balance/i.test(detalle)) return fallo(502, "Tu cuenta de la API de Claude no tiene saldo. Recárgala en console.anthropic.com → Billing.");
    if (e instanceof Anthropic.APIError) return fallo(502, "Claude respondió con error: " + (detalle || e.status));
    console.error("api/claude:", e && e.name);
    return fallo(500, "Falló la solicitud a Claude.");
  }
};
