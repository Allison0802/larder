import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/src/index.js";

function setup(raw = null) {
  const values = new Map(raw === null ? [] : [["items", raw]]);
  const env = {
    LARDER_ACCESS_KEY: "test",
    GEMINI_API_KEY: "test",
    LARDER_STORE: {
      async get(key) {
        return values.get(key) ?? null;
      },
      async put(key, value) {
        values.set(key, value);
      },
    },
  };
  const call = (path, method = "GET", body) =>
    worker.fetch(
      new Request(`https://example.test${path}`, {
        method,
        headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  return { values, call, env };
}

test("inventory round trips and rejects invalid replacement writes", async () => {
  const { values, call } = setup();
  assert.deepEqual(await (await call("/api/items")).json(), []);
  const valid = [
    { id: "1", name: "Milk", quantity: 0, storage: "fridge", expiryDate: null },
    { id: "2", name: "Tea", quantity: "half a bag", extra: true },
  ];
  assert.equal((await call("/api/items", "PUT", valid)).status, 200);
  assert.deepEqual(await (await call("/api/items")).json(), valid);
  for (const invalid of [
    null,
    {},
    [null],
    [{ id: " ", name: "Milk" }],
    [{ id: "1", name: " " }],
    [
      { id: "1", name: "A" },
      { id: "1", name: "B" },
    ],
    [{ id: "1", name: "A", quantity: null }],
    [{ id: "1", name: "A", storage: null }],
    [{ id: "1", name: "A", expiryDate: 3 }],
  ]) {
    assert.equal((await call("/api/items", "PUT", invalid)).status, 400);
    assert.deepEqual(JSON.parse(values.get("items")), valid);
  }
});

test("invalid stored inventories fail instead of appearing empty", async () => {
  for (const raw of ["", "{", "null", "{}", '[{"id":"1"}]']) {
    assert.equal((await setup(raw).call("/api/items")).status, 500);
  }
});

test("receipt requests use one Worker-only key and one upstream call", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const { call, env } = setup();
  const imagePart = { inlineData: { mimeType: "image/jpeg", data: "aGk=" } };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ candidates: [{ content: { parts: [{ text: "[]" }] } }] });
  };
  const result = await call("/api/gemini", "POST", { prompt: "scan", imagePart });
  assert.deepEqual(await result.json(), { text: "[]", model: "gemini-2.5-flash" });
  assert.equal(calls.length, 1);
  assert(!calls[0].url.includes(env.GEMINI_API_KEY));
  assert.equal(calls[0].init.headers["x-goog-api-key"], env.GEMINI_API_KEY);
  assert.deepEqual(JSON.parse(calls[0].init.body).contents[0].parts, [imagePart, { text: "scan" }]);
});

test("Gemini exposes truncation and retries only transient failures once", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const response = (status, body) => new Response(JSON.stringify(body), { status });
  const success = {
    candidates: [{ content: { parts: [{ text: "partial text" }] }, finishReason: "MAX_TOKENS" }],
  };
  let calls = 0;
  globalThis.fetch = async () => (++calls === 1 ? response(503, {}) : response(200, success));
  let result = await setup().call("/api/gemini", "POST", { prompt: "scan" });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { text: "partial text", model: "gemini-2.5-flash", partial: true });
  assert.equal(calls, 2);
  for (const status of [400, 401, 403]) {
    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return response(status, { error: { message: "private failure" } });
    };
    const failed = await setup().call("/api/gemini", "POST", { prompt: "scan" });
    assert.equal(failed.status, 500);
    assert.doesNotMatch(await failed.text(), /private failure/);
    assert.equal(calls, 1);
  }
  calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("network failure");
  };
  assert.equal((await setup().call("/api/gemini", "POST", { prompt: "scan" })).status, 500);
  assert.equal(calls, 2);
  calls = 0;
  for (const body of [
    { prompt: " " },
    { prompt: "scan", imagePart: {} },
    { prompt: "scan", maxTokens: -1 },
  ]) {
    assert.equal((await setup().call("/api/gemini", "POST", body)).status, 400);
  }
  const { env, call } = setup();
  delete env.GEMINI_API_KEY;
  assert.equal((await call("/api/gemini", "POST", { prompt: "scan" })).status, 500);
  assert.equal(calls, 0);
});
