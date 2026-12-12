const MODEL = "gemini-2.5-flash";

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET,PUT,POST,OPTIONS",
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(env) },
  });
}

async function readJson(request) {
  try { return await request.json(); }
  catch { throw new Error("Invalid JSON body"); }
}

async function getStored(env, key, fallback) {
  const raw = await env.LARDER_STORE.get(key);
  return raw === null ? fallback : JSON.parse(raw);
}

function validItems(items) {
  if (!Array.isArray(items)) return false;
  const ids = new Set();
  return items.every(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        typeof item.id !== "string" || !item.id.trim() || ids.has(item.id) ||
        typeof item.name !== "string" || !item.name.trim()) return false;
    ids.add(item.id);
    return (!Object.hasOwn(item, "quantity") || typeof item.quantity === "string" ||
            (typeof item.quantity === "number" && Number.isFinite(item.quantity))) &&
      (!Object.hasOwn(item, "storage") || typeof item.storage === "string") &&
      (!Object.hasOwn(item, "expiryDate") || item.expiryDate === null || typeof item.expiryDate === "string");
  });
}

function validRequest(payload) {
  if (typeof payload?.prompt !== "string" || !payload.prompt.trim()) return false;
  if (payload.maxTokens != null && (!Number.isSafeInteger(payload.maxTokens) || payload.maxTokens <= 0)) return false;
  if (payload.imagePart == null) return true;
  const inline = payload.imagePart.inlineData;
  return ["image/jpeg", "image/png", "image/webp"].includes(inline?.mimeType) &&
    typeof inline.data === "string" && !!inline.data.trim();
}

async function callGemini(payload, env) {
  if (!env.GEMINI_API_KEY?.trim()) throw new Error("Gemini is not configured");
  const parts = [];
  if (payload.imagePart) parts.push({ inlineData: payload.imagePart.inlineData });
  parts.push({ text: payload.prompt });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  const body = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { maxOutputTokens: Math.min(payload.maxTokens ?? 8192, 8192), temperature: 0.3 },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body,
      });
    } catch {
      if (attempt === 0) continue;
      throw new Error("Gemini could not be reached. Please retry.");
    }
    let data;
    try { data = await response.json(); } catch { data = {}; }
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (response.ok && typeof text === "string" && text.trim()) {
      return { text, model: MODEL, ...(data.candidates[0].finishReason === "MAX_TOKENS" ? { partial: true } : {}) };
    }
    if (attempt === 0 && [429, 500, 502, 503, 504].includes(response.status)) continue;
    throw new Error(response.ok ? "No readable result. Please retry." : `Gemini request failed (${response.status}).`);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ ok: true }, 200, env);
      }
      if (!env.LARDER_ACCESS_KEY) {
        return json({ error: "LARDER_ACCESS_KEY is not configured" }, 500, env);
      }
      if (request.headers.get("Authorization") !== `Bearer ${env.LARDER_ACCESS_KEY}`) {
        return json({ error: "Unauthorized" }, 401, env);
      }
      if (url.pathname === "/api/items" && request.method === "GET") {
        const items = await getStored(env, "items", []);
        if (!validItems(items)) return json({ error: "Stored inventory is invalid" }, 500, env);
        return json(items, 200, env);
      }
      if (url.pathname === "/api/items" && request.method === "PUT") {
        const items = await readJson(request);
        if (!validItems(items)) return json({ error: "Invalid inventory" }, 400, env);
        await env.LARDER_STORE.put("items", JSON.stringify(items));
        return json({ ok: true }, 200, env);
      }
      if (url.pathname === "/api/prefs" && request.method === "GET") {
        return json(await getStored(env, "prefs", {}), 200, env);
      }

      if (url.pathname === "/api/prefs" && request.method === "PUT") {
        const prefs = await readJson(request);
        if (!prefs || Array.isArray(prefs) || typeof prefs !== "object") {
          return json({ error: "Prefs must be an object" }, 400, env);
        }
        await env.LARDER_STORE.put("prefs", JSON.stringify(prefs));
        return json({ ok: true }, 200, env);
      }
      if (url.pathname === "/api/gemini" && request.method === "POST") {
        const payload = await readJson(request);
        if (!validRequest(payload)) return json({ error: "Invalid Gemini request" }, 400, env);
        return json(await callGemini(payload, env), 200, env);
      }
      return json({ error: "Not found" }, 404, env);
    } catch (error) {
      return json({ error: error?.message || "Internal error" }, 500, env);
    }
  },
};
