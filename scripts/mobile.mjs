import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: "America/New_York" });
page.setDefaultTimeout(4500);
const errors = [];
page.on("pageerror", (e) => {
  console.error(e);
  errors.push(e.message);
});
const day = "2026-12-11";
await page.clock.setFixedTime(new Date(day + "T23:30:00-05:00"));
const milk = { id: "1", name: "Milk", quantity: "2", storage: "fridge", expiryDate: day };
let items = [
  milk,
  {
    id: "2",
    name: "菠菜",
    quantity: "half a bag",
    storage: "fridge",
    expiryDate: "2026-12-15",
    estimated: true,
  },
  { id: "3", name: "Old tofu", expiryDate: "2026-12-10" },
  { id: "4", name: "Rice", quantity: "2 kg", expiryDate: "2026-12-16" },
  { id: "5", name: "Sesame oil" },
];
const recipe = {
  title: "Creamy spinach",
  time: "15 min",
  ingredients: [
    { name: "Milk", id: "1", amount: "1 cup" },
    { name: "菠菜", id: "2" },
    { name: "Salt", id: null },
  ],
  steps: ["Cook spinach.", "Stir in milk."],
};
let reads = 0,
  puts = 0,
  scans = 0,
  recipes = 0,
  failLoad = true,
  failSave = false,
  delay,
  ai,
  lastPrompt,
  holdRead;
await page.addInitScript(() => localStorage.setItem("larder-access-key", "fake"));
await page.route("**/*", async (route) => {
  const req = route.request(),
    url = new URL(req.url()),
    path = url.pathname;
  if (url.hostname === "larder.test") {
    return route.fulfill({
      path: resolve("dist", path === "/" ? "index.html" : path.slice(1)),
      ...(path.endsWith(".mjs") ? { contentType: "text/javascript" } : {}),
    });
  }
  if (url.hostname === "unpkg.com") {
    const file = path.includes("babel")
      ? require.resolve("@babel/standalone")
      : resolve(
          require.resolve(path.includes("react-dom") ? "react-dom" : "react"),
          "../umd",
          path.split("/").pop(),
        );
    return route.fulfill({ path: file, contentType: "text/javascript" });
  }
  if (url.hostname !== "placeholder.workers.dev") return route.fulfill({ body: "" });
  const send = (json, status = 200) =>
    route.fulfill({ json, status, headers: { "Access-Control-Allow-Origin": "*" } });
  if (path === "/api/items") {
    if (req.method() === "GET") {
      reads++;
      if (holdRead) await holdRead.promise;
      return failLoad ? send({ oops: true }) : send(items);
    }
    puts++;
    if (failSave) return send({ error: "Offline" }, 503);
    items = req.postDataJSON();
    return send({ ok: true });
  }
  if (path === "/api/prefs") return send({ defaultCuisine: "any" });
  if (path === "/api/gemini") {
    lastPrompt = req.postDataJSON().prompt;
    const scan = lastPrompt.includes("Extract groceries");
    if (scan) scans++;
    else recipes++;
    const data =
      ai ||
      (scan
        ? [{ name: "Apple", quantity: "2 bags", storage: "fridge", expiryDays: 0 }]
        : [recipe, { ...recipe, title: "Another idea" }]);
    if (delay) await delay.promise;
    return send(typeof data === "string" ? { text: data } : { text: JSON.stringify(data) });
  }
  throw Error("Unknown route " + path);
});
const btn = (name) => page.getByRole("button", { name, exact: true }).first();
const tab = (name) => page.locator("nav button").filter({ hasText: name }).click();
const see = (text) => page.getByText(text, { exact: false }).first().waitFor();
const click = (name) => btn(name).click();
const shot = (name) =>
  process.env.SHOTS && page.screenshot({ path: resolve(process.env.SHOTS, name + ".png") });
const saved = () => page.getByRole("status").filter({ hasText: "Saved" }).first().waitFor();
try {
  await page.goto("https://larder.test");
  await see("Couldn’t load inventory");
  await tab("Add");
  await click("Manual");
  await page.getByLabel("Name", { exact: true }).fill("Yogurt");
  assert(await btn("Add to inventory").isDisabled());
  assert.equal(puts, 0);
  failLoad = false;
  await click("Retry");
  await saved();
  await click("Clear review");
  await tab("Inventory");
  await see("Use soon · 2");
  await see("Review dates · 1");
  assert((await btn("Finished").boundingBox()).y < 760);
  await shot("inventory");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
  await click("Finished");
  await see("Undo");
  assert(!items.some((i) => i.id === "1"));
  await click("Refresh");
  await saved();
  await page.reload();
  await saved();
  await click("Undo");
  await saved();
  assert.deepEqual(
    items.filter((i) => i.id === "1"),
    [milk],
  );
  holdRead = Promise.withResolvers();
  await click("Refresh");
  assert(await btn("Edit Milk").isDisabled());
  holdRead.resolve();
  holdRead = null;
  await saved();
  await click("Edit 菠菜");
  await page.getByLabel("Storage").selectOption("freezer");
  assert.equal(await page.locator('input[type="date"]').inputValue(), "");
  await click("Cancel");
  await click("Edit Milk");
  await page.getByLabel("Quantity", { exact: true }).fill("8");
  items[0] = { ...milk, quantity: "4" };
  await click("Save changes");
  await click("Review changes");
  await see("Yours");
  assert.equal(items[0].quantity, "4");
  await click("Use remote and discard pending changes");
  await saved();
  await click("Edit Milk");
  await page.getByLabel("Quantity", { exact: true }).fill("2");
  await click("Save changes");
  await saved();
  await tab("Add");
  await click("Paste");
  await page.locator("textarea").fill("鸡蛋 2个\nRice 1 kg");
  await click("Review list");
  await see("Possible duplicate");
  assert.equal(scans, 0);
  await click("Clear review");
  await click("Receipt");
  const photo = () => page.locator('input[type="file"]').setInputFiles("dist/icon.png");
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("oops") });
  await see("Couldn’t open this photo");
  assert.equal(scans, 0);
  await photo();
  delay = Promise.withResolvers();
  const started = page.waitForRequest("**/api/gemini");
  await click("Scan receipt");
  await started;
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "changed.png", mimeType: "image/png", buffer: Buffer.from("oops") });
  await see("Couldn’t open this photo");
  delay.resolve();
  delay = null;
  await photo();
  await btn("Scan receipt").waitFor();
  assert.equal(await page.getByText("Review · 1").count(), 0);
  delay = Promise.withResolvers();
  await click("Scan receipt");
  await tab("Inventory");
  delay.resolve();
  delay = null;
  await tab("Add");
  await see("Review · 1");
  assert.equal(await page.locator('input[type="date"]').inputValue(), day);
  await page.getByLabel("Name", { exact: true }).fill("Fuji");
  await tab("Cook");
  await tab("Add");
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Fuji");
  await shot("receipt");
  failSave = true;
  await click("Add to inventory");
  await see("Couldn’t save");
  await tab("Inventory");
  assert(await btn("Refresh").isDisabled());
  await tab("Add");
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Fuji");
  failSave = false;
  await click("Retry");
  await see("All groceries");
  assert.equal(items.filter((i) => i.name === "Fuji").length, 1);
  assert.equal(scans, 2);
  await tab("Add");
  await page.getByRole("button", { name: /Fuji/ }).click();
  assert.equal(await page.locator('input[type="date"]').inputValue(), "");
  assert.equal(scans, 2);
  await click("Clear review");
  await click("Receipt");
  await photo();
  await click("Reuse receipt · no new scan");
  await see("already added");
  assert.equal(scans, 2);
  await click("Clear review");
  await click("Manual");
  await page.getByLabel("Name", { exact: true }).fill("Original");
  await click("Paste");
  await page.locator("textarea").fill("messy");
  ai = '[{"name":"Pear"},{"name":"Or';
  await click("Read messy receipt text with AI");
  await see("Partial result");
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Original");
  ai = null;
  await page.reload();
  await saved();
  await tab("Add");
  await see("Review restored");
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Original");
  await click("Clear review");
  await tab("Inventory");
  delay = Promise.withResolvers();
  await click("Cook with these");
  await tab("Add");
  delay.resolve();
  delay = null;
  await tab("Cook");
  await see(recipe.title);
  assert.equal(recipes, 1);
  assert(!lastPrompt.includes("Old tofu"));
  await click("Ingredients and steps");
  await see("Stir in milk.");
  await shot("cook");
  await tab("Inventory");
  await click("Cook with these");
  await see(recipe.title);
  assert.equal(recipes, 1);
  const start = puts;
  await click("Cooked");
  await click("Cancel");
  assert.equal(puts, start);
  await click("Cooked");
  await page.getByLabel("Update Milk").selectOption("change");
  await page.getByLabel("Quantity left").fill("1");
  failSave = true;
  await click("Confirm update");
  await see("Couldn’t save");
  failSave = false;
  await click("Retry");
  await see("All groceries");
  assert.equal(items.find((i) => i.id === "1").quantity, "1");
  assert.equal(puts, start + 2);
  assert.equal(recipes, 1);
  await tab("Cook");
  delay = Promise.withResolvers();
  const stale = page.waitForResponse("**/api/gemini");
  await click("Suggest recipes");
  await page.getByLabel("Cuisine").selectOption("thai");
  delay.resolve();
  delay = null;
  await (await stale).finished();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(await page.getByText(recipe.title).count(), 0);
  await tab("Inventory");
  await page.clock.setFixedTime(new Date("2026-12-12T00:01:00-05:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await see("Review dates · 3");
  await see("Use soon · 2");
  assert.deepEqual(errors, []);
  console.log("Mobile flow passed", { reads, puts, scans, recipes });
} catch (e) {
  console.log(await page.locator("body").innerText());
  throw e;
} finally {
  await browser.close();
}
