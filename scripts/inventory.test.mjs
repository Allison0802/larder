import test from "node:test";
import assert from "node:assert/strict";
import { inventoryStore, localDate, fromNow, daysUntil, group } from "../web/inventory.mjs";
import { parseList, draft, reviewBatches, extraction, remember, numeric, adjust } from "../web/groceries.mjs";
import { available, recipeRequest, matchRecipe, applyMeal } from "../web/cooking.mjs";

const milk = { id: "1", name: "Milk", quantity: "2", expiryDate: "2026-03-08", storage: "fridge" };
const rice = { id: "2", name: "Rice", quantity: "1 kg", storage: "pantry" };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const add = (item) => (items) => [...items, item];

test("bad, missing or unauthorized first read never enables a replacement write", async () => {
  let writes = 0;
  for (const result of [null, {}, [null], [{ name: "Milk" }], [milk, milk], new Error("401")]) {
    const store = inventoryStore(
      async () => {
        if (result instanceof Error) throw result;
        return result;
      },
      () => writes++,
    );
    await store.refresh();
    assert.equal(store.snapshot().items, null);
    assert(store.snapshot().readError);
    assert.equal(await store.change(add(rice)), false);
    await store.retry();
  }
  assert.equal(writes, 0);
});

test("older reads cannot replace rapid edits, and the next PUT waits for acknowledgement", async () => {
  let remote = [],
    hold = false;
  const oldRead = Promise.withResolvers(),
    first = Promise.withResolvers(),
    writes = [];
  const store = inventoryStore(
    () => {
      if (hold) {
        hold = false;
        return oldRead.promise;
      }
      return remote;
    },
    async (rows) => {
      writes.push(rows);
      if (writes.length === 1) await first.promise;
      remote = rows;
      return { ok: true };
    },
  );
  await store.refresh();
  hold = true;
  const stale = store.refresh();
  const one = store.change(add(milk)),
    two = store.change(add(rice));
  oldRead.resolve([]);
  await stale;
  assert.equal(store.snapshot().status, "Saving");
  assert.deepEqual(store.snapshot().items, [milk, rice]);
  assert.deepEqual(writes, [[milk]]);
  first.resolve();
  assert.deepEqual(await Promise.all([one, two]), [true, true]);
  assert.deepEqual(writes, [[milk], [milk, rice]]);
  assert.equal(store.snapshot().status, "Saved");
});

test("failed save keeps the exact draft, blocks refresh and retries only unsaved work", async () => {
  let writes = 0,
    reads = 0,
    remote = [milk];
  const store = inventoryStore(
    () => {
      reads++;
      return remote;
    },
    (rows) => {
      if (++writes === 1) throw new Error("offline");
      remote = rows;
      return { ok: true };
    },
  );
  await store.refresh();
  const done = store.change(add(rice));
  await tick();
  await store.refresh();
  assert.equal(reads, 2);
  assert.equal(store.snapshot().saveError, "offline");
  assert.deepEqual(store.snapshot().items, [milk, rice]);
  await store.retry();
  assert(await done);
  assert.deepEqual(remote, [milk, rice]);
  assert.equal(writes, 2);
});

test("lost acknowledgement for Cooked cannot deduct twice", async () => {
  let remote = [milk, rice],
    writes = 0;
  const store = inventoryStore(
    () => remote,
    (rows) => {
      writes++;
      remote = rows;
      return {};
    },
  );
  await store.refresh();
  const done = store.change((items) =>
    applyMeal(
      items,
      new Map([
        ["1", { mode: "change", quantity: "1" }],
        ["2", { mode: "finish" }],
      ]),
    ),
  );
  await tick();
  assert.equal(store.snapshot().status, "Couldn’t save");
  await store.retry();
  assert(await done);
  assert.deepEqual(remote, [{ ...milk, quantity: "1" }]);
  assert.equal(writes, 1);
});

test("conflict decisions apply only to the remote version reviewed", async () => {
  let remote = [milk],
    writes = 0;
  const store = inventoryStore(
    () => remote,
    (rows) => {
      writes++;
      remote = rows;
      return { ok: true };
    },
  );
  await store.refresh();
  remote = [rice];
  const change = store.change(() => []);
  await tick();
  assert.deepEqual(store.snapshot().conflict, [rice]);
  remote = [milk, rice];
  await store.retry();
  assert.equal(writes, 0);
  assert.deepEqual(store.snapshot().conflict, remote);
  assert.deepEqual(store.snapshot().items, []);
  store.useRemote();
  assert.equal(await change, false);
  assert.deepEqual(store.snapshot().items, remote);
  remote = [milk];
  const another = store.change(() => [rice]);
  await tick();
  assert.deepEqual(store.snapshot().conflict, [milk]);
  await store.retry();
  assert(await another);
  assert.deepEqual(remote, [rice]);
  assert.equal(writes, 1);
});

test("refresh failure keeps known stock and stays separate from a save failure", async () => {
  let remote = [milk];
  const store = inventoryStore(() => remote);
  await store.refresh();
  remote = null;
  await store.refresh();
  assert(store.snapshot().readError);
  assert(!store.snapshot().saveError);
  assert.deepEqual(store.snapshot().items, [milk]);
});

test("local date boundaries across both daylight saving changes and midnight", () => {
  process.env.TZ = "America/New_York";
  assert.equal(localDate(new Date("2026-03-09T03:59:00Z")), "2026-03-08");
  assert.equal(localDate(new Date("2026-03-09T04:00:00Z")), "2026-03-09");
  for (const date of ["2026-03-07", "2026-10-31"]) {
    const today = fromNow(1, date);
    assert.equal(daysUntil(fromNow(2, date), date), 2);
    assert.equal(fromNow(0, today), today);
    assert.deepEqual(
      [date, today, fromNow(4, today), fromNow(5, today), "", "2026-02-31"].map((expiryDate) =>
        group({ expiryDate }, today),
      ),
      ["review", "soon", "soon", "later", "unknown", "unknown"],
    );
  }
});

test("simple lists keep names and leave unclear quantities intact", () => {
  assert.deepEqual(parseList("• 鸡蛋 2个\n1 kg Rice\n3 XL eggs\n2 xylitol\n牛奶\n1/2 bag lettuce"), [
    { name: "鸡蛋", quantity: "2个" },
    { name: "Rice", quantity: "1 kg" },
    { name: "XL eggs", quantity: "3" },
    { name: "xylitol", quantity: "2" },
    { name: "牛奶", quantity: "" },
    { name: "1/2 bag lettuce", quantity: "" },
  ]);
  assert.equal(numeric("half a bag"), null);
  assert.equal(numeric("1-2 kg"), null);
  assert.equal(adjust("1.5 kg", 1), "2.5 kg");
});

test("recents retain corrected defaults without carrying old dates or estimates for different storage", () => {
  const today = "2026-12-11";
  const recent = remember([], [{ ...milk, original: "MLK", quantity: "2 bottles" }]);
  const again = draft(recent[0], recent, today);
  assert.equal(again.expiryDate, "");
  assert.notEqual(again.id, milk.id);
  const row = { name: "MLK", storage: "fridge", quantity: 1, expiryDays: 0 };
  const scanned = draft(row, recent, today);
  assert.equal(scanned.name, "Milk");
  assert.equal(scanned.storage, "fridge");
  assert.equal(scanned.expiryDate, today);
  assert.equal(scanned.estimated, true);
  assert.equal(draft({ name: "Tea", expiryDays: 0 }, [], today).expiryDate, today);
  assert.equal(draft({ ...row, storage: "freezer", expiryDays: 90 }, recent, today).expiryDate, "");
});

test("only explicitly selected compatible batches combine, including within a single receipt", () => {
  const row = { ...milk, id: "3", quantity: "1" };
  assert.equal(reviewBatches([milk], [row]).items.length, 2);
  assert.deepEqual(reviewBatches([], [milk, { ...row, combine: milk.id }]).items, [
    { ...milk, quantity: "3", estimated: false },
  ]);
  for (const mismatch of [
    { expiryDate: "" },
    { expiryDate: "2026-03-09" },
    { storage: "freezer" },
    { quantity: "1 kg" },
    { quantity: "half a bag" },
  ]) {
    const { items, choices } = reviewBatches([milk], [{ ...row, ...mismatch, combine: milk.id }]);
    assert.equal(items.length, 2);
    assert.equal(choices[0].compatible.length, 0);
  }
});

test("truncated or incomplete scans are visibly partial, explicit unknown is valid", () => {
  const item = { name: "Tea", quantity: "1", storage: "pantry", expiryDays: null };
  const text = JSON.stringify([item]);
  assert.equal(extraction({ text }).partial, false);
  assert.equal(extraction({ text, partial: true }).partial, true);
  assert.throws(() => extraction({ text: '[{"name":"Te' }), /Partial response/);
  assert.equal(extraction({ text: '[{"name":"Tea"}]' }).partial, true);
  assert.deepEqual(extraction({ text: text.slice(0, -1) + ',{"name":"Bro' }), {
    rows: [item],
    partial: true,
  });
  assert.throws(() => extraction({ text: "unreadable" }));
});

test("recipe inputs exclude past dates, bound supporting items and distinguish edits and date groups", () => {
  const today = "2026-03-08";
  const old = { ...milk, id: "old", name: "Old", expiryDate: "2026-03-07" };
  const all = [milk, old, ...Array.from({ length: 12 }, (_, i) => ({ ...rice, id: String(i + 2) }))];
  const stock = available(all, today);
  const request = recipeRequest(stock, ["1"], "any", today);
  assert.equal(request.sent.length, 9);
  assert(!request.prompt.includes("Old"));
  assert.equal(request.key, recipeRequest(available(all, today), ["1"], "any", today).key);
  for (const other of [
    recipeRequest(stock, ["2"], "any", today),
    recipeRequest(stock, ["1"], "thai", today),
    recipeRequest(available(all, "2026-03-09"), ["1"], "any", "2026-03-09"),
    ...[{ name: "Oat milk" }, { id: "changed" }, { quantity: "1" }].map((change) =>
      recipeRequest([{ ...milk, ...change }, ...stock.slice(1)], ["1"], "any", today),
    ),
  ]) {
    assert.notEqual(request.key, other.key);
  }
  const matches = matchRecipe({ ingredients: [{ name: "Milk", id: "1" }, "Rice", "Salt"] }, request);
  assert.deepEqual(matches.priority, ["Milk"]);
  assert.deepEqual(matches.missing, ["Salt"]);
  assert(matches.matches.slice(1).every((m) => m.ambiguous));
  assert.equal(matches.matches[0].ambiguous, false);
});
