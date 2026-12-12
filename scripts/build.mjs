import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const apiBaseUrl = (process.env.LARDER_API_URL || "").replace(/\/$/, "");
if (!apiBaseUrl) {
  console.error("LARDER_API_URL is required for the Vercel build.");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const web = path.join(root, "web");
const dist = path.join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
for (const name of ["index.html", "manifest.json", "icon.png", "larder.css", "inventory.mjs", "groceries.mjs", "cooking.mjs"]) {
  await cp(path.join(web, name), path.join(dist, name));
}
await writeFile(
  path.join(dist, "config.js"),
  `window.LARDER_CONFIG = ${JSON.stringify({ apiBaseUrl })};\n`,
);
console.log(`Built Larder frontend for ${apiBaseUrl}`);
