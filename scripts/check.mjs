import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const web = (await Promise.all(["index.html", "inventory.mjs", "groceries.mjs", "cooking.mjs"]
  .map(file => readFile(path.join(root, "web", file), "utf8")))).join("\n");

const forbidden = [
  "AIza",
  "firebaseio.com",
  "firebaseapp.com",
  "generativelanguage.googleapis.com",
  "GEMINI_API_KEY",
  ".vercel/project.json",
];
for (const needle of forbidden) {
  if (web.includes(needle)) throw new Error(`Public frontend contains forbidden account material: ${needle}`);
}
for (const required of ["/config.js", "/api/items", "/api/prefs", "/api/gemini"]) {
  if (!web.includes(required)) throw new Error(`Public frontend is missing ${required}`);
}
console.log("Shell validation passed: frontend contains no embedded provider credentials.");
