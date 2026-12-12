import { fromNow } from "./inventory.mjs";

const units =
  "kg|g|mg|lb|lbs|oz|ml|l|liters?|bags?|boxes|box|cans?|bottles?|packs?|cartons?|pcs?|dozen|个|袋|盒|瓶|罐|包|颗|根|枚|公斤|千克|克|斤|升|毫升";
const amount = String.raw`\d+(?:\.\d+)?`;
const quantity = new RegExp("^(" + amount + ")\\s*(" + units + ")?$", "i");
const prefix = new RegExp("^(" + amount + "(?:\\s*(?:" + units + "))?)\\s+(?:x\\s+|×\\s*)?(.+)$", "i");
const suffix = new RegExp("^(.+?)\\s+(?:[x×]\\s*)?(" + amount + "(?:\\s*(?:" + units + "))?)$", "i");
const chinese = /^(\d+(?:\.\d+)?\s*(?:个|袋|盒|瓶|罐|包|颗|根|枚|公斤|千克|克|斤|升|毫升))\s*(\D+)$/;
const chineseEnd = /^(\D+?)\s*(\d+(?:\.\d+)?\s*(?:个|袋|盒|瓶|罐|包|颗|根|枚|公斤|千克|克|斤|升|毫升))$/;
const key = (name) => name.trim().toLowerCase().replace(/\s+/g, " ");

export function parseList(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*([-*•]\s+)?/, "").trim())
    .filter(Boolean)
    .map((line) => {
      const start = line.match(chinese) || line.match(prefix);
      const end = line.match(chineseEnd) || line.match(suffix);
      const name = start?.[2] || end?.[1];
      if (name && !/[\d×/]|^[xX]\s|^(?:of|and)\b/.test(name) && !quantity.test(line)) {
        return { name, quantity: start?.[1] || end[2] };
      }
      return { name: line, quantity: "" };
    });
}

export function numeric(value) {
  const match = String(value ?? "")
    .trim()
    .match(quantity);
  if (!match || Number(match[1]) > 1e9 || match[1].split(".")[1]?.length > 4) return null;
  return { amount: Number(match[1]), unit: match[2] || "" };
}

export function adjust(value, delta) {
  const q = numeric(value);
  return [Number((q.amount + delta).toFixed(4)), q.unit].filter((v) => v !== "").join(" ");
}

export function remember(recent, additions) {
  const next = [...recent];
  for (const { name, quantity, storage, original } of additions) {
    const index = next.findIndex((r) => key(r.name) === key(name));
    const old = index < 0 ? null : next.splice(index, 1)[0];
    next.unshift({ name, quantity, storage, original: original || old?.original || name });
  }
  return next.slice(0, 24);
}

export function draft(row, recent, today) {
  const pref = recent.find(
    (r) => key(r.original || r.name) === key(row.name) || key(r.name) === key(row.name),
  );
  const storage = pref?.storage || row.storage || "pantry";
  const estimate = !row.storage || storage === row.storage ? fromNow(row.expiryDays, today) : "";
  const unit = numeric(pref?.quantity)?.unit;
  let qty = String(row.quantity ?? "").trim();
  if (unit && numeric(qty)?.unit === "") qty += " " + unit;
  return {
    id: crypto.randomUUID(),
    name: pref?.name || row.name,
    original: row.original || row.name,
    quantity: qty || pref?.quantity || "",
    storage,
    category: row.category || "other",
    expiryDate: estimate,
    estimated: !!estimate,
  };
}

export function reviewBatches(stock, rows) {
  const items = [...stock];
  const choices = [];
  for (const row of rows) {
    const { combine, original, ...item } = row;
    item.name = item.name.trim();
    const matches = items.filter((other) => key(other.name) === key(item.name));
    const q = numeric(item.quantity);
    const compatible = matches.filter((other) => {
      const prior = numeric(other.quantity);
      return (
        q &&
        prior &&
        q.unit.toLowerCase() === prior.unit.toLowerCase() &&
        item.expiryDate &&
        other.expiryDate === item.expiryDate &&
        item.storage === other.storage
      );
    });
    choices.push({ matches, compatible });
    const target = compatible.find((other) => other.id === combine);
    if (!target) items.push(item);
    else
      items[items.indexOf(target)] = {
        ...target,
        quantity: adjust(target.quantity, q.amount),
        estimated: !!((target.estimated ?? Number.isInteger(target.expiryDays)) || item.estimated),
      };
  }
  return { items, choices };
}

export function jsonText(text) {
  return text
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
    .replace(/\s*\x60\x60\x60$/, "");
}

export function extraction({ text, partial = false }) {
  const raw = jsonText(text);
  let rows;
  try {
    rows = JSON.parse(raw);
  } catch {
    // Only recover complete objects from the beginning of a cut-off array.
    partial = true;
    for (let end = raw.lastIndexOf("}"); end >= 0; end = raw.lastIndexOf("}", end - 1)) {
      try {
        rows = JSON.parse(raw.slice(0, end + 1) + "]");
        break;
      } catch {
        if (!end) break;
      }
    }
  }
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error(partial
      ? "Partial response with no complete items. Try again or enter items by hand."
      : "No readable items. Try another photo or enter items by hand.");
  }
  const valid = rows.filter(
    (row) =>
      typeof row?.name === "string" &&
      row.name.trim() &&
      (row.quantity == null || typeof row.quantity === "string" || Number.isFinite(row.quantity)) &&
      (row.storage == null || ["fridge", "pantry", "freezer", "counter"].includes(row.storage)),
  );
  if (!valid.length) throw new Error("No readable items. Check the receipt and retry.");
  const incomplete = valid.some(
    (row) => !row.storage || row.quantity == null || (row.expiryDays !== null && !fromNow(row.expiryDays)),
  );
  return { rows: valid, partial: partial || incomplete || valid.length !== rows.length };
}

export async function receiptImage(file) {
  if (!file?.type.startsWith("image/") || !file.size) throw new Error("Choose a receipt photo.");
  const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const fingerprint = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1800 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { fingerprint, preview: canvas.toDataURL("image/jpeg", 0.87) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
