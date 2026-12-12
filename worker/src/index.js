const MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
];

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
  return raw ? JSON.parse(raw) : fallback;
}

async function callGemini(payload, env) {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");
  const parts = [];
  if (payload.imagePart) parts.push(payload.imagePart);
  parts.push({ text: String(payload.prompt || "") });

  let lastError = "All Gemini models failed";
  for (const model of MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          maxOutputTokens: Math.min(Number(payload.maxTokens) || 8192, 8192),
          temperature: 0.3,
        },
      }),
    });
    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (response.ok && text) return { text, model };
    lastError = data?.error?.message || `${model} failed`;
  }
  throw new Error(lastError);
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
        return json(await getStored(env, "items", []), 200, env);
      }
      if (url.pathname === "/api/items" && request.method === "PUT") {
        const items = await readJson(request);
        if (!Array.isArray(items)) return json({ error: "Items must be an array" }, 400, env);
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
        return json(await callGemini(await readJson(request), env), 200, env);
      }
      return json({ error: "Not found" }, 404, env);
    } catch (error) {
      return json({ error: error?.message || "Internal error" }, 500, env);
    }
  },
};
