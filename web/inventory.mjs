export function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Compare calendar ordinals. A local day can be 23 or 25 hours long.
function ordinal(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) return null;
  return +date / 86400000;
}

export function fromNow(days, today = localDate()) {
  if (!Number.isSafeInteger(days) || days < 0 || days > 36500) return "";
  return new Date((ordinal(today) + days) * 86400000).toISOString().slice(0, 10);
}

export function daysUntil(value, today = localDate()) {
  const end = ordinal(value);
  return end === null ? null : end - ordinal(today);
}

export function group(item, today) {
  const days = daysUntil(item.expiryDate, today);
  return days === null ? "unknown" : days < 0 ? "review" : days <= 4 ? "soon" : "later";
}

export function byDate(items, today) {
  const rank = (item) => daysUntil(item.expiryDate, today) ?? Infinity;
  return [...items].sort((a, b) => rank(a) - rank(b));
}

export function validItems(items) {
  const ids = new Set();
  return (
    Array.isArray(items) &&
    items.every((item) => {
      if (typeof item?.id !== "string" || !item.id.trim() || ids.has(item.id)) return false;
      ids.add(item.id);
      return (
        typeof item.name === "string" &&
        !!item.name.trim() &&
        (item.quantity === undefined ||
          typeof item.quantity === "string" ||
          Number.isFinite(item.quantity)) &&
        (item.storage === undefined || typeof item.storage === "string") &&
        (item.expiryDate == null || typeof item.expiryDate === "string")
      );
    })
  );
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One writer owns the optimistic array and its last acknowledged base. A
// failed request may have reached KV, so retries first check the sent snapshot.
export function inventoryStore(read, write) {
  let state = { items: null, reading: false, readError: "", status: "", conflict: null };
  let confirmed = null,
    attempted = null,
    revision = 0;
  const listeners = new Set();
  const pending = [];
  function update(change) {
    state = { ...state, ...change };
    listeners.forEach((fn) => fn());
  }

  async function readValid() {
    const items = await read();
    if (!validItems(items)) throw new Error("Invalid inventory response.");
    return items;
  }

  async function refresh() {
    if (pending.length || state.reading) return;
    const token = ++revision;
    update({ reading: true, readError: "" });
    try {
      const items = await readValid();
      if (token !== revision) return;
      confirmed = items;
      update({ items, reading: false, status: "Saved" });
    } catch (error) {
      if (token === revision) update({ reading: false, readError: error.message });
    }
  }

  async function flush(base = confirmed) {
    if (!pending.length || state.status === "Saving") return;
    update({ status: "Saving", conflict: null, saveError: "" });
    while (pending.length) {
      const snapshot = state.items;
      const count = pending.length;
      try {
        const remote = await readValid();
        if (!same(remote, snapshot)) {
          if (!same(remote, base) && !same(remote, attempted)) {
            update({ status: "Conflict", conflict: remote });
            return;
          }
          attempted = snapshot;
          const result = await write(snapshot);
          if (result?.ok !== true) throw new Error("Missing save acknowledgement.");
        }
      } catch (error) {
        update({ status: "Couldn’t save", saveError: error.message });
        return;
      }
      confirmed = base = snapshot;
      attempted = null;
      const done = pending.splice(0, count);
      if (!pending.length) update({ status: "Saved" });
      done.forEach((resolve) => resolve(true));
    }
  }

  function change(transform) {
    if (!confirmed || state.conflict || state.saveError) return Promise.resolve(false);
    const items = transform(state.items);
    if (!validItems(items)) return Promise.resolve(false);
    ++revision;
    const result = new Promise((resolve) => pending.push(resolve));
    update({ items, reading: false, readError: "" });
    flush();
    return result;
  }

  function useRemote() {
    if (!state.conflict) return;
    confirmed = state.conflict;
    attempted = null;
    pending.splice(0).forEach((resolve) => resolve(false));
    update({ items: confirmed, status: "Saved", conflict: null });
  }

  return {
    snapshot: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    refresh,
    change,
    useRemote,
    retry: () => flush(state.conflict || confirmed),
  };
}
