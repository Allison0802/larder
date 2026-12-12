import worker from "../worker/src/index.js";

class MemoryKV {
  constructor() { this.data = new Map(); }
  async get(key) { return this.data.get(key) ?? null; }
  async put(key, value) { this.data.set(key, value); }
}

const env = {
  LARDER_STORE: new MemoryKV(),
  LARDER_ACCESS_KEY: "test-access-key",
  ALLOWED_ORIGIN: "https://example.vercel.app",
};

async function call(path, init = {}) {
  return worker.fetch(new Request("https://worker.example" + path, init), env);
}

let response = await call("/api/items");
if (response.status !== 401) throw new Error("Unauthenticated request was not rejected");

const headers = {
  "Content-Type": "application/json",
  "Authorization": ["Bearer", env.LARDER_ACCESS_KEY].join(" "),
};
response = await call("/api/items", {
  method: "PUT",
  headers,
  body: JSON.stringify([{ id: "1", name: "Milk" }]),
});
if (!response.ok) throw new Error("Authenticated item write failed");

response = await call("/api/items", { headers });
const items = await response.json();
if (items.length !== 1 || items[0].name !== "Milk") throw new Error("Item round-trip failed");

response = await call("/api/prefs", {
  method: "PUT",
  headers,
  body: JSON.stringify({ defaultCuisine: "thai" }),
});
if (!response.ok) throw new Error("Preference write failed");

response = await call("/api/prefs", { headers });
const prefs = await response.json();
if (prefs.defaultCuisine !== "thai") throw new Error("Preference round-trip failed");

response = await call("/api/health");
if (!response.ok) throw new Error("Health route failed");

console.log("Worker smoke test passed: auth, KV items, prefs, and health routes work.");
